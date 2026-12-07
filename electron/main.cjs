const { app, BrowserWindow, ipcMain, dialog, nativeTheme, Menu, screen, clipboard, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const koffi = require('koffi');
const {
  getOcrConfig,
  saveOcrConfig,
  recognizePngPayload,
  recognizePageForSearch,
  cancelOcrRequest,
  terminateOcrWorker,
} = require('./ocrService.cjs');
const { saveAnnotatedPdf } = require('./pdfSaveService.cjs');

const ALLOWED_EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

function sanitizeExternalUrl(rawUrl) {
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

async function openExternalSafely(rawUrl) {
  const safeUrl = sanitizeExternalUrl(rawUrl);
  if (!safeUrl) return false;
  try {
    await shell.openExternal(safeUrl);
    return true;
  } catch (err) {
    console.warn('[Readify] Failed to open external URL:', err);
    return false;
  }
}

const windows = new Map(); // windowId -> { win, rendererReady, pendingFilePath, hasLoadedPdf }
let pendingInitialPdfPaths = extractPdfPathsFromArgv(process.argv);

function extractPdfPathsFromArgv(argv) {
  if (!Array.isArray(argv)) return [];
  const found = [];
  const seen = new Set();
  for (const arg of argv.slice(1)) {
    if (!arg || typeof arg !== 'string') continue;
    if (arg.startsWith('-') || arg === '.') continue;
    try {
      const resolved = path.resolve(arg);
      const key = resolved.toLowerCase();
      if (
        !seen.has(key) &&
        resolved.toLowerCase().endsWith('.pdf') &&
        fs.existsSync(resolved) &&
        fs.statSync(resolved).isFile()
      ) {
        seen.add(key);
        found.push(resolved);
      }
    } catch {
      // Ignore invalid command line path arguments
    }
  }
  return found;
}

function getTargetWindowForReuse() {
  for (const meta of windows.values()) {
    if (!meta.win.isDestroyed() && !meta.hasLoadedPdf && !meta.pendingFilePath) {
      return meta;
    }
  }
  return null;
}

function deliverExternalPdf(filePath) {
  if (!filePath) return;
  if (!app.isReady()) {
    pendingInitialPdfPaths.push(filePath);
    return;
  }

  const idleMeta = getTargetWindowForReuse();
  if (idleMeta) {
    const { win } = idleMeta;
    if (win.isMinimized()) win.restore();
    win.focus();
    idleMeta.hasLoadedPdf = true;
    if (idleMeta.rendererReady) {
      win.webContents.send('file:open-external-pdf', filePath);
    } else {
      idleMeta.pendingFilePath = filePath;
    }
    return;
  }

  createWindow(filePath);
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, commandLine) => {
    const pdfPaths = extractPdfPathsFromArgv(commandLine);
    if (pdfPaths.length > 0) {
      for (const pdfPath of pdfPaths) {
        deliverExternalPdf(pdfPath);
      }
    } else {
      const focused = BrowserWindow.getFocusedWindow();
      const target =
        focused && !focused.isDestroyed()
          ? focused
          : Array.from(windows.values()).find((m) => !m.win.isDestroyed())?.win;
      if (target) {
        if (target.isMinimized()) target.restore();
        target.focus();
      } else if (app.isReady()) {
        createWindow();
      }
    }
  });
}

app.on('open-file', (event, filePath) => {
  event.preventDefault();
  const pdfPaths = extractPdfPathsFromArgv(['', filePath]);
  for (const pdfPath of pdfPaths) {
    deliverExternalPdf(pdfPath);
  }
});

let cachedDwmSetWindowAttribute = null;
function getDwmSetWindowAttribute() {
  if (cachedDwmSetWindowAttribute) return cachedDwmSetWindowAttribute;
  const dwmapi = koffi.load('dwmapi.dll');
  cachedDwmSetWindowAttribute = dwmapi.func(
    'long __stdcall DwmSetWindowAttribute(intptr hwnd, uint32 dwAttribute, uint32 *pvAttribute, uint32 cbAttribute)'
  );
  return cachedDwmSetWindowAttribute;
}

