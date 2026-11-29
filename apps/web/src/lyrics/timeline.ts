/**
 * A song's timed lyrics: what the card shows, what the store keeps, and the
 * small set of things a person can do to them.
 *
 * Each line keeps two starts: the one in use, and the one the timing gave it.
 * A nudge moves the first; a reset copies the second back. The end moves with
 * the start, so a line keeps its length when it is moved.
 */

import type { AlignedLine } from './ctc.ts';
import type { Phrase } from './rough.ts';
import type { DuetChoice, PartNames, Singer } from './singers.ts';
import type { LyricLine } from './text.ts';

/**
 * How the lines were timed: matched to the voice, spread over the singing, or
 * read from the timestamps in the paste, or laid over the phrases of a MIDI score.
 */
export type TimingMethod = 'aligned' | 'rough' | 'lrc' | 'score';

/** One word, or one syllable of it, with the second it starts. Joined, they spell the line. */
export interface TimedWord {
  readonly text: string;
  readonly start: number;
  /** When it stops being sung, when the timing knows (a note's end); else the next word's start. */
  readonly end?: number;
}

export interface TimedLine {
  readonly text: string;
  readonly section: number;
  readonly start: number;
  readonly end: number;
  /** The start the timing gave, before any nudge. */
  readonly auto: number;
  /** False for an ad-lib stretch, a line the model barely heard, or any rough timing. */
  readonly sure: boolean;
  /** Where each word starts, from the word tags of an enhanced LRC. Absent for a line timed as a whole. */
  readonly words?: readonly TimedWord[];
  /** Who sings the line, when it is a duet. */
  readonly singer?: Singer;
}

export interface SongLyrics {
  /** The text as it was pasted, so Edit opens on exactly that. */
  readonly text: string;
  readonly method: TimingMethod;
  readonly lines: readonly TimedLine[];
  /**
   * Seconds added to every line when it is looked up, for timestamps that are
   * early or late against this copy of the song. Only timestamped lyrics
   * have one; the lines keep their own times, so a reset is exact.
   */
  readonly offset?: number;
  /** How the two parts are named on screen; "ab" when absent. */
  readonly names?: PartNames;
  /** The person's part and how the other one is treated; none when absent. */
  readonly duet?: DuetChoice;
}

/** The most words one line may keep. */
export const MAX_WORDS = 200;

/** Below this, the model's letters are too faint to call the line placed. */
export const SURE_CONFIDENCE = 0.1;
/**
 * More singing than this between two placed lines matched nothing in the
 * text: an ad-lib, a backing vocal, a held note, or a line that was not
 * pasted. The line after it may have been pulled the wrong way.
 */
export const UNMATCHED_SECONDS = 1;
/** A line stays lit this long after it ends, so a held note does not go dark. */
export const HOLD_SECONDS = 1.5;
/** The step of the nudge buttons. */
export const NUDGE_SECONDS = 0.5;

const round = (seconds: number): number => Math.round(seconds * 1000) / 1000;

/** Seconds of singing in `phrases` between `from` and `to`. */
function singingBetween(phrases: readonly Phrase[], from: number, to: number): number {
  let sum = 0;
  for (const phrase of phrases) {
    sum += Math.max(0, Math.min(to, phrase.end) - Math.max(from, phrase.start));
  }
  return sum;
}

/** How far back a line may move to meet the voice coming in. */
export const ONSET_REACH_SECONDS = 1.5;
/** How far after the matched start a phrase may begin and still be its own. */
const ONSET_SLACK_SECONDS = 0.1;
/** A start this close to the end of its phrase is the tail of something else. */
const TAIL_SECONDS = 0.4;

/**
 * The model can miss a short first word held on a long note ("And…", "A…")
 * and put the line's start on the next word. When the voice comes back in a
 * little before that, after the previous line has ended, and keeps singing
 * without a break up to the matched start, the line starts there instead: a
 * sung line begins where the singing does. A phrase that stops before the
 * matched start is something else, such as an ad-lib, and is left alone.
 */
function voiceOnset(phrases: readonly Phrase[], previousEnd: number, start: number): number {
  // The latest onset in reach is the line's own; one just after the matched
  // start means the model already had it.
  let latest: Phrase | null = null;
  for (const phrase of phrases) {
    if (
      phrase.start >= Math.max(previousEnd, start - ONSET_REACH_SECONDS) &&
      phrase.start <= start + ONSET_SLACK_SECONDS &&
      (latest === null || phrase.start > latest.start)
    ) {
      latest = phrase;
    }
  }
  if (latest !== null && latest.start < start && latest.end >= start) {
    return latest.start;
  }
  // The other way: a start in the last moment of a phrase, just before a
  // silence, is the tail of something else (an ad-lib's held "yeah" heard as
  // "the"), and the line starts where the voice comes back.
  const holding = phrases.find((phrase) => phrase.start <= start && phrase.end > start);
  if (holding !== undefined && holding.end - start <= TAIL_SECONDS) {
    const next = phrases.find((phrase) => phrase.start >= holding.end);
    if (next !== undefined && next.start - start <= ONSET_REACH_SECONDS) {
      return next.start;
    }
  }
  return start;
}

