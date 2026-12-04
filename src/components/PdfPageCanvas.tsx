import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import type { OcrPayload, SearchMatch } from '../types/pdf';
import { schedulePdfRender } from '../utils/renderQueue';
import {
  extractPdfAnnotationLinks,
  extractPlainTextLinks,
  openExternalUrl,
  resolveInternalLinkPage,
  type PdfLinkTarget,
} from '../utils/pdfLinks';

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

        renderTask = page.render({ canvasContext: offCtx, viewport });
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

        renderTask = page.render({ canvasContext: ctx, viewport });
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

    const needsImmediateText = altHeld || pageMatches.length > 0;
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
  }, [pdfDoc, pageNumber, renderScale, rotation, isNearViewport, baseRenderVersion, altHeld, pageMatches.length]);

  // Extract embedded PDF link annotations once the page is near viewport and rendered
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
      }

      const links = await extractPdfAnnotationLinks(page, rotation);
      if (!cancelled) {
        setAnnotationLinks(links);
      }
    };

    loadAnnotations().catch(() => {
      if (!cancelled) setAnnotationLinks([]);
    });

    return () => {
      cancelled = true;
    };
  }, [pdfDoc, pageNumber, rotation, isNearViewport, hasBitmap]);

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
    };
  }, []);

  const getRelativeClientPoint = (clientX: number, clientY: number) => {
    const box = containerRef.current?.getBoundingClientRect();
    if (!box) return { x: 0, y: 0 };
    return {
      x: Math.max(0, Math.min(box.width, clientX - box.left)),
      y: Math.max(0, Math.min(box.height, clientY - box.top)),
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
    if (e.button !== 0 || e.altKey || ocrMode) return;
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

  const allowNativeTextSelect = altHeld && !normalizedMarquee;
  const ocrMatches = pageMatches.filter((m) => m.ocrBoxes && m.ocrBoxes.length > 0);
  const allLinks = useMemo(
    () => [...annotationLinks, ...plainTextLinks],
    [annotationLinks, plainTextLinks]
  );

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
      <div
        ref={textLayerRef}
        className="textLayer"
        style={{ pointerEvents: allowNativeTextSelect ? 'auto' : 'none' }}
      />
      {allLinks.length > 0 && (
        <div
          className={`pdf-link-layer ${
            ocrMode || altHeld || normalizedMarquee ? 'is-disabled' : ''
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
