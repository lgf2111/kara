import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  alignLines,
  BLANK,
  CLASSES,
  forceAlign,
  logSoftmaxRows,
  poolFrames,
  spell,
  VOCABULARY,
  WORD_BREAK,
  type Emissions,
} from '../src/lyrics/ctc.ts';
import {
  CONTEXT_SAMPLES,
  FRAME_SAMPLES,
  frameCount,
  keepFrames,
  normalise,
  planWindows,
  resample,
  WINDOW_SAMPLES,
} from '../src/lyrics/listen.ts';
import { findPhrases, roughTiming } from '../src/lyrics/rough.ts';
import { isInterlude, LAST_LINE_SECONDS, parseLrc } from '../src/lyrics/lrc.ts';
import { CUE_SECONDS, turnAt, vocalsGateAt } from '../src/lyrics/duet.ts';
import {
  cycleSinger,
  isDuet,
  namesFor,
  partName,
  QUIETER,
  readPrefix,
  vocalsFactor,
  type DuetChoice,
} from '../src/lyrics/singers.ts';
import { decodeLyrics, encodeLyrics } from '../src/lyrics/store.ts';
import { latinShare, parseLyrics, spellWords, syllables } from '../src/lyrics/text.ts';
import {
  edited,
  HOLD_SECONDS,
  holdFor,
  nudge,
  positionAt,
  resetLine,
  setDuet,
  setOffset,
  setSinger,
  setStart,
  shiftedLines,
  shiftOffset,
  syncOffset,
  timeLines,
  wordAt,
  wordFills,
  type SongLyrics,
  type TimedLine,
} from '../src/lyrics/timeline.ts';

describe('parseLyrics', () => {
  it('keeps lines in order, repeats included, and counts sections at blank lines', () => {
    const lines = parseLyrics('One line\nTwo  line \n\n\nChorus here\n\nChorus here\r\nLast');
    expect(lines).toEqual([
      { text: 'One line', section: 0 },
      { text: 'Two line', section: 0 },
      { text: 'Chorus here', section: 1 },
      { text: 'Chorus here', section: 2 },
      { text: 'Last', section: 2 },
    ]);
  });

  it('treats a bracketed label as a section break, not a line', () => {
    const lines = parseLyrics('[Verse 1]\nA\nB\n[Chorus]\nC\n(Bridge)\nD');
    expect(lines.map((line) => [line.text, line.section])).toEqual([
      ['A', 0],
      ['B', 0],
      ['C', 1],
      ['D', 2],
    ]);
  });

  it('has nothing for an empty paste', () => {
    expect(parseLyrics(' \n\n  ')).toEqual([]);
  });
});

describe('spelling and scripts', () => {
  it('spells words in the model letters, accents off, apostrophes kept', () => {
    expect(spellWords('Don’t café, rock-n-roll!')).toEqual(["DON'T", 'CAFE', 'ROCK', 'N', 'ROLL']);
  });

  it('measures how much of the text is in the Latin alphabet', () => {
    expect(latinShare(parseLyrics('Hello there'))).toBe(1);
    expect(latinShare(parseLyrics('我们一起走'))).toBe(0);
    expect(latinShare(parseLyrics('ab 我们'))).toBe(0.5);
    expect(latinShare(parseLyrics('123 !!'))).toBe(0);
  });

  it('counts syllables by vowel groups and by characters for other scripts', () => {
    expect(syllables('stone')).toBe(1);
    expect(syllables('carry me home')).toBe(4);
    expect(syllables('我们一起走')).toBe(5);
    expect(syllables('!!')).toBe(1);
  });
});

/**
 * Made-up model output: every frame is sure of one class, given as a string
 * where '-' is the blank, '|' the word break and letters are letters.
 */
function emissionsOf(frames: string, frameSeconds = 0.02): Emissions {
  const logp = new Float32Array(frames.length * CLASSES).fill(Math.log(0.001));
  [...frames].forEach((character, frame) => {
    const id = character === '-' ? BLANK : character === '|' ? WORD_BREAK : VOCABULARY[character];
    logp[frame * CLASSES + (id ?? BLANK)] = Math.log(0.97);
  });
  return { logp, frames: frames.length, classes: CLASSES, frameSeconds };
}

describe('forced alignment', () => {
  it('spells lines with a symbol for unmatched singing between them', () => {
    const spelling = spell(parseLyrics('ab c\nd'));
    expect([...spelling.owner]).toEqual([-1, 0, 0, -1, 0, -1, 1, -1]);
  });

  it('finds each line where its letters are', () => {
    const emissions = emissionsOf('----HI----------YO----');
    const aligned = alignLines(emissions, parseLyrics('hi\nyo'));
    expect(aligned?.map((line) => [line.start, line.end])).toEqual([
      [0.08, 0.12],
      [0.32, 0.36],
    ]);
    expect(aligned?.every((line) => line.found && line.confidence > 0.9)).toBe(true);
  });

  it('follows the pasted order for a repeated line', () => {
    const emissions = emissionsOf('--LA------LA------LA--');
    const aligned = alignLines(emissions, parseLyrics('la\nla\nla'));
    expect(aligned?.map((line) => Math.round(line.start * 50))).toEqual([2, 10, 18]);
  });

  it('lets singing that is not in the text pass without pulling a line to it', () => {
    // "OHOH" is sung between the lines and was not pasted.
    const emissions = emissionsOf('--HI-----OHOH-------YO--');
    const aligned = alignLines(emissions, parseLyrics('hi\nyo'));
    expect(Math.round((aligned?.[1]?.start ?? 0) * 50)).toBe(20);
  });

  it('keeps the blank between doubled letters', () => {
    const path = forceAlign(emissionsOf('-L-L-'), Int32Array.from([VOCABULARY['L'] ?? 0, VOCABULARY['L'] ?? 0]));
    expect(path === null ? null : [...path]).toEqual([0, 1, 2, 3, 4]);
  });

  it('gives up on more letters than frames, and on text with no letters it knows', () => {
    expect(alignLines(emissionsOf('--'), parseLyrics('abcdef'))).toBeNull();
    expect(alignLines(emissionsOf('----'), parseLyrics('我们'))).toBeNull();
  });

  it('pools frames for a long song, and the times stay in seconds', () => {
    const pooled = poolFrames(emissionsOf('----HHII----'), 2);
    expect(pooled.frames).toBe(6);
    expect(pooled.frameSeconds).toBeCloseTo(0.04);
    expect(alignLines(pooled, parseLyrics('hi'))?.[0]?.start).toBeCloseTo(0.08);
  });

  it('turns scores into log probabilities row by row', () => {
    const rows = logSoftmaxRows(Float32Array.from([1, 1, 2, 0]), 2);
    expect(Math.exp(rows[0] ?? 0)).toBeCloseTo(0.5);
    expect(Math.exp(rows[2] ?? 0) + Math.exp(rows[3] ?? 0)).toBeCloseTo(1);
  });
});

