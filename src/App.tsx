import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Check, Loader2, UploadCloud, X } from 'lucide-react';
import { usePdfDocument } from './hooks/usePdfDocument';
import { TitleBar } from './components/TitleBar';
import { Sidebar, SIDEBAR_WIDTH } from './components/Sidebar';
import { PdfPageCanvas } from './components/PdfPageCanvas';
import { FloatingToolbar } from './components/FloatingToolbar';
import { SearchBar } from './components/SearchBar';
import { WelcomeScreen } from './components/WelcomeScreen';
import { OcrResultModal } from './components/OcrResultModal';
import { OcrSettingsModal } from './components/OcrSettingsModal';
import { PasswordModal } from './components/PasswordModal';
import { normalizeCopiedText } from './utils/bengaliNormalize';
import {
  getReadingState,
  saveReadingState,
  type PdfReadingState,
} from './utils/readingState';
import {
  HIGHLIGHTER_COLORS,
  HIGHLIGHTER_WIDTHS,
  MARKER_COLORS,
  MARKER_WIDTHS,
} from './utils/annotations';
import type {
  AnnotationTool,
  FitMode,
  HighlighterMode,
  LoadedPdfFile,
  OcrPayload,
  PageAnnotation,
  SearchMatch,
  ViewMode,
  WorkspacePdfItem,
} from './types/pdf';

const RECENT_STORAGE_KEY = 'lumina_recent_pdfs_v1';
const EMPTY_MATCHES: SearchMatch[] = [];
const EMPTY_ANNOTATIONS: PageAnnotation[] = [];

let initialPdfPromise: Promise<LoadedPdfFile | null> | null = null;
function consumeInitialPdfOnce(): Promise<LoadedPdfFile | null> {
  if (!initialPdfPromise) {
    initialPdfPromise = window.electronAPI?.consumePendingPdf() ?? Promise.resolve(null);
  }
  return initialPdfPromise;
}

function rotateNormalizedBox(
  box: { x: number; y: number; width: number; height: number },
  deltaDeg: number
) {
  if (deltaDeg === 90) {
    return { x: 1 - (box.y + box.height), y: box.x, width: box.height, height: box.width };
  }
  if (deltaDeg === 180) {
    return {
      x: 1 - (box.x + box.width),
      y: 1 - (box.y + box.height),
      width: box.width,
      height: box.height,
    };
  }
  if (deltaDeg === 270) {
    return { x: box.y, y: 1 - (box.x + box.width), width: box.height, height: box.width };
  }
  return box;
}

