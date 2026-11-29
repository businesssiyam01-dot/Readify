import { useEffect, useState, useCallback, useRef } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { LoadedPdfFile, OutlineNode, SearchMatch } from '../types/pdf';
import { findNormalizedPageMatches, type PdfTextPiece } from '../utils/bengaliNormalize';

export interface PasswordPromptState {
  fileName: string;
  incorrect: boolean;
  submitting: boolean;
}

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const PDF_RANGE_CHUNK_SIZE = 256 * 1024;

class ElectronPdfRangeTransport extends pdfjsLib.PDFDataRangeTransport {
  private readonly filePath: string;
  private aborted = false;

  constructor(length: number, initialData: Uint8Array, filePath: string) {
    super(length, initialData, false);
    this.filePath = filePath;
  }

  requestDataRange(begin: number, end: number) {
    if (this.aborted) return;
    window.electronAPI
      ?.readPdfRange(this.filePath, begin, end)
      .then((chunk) => {
        if (!this.aborted && chunk) {
          this.onDataRange(begin, chunk);
        }
      })
      .catch(() => {});
  }

  abort() {
    this.aborted = true;
    super.abort();
  }
}

async function resolveOutline(
  pdf: pdfjsLib.PDFDocumentProxy,
  rawItems: Awaited<ReturnType<pdfjsLib.PDFDocumentProxy['getOutline']>>
): Promise<OutlineNode[]> {
  if (!rawItems || rawItems.length === 0) return [];

  const nodes: OutlineNode[] = [];
  for (const item of rawItems) {
    let pageNumber: number | null = null;
    try {
      if (item.dest) {
        const dest =
          typeof item.dest === 'string'
            ? await pdf.getDestination(item.dest)
            : item.dest;
        if (Array.isArray(dest) && dest[0]) {
          const pageIndex = await pdf.getPageIndex(dest[0]);
          pageNumber = pageIndex + 1;
        }
      }
    } catch {
      pageNumber = null;
    }

    const children = item.items?.length
      ? await resolveOutline(pdf, item.items)
      : [];

    nodes.push({
      title: item.title || 'Untitled',
      pageNumber,
      items: children,
    });
  }
  return nodes;
}

export function usePdfDocument(loadedFile: LoadedPdfFile | null) {
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [outline, setOutline] = useState<OutlineNode[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [passwordPrompt, setPasswordPrompt] = useState<PasswordPromptState | null>(null);
  const passwordCallbackRef = useRef<((password: string) => void) | null>(null);

  useEffect(() => {
    passwordCallbackRef.current = null;
    setPasswordPrompt(null);

    if (!loadedFile || (!loadedFile.data && !loadedFile.initialChunk)) {
      setPdfDoc(null);
      setNumPages(0);
      setOutline([]);
      setLoading(false);
      setError(null);
      return;
    }

    let cancelled = false;
    let activeTask: pdfjsLib.PDFDocumentLoadingTask | null = null;

    async function loadDocument(file: LoadedPdfFile) {
      setLoading(true);
      setError(null);
      try {
        if (file.initialChunk && file.path && window.electronAPI?.readPdfRange) {
          const initialCopy = new Uint8Array(file.initialChunk);
          const transport = new ElectronPdfRangeTransport(file.size, initialCopy, file.path);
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
        passwordCallbackRef.current = null;
        setPasswordPrompt(null);
        setPdfDoc(doc);
        setNumPages(doc.numPages);

        const rawOutline = await doc.getOutline().catch(() => null);
        if (!cancelled && rawOutline) {
          const parsed = await resolveOutline(doc, rawOutline);
          if (!cancelled) setOutline(parsed);
        } else if (!cancelled) {
          setOutline([]);
        }
      } catch (err) {
        if (!cancelled) {
          passwordCallbackRef.current = null;
          setPasswordPrompt(null);
          setError(err instanceof Error ? err.message : 'Failed to load PDF');
          setPdfDoc(null);
          setNumPages(0);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    loadDocument(loadedFile);

    return () => {
      cancelled = true;
      passwordCallbackRef.current = null;
      activeTask?.destroy().catch(() => {});
    };
  }, [loadedFile]);

  const submitPassword = useCallback((password: string) => {
    const callback = passwordCallbackRef.current;
    if (!callback) return;
    passwordCallbackRef.current = null;
    setLoading(true);
    setPasswordPrompt((prev) => (prev ? { ...prev, submitting: true } : prev));
    callback(password);
  }, []);

  const searchText = useCallback(
    async (query: string, shouldCancel?: () => boolean): Promise<SearchMatch[]> => {
      if (!pdfDoc || !query.trim()) return [];
      const needle = query.trim();
      const matches: SearchMatch[] = [];

      for (let p = 1; p <= pdfDoc.numPages; p++) {
        if (shouldCancel?.()) return [];
        const page = await pdfDoc.getPage(p);
        if (shouldCancel?.()) return [];
        const content = await page.getTextContent();
        if (shouldCancel?.()) return [];
        const textItems = content.items.filter(
          (item): item is typeof item & PdfTextPiece => 'str' in item
        );
        const pageHits = findNormalizedPageMatches(textItems, needle);
        for (const itemIndices of pageHits) {
          matches.push({ pageNumber: p, itemIndices, query: needle });
        }
      }
      return matches;
    },
    [pdfDoc]
  );

  return {
    pdfDoc,
    numPages,
    outline,
    loading,
    error,
    passwordPrompt,
    submitPassword,
    searchText,
  };
}
