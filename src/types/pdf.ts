export type FitMode = 'width' | 'page' | 'custom';
export type ViewMode = 'continuous' | 'single';
export type OcrModeEngine = 'ai' | 'offline';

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
