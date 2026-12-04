const path = require('path');
const fs = require('fs');
const { app } = require('electron');
const { createWorker } = require('tesseract.js');

let workerPromise = null;
let tesseractQueue = Promise.resolve();
const activeOcrControllers = new Map();

function enqueueTesseractTask(fn) {
  const run = tesseractQueue.then(fn, fn);
  tesseractQueue = run.catch(() => {});
  return run;
}

function createTimedAbortSignal(timeoutMs, externalSignal) {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error('Gemini request timed out'));
  }, timeoutMs);

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason || new Error('OCR cancelled'));
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      onExternalAbort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    },
  };
}

function getConfigPath() {
  return path.join(app.getPath('userData'), 'ocr-config.json');
}

function getOcrConfig() {
  const defaults = { mode: 'ai', apiKey: '' };
  try {
    const file = getConfigPath();
    if (!fs.existsSync(file)) return defaults;
    const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    return {
      mode: parsed.mode === 'offline' ? 'offline' : 'ai',
      apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey.trim() : '',
    };
  } catch {
    return defaults;
  }
}

function saveOcrConfig(next) {
  const current = getOcrConfig();
  const updated = {
    mode: next?.mode === 'offline' ? 'offline' : 'ai',
    apiKey:
      typeof next?.apiKey === 'string' ? next.apiKey.trim() : current.apiKey,
  };
  fs.mkdirSync(path.dirname(getConfigPath()), { recursive: true });
  fs.writeFileSync(getConfigPath(), JSON.stringify(updated, null, 2), 'utf8');
  return updated;
}

function ensureTessdataDir() {
  const tessDir = path.join(app.getPath('userData'), 'tessdata');
  fs.mkdirSync(tessDir, { recursive: true });

  const packages = [
    { pkg: '@tesseract.js-data/ben', file: 'ben.traineddata.gz' },
    { pkg: '@tesseract.js-data/eng', file: 'eng.traineddata.gz' },
  ];

  for (const { pkg, file } of packages) {
    const dest = path.join(tessDir, file);
    if (fs.existsSync(dest)) continue;

    const pkgRoot = path.dirname(require.resolve(`${pkg}/package.json`));
    const bestPath = path.join(pkgRoot, '4.0.0_best_int', file);
    const stdPath = path.join(pkgRoot, '4.0.0', file);
    const src = fs.existsSync(bestPath) ? bestPath : stdPath;
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, dest);
    }
  }

  return tessDir;
}

function resetBrokenOcrWorker(expectedPromise, brokenWorker) {
  if (expectedPromise && workerPromise === expectedPromise) {
    workerPromise = null;
  }
  if (brokenWorker && typeof brokenWorker.terminate === 'function') {
    brokenWorker.terminate().catch(() => {});
  }
}

function resolveUnpackedPath(resolvedPath) {
  const unpacked = resolvedPath.replace(
    `${path.sep}app.asar${path.sep}`,
    `${path.sep}app.asar.unpacked${path.sep}`
  );
  return fs.existsSync(unpacked) ? unpacked : resolvedPath;
}

async function getOcrWorker() {
  if (!workerPromise) {
    let createdWorker = null;
    const currentPromise = (async () => {
      const langPath = ensureTessdataDir();
      const workerPath = resolveUnpackedPath(
        require.resolve('tesseract.js/src/worker-script/node/index.js')
      );
      const worker = await createWorker('ben+eng', 1, {
        langPath,
        workerPath,
        cacheMethod: 'none',
        errorHandler: (err) => {
          console.error('[Readify OCR] Tesseract worker error:', err);
          resetBrokenOcrWorker(currentPromise, worker);
        },
      });
      createdWorker = worker;
      if (worker?.worker && typeof worker.worker.on === 'function') {
        worker.worker.on('error', (err) => {
          console.error('[Readify OCR] Worker thread error:', err);
          resetBrokenOcrWorker(currentPromise, worker);
        });
        worker.worker.on('exit', (code) => {
          if (code !== 0) {
            console.warn(`[Readify OCR] Worker thread exited unexpectedly (code ${code})`);
          }
          if (workerPromise === currentPromise) {
            workerPromise = null;
          }
        });
      }
      await worker.setParameters({
        user_defined_dpi: '300',
        preserve_interword_spaces: '1',
      });
      return worker;
    })().catch((err) => {
      resetBrokenOcrWorker(currentPromise, createdWorker);
      throw err;
    });
    workerPromise = currentPromise;
  }
  return workerPromise;
}

