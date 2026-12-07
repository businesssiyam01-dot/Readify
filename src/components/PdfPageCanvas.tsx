import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import { Highlighter, Copy } from 'lucide-react';
import type {
  AnnotationTool,
  HighlighterMode,
  InkAnnotation,
  OcrPayload,
  PageAnnotation,
  PdfPoint,
  SearchMatch,
} from '../types/pdf';
import { schedulePdfRender } from '../utils/renderQueue';
import {
  extractPdfAnnotationLinks,
  extractPlainTextLinks,
  openExternalUrl,
  resolveInternalLinkPage,
  type PdfLinkTarget,
} from '../utils/pdfLinks';
import {
  buildSmoothSvgPath,
  createAnnotationId,
  extractReadifyAnnotations,
  extractSelectionPdfRects,
  HIGHLIGHTER_OPACITY,
  hitTestAnnotation,
  MARKER_OPACITY,
  pdfPointToViewport,
  viewportPointToPdf,
} from '../utils/annotations';

interface PdfPageCanvasProps {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  pageNumber: number;
  defaultPageSize: { width: number; height: number };
  isPriorityPage?: boolean;
  scale: number;
  rotation: number;
  pageMatches: SearchMatch[];
  activeMatch: SearchMatch | null;
  ocrMode: boolean;
  altHeld?: boolean;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  optionalContentConfigPromise?: Promise<any>;
  pageAnnotations: PageAnnotation[];
  activeTool: AnnotationTool;
  highlighterMode: HighlighterMode;
  highlighterColor: string;
  highlighterWidth: number;
  markerColor: string;
  markerWidth: number;
  onHydratePageAnnotations?: (pageNumber: number, annotations: PageAnnotation[]) => void;
  onAddAnnotation?: (pageNumber: number, annotation: PageAnnotation) => void;
  onRemoveAnnotations?: (pageNumber: number, annotationIds: string[]) => void;
  onActivateOcrMode: () => void;
  onCancelOcrMode?: () => void;
  onOcrCapture: (payload: OcrPayload) => void;
  onBecomeVisible?: (pageNumber: number, ratio: number) => void;
  onProgrammaticScroll?: () => void;
  onJumpToPage?: (pageNumber: number) => void;
  registerRef?: (pageNumber: number, el: HTMLDivElement | null) => void;
}

interface SelectionRect {
  startX: number;
  startY: number;
  endX: number;
  endY: number;
}

