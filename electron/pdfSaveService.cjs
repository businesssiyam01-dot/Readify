const fs = require('fs');
const path = require('path');
const {
  PDFDocument,
  PDFName,
  PDFArray,
  PDFDict,
  PDFRef,
  PDFString,
  PDFHexString,
} = require('pdf-lib');

function hexToRgbUnit(hex) {
  if (typeof hex !== 'string') return [1, 0.9, 0];
  const cleaned = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) return [1, 0.9, 0];
  const r = parseInt(cleaned.slice(0, 2), 16) / 255;
  const g = parseInt(cleaned.slice(2, 4), 16) / 255;
  const b = parseInt(cleaned.slice(4, 6), 16) / 255;
  return [
    Math.min(1, Math.max(0, Number(r.toFixed(4)))),
    Math.min(1, Math.max(0, Number(g.toFixed(4)))),
    Math.min(1, Math.max(0, Number(b.toFixed(4)))),
  ];
}

function decodePdfText(val) {
  if (!val) return '';
  if (val instanceof PDFString || val instanceof PDFHexString) {
    return val.decodeText();
  }
  if (typeof val.decodeText === 'function') {
    return val.decodeText();
  }
  return '';
}

function isReadifyAnnotation(annotDict) {
  if (!annotDict) return false;
  const title = decodePdfText(annotDict.get(PDFName.of('T')));
  if (title === 'Readify') return true;
  const nm = decodePdfText(annotDict.get(PDFName.of('NM')));
  if (nm.startsWith('readify:')) return true;
  return false;
}

function ensureReadifyOcg(doc) {
  const ctx = doc.context;
  let ocProps = doc.catalog.lookupMaybe(PDFName.of('OCProperties'), PDFDict);
  let ocgsArray = ocProps ? ocProps.lookupMaybe(PDFName.of('OCGs'), PDFArray) : null;

  if (ocgsArray) {
    for (let i = 0; i < ocgsArray.size(); i++) {
      const refOrDict = ocgsArray.get(i);
      const dict = ctx.lookup(refOrDict);
      if (dict instanceof PDFDict) {
        const name = decodePdfText(dict.get(PDFName.of('Name')));
        if (name === 'ReadifyAnnotations') {
          return refOrDict instanceof PDFRef ? refOrDict : ctx.register(dict);
        }
      }
    }
  }

  const ocgDict = ctx.obj({
    Type: 'OCG',
    Name: PDFString.of('ReadifyAnnotations'),
  });
  const ocgRef = ctx.register(ocgDict);

  if (!ocProps) {
    ocProps = ctx.obj({
      OCGs: [ocgRef],
      D: {
        BaseState: 'ON',
        ON: [ocgRef],
        Order: [ocgRef],
      },
    });
    doc.catalog.set(PDFName.of('OCProperties'), ocProps);
    return ocgRef;
  }

  if (!ocgsArray) {
    ocgsArray = ctx.obj([]);
    ocProps.set(PDFName.of('OCGs'), ocgsArray);
  }
  ocgsArray.push(ocgRef);

  let defaultConfig = ocProps.lookupMaybe(PDFName.of('D'), PDFDict);
  if (!defaultConfig) {
    defaultConfig = ctx.obj({
      BaseState: 'ON',
      ON: [ocgRef],
      Order: [ocgRef],
    });
    ocProps.set(PDFName.of('D'), defaultConfig);
  } else {
    let onArr = defaultConfig.lookupMaybe(PDFName.of('ON'), PDFArray);
    if (!onArr) {
      onArr = ctx.obj([]);
      defaultConfig.set(PDFName.of('ON'), onArr);
    }
    onArr.push(ocgRef);

    const orderArr = defaultConfig.lookupMaybe(PDFName.of('Order'), PDFArray);
    if (orderArr) {
      orderArr.push(ocgRef);
    }
  }

  return ocgRef;
}

function fmt(n) {
  return Number.isFinite(n) ? Number(n.toFixed(3)) : 0;
}

function buildSmoothInkStreamCommands(points, strokeWidth, rgb, gsName) {
  const [r, g, b] = rgb;
  const parts = [
    'q',
    `/${gsName} gs`,
    '1 J 1 j',
    `${fmt(strokeWidth)} w`,
    `${fmt(r)} ${fmt(g)} ${fmt(b)} RG`,
  ];

  if (points.length === 1) {
    const p = points[0];
    parts.push(`${fmt(p.x)} ${fmt(p.y)} m ${fmt(p.x + 0.01)} ${fmt(p.y)} l S`);
  } else if (points.length === 2) {
    parts.push(
      `${fmt(points[0].x)} ${fmt(points[0].y)} m ${fmt(points[1].x)} ${fmt(points[1].y)} l S`
    );
  } else {
    let curX = points[0].x;
    let curY = points[0].y;
    parts.push(`${fmt(curX)} ${fmt(curY)} m`);

    for (let i = 1; i < points.length - 1; i++) {
      const ctrl = points[i];
      const next = points[i + 1];
      const endX = (ctrl.x + next.x) / 2;
      const endY = (ctrl.y + next.y) / 2;

      // Convert quadratic Bezier (cur -> ctrl -> end) to exact cubic Bezier for PDF 'c' operator
      const c1x = curX + (2 / 3) * (ctrl.x - curX);
      const c1y = curY + (2 / 3) * (ctrl.y - curY);
      const c2x = endX + (2 / 3) * (ctrl.x - endX);
      const c2y = endY + (2 / 3) * (ctrl.y - endY);

      parts.push(
        `${fmt(c1x)} ${fmt(c1y)} ${fmt(c2x)} ${fmt(c2y)} ${fmt(endX)} ${fmt(endY)} c`
      );
      curX = endX;
      curY = endY;
    }

    const last = points[points.length - 1];
    parts.push(`${fmt(last.x)} ${fmt(last.y)} l S`);
  }

  parts.push('Q');
  return parts.join('\n');
}