describe('listening windows', () => {
  it('cover every frame once, with heard context either side', () => {
    const samples = WINDOW_SAMPLES * 2 + 12_345;
    const windows = planWindows(samples);
    expect(windows).toHaveLength(3);
    expect(windows[0]?.from).toBe(0);
    expect(windows[1]?.from).toBe(WINDOW_SAMPLES - CONTEXT_SAMPLES);
    let next = 0;
    for (const window of windows) {
      expect(window.keepFrom).toBe(next);
      expect(window.from % FRAME_SAMPLES).toBe(0);
      next = window.keepTo;
    }
    expect(next).toBe(frameCount(samples));
  });

  it('copies a window’s kept frames to their place in the song', () => {
    const window = { from: 640, to: 2000, firstFrame: 2, keepFrom: 3, keepTo: 5 };
    const table = new Float32Array(6 * 2);
    keepFrames(table, 2, window, Float32Array.from([0, 0, 1, 1, 2, 2, 3, 3]), 4);
    expect([...table]).toEqual([0, 0, 0, 0, 0, 0, 1, 1, 2, 2, 0, 0]);
  });

  it('resamples a tone to the model rate without changing its pitch', () => {
    const tone = Float32Array.from({ length: 44_100 }, (_, index) => Math.sin((2 * Math.PI * 440 * index) / 44_100));
    const out = resample(tone, 44_100, 16_000);
    expect(out.length).toBe(16_000);
    let crossings = 0;
    for (let index = 1000; index < 15_000; index += 1) {
      if ((out[index - 1] ?? 0) < 0 && (out[index] ?? 0) >= 0) {
        crossings += 1;
      }
    }
    expect(crossings / (14_000 / 16_000)).toBeCloseTo(440, -1);
  });

  it('normalises to zero mean and unit variance', () => {
    const out = normalise(Float32Array.from([1, 2, 3, 4]));
    expect(out.reduce((sum, value) => sum + value, 0)).toBeCloseTo(0);
    expect(out.reduce((sum, value) => sum + value * value, 0) / 4).toBeCloseTo(1, 4);
  });
});

/** Silence with bursts of noise between the given seconds. */
function bursts(seconds: number, sung: readonly (readonly [number, number])[], rate = 8000): Float32Array {
  const samples = new Float32Array(seconds * rate);
  let seed = 1;
  for (const [from, to] of sung) {
    for (let index = Math.round(from * rate); index < Math.round(to * rate); index += 1) {
      seed = (seed * 16807) % 2147483647;
      samples[index] = (seed / 2147483647 - 0.5) * 0.5;
    }
  }
  return samples;
}

describe('rough timing', () => {
  it('finds the sung stretches of a stem', () => {
    const phrases = findPhrases(bursts(12, [[1, 3], [3.2, 4], [6, 9]]), 8000);
    expect(phrases).toHaveLength(2);
    expect(phrases[0]?.start).toBeCloseTo(1, 1);
    expect(phrases[0]?.end).toBeCloseTo(4, 1);
    expect(phrases[1]?.start).toBeCloseTo(6, 1);
  });

  it('has no phrases in silence', () => {
    expect(findPhrases(new Float32Array(8000 * 3), 8000)).toEqual([]);
  });

  it('spreads lines over the singing and starts them where phrases start', () => {
    const lines = parseLyrics('one two three\nfour five six\n\nseven eight nine');
    const timed = roughTiming(lines, [{ start: 2, end: 5 }, { start: 6, end: 9 }, { start: 12, end: 15 }], 20);
    expect(timed.map((line) => line.start)).toEqual([2, 6, 12]);
    expect(timed.every((line, index) => line.end <= (timed[index + 1]?.start ?? Infinity))).toBe(true);
  });

  it('spreads lines over the whole song when nothing is sung', () => {
    const timed = roughTiming(parseLyrics('a\nb'), [], 10);
    expect(timed[0]?.start).toBe(0);
    expect(timed[1]?.start).toBeCloseTo(5);
  });
});

const line = (start: number, end: number, extra: Partial<TimedLine> = {}): TimedLine => ({
  text: `line at ${String(start)}`,
  section: 0,
  start,
  end,
  auto: start,
  sure: true,
  ...extra,
});

