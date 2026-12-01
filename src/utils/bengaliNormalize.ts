import type { OcrSearchBox, OcrWordBox, SearchMatchRange } from '../types/pdf';

const BENGALI_CONSONANT_CLUSTER =
  '([\\u0995-\\u09b9\\u09dc-\\u09df](?:\\u09cd[\\u0995-\\u09b9\\u09dc-\\u09df])*)';
const PRE_BASE_RE = new RegExp(
  `(^|[^\\u0995-\\u09b9\\u09dc-\\u09df\\u09cd])([\\u09bf\\u09c7\\u09c8])${BENGALI_CONSONANT_CLUSTER}(\\u09be)?`,
  'g'
);

interface CharTrack {
  text: string;
  chars: string[];
  owners: number[];
  starts: number[];
  ends: number[];
}

/**
 * Normalizes visual-order Bengali pre-base vowel signs (ি, ে, ৈ) and strips NUL (\u0000)
 * while keeping character-level owner and UTF-16 offset ranges aligned.
 */
function normalizeWithOwners(
  rawChars: string[],
  rawOwners: number[],
  rawStarts: number[],
  rawEnds: number[]
): CharTrack {
  const chars: string[] = [];
  const owners: number[] = [];
  const starts: number[] = [];
  const ends: number[] = [];

  for (let i = 0; i < rawChars.length; i++) {
    const ch = rawChars[i];
    if (ch === '\u0000') continue;

    // Normalize common NFD Bengali nukta letters (য়, ড়, ঢ়) into NFC so single owner tracks cleanly
    const next = rawChars[i + 1];
    if (next === '\u09bc') {
      const mergedEnd = rawOwners[i + 1] === rawOwners[i] ? rawEnds[i + 1] : rawEnds[i];
      if (ch === '\u09af') {
        chars.push('\u09df');
        owners.push(rawOwners[i]);
        starts.push(rawStarts[i]);
        ends.push(mergedEnd);
        i++;
        continue;
      }
      if (ch === '\u09a1') {
        chars.push('\u09dc');
        owners.push(rawOwners[i]);
        starts.push(rawStarts[i]);
        ends.push(mergedEnd);
        i++;
        continue;
      }
      if (ch === '\u09a2') {
        chars.push('\u09dd');
        owners.push(rawOwners[i]);
        starts.push(rawStarts[i]);
        ends.push(mergedEnd);
        i++;
        continue;
      }
    }

    chars.push(ch);
    owners.push(rawOwners[i]);
    starts.push(rawStarts[i]);
    ends.push(rawEnds[i]);
  }

  for (let pass = 0; pass < 10; pass++) {
    const str = chars.join('');
    let changed = false;
    PRE_BASE_RE.lastIndex = 0;

    const nextChars: string[] = [];
    const nextOwners: number[] = [];
    const nextStarts: number[] = [];
    const nextEnds: number[] = [];
    let cursor = 0;

    const pushAt = (idx: number, overrideChar?: string, overrideEnd?: number) => {
      nextChars.push(overrideChar ?? chars[idx]);
      nextOwners.push(owners[idx]);
      nextStarts.push(starts[idx]);
      nextEnds.push(overrideEnd ?? ends[idx]);
    };

    let m: RegExpExecArray | null;
    while ((m = PRE_BASE_RE.exec(str)) !== null) {
      changed = true;
      const [full, prefix, preSign, cluster, aaSign] = m;
      const matchStart = m.index;

      for (let k = cursor; k < matchStart; k++) pushAt(k);

      const prefixEnd = matchStart + prefix.length;
      for (let k = matchStart; k < prefixEnd; k++) pushAt(k);

      const preIdx = prefixEnd;
      const clusterStart = preIdx + preSign.length;
      const clusterEnd = clusterStart + cluster.length;

      for (let k = clusterStart; k < clusterEnd; k++) pushAt(k);

      if (preSign === '\u09c7' && aaSign === '\u09be') {
        const mergedEnd =
          owners[clusterEnd] === owners[preIdx]
            ? Math.max(ends[preIdx], ends[clusterEnd])
            : ends[preIdx];
        pushAt(preIdx, '\u09cb', mergedEnd); // ে + C + া -> C + ো
      } else {
        pushAt(preIdx);
        if (aaSign) {
          pushAt(clusterEnd);
        }
      }

      cursor = matchStart + full.length;
    }

    if (!changed) break;

    for (let k = cursor; k < chars.length; k++) pushAt(k);

    chars.length = 0;
    owners.length = 0;
    starts.length = 0;
    ends.length = 0;
    chars.push(...nextChars);
    owners.push(...nextOwners);
    starts.push(...nextStarts);
    ends.push(...nextEnds);
  }

  return { text: chars.join(''), chars, owners, starts, ends };
}

