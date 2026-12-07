import { useEffect, useState, useCallback, useRef } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { LoadedPdfFile, OcrSearchBox, OcrWordBox, SearchMatch } from '../types/pdf';
import {
  findNormalizedPageMatches,
  findOcrPageMatches,
  type PdfTextPiece,
} from '../utils/bengaliNormalize';

const IMAGE_OPS = new Set<number>([
  pdfjsLib.OPS.paintImageXObject,
  pdfjsLib.OPS.paintImageMaskXObject,
  pdfjsLib.OPS.paintImageXObjectRepeat,
  pdfjsLib.OPS.paintImageMaskXObjectRepeat,
  pdfjsLib.OPS.paintImageMaskXObjectGroup,
]);

function getTextMatchBoxes(
  matches: SearchMatch[],
  items: PdfTextPiece[],
  unitVp: pdfjsLib.PageViewport
): OcrSearchBox[] {
  const boxes: OcrSearchBox[] = [];
  if (!matches.length || !items.length || unitVp.width <= 0 || unitVp.height <= 0) {
    return boxes;
  }

  for (const match of matches) {
    for (const r of match.ranges) {
      const item = items[r.itemIndex];
      if (!item || !item.str) continue;
      const fontH = Math.hypot(item.transform[2], item.transform[3]) || 10;
      const totalLen = Math.max(1, item.str.length);
      const startFrac = Math.max(0, Math.min(1, r.start / totalLen));
      const endFrac = Math.max(startFrac, Math.min(1, r.end / totalLen));
      const x0 = item.transform[4] + item.width * startFrac;
      const x1 = item.transform[4] + item.width * endFrac;
      const y0 = item.transform[5] - fontH * 0.25;
      const y1 = item.transform[5] + fontH * 0.85;
      const [vx0, vy0, vx1, vy1] = unitVp.convertToViewportRectangle([x0, y0, x1, y1]);
      boxes.push({
        x: Math.min(vx0, vx1) / unitVp.width,
        y: Math.min(vy0, vy1) / unitVp.height,
        width: Math.max(0.002, Math.abs(vx1 - vx0) / unitVp.width),
        height: Math.max(0.002, Math.abs(vy1 - vy0) / unitVp.height),
      });
    }
  }
  return boxes;
}

function boxesOverlapText(ocrBoxes: OcrSearchBox[], textBoxes: OcrSearchBox[]): boolean {
  if (!textBoxes.length) return false;
  const pad = 0.004;
  for (const a of ocrBoxes) {
    const aArea = Math.max(1e-7, a.width * a.height);
    for (const b of textBoxes) {
      const ix0 = Math.max(a.x, b.x - pad);
      const iy0 = Math.max(a.y, b.y - pad);
      const ix1 = Math.min(a.x + a.width, b.x + b.width + pad);
      const iy1 = Math.min(a.y + a.height, b.y + b.height + pad);
      if (ix1 > ix0 && iy1 > iy0) {
        const interArea = (ix1 - ix0) * (iy1 - iy0);
        if (interArea / aArea >= 0.3) {
          return true;
        }
      }
    }
  }
  return false;
}

export interface PasswordPromptState {
  fileName: string;
  incorrect: boolean;
  submitting: boolean;
}

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const PDF_RANGE_CHUNK_SIZE = 256 * 1024;

class ElectronPdfRangeTransport extends pdfjsLib.PDFDataRangeTransport {
  private readonly filePath: string;
  private readonly onReadError?: (err: Error) => void;
  private aborted = false;

  constructor(
    length: number,
    initialData: Uint8Array,
    filePath: string,
    onReadError?: (err: Error) => void
  ) {
    super(length, initialData, false);
    this.filePath = filePath;
    this.onReadError = onReadError;
  }

  requestDataRange(begin: number, end: number) {
    if (this.aborted) return;
    window.electronAPI
      ?.readPdfRange(this.filePath, begin, end)
      .then((chunk) => {
        if (this.aborted) return;
        const expectedMin = end > begin ? 1 : 0;
        if (!chunk || chunk.byteLength < expectedMin) {
          this.abort();
          this.onReadError?.(new Error('Failed to read PDF data from disk'));
          return;
        }
        this.onDataRange(begin, chunk);
      })
      .catch((err) => {
        if (this.aborted) return;
        this.abort();
        this.onReadError?.(
          err instanceof Error ? err : new Error('Failed to read PDF data from disk')
        );
      });
  }