describe('timeLines', () => {
  const lines = parseLyrics('a\nb\nc');

  it('uses the model where it placed a line, and marks faint lines not sure', () => {
    const timed = timeLines(
      lines,
      [
        { start: 1, end: 2, confidence: 0.9, found: true },
        { start: 3, end: 4, confidence: 0.02, found: true },
        { start: 5, end: 6, confidence: 0.9, found: true },
      ],
      [],
      [],
      10,
    );
    expect(timed.map((each) => [each.start, each.sure])).toEqual([
      [1, true],
      [3, false],
      [5, true],
    ]);
  });

  it('puts a line the model could not place between its neighbours, not sure', () => {
    const timed = timeLines(
      lines,
      [
        { start: 1, end: 2, confidence: 0.9, found: true },
        { start: 0, end: 0, confidence: 0, found: false },
        { start: 6, end: 7, confidence: 0.9, found: true },
      ],
      [],
      [],
      10,
    );
    expect([timed[1]?.start, timed[1]?.end, timed[1]?.sure]).toEqual([2, 6, false]);
  });

  it('marks a line not sure when singing the text does not cover comes before it', () => {
    const timed = timeLines(
      parseLyrics('a\nb'),
      [
        { start: 1, end: 2, confidence: 0.9, found: true },
        { start: 8, end: 9, confidence: 0.9, found: true },
      ],
      [],
      [{ start: 1, end: 2 }, { start: 4, end: 6 }, { start: 8, end: 9 }],
      10,
    );
    expect(timed.map((each) => each.sure)).toEqual([true, false]);
  });

  it('moves a start back to where the voice came in, but not to the tail of an ad-lib', () => {
    const held = timeLines(
      parseLyrics('a\nb'),
      [
        { start: 1, end: 2, confidence: 0.9, found: true },
        { start: 5, end: 6, confidence: 0.9, found: true },
      ],
      [],
      [{ start: 1, end: 2 }, { start: 4, end: 6 }],
      10,
    );
    expect(held[1]?.start).toBe(4);
    const tail = timeLines(
      parseLyrics('a\nb'),
      [
        { start: 1, end: 2, confidence: 0.9, found: true },
        { start: 4.9, end: 7, confidence: 0.9, found: true },
      ],
      [],
      [{ start: 1, end: 2 }, { start: 3, end: 5 }, { start: 5.8, end: 7 }],
      10,
    );
    expect(tail[1]?.start).toBe(5.8);
  });

  it('takes the rough timing when there was no model', () => {
    const timed = timeLines(lines, null, [{ start: 1, end: 2 }, { start: 3, end: 4 }, { start: 5, end: 6 }], [], 10);
    expect(timed.map((each) => [each.start, each.auto, each.sure])).toEqual([
      [1, 1, false],
      [3, 3, false],
      [5, 5, false],
    ]);
  });
});

describe('positionAt', () => {
  const lines = [line(2, 4), line(4.5, 6), line(12, 14)];

  it('lights nothing before the first line, then each line as it starts', () => {
    expect(positionAt(lines, 0)).toEqual({ current: -1, next: 0 });
    expect(positionAt(lines, 2)).toEqual({ current: 0, next: 1 });
    expect(positionAt(lines, 4.4)).toEqual({ current: 0, next: 1 });
    expect(positionAt(lines, 5)).toEqual({ current: 1, next: 2 });
  });

  it('goes dark in a long gap and comes back for the next line', () => {
    expect(positionAt(lines, 6 + HOLD_SECONDS - 0.01).current).toBe(1);
    expect(positionAt(lines, 6 + HOLD_SECONDS + 0.01)).toEqual({ current: -1, next: 2 });
    expect(positionAt(lines, 13)).toEqual({ current: 2, next: -1 });
  });

  it('answers a seek back and forward the same as playing there', () => {
    expect(positionAt(lines, 13).current).toBe(2);
    expect(positionAt(lines, 2.5).current).toBe(0);
    expect(positionAt(lines, 5.5).current).toBe(1);
  });

  it('lights the line whose time it is when a nudge put it out of order', () => {
    const swapped = [line(2, 4), line(1, 3), line(12, 14)];
    expect(positionAt(swapped, 1.5).current).toBe(1);
    expect(positionAt(swapped, 2.5).current).toBe(0);
  });
});

describe('nudges', () => {
  const lyrics: SongLyrics = { text: 'a\nb', method: 'aligned', lines: [line(2, 4), line(5, 6)] };

  it('moves a line by half a second, keeping its length, and never before 0:00', () => {
    const later = nudge(lyrics, 1, 0.5);
    expect([later.lines[1]?.start, later.lines[1]?.end, later.lines[1]?.auto]).toEqual([5.5, 6.5, 5]);
    expect(edited(later.lines[1] ?? line(0, 0))).toBe(true);
    expect(nudge(nudge(lyrics, 0, -0.5), 0, -5).lines[0]?.start).toBe(0);
    expect(lyrics.lines[1]?.start).toBe(5);
  });

  it('sets a line to now, and a reset puts it back', () => {
    const moved = setStart(lyrics, 0, 3.25);
    expect([moved.lines[0]?.start, moved.lines[0]?.end]).toEqual([3.25, 5.25]);
    const back = resetLine(moved, 0);
    expect(back.lines[0]).toEqual(lyrics.lines[0]);
    expect(edited(back.lines[0] ?? line(0, 0))).toBe(false);
  });

  it('ignores a line that is not there', () => {
    expect(nudge(lyrics, 7, 0.5)).toBe(lyrics);
  });
});

