import type { FitMode, ViewMode } from '../types/pdf';

const READING_STATE_STORAGE_KEY = 'lumina_pdf_reading_state_v1';
const MAX_SAVED_PDF_STATES = 50;

export interface PdfReadingState {
  page: number;
  scale: number;
  fitMode: FitMode;
  viewMode: ViewMode;
  rotation: number;
  scrollTop: number;
  pageOffsetRatio: number;
  updatedAt: number;
}

export interface PdfIdentity {
  name: string;
  path: string;
  size: number;
}

type ReadingStateMap = Record<string, PdfReadingState>;

export function getPdfStateKey(file: PdfIdentity): string {
  const trimmedPath = file.path?.trim();
  if (trimmedPath) {
    return `path:${trimmedPath.toLowerCase()}`;
  }
  return `file:${file.name}::${file.size}`;
}

function readAllStates(): ReadingStateMap {
  try {
    const raw = localStorage.getItem(READING_STATE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as ReadingStateMap) : {};
  } catch {
    return {};
  }
}

function writeAllStates(map: ReadingStateMap): void {
  try {
    localStorage.setItem(READING_STATE_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota or serialization errors
  }
}

function sanitizeState(raw: Partial<PdfReadingState> | undefined): PdfReadingState | null {
  if (!raw || typeof raw !== 'object') return null;

  const page = typeof raw.page === 'number' && Number.isFinite(raw.page)
    ? Math.max(1, Math.floor(raw.page))
    : 1;
  const scale = typeof raw.scale === 'number' && Number.isFinite(raw.scale)
    ? Math.min(3, Math.max(0.4, raw.scale))
    : 1;
  const fitMode: FitMode =
    raw.fitMode === 'width' || raw.fitMode === 'page' || raw.fitMode === 'custom'
      ? raw.fitMode
      : 'custom';
  const viewMode: ViewMode =
    raw.viewMode === 'single' || raw.viewMode === 'continuous'
      ? raw.viewMode
      : 'continuous';
  const rotation =
    typeof raw.rotation === 'number' && [0, 90, 180, 270].includes(raw.rotation)
      ? raw.rotation
      : 0;
  const scrollTop =
    typeof raw.scrollTop === 'number' && Number.isFinite(raw.scrollTop)
      ? Math.max(0, raw.scrollTop)
      : 0;
  const pageOffsetRatio =
    typeof raw.pageOffsetRatio === 'number' && Number.isFinite(raw.pageOffsetRatio)
      ? raw.pageOffsetRatio
      : 0;
  const updatedAt =
    typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt)
      ? raw.updatedAt
      : Date.now();

  return {
    page,
    scale,
    fitMode,
    viewMode,
    rotation,
    scrollTop,
    pageOffsetRatio,
    updatedAt,
  };
}

export function getReadingState(file: PdfIdentity): PdfReadingState | null {
  const key = getPdfStateKey(file);
  const all = readAllStates();
  return sanitizeState(all[key]);
}

export function saveReadingState(file: PdfIdentity, state: PdfReadingState): void {
  const sanitized = sanitizeState(state);
  if (!sanitized) return;

  const key = getPdfStateKey(file);
  const all = readAllStates();
  all[key] = sanitized;

  const entries = Object.entries(all);
  if (entries.length > MAX_SAVED_PDF_STATES) {
    entries.sort((a, b) => (b[1]?.updatedAt ?? 0) - (a[1]?.updatedAt ?? 0));
    const trimmed: ReadingStateMap = {};
    for (const [k, v] of entries.slice(0, MAX_SAVED_PDF_STATES)) {
      trimmed[k] = v;
    }
    writeAllStates(trimmed);
    return;
  }

  writeAllStates(all);
}