function createInkAnnotationRef(doc, ocgRef, ann) {
  const points = Array.isArray(ann.points)
    ? ann.points.filter((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y))
    : [];
  if (points.length === 0) return null;

  const ctx = doc.context;
  const strokeWidth = Math.max(0.5, Number(ann.strokeWidth) || 4);
  const opacity = Math.min(1, Math.max(0.05, Number(ann.opacity) || 1));
  const rgb = hexToRgbUnit(ann.color);
  const isHighlighter = ann.tool === 'highlighter' || opacity < 0.7;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const flatInkList = [];

  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
    flatInkList.push(fmt(p.x), fmt(p.y));
  }

  const pad = strokeWidth + 4;
  const bbox = [fmt(minX - pad), fmt(minY - pad), fmt(maxX + pad), fmt(maxY + pad)];

  const gsDict = ctx.obj({
    Type: 'ExtGState',
    ...(isHighlighter ? { BM: 'Multiply' } : {}),
    ca: fmt(opacity),
    CA: fmt(opacity),
  });
  const gsRef = ctx.register(gsDict);
  const resources = ctx.obj({
    ExtGState: { GS0: gsRef },
  });

  const streamContent = buildSmoothInkStreamCommands(points, strokeWidth, rgb, 'GS0');
  const formStream = ctx.flateStream(streamContent, {
    Type: 'XObject',
    Subtype: 'Form',
    FormType: 1,
    BBox: bbox,
    Resources: resources,
    OC: ocgRef,
  });
  const formRef = ctx.register(formStream);

  const annotDict = ctx.obj({
    Type: 'Annot',
    Subtype: 'Ink',
    Rect: bbox,
    InkList: [flatInkList],
    BS: { W: fmt(strokeWidth), S: 'S' },
    C: rgb,
    CA: fmt(opacity),
    F: 4,
    T: PDFString.of('Readify'),
    Subj: PDFString.of(isHighlighter ? 'Highlighter' : 'Marker'),
    NM: PDFString.of(`readify:${String(ann.id || Date.now())}`),
    OC: ocgRef,
    AP: { N: formRef },
  });

  return ctx.register(annotDict);
}

function createHighlightAnnotationRef(doc, ocgRef, ann) {
  const rawRects = Array.isArray(ann.rects) ? ann.rects : [];
  const rects = [];
  for (const r of rawRects) {
    if (
      !r ||
      !Number.isFinite(r.x1) ||
      !Number.isFinite(r.y1) ||
      !Number.isFinite(r.x2) ||
      !Number.isFinite(r.y2)
    ) {
      continue;
    }
    const minX = Math.min(r.x1, r.x2);
    const maxX = Math.max(r.x1, r.x2);
    const minY = Math.min(r.y1, r.y2);
    const maxY = Math.max(r.y1, r.y2);
    if (maxX - minX <= 0.1 || maxY - minY <= 0.1) continue;
    rects.push({ minX, minY, maxX, maxY });
  }
  if (rects.length === 0) return null;

  const ctx = doc.context;
  const opacity = Math.min(1, Math.max(0.05, Number(ann.opacity) || 0.38));
  const rgb = hexToRgbUnit(ann.color);

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const quadPoints = [];
  const rectCmds = [];

  for (const r of rects) {
    if (r.minX < minX) minX = r.minX;
    if (r.minY < minY) minY = r.minY;
    if (r.maxX > maxX) maxX = r.maxX;
    if (r.maxY > maxY) maxY = r.maxY;

    // PDF QuadPoints order: top-left, top-right, bottom-left, bottom-right (in PDF Y-up space)
    quadPoints.push(
      fmt(r.minX),
      fmt(r.maxY),
      fmt(r.maxX),
      fmt(r.maxY),
      fmt(r.minX),
      fmt(r.minY),
      fmt(r.maxX),
      fmt(r.minY)
    );

    rectCmds.push(
      `${fmt(r.minX)} ${fmt(r.minY)} ${fmt(r.maxX - r.minX)} ${fmt(r.maxY - r.minY)} re f`
    );
  }

  const bbox = [fmt(minX - 1), fmt(minY - 1), fmt(maxX + 1), fmt(maxY + 1)];
  const gsDict = ctx.obj({
    Type: 'ExtGState',
    BM: 'Multiply',
    ca: fmt(opacity),
    CA: fmt(opacity),
  });
  const gsRef = ctx.register(gsDict);
  const resources = ctx.obj({
    ExtGState: { GS0: gsRef },
  });

  const [cr, cg, cb] = rgb;
  const streamContent = [
    'q',
    '/GS0 gs',
    `${fmt(cr)} ${fmt(cg)} ${fmt(cb)} rg`,
    ...rectCmds,
    'Q',
  ].join('\n');

  const formStream = ctx.flateStream(streamContent, {
    Type: 'XObject',
    Subtype: 'Form',
    FormType: 1,
    BBox: bbox,
    Resources: resources,
    OC: ocgRef,
  });
  const formRef = ctx.register(formStream);

  const annotDict = ctx.obj({
    Type: 'Annot',
    Subtype: 'Highlight',
    Rect: bbox,
    QuadPoints: quadPoints,
    C: rgb,
    CA: fmt(opacity),
    F: 4,
    T: PDFString.of('Readify'),
    Subj: PDFString.of('Highlighter'),
    NM: PDFString.of(`readify:${String(ann.id || Date.now())}`),
    OC: ocgRef,
    AP: { N: formRef },
  });

  return ctx.register(annotDict);
}