describe('the stored record', () => {
  const lyrics: SongLyrics = {
    text: 'First\n\nSecond',
    method: 'aligned',
    lines: [
      { text: 'First', section: 0, start: 1.5, end: 3, auto: 1, sure: true },
      { text: 'Second', section: 1, start: 4.25, end: 6.125, auto: 4.25, sure: false },
    ],
  };

  it('comes back as it went in, through JSON', () => {
    expect(decodeLyrics(JSON.parse(JSON.stringify(encodeLyrics(lyrics))))).toEqual(lyrics);
  });

  it('is treated as no lyrics when it is any other shape', () => {
    const good = encodeLyrics(lyrics);
    expect(decodeLyrics(null)).toBeNull();
    expect(decodeLyrics({ ...good, v: 2 })).toBeNull();
    expect(decodeLyrics({ ...good, method: 'guess' })).toBeNull();
    expect(decodeLyrics({ ...good, lines: [] })).toBeNull();
    expect(decodeLyrics({ ...good, lines: [{ ...good.lines[0], a: -1 }] })).toBeNull();
    expect(decodeLyrics({ ...good, lines: [{ ...good.lines[0], t: '' }] })).toBeNull();
    expect(decodeLyrics({ ...good, lines: [{ ...good.lines[0], u: true }] })).toBeNull();
  });
});

/** A paste of timestamped lyrics shaped like a real one (the song is invented), page title and year of release included. */
const POOL = readFileSync(new URL('./fixtures/paper-lanterns.lrc', import.meta.url), 'utf8');

const timedOf = (text: string): readonly TimedLine[] => {
  const lines = parseLrc(text);
  if (lines === null) {
    throw new Error('expected a timed paste');
  }
  return lines;
};

describe('parseLrc', () => {
  it('reads the whole paste: each tag a line, ending where the next tag is', () => {
    const lines = timedOf(POOL);
    expect(lines).toHaveLength(24);
    expect(lines[0]).toEqual({
      text: 'La la la la la la, la la la la la la',
      section: 0,
      start: 2.92,
      end: 6.12,
      auto: 2.92,
      sure: true,
    });
    expect([lines[3]?.text, lines[3]?.start, lines[3]?.end]).toEqual(['La la la la la, light the -', 12.61, 15.9]);
    expect([lines[14]?.start, lines[14]?.end]).toEqual([53.92, 94.81]);
    // The empty tag at 3:09.54 only ends the last line.
    expect(lines.at(-1)).toMatchObject({ text: 'Light the paper lanterns', start: 186.12, end: 189.54 });
    expect(lines.every((line) => line.sure && line.section === 0 && line.text !== '')).toBe(true);
    for (let index = 1; index < lines.length; index += 1) {
      expect(lines[index]?.start).toBe(lines[index - 1]?.end);
    }
  });

  it('drops the metadata and the page text around the timed lines', () => {
    const texts = timedOf(POOL).map((line) => line.text);
    expect(texts.some((text) => /Year of Release|\.lrc|Quiet Harbour|q7kz2mxa|03:10/u.test(text))).toBe(false);
  });

  it('keeps instrumental markers as quiet rows that end where the singing comes back', () => {
    const lines = timedOf(POOL);
    const quiet = lines.filter((line) => isInterlude(line.text));
    expect(quiet.map((line) => [line.text, line.start, line.end])).toEqual([
      ['*instrumental*', 121.96, 134.98],
      ['*Instrumental*', 161.53, 174.74],
    ]);
    expect(lines.filter((line) => !isInterlude(line.text))).toHaveLength(22);
  });

  it('reads every form of time tag', () => {
    const at = (tag: string): number | undefined =>
      timedOf(`${tag}a\n[0:00.00]b`).find((line) => line.text === 'a')?.start;
    expect(at('[1:02]')).toBe(62);
    expect(at('[01:02.5]')).toBe(62.5);
    expect(at('[01:02.50]')).toBe(62.5);
    expect(at('[01:02.507]')).toBe(62.507);
    expect(at('[01:02,50]')).toBe(62.5);
    expect(at('[ 01:02.50 ]')).toBe(62.5);
    expect(at('[1:01:02.25]')).toBe(3662.25);
  });

  it('honours an offset tag: a positive offset brings every line sooner', () => {
    const sooner = timedOf('[offset:+500]\n[00:02.00]a\n[00:04.00]b');
    expect(sooner.map((line) => [line.start, line.end])).toEqual([
      [1.5, 3.5],
      [3.5, 3.5 + LAST_LINE_SECONDS],
    ]);
    expect(timedOf('[offset: -250]\n[00:02.00]a\n[00:04.00]b')[0]?.start).toBe(2.25);
    expect(timedOf('[offset:+5000]\n[00:02.00]a\n[00:09.00]b')[0]?.start).toBe(0);
  });

  it('gives a line with several tags one row per tag, in time order', () => {
    const lines = timedOf('[00:10.00][01:20.00]Chorus line\n[00:30.00]Verse line');
    expect(lines.map((line) => [line.text, line.start, line.end])).toEqual([
      ['Chorus line', 10, 30],
      ['Verse line', 30, 80],
      ['Chorus line', 80, 80 + LAST_LINE_SECONDS],
    ]);
  });

  it('uses an empty tag only as the end of the line before it', () => {
    const lines = timedOf('[00:01.00]a\n[00:03.00]\n[00:10.00]b');
    expect(lines.map((line) => [line.text, line.start, line.end])).toEqual([
      ['a', 1, 3],
      ['b', 10, 10 + LAST_LINE_SECONDS],
    ]);
  });

  it('takes word times and spacing out of a line', () => {
    expect(timedOf('[00:01.00]<00:01.00>Hello  <00:01.50>world\n[00:02.00]b')[0]?.text).toBe('Hello world');
  });

  it('skips bare labels between timed lines', () => {
    expect(timedOf('[00:01.00]a\n[Chorus]\n[00:02.00]b')).toHaveLength(2);
  });

  it('is plain text when only some lines are timed, or there are no tags', () => {
    expect(parseLrc('[00:01.00]a\nb\n[00:03.00]c')).toBeNull();
    expect(parseLrc(`[00:01.00]a\n[00:02.00]b\n${'untimed line\n'.repeat(6)}`)).toBeNull();
    expect(parseLrc('[00:01.00]only one line')).toBeNull();
    expect(parseLrc('[Verse 1]\nOne line\nTwo line')).toBeNull();
    expect(parseLrc('')).toBeNull();
    // The plain reader is not changed by any of this.
    expect(parseLyrics('[00:01.00]a\nb').map((line) => line.text)).toEqual(['[00:01.00]a', 'b']);
  });
});

