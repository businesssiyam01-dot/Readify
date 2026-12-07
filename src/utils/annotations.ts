import type * as pdfjsLib from 'pdfjs-dist';
import type {
  HighlightAnnotation,
  InkAnnotation,
  PageAnnotation,
  PdfPoint,
  PdfRectCoords,
} from '../types/pdf';

export const HIGHLIGHTER_COLORS = [
  { label: 'Yellow', hex: '#fde047' },
  { label: 'Green', hex: '#4ade80' },
  { label: 'Blue', hex: '#38bdf8' },
  { label: 'Pink', hex: '#f472b6' },
  { label: 'Orange', hex: '#fb923c' },
] as const;

export const HIGHLIGHTER_WIDTHS = [
  { label: 'Thin', value: 12 },
  { label: 'Medium', value: 20 },
  { label: 'Thick', value: 30 },
] as const;

export const HIGHLIGHTER_OPACITY = 0.38;

export const MARKER_COLORS = [
  { label: 'Red', hex: '#ef4444' },
  { label: 'Blue', hex: '#3b82f6' },
  { label: 'Green', hex: '#22c55e' },
  { label: 'Purple', hex: '#a855f7' },
  { label: 'Black', hex: '#18181b' },
  { label: 'White', hex: '#f8fafc' },
] as const;

export const MARKER_WIDTHS = [
  { label: 'Fine', value: 2 },
  { label: 'Medium', value: 4.5 },
  { label: 'Bold', value: 8 },
] as const;

export const MARKER_OPACITY = 0.96;

export function createAnnotationId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
}

export function viewportPointToPdf(
  viewport: pdfjsLib.PageViewport,
  vx: number,
  vy: number
): PdfPoint {
  const [x, y] = viewport.convertToPdfPoint(vx, vy);
  return { x, y };
}

export function pdfPointToViewport(
  viewport: pdfjsLib.PageViewport,
  pt: PdfPoint
): PdfPoint {
  const [x, y] = viewport.convertToViewportPoint(pt.x, pt.y);
  return { x, y };
}

export function buildSmoothSvgPath(points: PdfPoint[]): string {
  if (points.length === 0) return '';
  if (points.length === 1) {
    const p = points[0];
    return `M ${p.x.toFixed(2)} ${p.y.toFixed(2)} L ${(p.x + 0.01).toFixed(2)} ${p.y.toFixed(2)}`;
  }
  if (points.length === 2) {
    return `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)} L ${points[1].x.toFixed(2)} ${points[1].y.toFixed(2)}`;
  }

  const parts: string[] = [`M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`];
  for (let i = 1; i < points.length - 1; i++) {
    const ctrl = points[i];
    const next = points[i + 1];
    const midX = (ctrl.x + next.x) / 2;
    const midY = (ctrl.y + next.y) / 2;
    parts.push(
      `Q ${ctrl.x.toFixed(2)} ${ctrl.y.toFixed(2)} ${midX.toFixed(2)} ${midY.toFixed(2)}`
    );
  }
  const last = points[points.length - 1];
  parts.push(`L ${last.x.toFixed(2)} ${last.y.toFixed(2)}`);
  return parts.join(' ');
}

function distSqToSegment(p: PdfPoint, a: PdfPoint, b: PdfPoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-6) {
    const ex = p.x - a.x;
    const ey = p.y - a.y;
    return ex * ex + ey * ey;
  }
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  const projX = a.x + t * dx;
  const projY = a.y + t * dy;
  const ex = p.x - projX;
  const ey = p.y - projY;
  return ex * ex + ey * ey;
}

export function hitTestAnnotation(
  ann: PageAnnotation,
  pdfPt: PdfPoint,
  hitTolerancePdf: number
): boolean {
  if (ann.kind === 'ink') {
    const radius = ann.strokeWidth / 2 + hitTolerancePdf;
    const radiusSq = radius * radius;
    const pts = ann.points;
    if (pts.length === 0) return false;
    if (pts.length === 1) {
      const dx = pdfPt.x - pts[0].x;
      const dy = pdfPt.y - pts[0].y;
      return dx * dx + dy * dy <= radiusSq;
    }
    for (let i = 0; i < pts.length - 1; i++) {
      if (distSqToSegment(pdfPt, pts[i], pts[i + 1]) <= radiusSq) {
        return true;
      }
    }
    return false;
  }

  for (const r of ann.rects) {
    const minX = Math.min(r.x1, r.x2) - hitTolerancePdf;
    const maxX = Math.max(r.x1, r.x2) + hitTolerancePdf;
    const minY = Math.min(r.y1, r.y2) - hitTolerancePdf;
    const maxY = Math.max(r.y1, r.y2) + hitTolerancePdf;
    if (pdfPt.x >= minX && pdfPt.x <= maxX && pdfPt.y >= minY && pdfPt.y <= maxY) {
      return true;
    }
  }
  return false;
}

