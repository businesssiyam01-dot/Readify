import type * as pdfjsLib from 'pdfjs-dist';

export interface NormalizedLinkRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface PdfLinkTarget {
  id: string;
  kind: 'external' | 'internal';
  source: 'annotation' | 'text';
  rect: NormalizedLinkRect;
  url?: string;
  dest?: string | unknown[];
  action?: string;
}

const ALLOWED_EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);
const PLAIN_URL_REGEX = /\b(?:https?:\/\/|www\.)[^\s<>"{}|\\^`[\]]+/gi;

export function sanitizeExternalUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  const candidate = /^www\./i.test(trimmed) ? `https://${trimmed}` : trimmed;
  try {
    const parsed = new URL(candidate);
    if (!ALLOWED_EXTERNAL_PROTOCOLS.has(parsed.protocol)) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

export async function openExternalUrl(rawUrl: string): Promise<boolean> {
  const safeUrl = sanitizeExternalUrl(rawUrl);
  if (!safeUrl) return false;
  if (window.electronAPI?.openExternalUrl) {
    return window.electronAPI.openExternalUrl(safeUrl);
  }
  window.open(safeUrl, '_blank', 'noopener,noreferrer');
  return true;
}

function normalizeRect(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  pageWidth: number,
  pageHeight: number
): NormalizedLinkRect | null {
  if (pageWidth <= 0 || pageHeight <= 0) return null;
  const left = Math.max(0, Math.min(1, Math.min(x1, x2) / pageWidth));
  const top = Math.max(0, Math.min(1, Math.min(y1, y2) / pageHeight));
  const right = Math.max(0, Math.min(1, Math.max(x1, x2) / pageWidth));
  const bottom = Math.max(0, Math.min(1, Math.max(y1, y2) / pageHeight));
  const width = right - left;
  const height = bottom - top;
  if (width <= 0.001 || height <= 0.001) return null;
  return { left, top, width, height };
}

export async function extractPdfAnnotationLinks(
  page: pdfjsLib.PDFPageProxy,
  rotation: number,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  preloadedAnnotations?: any[]
): Promise<PdfLinkTarget[]> {
  const annotations = preloadedAnnotations ?? (await page.getAnnotations({ intent: 'display' }));
  if (!Array.isArray(annotations) || annotations.length === 0) return [];

  const unitViewport = page.getViewport({ scale: 1, rotation });
  const links: PdfLinkTarget[] = [];

  for (let i = 0; i < annotations.length; i++) {
    const ann = annotations[i];
    if (!ann || ann.subtype !== 'Link' || !Array.isArray(ann.rect) || ann.rect.length !== 4) {
      continue;
    }

    const [x1, y1, x2, y2] = unitViewport.convertToViewportRectangle(ann.rect);
    const rect = normalizeRect(x1, y1, x2, y2, unitViewport.width, unitViewport.height);
    if (!rect) continue;

    const safeUrl = sanitizeExternalUrl(ann.url ?? ann.unsafeUrl);
    if (safeUrl) {
      links.push({
        id: `ann-${ann.id ?? i}`,
        kind: 'external',
        source: 'annotation',
        rect,
        url: safeUrl,
      });
      continue;
    }

    if (ann.dest || ann.action) {
      links.push({
        id: `ann-${ann.id ?? i}`,
        kind: 'internal',
        source: 'annotation',
        rect,
        dest: ann.dest,
        action: typeof ann.action === 'string' ? ann.action : undefined,
      });
    }
  }

  return links;
}

export async function resolveInternalLinkPage(
  pdfDoc: pdfjsLib.PDFDocumentProxy,
  link: Pick<PdfLinkTarget, 'dest' | 'action'>,
  currentPage: number
): Promise<number | null> {
  if (link.action) {
    if (link.action === 'FirstPage') return 1;
    if (link.action === 'LastPage') return pdfDoc.numPages;
    if (link.action === 'PrevPage') return Math.max(1, currentPage - 1);
    if (link.action === 'NextPage') return Math.min(pdfDoc.numPages, currentPage + 1);
  }

  let explicitDest: unknown[] | null = null;
  if (typeof link.dest === 'string') {
    explicitDest = await pdfDoc.getDestination(link.dest);
  } else if (Array.isArray(link.dest)) {
    explicitDest = link.dest;
  }

  if (!explicitDest || explicitDest.length === 0) return null;

  const targetRef = explicitDest[0];
  if (typeof targetRef === 'number' && Number.isFinite(targetRef)) {
    return Math.max(1, Math.min(pdfDoc.numPages, Math.floor(targetRef) + 1));
  }
  if (targetRef && typeof targetRef === 'object') {
    const pageIndex = await pdfDoc.getPageIndex(
      targetRef as Parameters<pdfjsLib.PDFDocumentProxy['getPageIndex']>[0]
    );
    return Math.max(1, Math.min(pdfDoc.numPages, pageIndex + 1));
  }

  return null;
}

function trimUrlTrailingPunctuation(raw: string): string {
  let out = raw.replace(/[.,;:!?'"`]+$/, '');
  while (out.endsWith(')')) {
    const opens = (out.match(/\(/g) ?? []).length;
    const closes = (out.match(/\)/g) ?? []).length;
    if (closes > opens) {
      out = out.slice(0, -1).replace(/[.,;:!?'"`]+$/, '');
    } else {
      break;
    }
  }
  while (out.endsWith(']')) {
    const opens = (out.match(/\[/g) ?? []).length;
    const closes = (out.match(/\]/g) ?? []).length;
    if (closes > opens) {
      out = out.slice(0, -1).replace(/[.,;:!?'"`]+$/, '');
    } else {
      break;
    }
  }
  return out;
}

function overlapRatio(a: NormalizedLinkRect, b: NormalizedLinkRect): number {
  const ix1 = Math.max(a.left, b.left);
  const iy1 = Math.max(a.top, b.top);
  const ix2 = Math.min(a.left + a.width, b.left + b.width);
  const iy2 = Math.min(a.top + a.height, b.top + b.height);
  if (ix2 <= ix1 || iy2 <= iy1) return 0;
  const intersection = (ix2 - ix1) * (iy2 - iy1);
  const areaA = Math.max(1e-9, a.width * a.height);
  return intersection / areaA;
}

function collectTextNodes(root: HTMLElement): Array<{ node: Text; start: number; end: number }> {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const segments: Array<{ node: Text; start: number; end: number }> = [];
  let cursor = 0;
  let current = walker.nextNode();
  while (current) {
    const textNode = current as Text;
    const len = textNode.nodeValue?.length ?? 0;
    if (len > 0) {
      segments.push({ node: textNode, start: cursor, end: cursor + len });
      cursor += len;
    }
    current = walker.nextNode();
  }
  return segments;
}

export function extractPlainTextLinks(
  textDivs: HTMLElement[],
  textLayerEl: HTMLElement,
  existingAnnotationLinks: PdfLinkTarget[]
): PdfLinkTarget[] {
  if (!textDivs.length) return [];
  const layerRect = textLayerEl.getBoundingClientRect();
  if (layerRect.width <= 0 || layerRect.height <= 0) return [];

  const annotationRects = existingAnnotationLinks.map((l) => l.rect);
  const results: PdfLinkTarget[] = [];
  const range = document.createRange();

  for (let spanIdx = 0; spanIdx < textDivs.length; spanIdx++) {
    const span = textDivs[spanIdx];
    const fullText = span.textContent ?? '';
    if (!fullText || (!fullText.includes('http') && !fullText.includes('www.'))) {
      continue;
    }

    const segments = collectTextNodes(span);
    if (segments.length === 0) continue;

    PLAIN_URL_REGEX.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = PLAIN_URL_REGEX.exec(fullText)) !== null) {
      const cleaned = trimUrlTrailingPunctuation(match[0]);
      const safeUrl = sanitizeExternalUrl(cleaned);
      if (!safeUrl) continue;

      const matchStart = match.index;
      const matchEnd = matchStart + cleaned.length;
      const startSeg = segments.find((s) => s.end > matchStart);
      const endSeg = segments.find((s) => s.end >= matchEnd);
      if (!startSeg || !endSeg) continue;

      try {
        range.setStart(startSeg.node, matchStart - startSeg.start);
        range.setEnd(endSeg.node, matchEnd - endSeg.start);
      } catch {
        continue;
      }

      const clientRects = range.getClientRects();
      for (let rIdx = 0; rIdx < clientRects.length; rIdx++) {
        const cr = clientRects[rIdx];
        if (cr.width <= 2 || cr.height <= 2) continue;

        const norm = normalizeRect(
          cr.left - layerRect.left,
          cr.top - layerRect.top,
          cr.right - layerRect.left,
          cr.bottom - layerRect.top,
          layerRect.width,
          layerRect.height
        );
        if (!norm) continue;

        const alreadyCovered = annotationRects.some((annRect) => overlapRatio(norm, annRect) > 0.45);
        if (alreadyCovered) continue;

        results.push({
          id: `txt-${spanIdx}-${matchStart}-${rIdx}`,
          kind: 'external',
          source: 'text',
          rect: norm,
          url: safeUrl,
        });
      }
    }
  }

  return results;
}