/**
 * Lines from the model where it placed them, and from the rough timing where
 * it did not. A line the model could not place goes between its placed
 * neighbours, and is marked not sure, and so is a line that comes after
 * singing the model matched to nothing. `phrases` are where the vocal stem has
 * singing in it; `rough` is the rough timing of every line.
 */
export function timeLines(
  lines: readonly LyricLine[],
  aligned: readonly AlignedLine[] | null,
  rough: readonly Phrase[],
  phrases: readonly Phrase[],
  duration: number,
): readonly TimedLine[] {
  const placed = lines.map((_, index) => {
    const found = aligned?.[index];
    if (aligned !== null && found?.found === true) {
      // Characters heard in singing are too faint for the confidence to mean
      // anything, so a line placed by characters is never marked not sure.
      return { start: found.start, end: found.end, sure: found.units !== undefined || found.confidence >= SURE_CONFIDENCE };
    }
    return null;
  });
  return lines.map((line, index) => {
    const own = placed[index];
    let start: number;
    let end: number;
    let sure = false;
    if (own !== null && own !== undefined) {
      ({ start, end, sure } = own);
      let before = index - 1;
      while (before >= 0 && placed[before] === null) {
        before -= 1;
      }
      const after = before >= 0 ? (placed[before]?.end ?? 0) : 0;
      start = voiceOnset(phrases, after, start);
      if (aligned?.[index]?.units === undefined && singingBetween(phrases, after, start) > UNMATCHED_SECONDS) {
        sure = false;
      }
    } else if (aligned === null) {
      start = rough[index]?.start ?? 0;
      end = rough[index]?.end ?? start;
    } else {
      // Between the last placed line before it and the first placed after,
      // shared evenly among the unplaced lines in that gap.
      let before = index - 1;
      while (before >= 0 && placed[before] === null) {
        before -= 1;
      }
      let after = index + 1;
      while (after < lines.length && placed[after] === null) {
        after += 1;
      }
      const from = before >= 0 ? (placed[before]?.end ?? 0) : 0;
      const to = after < lines.length ? (placed[after]?.start ?? duration) : duration;
      const share = (Math.max(from, to) - from) / (after - before - 1);
      start = from + share * (index - before - 1);
      end = start + share;
    }
    const units = aligned?.[index]?.units;
    const words =
      own !== null && own !== undefined && units !== undefined && units.length > 0 && units.length <= MAX_WORDS
        ? units.map((unit, at) => ({
            text: unit.text,
            // A line that moved back to meet the voice starts its first character there too.
            start: round(at === 0 ? Math.min(start, unit.start) : Math.max(start, unit.start)),
          }))
        : null;
    return {
      text: line.text,
      section: line.section,
      start: round(start),
      end: round(Math.max(start, end)),
      auto: round(start),
      sure,
      ...(words === null ? {} : { words }),
      ...(line.singer === undefined ? {} : { singer: line.singer }),
    };
  });
}

/** Which line is being sung at `seconds`, and which comes next. -1 for none. */
export interface Position {
  readonly current: number;
  readonly next: number;
}

/**
 * The line being sung is the one that started last, at or before now, unless
 * it ended more than `hold` seconds ago and this is a gap. Lines are read by start, not by
 * their place in the list, so a nudge that moves a line past its neighbour
 * still lights the line whose time it is.
 */
export function positionAt(
  lines: readonly TimedLine[],
  seconds: number,
  hold: number = HOLD_SECONDS,
): Position {
  let current = -1;
  let next = -1;
  lines.forEach((line, index) => {
    // A microsecond's grace, for a start moved by an offset in floating point.
    if (line.start <= seconds + 1e-6) {
      if (current < 0 || line.start >= (lines[current]?.start ?? -Infinity)) {
        current = index;
      }
    } else if (next < 0 || line.start < (lines[next]?.start ?? Infinity)) {
      next = index;
    }
  });
  const lit = lines[current];
  if (lit !== undefined && seconds >= Math.max(lit.end, lit.start) + hold) {
    current = -1;
  }
  return { current, next };
}

const moveWords = (words: readonly TimedWord[], delta: number): readonly TimedWord[] =>
  words.map((word) => ({
    text: word.text,
    start: round(Math.max(0, word.start + delta)),
    ...(word.end === undefined ? {} : { end: round(Math.max(0, word.end + delta)) }),
  }));

/** Moves one line to start at `seconds`, keeping its length. */
export function setStart(lyrics: SongLyrics, index: number, seconds: number): SongLyrics {
  const line = lyrics.lines[index];
  if (line === undefined) {
    return lyrics;
  }
  const start = round(Math.max(0, seconds));
  const lines = lyrics.lines.slice();
  lines[index] = {
    ...line,
    start,
    end: round(start + Math.max(0, line.end - line.start)),
    ...(line.words === undefined ? {} : { words: moveWords(line.words, start - line.start) }),
  };
  return { ...lyrics, lines };
}