async function recognizeWithTesseract(imageBytes, externalSignal) {
  return enqueueTesseractTask(async () => {
    if (externalSignal?.aborted) {
      const abortErr = new Error('OCR cancelled');
      abortErr.name = 'AbortError';
      throw abortErr;
    }
    const currentPromise = getOcrWorker();
    const worker = await currentPromise;
    if (externalSignal?.aborted) {
      const abortErr = new Error('OCR cancelled');
      abortErr.name = 'AbortError';
      throw abortErr;
    }
    try {
      const buffer = Buffer.from(imageBytes);
      const {
        data: { text, confidence },
      } = await worker.recognize(buffer);

      return {
        text: (text || '').trim(),
        confidence: Math.round(confidence || 0),
        engine: 'offline',
      };
    } catch (err) {
      resetBrokenOcrWorker(currentPromise, worker);
      throw err;
    }
  });
}

async function recognizePageForSearch(payload) {
  const pngBytes = payload?.pngBytes;
  const width = Number(payload?.width) || 0;
  const height = Number(payload?.height) || 0;
  if (!pngBytes || width <= 0 || height <= 0) {
    return { words: [] };
  }

  return enqueueTesseractTask(async () => {
    const currentPromise = getOcrWorker();
    const worker = await currentPromise;
    try {
      const buffer = Buffer.from(pngBytes);
      const { data } = await worker.recognize(buffer, undefined, { blocks: true });
      const words = [];

      for (const block of data?.blocks || []) {
        for (const para of block.paragraphs || []) {
          for (const line of para.lines || []) {
            for (const word of line.words || []) {
              const text = (word.text || '').trim();
              const b = word.bbox;
              if (!text || !b) continue;
              const w = (b.x1 - b.x0) / width;
              const h = (b.y1 - b.y0) / height;
              if (w <= 0 || h <= 0) continue;
              words.push({
                text,
                x: Math.max(0, Math.min(1, b.x0 / width)),
                y: Math.max(0, Math.min(1, b.y0 / height)),
                width: Math.max(0, Math.min(1, w)),
                height: Math.max(0, Math.min(1, h)),
              });
            }
          }
        }
      }

      return { words };
    } catch (err) {
      resetBrokenOcrWorker(currentPromise, worker);
      throw err;
    }
  }).catch((err) => {
    console.error('[Readify OCR Search] failed:', err);
    return {
      words: [],
      error: err instanceof Error ? err.message : 'OCR search failed',
    };
  });
}