describe('isInterlude', () => {
  it('knows instrumental markers and nothing else', () => {
    for (const text of ['*instrumental*', '[Instrumental]', '(Instrumental break)', '♪', '♪ ♪', '- Interlude -']) {
      expect(isInterlude(text)).toBe(true);
    }
    for (const text of ['Light the paper lanterns', 'Music is my life', 'Solo tonight']) {
      expect(isInterlude(text)).toBe(false);
    }
  });
});

const lrcOf = (text: string, offset = 0): SongLyrics => ({ text, method: 'lrc', lines: timedOf(text), offset });

describe('timestamped lines in the song', () => {
  const pool = lrcOf(POOL);
  const at = (lyrics: SongLyrics, seconds: number): number =>
    positionAt(shiftedLines(lyrics), seconds, holdFor(lyrics)).current;

  it('lights each line from its tag until the next tag, with no hold', () => {
    expect(holdFor(pool)).toBe(0);
    expect(holdFor({ ...pool, method: 'aligned' })).toBe(HOLD_SECONDS);
    expect(at(pool, 2)).toBe(-1);
    expect(at(pool, 2.92)).toBe(0);
    expect(at(pool, 6.11)).toBe(0);
    expect(at(pool, 6.12)).toBe(1);
    expect(at(pool, 189.53)).toBe(23);
    expect(at(pool, 189.54)).toBe(-1);
  });

  it('lights the interlude row through the instrumental, not the line before it', () => {
    expect(at(pool, 121.9)).toBe(16);
    for (const seconds of [121.96, 125, 130, 134.9]) {
      expect(at(pool, seconds)).toBe(17);
      expect(isInterlude(pool.lines[17]?.text ?? '')).toBe(true);
    }
    expect(at(pool, 134.98)).toBe(18);
  });

  it('lights nothing in a gap an empty tag closed', () => {
    const gap = lrcOf('[00:01.00]a\n[00:03.00]\n[00:10.00]b');
    expect(at(gap, 2)).toBe(0);
    expect(at(gap, 3)).toBe(-1);
    expect(at(gap, 9.99)).toBe(-1);
    expect(at(gap, 10)).toBe(1);
  });

  it('moves every line by the offset, and a reset is exact', () => {
    let moved = pool;
    for (let step = 0; step < 3; step += 1) {
      moved = shiftOffset(moved, 0.1);
    }
    moved = shiftOffset(moved, 0.5);
    expect(moved.offset).toBe(0.8);
    expect(moved.lines).toBe(pool.lines);
    expect(shiftedLines(moved)[4]?.start).toBeCloseTo(16.7, 9);
    expect(at(moved, 16.69)).toBe(3);
    expect(at(moved, 16.71)).toBe(4);
    expect(shiftOffset(shiftOffset(pool, -0.5), -0.1).offset).toBe(-0.6);
    const back = setOffset(moved, 0);
    expect(back.offset).toBe(0);
    expect(shiftedLines(back)).toEqual(pool.lines);
    expect(Object.is(setOffset(pool, -0.0001).offset, 0)).toBe(true);
  });

  it('syncs to now: the tapped line starts at the playhead and the rest keep their spacing', () => {
    const synced = syncOffset(pool, 4, 17.4);
    expect(synced.offset).toBe(1.5);
    const lines = shiftedLines(synced);
    expect(lines[4]?.start).toBeCloseTo(17.4, 9);
    expect((lines[5]?.start ?? 0) - (lines[4]?.start ?? 0)).toBeCloseTo(19.16 - 15.9, 9);
    expect(at(synced, 17.4)).toBe(4);
    // Rounded down, so the tapped line is lit at the very moment it was tapped.
    for (const now of [17.4567, 30.0001, 3.3339]) {
      const tapped = syncOffset(pool, 9, now);
      expect(now - ((pool.lines[9]?.start ?? 0) + (tapped.offset ?? 0))).toBeGreaterThanOrEqual(0);
      expect(now - ((pool.lines[9]?.start ?? 0) + (tapped.offset ?? 0))).toBeLessThan(0.001);
      expect(at(tapped, now)).toBe(9);
    }
    expect(syncOffset(synced, 0, 1).offset).toBe(-1.92);
    expect(syncOffset(pool, 99, 3)).toBe(pool);
  });
});

