import React, { useCallback, useEffect, useRef, useState } from 'react';
import type * as pdfjsLib from 'pdfjs-dist';
import { BookOpen, Layers, ChevronRight } from 'lucide-react';
import type { OutlineNode } from '../types/pdf';

interface SidebarProps {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  numPages: number;
  currentPage: number;
  outline: OutlineNode[];
  isOpen: boolean;
  onSelectPage: (pageNumber: number) => void;
}

interface ThumbnailItemProps {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  pageNumber: number;
  isActive: boolean;
  onSelectPage: (pageNumber: number) => void;
  registerRef: (pageNumber: number, el: HTMLButtonElement | null) => void;
  onRendered?: (pageNumber: number) => void;
}

const ThumbnailItem: React.FC<ThumbnailItemProps> = React.memo(({
  pdfDoc,
  pageNumber,
  isActive,
  onSelectPage,
  registerRef,
  onRendered,
}) => {
  const cardRef = useRef<HTMLButtonElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [rendered, setRendered] = useState(false);
  const [isNearViewport, setIsNearViewport] = useState(false);
  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;

  useEffect(() => {
    registerRef(pageNumber, cardRef.current);
    return () => registerRef(pageNumber, null);
  }, [pageNumber, registerRef]);

  useEffect(() => {
    setRendered(false);
  }, [pdfDoc, pageNumber]);

  useEffect(() => {
    const el = cardRef.current;
    if (!el || rendered) return;

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry) {
          setIsNearViewport(entry.isIntersecting);
        }
      },
      { rootMargin: '140px 0px' }
    );

    observer.observe(el);
    return () => {
      observer.disconnect();
    };
  }, [pdfDoc, pageNumber, rendered]);

  useEffect(() => {
    if (rendered || !isNearViewport) return;

    let cancelled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;

    const timer = setTimeout(() => {
      pdfDoc
        .getPage(pageNumber)
        .then((page) => {
          if (cancelled) return;
          const baseViewport = page.getViewport({ scale: 1 });
          const targetWidth = 180;
          const scale = targetWidth / baseViewport.width;
          const viewport = page.getViewport({ scale });
          const canvas = canvasRef.current;
          if (!canvas) return;
          const ctx = canvas.getContext('2d');
          if (!ctx) return;

          const dpr = Math.min(window.devicePixelRatio || 1, 2);
          canvas.width = Math.floor(viewport.width * dpr);
          canvas.height = Math.floor(viewport.height * dpr);
          canvas.style.width = `${Math.floor(viewport.width)}px`;
          canvas.style.height = `${Math.floor(viewport.height)}px`;
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

          renderTask = page.render({ canvasContext: ctx, viewport });
          renderTask.promise
            .then(() => {
              if (!cancelled) {
                setRendered(true);
                onRendered?.(pageNumber);
              }
            })
            .catch(() => {});
        })
        .catch(() => {});
    }, isActiveRef.current ? 30 : 90);

    return () => {
      cancelled = true;
      clearTimeout(timer);
      renderTask?.cancel();
    };
  }, [pdfDoc, pageNumber, rendered, isNearViewport, onRendered]);

  return (
    <button
      ref={cardRef}
      className={`thumb-card ${isActive ? 'active' : ''}`}
      onClick={() => onSelectPage(pageNumber)}
    >
      <div className="thumb-canvas-wrap">
        <canvas ref={canvasRef} style={{ width: 180, minHeight: 100 }} />
      </div>
      <span className="thumb-label">{pageNumber}</span>
    </button>
  );
});

const OutlineBranch: React.FC<{
  nodes: OutlineNode[];
  depth?: number;
  onSelectPage: (pageNumber: number) => void;
}> = ({ nodes, depth = 0, onSelectPage }) => (
  <>
    {nodes.map((node, i) => (
      <div key={`${node.title}-${i}`}>
        <button
          className="outline-item"
          style={{ paddingLeft: 10 + depth * 14 }}
          onClick={() => node.pageNumber && onSelectPage(node.pageNumber)}
          disabled={!node.pageNumber}
        >
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {node.title}
          </span>
          {node.pageNumber ? (
            <span style={{ fontSize: 11, opacity: 0.6 }}>{node.pageNumber}</span>
          ) : (
            <ChevronRight size={13} style={{ opacity: 0.4 }} />
          )}
        </button>
        {node.items.length > 0 && (
          <OutlineBranch nodes={node.items} depth={depth + 1} onSelectPage={onSelectPage} />
        )}
      </div>
    ))}
  </>
);