async function callGeminiModel(model, base64Png, apiKey, externalSignal, timeoutMs = 8000) {
  if (externalSignal?.aborted) {
    const abortErr = new Error('OCR cancelled');
    abortErr.name = 'AbortError';
    throw abortErr;
  }
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const { signal, cleanup } = createTimedAbortSignal(timeoutMs, externalSignal);
  try {
    const res = await fetch(url, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              {
                text: [
                  'Extract all visible text and formulas from this image verbatim.',
                  '- Preserve exact Bengali and English words, spelling, punctuation, numbering, and line breaks.',
                  '- Whenever a mathematical or accounting formula has a stacked horizontal fraction bar (numerator over denominator), ALWAYS format that formula in inline LaTeX using `$...$` and `\\frac{numerator}{denominator}` (for example: `1. PBP = $\\frac{NCO}{Annual\\ CFAT}$ (CFAT সমান হলে)` or `2. PBP = $A + \\frac{NCO - C}{D}$ (CFAT অসমান হলে)`). Keep Bengali text outside `$...$`, and use `\\ ` for spaces inside multi-word names in LaTeX.',
                  '- Do NOT convert ordinary inline prose slashes (such as `Value/Base`) into `\\frac`; only use `\\frac` for stacked fraction formulas.',
                  '- Output ONLY the extracted text without markdown code fences or commentary.',
                ].join('\n'),
              },
              {
                inline_data: {
                  mime_type: 'image/png',
                  data: base64Png,
                },
              },
            ],
          },
        ],
        generationConfig: { temperature: 0 },
      }),
    });

    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(json?.error?.message || `Gemini HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    const text = json?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (typeof text !== 'string') {
      throw new Error('Empty response from Gemini');
    }
    return text.trim();
  } finally {
    cleanup();
  }
}

function isNonRetryableGeminiError(err) {
  const status = err?.status;
  if (status === 400 || status === 401 || status === 403) {
    return true;
  }
  const msg = String(err?.message || '').toLowerCase();
  return (
    msg.includes('api key not valid') ||
    msg.includes('api_key_invalid') ||
    msg.includes('permission denied') ||
    msg.includes('billing')
  );
}

async function recognizeWithGemini(rawPngBytes, apiKey, externalSignal) {
  const base64Png = Buffer.from(rawPngBytes).toString('base64');
  const models = [
    'gemini-flash-lite-latest',
    'gemini-3.5-flash-lite',
    'gemini-3.1-flash-lite',
    'gemini-3.8-flash',
  ];
  const deadline = Date.now() + 18000;
  let lastError = null;

  for (const model of models) {
    if (externalSignal?.aborted) {
      const abortErr = new Error('OCR cancelled');
      abortErr.name = 'AbortError';
      throw abortErr;
    }
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 500) break;

    try {
      const text = await callGeminiModel(
        model,
        base64Png,
        apiKey,
        externalSignal,
        Math.min(8000, remainingMs)
      );
      return {
        text,
        confidence: 99,
        engine: 'gemini',
      };
    } catch (err) {
      if (externalSignal?.aborted) {
        throw err;
      }
      lastError = err;
      if (isNonRetryableGeminiError(err)) {
        break;
      }
    }
  }

  throw lastError || new Error('Gemini OCR failed');
}

async function recognizePngPayload(payload) {
  const rawPng = payload?.rawPng ?? payload;
  const cleanPng = payload?.cleanPng ?? rawPng;
  const requestId = payload?.requestId;
  const config = getOcrConfig();

  const controller = new AbortController();
  if (requestId !== undefined && requestId !== null) {
    activeOcrControllers.set(requestId, controller);
  }

  try {
    if (config.mode === 'ai' && config.apiKey) {
      try {
        return await recognizeWithGemini(rawPng, config.apiKey, controller.signal);
      } catch (err) {
        if (controller.signal.aborted) {
          return {
            text: '',
            confidence: 0,
            engine: 'gemini',
            cancelled: true,
          };
        }
        // Fall back to offline Tesseract automatically when offline or rate-limited
        const reason = err instanceof Error ? err.message : 'AI unavailable';
        console.warn('[Readify OCR] Gemini fallback:', reason);
        const fallback = await recognizeWithTesseract(cleanPng, controller.signal);
        if (controller.signal.aborted) {
          return {
            text: '',
            confidence: 0,
            engine: 'offline',
            cancelled: true,
          };
        }
        return {
          ...fallback,
          fallbackReason: reason,
        };
      }
    }

    const result = await recognizeWithTesseract(cleanPng, controller.signal);
    if (controller.signal.aborted) {
      return {
        text: '',
        confidence: 0,
        engine: 'offline',
        cancelled: true,
      };
    }
    return result;
  } catch (err) {
    if (controller.signal.aborted || err?.name === 'AbortError') {
      return {
        text: '',
        confidence: 0,
        engine: config.mode === 'ai' ? 'gemini' : 'offline',
        cancelled: true,
      };
    }
    throw err;
  } finally {
    if (requestId !== undefined && requestId !== null) {
      activeOcrControllers.delete(requestId);
    }
  }
}

function cancelOcrRequest(requestId) {
  if (requestId !== undefined && requestId !== null) {
    const controller = activeOcrControllers.get(requestId);
    if (controller) {
      controller.abort(new Error('OCR cancelled by user'));
      activeOcrControllers.delete(requestId);
    }
    return;
  }
  for (const controller of activeOcrControllers.values()) {
    controller.abort(new Error('OCR cancelled by user'));
  }
  activeOcrControllers.clear();
}

async function terminateOcrWorker() {
  if (!workerPromise) return;
  try {
    const worker = await workerPromise;
    await worker.terminate();
  } catch {
    // Ignore cleanup errors on exit
  } finally {
    workerPromise = null;
  }
}

module.exports = {
  getOcrConfig,
  saveOcrConfig,
  recognizePngPayload,
  recognizePageForSearch,
  cancelOcrRequest,
  terminateOcrWorker,
};