/** Moves one line earlier or later by `delta` seconds. */
export function nudge(lyrics: SongLyrics, index: number, delta: number): SongLyrics {
  const line = lyrics.lines[index];
  return line === undefined ? lyrics : setStart(lyrics, index, line.start + delta);
}

/** Puts one line back where the timing put it. */
export function resetLine(lyrics: SongLyrics, index: number): SongLyrics {
  const line = lyrics.lines[index];
  return line === undefined ? lyrics : setStart(lyrics, index, line.auto);
}

/** True when a person has moved this line. */
export const edited = (line: TimedLine): boolean => Math.abs(line.start - line.auto) > 0.0005;

/** The furthest the whole lyrics may be moved, either way. */
export const MAX_OFFSET_SECONDS = 3600;

/** The lines where they are looked up: their own times plus the offset. */
export function shiftedLines(lyrics: SongLyrics): readonly TimedLine[] {
  const offset = lyrics.offset ?? 0;
  return offset === 0
    ? lyrics.lines
    : lyrics.lines.map((line) => ({
        ...line,
        start: line.start + offset,
        end: line.end + offset,
        ...(line.words === undefined ? {} : { words: line.words.map((word) => ({
              text: word.text,
              start: word.start + offset,
              ...(word.end === undefined ? {} : { end: word.end + offset }),
            })) }),
      }));
}

/** How long a lit line stays lit after it ends: timestamps say exactly when it ends. */
export const holdFor = (lyrics: SongLyrics): number => (lyrics.method === 'lrc' ? 0 : HOLD_SECONDS);

/** Moves every line by setting the offset, in milliseconds, within the limits. */
export function setOffset(lyrics: SongLyrics, seconds: number): SongLyrics {
  const offset = round(Math.min(MAX_OFFSET_SECONDS, Math.max(-MAX_OFFSET_SECONDS, seconds)));
  return { ...lyrics, offset: offset === 0 ? 0 : offset };
}

/** Moves every line earlier or later by `delta` seconds. */
export const shiftOffset = (lyrics: SongLyrics, delta: number): SongLyrics =>
  setOffset(lyrics, (lyrics.offset ?? 0) + delta);

/**
 * The offset that makes line `index` start at `seconds`, every other line
 * moving with it. Rounded down to the millisecond, so the line starts at or
 * just before the playhead and is lit even while the song is paused.
 */
export function syncOffset(lyrics: SongLyrics, index: number, seconds: number): SongLyrics {
  const line = lyrics.lines[index];
  return line === undefined
    ? lyrics
    : setOffset(lyrics, Math.floor((seconds - line.start) * 1000 + 1e-6) / 1000);
}

/** The longest the last word of a line is stretched over, however long the gap after it. */
export const LAST_WORD_SECONDS = 2;

/**
 * How much of each word is sung at `seconds`, from 0 to 1, for the sweep: a
 * word fills from its start to the next word's start, and the last one over
 * the rest of the line, but never over more than {@link LAST_WORD_SECONDS}.
 * A word that knows its own end (timed from a note) fills to it and stays full.
 * With `smooth` false a word is 0 before it starts and 1 from then on.
 */
export function wordFills(line: TimedLine, seconds: number, smooth = true): readonly number[] {
  const words = line.words ?? [];
  return words.map((word, index) => {
    if (seconds < word.start) {
      return 0;
    }
    if (!smooth) {
      return 1;
    }
    const next = words[index + 1]?.start;
    const end = word.end ?? next ?? Math.min(Math.max(line.end, word.start + 0.2), word.start + LAST_WORD_SECONDS);
    return end <= word.start ? 1 : Math.min(1, (seconds - word.start) / (end - word.start));
  });
}

/** The word being sung at `seconds`: the last that has started, or -1 before the first. */
export function wordAt(line: TimedLine, seconds: number): number {
  const words = line.words ?? [];
  let found = -1;
  words.forEach((word, index) => {
    if (word.start <= seconds + 1e-6) {
      found = index;
    }
  });
  return found;
}

/** Sets who sings one line; undefined takes the singer off it. */
export function setSinger(lyrics: SongLyrics, index: number, singer: Singer | undefined): SongLyrics {
  const line = lyrics.lines[index];
  if (line === undefined) {
    return lyrics;
  }
  const rest = Object.fromEntries(Object.entries(line).filter(([key]) => key !== 'singer')) as unknown as TimedLine;
  const lines = lyrics.lines.slice();
  lines[index] = singer === undefined ? rest : { ...rest, singer };
  return { ...lyrics, lines };
}

/** Sets the person's part and the way the other is treated. */
export const setDuet = (lyrics: SongLyrics, duet: DuetChoice): SongLyrics => ({ ...lyrics, duet });