describe('the stored record of timestamped lyrics', () => {
  it('comes back with its method and offset, through JSON', () => {
    const lyrics = setOffset(lrcOf(POOL), 1.25);
    const stored = JSON.parse(JSON.stringify(encodeLyrics(lyrics))) as Record<string, unknown>;
    expect([stored['v'], stored['method'], stored['f']]).toEqual([1, 'lrc', 1.25]);
    expect(decodeLyrics(stored)).toEqual(lyrics);
  });

  it('needs an offset for timestamps and none for the other methods', () => {
    const good = encodeLyrics(lrcOf(POOL));
    const noOffset = Object.fromEntries(Object.entries(good).filter(([key]) => key !== 'f'));
    expect(decodeLyrics(noOffset)).toBeNull();
    expect(decodeLyrics({ ...good, f: 'soon' })).toBeNull();
    expect(decodeLyrics({ ...good, f: 4000 })).toBeNull();
    expect(decodeLyrics({ ...good, method: 'rough' })).toBeNull();
  });

  it('still reads a record kept before timestamps existed', () => {
    const old = {
      v: 1,
      text: 'First\nSecond',
      method: 'rough',
      lines: [
        { t: 'First', s: 0, a: 1, b: 2, o: 1, u: 0 },
        { t: 'Second', s: 0, a: 3, b: 4, o: 3, u: 0 },
      ],
    };
    expect(decodeLyrics(old)).toEqual({
      text: 'First\nSecond',
      method: 'rough',
      lines: [
        { text: 'First', section: 0, start: 1, end: 2, auto: 1, sure: false },
        { text: 'Second', section: 0, start: 3, end: 4, auto: 3, sure: false },
      ],
    });
    expect(encodeLyrics(decodeLyrics(old) ?? lrcOf(POOL))).toEqual(old);
  });
});

/** An invented duet in enhanced LRC: word tags on some lines, who sings on every one. */
const DUET = [
  '[00:10.00]<00:10.00>M: <00:10.00>Lan<00:10.40>tern <00:11.00>light',
  '[00:14.00]F: <00:14.00>Over <00:14.50>the <00:15.00>hill',
  '[00:18.00][D] Both of us sing',
  '[00:22.00]B: Back to one voice',
  '[00:26.00]A: And a last line',
  '[00:30.00]',
].join('\n');

describe('word tags', () => {
  it('keeps the words of a line, syllables apart, and joins them into its text', () => {
    const [first] = timedOf(DUET);
    expect(first?.text).toBe('Lantern light');
    expect(first?.words).toEqual([
      { text: 'Lan', start: 10 },
      { text: 'tern ', start: 10.4 },
      { text: 'light', start: 11 },
    ]);
    expect(first?.words?.map((word) => word.text).join('')).toBe(first?.text);
  });

  it('gives the text before the first tag the line start, and holds a tag that goes back', () => {
    const [line] = timedOf('[00:05.00]Oh <00:06.00>yes <00:05.50>now\n[00:09.00]b');
    expect(line?.words).toEqual([
      { text: 'Oh ', start: 5 },
      { text: 'yes ', start: 6 },
      { text: 'now', start: 6 },
    ]);
  });

  it('has no words for a line without word tags, as before', () => {
    expect(timedOf('[00:01.00]a\n[00:02.00]b')[0]).not.toHaveProperty('words');
  });

  it('moves the words of a repeated line to where it comes again', () => {
    const lines = timedOf('[00:01.00][00:21.00]<00:01.00>la <00:01.50>la\n[00:30.00]end');
    expect(lines.map((line) => line.words?.map((word) => word.start))).toEqual([
      [1, 1.5],
      [21, 21.5],
      undefined,
    ]);
  });

  it('shifts the words with an offset tag, never before zero', () => {
    const [line] = timedOf('[offset: 500]\n[00:01.00]<00:01.00>a <00:01.20>b\n[00:03.00]c');
    expect(line?.words?.map((word) => word.start)).toEqual([0.5, 0.7]);
  });

  it('looks a word up at a time, with the calibrate offset applied to the words too', () => {
    const lyrics: SongLyrics = { text: DUET, method: 'lrc', lines: timedOf(DUET), offset: 0 };
    const at = (seconds: number, offset: number): number => {
      const shifted = shiftedLines(setOffset(lyrics, offset));
      return wordAt(shifted[0] as TimedLine, seconds);
    };
    expect([at(9.9, 0), at(10, 0), at(10.39, 0), at(10.4, 0), at(12, 0)]).toEqual([-1, 0, 0, 1, 2]);
    // Everything 0.5 s later: the words start at 10.5, 10.9 and 11.5.
    expect([at(10.45, 0.5), at(10.55, 0.5), at(10.9, 0.5), at(11.5, 0.5)]).toEqual([-1, 0, 1, 2]);
    // Everything 0.5 s earlier.
    expect([at(9.5, -0.5), at(9.9, -0.5)]).toEqual([0, 1]);
  });

  it('fills words one after the other, smoothly, and the last over the rest of the line', () => {
    const [line] = timedOf(DUET) as [TimedLine];
    expect(wordFills(line, 9)).toEqual([0, 0, 0]);
    expect(wordFills(line, 10.2)).toEqual([expect.closeTo(0.5, 5), 0, 0]);
    expect(wordFills(line, 10.7)[0]).toBe(1);
    expect(wordFills(line, 10.7)[1]).toBeCloseTo(0.5, 5);
    // The last word is capped, however long the gap before the next line.
    expect(wordFills(line, 11 + 1)[2]).toBeCloseTo(0.5, 5);
    expect(wordFills(line, 13)).toEqual([1, 1, 1]);
    // Never goes down as time goes forward.
    let before = 0;
    for (let t = 9; t < 14; t += 0.01) {
      const total = wordFills(line, t).reduce((sum, fill) => sum + fill, 0);
      expect(total).toBeGreaterThanOrEqual(before);
      before = total;
    }
  });

  it('only fills a word whole when motion is reduced', () => {
    const [line] = timedOf(DUET) as [TimedLine];
    expect(wordFills(line, 10.2, false)).toEqual([1, 0, 0]);
  });
});

