import { describe, expect, it } from 'vitest';

import { formatLrc } from '../src/lyrics/export.ts';
import { parseLrc } from '../src/lyrics/lrc.ts';
import { setOffset, shiftedLines, type SongLyrics, type TimedLine } from '../src/lyrics/timeline.ts';

const line = (text: string, start: number, extra: Partial<TimedLine> = {}): TimedLine => ({
  text,
  section: 0,
  start,
  end: start + 2,
  auto: start,
  sure: true,
  ...extra,
});

describe('formatLrc', () => {
  it('writes one [mm:ss.xx] line each, in order, rounded to hundredths', () => {
    expect(formatLrc([line('Hello', 2.916), line('World', 65.004)])).toBe('[00:02.92]Hello\n[01:05.00]World');
  });

  it('never rolls 59.999 s over into "60"', () => {
    expect(formatLrc([line('x', 59.999)])).toBe('[01:00.00]x');
  });

  it('lets minutes pass 59 and clamps a time before zero', () => {
    expect(formatLrc([line('long', 3725.5), line('early', -1)])).toBe('[62:05.50]long\n[00:00.00]early');
  });

  it('uses the times with the calibrate offset in them', () => {
    const lyrics: SongLyrics = { text: '', method: 'lrc', lines: [line('a', 10), line('b', 12.5)], offset: 0 };
    expect(formatLrc(shiftedLines(setOffset(lyrics, 0.5)))).toBe('[00:10.50]a\n[00:13.00]b');
    expect(formatLrc(shiftedLines(setOffset(lyrics, -2)))).toBe('[00:08.00]a\n[00:10.50]b');
  });

  it('keeps word tags', () => {
    const words = [
      { text: 'Hello ', start: 1 },
      { text: 'there', start: 1.5 },
    ];
    expect(formatLrc([line('Hello there', 1, { words })])).toBe('[00:01.00]<00:01.00>Hello <00:01.50>there');
  });

  it('puts the singer after the timestamp: A, B and Both, or M and F for Male and Female', () => {
    const lines = [line('one', 1, { singer: 'A' }), line('two', 2, { singer: 'B' }), line('three', 3, { singer: 'both' }), line('four', 4)];
    expect(formatLrc(lines)).toBe('[00:01.00]A: one\n[00:02.00]B: two\n[00:03.00]Both: three\n[00:04.00]four');
    expect(formatLrc(lines, 'mf')).toBe('[00:01.00]M: one\n[00:02.00]F: two\n[00:03.00]Both: three\n[00:04.00]four');
  });

  it('is empty for no lyrics', () => {
    expect(formatLrc([])).toBe('');
  });

  it('reads back as the same lines, times, words and singers', () => {
    const lines = [
      line('Hello there', 1.25, { singer: 'A', words: [{ text: 'Hello ', start: 1.25 }, { text: 'there', start: 1.75 }] }),
      line('Sing along', 4.5, { singer: 'both' }),
      line('Last one', 3725.5, { singer: 'B', words: [{ text: 'Last ', start: 3725.5 }, { text: 'one', start: 3726 }] }),
      line('Plain', 3800),
    ];
    for (const names of ['ab', 'mf'] as const) {
      const back = parseLrc(formatLrc(lines, names));
      expect(back?.map((l) => [l.text, l.start, l.singer, l.words?.map((w) => [w.text, w.start])])).toEqual(
        lines.map((l) => [l.text, l.start, l.singer, l.words?.map((w) => [w.text, w.start])]),
      );
    }
  });
});