export const PdfPageCanvas: React.FC<PdfPageCanvasProps> = React.memo(({
  pdfDoc,
  pageNumber,
  defaultPageSize,
  isPriorityPage = false,
  scale,
  rotation,
  pageMatches,
  activeMatch,
  ocrMode,
  altHeld = false,
  optionalContentConfigPromise,
  pageAnnotations,
  activeTool,
  highlighterMode,
  highlighterColor,
  highlighterWidth,
  markerColor,
  markerWidth,
  onHydratePageAnnotations,
  onAddAnnotation,
  onRemoveAnnotations,
  onActivateOcrMode,
  onCancelOcrMode,
  onOcrCapture,
  onBecomeVisible,
  onProgrammaticScroll,
  onJumpToPage,
  registerRef,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);
  const textDivsRef = useRef<HTMLElement[]>([]);
  const [baseSize, setBaseSize] = useState<{ width: number; height: number } | null>(null);
  const [renderScale, setRenderScale] = useState(scale);
  const [isNearViewport, setIsNearViewport] = useState(false);
  const [isWithinCacheWindow, setIsWithinCacheWindow] = useState(false);
  const [hasBitmap, setHasBitmap] = useState(false);
  const [renderVersion, setRenderVersion] = useState(0);
  const [baseRenderVersion, setBaseRenderVersion] = useState(0);
  const [textVersion, setTextVersion] = useState(0);
  const [annotationLinks, setAnnotationLinks] = useState<PdfLinkTarget[]>([]);
  const [plainTextLinks, setPlainTextLinks] = useState<PdfLinkTarget[]>([]);
  const [marquee, setMarquee] = useState<SelectionRect | null>(null);
  const [pageProxyVersion, setPageProxyVersion] = useState(0);
  const [pendingErasedIds, setPendingErasedIds] = useState<Set<string>>(() => new Set());
  const [selectionPill, setSelectionPill] = useState<{ x: number; y: number } | null>(null);
  const liveStrokePathRef = useRef<SVGPathElement | null>(null);
  const cleanupAnnotationListenersRef = useRef<(() => void) | null>(null);
  const lastRenderedRef = useRef<{
    pdfDoc: pdfjsLib.PDFDocumentProxy;
    scale: number;
    rotation: number;
    dpr: number;
  } | null>(null);
  const cachedPageRef = useRef<{
    pdfDoc: pdfjsLib.PDFDocumentProxy;
    page: pdfjsLib.PDFPageProxy;
  } | null>(null);
  const textBuiltForRef = useRef<{
    pdfDoc: pdfjsLib.PDFDocumentProxy;
    scale: number;
    rotation: number;
  } | null>(null);
  const origSpanTextRef = useRef(new WeakMap<HTMLElement, string>());
  const highlightedSpansRef = useRef<Set<HTMLElement>>(new Set());
  const lastScrolledMatchRef = useRef<{
    match: SearchMatch | null;
    textVersion: number;
  }>({ match: null, textVersion: 0 });
  const activeOcrBoxRef = useRef<HTMLDivElement | null>(null);
  const lastScrolledOcrMatchRef = useRef<SearchMatch | null>(null);
  const isInViewportRef = useRef(isPriorityPage);
  const isNearBufferRef = useRef(isPriorityPage);
  const dragSessionRef = useRef<{
    startX: number;
    startY: number;
    currentX: number;
    currentY: number;
    activeDrag: boolean;
    startedInOcrMode: boolean;
  } | null>(null);
  const cleanupDragListenersRef = useRef<(() => void) | null>(null);

  const activeSize = baseSize ?? defaultPageSize;
  const activeSizeRef = useRef(activeSize);
  activeSizeRef.current = activeSize;
  const dimensions = {
    width: Math.floor(activeSize.width * scale),
    height: Math.floor(activeSize.height * scale),
  };

  useEffect(() => {
    registerRef?.(pageNumber, containerRef.current);
    return () => registerRef?.(pageNumber, null);
  }, [pageNumber, registerRef]);

  useEffect(() => {
    setBaseSize(null);
    setHasBitmap(false);
    setAnnotationLinks([]);
    setPlainTextLinks([]);
    setSelectionPill(null);
    lastRenderedRef.current = null;
    textBuiltForRef.current = null;
    textDivsRef.current = [];
    highlightedSpansRef.current.clear();
    lastScrolledMatchRef.current = { match: null, textVersion: 0 };
    lastScrolledOcrMatchRef.current = null;
    if (textLayerRef.current) {
      textLayerRef.current.replaceChildren();
    }
    if (cachedPageRef.current && cachedPageRef.current.pdfDoc !== pdfDoc) {
      try {
        cachedPageRef.current.page.cleanup();
      } catch {
        // Ignore cleanup errors
      }
      cachedPageRef.current = null;
    }
  }, [pdfDoc, rotation]);

  const prevPdfDocRef = useRef(pdfDoc);

  useEffect(() => {
    if (prevPdfDocRef.current !== pdfDoc) {
      prevPdfDocRef.current = pdfDoc;
      setRenderScale(scale);
      return;
    }
    if (renderScale === scale) return;
    const timer = setTimeout(() => {
      setRenderScale(scale);
    }, 110);
    return () => clearTimeout(timer);
  }, [pdfDoc, scale, renderScale]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const activeViewportObserver = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        isInViewportRef.current = entry.isIntersecting;
      },
      {
        rootMargin: '180px 0px',
      }
    );

    const nearBufferObserver = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        isNearBufferRef.current = entry.isIntersecting;
      },
      {
        rootMargin: '1400px 0px',
      }
    );

    const visibilityObserver = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        setIsNearViewport(entry.isIntersecting);
      },
      {
        rootMargin: '5500px 0px',
      }
    );

    const pageTrackingObserver = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        onBecomeVisible?.(pageNumber, entry.intersectionRatio);
      },
      {
        rootMargin: '0px',
        threshold: [0, 0.25, 0.5, 0.75],
      }
    );

    const cacheObserver = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        setIsWithinCacheWindow(entry.isIntersecting);
      },
      {
        rootMargin: '10000px 0px',
      }
    );

    activeViewportObserver.observe(el);
    nearBufferObserver.observe(el);
    visibilityObserver.observe(el);
    pageTrackingObserver.observe(el);
    cacheObserver.observe(el);
    return () => {
      activeViewportObserver.disconnect();
      nearBufferObserver.disconnect();
      visibilityObserver.disconnect();
      pageTrackingObserver.disconnect();
      cacheObserver.disconnect();
      onBecomeVisible?.(pageNumber, 0);
    };
  }, [pageNumber, onBecomeVisible]);

  // Free off-screen canvas/text-layer memory when far away (keeps 1,000+ page jumps lightweight)
  useEffect(() => {
    if (isWithinCacheWindow || isNearViewport || !lastRenderedRef.current) return;
    const canvas = canvasRef.current;
    const textLayerDiv = textLayerRef.current;
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
    if (textLayerDiv) {
      textLayerDiv.replaceChildren();
    }
    setHasBitmap(false);
    setAnnotationLinks([]);
    setPlainTextLinks([]);
    textDivsRef.current = [];
    lastRenderedRef.current = null;
    textBuiltForRef.current = null;
    if (cachedPageRef.current) {
      try {
        cachedPageRef.current.page.cleanup();
      } catch {
        // Ignore cleanup errors
      }
      cachedPageRef.current = null;
    }
  }, [isWithinCacheWindow, isNearViewport]);

  // Smooth PDF.js selection behavior across blank gaps
  useEffect(() => {
    const layer = textLayerRef.current;
    if (!layer) return;

    const handleMouseDown = () => {
      layer.classList.add('selecting');
    };
    const handleMouseUp = () => {
      layer.classList.remove('selecting');
    };

    layer.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      layer.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, []);

  useEffect(() => {
    if (!isNearViewport) return;

    const estW = Math.max(1, activeSizeRef.current.width * renderScale);
    const estH = Math.max(1, activeSizeRef.current.height * renderScale);
    const rawDpr = Math.min(window.devicePixelRatio || 1, 2);
    const fullDpr = Math.max(1, Math.min(rawDpr, Math.sqrt(3_600_000 / (estW * estH))));

    const last = lastRenderedRef.current;
    const matchesDocScaleRot =
      last &&
      last.pdfDoc === pdfDoc &&
      last.scale === renderScale &&
      last.rotation === rotation;

    if (matchesDocScaleRot && last.dpr >= fullDpr - 0.01) {
      return;
    }

    const isUpgradePass = Boolean(matchesDocScaleRot && fullDpr > 1.05);

    let cancelled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;
    let delayTimer: ReturnType<typeof setTimeout> | null = null;
    let cancelQueuedRender: (() => void) | null = null;

    async function renderPage() {
      let page: pdfjsLib.PDFPageProxy;
      if (cachedPageRef.current && cachedPageRef.current.pdfDoc === pdfDoc) {
        page = cachedPageRef.current.page;
      } else {
        page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;
        cachedPageRef.current = { pdfDoc, page };
        setPageProxyVersion((v) => v + 1);
      }

      const unitViewport = page.getViewport({ scale: 1, rotation });
      setBaseSize((prev) => {
        if (
          prev &&
          Math.abs(prev.width - unitViewport.width) < 0.5 &&
          Math.abs(prev.height - unitViewport.height) < 0.5
        ) {
          return prev;
        }
        return { width: unitViewport.width, height: unitViewport.height };
      });

      const viewport = page.getViewport({ scale: renderScale, rotation });
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const exactFullDpr = Math.max(
        1,
        Math.min(rawDpr, Math.sqrt(3_600_000 / Math.max(1, viewport.width * viewport.height)))
      );
      const effectiveDpr = isUpgradePass ? exactFullDpr : exactFullDpr > 1.05 ? 1 : exactFullDpr;

      const targetW = Math.floor(viewport.width * effectiveDpr);
      const targetH = Math.floor(viewport.height * effectiveDpr);
      const hasExistingBitmap =
        canvas.width > 0 && canvas.height > 0 && lastRenderedRef.current !== null;

      if (hasExistingBitmap) {
        // Double-buffer re-renders (HiDPI upgrade / zoom / rotate) so the page never flashes
        const offscreen = document.createElement('canvas');
        offscreen.width = targetW;
        offscreen.height = targetH;
        const offCtx = offscreen.getContext('2d');
        if (!offCtx) return;
        offCtx.setTransform(effectiveDpr, 0, 0, effectiveDpr, 0, 0);

        renderTask = page.render({
          canvasContext: offCtx,
          viewport,
          ...(optionalContentConfigPromise ? { optionalContentConfigPromise } : {}),
        });
        await renderTask.promise;
        if (cancelled) {
          offscreen.width = 0;
          offscreen.height = 0;
          return;
        }

        canvas.width = targetW;
        canvas.height = targetH;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(offscreen, 0, 0);
        offscreen.width = 0;
        offscreen.height = 0;
      } else {
        canvas.width = targetW;
        canvas.height = targetH;
        ctx.setTransform(effectiveDpr, 0, 0, effectiveDpr, 0, 0);

        renderTask = page.render({
          canvasContext: ctx,
          viewport,
          ...(optionalContentConfigPromise ? { optionalContentConfigPromise } : {}),
        });
        await renderTask.promise;
        if (cancelled) return;
      }

      lastRenderedRef.current = {
        pdfDoc,
        scale: renderScale,
        rotation,
        dpr: effectiveDpr,
      };
      setHasBitmap(true);
      setRenderVersion((v) => v + 1);
      if (!isUpgradePass) {
        setBaseRenderVersion((v) => v + 1);
      }
    }

    const startQueuedRender = () => {
      if (cancelled) return;
      const priority = isUpgradePass
        ? isInViewportRef.current
          ? 2
          : 4
        : isInViewportRef.current
          ? 0
          : isNearBufferRef.current
            ? 1
            : 3;
      cancelQueuedRender = schedulePdfRender(priority, () =>
        cancelled ? Promise.resolve() : renderPage()
      );
    };

    if (!isUpgradePass && isInViewportRef.current) {
      startQueuedRender();
    } else {
      const delayMs = isUpgradePass
        ? isInViewportRef.current
          ? 140
          : 360
        : isNearBufferRef.current
          ? 20
          : 80;
      delayTimer = setTimeout(() => {
        delayTimer = null;
        startQueuedRender();
      }, delayMs);
    }

    return () => {
      cancelled = true;
      if (delayTimer) clearTimeout(delayTimer);
      cancelQueuedRender?.();
      renderTask?.cancel();
    };
  }, [
    pdfDoc,
    pageNumber,
    renderScale,
    rotation,
    isNearViewport,
    renderVersion,
  ]);

  // Build TextLayer lazily after canvas paint so scrolling stays fast; build immediately when needed
  useEffect(() => {
    if (!isNearViewport) return;
    const rendered = lastRenderedRef.current;
    if (
      !rendered ||
      rendered.pdfDoc !== pdfDoc ||
      rendered.scale !== renderScale ||
      rendered.rotation !== rotation
    ) {
      return;
    }

    const built = textBuiltForRef.current;
    if (
      built &&
      built.pdfDoc === pdfDoc &&
      built.scale === renderScale &&
      built.rotation === rotation
    ) {
      return;
    }

    let cancelled = false;
    let textLayerInstance: pdfjsLib.TextLayer | null = null;
    let idleHandle: number | null = null;
    let timerHandle: ReturnType<typeof setTimeout> | null = null;

    const buildTextLayer = async () => {
      if (cancelled) return;
      let page: pdfjsLib.PDFPageProxy;
      if (cachedPageRef.current && cachedPageRef.current.pdfDoc === pdfDoc) {
        page = cachedPageRef.current.page;
      } else {
        page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;
        cachedPageRef.current = { pdfDoc, page };
      }

      const textLayerDiv = textLayerRef.current;
      if (!textLayerDiv) return;

      const viewport = page.getViewport({ scale: renderScale, rotation });
      textLayerDiv.replaceChildren();
      textDivsRef.current = [];
      textLayerDiv.style.setProperty('--scale-factor', String(viewport.scale));

      const textContentSource = page.streamTextContent();
      textLayerInstance = new pdfjsLib.TextLayer({
        textContentSource,
        container: textLayerDiv,
        viewport,
      });

      await textLayerInstance.render();
      if (cancelled) return;

      const endOfContent = document.createElement('div');
      endOfContent.className = 'endOfContent';
      textLayerDiv.appendChild(endOfContent);

      textDivsRef.current = textLayerInstance.textDivs;
      highlightedSpansRef.current.clear();
      textBuiltForRef.current = { pdfDoc, scale: renderScale, rotation };
      setTextVersion((v) => v + 1);
    };

    const needsImmediateText =
      altHeld ||
      pageMatches.length > 0 ||
      (activeTool === 'highlighter' && highlighterMode === 'text');
    if (needsImmediateText) {
      buildTextLayer().catch(() => {});
    } else {
      timerHandle = setTimeout(() => {
        timerHandle = null;
        if (typeof window.requestIdleCallback === 'function') {
          idleHandle = window.requestIdleCallback(
            () => {
              idleHandle = null;
              buildTextLayer().catch(() => {});
            },
            { timeout: 450 }
          );
        } else {
          buildTextLayer().catch(() => {});
        }
      }, 280);
    }

    return () => {
      cancelled = true;
      if (idleHandle !== null && typeof window.cancelIdleCallback === 'function') {
        window.cancelIdleCallback(idleHandle);
      }
      if (timerHandle !== null) clearTimeout(timerHandle);
      textLayerInstance?.cancel();
    };
  }, [pdfDoc, pageNumber, renderScale, rotation, isNearViewport, baseRenderVersion, altHeld, pageMatches.length, activeTool, highlighterMode]);

  // Extract embedded PDF link annotations & Readify saved annotations once the page is near viewport and rendered
  useEffect(() => {
    if (!isNearViewport || !hasBitmap) return;
    let cancelled = false;

    const loadAnnotations = async () => {
      let page: pdfjsLib.PDFPageProxy;
      if (cachedPageRef.current && cachedPageRef.current.pdfDoc === pdfDoc) {
        page = cachedPageRef.current.page;
      } else {
        page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;
        cachedPageRef.current = { pdfDoc, page };
        setPageProxyVersion((v) => v + 1);
      }

      const rawAnnotations = await page.getAnnotations({ intent: 'display' });
      if (cancelled) return;

      const links = await extractPdfAnnotationLinks(page, rotation, rawAnnotations);
      if (cancelled) return;
      setAnnotationLinks(links);

      const savedReadifyAnnotations = extractReadifyAnnotations(rawAnnotations);
      onHydratePageAnnotations?.(pageNumber, savedReadifyAnnotations);
    };

    loadAnnotations().catch(() => {
      if (!cancelled) setAnnotationLinks([]);
    });

    return () => {
      cancelled = true;
    };
  }, [pdfDoc, pageNumber, rotation, isNearViewport, hasBitmap, onHydratePageAnnotations]);

  // Detect plain-text URLs (https://, http://, www.) in the built TextLayer
  useEffect(() => {
    if (!isNearViewport || textVersion === 0) {
      setPlainTextLinks([]);
      return;
    }
    const textLayerDiv = textLayerRef.current;
    if (!textLayerDiv || textDivsRef.current.length === 0) {
      setPlainTextLinks([]);
      return;
    }
    setPlainTextLinks(extractPlainTextLinks(textDivsRef.current, textLayerDiv, annotationLinks));
  }, [isNearViewport, textVersion, annotationLinks]);

  // Apply exact character-range search highlights inside PDF.js TextLayer spans
  useEffect(() => {
    for (const prevSpan of highlightedSpansRef.current) {
      const orig = origSpanTextRef.current.get(prevSpan);
      if (orig !== undefined && prevSpan.childElementCount > 0) {
        prevSpan.textContent = orig;
      }
    }
    highlightedSpansRef.current.clear();

    const spans = textDivsRef.current;
    if (!spans.length) return;

    const intervalsBySpan = new Map<
      number,
      Array<{ start: number; end: number; active: boolean }>
    >();

    for (const match of pageMatches) {
      const isActive = activeMatch === match;
      for (const range of match.ranges) {
        const list = intervalsBySpan.get(range.itemIndex);
        const item = { start: range.start, end: range.end, active: isActive };
        if (list) list.push(item);
        else intervalsBySpan.set(range.itemIndex, [item]);
      }
    }

    let firstActiveMark: HTMLElement | null = null;

    for (const [itemIndex, intervals] of intervalsBySpan) {
      const span = spans[itemIndex];
      if (!span) continue;

      let orig = origSpanTextRef.current.get(span);
      if (orig === undefined) {
        orig = span.textContent ?? '';
        origSpanTextRef.current.set(span, orig);
      }
      if (!orig) continue;

      const points = new Set<number>([0, orig.length]);
      const clamped: Array<{ start: number; end: number; active: boolean }> = [];
      for (const iv of intervals) {
        const s = Math.max(0, Math.min(orig.length, iv.start));
        const e = Math.max(0, Math.min(orig.length, iv.end));
        if (e > s) {
          clamped.push({ start: s, end: e, active: iv.active });
          points.add(s);
          points.add(e);
        }
      }
      if (clamped.length === 0) continue;

      const sortedPts = Array.from(points).sort((a, b) => a - b);
      const frag = document.createDocumentFragment();

      for (let i = 0; i < sortedPts.length - 1; i++) {
        const a = sortedPts[i];
        const b = sortedPts[i + 1];
        if (b <= a) continue;

        let hit = false;
        let activeHit = false;
        for (const iv of clamped) {
          if (iv.start <= a && b <= iv.end) {
            hit = true;
            if (iv.active) activeHit = true;
          }
        }

        const slice = orig.slice(a, b);
        if (!hit) {
          frag.appendChild(document.createTextNode(slice));
        } else {
          const mark = document.createElement('mark');
          mark.className = activeHit ? 'search-hit search-hit-active' : 'search-hit';
          mark.textContent = slice;
          if (activeHit && !firstActiveMark) firstActiveMark = mark;
          frag.appendChild(mark);
        }
      }

      span.replaceChildren(frag);
      highlightedSpansRef.current.add(span);
    }

    if (activeMatch?.pageNumber === pageNumber) {
      if (
        firstActiveMark &&
        (lastScrolledMatchRef.current.match !== activeMatch ||
          lastScrolledMatchRef.current.textVersion !== textVersion)
      ) {
        lastScrolledMatchRef.current = { match: activeMatch, textVersion };
        onProgrammaticScroll?.();
        firstActiveMark.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    } else if (lastScrolledMatchRef.current.match !== null) {
      lastScrolledMatchRef.current = { match: null, textVersion };
    }
  }, [pageMatches, activeMatch, pageNumber, textVersion, onProgrammaticScroll]);

  useEffect(() => {
    if (activeMatch?.pageNumber === pageNumber && activeMatch.ocrBoxes?.length) {
      if (lastScrolledOcrMatchRef.current !== activeMatch && activeOcrBoxRef.current) {
        lastScrolledOcrMatchRef.current = activeMatch;
        onProgrammaticScroll?.();
        activeOcrBoxRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    } else if (lastScrolledOcrMatchRef.current !== null) {
      lastScrolledOcrMatchRef.current = null;
    }
  }, [activeMatch, pageNumber, pageMatches, onProgrammaticScroll]);

  // Preprocess crop into crisp high-contrast black-on-white for maximum Bengali+English OCR accuracy
  const preprocessForOcr = (ctx: CanvasRenderingContext2D, w: number, h: number) => {
    const img = ctx.getImageData(0, 0, w, h);
    const data = img.data;

    let sumLum = 0;
    const totalPixels = w * h;
    for (let i = 0; i < data.length; i += 4) {
      sumLum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    }
    const isDarkBg = totalPixels > 0 && sumLum / totalPixels < 115;

    for (let i = 0; i < data.length; i += 4) {
      let lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      if (isDarkBg) lum = 255 - lum;

      // Strip light-gray card fills and thin pill borders (>= 200) to pure white
      let clean: number;
      if (lum >= 200) {
        clean = 255;
      } else if (lum <= 45) {
        clean = 0;
      } else {
        clean = Math.round(((lum - 45) / 155) * 255);
      }
      data[i] = clean;
      data[i + 1] = clean;
      data[i + 2] = clean;
      data[i + 3] = 255;
    }

    ctx.putImageData(img, 0, 0);
  };

  // Crop selected box at ~300 DPI directly (without allocating a full-page canvas)
  const captureOcrRegion = async (rect: SelectionRect): Promise<boolean> => {
    const left = Math.min(rect.startX, rect.endX);
    const top = Math.min(rect.startY, rect.endY);
    const width = Math.abs(rect.endX - rect.startX);
    const height = Math.abs(rect.endY - rect.startY);
    if (width < 12 || height < 12) return false;

    const MAX_OCR_CROP_DIM = 4096;
    const MAX_OCR_CROP_PIXELS = 12_000_000;

    const page = await pdfDoc.getPage(pageNumber);
    const rawOcrScale = Math.max(4.0, scale * 2.5);
    const rawRatio = rawOcrScale / Math.max(0.1, scale);
    const rawCropW = Math.max(1, width * rawRatio);
    const rawCropH = Math.max(1, height * rawRatio);
    const dimCap = Math.min(1, MAX_OCR_CROP_DIM / rawCropW, MAX_OCR_CROP_DIM / rawCropH);
    const areaCap = Math.min(1, Math.sqrt(MAX_OCR_CROP_PIXELS / (rawCropW * rawCropH)));
    const ocrScale = Math.max(1, rawOcrScale * Math.min(dimCap, areaCap));

    const hiViewport = page.getViewport({ scale: ocrScale, rotation });
    const ratio = ocrScale / Math.max(0.1, scale);
    const pad = 28;
    const sx = Math.max(0, Math.floor(left * ratio));
    const sy = Math.max(0, Math.floor(top * ratio));
    const maxW = Math.max(0, Math.floor(hiViewport.width) - sx);
    const maxH = Math.max(0, Math.floor(hiViewport.height) - sy);
    const sw = Math.min(maxW, Math.ceil(width * ratio));
    const sh = Math.min(maxH, Math.ceil(height * ratio));
    if (sw <= 0 || sh <= 0) return false;

    const cropCanvas = document.createElement('canvas');
    cropCanvas.width = sw + pad * 2;
    cropCanvas.height = sh + pad * 2;
    const cropCtx = cropCanvas.getContext('2d');
    if (!cropCtx) return false;

    try {
      await page.render({
        canvasContext: cropCtx,
        viewport: hiViewport,
        transform: [1, 0, 0, 1, -sx + pad, -sy + pad],
      }).promise;

      // Sample top-left pixel of the cropped area and overwrite outer padding strips cleanly
      const corner = cropCtx.getImageData(pad, pad, 1, 1).data;
      cropCtx.fillStyle = `rgb(${corner[0]}, ${corner[1]}, ${corner[2]})`;
      cropCtx.fillRect(0, 0, cropCanvas.width, pad);
      cropCtx.fillRect(0, pad + sh, cropCanvas.width, pad);
      cropCtx.fillRect(0, pad, pad, sh);
      cropCtx.fillRect(pad + sw, pad, pad, sh);

      const canvasToPngBytes = async (c: HTMLCanvasElement) => {
        const blob = await new Promise<Blob | null>((resolve) =>
          c.toBlob((b) => resolve(b), 'image/png')
        );
        return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
      };

      // Natural crisp color crop for Gemini Vision AI
      const rawPng = await canvasToPngBytes(cropCanvas);
      if (!rawPng) return false;

      // High-contrast thresholded crop for offline Tesseract fallback
      preprocessForOcr(cropCtx, cropCanvas.width, cropCanvas.height);
      const cleanPng = (await canvasToPngBytes(cropCanvas)) ?? rawPng;

      onOcrCapture({ rawPng, cleanPng });
      return true;
    } finally {
      cropCanvas.width = 0;
      cropCanvas.height = 0;
    }
  };

  useEffect(() => {
    return () => {
      cleanupDragListenersRef.current?.();
      cleanupDragListenersRef.current = null;
      cleanupAnnotationListenersRef.current?.();
      cleanupAnnotationListenersRef.current = null;
    };
  }, []);

  useEffect(() => {
    cleanupAnnotationListenersRef.current?.();
    cleanupAnnotationListenersRef.current = null;
    if (liveStrokePathRef.current) {
      liveStrokePathRef.current.removeAttribute('d');
    }
    setPendingErasedIds((prev) => (prev.size > 0 ? new Set() : prev));
  }, [activeTool, highlighterMode, pdfDoc, pageNumber]);

  const currentViewport = useMemo(() => {
    const cached = cachedPageRef.current;
    if (!cached || cached.pdfDoc !== pdfDoc) return null;
    return cached.page.getViewport({ scale, rotation });
  }, [pdfDoc, pageNumber, scale, rotation, pageProxyVersion]);

  const getRelativeClientPoint = (clientX: number, clientY: number) => {
    const box = containerRef.current?.getBoundingClientRect();
    if (!box) return { x: 0, y: 0 };
    return {
      x: Math.max(0, Math.min(box.width, clientX - box.left)),
      y: Math.max(0, Math.min(box.height, clientY - box.top)),
    };
  };

  const commitTextSelectionHighlight = useCallback(
    (clearSelectionAfter: boolean) => {
      const sel = window.getSelection();
      const layer = textLayerRef.current;
      const container = containerRef.current;
      if (!sel || sel.isCollapsed || !layer || !container || !currentViewport) return false;
      const anchorNode = sel.anchorNode;
      const focusNode = sel.focusNode;
      if (!anchorNode || !focusNode || !layer.contains(anchorNode) || !layer.contains(focusNode)) {
        return false;
      }

      const range = sel.getRangeAt(0);
      const rects = extractSelectionPdfRects(range, container, currentViewport);
      if (rects.length === 0) return false;

      onAddAnnotation?.(pageNumber, {
        id: createAnnotationId(),
        kind: 'highlight',
        tool: 'highlighter',
        color: highlighterColor,
        opacity: HIGHLIGHTER_OPACITY,
        rects,
      });

      if (clearSelectionAfter) {
        sel.removeAllRanges();
        setSelectionPill(null);
      }
      return true;
    },
    [currentViewport, highlighterColor, onAddAnnotation, pageNumber]
  );

  // Handle text-selection highlighting & quick selection pill
  useEffect(() => {
    const layer = textLayerRef.current;
    if (!layer) return;

    const isTextHighlight = activeTool === 'highlighter' && highlighterMode === 'text' && !altHeld && !ocrMode;
    const isAltSelect = activeTool === 'none' && !ocrMode;
    if (!isTextHighlight && !isAltSelect) {
      setSelectionPill(null);
      return;
    }

    const handleMouseUp = () => {
      requestAnimationFrame(() => {
        const sel = window.getSelection();
        const container = containerRef.current;
        if (!sel || sel.isCollapsed || !container || !layer.contains(sel.anchorNode) || !layer.contains(sel.focusNode)) {
          setSelectionPill(null);
          return;
        }
        if (sel.toString().trim().length === 0) {
          setSelectionPill(null);
          return;
        }

        if (isTextHighlight) {
          commitTextSelectionHighlight(true);
          return;
        }

        if (isAltSelect && altHeld) {
          const range = sel.getRangeAt(0);
          const rRect = range.getBoundingClientRect();
          const cRect = container.getBoundingClientRect();
          if (rRect.width > 1 && rRect.height > 1) {
            setSelectionPill({
              x: Math.max(60, Math.min(cRect.width - 60, rRect.left - cRect.left + rRect.width / 2)),
              y: Math.max(8, rRect.top - cRect.top - 8),
            });
          }
        }
      });
    };

    const handleSelectionChange = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !layer.contains(sel.anchorNode)) {
        setSelectionPill(null);
      }
    };

    window.addEventListener('mouseup', handleMouseUp);
    document.addEventListener('selectionchange', handleSelectionChange);
    return () => {
      window.removeEventListener('mouseup', handleMouseUp);
      document.removeEventListener('selectionchange', handleSelectionChange);
    };
  }, [activeTool, highlighterMode, altHeld, ocrMode, commitTextSelectionHighlight]);

  const beginInkStroke = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || e.altKey || !currentViewport) return;
    const isHighlighterBrush = activeTool === 'highlighter' && highlighterMode === 'brush';
    const isMarker = activeTool === 'marker';
    if (!isHighlighterBrush && !isMarker) return;

    e.preventDefault();
    e.stopPropagation();
    window.getSelection()?.removeAllRanges();
    cleanupAnnotationListenersRef.current?.();

    const startPt = getRelativeClientPoint(e.clientX, e.clientY);
    const points: PdfPoint[] = [startPt];
    const strokeColor = isHighlighterBrush ? highlighterColor : markerColor;
    const strokeOpacity = isHighlighterBrush ? HIGHLIGHTER_OPACITY : MARKER_OPACITY;
    const strokeWidthPdf = isHighlighterBrush ? highlighterWidth : markerWidth;
    const strokeWidthPx = Math.max(1, strokeWidthPdf * scale);

    const applyLivePath = (pts: PdfPoint[]) => {
      const pathEl = liveStrokePathRef.current;
      if (!pathEl) return;
      pathEl.setAttribute('d', buildSmoothSvgPath(pts));
      pathEl.setAttribute('stroke', strokeColor);
      pathEl.setAttribute('stroke-opacity', String(strokeOpacity));
      pathEl.setAttribute('stroke-width', String(strokeWidthPx));
      pathEl.style.mixBlendMode = isHighlighterBrush ? 'multiply' : 'normal';
    };

    applyLivePath(points);

    const onPointerMove = (ev: PointerEvent) => {
      const nextPt = getRelativeClientPoint(ev.clientX, ev.clientY);
      if (ev.shiftKey) {
        const dx = nextPt.x - startPt.x;
        const dy = nextPt.y - startPt.y;
        const snapped: PdfPoint =
          Math.abs(dy) <= Math.abs(dx) * 0.12
            ? { x: nextPt.x, y: startPt.y }
            : Math.abs(dx) <= Math.abs(dy) * 0.12
              ? { x: startPt.x, y: nextPt.y }
              : nextPt;
        points.length = 0;
        points.push(startPt, snapped);
        applyLivePath(points);
        return;
      }

      const last = points[points.length - 1];
      if (!last || Math.hypot(nextPt.x - last.x, nextPt.y - last.y) >= 1.5) {
        points.push(nextPt);
        applyLivePath(points);
      }
    };

    const finishStroke = (shouldCommit: boolean) => {
      cleanupAnnotationListenersRef.current?.();
      cleanupAnnotationListenersRef.current = null;
      if (liveStrokePathRef.current) {
        liveStrokePathRef.current.removeAttribute('d');
      }
      if (!shouldCommit || points.length === 0) return;

      const pdfPoints = points.map((p) => viewportPointToPdf(currentViewport, p.x, p.y));
      const newAnn: InkAnnotation = {
        id: createAnnotationId(),
        kind: 'ink',
        tool: isHighlighterBrush ? 'highlighter' : 'marker',
        color: strokeColor,
        opacity: strokeOpacity,
        strokeWidth: strokeWidthPdf,
        points: pdfPoints,
      };
      onAddAnnotation?.(pageNumber, newAnn);
    };

    const onPointerUp = (ev: PointerEvent) => {
      if (ev.button !== 0) return;
      finishStroke(true);
    };
    const onBlur = () => finishStroke(false);

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('blur', onBlur);
    cleanupAnnotationListenersRef.current = () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('blur', onBlur);
    };
  };

  const beginEraserDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || e.altKey || !currentViewport || activeTool !== 'eraser') return;
    e.preventDefault();
    e.stopPropagation();
    cleanupAnnotationListenersRef.current?.();

    const hitBatch = new Set<string>();
    const hitTolerancePdf = 9 / Math.max(0.25, scale);

    const eraseAt = (clientX: number, clientY: number) => {
      const pt = getRelativeClientPoint(clientX, clientY);
      const pdfPt = viewportPointToPdf(currentViewport, pt.x, pt.y);
      const newlyHit: string[] = [];
      for (const ann of pageAnnotations) {
        if (hitBatch.has(ann.id)) continue;
        if (hitTestAnnotation(ann, pdfPt, hitTolerancePdf)) {
          hitBatch.add(ann.id);
          newlyHit.push(ann.id);
        }
      }
      if (newlyHit.length > 0) {
        setPendingErasedIds(new Set(hitBatch));
      }
    };

    eraseAt(e.clientX, e.clientY);

    const onPointerMove = (ev: PointerEvent) => {
      eraseAt(ev.clientX, ev.clientY);
    };

    const finishErase = (commit: boolean) => {
      cleanupAnnotationListenersRef.current?.();
      cleanupAnnotationListenersRef.current = null;
      const idsToRemove = Array.from(hitBatch);
      setPendingErasedIds(new Set());
      if (commit && idsToRemove.length > 0) {
        onRemoveAnnotations?.(pageNumber, idsToRemove);
      }
    };

    const onPointerUp = (ev: PointerEvent) => {
      if (ev.button !== 0) return;
      finishErase(true);
    };
    const onBlur = () => finishErase(false);

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('blur', onBlur);
    cleanupAnnotationListenersRef.current = () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('blur', onBlur);
    };
  };

  const beginMarqueeDrag = (
    clientX: number,
    clientY: number,
    startedInOcrMode: boolean
  ) => {
    cleanupDragListenersRef.current?.();

    const pt = getRelativeClientPoint(clientX, clientY);
    dragSessionRef.current = {
      startX: pt.x,
      startY: pt.y,
      currentX: pt.x,
      currentY: pt.y,
      activeDrag: startedInOcrMode,
      startedInOcrMode,
    };

    if (startedInOcrMode) {
      window.getSelection()?.removeAllRanges();
      setMarquee({ startX: pt.x, startY: pt.y, endX: pt.x, endY: pt.y });
    }

    const onWindowMouseMove = (ev: MouseEvent) => {
      const session = dragSessionRef.current;
      if (!session) return;
      const nextPt = getRelativeClientPoint(ev.clientX, ev.clientY);
      session.currentX = nextPt.x;
      session.currentY = nextPt.y;

      if (!session.activeDrag) {
        const dist = Math.hypot(nextPt.x - session.startX, nextPt.y - session.startY);
        if (dist < 6) return;
        session.activeDrag = true;
        window.getSelection()?.removeAllRanges();
        onActivateOcrMode();
      }

      setMarquee({
        startX: session.startX,
        startY: session.startY,
        endX: nextPt.x,
        endY: nextPt.y,
      });
    };

    const finishSession = (shouldCapture: boolean) => {
      cleanupDragListenersRef.current?.();
      cleanupDragListenersRef.current = null;
      const session = dragSessionRef.current;
      dragSessionRef.current = null;
      if (!session || !session.activeDrag) return;

      const finishedRect: SelectionRect = {
        startX: session.startX,
        startY: session.startY,
        endX: session.currentX,
        endY: session.currentY,
      };
      setMarquee(null);

      if (!shouldCapture) {
        if (!session.startedInOcrMode) onCancelOcrMode?.();
        return;
      }

      captureOcrRegion(finishedRect)
        .then((captured) => {
          if (!captured && !session.startedInOcrMode) onCancelOcrMode?.();
        })
        .catch(() => {
          if (!session.startedInOcrMode) onCancelOcrMode?.();
        });
    };

    const onWindowMouseUp = (ev: MouseEvent) => {
      if (ev.button !== 0) return;
      finishSession(true);
    };

    const onWindowBlur = () => {
      finishSession(false);
    };

    window.addEventListener('mousemove', onWindowMouseMove);
    window.addEventListener('mouseup', onWindowMouseUp);
    window.addEventListener('blur', onWindowBlur);

    cleanupDragListenersRef.current = () => {
      window.removeEventListener('mousemove', onWindowMouseMove);
      window.removeEventListener('mouseup', onWindowMouseUp);
      window.removeEventListener('blur', onWindowBlur);
    };
  };

  const handlePageMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 || e.altKey || ocrMode || activeTool !== 'none') return;
    beginMarqueeDrag(e.clientX, e.clientY, false);
  };

  const normalizedMarquee = marquee
    ? {
        left: Math.min(marquee.startX, marquee.endX),
        top: Math.min(marquee.startY, marquee.endY),
        width: Math.abs(marquee.endX - marquee.startX),
        height: Math.abs(marquee.endY - marquee.startY),
      }
    : null;

  const isTextHighlightTool =
    activeTool === 'highlighter' && highlighterMode === 'text' && !altHeld && !ocrMode;
  const isFreehandDrawTool =
    ((activeTool === 'highlighter' && highlighterMode === 'brush') || activeTool === 'marker') &&
    !altHeld &&
    !ocrMode;
  const isEraserTool = activeTool === 'eraser' && !altHeld && !ocrMode;

  const allowNativeTextSelect = (altHeld || isTextHighlightTool) && !normalizedMarquee;
  const ocrMatches = pageMatches.filter((m) => m.ocrBoxes && m.ocrBoxes.length > 0);
  const allLinks = useMemo(
    () => [...annotationLinks, ...plainTextLinks],
    [annotationLinks, plainTextLinks]
  );

  const visibleAnnotations = useMemo(() => {
    if (pendingErasedIds.size === 0) return pageAnnotations;
    return pageAnnotations.filter((ann) => !pendingErasedIds.has(ann.id));
  }, [pageAnnotations, pendingErasedIds]);

  const handleLinkClick = (
    e: React.MouseEvent<HTMLAnchorElement>,
    link: PdfLinkTarget
  ) => {
    e.preventDefault();
    e.stopPropagation();
    if (link.kind === 'external' && link.url) {
      openExternalUrl(link.url).catch(() => {});
      return;
    }
    if (link.kind === 'internal') {
      resolveInternalLinkPage(pdfDoc, link, pageNumber)
        .then((targetPage) => {
          if (targetPage !== null) {
            onJumpToPage?.(targetPage);
          }
        })
        .catch(() => {});
    }
  };

  return (
    <div
      ref={containerRef}
      className="pdf-page-shell"
      style={{ width: dimensions.width, height: dimensions.height }}
      data-page-number={pageNumber}
      onMouseDown={handlePageMouseDown}
    >
      <canvas
        ref={canvasRef}
        style={{
          width: '100%',
          height: '100%',
          opacity: hasBitmap ? 1 : 0,
          transition: 'opacity 90ms ease',
        }}
      />
      {(visibleAnnotations.length > 0 || isFreehandDrawTool) && currentViewport && (
        <svg
          className="pdf-annotation-layer"
          width={dimensions.width}
          height={dimensions.height}
          viewBox={`0 0 ${dimensions.width} ${dimensions.height}`}
          aria-hidden="true"
        >
          {visibleAnnotations.map((ann) => {
            if (ann.kind === 'highlight') {
              return (
                <g
                  key={ann.id}
                  style={{ mixBlendMode: 'multiply' }}
                  opacity={ann.opacity}
                >
                  {ann.rects.map((r, idx) => {
                    const p1 = pdfPointToViewport(currentViewport, { x: r.x1, y: r.y1 });
                    const p2 = pdfPointToViewport(currentViewport, { x: r.x2, y: r.y2 });
                    const x = Math.min(p1.x, p2.x);
                    const y = Math.min(p1.y, p2.y);
                    const w = Math.max(1, Math.abs(p2.x - p1.x));
                    const h = Math.max(1, Math.abs(p2.y - p1.y));
                    return (
                      <rect
                        key={idx}
                        x={x}
                        y={y}
                        width={w}
                        height={h}
                        rx={2}
                        fill={ann.color}
                      />
                    );
                  })}
                </g>
              );
            }

            const vpPoints = ann.points.map((pt) => pdfPointToViewport(currentViewport, pt));
            const d = buildSmoothSvgPath(vpPoints);
            if (!d) return null;
            return (
              <path
                key={ann.id}
                d={d}
                fill="none"
                stroke={ann.color}
                strokeOpacity={ann.opacity}
                strokeWidth={Math.max(1, ann.strokeWidth * scale)}
                strokeLinecap="round"
                strokeLinejoin="round"
                style={{
                  mixBlendMode: ann.tool === 'highlighter' ? 'multiply' : 'normal',
                }}
              />
            );
          })}
          <path
            ref={liveStrokePathRef}
            fill="none"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )}
      <div
        ref={textLayerRef}
        className={`textLayer ${isTextHighlightTool ? 'text-highlight-cursor' : ''}`}
        style={{ pointerEvents: allowNativeTextSelect ? 'auto' : 'none' }}
      />
      {allLinks.length > 0 && (
        <div
          className={`pdf-link-layer ${
            ocrMode || altHeld || normalizedMarquee || activeTool !== 'none' ? 'is-disabled' : ''
          }`}
        >
          {allLinks.map((link) => {
            const label =
              link.kind === 'external' && link.url
                ? link.url
                : 'Jump to destination in document';
            return (
              <a
                key={link.id}
                href={link.kind === 'external' && link.url ? link.url : '#'}
                className={`pdf-link-hit ${link.source === 'text' ? 'pdf-link-hit--text' : ''}`}
                style={{
                  left: `${link.rect.left * 100}%`,
                  top: `${link.rect.top * 100}%`,
                  width: `${link.rect.width * 100}%`,
                  height: `${link.rect.height * 100}%`,
                }}
                draggable={false}
                title={label}
                aria-label={label}
                onMouseDown={(e) => {
                  if (e.button === 0) e.stopPropagation();
                }}
                onClick={(e) => handleLinkClick(e, link)}
              />
            );
          })}
        </div>
      )}
      {ocrMatches.length > 0 && (
        <div className="ocr-search-layer" aria-hidden="true">
          {ocrMatches.map((match, matchIdx) => {
            const isActive = activeMatch === match;
            return match.ocrBoxes!.map((box, boxIdx) => {
              const attachRef = isActive && boxIdx === 0;
              return (
                <div
                  key={`${matchIdx}-${boxIdx}`}
                  ref={attachRef ? activeOcrBoxRef : undefined}
                  className={`ocr-search-box ${isActive ? 'ocr-search-box-active' : ''}`}
                  style={{
                    left: `${box.x * 100}%`,
                    top: `${box.y * 100}%`,
                    width: `${box.width * 100}%`,
                    height: `${box.height * 100}%`,
                  }}
                />
              );
            });
          })}
        </div>
      )}
      {selectionPill && activeTool === 'none' && (
        <div
          className="selection-highlight-pill"
          style={{ left: selectionPill.x, top: selectionPill.y }}
          onMouseDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
        >
          <button
            type="button"
            className="selection-pill-btn"
            onClick={() => commitTextSelectionHighlight(true)}
            title="Highlight selected text"
          >
            <span
              className="selection-pill-dot"
              style={{ background: highlighterColor }}
            />
            <Highlighter size={13} />
            <span>Highlight</span>
          </button>
          <button
            type="button"
            className="selection-pill-btn"
            onClick={() => {
              const txt = window.getSelection()?.toString();
              if (txt) {
                window.electronAPI?.writeClipboardText?.(txt).catch(() => {});
              }
              window.getSelection()?.removeAllRanges();
              setSelectionPill(null);
            }}
            title="Copy selected text"
          >
            <Copy size={12} />
          </button>
        </div>
      )}
      {(isFreehandDrawTool || isEraserTool) && (
        <div
          className={`annotation-interaction-overlay ${
            isEraserTool
              ? 'cursor-eraser'
              : activeTool === 'highlighter'
                ? 'cursor-highlighter'
                : 'cursor-marker'
          }`}
          onPointerDown={isEraserTool ? beginEraserDrag : beginInkStroke}
        />
      )}
      {((ocrMode && !altHeld) || normalizedMarquee) && (
        <div
          className="ocr-overlay"
          onMouseDown={(e) => {
            if (e.button !== 0 || e.altKey || dragSessionRef.current) return;
            beginMarqueeDrag(e.clientX, e.clientY, true);
          }}
        >
          {normalizedMarquee && (
            <div
              className="ocr-marquee"
              style={{
                left: normalizedMarquee.left,
                top: normalizedMarquee.top,
                width: normalizedMarquee.width,
                height: normalizedMarquee.height,
              }}
            />
          )}
        </div>
      )}
    </div>
  );
});
