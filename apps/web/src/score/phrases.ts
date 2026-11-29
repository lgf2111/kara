/**
 * Singing, cut into phrases at its rests, and pasted lines laid over those
 * phrases in order. Times here are the score's own seconds; the caller turns
 * them into the song's.
 */

import { readPrefix, type Singer } from '../lyrics/singers.ts';
import { MAX_LYRIC_LINES, MAX_LYRICS_CHARACTERS, syllables } from '../lyrics/text.ts';
import type { ScoreNote } from './smf.ts';

/** A rest longer than this ends a phrase. Easy to change: it is the one number the cut depends on. */
export const REST_SECONDS = 0.7;

export interface ScorePhrase {
  readonly start: number;
  readonly end: number;
  /** Index in the part's notes of the phrase's first note. */
  readonly first: number;
  readonly count: number;
}

export function groupPhrases(notes: readonly ScoreNote[], rest: number = REST_SECONDS): readonly ScorePhrase[] {
  const phrases: ScorePhrase[] = [];
  let first = 0;
  let reach = -Infinity;
  notes.forEach((note, index) => {
    if (index > first && note.start - reach > rest) {
      phrases.push({ start: notes[first]?.start ?? 0, end: reach, first, count: index - first });
      first = index;
      reach = -Infinity;
    }
    reach = Math.max(reach, note.end);
  });
  if (notes.length > 0) {
    phrases.push({ start: notes[first]?.start ?? 0, end: reach, first, count: notes.length - first });
  }
  return phrases;
}

/** One line of pasted lyrics, with the part it was marked for. */
export interface ScoreLine {
  readonly text: string;
  readonly section: number;
  /** "A", "B" or "both" when the paste marked the line; undefined when not. */
  readonly part?: Singer;
}

const SECTION_WORD = /^(?:pre-?)?(?:verse|chorus|bridge|intro|outro|hook|refrain|interlude|instrumental|solo|repeat|break|coda)\b|^x\d+$|^\d+x$/iu;

/**
 * The lines of a paste for timing against a score. Like the plain reader,
 * except that a line wholly in parentheses is sung, by the second part,
 * unless it is only a section label such as "(Chorus)".
 */
export function readScoreLines(text: string): readonly ScoreLine[] {
  const lines: ScoreLine[] = [];
  let section = 0;
  let open = false;
  for (const raw of text.slice(0, MAX_LYRICS_CHARACTERS).split(/\r\n|\r|\n/u)) {
    const spaced = raw.replace(/\s+/gu, ' ').trim();
    const prefix = readPrefix(spaced);
    const body = prefix === null ? spaced : spaced.slice(prefix.length).trim();
    const paren = /^\(([^()]{1,60})\)$/u.exec(body);
    const sungParen = paren !== null && !SECTION_WORD.test((paren[1] ?? '').trim());
    if (body === '' || (!sungParen && /^[[(][^\])]{0,40}[\])]$/u.test(body))) {
      if (open) {
        section += 1;
        open = false;
      }
      continue;
    }
    if (sungParen) {
      lines.push({ text: (paren[1] ?? '').trim(), section, part: prefix?.singer ?? 'B' });
    } else {
      lines.push(prefix === null ? { text: body, section } : { text: body, section, part: prefix.singer });
    }
    open = true;
    if (lines.length === MAX_LYRIC_LINES) {
      break;
    }
  }
  return lines;
}

/** A line's place among the notes of a part. */
export interface Cover {
  readonly from: number;
  /** One past the last note. */
  readonly to: number;
}

/**
 * Which notes each of `lines` covers, in order. With as many lines as
 * phrases, line n is phrase n. Otherwise the lines share the notes in
 * proportion to how long each is to sing, and a cut within reach of a phrase
 * boundary moves onto it, so a line does not start in the middle of a phrase
 * it could have started at the beginning of.
 */
export function coverNotes(lines: readonly string[], noteCount: number, phrases: readonly ScorePhrase[]): readonly Cover[] {
  const n = lines.length;
  if (n === 0 || noteCount === 0) {
    return [];
  }
  if (n === phrases.length) {
    return phrases.map((phrase) => ({ from: phrase.first, to: phrase.first + phrase.count }));
  }
  const weights = lines.map((line) => syllables(line));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const reach = Math.max(1, 0.35 * (noteCount / n));
  const boundaries = phrases.slice(1).map((phrase) => phrase.first);
  const cuts: number[] = [0];
  let sum = 0;
  for (let index = 0; index < n - 1; index += 1) {
    sum += weights[index] ?? 0;
    const ideal = (noteCount * sum) / total;
    let cut = Math.round(ideal);
    let best = Infinity;
    for (const boundary of boundaries) {
      if (Math.abs(boundary - ideal) < best && Math.abs(boundary - ideal) <= reach && boundary > (cuts.at(-1) ?? 0)) {
        best = Math.abs(boundary - ideal);
        cut = boundary;
      }
    }
    cuts.push(Math.min(noteCount, Math.max(cut, cuts.at(-1) ?? 0)));
  }
  cuts.push(noteCount);
  return lines.map((_, index) => {
    const from = Math.min(cuts[index] ?? 0, noteCount - 1);
    return { from, to: Math.min(noteCount, Math.max((cuts[index + 1] ?? noteCount), from + 1)) };
  });
}
