const { app, BrowserWindow, ipcMain, dialog, nativeTheme, Menu, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const koffi = require('koffi');
const {
  getOcrConfig,
  saveOcrConfig,
  recognizePngPayload,
  cancelOcrRequest,
  terminateOcrWorker,
} = require('./ocrService.cjs');

let mainWindow = null;
let rendererReady = false;
let pendingOpenFilePath = extractPdfPathFromArgv(process.argv);

function extractPdfPathFromArgv(argv) {
  if (!Array.isArray(argv)) return null;
  for (const arg of argv.slice(1)) {
    if (!arg || typeof arg !== 'string') continue;
    if (arg.startsWith('-') || arg === '.') continue;
    try {
      const resolved = path.resolve(arg);
      if (
        resolved.toLowerCase().endsWith('.pdf') &&
        fs.existsSync(resolved) &&
        fs.statSync(resolved).isFile()
      ) {
        return resolved;
      }
    } catch {
      // Ignore invalid command line path arguments
    }
  }
  return null;
}

function deliverExternalPdf(filePath) {
  if (!filePath) return;
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
    if (rendererReady) {
      mainWindow.webContents.send('file:open-external-pdf', filePath);
      return;
    }
  }
  pendingOpenFilePath = filePath;
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, commandLine) => {
    const pdfPath = extractPdfPathFromArgv(commandLine);
    if (pdfPath) {
      deliverExternalPdf(pdfPath);
    } else if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

app.on('open-file', (event, filePath) => {
  event.preventDefault();
  const pdfPath = extractPdfPathFromArgv(['', filePath]);
  if (pdfPath) deliverExternalPdf(pdfPath);
});

function applyDwmWindowAttributes(win) {
  if (process.platform !== 'win32' || !win || win.isDestroyed()) return;
  try {
    const dwmapi = koffi.load('dwmapi.dll');
    const DwmSetWindowAttribute = dwmapi.func('long __stdcall DwmSetWindowAttribute(intptr hwnd, uint32 dwAttribute, uint32 *pvAttribute, uint32 cbAttribute)');
    const hwnd = win.getNativeWindowHandle().readBigInt64LE(0);

    const disableTransitions = [0];
    DwmSetWindowAttribute(hwnd, 3, disableTransitions, 4); // DWMWA_TRANSITIONS_FORCEDISABLED = FALSE

    const borderNone = [0xFFFFFFFE]; // DWMWA_COLOR_NONE
    DwmSetWindowAttribute(hwnd, 34, borderNone, 4); // DWMWA_BORDER_COLOR = None
  } catch (err) {
    console.warn('DWM attributes update failed:', err);
  }
}

function getWindowStatePayload() {
  return {
    isMaximized: mainWindow ? mainWindow.isMaximized() : false,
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
  const candidates = [
    path.resolve(__dirname, '..', '..'),
    app.getPath('documents'),
  ];
  const seen = new Set();
  const results = [];

  for (const dir of candidates) {
    try {
      if (!fs.existsSync(dir)) continue;
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.pdf')) continue;
        const fullPath = path.join(dir, entry.name);
        if (seen.has(fullPath)) continue;
        seen.add(fullPath);
        const stat = fs.statSync(fullPath);
        results.push({
          name: entry.name,
          path: fullPath,
          size: stat.size,
        });
      }
    } catch {
      // Ignore inaccessible directories
    }
    if (results.length >= 12) break;
  }

  return results.slice(0, 12);
}

const MIN_WINDOW_WORKAREA_RATIO = 0.65;

function getMinWindowSizeForWorkArea(workArea) {
  return {
    minWidth: Math.max(1, Math.round(workArea.width * MIN_WINDOW_WORKAREA_RATIO)),
    minHeight: Math.max(1, Math.round(workArea.height * MIN_WINDOW_WORKAREA_RATIO)),
  };
}

function createWindow() {
  nativeTheme.themeSource = 'dark';

  const primaryWorkArea = screen.getPrimaryDisplay().workArea;
  const initialMin = getMinWindowSizeForWorkArea(primaryWorkArea);
  const initialWidth = Math.max(
    initialMin.minWidth,
    Math.min(1260, Math.round(primaryWorkArea.width * 0.68))
  );
  const initialHeight = Math.max(
    initialMin.minHeight,
    Math.min(820, Math.round(primaryWorkArea.height * 0.79))
  );

  const disableGpu = process.argv.includes('--disable-gpu');

  mainWindow = new BrowserWindow({
    title: 'Readify',
    width: initialWidth,
    height: initialHeight,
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

  applyDwmWindowAttributes(mainWindow);
  try {
    mainWindow.webContents.setVisualZoomLevelLimits(1, 1);
  } catch {
    // Ignore if unsupported
  }

  let appliedMinWidth = initialMin.minWidth;
  let appliedMinHeight = initialMin.minHeight;
  let clampSizeTimer = null;

  const clampWindowToMinimum = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMaximized() || mainWindow.isFullScreen()) return;
    const bounds = mainWindow.getBounds();
    if (bounds.width < appliedMinWidth || bounds.height < appliedMinHeight) {
      mainWindow.setSize(
        Math.max(bounds.width, appliedMinWidth),
        Math.max(bounds.height, appliedMinHeight)
      );
    }
  };

  const syncWindowMinimumSize = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const display = screen.getDisplayMatching(mainWindow.getBounds());
    const { minWidth, minHeight } = getMinWindowSizeForWorkArea(display.workArea);

    if (minWidth !== appliedMinWidth || minHeight !== appliedMinHeight) {
      appliedMinWidth = minWidth;
      appliedMinHeight = minHeight;
      mainWindow.setMinimumSize(minWidth, minHeight);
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
    if (!mainWindow || mainWindow.isDestroyed()) return;
    applyDwmWindowAttributes(mainWindow);
    syncWindowMinimumSize();
    if (!mainWindow.isVisible()) {
      mainWindow.show();
    }
    applyDwmWindowAttributes(mainWindow);
  };

  let readyToShowFallbackTimer = setTimeout(() => {
    readyToShowFallbackTimer = null;
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
      console.warn('[Readify] ready-to-show timed out; forcing window visible.');
      showWindowSafely();
    }
  }, 3000);

  if (!isProdMode) {
    mainWindow.loadURL(devServerUrl).catch(() => {
      if (fs.existsSync(distIndexPath)) {
        mainWindow.loadFile(distIndexPath).catch((err) => {
          console.error('[Readify] Failed to load dist/index.html:', err);
        });
      }
    });
  } else {
    mainWindow.loadFile(distIndexPath).catch((err) => {
      console.error('[Readify] Failed to load dist/index.html:', err);
    });
  }

  mainWindow.once('ready-to-show', () => {
    if (readyToShowFallbackTimer) {
      clearTimeout(readyToShowFallbackTimer);
      readyToShowFallbackTimer = null;
    }
    showWindowSafely();
  });

  mainWindow.webContents.once('did-finish-load', () => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
      setTimeout(() => {
        if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
          if (readyToShowFallbackTimer) {
            clearTimeout(readyToShowFallbackTimer);
            readyToShowFallbackTimer = null;
          }
          showWindowSafely();
        }
      }, 250);
    }
  });

  mainWindow.webContents.on(
    'did-fail-load',
    (_event, errorCode, errorDescription, validatedURL) => {
      console.error(
        `[Readify] Renderer failed to load (${errorCode}): ${errorDescription} [${validatedURL}]`
      );
      showWindowSafely();
    }
  );

  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    console.error('[Readify] Renderer process gone:', details);
  });

  const emitState = () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      applyDwmWindowAttributes(mainWindow);
      mainWindow.webContents.send('window:state-changed', getWindowStatePayload());
    }
  };

  mainWindow.on('maximize', emitState);
  mainWindow.on('unmaximize', emitState);
  mainWindow.on('move', syncWindowMinimumSize);
  screen.on('display-metrics-changed', syncWindowMinimumSize);
  screen.on('display-added', syncWindowMinimumSize);
  screen.on('display-removed', syncWindowMinimumSize);

  mainWindow.webContents.on('context-menu', (_event, params) => {
    if (params.selectionText && params.selectionText.trim().length > 0) {
      const ctxMenu = Menu.buildFromTemplate([
        { role: 'copy', label: 'Copy' },
        { type: 'separator' },
        { role: 'selectAll', label: 'Select All' },
      ]);
      ctxMenu.popup({ window: mainWindow });
    }
  });

  mainWindow.webContents.on('did-start-loading', () => {
    rendererReady = false;
  });

  mainWindow.on('closed', () => {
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
    rendererReady = false;
    mainWindow = null;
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
  ipcMain.handle('dialog:open-pdf', async () => {
    if (!mainWindow) return null;
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      title: 'Open PDF Document',
      properties: ['openFile'],
      filters: [{ name: 'PDF Documents', extensions: ['pdf'] }],
    });
    if (canceled || filePaths.length === 0) return null;
    return readPdfFromDisk(filePaths[0]);
  });

  ipcMain.handle('file:read-pdf', async (_event, filePath) => {
    return readPdfFromDisk(filePath);
  });

  ipcMain.handle('file:read-pdf-range', async (_event, filePath, begin, end) => {
    if (!filePath || typeof filePath !== 'string') return null;
    const resolved = path.resolve(filePath);
    if (!resolved.toLowerCase().endsWith('.pdf') || !fs.existsSync(resolved)) return null;
    const start = Math.max(0, Math.floor(Number(begin) || 0));
    const finish = Math.max(start, Math.floor(Number(end) || 0));
    return readFileSlice(resolved, start, finish - start);
  });

  ipcMain.handle('file:consume-pending-pdf', async () => {
    rendererReady = true;
    if (!pendingOpenFilePath) return null;
    const filePath = pendingOpenFilePath;
    pendingOpenFilePath = null;
    return readPdfFromDisk(filePath);
  });

  ipcMain.handle('file:list-workspace-pdfs', async () => {
    return listWorkspacePdfs();
  });

  ipcMain.handle('ocr:recognize', async (_event, payload) => {
    return recognizePngPayload(payload);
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

  ipcMain.handle('window:get-state', async () => {
    return getWindowStatePayload();
  });

  ipcMain.handle('window:control', async (_event, action) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (action === 'minimize') mainWindow.minimize();
    else if (action === 'maximize') {
      if (mainWindow.isMaximized()) mainWindow.unmaximize();
      else mainWindow.maximize();
    } else if (action === 'close') {
      mainWindow.close();
    }
  });

  createWindow();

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