export function extractSelectionPdfRects(
  range: Range,
  containerEl: HTMLElement,
  viewport: pdfjsLib.PageViewport
): PdfRectCoords[] {
  const containerRect = containerEl.getBoundingClientRect();
  if (containerRect.width <= 0 || containerRect.height <= 0) return [];

  const rawClientRects = Array.from(range.getClientRects())
    .map((cr) => ({
      left: Math.max(0, cr.left - containerRect.left),
      top: Math.max(0, cr.top - containerRect.top),
      right: Math.min(containerRect.width, cr.right - containerRect.left),
      bottom: Math.min(containerRect.height, cr.bottom - containerRect.top),
    }))
    .filter((r) => r.right - r.left >= 2 && r.bottom - r.top >= 2);

  if (rawClientRects.length === 0) return [];

  // Sort top-to-bottom, left-to-right and merge same-line fragments
  rawClientRects.sort((a, b) => (Math.abs(a.top - b.top) > 4 ? a.top - b.top : a.left - b.left));

  const merged: Array<{ left: number; top: number; right: number; bottom: number }> = [];
  for (const rect of rawClientRects) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      Math.abs(prev.top - rect.top) <= 5 &&
      Math.abs(prev.bottom - rect.bottom) <= 5 &&
      rect.left <= prev.right + 4
    ) {
      prev.left = Math.min(prev.left, rect.left);
      prev.top = Math.min(prev.top, rect.top);
      prev.right = Math.max(prev.right, rect.right);
      prev.bottom = Math.max(prev.bottom, rect.bottom);
    } else {
      merged.push({ ...rect });
    }
  }

  const pdfRects: PdfRectCoords[] = [];
  for (const r of merged) {
    const [px1, py1] = viewport.convertToPdfPoint(r.left, r.top);
    const [px2, py2] = viewport.convertToPdfPoint(r.right, r.bottom);
    pdfRects.push({
      x1: Math.min(px1, px2),
      y1: Math.min(py1, py2),
      x2: Math.max(px1, px2),
      y2: Math.max(py1, py2),
    });
  }

  return pdfRects;
}

function rgbArrayToHex(color: unknown, fallback = '#fde047'): string {
  if (!color || typeof color !== 'object') return fallback;
  const arr = color as ArrayLike<number>;
  if (typeof arr[0] !== 'number' || typeof arr[1] !== 'number' || typeof arr[2] !== 'number') {
    return fallback;
  }
  const toHex = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${toHex(arr[0])}${toHex(arr[1])}${toHex(arr[2])}`;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function extractReadifyAnnotations(rawAnnotations: any[]): PageAnnotation[] {
  if (!Array.isArray(rawAnnotations) || rawAnnotations.length === 0) return [];
  const results: PageAnnotation[] = [];

  for (let i = 0; i < rawAnnotations.length; i++) {
    const ann = rawAnnotations[i];
    if (!ann || ann.titleObj?.str !== 'Readify') continue;

    const baseId = `saved-${String(ann.id ?? i)}`;
    const opacity =
      typeof ann.opacity === 'number' && Number.isFinite(ann.opacity)
        ? Math.min(1, Math.max(0.05, ann.opacity))
        : 1;

    if (ann.subtype === 'Ink' && Array.isArray(ann.inkLists) && ann.inkLists.length > 0) {
      const tool: 'highlighter' | 'marker' = opacity < 0.7 ? 'highlighter' : 'marker';
      const color = rgbArrayToHex(ann.color, tool === 'highlighter' ? '#fde047' : '#ef4444');
      const rawWidth = ann.borderStyle?.rawWidth ?? ann.borderStyle?.width;
      const strokeWidth =
        typeof rawWidth === 'number' && rawWidth > 0
          ? rawWidth
          : tool === 'highlighter'
            ? 20
            : 4.5;

      for (let listIdx = 0; listIdx < ann.inkLists.length; listIdx++) {
        const flat = ann.inkLists[listIdx];
        if (!flat || typeof flat.length !== 'number' || flat.length < 2) continue;
        const points: PdfPoint[] = [];
        for (let k = 0; k + 1 < flat.length; k += 2) {
          const x = Number(flat[k]);
          const y = Number(flat[k + 1]);
          if (Number.isFinite(x) && Number.isFinite(y)) {
            points.push({ x, y });
          }
        }
        if (points.length === 0) continue;
        const ink: InkAnnotation = {
          id: listIdx === 0 ? baseId : `${baseId}-${listIdx}`,
          kind: 'ink',
          tool,
          color,
          opacity,
          strokeWidth,
          points,
        };
        results.push(ink);
      }
      continue;
    }

    if (ann.subtype === 'Highlight' && ann.quadPoints && typeof ann.quadPoints.length === 'number') {
      const q = ann.quadPoints;
      const rects: PdfRectCoords[] = [];
      for (let k = 0; k + 7 < q.length; k += 8) {
        const xs = [Number(q[k]), Number(q[k + 2]), Number(q[k + 4]), Number(q[k + 6])];
        const ys = [Number(q[k + 1]), Number(q[k + 3]), Number(q[k + 5]), Number(q[k + 7])];
        if (xs.some((v) => !Number.isFinite(v)) || ys.some((v) => !Number.isFinite(v))) continue;
        const x1 = Math.min(...xs);
        const x2 = Math.max(...xs);
        const y1 = Math.min(...ys);
        const y2 = Math.max(...ys);
        if (x2 - x1 > 0.1 && y2 - y1 > 0.1) {
          rects.push({ x1, y1, x2, y2 });
        }
      }
      if (rects.length > 0) {
        const hl: HighlightAnnotation = {
          id: baseId,
          kind: 'highlight',
          tool: 'highlighter',
          color: rgbArrayToHex(ann.color, '#fde047'),
          opacity: opacity < 0.99 ? opacity : HIGHLIGHTER_OPACITY,
          rects,
        };
        results.push(hl);
      }
    }
  }

  return results;
}
