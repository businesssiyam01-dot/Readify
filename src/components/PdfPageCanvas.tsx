import React, { useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import type { OcrPayload, SearchMatch } from '../types/pdf';
import { schedulePdfRender } from '../utils/renderQueue';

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
  const [textVersion, setTextVersion] = useState(0);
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
  const isInViewportRef = useRef(isPriorityPage);
  const isNearBufferRef = useRef(isPriorityPage);
  const leftPressRef = useRef<{
    startX: number;
    startY: number;
    activeDrag: boolean;
    startedInOcrMode: boolean;
  } | null>(null);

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
    lastRenderedRef.current = null;
    textBuiltForRef.current = null;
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
  }, [pdfDoc, pageNumber, renderScale, rotation, isNearViewport, renderVersion, altHeld, pageMatches.length]);

  // Apply normalized search highlights across fragmented PDF.js TextLayer spans
  useEffect(() => {
    const spans = textDivsRef.current;
    if (!spans.length) return;

    for (const span of spans) {
      span.classList.remove('search-hit', 'search-hit-active');
    }

    for (const match of pageMatches) {
      for (const idx of match.itemIndices) {
        spans[idx]?.classList.add('search-hit');
      }
    }

    if (activeMatch?.pageNumber === pageNumber) {
      let firstActive: HTMLElement | null = null;
      for (const idx of activeMatch.itemIndices) {
        const span = spans[idx];
        if (span) {
          span.classList.add('search-hit-active');
          if (!firstActive) firstActive = span;
        }
      }
      firstActive?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [pageMatches, activeMatch, pageNumber, textVersion]);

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

  // Crop selected box at ~300 DPI with background cleanup for crisp Bengali+English OCR
  const captureOcrRegion = async (rect: SelectionRect): Promise<boolean> => {
    const left = Math.min(rect.startX, rect.endX);
    const top = Math.min(rect.startY, rect.endY);
    const width = Math.abs(rect.endX - rect.startX);
    const height = Math.abs(rect.endY - rect.startY);
    if (width < 12 || height < 12) return false;

    const page = await pdfDoc.getPage(pageNumber);
    const ocrScale = Math.max(4.0, scale * 2.5);
    const hiViewport = page.getViewport({ scale: ocrScale, rotation });

    const fullCanvas = document.createElement('canvas');
    fullCanvas.width = Math.floor(hiViewport.width);
    fullCanvas.height = Math.floor(hiViewport.height);
    const fullCtx = fullCanvas.getContext('2d');
    if (!fullCtx) return false;

    const cropCanvas = document.createElement('canvas');
    try {
      await page.render({ canvasContext: fullCtx, viewport: hiViewport }).promise;

      const ratio = ocrScale / scale;
      const pad = 28;
      const sx = Math.max(0, Math.floor(left * ratio));
      const sy = Math.max(0, Math.floor(top * ratio));
      const sw = Math.min(fullCanvas.width - sx, Math.ceil(width * ratio));
      const sh = Math.min(fullCanvas.height - sy, Math.ceil(height * ratio));
      if (sw <= 0 || sh <= 0) return false;

      cropCanvas.width = sw + pad * 2;
      cropCanvas.height = sh + pad * 2;
      const cropCtx = cropCanvas.getContext('2d');
      if (!cropCtx) return false;

      // Sample top-left pixel so padding matches before normalization
      const corner = fullCtx.getImageData(sx, sy, 1, 1).data;
      cropCtx.fillStyle = `rgb(${corner[0]}, ${corner[1]}, ${corner[2]})`;
      cropCtx.fillRect(0, 0, cropCanvas.width, cropCanvas.height);
      cropCtx.drawImage(fullCanvas, sx, sy, sw, sh, pad, pad, sw, sh);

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
      fullCanvas.width = 0;
      fullCanvas.height = 0;
      cropCanvas.width = 0;
      cropCanvas.height = 0;
    }
  };

  const getRelativePoint = (e: React.MouseEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(box.width, e.clientX - box.left)),
      y: Math.max(0, Math.min(box.height, e.clientY - box.top)),
    };
  };

  const handlePageMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 || e.altKey || ocrMode) return;
    const pt = getRelativePoint(e);
    leftPressRef.current = {
      startX: pt.x,
      startY: pt.y,
      activeDrag: false,
      startedInOcrMode: ocrMode,
    };
  };

  const handlePageMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const press = leftPressRef.current;
    if (!press) return;
    const pt = getRelativePoint(e);
    const dist = Math.hypot(pt.x - press.startX, pt.y - press.startY);

    if (!press.activeDrag && dist >= 6) {
      press.activeDrag = true;
      window.getSelection()?.removeAllRanges();
      onActivateOcrMode();
      setMarquee({ startX: press.startX, startY: press.startY, endX: pt.x, endY: pt.y });
    } else if (press.activeDrag) {
      setMarquee((prev) => (prev ? { ...prev, endX: pt.x, endY: pt.y } : null));
    }
  };

  const finishLeftDrag = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.type === 'mouseup' && e.button !== 0) return;
    if (!leftPressRef.current) return;
    const { activeDrag: wasActive, startedInOcrMode } = leftPressRef.current;
    leftPressRef.current = null;

    if (wasActive) {
      const finished = marquee;
      setMarquee(null);
      if (!finished) {
        if (!startedInOcrMode) onCancelOcrMode?.();
        return;
      }
      captureOcrRegion(finished)
        .then((captured) => {
          if (!captured && !startedInOcrMode) onCancelOcrMode?.();
        })
        .catch(() => {
          if (!startedInOcrMode) onCancelOcrMode?.();
        });
    }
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

  return (
    <div
      ref={containerRef}
      className="pdf-page-shell"
      style={{ width: dimensions.width, height: dimensions.height }}
      data-page-number={pageNumber}
      onMouseDown={handlePageMouseDown}
      onMouseMove={handlePageMouseMove}
      onMouseUp={finishLeftDrag}
      onMouseLeave={finishLeftDrag}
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
      {((ocrMode && !altHeld) || normalizedMarquee) && (
        <div
          className="ocr-overlay"
          onMouseDown={(e) => {
            if (e.button !== 0 || e.altKey || leftPressRef.current) return;
            window.getSelection()?.removeAllRanges();
            const pt = getRelativePoint(e);
            setMarquee({ startX: pt.x, startY: pt.y, endX: pt.x, endY: pt.y });
          }}
          onMouseMove={(e) => {
            if (!marquee || leftPressRef.current) return;
            const pt = getRelativePoint(e);
            setMarquee((prev) => (prev ? { ...prev, endX: pt.x, endY: pt.y } : null));
          }}
          onMouseUp={(e) => {
            if (e.button !== 0 || !marquee || leftPressRef.current) return;
            const finished = marquee;
            setMarquee(null);
            captureOcrRegion(finished).catch(() => {});
          }}
          onMouseLeave={() => {
            if (!marquee || leftPressRef.current) return;
            const finished = marquee;
            setMarquee(null);
            captureOcrRegion(finished).catch(() => {});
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