export default function App() {
  const [requestedFile, setRequestedFile] = useState<LoadedPdfFile | null>(null);
  const [workspacePdfs, setWorkspacePdfs] = useState<WorkspacePdfItem[]>([]);
  const [recentPdfs, setRecentPdfs] = useState<WorkspacePdfItem[]>(() => {
    try {
      const raw = localStorage.getItem(RECENT_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [currentPage, setCurrentPage] = useState(1);
  const [scale, setScale] = useState(1);
  const [fitMode, setFitMode] = useState<FitMode>('custom');
  const [viewMode, setViewMode] = useState<ViewMode>('continuous');
  const [rotation, setRotation] = useState(0);
  const [isRestoringScroll, setIsRestoringScroll] = useState(false);
  const [toolbarVisible, setToolbarVisible] = useState(true);

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchMatches, setSearchMatches] = useState<SearchMatch[]>([]);
  const [activeMatchIdx, setActiveMatchIdx] = useState(0);
  const [isSearching, setIsSearching] = useState(false);
  const [ocrSearchProgress, setOcrSearchProgress] = useState<{
    scanned: number;
    total: number;
  } | null>(null);
  const [usedOcrSearch, setUsedOcrSearch] = useState(false);
  const [ocrSearchEnabled, setOcrSearchEnabled] = useState(false);
  const ocrSearchEnabledRef = useRef(false);
  ocrSearchEnabledRef.current = ocrSearchEnabled;
  const [ocrSearchError, setOcrSearchError] = useState<string | null>(null);
  const [searchFocusTrigger, setSearchFocusTrigger] = useState(0);
  const activeMatchRef = useRef<SearchMatch | null>(null);
  const ocrSearchRunRef = useRef(0);
  const pendingTextMatchesRef = useRef<SearchMatch[]>([]);
  const textSearchDoneRef = useRef(true);
  const [fileNotice, setFileNotice] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const [ocrMode, setOcrMode] = useState(false);
  const [altHeld, setAltHeld] = useState(false);
  const [ocrToast, setOcrToast] = useState<{
    visible: boolean;
    status: 'loading' | 'copied' | 'empty' | 'error';
    message: string;
    result?: {
      text: string;
      confidence: number;
      engine: 'gemini' | 'offline';
      fallbackReason?: string;
      error: string | null;
    };
  } | null>(null);
  const ocrToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const ocrCaptureSeqRef = useRef(0);
  const activeOcrRequestIdRef = useRef<number | null>(null);
  const [ocrModal, setOcrModal] = useState<{
    open: boolean;
    loading: boolean;
    text: string;
    confidence: number;
    engine: 'gemini' | 'offline';
    fallbackReason?: string;
    error: string | null;
  }>({
    open: false,
    loading: false,
    text: '',
    confidence: 0,
    engine: 'gemini',
    error: null,
  });

  const [ocrSettingsOpen, setOcrSettingsOpen] = useState(false);

  const [activeTool, setActiveTool] = useState<AnnotationTool>('none');
  const [highlighterMode, setHighlighterMode] = useState<HighlighterMode>('brush');
  const [highlighterColor, setHighlighterColor] = useState<string>(HIGHLIGHTER_COLORS[0].hex);
  const [highlighterWidth, setHighlighterWidth] = useState<number>(HIGHLIGHTER_WIDTHS[1].value);
  const [markerColor, setMarkerColor] = useState<string>(MARKER_COLORS[0].hex);
  const [markerWidth, setMarkerWidth] = useState<number>(MARKER_WIDTHS[1].value);
  const [annotState, setAnnotState] = useState<{
    byPage: Record<number, PageAnnotation[]>;
    undo: Array<{ pageNumber: number; prev: PageAnnotation[]; next: PageAnnotation[] }>;
    redo: Array<{ pageNumber: number; prev: PageAnnotation[]; next: PageAnnotation[] }>;
  }>({ byPage: {}, undo: [], redo: [] });
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [savedFileOverride, setSavedFileOverride] = useState<{
    name: string;
    path: string;
    size: number;
  } | null>(null);
  const [saveToast, setSaveToast] = useState<{
    status: 'success' | 'error';
    message: string;
  } | null>(null);
  const saveToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hydratedPagesRef = useRef<{ doc: unknown; pages: Set<number> }>({
    doc: null,
    pages: new Set(),
  });

  const viewportRef = useRef<HTMLDivElement>(null);
  const pageRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const visibilityMap = useRef<Map<number, number>>(new Map());
  const pendingRestoreRef = useRef<PdfReadingState | null>(null);
  const programmaticScrollUntilRef = useRef<number>(0);
  const scrollAnchorRef = useRef<{ page: number; ratio: number; viewportOffsetPx?: number } | null>(
    null
  );
  const suppressAnchorUntilRef = useRef<number>(0);
  const toolbarPinnedRef = useRef({ hovered: false, focused: false, menuOpen: false });
  const toolbarHideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toolbarVisibleRef = useRef(true);
  toolbarVisibleRef.current = toolbarVisible;
  const lastToolbarScheduleRef = useRef(0);
  const lastMousePosRef = useRef<{ x: number; y: number } | null>(null);

  const [defaultPageSize, setDefaultPageSize] = useState<{ width: number; height: number }>({
    width: 612,
    height: 792,
  });

  const beforeActivateRef = useRef<(file: LoadedPdfFile) => void>(() => {});

  const {
    activeFile: loadedFile,
    pdfDoc,
    numPages,
    loading,
    error,
    passwordPrompt,
    submitPassword,
    searchText,
    searchWithOcr,
  } = usePdfDocument(requestedFile, (file) => beforeActivateRef.current(file));

  const effectiveFile = useMemo(() => {
    if (!loadedFile) return null;
    if (!savedFileOverride) return loadedFile;
    return {
      ...loadedFile,
      name: savedFileOverride.name,
      path: savedFileOverride.path,
      size: savedFileOverride.size,
    };
  }, [loadedFile, savedFileOverride]);

  const mainOcConfigPromise = useMemo(() => {
    if (!pdfDoc) return undefined;
    return pdfDoc
      .getOptionalContentConfig()
      .then((config) => {
        const groups = config.getGroups();
        if (groups) {
          for (const [id, group] of Object.entries(groups)) {
            if ((group as { name?: string } | null)?.name === 'ReadifyAnnotations') {
              config.setVisibility(id, false);
            }
          }
        }
        return config;
      })
      .catch(() => undefined);
  }, [pdfDoc]);

  const cancelActiveOcr = useCallback(() => {
    ocrCaptureSeqRef.current += 1;
    if (ocrToastTimerRef.current) clearTimeout(ocrToastTimerRef.current);
    const pendingId = activeOcrRequestIdRef.current;
    activeOcrRequestIdRef.current = null;
    if (pendingId !== null) {
      window.electronAPI?.cancelOcr?.(pendingId).catch(() => {});
    }
    setOcrToast(null);
  }, []);

  const cancelPasswordPrompt = useCallback(() => {
    setRequestedFile(loadedFile);
    window.electronAPI?.setHasDocument?.(Boolean(loadedFile));
  }, [loadedFile]);

  const goHomeFromError = useCallback(() => {
    cancelActiveOcr();
    setOcrMode(false);
    setActiveTool('none');
    setOcrModal((prev) => ({ ...prev, open: false }));
    pendingRestoreRef.current = null;
    setIsRestoringScroll(false);
    setRequestedFile(null);
  }, [cancelActiveOcr]);

  useEffect(() => {
    document.title = effectiveFile?.name ? `${effectiveFile.name} — Readify` : 'Readify';
    window.electronAPI?.setHasDocument?.(Boolean(effectiveFile || passwordPrompt));
  }, [effectiveFile, passwordPrompt]);

  useEffect(() => {
    if (!pdfDoc) return;
    let cancelled = false;
    pdfDoc
      .getPage(1)
      .then((page) => {
        if (cancelled) return;
        const vp = page.getViewport({ scale: 1, rotation });
        setDefaultPageSize({ width: vp.width, height: vp.height });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [pdfDoc, rotation]);

  const scheduleToolbarHide = useCallback(() => {
    if (toolbarHideTimerRef.current) {
      clearTimeout(toolbarHideTimerRef.current);
      toolbarHideTimerRef.current = null;
    }
    if (
      toolbarPinnedRef.current.hovered ||
      toolbarPinnedRef.current.focused ||
      toolbarPinnedRef.current.menuOpen
    ) {
      return;
    }
    toolbarHideTimerRef.current = setTimeout(() => {
      if (
        !toolbarPinnedRef.current.hovered &&
        !toolbarPinnedRef.current.focused &&
        !toolbarPinnedRef.current.menuOpen
      ) {
        setToolbarVisible(false);
      }
    }, 2200);
  }, []);

  const revealToolbar = useCallback(() => {
    const now = performance.now();
    if (!toolbarVisibleRef.current) {
      setToolbarVisible(true);
      lastToolbarScheduleRef.current = now;
      scheduleToolbarHide();
      return;
    }
    if (now - lastToolbarScheduleRef.current >= 250) {
      lastToolbarScheduleRef.current = now;
      scheduleToolbarHide();
    }
  }, [scheduleToolbarHide]);

  const handleToolbarMenuOpenChange = useCallback(
    (open: boolean) => {
      toolbarPinnedRef.current.menuOpen = open;
      if (open) {
        revealToolbar();
      } else {
        scheduleToolbarHide();
      }
    },
    [revealToolbar, scheduleToolbarHide]
  );

  useEffect(() => {
    if (!pdfDoc) {
      if (toolbarHideTimerRef.current) {
        clearTimeout(toolbarHideTimerRef.current);
        toolbarHideTimerRef.current = null;
      }
      setToolbarVisible(true);
      return;
    }

    revealToolbar();

    const onMouseMove = (e: MouseEvent) => {
      const prev = lastMousePosRef.current;
      if (prev && prev.x === e.clientX && prev.y === e.clientY) return;
      lastMousePosRef.current = { x: e.clientX, y: e.clientY };
      revealToolbar();
    };

    const onMouseDown = () => {
      revealToolbar();
    };

    window.addEventListener('mousemove', onMouseMove, { passive: true });
    window.addEventListener('mousedown', onMouseDown, { passive: true });

    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mousedown', onMouseDown);
      if (toolbarHideTimerRef.current) {
        clearTimeout(toolbarHideTimerRef.current);
        toolbarHideTimerRef.current = null;
      }
    };
  }, [pdfDoc, revealToolbar]);

  const latestStateRef = useRef({
    loadedFile: effectiveFile,
    pdfDoc,
    currentPage,
    scale,
    fitMode,
    viewMode,
    rotation,
  });
  latestStateRef.current = {
    loadedFile: effectiveFile,
    pdfDoc,
    currentPage,
    scale,
    fitMode,
    viewMode,
    rotation,
  };

  const flushReadingState = useCallback(() => {
    const {
      loadedFile: file,
      pdfDoc: doc,
      currentPage: page,
      scale: s,
      fitMode: fm,
      viewMode: vm,
      rotation: rot,
    } = latestStateRef.current;
    if (!file || !doc || pendingRestoreRef.current) return;

    const viewportEl = viewportRef.current;
    const scrollTop = viewportEl ? viewportEl.scrollTop : 0;
    const pageEl = pageRefs.current.get(page);
    const pageOffsetRatio =
      pageEl && viewportEl
        ? (scrollTop - pageEl.offsetTop) / Math.max(1, pageEl.offsetHeight)
        : 0;

    saveReadingState(file, {
      page,
      scale: s,
      fitMode: fm,
      viewMode: vm,
      rotation: rot,
      scrollTop,
      pageOffsetRatio,
      updatedAt: Date.now(),
    });
  }, []);

  const recordRecent = useCallback((file: LoadedPdfFile) => {
    if (!file.path) return;
    setRecentPdfs((prev) => {
      const next = [
        { name: file.name, path: file.path, size: file.size },
        ...prev.filter((item) => item.path !== file.path),
      ].slice(0, 6);
      try {
        localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  }, []);

  beforeActivateRef.current = (file: LoadedPdfFile) => {
    flushReadingState();
    cancelActiveOcr();
    setOcrMode(false);
    setActiveTool('none');
    setOcrModal((prev) => ({ ...prev, open: false }));
    setSavedFileOverride(null);
    setAnnotState({ byPage: {}, undo: [], redo: [] });
    setHasUnsavedChanges(false);
    hydratedPagesRef.current = { doc: null, pages: new Set() };
    const saved = getReadingState(file);

    visibilityMap.current.clear();
    setSearchQuery('');
    setSearchMatches([]);
    setOcrSearchEnabled(false);

    if (saved) {
      pendingRestoreRef.current = saved;
      setIsRestoringScroll(true);
      setCurrentPage(saved.page);
      setScale(saved.scale);
      setFitMode(saved.fitMode);
      setViewMode(saved.viewMode);
      setRotation(saved.rotation);
    } else {
      pendingRestoreRef.current = null;
      setIsRestoringScroll(false);
      setCurrentPage(1);
      setScale(1);
      setFitMode('custom');
      setViewMode('continuous');
      setRotation(0);
      viewportRef.current?.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
    }

    recordRecent(file);
  };

  const activateLoadedFile = useCallback((file: LoadedPdfFile | null) => {
    if (!file) return;
    setRequestedFile(file);
  }, []);

  const handleOpenDialog = useCallback(async () => {
    const file = await window.electronAPI?.openPdfDialog();
    if (file) activateLoadedFile(file);
  }, [activateLoadedFile]);

  const handleOpenPath = useCallback(
    async (filePath: string) => {
      const file = await window.electronAPI?.readPdfFile(filePath);
      if (file) {
        setFileNotice(null);
        activateLoadedFile(file);
        return;
      }

      setRecentPdfs((prev) => {
        const next = prev.filter((item) => item.path !== filePath);
        try {
          localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(next));
        } catch {
          // Ignore storage errors
        }
        return next;
      });
      setWorkspacePdfs((prev) => prev.filter((item) => item.path !== filePath));
      setFileNotice('File not found on disk — removed from Quick Open.');
    },
    [activateLoadedFile]
  );

  useEffect(() => {
    if (!fileNotice) return;
    const timer = setTimeout(() => setFileNotice(null), 4000);
    return () => clearTimeout(timer);
  }, [fileNotice]);

  useEffect(() => {
    window.electronAPI?.getSamplePdfs().then((items) => setWorkspacePdfs(items || []));
  }, []);

  useEffect(() => {
    let active = true;
    consumeInitialPdfOnce().then((file) => {
      if (active && file) {
        activateLoadedFile(file);
      }
    });
    const unsubscribe = window.electronAPI?.onExternalPdfOpen((filePath) => {
      handleOpenPath(filePath);
    });
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [activateLoadedFile, handleOpenPath]);

  const captureScrollAnchor = useCallback((force = false, anchorClientY?: number) => {
    if (!force && performance.now() < suppressAnchorUntilRef.current) return;
    const viewportEl = viewportRef.current;
    if (!viewportEl || pageRefs.current.size === 0) return;

    const rect = viewportEl.getBoundingClientRect();
    const viewportOffsetPx =
      typeof anchorClientY === 'number'
        ? Math.max(0, Math.min(viewportEl.clientHeight, anchorClientY - rect.top))
        : viewportEl.clientHeight / 2;
    const anchorY = viewportEl.scrollTop + viewportOffsetPx;
    let bestPage = latestStateRef.current.currentPage;
    let bestDist = Infinity;
    let bestRatio = 0.5;

    pageRefs.current.forEach((el, pageNum) => {
      const top = el.offsetTop;
      const height = Math.max(1, el.offsetHeight);
      const bottom = top + height;
      const dist = anchorY < top ? top - anchorY : anchorY > bottom ? anchorY - bottom : 0;
      if (dist < bestDist) {
        bestDist = dist;
        bestPage = pageNum;
        bestRatio = (anchorY - top) / height;
      }
    });

    scrollAnchorRef.current = { page: bestPage, ratio: bestRatio, viewportOffsetPx };
  }, []);

  const stepZoom = useCallback(
    (delta: number) => {
      captureScrollAnchor();
      setFitMode('custom');
      setScale((s) => Math.min(3, Math.max(0.4, +(s + delta).toFixed(2))));
    },
    [captureScrollAnchor]
  );

  const resetZoom = useCallback(() => {
    captureScrollAnchor();
    setFitMode('custom');
    setScale(1);
  }, [captureScrollAnchor]);

  const recalculateFitScale = useCallback(
    async (mode: FitMode) => {
      if (!pdfDoc || mode === 'custom') return;
      const viewportEl = viewportRef.current;
      const workspaceEl = viewportEl?.parentElement;
      if (!viewportEl || !workspaceEl) return;

      const pageNum = Math.max(1, Math.min(pdfDoc.numPages, latestStateRef.current.currentPage));
      const page = await pdfDoc.getPage(pageNum);
      const rawViewport = page.getViewport({ scale: 1, rotation });
      const cssSidebarW = parseInt(
        getComputedStyle(workspaceEl).getPropertyValue('--sidebar-width'),
        10
      );
      const effectiveSidebarW =
        Number.isFinite(cssSidebarW) && cssSidebarW > 0 ? cssSidebarW : SIDEBAR_WIDTH;
      const targetViewportW = Math.max(
        300,
        workspaceEl.clientWidth - (sidebarOpen ? effectiveSidebarW : 0)
      );
      const availableW = Math.max(300, targetViewportW - 72);
      const availableH = Math.max(300, viewportEl.clientHeight - 132);

      captureScrollAnchor();
      if (mode === 'width') {
        setScale(Math.min(2.6, Math.max(0.5, availableW / rawViewport.width)));
      } else if (mode === 'page') {
        const fitW = availableW / rawViewport.width;
        const fitH = availableH / rawViewport.height;
        setScale(Math.min(2.6, Math.max(0.4, Math.min(fitW, fitH))));
      }
    },
    [pdfDoc, rotation, sidebarOpen, captureScrollAnchor]
  );

  const prevZoomRef = useRef<{ doc: typeof pdfDoc; scale: number }>({
    doc: null,
    scale,
  });

  useLayoutEffect(() => {
    const prev = prevZoomRef.current;
    prevZoomRef.current = { doc: pdfDoc, scale };

    if (
      !pdfDoc ||
      prev.doc !== pdfDoc ||
      isRestoringScroll ||
      pendingRestoreRef.current ||
      viewMode !== 'continuous' ||
      prev.scale === scale ||
      prev.scale <= 0
    ) {
      return;
    }

    const viewportEl = viewportRef.current;
    if (!viewportEl) return;

    const anchor = scrollAnchorRef.current;
    const targetPage = anchor?.page ?? latestStateRef.current.currentPage;
    const pageEl = pageRefs.current.get(targetPage);
    if (pageEl) {
      const ratio = anchor?.ratio ?? 0.5;
      const viewportOffsetPx = anchor?.viewportOffsetPx ?? viewportEl.clientHeight / 2;
      suppressAnchorUntilRef.current = performance.now() + 120;
      programmaticScrollUntilRef.current = performance.now() + 280;
      viewportEl.scrollTop = Math.max(
        0,
        pageEl.offsetTop + ratio * pageEl.offsetHeight - viewportOffsetPx
      );
      setCurrentPage((p) => (p === targetPage ? p : targetPage));
      return;
    }

    const ratio = scale / prev.scale;
    const centerY = viewportEl.scrollTop + viewportEl.clientHeight / 2;
    viewportEl.scrollTop = Math.max(0, centerY * ratio - viewportEl.clientHeight / 2);
  }, [pdfDoc, scale, isRestoringScroll, viewMode]);

  const prevViewModeRef = useRef<ViewMode>(viewMode);

  useLayoutEffect(() => {
    const prevMode = prevViewModeRef.current;
    prevViewModeRef.current = viewMode;
    if (!pdfDoc || prevMode === viewMode) return;

    const viewportEl = viewportRef.current;
    if (!viewportEl) return;

    if (viewMode === 'continuous') {
      const target = latestStateRef.current.currentPage;
      const pageEl = pageRefs.current.get(target);
      if (pageEl) {
        programmaticScrollUntilRef.current = performance.now() + 280;
        scrollAnchorRef.current = { page: target, ratio: 0.35 };
        viewportEl.scrollTo({
          top: Math.max(0, pageEl.offsetTop - 28),
          behavior: 'instant' as ScrollBehavior,
        });
      }
    } else {
      viewportEl.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
    }
  }, [pdfDoc, viewMode]);

  useEffect(() => {
    if (fitMode !== 'custom') {
      recalculateFitScale(fitMode);
    }
  }, [pdfDoc, fitMode, rotation, sidebarOpen, recalculateFitScale]);

  useEffect(() => {
    let resizeRaf = 0;
    const onResize = () => {
      if (fitMode === 'custom' || resizeRaf) return;
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = 0;
        recalculateFitScale(fitMode);
      });
    };
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      if (resizeRaf) cancelAnimationFrame(resizeRaf);
    };
  }, [fitMode, recalculateFitScale]);

  const jumpToPage = useCallback(
    (pageNumber: number) => {
      if (pendingRestoreRef.current) {
        pendingRestoreRef.current = null;
        setIsRestoringScroll(false);
      }
      const prevPage = latestStateRef.current.currentPage;
      const target = Math.max(1, Math.min(numPages || 1, pageNumber));
      setCurrentPage(target);
      scrollAnchorRef.current = { page: target, ratio: 0.35 };
      if (viewMode === 'continuous') {
        const isFarJump = Math.abs(target - prevPage) > 3;
        programmaticScrollUntilRef.current = performance.now() + (isFarJump ? 180 : 550);
        const el = pageRefs.current.get(target);
        el?.scrollIntoView({
          behavior: (isFarJump ? 'instant' : 'smooth') as ScrollBehavior,
          block: 'start',
        });
      }
    },
    [numPages, viewMode]
  );

  // Restore previous reading position once PDF pages mount and compute their dimensions
  useEffect(() => {
    if (!pdfDoc) return;
    const restore = pendingRestoreRef.current;
    const viewportEl = viewportRef.current;

    if (!restore || !viewportEl) {
      viewportEl?.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
      setIsRestoringScroll(false);
      return;
    }

    const targetPage = Math.max(1, Math.min(pdfDoc.numPages, restore.page));
    if (targetPage !== restore.page) {
      setCurrentPage(targetPage);
    }

    let cancelled = false;
    let rafId = 0;
    const startTime = performance.now();
    let lastScrollHeight = -1;
    let lastHeightChangeTime = startTime;

    const applyTargetScroll = () => {
      const pageEl = pageRefs.current.get(targetPage);
      if (!pageEl) return false;
      const targetTop =
        targetPage === 1 && restore.scrollTop <= 2
          ? 0
          : Math.max(0, pageEl.offsetTop + restore.pageOffsetRatio * pageEl.offsetHeight);
      viewportEl.scrollTo({ top: targetTop, behavior: 'instant' as ScrollBehavior });
      return true;
    };

    const finishRestore = (reapplyScroll: boolean) => {
      if (cancelled) return;
      cancelled = true;
      cancelAnimationFrame(rafId);
      if (reapplyScroll) {
        applyTargetScroll();
        setCurrentPage(targetPage);
        captureScrollAnchor(true);
      }
      pendingRestoreRef.current = null;
      setIsRestoringScroll(false);
    };

    const cancelOnUserInput = () => finishRestore(false);
    viewportEl.addEventListener('wheel', cancelOnUserInput, { passive: true, once: true });
    viewportEl.addEventListener('touchstart', cancelOnUserInput, { passive: true, once: true });
    viewportEl.addEventListener('pointerdown', cancelOnUserInput, { passive: true, once: true });

    const tick = () => {
      if (cancelled) return;
      const now = performance.now();
      const currentHeight = viewportEl.scrollHeight;
      if (currentHeight !== lastScrollHeight) {
        lastScrollHeight = currentHeight;
        lastHeightChangeTime = now;
      }

      applyTargetScroll();

      const settled = now - lastHeightChangeTime >= 110 && now - startTime >= 120;
      const timedOut = now - startTime >= 450;
      if (settled || timedOut) {
        finishRestore(true);
        return;
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
      viewportEl.removeEventListener('wheel', cancelOnUserInput);
      viewportEl.removeEventListener('touchstart', cancelOnUserInput);
      viewportEl.removeEventListener('pointerdown', cancelOnUserInput);
    };
  }, [pdfDoc]);

  // Persist reading state (page, zoom, scroll position) when reading settings change or scrolling
  useEffect(() => {
    if (!loadedFile || !pdfDoc || isRestoringScroll) return;
    const timer = setTimeout(() => {
      flushReadingState();
    }, 150);
    return () => clearTimeout(timer);
  }, [
    loadedFile,
    pdfDoc,
    isRestoringScroll,
    currentPage,
    scale,
    fitMode,
    viewMode,
    rotation,
    flushReadingState,
  ]);

  const updateCurrentPageFromScroll = useCallback(() => {
    if (
      pendingRestoreRef.current ||
      viewMode !== 'continuous' ||
      performance.now() < programmaticScrollUntilRef.current
    ) {
      return;
    }
    const viewportEl = viewportRef.current;
    if (!viewportEl) return;

    const vRect = viewportEl.getBoundingClientRect();
    let bestPage: number | null = null;
    let bestVisiblePx = 0;

    pageRefs.current.forEach((el, pageNum) => {
      const rect = el.getBoundingClientRect();
      const visiblePx = Math.max(
        0,
        Math.min(rect.bottom, vRect.bottom) - Math.max(rect.top, vRect.top)
      );
      if (visiblePx > bestVisiblePx) {
        bestVisiblePx = visiblePx;
        bestPage = pageNum;
      }
    });

    if (bestPage !== null) {
      setCurrentPage((prev) => (prev === bestPage ? prev : bestPage!));
    }
  }, [viewMode]);

  useEffect(() => {
    const viewportEl = viewportRef.current;
    if (!viewportEl || !loadedFile || !pdfDoc) return;

    let timer: ReturnType<typeof setTimeout> | null = null;
    let rafId = 0;
    let lastPageSyncAt = 0;

    const cancelProgrammaticGuard = (e?: Event) => {
      if (e && 'ctrlKey' in e && ((e as WheelEvent).ctrlKey || (e as WheelEvent).metaKey)) {
        return;
      }
      programmaticScrollUntilRef.current = 0;
      suppressAnchorUntilRef.current = 0;
    };

    const onScroll = () => {
      if (pendingRestoreRef.current) return;
      const now = performance.now();
      if (!rafId && now - lastPageSyncAt >= 90) {
        rafId = requestAnimationFrame(() => {
          rafId = 0;
          lastPageSyncAt = performance.now();
          updateCurrentPageFromScroll();
        });
      }
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        updateCurrentPageFromScroll();
        flushReadingState();
      }, 180);
    };

    viewportEl.addEventListener('scroll', onScroll, { passive: true });
    viewportEl.addEventListener('wheel', cancelProgrammaticGuard, { passive: true });
    viewportEl.addEventListener('touchstart', cancelProgrammaticGuard, { passive: true });
    viewportEl.addEventListener('pointerdown', cancelProgrammaticGuard, { passive: true });
    return () => {
      viewportEl.removeEventListener('scroll', onScroll);
      viewportEl.removeEventListener('wheel', cancelProgrammaticGuard);
      viewportEl.removeEventListener('touchstart', cancelProgrammaticGuard);
      viewportEl.removeEventListener('pointerdown', cancelProgrammaticGuard);
      if (rafId) cancelAnimationFrame(rafId);
      if (timer) clearTimeout(timer);
    };
  }, [loadedFile, pdfDoc, flushReadingState, updateCurrentPageFromScroll]);

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushReadingState();
      }
    };
    window.addEventListener('beforeunload', flushReadingState);
    window.addEventListener('pagehide', flushReadingState);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      flushReadingState();
      window.removeEventListener('beforeunload', flushReadingState);
      window.removeEventListener('pagehide', flushReadingState);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [flushReadingState]);

  const closeSearch = useCallback(() => {
    ocrSearchRunRef.current += 1;
    pendingTextMatchesRef.current = [];
    textSearchDoneRef.current = true;
    setSearchOpen(false);
    setSearchQuery('');
    setIsSearching(false);
    setOcrSearchProgress(null);
    setUsedOcrSearch(false);
    setOcrSearchEnabled(false);
    setOcrSearchError(null);
  }, []);

  const applySearchProgress = useCallback(
    (
      matches: SearchMatch[],
      startPage: number,
      initialJumpedRef: { current: boolean }
    ) => {
      setSearchMatches(matches);
      if (matches.length > 0) {
        let nextIdx = -1;
        const currentActive = activeMatchRef.current;
        if (currentActive) {
          nextIdx = matches.indexOf(currentActive);
        }
        if (nextIdx === -1) {
          const forwardIdx = matches.findIndex((m) => m.pageNumber >= startPage);
          nextIdx = forwardIdx !== -1 ? forwardIdx : 0;
        }
        const nextActive = matches[nextIdx];
        activeMatchRef.current = nextActive ?? null;
        setActiveMatchIdx(nextIdx);
        if (!initialJumpedRef.current && nextActive) {
          initialJumpedRef.current = true;
          jumpToPage(nextActive.pageNumber);
        }
      } else {
        activeMatchRef.current = null;
        setActiveMatchIdx(0);
      }
    },
    [jumpToPage]
  );

  const executeOcrSearch = useCallback(
    async (
      queryStr: string,
      runId: number,
      startPage: number,
      pagesToScan: number[],
      existingTextMatches: SearchMatch[]
    ) => {
      if (!pdfDoc || !queryStr.trim()) return;
      if (!window.electronAPI?.recognizeSearchPage) {
        setUsedOcrSearch(false);
        setOcrSearchError('Restart app for OCR');
        return;
      }
      const scanTotal = pagesToScan.length > 0 ? pagesToScan.length : pdfDoc.numPages;
      setUsedOcrSearch(true);
      setOcrSearchError(null);
      setIsSearching(true);
      setOcrSearchProgress({ scanned: 0, total: scanTotal });
      const initialJumpedRef = { current: existingTextMatches.length > 0 };

      try {
        await searchWithOcr(queryStr, {
          startPage,
          rotation: latestStateRef.current.rotation,
          pagesToScan: pagesToScan.length > 0 ? pagesToScan : undefined,
          existingTextMatches,
          shouldCancel: () => ocrSearchRunRef.current !== runId,
          onProgress: ({ matches, scannedPages, totalPages }) => {
            if (ocrSearchRunRef.current !== runId) return;
            setOcrSearchProgress({ scanned: scannedPages, total: totalPages });
            applySearchProgress(matches, startPage, initialJumpedRef);
          },
        });
      } catch (err) {
        if (ocrSearchRunRef.current === runId) {
          setOcrSearchError(err instanceof Error ? err.message : 'OCR search error');
        }
      } finally {
        if (ocrSearchRunRef.current === runId) {
          setOcrSearchProgress(null);
          setIsSearching(false);
        }
      }
    },
    [pdfDoc, searchWithOcr, applySearchProgress]
  );

  const extendProgrammaticScroll = useCallback(() => {
    programmaticScrollUntilRef.current = Math.max(
      programmaticScrollUntilRef.current,
      performance.now() + 650
    );
  }, []);

  const prevRotationRef = useRef<{ doc: typeof pdfDoc; rotation: number }>({
    doc: null,
    rotation,
  });

  useEffect(() => {
    const prev = prevRotationRef.current;
    prevRotationRef.current = { doc: pdfDoc, rotation };
    if (!pdfDoc || prev.doc !== pdfDoc || prev.rotation === rotation) return;

    const delta = ((rotation - prev.rotation) % 360 + 360) % 360;
    if (delta === 0) return;

    setSearchMatches((prevMatches) => {
      let changed = false;
      const nextMatches = prevMatches.map((m) => {
        if (!m.ocrBoxes?.length) return m;
        changed = true;
        return {
          ...m,
          ocrBoxes: m.ocrBoxes.map((box) => rotateNormalizedBox(box, delta)),
        };
      });
      return changed ? nextMatches : prevMatches;
    });

    if (ocrSearchProgress !== null && searchQuery.trim()) {
      const runId = ++ocrSearchRunRef.current;
      executeOcrSearch(
        searchQuery,
        runId,
        latestStateRef.current.currentPage,
        [],
        pendingTextMatchesRef.current
      );
    }
  }, [pdfDoc, rotation, ocrSearchProgress, searchQuery, executeOcrSearch]);

  const handleToggleOcrSearch = useCallback(() => {
    if (!pdfDoc) return;
    if (ocrSearchEnabledRef.current) {
      ocrSearchEnabledRef.current = false;
      setOcrSearchEnabled(false);
      setOcrSearchProgress(null);
      setUsedOcrSearch(false);
      setOcrSearchError(null);
      if (textSearchDoneRef.current) {
        ocrSearchRunRef.current += 1;
        setIsSearching(false);
        const textOnly = pendingTextMatchesRef.current;
        const initialJumpedRef = { current: true };
        applySearchProgress(textOnly, latestStateRef.current.currentPage, initialJumpedRef);
      }
      return;
    }

    ocrSearchEnabledRef.current = true;
    setOcrSearchEnabled(true);
    if (searchQuery.trim() && textSearchDoneRef.current) {
      const runId = ++ocrSearchRunRef.current;
      executeOcrSearch(
        searchQuery,
        runId,
        latestStateRef.current.currentPage,
        [],
        pendingTextMatchesRef.current
      );
    }
  }, [pdfDoc, searchQuery, executeOcrSearch, applySearchProgress]);

  useEffect(() => {
    let active = true;
    const runId = ++ocrSearchRunRef.current;
    pendingTextMatchesRef.current = [];
    if (!searchQuery.trim() || !pdfDoc) {
      textSearchDoneRef.current = true;
      setSearchMatches([]);
      setActiveMatchIdx(0);
      setIsSearching(false);
      setOcrSearchProgress(null);
      setUsedOcrSearch(false);
      setOcrSearchError(null);
      return;
    }

    textSearchDoneRef.current = false;
    setIsSearching(true);
    setOcrSearchProgress(null);
    setUsedOcrSearch(false);
    setOcrSearchError(null);
    const startPage = latestStateRef.current.currentPage;
    const initialJumpedRef = { current: false };
    activeMatchRef.current = null;

    const timer = setTimeout(async () => {
      try {
        const result = await searchText(searchQuery, {
          startPage,
          shouldCancel: () => !active || ocrSearchRunRef.current !== runId,
          onProgress: ({ matches }) => {
            if (!active || ocrSearchRunRef.current !== runId) return;
            applySearchProgress(matches, startPage, initialJumpedRef);
          },
        });

        if (!active || ocrSearchRunRef.current !== runId) return;

        textSearchDoneRef.current = true;
        pendingTextMatchesRef.current = result.matches;

        // Only run OCR search when the user explicitly enabled it
        if (ocrSearchEnabledRef.current) {
          await executeOcrSearch(searchQuery, runId, startPage, [], result.matches);
        }
      } finally {
        if (active && ocrSearchRunRef.current === runId) {
          textSearchDoneRef.current = true;
          setOcrSearchProgress(null);
          setIsSearching(false);
        }
      }
    }, 180);

    return () => {
      active = false;
      ocrSearchRunRef.current += 1;
      clearTimeout(timer);
    };
  }, [searchQuery, pdfDoc, searchText, executeOcrSearch, applySearchProgress]);

  useEffect(() => {
    return () => {
      if (ocrToastTimerRef.current) clearTimeout(ocrToastTimerRef.current);
      if (saveToastTimerRef.current) clearTimeout(saveToastTimerRef.current);
    };
  }, []);

  const showSaveToast = useCallback((status: 'success' | 'error', message: string, durationMs = 3000) => {
    if (saveToastTimerRef.current) clearTimeout(saveToastTimerRef.current);
    setSaveToast({ status, message });
    saveToastTimerRef.current = setTimeout(() => {
      setSaveToast(null);
    }, durationMs);
  }, []);

  const handleSelectTool = useCallback((tool: AnnotationTool) => {
    setActiveTool(tool);
    if (tool !== 'none') {
      setOcrMode(false);
    }
  }, []);

  const handleHydratePageAnnotations = useCallback(
    (pageNumber: number, savedAnnotations: PageAnnotation[]) => {
      if (!pdfDoc) return;
      if (hydratedPagesRef.current.doc !== pdfDoc) {
        hydratedPagesRef.current = { doc: pdfDoc, pages: new Set() };
      }
      if (hydratedPagesRef.current.pages.has(pageNumber)) return;
      hydratedPagesRef.current.pages.add(pageNumber);
      if (savedAnnotations.length === 0) return;

      setAnnotState((prev) => {
        const existing = prev.byPage[pageNumber] ?? [];
        const existingIds = new Set(existing.map((a) => a.id));
        const toPrepend = savedAnnotations.filter((a) => !existingIds.has(a.id));
        if (toPrepend.length === 0) return prev;
        return {
          ...prev,
          byPage: {
            ...prev.byPage,
            [pageNumber]: [...toPrepend, ...existing],
          },
        };
      });
    },
    [pdfDoc]
  );

  const handleAddAnnotation = useCallback((pageNumber: number, annotation: PageAnnotation) => {
    setAnnotState((prev) => {
      const oldList = prev.byPage[pageNumber] ?? [];
      const newList = [...oldList, annotation];
      return {
        byPage: { ...prev.byPage, [pageNumber]: newList },
        undo: [...prev.undo.slice(-99), { pageNumber, prev: oldList, next: newList }],
        redo: [],
      };
    });
    setHasUnsavedChanges(true);
  }, []);

  const handleRemoveAnnotations = useCallback((pageNumber: number, annotationIds: string[]) => {
    if (annotationIds.length === 0) return;
    const idSet = new Set(annotationIds);
    setAnnotState((prev) => {
      const oldList = prev.byPage[pageNumber] ?? [];
      const newList = oldList.filter((a) => !idSet.has(a.id));
      if (newList.length === oldList.length) return prev;
      return {
        byPage: { ...prev.byPage, [pageNumber]: newList },
        undo: [...prev.undo.slice(-99), { pageNumber, prev: oldList, next: newList }],
        redo: [],
      };
    });
    setHasUnsavedChanges(true);
  }, []);

  const handleClearPageAnnotations = useCallback(() => {
    const pageNum = latestStateRef.current.currentPage;
    setAnnotState((prev) => {
      const oldList = prev.byPage[pageNum] ?? [];
      if (oldList.length === 0) return prev;
      return {
        byPage: { ...prev.byPage, [pageNum]: [] },
        undo: [...prev.undo.slice(-99), { pageNumber: pageNum, prev: oldList, next: [] }],
        redo: [],
      };
    });
    setHasUnsavedChanges(true);
  }, []);

  const handleUndo = useCallback(() => {
    let changed = false;
    setAnnotState((prev) => {
      if (prev.undo.length === 0) return prev;
      const entry = prev.undo[prev.undo.length - 1];
      changed = true;
      return {
        byPage: { ...prev.byPage, [entry.pageNumber]: entry.prev },
        undo: prev.undo.slice(0, -1),
        redo: [...prev.redo, entry],
      };
    });
    if (changed) setHasUnsavedChanges(true);
  }, []);

  const handleRedo = useCallback(() => {
    let changed = false;
    setAnnotState((prev) => {
      if (prev.redo.length === 0) return prev;
      const entry = prev.redo[prev.redo.length - 1];
      changed = true;
      return {
        byPage: { ...prev.byPage, [entry.pageNumber]: entry.next },
        undo: [...prev.undo, entry],
        redo: prev.redo.slice(0, -1),
      };
    });
    if (changed) setHasUnsavedChanges(true);
  }, []);

  const annotStateRef = useRef(annotState);
  annotStateRef.current = annotState;

  const handleSavePdf = useCallback(
    async (saveAs: boolean) => {
      const file = effectiveFile;
      if (!pdfDoc || !file || isSaving) return;
      const api = saveAs ? window.electronAPI?.savePdfAs : window.electronAPI?.savePdf;
      if (!api) {
        showSaveToast('error', 'Save API unavailable — restart Readify.');
        return;
      }

      setIsSaving(true);
      try {
        const payload = {
          sourcePath: file.path || undefined,
          sourceBytes: !file.path && file.data ? file.data : undefined,
          defaultFileName: file.name || 'document.pdf',
          pageAnnotations: annotStateRef.current.byPage,
          hydratedPages:
            hydratedPagesRef.current.doc === pdfDoc
              ? Array.from(hydratedPagesRef.current.pages)
              : [],
        };

        const res = await api(payload);
        if (res?.canceled) return;
        if (!res?.ok) {
          showSaveToast('error', res?.error || 'Could not save PDF.', 4500);
          return;
        }

        setHasUnsavedChanges(false);
        showSaveToast('success', `Saved to ${res.name || file.name}`);

        if (res.path && res.name && typeof res.size === 'number') {
          const updatedMeta = { name: res.name, path: res.path, size: res.size };
          setSavedFileOverride(updatedMeta);
          recordRecent({ ...file, ...updatedMeta });

          // If PDF was streamed via byte-ranges (>8MB), reload from saved file so range offsets stay valid
          if (!loadedFile?.data) {
            flushReadingState();
            await handleOpenPath(res.path);
          }
        }
      } catch (err) {
        showSaveToast(
          'error',
          err instanceof Error ? err.message : 'Failed to save PDF.',
          4500
        );
      } finally {
        setIsSaving(false);
      }
    },
    [
      effectiveFile,
      pdfDoc,
      isSaving,
      loadedFile,
      recordRecent,
      flushReadingState,
      handleOpenPath,
      showSaveToast,
    ]
  );

  useEffect(() => {
    let altSoloPress = false;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Alt') {
        if (!e.repeat) {
          altSoloPress = true;
          setAltHeld(true);
        }
        return;
      }
      if (altSoloPress) {
        altSoloPress = false;
      }

      const target = e.target as HTMLElement | null;
      const isEditable = Boolean(
        target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'SELECT' ||
            target.isContentEditable)
      );

      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 's') {
        if (pdfDoc && !passwordPrompt) {
          e.preventDefault();
          handleSavePdf(true);
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        if (pdfDoc && !passwordPrompt) {
          e.preventDefault();
          handleSavePdf(false);
        }
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'z') {
        if (pdfDoc && !isEditable && !passwordPrompt && !ocrSettingsOpen && !ocrModal.open) {
          e.preventDefault();
          handleRedo();
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        if (pdfDoc && !isEditable && !passwordPrompt && !ocrSettingsOpen && !ocrModal.open) {
          e.preventDefault();
          handleUndo();
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        if (pdfDoc && !isEditable && !passwordPrompt && !ocrSettingsOpen && !ocrModal.open) {
          e.preventDefault();
          handleRedo();
        }
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'o') {
        if (pdfDoc) {
          e.preventDefault();
          setOcrMode((v) => {
            const next = !v;
            if (next) setActiveTool('none');
            return next;
          });
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        handleOpenDialog();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        if (pdfDoc) {
          e.preventDefault();
          setSearchOpen(true);
          setSearchFocusTrigger((n) => n + 1);
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
        if (pdfDoc) {
          e.preventDefault();
          setSidebarOpen((v) => !v);
        }
      } else if ((e.ctrlKey || e.metaKey) && (e.key === '=' || e.key === '+')) {
        if (pdfDoc && !passwordPrompt && !ocrSettingsOpen && !ocrModal.open) {
          e.preventDefault();
          stepZoom(0.15);
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key === '-') {
        if (pdfDoc && !passwordPrompt && !ocrSettingsOpen && !ocrModal.open) {
          e.preventDefault();
          stepZoom(-0.15);
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key === '0') {
        if (pdfDoc && !passwordPrompt && !ocrSettingsOpen && !ocrModal.open) {
          e.preventDefault();
          resetZoom();
        }
      } else if (e.key === 'Escape') {
        if (passwordPrompt) {
          cancelPasswordPrompt();
        } else if (ocrSettingsOpen) {
          setOcrSettingsOpen(false);
        } else if (ocrModal.open) {
          setOcrModal((prev) => ({ ...prev, open: false }));
        } else if (activeOcrRequestIdRef.current !== null) {
          cancelActiveOcr();
        } else if (activeTool !== 'none') {
          setActiveTool('none');
        } else if (ocrMode) {
          setOcrMode(false);
        } else if (searchOpen) {
          closeSearch();
        }
      } else if (
        pdfDoc &&
        viewMode === 'single' &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !passwordPrompt &&
        !ocrSettingsOpen &&
        !ocrModal.open
      ) {
        if (!isEditable) {
          if (e.key === 'ArrowRight' || e.key === 'PageDown') {
            e.preventDefault();
            jumpToPage(latestStateRef.current.currentPage + 1);
          } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
            e.preventDefault();
            jumpToPage(latestStateRef.current.currentPage - 1);
          }
        }
      }
    };
    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Alt') {
        setAltHeld(false);
        if (altSoloPress) {
          altSoloPress = false;
          if (pdfDoc && !ocrModal.open && !ocrSettingsOpen && !passwordPrompt) {
            e.preventDefault();
            setOcrMode((v) => {
              const next = !v;
              if (next) setActiveTool('none');
              return next;
            });
          }
        }
      }
    };
    const handlePointerDown = () => {
      altSoloPress = false;
    };
    const handleBlur = () => {
      altSoloPress = false;
      setAltHeld(false);
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('blur', handleBlur);
    };
  }, [
    handleOpenDialog,
    handleSavePdf,
    handleUndo,
    handleRedo,
    pdfDoc,
    passwordPrompt,
    cancelPasswordPrompt,
    activeTool,
    ocrMode,
    ocrModal.open,
    ocrSettingsOpen,
    searchOpen,
    closeSearch,
    stepZoom,
    resetZoom,
    viewMode,
    jumpToPage,
    cancelActiveOcr,
  ]);

  // Smooth Precision Trackpad Pinch-to-Zoom & Ctrl+Mouse Wheel Zoom
  useEffect(() => {
    let pinchRafId = 0;
    let pendingFactor = 1;
    let lastClientY: number | undefined;

    const flushPinchZoom = () => {
      pinchRafId = 0;
      const factor = pendingFactor;
      pendingFactor = 1;
      if (!pdfDoc || Math.abs(factor - 1) < 1e-4) return;

      captureScrollAnchor(false, lastClientY);
      setFitMode('custom');
      setScale((s) => Math.min(3, Math.max(0.4, +(s * factor).toFixed(4))));
    };

    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      if (!pdfDoc || passwordPrompt || ocrSettingsOpen || ocrModal.open) return;

      let dy = e.deltaY;
      if (e.deltaMode === 1) dy *= 16;
      else if (e.deltaMode === 2) dy *= 400;
      if (dy === 0) return;

      const clampedDy = Math.max(-120, Math.min(120, dy));
      const sensitivity = Math.abs(clampedDy) >= 50 ? 0.0016 : 0.0038;
      pendingFactor *= Math.exp(-clampedDy * sensitivity);
      lastClientY = e.clientY;

      if (!pinchRafId) {
        pinchRafId = requestAnimationFrame(flushPinchZoom);
      }
    };

    window.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      window.removeEventListener('wheel', onWheel);
      if (pinchRafId) cancelAnimationFrame(pinchRafId);
    };
  }, [pdfDoc, captureScrollAnchor, passwordPrompt, ocrSettingsOpen, ocrModal.open]);

  const handleActivateOcrMode = useCallback(() => {
    setOcrMode(true);
  }, []);

  const handleCancelOcrMode = useCallback(() => {
    setOcrMode(false);
  }, []);

  const scheduleOcrToastHide = useCallback((delayMs: number) => {
    if (ocrToastTimerRef.current) clearTimeout(ocrToastTimerRef.current);
    ocrToastTimerRef.current = setTimeout(() => {
      setOcrToast(null);
    }, delayMs);
  }, []);

  const handleOcrCapture = useCallback(async (payload: OcrPayload) => {
    setOcrMode(false);
    if (activeOcrRequestIdRef.current !== null) {
      window.electronAPI?.cancelOcr?.(activeOcrRequestIdRef.current).catch(() => {});
    }
    const seq = ++ocrCaptureSeqRef.current;
    activeOcrRequestIdRef.current = seq;
    if (ocrToastTimerRef.current) clearTimeout(ocrToastTimerRef.current);
    setOcrToast({
      visible: true,
      status: 'loading',
      message: 'Recognizing text...',
    });

    try {
      const result = await window.electronAPI?.recognizeImage({ ...payload, requestId: seq });
      if (seq !== ocrCaptureSeqRef.current || result?.cancelled) return;
      activeOcrRequestIdRef.current = null;

      const text = result?.text || '';
      const modalResult = {
        text,
        confidence: result?.confidence || 0,
        engine: result?.engine || ('offline' as const),
        fallbackReason: result?.fallbackReason,
        error: null,
      };

      if (text.trim().length > 0) {
        let copied = false;
        try {
          if (window.electronAPI?.writeClipboardText) {
            copied = await window.electronAPI.writeClipboardText(text);
          } else {
            await navigator.clipboard.writeText(text);
            copied = true;
          }
        } catch {
          try {
            await navigator.clipboard.writeText(text);
            copied = true;
          } catch {
            copied = false;
          }
        }
        if (seq !== ocrCaptureSeqRef.current) return;
        setOcrToast({
          visible: true,
          status: 'copied',
          message: copied ? 'Copied to clipboard' : 'Text recognized',
          result: modalResult,
        });
        scheduleOcrToastHide(4200);
      } else {
        setOcrToast({
          visible: true,
          status: 'empty',
          message: 'No text detected',
          result: modalResult,
        });
        scheduleOcrToastHide(3000);
      }
    } catch (err) {
      if (seq !== ocrCaptureSeqRef.current) return;
      activeOcrRequestIdRef.current = null;
      const msg = err instanceof Error ? err.message : 'OCR failed';
      setOcrToast({
        visible: true,
        status: 'error',
        message: msg,
        result: {
          text: '',
          confidence: 0,
          engine: 'offline',
          error: msg,
        },
      });
      scheduleOcrToastHide(5000);
    }
  }, [scheduleOcrToastHide]);

  const registerPageRef = useCallback((pageNum: number, el: HTMLDivElement | null) => {
    if (el) pageRefs.current.set(pageNum, el);
    else pageRefs.current.delete(pageNum);
  }, []);

  const handlePageVisibility = useCallback((pageNum: number, ratio: number) => {
    if (ratio <= 0) {
      visibilityMap.current.delete(pageNum);
    } else {
      visibilityMap.current.set(pageNum, ratio);
    }
    if (
      pendingRestoreRef.current ||
      performance.now() < programmaticScrollUntilRef.current
    ) {
      return;
    }
    let bestPage = pageNum;
    let bestRatio = -1;
    visibilityMap.current.forEach((r, p) => {
      if (r > bestRatio) {
        bestRatio = r;
        bestPage = p;
      }
    });
    if (bestRatio > 0.15) {
      setCurrentPage(bestPage);
    }
  }, []);

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.pdf')) return;

    const nativePath = window.electronAPI?.getPathForFile(file);
    if (nativePath) {
      await handleOpenPath(nativePath);
    } else {
      const buffer = await file.arrayBuffer();
      activateLoadedFile({
        name: file.name,
        path: '',
        size: file.size,
        data: new Uint8Array(buffer),
      });
    }
  };

  const searchMatchesByPage = useMemo(() => {
    const map = new Map<number, SearchMatch[]>();
    for (const match of searchMatches) {
      const list = map.get(match.pageNumber);
      if (list) list.push(match);
      else map.set(match.pageNumber, [match]);
    }
    return map;
  }, [searchMatches]);

  const activeMatch =
    searchMatches.length > 0 ? searchMatches[activeMatchIdx] ?? null : null;
  activeMatchRef.current = activeMatch;

  const stepSearchMatch = (delta: number) => {
    if (searchMatches.length === 0) return;
    const nextIdx = (activeMatchIdx + delta + searchMatches.length) % searchMatches.length;
    activeMatchRef.current = searchMatches[nextIdx] ?? null;
    setActiveMatchIdx(nextIdx);
    jumpToPage(searchMatches[nextIdx].pageNumber);
  };

  const pagesToRender = useMemo(() => {
    if (!pdfDoc) return [];
    if (viewMode === 'single') return [currentPage];
    return Array.from({ length: numPages }, (_, i) => i + 1);
  }, [pdfDoc, viewMode, currentPage, numPages]);

  return (
    <div
      className={`app-shell ${pdfDoc && sidebarOpen ? 'sidebar-open' : ''}`}
      onDragOver={(e) => {
        const hasFiles = Array.from(e.dataTransfer?.types ?? []).includes('Files');
        if (!hasFiles) return;
        e.preventDefault();
        setIsDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node)) return;
        setIsDragging(false);
      }}
      onDrop={handleDrop}
      onCopy={(e) => {
        const selected = window.getSelection()?.toString();
        if (!selected) return;
        const cleaned = normalizeCopiedText(selected);
        if (cleaned !== selected) {
          e.preventDefault();
          e.clipboardData.setData('text/plain', cleaned);
        }
      }}
    >
      <TitleBar
        fileName={effectiveFile?.name ?? null}
        hasDocument={Boolean(pdfDoc)}
        hasUnsavedChanges={hasUnsavedChanges}
        isSaving={isSaving}
        onSave={() => handleSavePdf(false)}
        onSaveAs={() => handleSavePdf(true)}
        onToggleSearch={() => {
          if (searchOpen) {
            closeSearch();
          } else {
            setSearchOpen(true);
            setSearchFocusTrigger((n) => n + 1);
          }
        }}
      />

      {searchOpen && pdfDoc && (
        <SearchBar
          query={searchQuery}
          onChangeQuery={setSearchQuery}
          matchCount={searchMatches.length}
          activeIndex={activeMatchIdx}
          isSearching={isSearching}
          ocrSearchEnabled={ocrSearchEnabled}
          ocrProgress={ocrSearchProgress}
          usedOcrSearch={usedOcrSearch}
          ocrError={ocrSearchError}
          focusTrigger={searchFocusTrigger}
          onPrev={() => stepSearchMatch(-1)}
          onNext={() => stepSearchMatch(1)}
          onToggleOcrSearch={handleToggleOcrSearch}
          onClose={closeSearch}
        />
      )}

      <main className="workspace">
        {!pdfDoc && !loading && !error ? (
          <WelcomeScreen
            workspacePdfs={workspacePdfs}
            recentPdfs={recentPdfs}
            isDragging={isDragging}
            onOpenDialog={handleOpenDialog}
            onOpenPath={handleOpenPath}
          />
        ) : (
          <>
            {pdfDoc && (
              <Sidebar
                pdfDoc={pdfDoc}
                numPages={numPages}
                currentPage={currentPage}
                isOpen={sidebarOpen}
                onSelectPage={jumpToPage}
              />
            )}

            <div
              className={`pdf-viewport ${isRestoringScroll ? 'restoring-scroll' : ''}`}
              ref={viewportRef}
            >
              {loading && !pdfDoc && (
                <div style={{ margin: 'auto', textAlign: 'center', color: 'var(--text-secondary)' }}>
                  Rendering PDF pages...
                </div>
              )}

              {error && (
                <div className="pdf-error-card" role="alert">
                  <AlertCircle size={26} style={{ color: '#f87171' }} />
                  <div className="pdf-error-title">Could not open PDF</div>
                  <div className="pdf-error-msg">{error}</div>
                  <div className="pdf-error-actions">
                    <button
                      type="button"
                      className="glass-btn"
                      onClick={goHomeFromError}
                    >
                      Back to Home
                    </button>
                    <button
                      type="button"
                      className="glass-btn-primary"
                      onClick={handleOpenDialog}
                    >
                      Open Another PDF
                    </button>
                  </div>
                </div>
              )}

              {pdfDoc &&
                pagesToRender.map((pageNum) => (
                  <PdfPageCanvas
                    key={pageNum}
                    pdfDoc={pdfDoc}
                    pageNumber={pageNum}
                    defaultPageSize={defaultPageSize}
                    scale={scale}
                    rotation={rotation}
                    pageMatches={searchMatchesByPage.get(pageNum) ?? EMPTY_MATCHES}
                    activeMatch={
                      activeMatch?.pageNumber === pageNum ? activeMatch : null
                    }
                    ocrMode={ocrMode}
                    altHeld={altHeld}
                    optionalContentConfigPromise={mainOcConfigPromise}
                    pageAnnotations={annotState.byPage[pageNum] ?? EMPTY_ANNOTATIONS}
                    activeTool={activeTool}
                    highlighterMode={highlighterMode}
                    highlighterColor={highlighterColor}
                    highlighterWidth={highlighterWidth}
                    markerColor={markerColor}
                    markerWidth={markerWidth}
                    onHydratePageAnnotations={handleHydratePageAnnotations}
                    onAddAnnotation={handleAddAnnotation}
                    onRemoveAnnotations={handleRemoveAnnotations}
                    onActivateOcrMode={handleActivateOcrMode}
                    onCancelOcrMode={handleCancelOcrMode}
                    onOcrCapture={handleOcrCapture}
                    onBecomeVisible={
                      viewMode === 'continuous' ? handlePageVisibility : undefined
                    }
                    onProgrammaticScroll={extendProgrammaticScroll}
                    onJumpToPage={jumpToPage}
                    registerRef={registerPageRef}
                  />
                ))}
            </div>
          </>
        )}
      </main>

      {pdfDoc && (
        <FloatingToolbar
          currentPage={currentPage}
          numPages={numPages}
          scale={scale}
          fitMode={fitMode}
          viewMode={viewMode}
          ocrMode={ocrMode}
          sidebarOpen={sidebarOpen}
          visible={toolbarVisible}
          activeTool={activeTool}
          highlighterMode={highlighterMode}
          highlighterColor={highlighterColor}
          highlighterWidth={highlighterWidth}
          markerColor={markerColor}
          markerWidth={markerWidth}
          canUndo={annotState.undo.length > 0}
          canRedo={annotState.redo.length > 0}
          hasPageAnnotations={(annotState.byPage[currentPage]?.length ?? 0) > 0}
          onSelectTool={handleSelectTool}
          onChangeHighlighterMode={setHighlighterMode}
          onChangeHighlighterColor={setHighlighterColor}
          onChangeHighlighterWidth={setHighlighterWidth}
          onChangeMarkerColor={setMarkerColor}
          onChangeMarkerWidth={setMarkerWidth}
          onUndo={handleUndo}
          onRedo={handleRedo}
          onClearPageAnnotations={handleClearPageAnnotations}
          onToggleSidebar={() => setSidebarOpen((v) => !v)}
          onJumpPage={jumpToPage}
          onZoomIn={() => stepZoom(0.15)}
          onZoomOut={() => stepZoom(-0.15)}
          onResetZoom={resetZoom}
          onSetFitMode={(mode) => {
            if (fitMode === mode) {
              recalculateFitScale(mode);
            } else {
              setFitMode(mode);
            }
          }}
          onRotate={() => setRotation((r) => (r + 90) % 360)}
          onToggleViewMode={() =>
            setViewMode((m) => (m === 'continuous' ? 'single' : 'continuous'))
          }
          onToggleOcrMode={() =>
            setOcrMode((v) => {
              const next = !v;
              if (next) setActiveTool('none');
              return next;
            })
          }
          onOpenOcrSettings={() => setOcrSettingsOpen(true)}
          onMenuOpenChange={handleToolbarMenuOpenChange}
          onHoverChange={(hovered) => {
            toolbarPinnedRef.current.hovered = hovered;
            if (hovered) {
              revealToolbar();
            } else {
              scheduleToolbarHide();
            }
          }}
          onFocusChange={(focused) => {
            toolbarPinnedRef.current.focused = focused;
            if (focused) {
              revealToolbar();
            } else {
              scheduleToolbarHide();
            }
          }}
        />
      )}

      {saveToast && !ocrToast?.visible && pdfDoc && (
        <div
          className={`ocr-toast ${saveToast.status === 'error' ? 'ocr-toast--error' : 'ocr-toast--copied'}`}
          role="status"
        >
          {saveToast.status === 'success' ? (
            <Check size={14} style={{ color: '#4ade80' }} />
          ) : (
            <AlertCircle size={14} style={{ color: '#fca5a5' }} />
          )}
          <span>{saveToast.message}</span>
          <button
            className="glass-btn icon-only"
            style={{ width: 22, height: 22 }}
            onClick={() => {
              if (saveToastTimerRef.current) clearTimeout(saveToastTimerRef.current);
              setSaveToast(null);
            }}
            title="Dismiss"
          >
            <X size={12} />
          </button>
        </div>
      )}

      {ocrToast?.visible && pdfDoc && (
        <div
          className={`ocr-toast ocr-toast--${ocrToast.status}`}
          role="status"
          onMouseEnter={() => {
            if (ocrToastTimerRef.current) clearTimeout(ocrToastTimerRef.current);
          }}
          onMouseLeave={() => {
            if (ocrToast.status !== 'loading') {
              scheduleOcrToastHide(2500);
            }
          }}
        >
          {ocrToast.status === 'loading' && (
            <Loader2 size={14} className="ocr-toast-spin" style={{ color: 'var(--accent)' }} />
          )}
          {ocrToast.status === 'copied' && (
            <Check size={14} style={{ color: '#4ade80' }} />
          )}
          {(ocrToast.status === 'empty' || ocrToast.status === 'error') && (
            <AlertCircle
              size={14}
              style={{ color: ocrToast.status === 'error' ? '#fca5a5' : '#fbbf24' }}
            />
          )}
          <span>{ocrToast.message}</span>
          {ocrToast.result && (
            <button
              className="ocr-toast-action"
              onClick={() => {
                const res = ocrToast.result!;
                if (ocrToastTimerRef.current) clearTimeout(ocrToastTimerRef.current);
                setOcrToast(null);
                setOcrModal({
                  open: true,
                  loading: false,
                  text: res.text,
                  confidence: res.confidence,
                  engine: res.engine,
                  fallbackReason: res.fallbackReason,
                  error: res.error,
                });
              }}
            >
              {ocrToast.status === 'error' ? 'Details' : 'View / Edit'}
            </button>
          )}
          <button
            className="glass-btn icon-only"
            style={{ width: 22, height: 22 }}
            onClick={() => {
              if (ocrToast.status === 'loading') {
                cancelActiveOcr();
              } else {
                if (ocrToastTimerRef.current) clearTimeout(ocrToastTimerRef.current);
                setOcrToast(null);
              }
            }}
            title={ocrToast.status === 'loading' ? 'Cancel OCR (Esc)' : 'Dismiss'}
          >
            <X size={12} />
          </button>
        </div>
      )}

      {ocrModal.open && (
        <OcrResultModal
          text={ocrModal.text}
          confidence={ocrModal.confidence}
          engine={ocrModal.engine}
          fallbackReason={ocrModal.fallbackReason}
          loading={ocrModal.loading}
          error={ocrModal.error}
          onClose={() => setOcrModal((prev) => ({ ...prev, open: false }))}
          onScanAgain={() => {
            setOcrModal((prev) => ({ ...prev, open: false }));
            setOcrMode(true);
          }}
        />
      )}

      {ocrSettingsOpen && (
        <OcrSettingsModal
          onClose={() => setOcrSettingsOpen(false)}
          onSaved={(saved) => {
            if (activeOcrRequestIdRef.current !== null) return;
            if (ocrToastTimerRef.current) clearTimeout(ocrToastTimerRef.current);
            setOcrToast({
              visible: true,
              status: 'copied',
              message:
                saved.mode === 'ai'
                  ? saved.apiKey
                    ? 'Gemini API settings saved'
                    : 'OCR set to Gemini AI (no API key — using offline fallback)'
                  : 'OCR switched to Offline mode',
            });
            scheduleOcrToastHide(2400);
          }}
        />
      )}

      {passwordPrompt && (
        <PasswordModal
          fileName={passwordPrompt.fileName}
          incorrect={passwordPrompt.incorrect}
          submitting={passwordPrompt.submitting}
          onSubmit={submitPassword}
          onCancel={cancelPasswordPrompt}
        />
      )}

      {isDragging && loadedFile && (
        <div className="drag-overlay">
          <div className="drag-overlay-box">
            <UploadCloud size={36} style={{ color: 'var(--accent)', marginBottom: 8 }} />
            <div style={{ fontSize: 16, fontWeight: 600 }}>Drop PDF to Open</div>
          </div>
        </div>
      )}

      {fileNotice && (
        <div className="file-notice-toast" role="status">
          <span>{fileNotice}</span>
          <button
            className="glass-btn icon-only"
            style={{ width: 22, height: 22 }}
            onClick={() => setFileNotice(null)}
            title="Dismiss"
          >
            <X size={12} />
          </button>
        </div>
      )}

      <footer className="app-footer">
        <span className="app-footer-credit">Designed and Developed by Sheikh Siyam</span>
        <span className="app-footer-sep" aria-hidden="true" />
        <span className="app-footer-version">v1.0.0</span>
      </footer>
    </div>
  );
}
