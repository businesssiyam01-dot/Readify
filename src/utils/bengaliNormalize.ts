const BENGALI_CONSONANT_CLUSTER =
  '([\\u0995-\\u09b9\\u09dc-\\u09df](?:\\u09cd[\\u0995-\\u09b9\\u09dc-\\u09df])*)';
const PRE_BASE_RE = new RegExp(
  `(^|[^\\u0995-\\u09b9\\u09dc-\\u09df\\u09cd])([\\u09bf\\u09c7\\u09c8])${BENGALI_CONSONANT_CLUSTER}(\\u09be)?`,
  'g'
);

/**
 * Normalizes visual-order Bengali pre-base vowel signs (ি, ে, ৈ) and strips NUL (\u0000)
 * while keeping character-level owner indices aligned.
 */
function normalizeWithOwners(
  rawChars: string[],
  rawOwners: number[]
): { text: string; chars: string[]; owners: number[] } {
  const chars: string[] = [];
  const owners: number[] = [];

  for (let i = 0; i < rawChars.length; i++) {
    const ch = rawChars[i];
    if (ch === '\u0000') continue;

    // Normalize common NFD Bengali nukta letters (য়, ড়, ঢ়) into NFC so single owner tracks cleanly
    const next = rawChars[i + 1];
    if (next === '\u09bc') {
      if (ch === '\u09af') {
        chars.push('\u09df');
        owners.push(rawOwners[i]);
        i++;
        continue;
      }
      if (ch === '\u09a1') {
        chars.push('\u09dc');
        owners.push(rawOwners[i]);
        i++;
        continue;
      }
      if (ch === '\u09a2') {
        chars.push('\u09dd');
        owners.push(rawOwners[i]);
        i++;
        continue;
      }
    }

    chars.push(ch);
    owners.push(rawOwners[i]);
  }

  for (let pass = 0; pass < 10; pass++) {
    const str = chars.join('');
    let changed = false;
    PRE_BASE_RE.lastIndex = 0;

    const nextChars: string[] = [];
    const nextOwners: number[] = [];
    let cursor = 0;

    let m: RegExpExecArray | null;
    while ((m = PRE_BASE_RE.exec(str)) !== null) {
      changed = true;
      const [full, prefix, preSign, cluster, aaSign] = m;
      const matchStart = m.index;

      for (let k = cursor; k < matchStart; k++) {
        nextChars.push(chars[k]);
        nextOwners.push(owners[k]);
      }

      const prefixEnd = matchStart + prefix.length;
      for (let k = matchStart; k < prefixEnd; k++) {
        nextChars.push(chars[k]);
        nextOwners.push(owners[k]);
      }

      const preIdx = prefixEnd;
      const clusterStart = preIdx + preSign.length;
      const clusterEnd = clusterStart + cluster.length;

      for (let k = clusterStart; k < clusterEnd; k++) {
        nextChars.push(chars[k]);
        nextOwners.push(owners[k]);
      }

      if (preSign === '\u09c7' && aaSign === '\u09be') {
        nextChars.push('\u09cb'); // ে + C + া -> C + ো
        nextOwners.push(owners[preIdx]);
      } else {
        nextChars.push(chars[preIdx]);
        nextOwners.push(owners[preIdx]);
        if (aaSign) {
          nextChars.push(chars[clusterEnd]);
          nextOwners.push(owners[clusterEnd]);
        }
      }

      cursor = matchStart + full.length;
    }

    if (!changed) break;

    for (let k = cursor; k < chars.length; k++) {
      nextChars.push(chars[k]);
      nextOwners.push(owners[k]);
    }

    chars.length = 0;
    owners.length = 0;
    chars.push(...nextChars);
    owners.push(...nextOwners);
  }

  return { text: chars.join(''), chars, owners };
}

/**
 * Fixes visual-order Bengali pre-base vowel signs (ি, ে, ৈ) and removes NUL (\u0000)
 * characters produced by PDF exporters with incomplete ToUnicode maps.
 */