async function saveAnnotatedPdf({
  sourcePath,
  sourceBytes,
  targetPath,
  pageAnnotations,
  hydratedPages,
}) {
  if (!targetPath || typeof targetPath !== 'string') {
    throw new Error('No destination file path provided.');
  }

  let inputBytes = null;
  if (sourceBytes && sourceBytes.length > 0) {
    inputBytes = Buffer.from(sourceBytes);
  } else if (sourcePath && typeof sourcePath === 'string') {
    const resolvedSource = path.resolve(sourcePath);
    inputBytes = await fs.promises.readFile(resolvedSource);
  } else {
    throw new Error('No source PDF data available to save.');
  }

  let doc;
  try {
    doc = await PDFDocument.load(inputBytes, {
      updateMetadata: false,
    });
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    if (/encrypted/i.test(msg)) {
      throw new Error('Password-protected / encrypted PDFs cannot be modified when saving.');
    }
    throw err;
  }

  const ctx = doc.context;
  const pages = doc.getPages();
  const ocgRef = ensureReadifyOcg(doc);

  const hydratedSet = new Set(
    Array.isArray(hydratedPages)
      ? hydratedPages.map((p) => Number(p)).filter((p) => Number.isInteger(p) && p >= 1)
      : []
  );

  if (pageAnnotations && typeof pageAnnotations === 'object') {
    for (const key of Object.keys(pageAnnotations)) {
      const p = Number(key);
      if (Number.isInteger(p) && p >= 1) hydratedSet.add(p);
    }
  }

  for (const pageNum of hydratedSet) {
    const pageIndex = pageNum - 1;
    if (pageIndex < 0 || pageIndex >= pages.length) continue;

    const page = pages[pageIndex];
    const existingAnnots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    const keptRefs = [];

    if (existingAnnots) {
      for (let i = 0; i < existingAnnots.size(); i++) {
        const entry = existingAnnots.get(i);
        const dict = ctx.lookup(entry);
        if (dict instanceof PDFDict && isReadifyAnnotation(dict)) {
          continue;
        }
        keptRefs.push(entry);
      }
    }

    const list =
      pageAnnotations && Array.isArray(pageAnnotations[String(pageNum)])
        ? pageAnnotations[String(pageNum)]
        : pageAnnotations && Array.isArray(pageAnnotations[pageNum])
          ? pageAnnotations[pageNum]
          : [];

    for (const ann of list) {
      if (!ann || typeof ann !== 'object') continue;
      let annotRef = null;
      if (ann.kind === 'highlight') {
        annotRef = createHighlightAnnotationRef(doc, ocgRef, ann);
      } else if (ann.kind === 'ink') {
        annotRef = createInkAnnotationRef(doc, ocgRef, ann);
      }
      if (annotRef) {
        keptRefs.push(annotRef);
      }
    }

    if (keptRefs.length > 0) {
      page.node.set(PDFName.of('Annots'), ctx.obj(keptRefs));
    } else if (existingAnnots) {
      page.node.delete(PDFName.of('Annots'));
    }
  }

  const savedBytes = await doc.save({ useObjectStreams: true });
  const resolvedTarget = path.resolve(targetPath);
  await fs.promises.mkdir(path.dirname(resolvedTarget), { recursive: true });

  const tmpTarget = `${resolvedTarget}.readify-tmp-${process.pid}-${Date.now()}`;
  try {
    await fs.promises.writeFile(tmpTarget, savedBytes);
    await fs.promises.rename(tmpTarget, resolvedTarget);
  } catch {
    try {
      await fs.promises.unlink(tmpTarget);
    } catch {
      // Ignore temp cleanup errors
    }
    await fs.promises.writeFile(resolvedTarget, savedBytes);
  }

  const stat = await fs.promises.stat(resolvedTarget);
  return {
    ok: true,
    path: resolvedTarget,
    name: path.basename(resolvedTarget),
    size: stat.size,
  };
}

module.exports = {
  saveAnnotatedPdf,
};