/**
 * Fixes visual-order Bengali pre-base vowel signs (ি, ে, ৈ) and removes NUL (\u0000)
 * characters produced by PDF exporters with incomplete ToUnicode maps.
 */
export function normalizeCopiedText(raw: string): string {
  if (!raw) return raw;
  const chars = raw.split('');
  const zeros = new Array<number>(chars.length).fill(0);
  return normalizeWithOwners(chars, zeros, zeros, zeros).text;
}

export interface PdfTextPiece {
  str: string;
  transform: number[];
  width: number;
  hasEOL: boolean;
}

export interface PageTextMatch {
  itemIndices: number[];
  ranges: SearchMatchRange[];
}

function collectMatches(
  haystack: string,
  needle: string,
  owners: number[],
  starts: number[],
  ends: number[]
): PageTextMatch[] {
  if (!needle || haystack.length < needle.length) return [];
  const matches: PageTextMatch[] = [];
  let pos = 0;

  while (pos <= haystack.length - needle.length) {
    const foundAt = haystack.indexOf(needle, pos);
    if (foundAt === -1) break;

    const rangeMap = new Map<number, { start: number; end: number }>();
    for (let k = foundAt; k < foundAt + needle.length; k++) {
      const owner = owners[k];
      if (owner < 0) continue;
      const s = starts[k];
      const e = ends[k];
      if (e <= s) continue;
      const existing = rangeMap.get(owner);
      if (existing) {
        if (s < existing.start) existing.start = s;
        if (e > existing.end) existing.end = e;
      } else {
        rangeMap.set(owner, { start: s, end: e });
      }
    }

    if (rangeMap.size > 0) {
      const ranges: SearchMatchRange[] = [];
      const itemIndices: number[] = [];
      rangeMap.forEach((r, itemIndex) => {
        itemIndices.push(itemIndex);
        ranges.push({ itemIndex, start: r.start, end: r.end });
      });
      matches.push({ itemIndices, ranges });
    }
    pos = foundAt + Math.max(1, needle.length);
  }

  return matches;
}

/**
 * Builds a fault-tolerant search skeleton for broken-conjunct Bengali PDFs & spaced headings:
 * strips virama/conjunct tails (্য, ্র, র্), pre-base vowels (ি, ে, ৈ), whitespace,
 * and folds ো/ৌ -> া so "ব্যাংক", "ম্যাথ", "অনার্স", "বেসিক", "STUDY ROADMAP" match cleanly.
 */