function applyDwmWindowAttributes(win) {
  if (process.platform !== 'win32' || !win || win.isDestroyed()) return;
  try {
    const DwmSetWindowAttribute = getDwmSetWindowAttribute();
    const hwnd = win.getNativeWindowHandle().readBigInt64LE(0);

    const disableTransitions = [0];
    DwmSetWindowAttribute(hwnd, 3, disableTransitions, 4); // DWMWA_TRANSITIONS_FORCEDISABLED = FALSE

    const borderNone = [0xFFFFFFFE]; // DWMWA_COLOR_NONE
    DwmSetWindowAttribute(hwnd, 34, borderNone, 4); // DWMWA_BORDER_COLOR = None
  } catch (err) {
    console.warn('DWM attributes update failed:', err);
  }
}

function getWindowStatePayload(win) {
  return {
    isMaximized: win && !win.isDestroyed() ? win.isMaximized() : false,
  };
}

const PDF_STREAM_THRESHOLD_BYTES = 8 * 1024 * 1024;
const PDF_INITIAL_CHUNK_BYTES = 256 * 1024;

async function readFileSlice(resolvedPath, start, requestedLength) {
  const safeStart = Math.max(0, Math.floor(Number(start) || 0));
  const safeLength = Math.max(0, Math.floor(Number(requestedLength) || 0));
  if (safeLength === 0) return new Uint8Array(0);

  const handle = await fs.promises.open(resolvedPath, 'r');
  try {
    const stat = await handle.stat();
    const clampedLength = Math.max(0, Math.min(safeLength, stat.size - safeStart));
    if (clampedLength === 0) return new Uint8Array(0);
    const buffer = Buffer.allocUnsafe(clampedLength);
    const { bytesRead } = await handle.read(buffer, 0, clampedLength, safeStart);
    return new Uint8Array(buffer.buffer, buffer.byteOffset, bytesRead);
  } finally {
    await handle.close();
  }
}

async function readPdfFromDisk(filePath) {
  if (!filePath || typeof filePath !== 'string') return null;
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) return null;
  const stat = await fs.promises.stat(resolved);
  if (!stat.isFile()) return null;

  if (stat.size <= PDF_STREAM_THRESHOLD_BYTES) {
    const buffer = await fs.promises.readFile(resolved);
    return {
      name: path.basename(resolved),
      path: resolved,
      size: stat.size,
      data: new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength),
    };
  }

  const initialChunk = await readFileSlice(resolved, 0, Math.min(PDF_INITIAL_CHUNK_BYTES, stat.size));
  return {
    name: path.basename(resolved),
    path: resolved,
    size: stat.size,
    initialChunk,
  };
}

function listWorkspacePdfs() {
  const candidates = [];
  if (!app.isPackaged) {
    candidates.push(path.resolve(__dirname, '..'));
  }
  candidates.push(app.getPath('downloads'), app.getPath('documents'));

  const seen = new Set();
  const results = [];

  for (const dir of candidates) {
    try {
      if (!dir || !fs.existsSync(dir)) continue;
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.pdf')) continue;
        const fullPath = path.join(dir, entry.name);
        const key = process.platform === 'win32' ? fullPath.toLowerCase() : fullPath;
        if (seen.has(key)) continue;
        seen.add(key);
        try {
          const stat = fs.statSync(fullPath);
          results.push({
            name: entry.name,
            path: fullPath,
            size: stat.size,
            mtimeMs: stat.mtimeMs,
          });
        } catch {
          // Ignore individual unreadable or locked files
        }
      }
    } catch {
      // Ignore inaccessible directories
    }
  }

  results.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return results.slice(0, 12).map(({ name, path: filePath, size }) => ({
    name,
    path: filePath,
    size,
  }));
}

const MIN_WINDOW_WORKAREA_RATIO = 0.5;