export const Sidebar: React.FC<SidebarProps> = ({
  pdfDoc,
  numPages,
  currentPage,
  outline,
  isOpen,
  onSelectPage,
}) => {
  const [tab, setTab] = useState<'pages' | 'outline'>('pages');
  const sidebarBodyRef = useRef<HTMLDivElement>(null);
  const thumbRefs = useRef<Map<number, HTMLButtonElement>>(new Map());
  const lastSyncedDocRef = useRef<pdfjsLib.PDFDocumentProxy | null>(null);

  const registerThumbRef = useCallback((pageNum: number, el: HTMLButtonElement | null) => {
    if (el) thumbRefs.current.set(pageNum, el);
    else thumbRefs.current.delete(pageNum);
  }, []);

  const scrollActiveThumbIntoView = useCallback(
    (behavior: ScrollBehavior) => {
      if (!isOpen || tab !== 'pages') return;
      const container = sidebarBodyRef.current;
      const activeEl = thumbRefs.current.get(currentPage);
      if (!container || !activeEl) return;

      const cRect = container.getBoundingClientRect();
      const eRect = activeEl.getBoundingClientRect();
      const relativeTop = eRect.top - cRect.top;
      const relativeBottom = eRect.bottom - cRect.top;
      const margin = 16;

      if (relativeTop >= margin && relativeBottom <= container.clientHeight - margin) {
        return;
      }

      const targetTop = Math.max(
        0,
        container.scrollTop + relativeTop - (container.clientHeight - eRect.height) / 2
      );
      container.scrollTo({ top: targetTop, behavior });
    },
    [currentPage, isOpen, tab]
  );

  useEffect(() => {
    const isNewDoc = lastSyncedDocRef.current !== pdfDoc;
    lastSyncedDocRef.current = pdfDoc;
    const rafId = requestAnimationFrame(() => {
      scrollActiveThumbIntoView(isNewDoc ? 'auto' : 'smooth');
    });
    return () => cancelAnimationFrame(rafId);
  }, [pdfDoc, currentPage, isOpen, tab, scrollActiveThumbIntoView]);

  const handleThumbRendered = useCallback(
    (pageNum: number) => {
      if (pageNum === currentPage) {
        requestAnimationFrame(() => scrollActiveThumbIntoView('auto'));
      }
    },
    [currentPage, scrollActiveThumbIntoView]
  );

  return (
    <aside className={`sidebar ${isOpen ? 'open' : 'collapsed'}`} aria-hidden={!isOpen}>
      <div className="sidebar-inner">
        <div className="sidebar-tabs">
          <button
            className={`sidebar-tab ${tab === 'pages' ? 'active' : ''}`}
            onClick={() => setTab('pages')}
          >
            <Layers size={13} />
            <span>Pages</span>
          </button>
          <button
            className={`sidebar-tab ${tab === 'outline' ? 'active' : ''}`}
            onClick={() => setTab('outline')}
          >
            <BookOpen size={13} />
            <span>Outline</span>
          </button>
        </div>

        <div className="sidebar-body" ref={sidebarBodyRef}>
          {tab === 'pages' ? (
            Array.from({ length: numPages }, (_, idx) => idx + 1).map((pageNum) => (
              <ThumbnailItem
                key={pageNum}
                pdfDoc={pdfDoc}
                pageNumber={pageNum}
                isActive={pageNum === currentPage}
                onSelectPage={onSelectPage}
                registerRef={registerThumbRef}
                onRendered={handleThumbRendered}
              />
            ))
          ) : outline.length > 0 ? (
            <OutlineBranch nodes={outline} onSelectPage={onSelectPage} />
          ) : (
            <div style={{ padding: 16, textAlign: 'center', fontSize: 12.5, color: 'var(--text-muted)' }}>
              No bookmarks found in this PDF.
            </div>
          )}
        </div>
      </div>
    </aside>
  );
};