function buildSearchSkeleton(
  chars: string[],
  owners: number[],
  starts: number[],
  ends: number[]
): {
  skeleton: string;
  skeletonOwners: number[];
  skeletonStarts: number[];
  skeletonEnds: number[];
} {
  const outChars: string[] = [];
  const outOwners: number[] = [];
  const outStarts: number[] = [];
  const outEnds: number[] = [];

  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i].toLowerCase();
    const next = chars[i + 1];

    // Skip whitespace & soft punctuation noise
    if (/\s/.test(ch)) continue;

    // Skip reph (র্ = র + ্)
    if (ch === '\u09b0' && next === '\u09cd') {
      i++;
      continue;
    }

    // Skip virama + conjunct tail (্য / ্র) or bare virama
    if (ch === '\u09cd') {
      if (next === '\u09af' || next === '\u09b0') {
        i++;
      }
      continue;
    }

    // Strip pre-base vowels (ি, ে, ৈ) often dropped by PDF exporters
    if (ch === '\u09bf' || ch === '\u09c7' || ch === '\u09c8') {
      continue;
    }

    // Fold ো / ৌ -> া (when ে is stripped from ো, only া remains)
    if (ch === '\u09cb' || ch === '\u09cc') {
      outChars.push('\u09be');
      outOwners.push(owners[i]);
      outStarts.push(starts[i]);
      outEnds.push(ends[i]);
      continue;
    }

    for (const lc of ch.toLowerCase()) {
      outChars.push(lc);
      outOwners.push(owners[i]);
      outStarts.push(starts[i]);
      outEnds.push(ends[i]);
    }
  }

  return {
    skeleton: outChars.join(''),
    skeletonOwners: outOwners,
    skeletonStarts: outStarts,
    skeletonEnds: outEnds,
  };
}