function getMinWindowSizeForWorkArea(workArea) {
  return {
    minWidth: Math.max(1, Math.round(workArea.width * MIN_WINDOW_WORKAREA_RATIO)),
    minHeight: Math.max(1, Math.round(workArea.height * MIN_WINDOW_WORKAREA_RATIO)),
  };
}

function createWindow(initialFilePath = null) {
  nativeTheme.themeSource = 'dark';

  const anchorWin =
    BrowserWindow.getFocusedWindow() ||
    Array.from(windows.values())
      .reverse()
      .find((m) => !m.win.isDestroyed())?.win;

  const targetDisplay =
    anchorWin && !anchorWin.isDestroyed()
      ? screen.getDisplayMatching(anchorWin.getBounds())
      : screen.getPrimaryDisplay();
  const primaryWorkArea = targetDisplay.workArea;
  const initialMin = getMinWindowSizeForWorkArea(primaryWorkArea);
  const initialWidth = Math.max(
    initialMin.minWidth,
    Math.min(1260, Math.round(primaryWorkArea.width * 0.68))
  );
  const initialHeight = Math.max(
    initialMin.minHeight,
    Math.min(820, Math.round(primaryWorkArea.height * 0.79))
  );

  let initialX;
  let initialY;
  if (anchorWin && !anchorWin.isDestroyed() && !anchorWin.isMaximized() && !anchorWin.isFullScreen()) {
    const prevBounds = anchorWin.getBounds();
    const maxX = primaryWorkArea.x + Math.max(0, primaryWorkArea.width - initialWidth);
    const maxY = primaryWorkArea.y + Math.max(0, primaryWorkArea.height - initialHeight);
    initialX = Math.min(maxX, Math.max(primaryWorkArea.x, prevBounds.x + 28));
    initialY = Math.min(maxY, Math.max(primaryWorkArea.y, prevBounds.y + 28));
  }

  const disableGpu = process.argv.includes('--disable-gpu');
  const appIconPath = path.join(__dirname, '..', 'brand-logo', 'exports', 'icon.ico');

  const win = new BrowserWindow({
    title: 'Readify',
    ...(fs.existsSync(appIconPath) ? { icon: appIconPath } : {}),
    width: initialWidth,
    height: initialHeight,
    ...(typeof initialX === 'number' && typeof initialY === 'number'
      ? { x: initialX, y: initialY }
      : {}),
    minWidth: initialMin.minWidth,
    minHeight: initialMin.minHeight,
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#00000000',
      symbolColor: '#e2e8f0',
      height: 46,
    },
    transparent: false,
    backgroundColor: disableGpu ? '#0f172a' : '#00000000',
    backgroundMaterial:
      process.platform === 'win32' && !disableGpu ? 'acrylic' : undefined,
    roundedCorners: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  const winId = win.id;
  const winMeta = {
    win,
    rendererReady: false,
    pendingFilePath: initialFilePath || null,
    hasLoadedPdf: Boolean(initialFilePath),
  };
  windows.set(winId, winMeta);

  applyDwmWindowAttributes(win);
  try {
    win.webContents.setVisualZoomLevelLimits(1, 1);
  } catch {
    // Ignore if unsupported
  }

  let appliedMinWidth = initialMin.minWidth;
  let appliedMinHeight = initialMin.minHeight;
  let clampSizeTimer = null;

  const clampWindowToMinimum = () => {
    if (win.isDestroyed()) return;
    if (win.isMaximized() || win.isFullScreen()) return;
    const bounds = win.getBounds();
    if (bounds.width < appliedMinWidth || bounds.height < appliedMinHeight) {
      win.setSize(
        Math.max(bounds.width, appliedMinWidth),
        Math.max(bounds.height, appliedMinHeight)
      );
    }
  };

  const syncWindowMinimumSize = () => {
    if (win.isDestroyed()) return;
    const display = screen.getDisplayMatching(win.getBounds());
    const { minWidth, minHeight } = getMinWindowSizeForWorkArea(display.workArea);

    if (minWidth !== appliedMinWidth || minHeight !== appliedMinHeight) {
      appliedMinWidth = minWidth;
      appliedMinHeight = minHeight;
      win.setMinimumSize(minWidth, minHeight);
    }

    if (clampSizeTimer) clearTimeout(clampSizeTimer);
    clampSizeTimer = setTimeout(() => {
      clampSizeTimer = null;
      clampWindowToMinimum();
    }, 120);
  };

  const devServerUrl = process.env.VITE_DEV_SERVER_URL || 'http://localhost:5173';
  const distIndexPath = path.join(__dirname, '..', 'dist', 'index.html');
  const isProdMode =
    app.isPackaged ||
    process.env.ELECTRON_START_MODE === 'prod' ||
    process.argv.includes('--prod');

  const showWindowSafely = () => {
    if (win.isDestroyed()) return;
    applyDwmWindowAttributes(win);
    syncWindowMinimumSize();
    if (!win.isVisible()) {
      win.show();
    }
    applyDwmWindowAttributes(win);
  };

  let readyToShowFallbackTimer = setTimeout(() => {
    readyToShowFallbackTimer = null;
    if (!win.isDestroyed() && !win.isVisible()) {
      console.warn('[Readify] ready-to-show timed out; forcing window visible.');
      showWindowSafely();
    }
  }, 3000);

  if (!isProdMode) {
    win.loadURL(devServerUrl).catch(() => {
      if (fs.existsSync(distIndexPath)) {
        win.loadFile(distIndexPath).catch((err) => {
          console.error('[Readify] Failed to load dist/index.html:', err);
        });
      }
    });
  } else {
    win.loadFile(distIndexPath).catch((err) => {
      console.error('[Readify] Failed to load dist/index.html:', err);
    });
  }

  win.once('ready-to-show', () => {
    if (readyToShowFallbackTimer) {
      clearTimeout(readyToShowFallbackTimer);
      readyToShowFallbackTimer = null;
    }
    showWindowSafely();
  });

  win.webContents.once('did-finish-load', () => {
    if (!win.isDestroyed() && !win.isVisible()) {
      setTimeout(() => {
        if (!win.isDestroyed() && !win.isVisible()) {
          if (readyToShowFallbackTimer) {
            clearTimeout(readyToShowFallbackTimer);
            readyToShowFallbackTimer = null;
          }
          showWindowSafely();
        }
      }, 250);
    }
  });

  win.webContents.on(
    'did-fail-load',
    (_event, errorCode, errorDescription, validatedURL) => {
      console.error(
        `[Readify] Renderer failed to load (${errorCode}): ${errorDescription} [${validatedURL}]`
      );
      showWindowSafely();
    }
  );

  win.webContents.on('render-process-gone', (_event, details) => {
    console.error('[Readify] Renderer process gone:', details);
  });

  const emitState = () => {
    if (!win.isDestroyed()) {
      applyDwmWindowAttributes(win);
      win.webContents.send('window:state-changed', getWindowStatePayload(win));
    }
  };

  win.on('maximize', emitState);
  win.on('unmaximize', emitState);
  win.on('move', syncWindowMinimumSize);
  screen.on('display-metrics-changed', syncWindowMinimumSize);
  screen.on('display-added', syncWindowMinimumSize);
  screen.on('display-removed', syncWindowMinimumSize);

  win.webContents.setWindowOpenHandler(({ url }) => {
    openExternalSafely(url);
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, url) => {
    const isLocalDev = !isProdMode && url.startsWith(devServerUrl);
    const isLocalFile = url.startsWith('file://');
    if (isLocalDev || isLocalFile) return;
    event.preventDefault();
    openExternalSafely(url);
  });

  win.webContents.on('context-menu', (_event, params) => {
    const safeLinkUrl = sanitizeExternalUrl(params.linkURL);
    const hasSelection = Boolean(params.selectionText && params.selectionText.trim().length > 0);
    if (!safeLinkUrl && !hasSelection) return;

    const template = [];
    if (safeLinkUrl) {
      template.push(
        {
          label: 'Open Link in Browser',
          click: () => {
            openExternalSafely(safeLinkUrl);
          },
        },
        {
          label: 'Copy Link Address',
          click: () => {
            clipboard.writeText(safeLinkUrl);
          },
        }
      );
      if (hasSelection) {
        template.push({ type: 'separator' });
      }
    }
    if (hasSelection) {
      template.push(
        { role: 'copy', label: 'Copy' },
        { type: 'separator' },
        { role: 'selectAll', label: 'Select All' }
      );
    }

    const ctxMenu = Menu.buildFromTemplate(template);
    ctxMenu.popup({ window: win });
  });

  win.webContents.on('did-start-loading', () => {
    winMeta.rendererReady = false;
  });

  win.on('closed', () => {
    if (readyToShowFallbackTimer) {
      clearTimeout(readyToShowFallbackTimer);
      readyToShowFallbackTimer = null;
    }
    if (clampSizeTimer) {
      clearTimeout(clampSizeTimer);
      clampSizeTimer = null;
    }
    screen.removeListener('display-metrics-changed', syncWindowMinimumSize);
    screen.removeListener('display-added', syncWindowMinimumSize);
    screen.removeListener('display-removed', syncWindowMinimumSize);
    windows.delete(winId);
  });
}

function migrateLegacyOcrConfig() {
  try {
    const newDir = app.getPath('userData');
    const newCfg = path.join(newDir, 'ocr-config.json');
    if (fs.existsSync(newCfg)) return;

    const legacyDirs = [
      path.join(app.getPath('appData'), 'glass-pdf-reader'),
      path.join(app.getPath('appData'), 'readify'),
    ];
    for (const oldDir of legacyDirs) {
      if (oldDir === newDir) continue;
      const oldCfg = path.join(oldDir, 'ocr-config.json');
      if (fs.existsSync(oldCfg)) {
        fs.mkdirSync(newDir, { recursive: true });
        fs.copyFileSync(oldCfg, newCfg);
        break;
      }
    }
  } catch {
    // Ignore migration errors
  }
}

app.whenReady().then(() => {
  if (!gotSingleInstanceLock) return;
  app.setName('Readify');
  migrateLegacyOcrConfig();
  Menu.setApplicationMenu(null);
  ipcMain.handle('dialog:open-pdf', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return null;
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      title: 'Open PDF Document',
      properties: ['openFile'],
      filters: [{ name: 'PDF Documents', extensions: ['pdf'] }],
    });
    if (canceled || filePaths.length === 0) return null;
    const file = await readPdfFromDisk(filePaths[0]);
    const meta = windows.get(win.id);
    if (file && meta) meta.hasLoadedPdf = true;
    return file;
  });

  ipcMain.handle('file:read-pdf', async (event, filePath) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const file = await readPdfFromDisk(filePath);
    const meta = win && !win.isDestroyed() ? windows.get(win.id) : null;
    if (file && meta) meta.hasLoadedPdf = true;
    return file;
  });

  ipcMain.handle('file:read-pdf-range', async (_event, filePath, begin, end) => {
    if (!filePath || typeof filePath !== 'string') return null;
    const resolved = path.resolve(filePath);
    if (!resolved.toLowerCase().endsWith('.pdf') || !fs.existsSync(resolved)) return null;
    const start = Math.max(0, Math.floor(Number(begin) || 0));
    const finish = Math.max(start, Math.floor(Number(end) || 0));
    return readFileSlice(resolved, start, finish - start);
  });

  ipcMain.handle('file:consume-pending-pdf', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return null;
    const meta = windows.get(win.id);
    if (!meta) return null;
    meta.rendererReady = true;
    if (!meta.pendingFilePath) return null;
    const filePath = meta.pendingFilePath;
    meta.pendingFilePath = null;
    const file = await readPdfFromDisk(filePath);
    if (file) meta.hasLoadedPdf = true;
    return file;
  });

  ipcMain.handle('file:list-workspace-pdfs', async () => {
    return listWorkspacePdfs();
  });

  ipcMain.handle('ocr:recognize', async (_event, payload) => {
    return recognizePngPayload(payload);
  });

  ipcMain.handle('ocr:recognize-search-page', async (_event, payload) => {
    return recognizePageForSearch(payload);
  });

  ipcMain.handle('ocr:cancel', async (_event, requestId) => {
    cancelOcrRequest(requestId);
  });

  ipcMain.handle('ocr:get-config', async () => {
    return getOcrConfig();
  });

  ipcMain.handle('ocr:save-config', async (_event, config) => {
    return saveOcrConfig(config);
  });

  ipcMain.handle('clipboard:write-text', async (_event, text) => {
    if (typeof text !== 'string') return false;
    clipboard.writeText(text);
    return true;
  });

  ipcMain.handle('shell:open-external', async (_event, url) => {
    return openExternalSafely(url);
  });

  const handleSavePdfRequest = async (event, payload, forceSaveAs) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) {
      return { ok: false, error: 'Window is no longer available.' };
    }

    const sourcePath = payload && typeof payload.sourcePath === 'string' ? payload.sourcePath.trim() : '';
    let targetPath = !forceSaveAs && sourcePath ? path.resolve(sourcePath) : '';

    if (!targetPath) {
      const fallbackName =
        (payload && typeof payload.defaultFileName === 'string' && payload.defaultFileName.trim()) ||
        (sourcePath ? path.basename(sourcePath) : 'document.pdf');
      const suggestedPath = sourcePath
        ? path.join(path.dirname(path.resolve(sourcePath)), fallbackName)
        : path.join(app.getPath('documents'), fallbackName);

      const { canceled, filePath } = await dialog.showSaveDialog(win, {
        title: forceSaveAs ? 'Save PDF As' : 'Save PDF',
        defaultPath: suggestedPath,
        filters: [{ name: 'PDF Documents', extensions: ['pdf'] }],
      });
      if (canceled || !filePath) {
        return { ok: false, canceled: true };
      }
      targetPath = filePath.toLowerCase().endsWith('.pdf') ? filePath : `${filePath}.pdf`;
    }

    try {
      return await saveAnnotatedPdf({
        sourcePath,
        sourceBytes: payload ? payload.sourceBytes : null,
        targetPath,
        pageAnnotations: (payload && payload.pageAnnotations) || {},
        hydratedPages: (payload && payload.hydratedPages) || [],
      });
    } catch (err) {
      return {
        ok: false,
        error: err && err.message ? err.message : 'Failed to save PDF.',
      };
    }
  };

  ipcMain.handle('pdf:save', (event, payload) => handleSavePdfRequest(event, payload, false));
  ipcMain.handle('pdf:save-as', (event, payload) => handleSavePdfRequest(event, payload, true));

  ipcMain.handle('window:get-state', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    return getWindowStatePayload(win);
  });

  ipcMain.handle('window:control', async (event, action) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return;
    if (action === 'minimize') win.minimize();
    else if (action === 'maximize') {
      if (win.isMaximized()) win.unmaximize();
      else win.maximize();
    } else if (action === 'close') {
      win.close();
    }
  });

  ipcMain.on('window:set-has-doc', (event, hasDoc) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return;
    const meta = windows.get(win.id);
    if (meta) meta.hasLoadedPdf = Boolean(hasDoc);
  });

  const initialPaths = pendingInitialPdfPaths.splice(0);
  if (initialPaths.length > 0) {
    for (const pdfPath of initialPaths) {
      createWindow(pdfPath);
    }
  } else {
    createWindow();
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
}).catch((err) => {
  console.error('Startup failed:', err);
  app.quit();
});

app.on('child-process-gone', (_event, details) => {
  console.error('[Readify] Child process gone:', details);
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('will-quit', () => {
  terminateOcrWorker();
});
