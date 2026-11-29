/**
 * A line's sung units (one character of Chinese, Japanese or Korean, one
 * syllable of a Latin word) laid over the notes that are sung under it, so a
 * line can fill from left to right as it is sung.
 *
 * Punctuation, brackets and spaces take no time of their own: a closing mark
 * or a space stays with the unit before it, an opening bracket goes with the
 * unit after it, so a piece never straddles a bracket. The pieces joined
 * spell the line.
 */

import type { ScoreNote } from './smf.ts';

/** One timed piece of a line: a sung unit with the silent text that goes with it. */
export interface Unit {
  readonly text: string;
}

const SUNG_EACH = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const OPENING = /[([{（［｛「『【《〈“‘]/u;

/**
 * A Latin word cut into syllables: one per group of vowels (y counts), a
 * single consonant between groups starting the next syllable, two or more
 * splitting after the first, and a silent final e staying with the one before.
 * Good enough to time a fill, not a dictionary. The pieces joined are the word.
 */
export function syllableParts(word: string): readonly string[] {
  const groups = [...word.matchAll(/[aeiouy]+/giu)];
  if (groups.length < 2) {
    return [word];
  }
  const last = groups.at(-1);
  const silent = last !== undefined && /^e$/iu.test(last[0]) && last.index === word.length - 1;
  const heads = silent ? groups.slice(0, -1) : groups;
  if (heads.length < 2) {
    return [word];
  }
  const cuts: number[] = [];
  for (let at = 1; at < heads.length; at += 1) {
    const before = heads[at - 1];
    const after = heads[at];
    if (before === undefined || after === undefined) {
      continue;
    }
    const gapStart = before.index + before[0].length;
    const gap = after.index - gapStart;
    cuts.push(gap <= 1 ? after.index - gap : gapStart + 1);
  }
  const parts: string[] = [];
  let from = 0;
  for (const cut of cuts) {
    parts.push(word.slice(from, cut));
    from = cut;
  }
  parts.push(word.slice(from));
  return parts.filter((part) => part !== '');
}

/** The line cut into pieces, each holding one sung unit. A line with nothing to sing is no pieces. */
export function singUnits(text: string): readonly Unit[] {
  // First the sung tokens, with whatever silent text lies between them.
  const tokens: { sung: boolean; text: string }[] = [];
  const chars = [...text];
  for (let at = 0; at < chars.length; at += 1) {
    const character = chars[at] ?? '';
    if (SUNG_EACH.test(character)) {
      tokens.push({ sung: true, text: character });
    } else if (/[\p{L}\p{N}]/u.test(character)) {
      let end = at + 1;
      while (end < chars.length && (/[\p{L}\p{N}\p{M}]/u.test(chars[end] ?? '') || ((chars[end] === "'" || chars[end] === '’') && /\p{L}/u.test(chars[end + 1] ?? ''))) && !SUNG_EACH.test(chars[end] ?? '')) {
        end += 1;
      }
      for (const part of syllableParts(chars.slice(at, end).join(''))) {
        tokens.push({ sung: true, text: part });
      }
      at = end - 1;
    } else {
      tokens.push({ sung: false, text: character });
    }
  }
  const pieces: string[] = [];
  let prefix = '';
  for (const token of tokens) {
    if (token.sung) {
      pieces.push(prefix + token.text);
      prefix = '';
    } else if (OPENING.test(token.text) || pieces.length === 0) {
      prefix += token.text;
    } else {
      pieces[pieces.length - 1] += token.text;
    }
  }
  if (prefix !== '' && pieces.length > 0) {
    pieces[pieces.length - 1] += prefix;
  }
  return pieces.map((piece) => ({ text: piece }));
}

/** When a unit starts and stops being sung, in the notes' own seconds. */
export interface Span {
  readonly start: number;
  readonly end: number;
}

/**
 * `count` units laid over `notes`, in order. With at least as many notes as
 * units each unit takes a run of notes in proportion (a held syllable takes
 * several); with fewer, units share a note and split its length equally.
 * Empty when there are no notes.
 */
export function spreadUnits(count: number, notes: readonly ScoreNote[]): readonly Span[] {
  const m = notes.length;
  if (count === 0 || m === 0) {
    return [];
  }
  const spans: Span[] = [];
  if (m >= count) {
    for (let unit = 0; unit < count; unit += 1) {
      const from = Math.floor((unit * m) / count);
      const to = Math.floor(((unit + 1) * m) / count) - 1;
      spans.push({ start: notes[from]?.start ?? 0, end: notes[Math.max(from, to)]?.end ?? 0 });
    }
    return spans;
  }
  for (let note = 0; note < m; note += 1) {
    const sharing: number[] = [];
    for (let unit = 0; unit < count; unit += 1) {
      if (Math.floor((unit * m) / count) === note) {
        sharing.push(unit);
      }
    }
    const first = notes[note];
    if (first === undefined) {
      continue;
    }
    const length = Math.max(0, first.end - first.start) / sharing.length;
    sharing.forEach((_, at) => {
      spans.push({ start: first.start + length * at, end: first.start + length * (at + 1) });
    });
  }
  return spans;
}