function rangesOverlap(a: PageTextMatch, b: PageTextMatch): boolean {
  for (const ra of a.ranges) {
    for (const rb of b.ranges) {
      if (ra.itemIndex === rb.itemIndex && ra.start < rb.end && rb.start < ra.end) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Joins fragmented PDF text runs on a page, normalizes Bengali visual order,
 * and returns groups of TextLayer div indices & exact UTF-16 ranges matching the query.
 */
export function findNormalizedPageMatches(
  items: PdfTextPiece[],
  rawQuery: string
): PageTextMatch[] {
  const cleanedQuery = normalizeCopiedText(rawQuery.trim()).normalize('NFC');
  const needle = cleanedQuery.replace(/\s+/g, ' ').toLowerCase();
  if (!needle) return [];

  const rawChars: string[] = [];
  const rawOwners: number[] = [];
  const rawStarts: number[] = [];
  const rawEnds: number[] = [];

  for (let i = 0; i < items.length; i++) {
    const curr = items[i];
    if (i > 0) {
      const prev = items[i - 1];
      const prevFontSize = Math.hypot(prev.transform[2], prev.transform[3]) || 10;
      const currX = curr.transform[4];
      const currY = curr.transform[5];
      const prevEndX = prev.transform[4] + prev.width;
      const prevY = prev.transform[5];

      const lineBreak = prev.hasEOL || Math.abs(currY - prevY) > prevFontSize * 0.55;
      const spaceGap = currX - prevEndX > prevFontSize * 0.25;
      const prevEndsSpace = /\s$/.test(prev.str);
      const currStartsSpace = /^\s/.test(curr.str);

      if ((lineBreak || spaceGap) && !prevEndsSpace && !currStartsSpace && curr.str.length > 0) {
        rawChars.push(' ');
        rawOwners.push(-1);
        rawStarts.push(0);
        rawEnds.push(0);
      }
    }

    for (let offset = 0; offset < curr.str.length; offset++) {
      rawChars.push(curr.str[offset]);
      rawOwners.push(i);
      rawStarts.push(offset);
      rawEnds.push(offset + 1);
    }
  }

  const { text, chars, owners, starts, ends } = normalizeWithOwners(
    rawChars,
    rawOwners,
    rawStarts,
    rawEnds
  );

  // Collapse multi-spaces in exact haystack while preserving owner & offset mapping
  const exactChars: string[] = [];
  const exactOwners: number[] = [];
  const exactStarts: number[] = [];
  const exactEnds: number[] = [];
  let prevWasSpace = false;
  for (let i = 0; i < chars.length; i++) {
    const isSpace = /\s/.test(chars[i]);
    if (isSpace) {
      if (!prevWasSpace) {
        exactChars.push(' ');
        exactOwners.push(owners[i]);
        exactStarts.push(starts[i]);
        exactEnds.push(ends[i]);
        prevWasSpace = true;
      }
    } else {
      for (const lc of chars[i].toLowerCase()) {
        exactChars.push(lc);
        exactOwners.push(owners[i]);
        exactStarts.push(starts[i]);
        exactEnds.push(ends[i]);
      }
      prevWasSpace = false;
    }
  }

  const exactMatches = collectMatches(
    exactChars.join(''),
    needle,
    exactOwners,
    exactStarts,
    exactEnds
  );

  // Smart offline fuzzy fallback for broken Bengali conjuncts & spaced English headings
  const queryChars = cleanedQuery.split('');
  const queryZeros = new Array<number>(queryChars.length).fill(0);
  const { skeleton: skeletonNeedle } = buildSearchSkeleton(
    queryChars,
    queryZeros,
    queryZeros,
    queryZeros
  );

  if (skeletonNeedle.length < 3) {
    return exactMatches;
  }

  const { skeleton, skeletonOwners, skeletonStarts, skeletonEnds } = buildSearchSkeleton(
    chars,
    owners,
    starts,
    ends
  );
  const fuzzyMatches = collectMatches(
    skeleton,
    skeletonNeedle,
    skeletonOwners,
    skeletonStarts,
    skeletonEnds
  );

  if (exactMatches.length === 0) {
    return fuzzyMatches;
  }

  // Merge non-overlapping fuzzy hits (e.g. page has both "ব্যাংক" and broken "বাংক")
  const merged = [...exactMatches];
  for (const fm of fuzzyMatches) {
    if (!exactMatches.some((em) => rangesOverlap(em, fm))) {
      merged.push(fm);
    }
  }

  merged.sort((a, b) => {
    const ra = a.ranges[0];
    const rb = b.ranges[0];
    if (ra.itemIndex !== rb.itemIndex) return ra.itemIndex - rb.itemIndex;
    return ra.start - rb.start;
  });

  void text;
  return merged;
}

/**
 * Matches a search query against OCR word bounding boxes using the same Bengali
 * normalization and fuzzy fallback, returning normalized [0..1] highlight boxes.
 */
export function findOcrPageMatches(
  words: OcrWordBox[],
  rawQuery: string
): OcrSearchBox[][] {
  if (!words.length || !rawQuery.trim()) return [];

  const pieces: PdfTextPiece[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const fontSize = Math.max(8, w.height * 1000);
    const prev = i > 0 ? words[i - 1] : null;
    const sameLine = prev ? Math.abs(w.y - prev.y) * 1000 <= fontSize * 0.65 : false;
    // Ensure a small positive gap between consecutive OCR tokens on the same line
    const syntheticWidth = sameLine ? Math.max(0, w.width * 1000 - fontSize * 0.35) : w.width * 1000;
    pieces.push({
      str: w.text,
      transform: [1, 0, 0, fontSize, w.x * 1000, -(w.y * 1000)],
      width: syntheticWidth,
      hasEOL: false,
    });
  }

  const hits = findNormalizedPageMatches(pieces, rawQuery);
  return hits.map((hit) => {
    const boxes: OcrSearchBox[] = [];
    for (const r of hit.ranges) {
      const w = words[r.itemIndex];
      if (!w) continue;
      const len = Math.max(1, w.text.length);
      const fracStart = Math.max(0, Math.min(1, r.start / len));
      const fracEnd = Math.max(fracStart, Math.min(1, r.end / len));
      boxes.push({
        x: w.x + w.width * fracStart,
        y: w.y,
        width: Math.max(0.004, w.width * (fracEnd - fracStart)),
        height: w.height,
      });
    }
    return boxes;
  }).filter((boxes) => boxes.length > 0);
}