  abort() {
    this.aborted = true;
    super.abort();
  }
}

export function usePdfDocument(
  requestedFile: LoadedPdfFile | null,
  onBeforeActivate?: (file: LoadedPdfFile) => void
) {
  const [activeFile, setActiveFile] = useState<LoadedPdfFile | null>(null);
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [passwordPrompt, setPasswordPrompt] = useState<PasswordPromptState | null>(null);
  const passwordCallbackRef = useRef<((password: string) => void) | null>(null);
  const onBeforeActivateRef = useRef(onBeforeActivate);
  onBeforeActivateRef.current = onBeforeActivate;
  const committedRef = useRef<{
    file: LoadedPdfFile;
    doc: pdfjsLib.PDFDocumentProxy;
  } | null>(null);
  const pageTextCacheRef = useRef<{
    doc: pdfjsLib.PDFDocumentProxy | null;
    pages: Map<number, { items: PdfTextPiece[]; hasText: boolean; hasImages?: boolean }>;
  }>({ doc: null, pages: new Map() });
  const ocrPageCacheRef = useRef<{
    doc: pdfjsLib.PDFDocumentProxy | null;
    pages: Map<number, { rotation: number; words: OcrWordBox[] }>;
  }>({ doc: null, pages: new Map() });
  const inFlightOcrRef = useRef<{
    doc: pdfjsLib.PDFDocumentProxy | null;
    tasks: Map<string, Promise<OcrWordBox[]>>;
  }>({ doc: null, tasks: new Map() });

  useEffect(() => {
    return () => {
      const prev = committedRef.current;
      committedRef.current = null;
      prev?.doc.destroy().catch(() => {});
    };
  }, []);

  useEffect(() => {
    passwordCallbackRef.current = null;
    setPasswordPrompt(null);

    if (!requestedFile || (!requestedFile.data && !requestedFile.initialChunk)) {
      const prev = committedRef.current;
      committedRef.current = null;
      prev?.doc.destroy().catch(() => {});
      setActiveFile(null);
      setPdfDoc(null);
      setNumPages(0);
      setLoading(false);
      setError(null);
      return;
    }

    if (committedRef.current && committedRef.current.file === requestedFile) {
      setLoading(false);
      setError(null);
      return;
    }

    let cancelled = false;
    let activeTask: pdfjsLib.PDFDocumentLoadingTask | null = null;

    async function loadDocument(file: LoadedPdfFile) {
      setLoading(true);
      setError(null);
      const rangeErrHolder: { current: Error | null } = { current: null };
      let committedDoc: pdfjsLib.PDFDocumentProxy | null = null;
      try {
        if (file.initialChunk && file.path && window.electronAPI?.readPdfRange) {
          const initialCopy = new Uint8Array(file.initialChunk);
          const transport = new ElectronPdfRangeTransport(
            file.size,
            initialCopy,
            file.path,
            (err) => {
              if (cancelled || rangeErrHolder.current) return;
              rangeErrHolder.current = err;
              if (committedDoc) {
                if (committedRef.current?.doc === committedDoc) {
                  committedRef.current = null;
                }
                committedDoc.destroy().catch(() => {});
                pageTextCacheRef.current = { doc: null, pages: new Map() };
                ocrPageCacheRef.current = { doc: null, pages: new Map() };
                inFlightOcrRef.current = { doc: null, tasks: new Map() };
                setError(err.message);
                setActiveFile(null);
                setPdfDoc(null);
                setNumPages(0);
              } else {
                activeTask?.destroy().catch(() => {});
              }
            }
          );
          activeTask = pdfjsLib.getDocument({
            length: file.size,
            range: transport,
            rangeChunkSize: PDF_RANGE_CHUNK_SIZE,
            disableStream: true,
            disableAutoFetch: true,
            disableRange: false,
          });
        } else if (file.data) {
          // Clone buffer because PDF.js transfers ownership to the worker
          const copy = new Uint8Array(file.data);
          activeTask = pdfjsLib.getDocument({ data: copy });
        } else {
          throw new Error('No PDF data available');
        }

        activeTask.onPassword = (updatePassword: (password: string) => void, reason: number) => {
          if (cancelled) return;
          passwordCallbackRef.current = updatePassword;
          setLoading(false);
          setPasswordPrompt({
            fileName: file.name,
            incorrect: reason === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD,
            submitting: false,
          });
        };

        const doc = await activeTask.promise;
        if (cancelled) {
          await doc.destroy();
          return;
        }
        if (rangeErrHolder.current) {
          await doc.destroy();
          throw rangeErrHolder.current;
        }
        committedDoc = doc;
        passwordCallbackRef.current = null;
        setPasswordPrompt(null);
        const prev = committedRef.current;
        if (prev && prev.doc !== doc) {
          prev.doc.destroy().catch(() => {});
        }
        committedRef.current = { file, doc };
        onBeforeActivateRef.current?.(file);
        pageTextCacheRef.current = { doc, pages: new Map() };
        ocrPageCacheRef.current = { doc, pages: new Map() };
        inFlightOcrRef.current = { doc, tasks: new Map() };
        setActiveFile(file);
        setPdfDoc(doc);
        setNumPages(doc.numPages);
      } catch (err) {
        if (!cancelled) {
          passwordCallbackRef.current = null;
          setPasswordPrompt(null);
          const prev = committedRef.current;
          committedRef.current = null;
          prev?.doc.destroy().catch(() => {});
          pageTextCacheRef.current = { doc: null, pages: new Map() };
          ocrPageCacheRef.current = { doc: null, pages: new Map() };
          inFlightOcrRef.current = { doc: null, tasks: new Map() };
          const msg = rangeErrHolder.current
            ? rangeErrHolder.current.message
            : err instanceof Error
              ? err.message
              : 'Failed to load PDF';
          setError(msg);
          setActiveFile(null);
          setPdfDoc(null);
          setNumPages(0);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    loadDocument(requestedFile);

    return () => {
      cancelled = true;
      passwordCallbackRef.current = null;
      activeTask?.destroy().catch(() => {});
    };
  }, [requestedFile]);

  const submitPassword = useCallback((password: string) => {
    const callback = passwordCallbackRef.current;
    if (!callback) return;
    passwordCallbackRef.current = null;
    setLoading(true);
    setPasswordPrompt((prev) => (prev ? { ...prev, submitting: true } : prev));
    callback(password);
  }, []);

  const searchText = useCallback(
    async (
      query: string,
      options?: {
        startPage?: number;
        shouldCancel?: () => boolean;
        onProgress?: (update: {
          matches: SearchMatch[];
          hasExtractableText: boolean;
          imagePages: number[];
          done: boolean;
        }) => void;
      }
    ): Promise<{ matches: SearchMatch[]; hasExtractableText: boolean; imagePages: number[] }> => {
      if (!pdfDoc || !query.trim()) {
        return { matches: [], hasExtractableText: true, imagePages: [] };
      }

      const needle = query.trim();
      const total = pdfDoc.numPages;
      const startPage = Math.max(1, Math.min(total, options?.startPage ?? 1));
      const shouldCancel = options?.shouldCancel;
      const onProgress = options?.onProgress;

      if (pageTextCacheRef.current.doc !== pdfDoc) {
        pageTextCacheRef.current = { doc: pdfDoc, pages: new Map() };
      }
      const cache = pageTextCacheRef.current.pages;

      const scanOrder: number[] = [];
      for (let p = startPage; p <= total; p++) scanOrder.push(p);
      for (let p = 1; p < startPage; p++) scanOrder.push(p);

      const hitsByPage = new Map<number, SearchMatch[]>();
      const imagePageSet = new Set<number>();
      let hasExtractableText = false;
      let lastFlushTime = performance.now();
      let dirtySinceFlush = false;

      const collectSortedMatches = () => {
        const sorted: SearchMatch[] = [];
        for (let p = 1; p <= total; p++) {
          const pageHits = hitsByPage.get(p);
          if (pageHits) sorted.push(...pageHits);
        }
        return sorted;
      };

      const collectImagePages = () => {
        const list: number[] = [];
        for (let p = 1; p <= total; p++) {
          if (imagePageSet.has(p)) list.push(p);
        }
        return list;
      };

      for (let idx = 0; idx < scanOrder.length; idx++) {
        if (shouldCancel?.()) return { matches: [], hasExtractableText: true, imagePages: [] };
        const p = scanOrder[idx];

        let cached = cache.get(p);
        const wasUncached = !cached;
        if (!cached) {
          const page = await pdfDoc.getPage(p);
          if (shouldCancel?.()) return { matches: [], hasExtractableText: true, imagePages: [] };
          const content = await page.getTextContent();
          if (shouldCancel?.()) return { matches: [], hasExtractableText: true, imagePages: [] };

          const items = content.items.filter(
            (item): item is typeof item & PdfTextPiece => 'str' in item
          );
          const hasText = items.some((item) => item.str.trim().length > 0);
          cached = { items, hasText };
          cache.set(p, cached);
        }

        if (cached.hasImages) {
          imagePageSet.add(p);
        }

        if (cached.hasText) {
          hasExtractableText = true;
          const pageHits = findNormalizedPageMatches(cached.items, needle);
          if (pageHits.length > 0) {
            hitsByPage.set(
              p,
              pageHits.map((hit) => ({
                pageNumber: p,
                itemIndices: hit.itemIndices,
                ranges: hit.ranges,
                query: needle,
              }))
            );
            dirtySinceFlush = true;
          }
        }

        const now = performance.now();
        const isLast = idx === scanOrder.length - 1;
        if (!isLast && now - lastFlushTime >= 24) {
          if (dirtySinceFlush && onProgress) {
            onProgress({
              matches: collectSortedMatches(),
              hasExtractableText,
              imagePages: collectImagePages(),
              done: false,
            });
            dirtySinceFlush = false;
          }
          lastFlushTime = now;
          if (wasUncached) {
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            if (shouldCancel?.()) return { matches: [], hasExtractableText: true, imagePages: [] };
          }
        }
      }

      const finalMatches = collectSortedMatches();
      const imagePages = collectImagePages();
      onProgress?.({
        matches: finalMatches,
        hasExtractableText,
        imagePages,
        done: true,
      });
      return { matches: finalMatches, hasExtractableText, imagePages };
    },
    [pdfDoc]
  );

  const searchWithOcr = useCallback(
    async (
      query: string,
      options?: {
        startPage?: number;
        rotation?: number;
        pagesToScan?: number[];
        existingTextMatches?: SearchMatch[];
        shouldCancel?: () => boolean;
        onProgress?: (update: {
          matches: SearchMatch[];
          scannedPages: number;
          totalPages: number;
          done: boolean;
        }) => void;
      }
    ): Promise<SearchMatch[]> => {
      if (!pdfDoc || !query.trim() || !window.electronAPI?.recognizeSearchPage) {
        return options?.existingTextMatches ?? [];
      }

      const needle = query.trim();
      const total = pdfDoc.numPages;
      const startPage = Math.max(1, Math.min(total, options?.startPage ?? 1));
      const rotation = options?.rotation ?? 0;
      const shouldCancel = options?.shouldCancel;
      const onProgress = options?.onProgress;

      if (ocrPageCacheRef.current.doc !== pdfDoc) {
        ocrPageCacheRef.current = { doc: pdfDoc, pages: new Map() };
      }
      if (inFlightOcrRef.current.doc !== pdfDoc) {
        inFlightOcrRef.current = { doc: pdfDoc, tasks: new Map() };
      }
      const cache = ocrPageCacheRef.current.pages;
      const inFlight = inFlightOcrRef.current.tasks;

      const targetPages =
        options?.pagesToScan && options.pagesToScan.length > 0
          ? options.pagesToScan
          : Array.from({ length: total }, (_, i) => i + 1);
      const forward = targetPages.filter((p) => p >= startPage);
      const wrap = targetPages.filter((p) => p < startPage);
      const scanOrder = [...forward, ...wrap];

      const hitsByPage = new Map<number, SearchMatch[]>();
      for (const m of options?.existingTextMatches ?? []) {
        const list = hitsByPage.get(m.pageNumber);
        if (list) list.push(m);
        else hitsByPage.set(m.pageNumber, [m]);
      }

      const collectSortedMatches = () => {
        const sorted: SearchMatch[] = [];
        for (let p = 1; p <= total; p++) {
          const pageHits = hitsByPage.get(p);
          if (pageHits) sorted.push(...pageHits);
        }
        return sorted;
      };

      for (let idx = 0; idx < scanOrder.length; idx++) {
        if (shouldCancel?.()) return [];
        const p = scanOrder[idx];

        let cached = cache.get(p);
        let pageProxy: pdfjsLib.PDFPageProxy | null = null;
        if (!cached || cached.rotation !== rotation) {
          const taskKey = `${p}:${rotation}`;
          let task = inFlight.get(taskKey);
          if (!task) {
            task = (async () => {
              const page = await pdfDoc.getPage(p);
              let textCached = pageTextCacheRef.current.doc === pdfDoc
                ? pageTextCacheRef.current.pages.get(p)
                : undefined;

              if (textCached?.hasText) {
                if (textCached.hasImages === undefined) {
                  const opList = await page.getOperatorList({ intent: 'print' });
                  textCached.hasImages = opList.fnArray.some((op) => IMAGE_OPS.has(op));
                }
                if (!textCached.hasImages) {
                  cache.set(p, { rotation, words: [] });
                  return [];
                }
              }

              const unitVp = page.getViewport({ scale: 1, rotation });
              const ocrScale = Math.min(
                2.4,
                Math.max(1.4, 1650 / Math.max(1, unitVp.width, unitVp.height))
              );
              const vp = page.getViewport({ scale: ocrScale, rotation });

              const canvas = document.createElement('canvas');
              canvas.width = Math.max(1, Math.floor(vp.width));
              canvas.height = Math.max(1, Math.floor(vp.height));
              let words: OcrWordBox[] = [];

              try {
                const ctx = canvas.getContext('2d');
                if (ctx) {
                  await page.render({
                    canvasContext: ctx,
                    viewport: vp,
                    intent: 'print',
                    background: '#ffffff',
                  }).promise;

                  const blob = await new Promise<Blob | null>((resolve) =>
                    canvas.toBlob((b) => resolve(b), 'image/png')
                  );
                  if (blob) {
                    const pngBytes = new Uint8Array(await blob.arrayBuffer());
                    const res = await window.electronAPI!.recognizeSearchPage({
                      pngBytes,
                      width: canvas.width,
                      height: canvas.height,
                    });
                    if (res?.error) {
                      throw new Error(res.error);
                    }
                    words = res?.words ?? [];
                  }
                }
              } finally {
                canvas.width = 0;
                canvas.height = 0;
              }

              cache.set(p, { rotation, words });
              return words;
            })().finally(() => {
              inFlight.delete(taskKey);
            });
            inFlight.set(taskKey, task);
          }

          const words = await task;
          if (shouldCancel?.()) return [];
          cached = { rotation, words };
        }

        const existingPageMatches = hitsByPage.get(p) ?? [];
        let textBoxes: OcrSearchBox[] = [];
        if (existingPageMatches.length > 0) {
          const textCache = pageTextCacheRef.current.pages.get(p);
          if (textCache) {
            if (!pageProxy) {
              pageProxy = await pdfDoc.getPage(p);
              if (shouldCancel?.()) return [];
            }
            const unitVp = pageProxy.getViewport({ scale: 1, rotation });
            textBoxes = getTextMatchBoxes(existingPageMatches, textCache.items, unitVp);
          }
        }

        const ocrHits = findOcrPageMatches(cached.words, needle);
        const uniqueOcrMatches: SearchMatch[] = [];
        for (const ocrBoxes of ocrHits) {
          if (boxesOverlapText(ocrBoxes, textBoxes)) continue;
          uniqueOcrMatches.push({
            pageNumber: p,
            itemIndices: [],
            ranges: [],
            ocrBoxes,
            query: needle,
          });
        }

        if (uniqueOcrMatches.length > 0) {
          hitsByPage.set(p, [...existingPageMatches, ...uniqueOcrMatches]);
        }

        onProgress?.({
          matches: collectSortedMatches(),
          scannedPages: idx + 1,
          totalPages: scanOrder.length,
          done: idx === scanOrder.length - 1,
        });
      }

      return collectSortedMatches();
    },
    [pdfDoc]
  );

  return {
    activeFile,
    pdfDoc,
    numPages,
    loading,
    error,
    passwordPrompt,
    submitPassword,
    searchText,
    searchWithOcr,
  };
}
