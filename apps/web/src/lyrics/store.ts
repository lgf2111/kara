/**
 * Timed lyrics as they are kept with a song in the list of saved songs.
 *
 * The record is plain JSON inside the song's note, so it is removed with the
 * song and cleared with the list, and it never goes anywhere the note does
 * not. Reading is strict: anything that is not exactly this shape is treated
 * as no lyrics, rather than as lyrics with holes in them.
 *
 * Version 1:
 *
 *   { "v": 1, "text": "<as pasted>", "method": "aligned" | "rough" | "lrc" | "score",
 *     "lines": [{ "t": "<line>", "s": <section>, "a": <start>, "b": <end>,
 *                 "o": <timing's own start>, "u": <0 or 1, 1 when sure> }],
 *     "f": <offset, for "lrc" only>,
 *     "n": "mf", "d": { "m": "A" | "B", "o": "quieter" | "off" } }
 *
 * A line may also carry "w", its words as [text, start] pairs (or [text, start,
 * end] when a word knows when it stops, as one timed from a score does), and "g", who
 * sings it: "A", "B" or "D" (both). Times are seconds, rounded to
 * milliseconds. "lrc", "f", and the duet fields "n", "d", "w" and "g" came
 * later without a new version: a record without them reads as it always did,
 * and a reader that does not know them leaves them out. "n" is present only
 * when the parts are named Male and Female; "d" only when the person has
 * chosen a part or a way to treat the other one. An older reader takes an
 * "lrc" or "score" record for no lyrics.
 */

import { MAX_LYRIC_LINES, MAX_LYRICS_CHARACTERS } from './text.ts';
import type { DuetChoice, OtherPart, PartNames, Singer } from './singers.ts';
import {
  MAX_OFFSET_SECONDS,
  MAX_WORDS,
  type SongLyrics,
  type TimedLine,
  type TimedWord,
  type TimingMethod,
} from './timeline.ts';

export const LYRICS_FORMAT = 1;

interface StoredLine {
  readonly t: string;
  readonly s: number;
  readonly a: number;
  readonly b: number;
  readonly o: number;
  readonly u: 0 | 1;
  readonly w?: readonly (readonly [string, number] | readonly [string, number, number])[];
  readonly g?: 'A' | 'B' | 'D';
}

interface StoredDuet {
  readonly m?: 'A' | 'B';
  readonly o?: 'quieter' | 'off';
}

export interface StoredLyrics {
  readonly v: typeof LYRICS_FORMAT;
  readonly text: string;
  readonly method: TimingMethod;
  readonly lines: readonly StoredLine[];
  readonly f?: number;
  readonly n?: 'mf';
  readonly d?: StoredDuet;
}

const ms = (seconds: number): number => Math.round(seconds * 1000) / 1000;

export function encodeLyrics(lyrics: SongLyrics): StoredLyrics {
  return {
    v: LYRICS_FORMAT,
    text: lyrics.text,
    method: lyrics.method,
    lines: lyrics.lines.map((line) => ({
      t: line.text,
      s: line.section,
      a: ms(line.start),
      b: ms(line.end),
      o: ms(line.auto),
      u: line.sure ? 1 : 0,
      ...(line.words === undefined ? {} : { w: line.words.map((word) => (word.end === undefined ? ([word.text, ms(word.start)] as const) : ([word.text, ms(word.start), ms(word.end)] as const))) }),
      ...(line.singer === undefined ? {} : { g: line.singer === 'both' ? ('D' as const) : line.singer }),
    })),
    ...(lyrics.method === 'lrc' ? { f: ms(lyrics.offset ?? 0) } : {}),
    ...(lyrics.names === 'mf' ? { n: 'mf' as const } : {}),
    ...(lyrics.duet === undefined || (lyrics.duet.mine === null && lyrics.duet.other === 'on')
      ? {}
      : {
          d: {
            ...(lyrics.duet.mine === null ? {} : { m: lyrics.duet.mine }),
            ...(lyrics.duet.other === 'on' ? {} : { o: lyrics.duet.other }),
          },
        }),
  };
}

const time = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value < 86_400;

/** The most words one line may keep. */
export { MAX_WORDS };

function decodeWords(value: unknown): readonly TimedWord[] | null | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_WORDS) {
    return null;
  }
  const words: TimedWord[] = [];
  for (const pair of value as unknown[]) {
    if (
      !Array.isArray(pair) ||
      (pair.length !== 2 && pair.length !== 3) ||
      typeof pair[0] !== 'string' ||
      pair[0] === '' ||
      !time(pair[1]) ||
      (pair.length === 3 && !time(pair[2]))
    ) {
      return null;
    }
    words.push(pair.length === 3 ? { text: pair[0], start: pair[1], end: Math.max(pair[1], pair[2] as number) } : { text: pair[0], start: pair[1] });
  }
  return words;
}

function decodeDuet(value: unknown): DuetChoice | null | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const { m, o } = value as Record<string, unknown>;
  if ((m !== undefined && m !== 'A' && m !== 'B') || (o !== undefined && o !== 'quieter' && o !== 'off')) {
    return null;
  }
  return { mine: m ?? null, other: (o as OtherPart | undefined) ?? 'on' };
}

export function decodeLyrics(value: unknown): SongLyrics | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const { v, text, method, lines, f, n, d } = record;
  const duet = decodeDuet(d);
  if (
    v !== LYRICS_FORMAT ||
    typeof text !== 'string' ||
    text.length > MAX_LYRICS_CHARACTERS ||
    (method !== 'aligned' && method !== 'rough' && method !== 'lrc' && method !== 'score') ||
    (method === 'lrc'
      ? typeof f !== 'number' || !Number.isFinite(f) || Math.abs(f) > MAX_OFFSET_SECONDS
      : f !== undefined) ||
    !Array.isArray(lines) ||
    lines.length === 0 ||
    lines.length > MAX_LYRIC_LINES ||
    (n !== undefined && n !== 'mf') ||
    duet === null
  ) {
    return null;
  }
  const out: TimedLine[] = [];
  for (const raw of lines as unknown[]) {
    if (typeof raw !== 'object' || raw === null) {
      return null;
    }
    const line = raw as Record<string, unknown>;
    if (
      typeof line['t'] !== 'string' ||
      line['t'].length === 0 ||
      !Number.isInteger(line['s']) ||
      (line['s'] as number) < 0 ||
      !time(line['a']) ||
      !time(line['b']) ||
      !time(line['o']) ||
      (line['u'] !== 0 && line['u'] !== 1) ||
      (line['g'] !== undefined && line['g'] !== 'A' && line['g'] !== 'B' && line['g'] !== 'D')
    ) {
      return null;
    }
    const words = decodeWords(line['w']);
    if (words === null) {
      return null;
    }
    const g = line['g'] as 'A' | 'B' | 'D' | undefined;
    const singer: Singer | undefined = g === undefined ? undefined : g === 'D' ? 'both' : g;
    out.push({
      text: line['t'],
      section: line['s'] as number,
      start: line['a'],
      end: Math.max(line['a'], line['b']),
      auto: line['o'],
      sure: line['u'] === 1,
      ...(words === undefined ? {} : { words }),
      ...(singer === undefined ? {} : { singer }),
    });
  }
  const names: PartNames | undefined = n === 'mf' ? 'mf' : undefined;
  return {
    text,
    method,
    lines: out,
    ...(method === 'lrc' ? { offset: f as number } : {}),
    ...(names === undefined ? {} : { names }),
    ...(duet === undefined ? {} : { duet }),
  };
}
