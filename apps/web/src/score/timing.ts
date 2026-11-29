/**
 * Pasted lyrics timed from a score: each line takes the notes it covers, in
 * the part it belongs to, and the score's clock is turned into the song's.
 * Lines marked for a part (`B:`, or wholly in parentheses) go to that part;
 * every other line goes to the lead part. With one part there are no singers
 * in the result, so it is not a duet; with two, every line has one, which is
 * what the duet controls read.
 */

import { bracketGroups } from '../lyrics/segments.ts';
import { namesFor, type PartNames, type Singer } from '../lyrics/singers.ts';
import { MAX_WORDS } from '../lyrics/store.ts';
import type { SongLyrics, TimedLine, TimedWord } from '../lyrics/timeline.ts';
import { singUnits, spreadUnits } from './chars.ts';
import { matchPhrases } from './match.ts';
import { groupPhrases, readScoreLines, REST_SECONDS, type Cover, type ScoreLine } from './phrases.ts';
import type { ScoreNote } from './smf.ts';

export interface ScoreParts {
  readonly a: readonly ScoreNote[];
  readonly b: readonly ScoreNote[];
}

export interface ScoreTiming {
  readonly lyrics: SongLyrics;
  /** What matched how well, in plain words. */
  readonly report: string;
  /** True when the lines and the phrases of a part disagree badly in number. */
  readonly countsOff: boolean;
}

/** More than this share of a part's lines or phrases without a partner is a poor match: some lines will land on the wrong phrase. */
export const COUNT_DISAGREEMENT = 0.15;

/** Whether `lines` and `phrases` differ in number by more than {@link COUNT_DISAGREEMENT} of the larger. */
export const countsDisagree = (lines: number, phrases: number): boolean =>
  Math.abs(lines - phrases) / Math.max(1, lines, phrases) > COUNT_DISAGREEMENT;

/**
 * Where each character or syllable of a line is sung, from the notes under it.
 * Plain text takes the line's own notes; each bracketed group takes the notes
 * of its own, `groups[n]` for the nth group, which are the other part's. A
 * group with no notes shares the line's own, in reading order. Times are the
 * score's; `toSong` turns them into the song's. Null when the line has too
 * many pieces to keep or no notes to lay them on.
 */
export function timeChars(
  text: string,
  own: readonly ScoreNote[],
  groups: readonly (readonly ScoreNote[])[],
  toSong: (score: number) => number,
): readonly TimedWord[] | null {
  const units = singUnits(text);
  if (units.length === 0 || units.length > MAX_WORDS || own.length === 0) {
    return null;
  }
  const where = bracketGroups(text);
  // Which group each piece is in, read off its first visible character.
  let at = 0;
  const groupOf = units.map((unit) => {
    const pieceChars = [...unit.text];
    const first = pieceChars.findIndex((character) => character.trim() !== '');
    const group = where[at + Math.max(0, first)] ?? -1;
    at += pieceChars.length;
    return group;
  });
  const spans: ({ start: number; end: number } | undefined)[] = [];
  const lay = (picked: readonly number[], notes: readonly ScoreNote[]): void => {
    spreadUnits(picked.length, notes).forEach((span, order) => {
      spans[picked[order] ?? 0] = span;
    });
  };
  const alone = (group: number): boolean => group >= 0 && (groups[group]?.length ?? 0) > 0;
  lay(
    units.map((_, index) => index).filter((index) => !alone(groupOf[index] ?? -1)),
    own,
  );
  groups.forEach((notes, group) => {
    lay(
      units.map((_, index) => index).filter((index) => groupOf[index] === group),
      notes,
    );
  });
  let latest = 0;
  return units.map((unit, index) => {
    const span = spans[index] ?? { start: latest, end: latest };
    const start = Math.max(latest, round(toSong(span.start)));
    latest = start;
    return { text: unit.text, start, end: Math.max(start, round(toSong(span.end))) };
  });
}

const round = (seconds: number): number => Math.round(seconds * 1000) / 1000;

const count = (n: number, one: string, many: string): string => `${String(n)} ${n === 1 ? one : many}`;

/**
 * `toSong` turns the score's seconds into the song's. `names` is what the
 * score's track names suggested; a paste marked M or F says so as well.
 * Returns null when there is nothing to time.
 */
