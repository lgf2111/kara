/**
 * Two singers inside one line. In a duet the words in brackets, as in
 * `推門出去 (我把燈留下來) 回家走不回來`, are sung by the other person: the plain
 * words by the line's singer, the bracketed ones by the other part. The
 * brackets stay in the text; this only says whose each stretch is, so the card
 * can colour it.
 *
 * Only `(` `)` and the full-width `（` `）` count. A bracket that is never
 * closed, a closer with no opener, and an empty pair `()` are plain text.
 * Brackets inside brackets belong to the outer pair.
 */

import { isDuet, type Singer } from './singers.ts';

/** A stretch of a line and whose it is. */
export interface Segment {
  readonly text: string;
  readonly part: Singer;
}

const OPEN = new Set(['(', '（']);
const CLOSE = new Set([')', '）']);

/**
 * For each character of `text`, which bracketed group it is in, counted from 0
 * in reading order, or -1 for plain text. A group is a matched, non-empty pair
 * of brackets with everything inside it, the brackets included.
 */
export function bracketGroups(text: string): readonly number[] {
  const chars = [...text];
  const groups = chars.map(() => -1);
  const open: number[] = [];
  const pairs: (readonly [number, number])[] = [];
  chars.forEach((character, at) => {
    if (OPEN.has(character)) {
      open.push(at);
    } else if (CLOSE.has(character)) {
      const from = open.pop();
      if (from !== undefined) {
        pairs.push([from, at]);
      }
    }
  });
  // A pair inside another is part of it; an empty pair is nothing to colour.
  pairs.sort((x, y) => x[0] - y[0]);
  let next = 0;
  for (const [from, to] of pairs) {
    const inner = pairs.some(([outerFrom, outerTo]) => outerFrom < from && outerTo > to);
    if (!inner && chars.slice(from + 1, to).some((inside) => inside.trim() !== '')) {
      for (let index = from; index <= to; index += 1) {
        groups[index] = next;
      }
      next += 1;
    }
  }
  return groups;
}

/** True for each character that is inside a matched, non-empty pair of brackets, the brackets included. */
export const bracketFlags = (text: string): readonly boolean[] => bracketGroups(text).map((group) => group >= 0);

/** True when the text has a bracketed stretch to colour. */
export const hasBrackets = (text: string): boolean => bracketFlags(text).includes(true);

/** The other part of a duet; "both" has no other. */
export const otherPart = (singer: Singer): Singer => (singer === 'A' ? 'B' : singer === 'B' ? 'A' : 'both');

/**
 * Whether segment colouring applies to a song's lines: when the song is a duet
 * (some line has a singer, which a score with two parts gives every line) or
 * the person has chosen a part. With no singer and no choice, brackets may
 * only be backing vocals in a solo song, so they stay plain text.
 */
export const segmentsOn = (lines: readonly { readonly singer?: Singer | undefined }[], mine: 'A' | 'B' | null): boolean =>
  isDuet(lines) || mine !== null;

/** The part of each character of `text` for a line sung by `singer` (none: Part A leads). */
export function partsOf(text: string, singer: Singer | undefined): readonly Singer[] {
  const flags = bracketFlags(text);
  const chars = [...text];
  const lead: Singer = singer ?? 'A';
  // A line wholly in brackets belongs to the second part, unless it says otherwise.
  const whole = flags.includes(true) && chars.every((character, at) => flags[at] === true || character.trim() === '');
  return flags.map((inside) => {
    if (singer === 'both') {
      return 'both';
    }
    return whole ? (singer ?? 'B') : inside ? otherPart(lead) : lead;
  });
}

/**
 * The line cut into runs of one part each, joined again it is the text. Null
 * when the line has no brackets to colour, so the card shows it as it was.
 */
export function segmentLine(text: string, singer: Singer | undefined): readonly Segment[] | null {
  if (!hasBrackets(text)) {
    return null;
  }
  const parts = partsOf(text, singer);
  const segments: { text: string; part: Singer }[] = [];
  [...text].forEach((character, at) => {
    const part = parts[at] ?? 'A';
    const last = segments.at(-1);
    if (last?.part === part) {
      last.text += character;
    } else {
      segments.push({ text: character, part });
    }
  });
  return segments;
}

/** True when the line has more than one part in it, so it cannot be one colour. */
export const isMixed = (segments: readonly Segment[] | null): boolean =>
  segments !== null && new Set(segments.map((segment) => segment.part)).size > 1;

/**
 * The part of each timed piece of a line (a word, or one character of it),
 * read off its first visible character. The pieces joined are the text.
 */
export function piecePartsOf(pieces: readonly string[], singer: Singer | undefined): readonly Singer[] {
  const parts = partsOf(pieces.join(''), singer);
  let at = 0;
  return pieces.map((piece) => {
    const chars = [...piece];
    const first = chars.findIndex((character) => character.trim() !== '');
    const part = parts[at + Math.max(0, first)] ?? singer ?? 'A';
    at += chars.length;
    return part;
  });
}
