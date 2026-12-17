import { pinyin } from 'pinyin-pro';

/**
 * Matches a compact lowercase query against consecutive characters starting at `startIdx`,
 * strictly using surname-mode pinyin readings (so polyphonic surnames like 曾 -> zeng,
 * 沈 -> shen, 单 -> shan only match their surname pronunciation).
 */
function matchesFromIndex(
  chars: string[],
  syllables: string[],
  startIdx: number,
  query: string,
): boolean {
  const memo = new Map<string, boolean>();

  function dfs(charIdx: number, qPos: number): boolean {
    if (qPos === query.length) return true;
    if (charIdx >= chars.length) return false;

    const key = `${charIdx}:${qPos}`;
    const cached = memo.get(key);
    if (cached !== undefined) return cached;

    const ch = chars[charIdx] ?? '';
    const syl = syllables[charIdx] ?? '';
    const remaining = query.slice(qPos);

    // 1. Direct character match (supports mixed Chinese + pinyin like "陈j")
    if (ch && remaining.startsWith(ch) && dfs(charIdx + 1, qPos + ch.length)) {
      memo.set(key, true);
      return true;
    }

    // 2. Prefix of this character's surname-mode pinyin syllable
    if (syl) {
      const maxLen = Math.min(syl.length, remaining.length);
      for (let len = maxLen; len >= 1; len--) {
        if (syl.slice(0, len) === remaining.slice(0, len)) {
          if (dfs(charIdx + 1, qPos + len)) {
            memo.set(key, true);
            return true;
          }
        }
      }
    }

    memo.set(key, false);
    return false;
  }

  return dfs(startIdx, 0);
}

function stripApostrophes(input: string): string {
  return input.replace(/['’‘]+/g, '');
}

/**
 * Computes a relevance score for matching a name against a query.
 * Returns -1 if not matched; lower non-negative numbers indicate stronger matches.
 */
export function scoreNameMatch(name: string, rawQuery: string): number {
  const normalized = stripApostrophes(rawQuery).trim().toLowerCase();
  if (!normalized) return -1;

  const lowerName = stripApostrophes(name).toLowerCase();
  if (lowerName === normalized) return 0;
  if (lowerName.startsWith(normalized)) return 1;
  if (lowerName.includes(normalized)) return 2;

  const compactQuery = normalized.replace(/\s+/g, '');
  if (!compactQuery) return -1;

  const chars = Array.from(lowerName);
  const syllables = pinyin(name, {
    toneType: 'none',
    mode: 'surname',
    type: 'array',
    v: true,
  }).map((s) => stripApostrophes(s).toLowerCase());

  const fullPinyin = syllables.join('');
  const initials = syllables.map((s) => s[0] ?? '').join('');

  if (fullPinyin.startsWith(compactQuery)) {
    return 3;
  }

  if (initials.startsWith(compactQuery)) {
    return 4;
  }

  if (matchesFromIndex(chars, syllables, 0, compactQuery)) {
    return 5;
  }

  for (let start = 1; start < chars.length; start++) {
    if (matchesFromIndex(chars, syllables, start, compactQuery)) {
      return 6;
    }
  }

  return -1;
}

const pinyinSortCache = new Map<string, string[]>();

function getNamePinyinSyllables(name: string): string[] {
  const cached = pinyinSortCache.get(name);
  if (cached) return cached;

  const syllables = pinyin(name.trim(), {
    toneType: 'none',
    mode: 'surname',
    type: 'array',
    v: true,
  }).map((s) => stripApostrophes(s).toLowerCase());

  pinyinSortCache.set(name, syllables);
  return syllables;
}

/**
 * Compares two names alphabetically by their surname-mode Pinyin syllables
 * (syllable-by-syllable so e.g. 李宁 [li, ning] sorts before 林安 [lin, an]).
 */
export function compareNamesByPinyin(a: string, b: string): number {
  const sylA = getNamePinyinSyllables(a);
  const sylB = getNamePinyinSyllables(b);
  const minLen = Math.min(sylA.length, sylB.length);

  for (let i = 0; i < minLen; i++) {
    const partA = sylA[i] ?? '';
    const partB = sylB[i] ?? '';
    if (partA !== partB) {
      return partA < partB ? -1 : 1;
    }
  }

  if (sylA.length !== sylB.length) {
    return sylA.length - sylB.length;
  }

  return a.localeCompare(b, 'zh-Hans-CN-u-co-pinyin');
}

export function filterAndSortNames(options: string[], rawQuery: string): string[] {
  const normalized = stripApostrophes(rawQuery).trim();
  if (!normalized) return [];

  const scored: { name: string; score: number; index: number }[] = [];
  for (let i = 0; i < options.length; i++) {
    const name = options[i];
    if (name === undefined) continue;
    const score = scoreNameMatch(name, normalized);
    if (score >= 0) {
      scored.push({ name, score, index: i });
    }
  }

  scored.sort((a, b) => a.score - b.score || a.index - b.index);
  return scored.map((item) => item.name);
}