export function normalizeCopiedText(raw: string): string {
  if (!raw) return raw;
  const chars = Array.from(raw);
  const owners = new Array<number>(chars.length).fill(0);
  return normalizeWithOwners(chars, owners).text;
}

export interface PdfTextPiece {
  str: string;
  transform: number[];
  width: number;
  hasEOL: boolean;
}

function collectMatches(haystack: string, needle: string, owners: number[]): number[][] {
  if (!needle || haystack.length < needle.length) return [];
  const matches: number[][] = [];
  let pos = 0;

  while (pos <= haystack.length - needle.length) {
    const foundAt = haystack.indexOf(needle, pos);
    if (foundAt === -1) break;

    const indexSet = new Set<number>();
    for (let k = foundAt; k < foundAt + needle.length; k++) {
      if (owners[k] >= 0) indexSet.add(owners[k]);
    }
    if (indexSet.size > 0) {
      matches.push(Array.from(indexSet));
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
  owners: number[]
): { skeleton: string; skeletonOwners: number[] } {
  const outChars: string[] = [];
  const outOwners: number[] = [];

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
      continue;
    }

    outChars.push(ch);
    outOwners.push(owners[i]);
  }

  return { skeleton: outChars.join(''), skeletonOwners: outOwners };
}

/**
 * Joins fragmented PDF text runs on a page, normalizes Bengali visual order,
 * and returns groups of TextLayer div indices matching the query (exact first, then smart fuzzy).
 */
export function findNormalizedPageMatches(
  items: PdfTextPiece[],
  rawQuery: string
): number[][] {
  const cleanedQuery = normalizeCopiedText(rawQuery.trim()).normalize('NFC');
  const needle = cleanedQuery.replace(/\s+/g, ' ').toLowerCase();
  if (!needle) return [];

  const rawChars: string[] = [];
  const rawOwners: number[] = [];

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
      }
    }

    for (const ch of curr.str) {
      rawChars.push(ch);
      rawOwners.push(i);
    }
  }

  const { text, chars, owners } = normalizeWithOwners(rawChars, rawOwners);

  // Collapse multi-spaces in exact haystack while preserving owner mapping
  const exactChars: string[] = [];
  const exactOwners: number[] = [];
  let prevWasSpace = false;
  for (let i = 0; i < chars.length; i++) {
    const isSpace = /\s/.test(chars[i]);
    if (isSpace) {
      if (!prevWasSpace) {
        exactChars.push(' ');
        exactOwners.push(owners[i]);
        prevWasSpace = true;
      }
    } else {
      exactChars.push(chars[i].toLowerCase());
      exactOwners.push(owners[i]);
      prevWasSpace = false;
    }
  }

  const exactMatches = collectMatches(exactChars.join(''), needle, exactOwners);

  // Smart offline fuzzy fallback for broken Bengali conjuncts & spaced English headings
  const queryChars = Array.from(cleanedQuery);
  const queryDummyOwners = new Array<number>(queryChars.length).fill(0);
  const { skeleton: skeletonNeedle } = buildSearchSkeleton(queryChars, queryDummyOwners);

  if (skeletonNeedle.length < 3) {
    return exactMatches;
  }

  const { skeleton, skeletonOwners } = buildSearchSkeleton(chars, owners);
  const fuzzyMatches = collectMatches(skeleton, skeletonNeedle, skeletonOwners);

  if (exactMatches.length === 0) {
    return fuzzyMatches;
  }

  // Merge non-overlapping fuzzy hits (e.g. page has both "ব্যাংক" and broken "বাংক")
  const seenSpans = new Set<string>();
  const merged = [...exactMatches];
  for (const m of exactMatches) {
    seenSpans.add(m.join(','));
  }
  for (const fm of fuzzyMatches) {
    const key = fm.join(',');
    const overlaps = exactMatches.some((em) => em.some((idx) => fm.includes(idx)));
    if (!seenSpans.has(key) && !overlaps) {
      seenSpans.add(key);
      merged.push(fm);
    }
  }

  void text;
  return merged;
}