export function timeFromScore(
  text: string,
  parts: ScoreParts,
  toSong: (score: number) => number,
  names: PartNames = 'ab',
  rest: number = REST_SECONDS,
): ScoreTiming | null {
  const lines = readScoreLines(text);
  const two = parts.a.length > 0 && parts.b.length > 0;
  const lead: 'A' | 'B' = parts.a.length > 0 ? 'A' : 'B';
  if (lines.length === 0 || (parts.a.length === 0 && parts.b.length === 0)) {
    return null;
  }
  const partOf = (line: ScoreLine): 'A' | 'B' => (two && (line.part === 'A' || line.part === 'B') ? line.part : lead);
  const noteSets = { A: parts.a, B: parts.b };
  // What each part is laid over its phrases for, in reading order: its own
  // lines (the plain words of them) and, in a duet, the bracketed groups of
  // the other part's lines, which it sings.
  interface Item {
    readonly line: number;
    /** -1 for the line's own words, else the bracketed group's number in the line. */
    readonly group: number;
    /** For a group: the line has words of its own before it. */
    readonly after?: boolean;
    readonly text: string;
  }
  const items: Record<'A' | 'B', Item[]> = { A: [], B: [] };
  lines.forEach((line, index) => {
    const part = partOf(line);
    const where = two && line.part !== 'both' ? bracketGroups(line.text) : [];
    const chars = [...line.text];
    const groups = new Map<number, string>();
    const later = new Set<number>();
    const plain: string[] = [];
    chars.forEach((character, at) => {
      const group = where[at] ?? -1;
      if (group < 0) {
        plain.push(character);
      } else {
        if (!groups.has(group) && plain.join('').trim() !== '') {
          later.add(group);
        }
        groups.set(group, (groups.get(group) ?? '') + character);
      }
    });
    const own = plain.join('').trim();
    if (groups.size === 0 || own === '') {
      items[part].push({ line: index, group: -1, text: line.text });
      return;
    }
    items[part].push({ line: index, group: -1, text: own });
    [...groups].forEach(([group, grouped]) => {
      items[part === 'A' ? 'B' : 'A'].push({ line: index, group, text: grouped, after: later.has(group) });
    });
  });
  const covered = new Map<string, readonly ScoreNote[]>();
  const summary: string[] = [];
  let uneven = false;
  let off = false;
  const playing = (['A', 'B'] as const).filter((part) => noteSets[part].length > 0);
  const phrasesOf = { A: groupPhrases(parts.a, rest), B: groupPhrases(parts.b, rest) };
  const matchPart = (part: 'A' | 'B', known: ReadonlyMap<number, { start: number; end: number }>): readonly Cover[] =>
    matchPhrases(
      items[part].map((item) => {
        const near = item.group < 0 ? undefined : known.get(item.line);
        return { text: item.text, ...(near === undefined ? {} : { near: { ...near, after: item.after === true } }) };
      }),
      noteSets[part],
      phrasesOf[part],
    );
  // Where each line's own words are sung, in the score's seconds, by the first pass: what the other part's words of the line must be near.
  const spans = (part: 'A' | 'B', covers: readonly Cover[]): Map<number, { start: number; end: number }> => {
    const found = new Map<number, { start: number; end: number }>();
    items[part].forEach((item, at) => {
      const cover = covers[at];
      const first = cover === undefined ? undefined : noteSets[part][cover.from];
      const last = cover === undefined ? undefined : noteSets[part][cover.to - 1];
      if (item.group < 0 && first !== undefined && last !== undefined) {
        found.set(item.line, { start: first.start, end: last.end });
      }
    });
    return found;
  };
  const firstPass = { A: matchPart('A', new Map()), B: matchPart('B', new Map()) };
  const settled = {
    A: two ? matchPart('A', spans('B', firstPass.B)) : firstPass.A,
    B: two ? matchPart('B', spans('A', firstPass.A)) : firstPass.B,
  };
  for (const part of playing) {
    const notes = noteSets[part];
    const phrases = phrasesOf[part];
    const covers = settled[part];
    items[part].forEach((item, at) => {
      covered.set(`${part}${String(item.line)}:${String(item.group)}`, notes.slice(covers[at]?.from ?? 0, covers[at]?.to ?? 1));
    });
    const label = two ? `${names === 'mf' ? (part === 'A' ? 'Male' : 'Female') : `Part ${part}`}: ` : '';
    uneven ||= items[part].length !== phrases.length;
    off ||= countsDisagree(items[part].length, phrases.length);
    summary.push(`${label}${count(items[part].length, 'line', 'lines')} over ${count(phrases.length, 'phrase', 'phrases')}`);
  }
  const out: TimedLine[] = [];
  lines.forEach((line, index) => {
    const part = partOf(line);
    const own = covered.get(`${part}${String(index)}:-1`) ?? [];
    const other = part === 'A' ? 'B' : 'A';
    const groupNotes: (readonly ScoreNote[])[] = [];
    for (let group = 0; covered.has(`${other}${String(index)}:${String(group)}`); group += 1) {
      groupNotes.push(covered.get(`${other}${String(index)}:${String(group)}`) ?? []);
    }
    const every = [...own, ...groupNotes.flat()];
    if (every.length === 0) {
      return;
    }
    // The line starts with its first sung note, whoever sings it, and lasts to its last.
    const first = Math.min(...every.map((note) => note.start));
    const last = Math.max(...every.map((note) => note.end));
    const start = round(toSong(first));
    const singer: Singer | undefined = two ? (line.part === 'both' ? 'both' : part) : undefined;
    const words = timeChars(line.text, own.length > 0 ? own : every, groupNotes, toSong);
    out.push({
      text: line.text,
      section: line.section,
      start,
      end: round(Math.max(start, toSong(Math.max(last, first)))),
      auto: start,
      sure: true,
      ...(singer === undefined ? {} : { singer }),
      ...(words === null ? {} : { words }),
    });
  });
  const unused = two && !lines.some((line) => partOf(line) === 'B') ? ' No line is marked for the second part: start a line with B: to give it to that part.' : '';
  const report = `${summary.join('. ')}.${uneven ? ' The counts differ, so lines were split and merged by how many notes they cover.' : ' Every line has a phrase of its own.'}${unused}`;
  return {
    lyrics: {
      text,
      method: 'score',
      lines: out,
      ...(names === 'mf' || namesFor(text) === 'mf' ? { names: 'mf' as const } : {}),
    },
    report,
    countsOff: off,
  };
}
