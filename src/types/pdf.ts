export type FitMode = 'width' | 'page' | 'custom';
export type ViewMode = 'continuous' | 'single';
export type OcrModeEngine = 'ai' | 'offline';
export type AnnotationTool = 'none' | 'highlighter' | 'marker' | 'eraser';
export type HighlighterMode = 'brush' | 'text';

export interface PdfPoint {
  x: number;
  y: number;
}

export interface PdfRectCoords {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface InkAnnotation {
  id: string;
  kind: 'ink';
  tool: 'highlighter' | 'marker';
  color: string;
  opacity: number;
  strokeWidth: number;
  points: PdfPoint[];
}

export interface HighlightAnnotation {
  id: string;
  kind: 'highlight';
  tool: 'highlighter';
  color: string;
  opacity: number;
  rects: PdfRectCoords[];
}

export type PageAnnotation = InkAnnotation | HighlightAnnotation;

export interface SavePdfPayload {
  sourcePath?: string;
  sourceBytes?: Uint8Array;
  defaultFileName?: string;
  pageAnnotations: Record<number, PageAnnotation[]>;
  hydratedPages: number[];
}

export interface SavePdfResult {
  ok: boolean;
  canceled?: boolean;
  path?: string;
  name?: string;
  size?: number;
  error?: string;
}

export interface WorkspacePdfItem {
  name: string;
  path: string;
  size: number;
}

export interface LoadedPdfFile {
  name: string;
  path: string;
  size: number;
  data?: Uint8Array;
  initialChunk?: Uint8Array;
}

export interface OcrPayload {
  rawPng: Uint8Array;
  cleanPng: Uint8Array;
  requestId?: number;
}

export interface OcrResult {
  text: string;
  confidence: number;
  engine: 'gemini' | 'offline';
  fallbackReason?: string;
  cancelled?: boolean;
}

export interface OcrConfig {
  mode: OcrModeEngine;
  apiKey: string;
}

export interface WindowState {
  isMaximized: boolean;
}

export interface OcrWordBox {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface OcrSearchBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface OcrSearchPagePayload {
  pngBytes: Uint8Array;
  width: number;
  height: number;
}

export interface OcrSearchPageResult {
  words: OcrWordBox[];
  error?: string;
}

export interface SearchMatchRange {
  itemIndex: number;
  start: number;
  end: number;
}

export interface SearchMatch {
  pageNumber: number;
  itemIndices: number[];
  ranges: SearchMatchRange[];
  ocrBoxes?: OcrSearchBox[];
  query: string;
}

export interface ElectronAPI {
  openPdfDialog: () => Promise<LoadedPdfFile | null>;
  readPdfFile: (filePath: string) => Promise<LoadedPdfFile | null>;
  readPdfRange: (filePath: string, begin: number, end: number) => Promise<Uint8Array | null>;
  consumePendingPdf: () => Promise<LoadedPdfFile | null>;
  getSamplePdfs: () => Promise<WorkspacePdfItem[]>;
  recognizeImage: (payload: OcrPayload) => Promise<OcrResult>;
  recognizeSearchPage: (payload: OcrSearchPagePayload) => Promise<OcrSearchPageResult>;
  cancelOcr: (requestId?: number) => Promise<void>;
  getOcrConfig: () => Promise<OcrConfig>;
  saveOcrConfig: (config: OcrConfig) => Promise<OcrConfig>;
  writeClipboardText?: (text: string) => Promise<boolean>;
  openExternalUrl?: (url: string) => Promise<boolean>;
  savePdf?: (payload: SavePdfPayload) => Promise<SavePdfResult>;
  savePdfAs?: (payload: SavePdfPayload) => Promise<SavePdfResult>;
  windowControl: (action: 'minimize' | 'maximize' | 'close') => Promise<void>;
  getWindowState: () => Promise<WindowState>;
  setHasDocument?: (hasDoc: boolean) => void;
  getPathForFile: (file: File) => string;
  onExternalPdfOpen: (callback: (filePath: string) => void) => () => void;
  onWindowStateChange: (callback: (state: WindowState) => void) => () => void;
}

declare global {
  interface Window {
    electronAPI?: ElectronAPI;
  }
}
