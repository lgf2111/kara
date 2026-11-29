/**
 * Pasted lyrics that already carry their times, in the LRC format:
 * `[mm:ss.xx]line`. Nothing is listened to; each line starts at its tag and
 * ends where the next tag is.
 *
 * A paste counts as timed only when every line between the first timed line
 * and the last one is timed too (blank lines and bare labels such as
 * "[Chorus]" aside), and only a few untimed lines sit around them: a page
 * title above, a year of release below. Those are dropped. Anything else is
 * plain text, and is timed the usual way.
 */

import { MAX_LYRIC_LINES, MAX_LYRICS_CHARACTERS } from './text.ts';
import { readPrefix, type Singer } from './singers.ts';
import type { TimedLine, TimedWord } from './timeline.ts';

/** The last line lasts this long when no tag after it says when it ends. */
export const LAST_LINE_SECONDS = 5;
/** At most this many untimed lines around the timed ones, else it is plain text. */
const LOOSE_LINES = 5;

/** `[mm:ss]`, `[mm:ss.x]` to `[mm:ss.xxx]`, and `[h:mm:ss.xx]`. */
const TIME_TAG = /^\[\s*(\d{1,3}):(\d{1,2})(?::(\d{1,2}))?(?:[.,](\d{1,3}))?\s*\]/u;
/** `[ar: …]`, `[offset: +250]` and the like, alone on a line. */
const META_TAG = /^\[\s*([a-z#]+)\s*:(.*)\]$/iu;
/** A bare label such as "[Chorus]", which the plain reader skips as well. */
const LABEL = /^\s*[[(][^\])]{0,40}[\])]\s*$/u;
/** Word times inside a line (`<00:01.20>`): kept as the line's words, never shown as text. */
const WORD_TAG = /<(\d{1,3}):(\d{1,2})(?:[.,](\d{1,3}))?>/gu;

const round = (seconds: number): number => Math.round(seconds * 1000) / 1000;

const HAS_WORD_TAG = /<\d{1,3}:\d{1,2}/u;

const clock = (minutes: string, seconds: string, fraction: string | undefined): number =>
  Number(minutes) * 60 + Number(seconds) + (fraction === undefined ? 0 : Number(`0.${fraction}`));

/**
 * The text of a line cut at its word tags: each piece with the time its tag
 * gave, the piece before the first tag taking `lineStart`. Empty pieces go,
 * and a piece of spaces joins the one before it.
 */
function cutWords(text: string, lineStart: number): { text: string; start: number }[] {
  const pieces: { text: string; start: number }[] = [];
  let at = 0;
  let start = lineStart;
  const add = (piece: string): void => {
    if (piece.trim() === '') {
      const last = pieces.at(-1);
      if (last !== undefined && piece !== '') {
        last.text += ' ';
      }
    } else {
      pieces.push({ text: piece, start });
    }
  };
  for (const tag of text.matchAll(WORD_TAG)) {
    add(text.slice(at, tag.index));
    at = tag.index + tag[0].length;
    start = clock(tag[1] ?? '0', tag[2] ?? '0', tag[3]);
  }
  add(text.slice(at));
  return pieces;
}

/** Words and spacing tidied: one space at most, none at either end of the line. */
function tidyWords(pieces: { text: string; start: number }[]): { text: string; start: number }[] {
  const out = pieces.map((piece) => ({ text: piece.text.replace(/\s+/gu, ' '), start: piece.start }));
  const first = out[0];
  if (first !== undefined) {
    first.text = first.text.trimStart();
  }
  const last = out.at(-1);
  if (last !== undefined) {
    last.text = last.text.trimEnd();
  }
  return out.filter((piece) => piece.text !== '');
}

/** What a line says once its tags are read: when, who sings it, and its words. */
interface Read {
  times: number[];
  text: string;
  singer?: Singer;
  words?: TimedWord[];
}

/** The tags at the start of a line, in seconds, and the text after them. */
function readTags(line: string): Read {
  const times: number[] = [];
  let rest = line;
  for (;;) {
    const tag = TIME_TAG.exec(rest);
    if (tag === null) {
      break;
    }
    const [, first = '0', second = '0', third, fraction] = tag;
    const [hours, minutes, seconds] =
      third === undefined ? [0, Number(first), Number(second)] : [Number(first), Number(second), Number(third)];
    times.push(hours * 3600 + minutes * 60 + seconds + (fraction === undefined ? 0 : Number(`0.${fraction}`)));
    rest = rest.slice(tag[0].length).trimStart();
  }
  const pieces = tidyWords(cutWords(rest, times[0] ?? 0));
  // "M:" or "[B]" in front of the line's text is who sings it, not a lyric.
  const joined = pieces.map((piece) => piece.text).join('');
  const prefix = readPrefix(joined);
  let singer: Singer | undefined;
  if (prefix !== null) {
    singer = prefix.singer;
    let drop = prefix.length;
    while (drop > 0 && pieces[0] !== undefined) {
      const first = pieces[0];
      if (first.text.length <= drop) {
        drop -= first.text.length;
        pieces.shift();
      } else {
        first.text = first.text.slice(drop).trimStart();
        drop = 0;
      }
    }
  }
  const text = pieces.map((piece) => piece.text).join('').trim();
  // A tag out of order is held at the one before it, so words never go back.
  let latest = 0;
  const words =
    HAS_WORD_TAG.test(rest) && pieces.length > 0
      ? pieces.map((piece) => {
          latest = Math.max(latest, piece.start);
          return { text: piece.text, start: round(latest) };
        })
      : undefined;
  return {
    times,
    text,
    ...(singer === undefined ? {} : { singer }),
    ...(words === undefined ? {} : { words }),
  };
}

/**
 * The timed lines of an LRC paste, sorted by time, or null when the paste is
 * not timed. A line with several tags comes once per tag. An `[offset:]` tag
 * is honoured: a positive offset makes every line come sooner.
 */
export function parseLrc(text: string): readonly TimedLine[] | null {
  const entries: { time: number; text: string; singer?: Singer; words?: TimedWord[] }[] = [];
  let offset = 0;
  let loose = 0;
  // Untimed text seen since the last timed line: fine before the first and
  // after the last, not between two.
  let pending = 0;
  for (const raw of text.slice(0, MAX_LYRICS_CHARACTERS).split(/\r\n|\r|\n/u)) {
    const line = raw.trim();
    if (line === '') {
      continue;
    }
    const { times, text: words, singer, words: timedWords } = readTags(line);
    if (times.length > 0) {
      if (entries.length > 0 && pending > 0) {
        return null;
      }
      loose += pending;
      pending = 0;
      for (const time of times) {
        // A line sung again keeps its word times, moved to where it comes again.
        const moved = timedWords?.map((word) => ({ text: word.text, start: round(word.start + time - (times[0] ?? time)) }));
        entries.push({
          time,
          text: words,
          ...(singer === undefined ? {} : { singer }),
          ...(moved === undefined ? {} : { words: moved }),
        });
      }
      continue;
    }
    const meta = META_TAG.exec(line);
    if (meta !== null) {
      if (meta[1]?.toLowerCase() === 'offset') {
        const milliseconds = Number((meta[2] ?? '').trim());
        if (Number.isFinite(milliseconds)) {
          offset = milliseconds / 1000;
        }
      }
      continue;
    }
    if (!LABEL.test(line)) {
      pending += 1;
    }
  }
  loose += pending;
  const timed = entries.filter((entry) => entry.text !== '');
  if (timed.length < 2 || loose > LOOSE_LINES) {
    return null;
  }
  // Stable, so lines with the same time keep their order.
  entries.sort((a, b) => a.time - b.time);
  const lines: TimedLine[] = [];
  entries.forEach((entry, index) => {
    if (entry.text === '' || lines.length === MAX_LYRIC_LINES) {
      return;
    }
    const later = entries.slice(index + 1).find((next) => next.time > entry.time);
    const start = round(Math.max(0, entry.time - offset));
    const end = later === undefined ? start + LAST_LINE_SECONDS : round(Math.max(0, later.time - offset));
    // Word times move with the offset, as the line's own does.
    const shift = start - entry.time;
    lines.push({
      text: entry.text,
      section: 0,
      start,
      end: round(Math.max(start, end)),
      auto: start,
      sure: true,
      ...(entry.singer === undefined ? {} : { singer: entry.singer }),
      ...(entry.words === undefined
        ? {}
        : { words: entry.words.map((word) => ({ text: word.text, start: round(Math.max(0, word.start + shift)) })) }),
    });
  });
  return lines;
}

/** Markers such as "*instrumental*", "[Instrumental]" or "♪": nothing to sing. */
export function isInterlude(text: string): boolean {
  const bare = text
    .replace(/[\s*()[\]♪♫♬~\-–—_.:]+/gu, ' ')
    .trim()
    .toLowerCase();
  return bare === '' || /^(?:instrumental(?: break)?|interlude|music|solo)$/u.test(bare);
}