describe('singer prefixes', () => {
  it('reads M, F, A, B, D and Both, with a colon or in brackets, and says how many characters to hide', () => {
    expect(readPrefix('M: hello')).toMatchObject({ singer: 'A', names: 'mf', length: 3 });
    expect(readPrefix('F:hello')).toMatchObject({ singer: 'B', names: 'mf' });
    expect(readPrefix('A: hi')).toMatchObject({ singer: 'A', names: null });
    expect(readPrefix('B : hi')).toMatchObject({ singer: 'B' });
    expect(readPrefix('D: hi')).toMatchObject({ singer: 'both' });
    expect(readPrefix('Both: hi')).toMatchObject({ singer: 'both' });
    expect(readPrefix('[M] hi')).toMatchObject({ singer: 'A', length: 4 });
    expect(readPrefix('[Both] hi')).toMatchObject({ singer: 'both' });
  });

  it('leaves other lines alone', () => {
    expect(readPrefix('Mama: said')).toBeNull();
    expect(readPrefix('Maybe tomorrow')).toBeNull();
    expect(readPrefix('[Chorus] la')).toBeNull();
    expect(readPrefix('m: lower case')).toBeNull();
  });

  it('strips the prefix from plain text and keeps who sings it', () => {
    expect(parseLyrics('M: one\nF: two\n[D] three\nfour')).toEqual([
      { text: 'one', section: 0, singer: 'A' },
      { text: 'two', section: 0, singer: 'B' },
      { text: 'three', section: 0, singer: 'both' },
      { text: 'four', section: 0 },
    ]);
  });

  it('strips the prefix after a timestamp, before or after a word tag', () => {
    const lines = timedOf(DUET);
    expect(lines.map((line) => [line.text, line.singer])).toEqual([
      ['Lantern light', 'A'],
      ['Over the hill', 'B'],
      ['Both of us sing', 'both'],
      ['Back to one voice', 'B'],
      ['And a last line', 'A'],
    ]);
    expect(lines[1]?.words?.map((word) => word.text).join('')).toBe('Over the hill');
  });

  it('names the parts Male and Female only when M or F were used', () => {
    expect(namesFor(DUET)).toBe('mf');
    expect(namesFor('A: one\nB: two')).toBe('ab');
    expect(namesFor('[00:01.00]<00:01.00>F: one')).toBe('mf');
    expect(partName('A', 'mf')).toBe('Singer 1');
    expect(partName('B', 'mf')).toBe('Singer 2');
    expect(partName('A', 'ab')).toBe('Singer 1');
    expect(partName('both', 'ab')).toBe('Both');
  });

  it('cycles none, A, B, both, none', () => {
    expect([undefined, 'A', 'B', 'both'].map((singer) => cycleSinger(singer as undefined))).toEqual(['A', 'B', 'both', undefined]);
  });

  it('carries the singer through timing', () => {
    const lines = parseLyrics('M: one\ntwo');
    const timed = timeLines(lines, null, [{ start: 0, end: 1 }, { start: 2, end: 3 }], [], 5);
    expect(timed.map((line) => line.singer)).toEqual(['A', undefined]);
  });
});

describe('the stored duet record', () => {
  const duet: SongLyrics = {
    text: DUET,
    method: 'lrc',
    lines: timedOf(DUET),
    offset: 0.25,
    names: 'mf',
    duet: { mine: 'B', other: 'quieter' },
  };

  it('comes back as it went in, through JSON, words and singers included', () => {
    const stored = JSON.parse(JSON.stringify(encodeLyrics(duet))) as { lines: Record<string, unknown>[]; n: unknown; d: unknown };
    expect(stored.lines[0]).toMatchObject({ g: 'A', w: [['Lan', 10], ['tern ', 10.4], ['light', 11]] });
    expect(stored.lines[2]?.['g']).toBe('D');
    expect([stored.n, stored.d]).toEqual(['mf', { m: 'B', o: 'quieter' }]);
    expect(decodeLyrics(stored)).toEqual(duet);
  });

  it('keeps a part picked with the other part on, and leaves defaults out', () => {
    const picked = { ...duet, duet: { mine: 'A', other: 'on' } } as SongLyrics;
    expect((encodeLyrics(picked) as { d?: unknown }).d).toEqual({ m: 'A' });
    expect(decodeLyrics(JSON.parse(JSON.stringify(encodeLyrics(picked))))?.duet).toEqual({ mine: 'A', other: 'on' });
    const plain = { ...duet, duet: undefined } as unknown as SongLyrics;
    expect(encodeLyrics({ ...plain, names: undefined } as unknown as SongLyrics)).not.toHaveProperty('d');
  });

  it('still reads, exactly as before, a record with none of the new fields', () => {
    const old = encodeLyrics(setOffset(timedOf(POOL).length > 0 ? { text: POOL, method: 'lrc', lines: timedOf(POOL) } : duet, 0));
    for (const key of ['n', 'd']) {
      expect(old).not.toHaveProperty(key);
    }
    for (const line of old.lines) {
      expect(line).not.toHaveProperty('w');
      expect(line).not.toHaveProperty('g');
    }
    const read = decodeLyrics(JSON.parse(JSON.stringify(old)));
    expect(read?.lines.some((line) => 'words' in line || 'singer' in line)).toBe(false);
    expect(read).not.toHaveProperty('duet');
    expect(read).not.toHaveProperty('names');
  });

  it('is treated as no lyrics when a new field is malformed', () => {
    const good = encodeLyrics(duet) as unknown as { lines: Record<string, unknown>[] };
    expect(decodeLyrics({ ...good, n: 'xx' })).toBeNull();
    expect(decodeLyrics({ ...good, d: { m: 'C' } })).toBeNull();
    expect(decodeLyrics({ ...good, d: { o: 'loud' } })).toBeNull();
    expect(decodeLyrics({ ...good, lines: [{ ...good.lines[0], g: 'Z' }] })).toBeNull();
    expect(decodeLyrics({ ...good, lines: [{ ...good.lines[0], w: [['a']] }] })).toBeNull();
    expect(decodeLyrics({ ...good, lines: [{ ...good.lines[0], w: [['a', -1]] }] })).toBeNull();
    expect(decodeLyrics({ ...good, lines: [{ ...good.lines[0], w: [] }] })).toBeNull();
  });

  it('sets and clears a singer, and sets the choice', () => {
    const lyrics: SongLyrics = { text: 'x', method: 'rough', lines: [{ text: 'x', section: 0, start: 1, end: 2, auto: 1, sure: false }] };
    const sung = setSinger(lyrics, 0, 'B');
    expect(sung.lines[0]?.singer).toBe('B');
    expect(setSinger(sung, 0, undefined).lines[0]).not.toHaveProperty('singer');
    expect(setSinger(lyrics, 5, 'A')).toBe(lyrics);
    expect(setDuet(lyrics, { mine: 'A', other: 'off' }).duet).toEqual({ mine: 'A', other: 'off' });
    expect(isDuet(sung.lines)).toBe(true);
    expect(isDuet(lyrics.lines)).toBe(false);
  });

  it('moves a nudged line\'s words with it', () => {
    const lyrics: SongLyrics = { text: DUET, method: 'lrc', lines: timedOf(DUET), offset: 0 };
    expect(nudge(lyrics, 0, 0.5).lines[0]?.words?.map((word) => word.start)).toEqual([10.5, 10.9, 11.5]);
  });
});

