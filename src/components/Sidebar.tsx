import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type * as pdfjsLib from 'pdfjs-dist';
import { schedulePdfRender } from '../utils/renderQueue';

interface SidebarProps {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  numPages: number;
  currentPage: number;
  isOpen: boolean;
  onSelectPage: (pageNumber: number) => void;
}

interface ThumbnailItemProps {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  pageNumber: number;
  isActive: boolean;
  estimatedHeight: number;
  onSelectPage: (pageNumber: number) => void;
  registerRef: (pageNumber: number, el: HTMLButtonElement | null) => void;
  onRendered?: (pageNumber: number) => void;
}

export const SIDEBAR_WIDTH = 192;
const THUMB_TARGET_WIDTH = 144;
const DEFAULT_THUMB_HEIGHT = 186;

const ThumbnailItem: React.FC<ThumbnailItemProps> = React.memo(({
  pdfDoc,
  pageNumber,
  isActive,
  estimatedHeight,
  onSelectPage,
  registerRef,
  onRendered,
}) => {
  const cardRef = useRef<HTMLButtonElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [rendered, setRendered] = useState(false);
  const [isNearViewport, setIsNearViewport] = useState(false);
  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;

  const setCardRef = useCallback(
    (el: HTMLButtonElement | null) => {
      cardRef.current = el;
      registerRef(pageNumber, el);
    },
    [pageNumber, registerRef]
  );

  useEffect(() => {
    setRendered(false);
    setIsNearViewport(false);
    if (canvasRef.current) {
      canvasRef.current.width = 0;
      canvasRef.current.height = 0;
      canvasRef.current.style.width = '';
      canvasRef.current.style.height = '';
    }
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
    let cancelQueuedRender: (() => void) | null = null;

    const timer = setTimeout(() => {
      cancelQueuedRender = schedulePdfRender(2, async () => {
        if (cancelled) return;
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;
        const baseViewport = page.getViewport({ scale: 1 });
        const scale = THUMB_TARGET_WIDTH / baseViewport.width;
        const viewport = page.getViewport({ scale });
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        renderTask = page.render({ canvasContext: ctx, viewport });
        await renderTask.promise;
        if (!cancelled) {
          setRendered(true);
          onRendered?.(pageNumber);
        }
      });
    }, isActiveRef.current ? 30 : 90);

    return () => {
      cancelled = true;
      clearTimeout(timer);
      cancelQueuedRender?.();
      renderTask?.cancel();
    };
  }, [pdfDoc, pageNumber, rendered, isNearViewport, onRendered]);

  return (
    <button
      ref={setCardRef}
      className={`thumb-card ${isActive ? 'active' : ''}`}
      onClick={() => onSelectPage(pageNumber)}
    >
      <div className="thumb-canvas-wrap">
        <canvas
          ref={canvasRef}
          style={{
            width: THUMB_TARGET_WIDTH,
            minHeight: rendered ? undefined : estimatedHeight,
          }}
        />
      </div>
      <span className="thumb-label">{pageNumber}</span>
    </button>
  );
});

export const Sidebar: React.FC<SidebarProps> = ({
  pdfDoc,
  numPages,
  currentPage,
  isOpen,
  onSelectPage,
}) => {
  const [estimatedThumbHeight, setEstimatedThumbHeight] = useState(DEFAULT_THUMB_HEIGHT);
  const sidebarBodyRef = useRef<HTMLDivElement>(null);
  const thumbRefs = useRef<Map<number, HTMLButtonElement>>(new Map());
  const keepActiveCenteredUntilRef = useRef<number>(0);
  const prevSyncRef = useRef<{
    pdfDoc: pdfjsLib.PDFDocumentProxy | null;
    isOpen: boolean;
    currentPage: number;
  }>({
    pdfDoc: null,
    isOpen: false,
    currentPage: 1,
  });

  useEffect(() => {
    let cancelled = false;
    setEstimatedThumbHeight(DEFAULT_THUMB_HEIGHT);
    pdfDoc
      .getPage(1)
      .then((page) => {
        if (cancelled) return;
        const baseViewport = page.getViewport({ scale: 1 });
        if (baseViewport.width > 0) {
          setEstimatedThumbHeight(
            Math.max(80, Math.floor((THUMB_TARGET_WIDTH / baseViewport.width) * baseViewport.height))
          );
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [pdfDoc]);

  const registerThumbRef = useCallback((pageNum: number, el: HTMLButtonElement | null) => {
    if (el) thumbRefs.current.set(pageNum, el);
    else thumbRefs.current.delete(pageNum);
  }, []);

  const scrollActiveThumbIntoView = useCallback(
    (behavior: ScrollBehavior) => {
      if (!isOpen) return;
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
    [currentPage, isOpen]
  );

  useEffect(() => {
    const container = sidebarBodyRef.current;
    if (!container) return;

    const cancelAutoCenter = () => {
      keepActiveCenteredUntilRef.current = 0;
    };

    container.addEventListener('wheel', cancelAutoCenter, { passive: true });
    container.addEventListener('pointerdown', cancelAutoCenter, { passive: true });
    container.addEventListener('touchstart', cancelAutoCenter, { passive: true });
    return () => {
      container.removeEventListener('wheel', cancelAutoCenter);
      container.removeEventListener('pointerdown', cancelAutoCenter);
      container.removeEventListener('touchstart', cancelAutoCenter);
    };
  }, []);

  useLayoutEffect(() => {
    const prev = prevSyncRef.current;
    prevSyncRef.current = { pdfDoc, isOpen, currentPage };

    if (!isOpen) return;

    const isNewDoc = prev.pdfDoc !== pdfDoc;
    const justOpened = !prev.isOpen && isOpen;
    const isFarJump = Math.abs(currentPage - prev.currentPage) > 5;
    const behavior: ScrollBehavior =
      isNewDoc || justOpened || isFarJump ? 'auto' : 'smooth';

    keepActiveCenteredUntilRef.current = performance.now() + 600;
    scrollActiveThumbIntoView(behavior);
  }, [pdfDoc, currentPage, isOpen, scrollActiveThumbIntoView]);

  useLayoutEffect(() => {
    if (performance.now() < keepActiveCenteredUntilRef.current) {
      scrollActiveThumbIntoView('auto');
    }
  }, [estimatedThumbHeight, scrollActiveThumbIntoView]);

  const currentPageRef = useRef(currentPage);
  currentPageRef.current = currentPage;
  const scrollActiveThumbIntoViewRef = useRef(scrollActiveThumbIntoView);
  scrollActiveThumbIntoViewRef.current = scrollActiveThumbIntoView;

  const handleThumbRendered = useCallback((pageNum: number) => {
    if (
      pageNum === currentPageRef.current ||
      performance.now() < keepActiveCenteredUntilRef.current
    ) {
      requestAnimationFrame(() => scrollActiveThumbIntoViewRef.current('auto'));
    }
  }, []);

  return (
    <aside className={`sidebar ${isOpen ? 'open' : 'collapsed'}`} aria-hidden={!isOpen}>
      <div className="sidebar-inner">
        <div className="sidebar-body" ref={sidebarBodyRef}>
          {Array.from({ length: numPages }, (_, idx) => idx + 1).map((pageNum) => (
            <ThumbnailItem
              key={pageNum}
              pdfDoc={pdfDoc}
              pageNumber={pageNum}
              isActive={pageNum === currentPage}
              estimatedHeight={estimatedThumbHeight}
              onSelectPage={onSelectPage}
              registerRef={registerThumbRef}
              onRendered={handleThumbRendered}
            />
          ))}
        </div>
      </div>
    </aside>
  );
};