describe('turns and the next cue', () => {
  const lines = timedOf(DUET);

  it('says who is singing, and announces a change only when it is near', () => {
    expect(turnAt(lines, 5, 0).now).toBeUndefined();
    expect(turnAt(lines, 5, 0).next).toBeUndefined();
    const spaced = timedOf('[00:01.00]A: one\n[00:11.00]B: two\n[00:15.00]');
    expect(turnAt(spaced, 5, 0)).toEqual({ now: 'A', next: undefined });
    const near = turnAt(spaced, 11 - CUE_SECONDS + 0.5, 0);
    expect(near.now).toBe('A');
    expect(near.next?.singer).toBe('B');
    expect(near.next?.in).toBeCloseTo(CUE_SECONDS - 0.5, 5);
    expect(turnAt(spaced, 11 - CUE_SECONDS - 0.5, 0).next).toBeUndefined();
    expect(turnAt(lines, 15, 0)).toMatchObject({ now: 'B', next: { singer: 'both' } });
  });

  it('does not announce the singer already singing', () => {
    const same = timedOf('[00:01.00]A: one\n[00:03.00]A: two\n[00:05.00]');
    expect(turnAt(same, 2, 0).next).toBeUndefined();
  });

  it('follows a seek back and forward the same as playing there', () => {
    expect(turnAt(lines, 27, 0).now).toBe('A');
    expect(turnAt(lines, 10, 0).now).toBe('A');
    expect(turnAt(lines, 22.1, 0).now).toBe('B');
  });
});

describe('the vocals gain, by who is singing', () => {
  const lines = timedOf(DUET);
  const choice = (mine: 'A' | 'B' | null, other: DuetChoice['other']): DuetChoice => ({ mine, other });

  it('is untouched with no part chosen, or with the other part on', () => {
    for (const singer of ['A', 'B', 'both', undefined] as const) {
      expect(vocalsFactor(singer, choice(null, 'off'))).toBe(1);
      expect(vocalsFactor(singer, choice('A', 'on'))).toBe(1);
    }
  });

  it('is lowered only while the other part sings alone', () => {
    expect(vocalsFactor('B', choice('A', 'quieter'))).toBe(QUIETER);
    expect(vocalsFactor('B', choice('A', 'off'))).toBe(0);
    expect(vocalsFactor('A', choice('B', 'off'))).toBe(0);
    // My part, both parts, and unmarked lines follow the Vocals knob.
    expect(vocalsFactor('A', choice('A', 'off'))).toBe(1);
    expect(vocalsFactor('both', choice('A', 'off'))).toBe(1);
    expect(vocalsFactor(undefined, choice('A', 'off'))).toBe(1);
  });

  it('follows the song over time for each setting, and goes back to 1 in a gap', () => {
    // Times in the middle of each line: A, B, both, B, A, then a gap after the end.
    const times = [12, 16, 20, 24, 28, 60];
    const schedule = (other: DuetChoice['other']): number[] =>
      times.map((t) => vocalsGateAt(lines, t, 0, choice('A', other)));
    expect(schedule('on')).toEqual([1, 1, 1, 1, 1, 1]);
    expect(schedule('quieter')).toEqual([1, QUIETER, 1, QUIETER, 1, 1]);
    expect(schedule('off')).toEqual([1, 0, 1, 0, 1, 1]);
    // Singing part B instead flips which lines are lowered.
    expect(times.map((t) => vocalsGateAt(lines, t, 0, choice('B', 'off')))).toEqual([0, 1, 1, 1, 0, 1]);
  });

  it('uses the shifted lines, so calibrating moves the gate too', () => {
    const lyrics: SongLyrics = { text: DUET, method: 'lrc', lines, offset: 0 };
    const late = shiftedLines(setOffset(lyrics, 2));
    // Line B starts at 14 unshifted, 16 shifted.
    expect(vocalsGateAt(late, 15, 0, choice('A', 'off'))).toBe(1);
    expect(vocalsGateAt(late, 16.1, 0, choice('A', 'off'))).toBe(0);
  });
});
