import { describe, expect, it } from 'vitest';

import {
  bracketFlags,
  isMixed,
  piecePartsOf,
  segmentLine,
  segmentsOn,
} from '../src/lyrics/segments.ts';
import { decodeLyrics, encodeLyrics } from '../src/lyrics/store.ts';
import { wordFills, type SongLyrics, type TimedLine } from '../src/lyrics/timeline.ts';
import { adjustNeeded, autoStep, type AutoState } from '../src/score/auto.ts';
import { singUnits, spreadUnits, syllableParts } from '../src/score/chars.ts';
import type { ScoreNote } from '../src/score/smf.ts';
import { countsDisagree, timeChars, timeFromScore } from '../src/score/timing.ts';

const split = (text: string, singer?: 'A' | 'B' | 'both'): [string, string][] | null =>
  segmentLine(text, singer)?.map((segment) => [segment.part, segment.text]) ?? null;

describe('segments: where the brackets are', () => {
  it('marks matched pairs, ASCII and full-width, brackets included', () => {
    expect(split('go (back) now', 'A')).toEqual([['A', 'go '], ['B', '(back)'], ['A', ' now']]);
    expect(split('推門出去 （我把燈留下來） 回家走不回來', 'A')).toEqual([
      ['A', '推門出去 '],
      ['B', '（我把燈留下來）'],
      ['A', ' 回家走不回來'],
    ]);
    expect(split('a (b） c', 'A')).toEqual([['A', 'a '], ['B', '(b）'], ['A', ' c']]);
  });

  it('gives a bracket at the start or the end its own part', () => {
    expect(split('(yes) go on', 'B')).toEqual([['A', '(yes)'], ['B', ' go on']]);
    expect(split('go on (yes)', 'A')).toEqual([['A', 'go on '], ['B', '(yes)']]);
  });

  it('keeps nested brackets with the outer pair', () => {
    expect(split('a (b (c) d) e', 'A')).toEqual([['A', 'a '], ['B', '(b (c) d)'], ['A', ' e']]);
  });

  it('treats unbalanced and empty brackets as plain text', () => {
    expect(bracketFlags('a (b').includes(true)).toBe(false);
    expect(bracketFlags('a b) c').includes(true)).toBe(false);
    expect(split('a () b', 'A')).toBeNull();
    expect(split('a (  ) b', 'A')).toBeNull();
    expect(split('a ( (b) c', 'A')).toEqual([['A', 'a ( '], ['B', '(b)'], ['A', ' c']]);
  });

  it('returns null for a line with no brackets, and square brackets are not brackets here', () => {
    expect(split('no brackets', 'A')).toBeNull();
    expect(split('a [b] c', 'A')).toBeNull();
  });
});

describe('segments: whose each part is', () => {
  it('gives the plain words to the line singer and the brackets to the other part', () => {
    expect(split('x (y)', 'A')).toEqual([['A', 'x '], ['B', '(y)']]);
    expect(split('x (y)', 'B')).toEqual([['B', 'x '], ['A', '(y)']]);
  });

  it('colours a Both line as both throughout, brackets included', () => {
    expect(split('x (y) z', 'both')).toEqual([['both', 'x (y) z']]);
  });

  it('takes Part A as the lead for a line with no singer', () => {
    expect(split('x (y)', undefined)).toEqual([['A', 'x '], ['B', '(y)']]);
  });

  it('keeps a line wholly in brackets as one part, the second unless it is marked', () => {
    expect(split('(all of it)', undefined)).toEqual([['B', '(all of it)']]);
    expect(split('  （全部）  ', undefined)).toEqual([['B', '  （全部）  ']]);
    expect(split('(all of it)', 'A')).toEqual([['A', '(all of it)']]);
  });

  it('says a line is mixed only when it has two parts in it', () => {
    expect(isMixed(segmentLine('x (y)', 'A'))).toBe(true);
    expect(isMixed(segmentLine('(y)', undefined))).toBe(false);
    expect(isMixed(segmentLine('x (y)', 'both'))).toBe(false);
    expect(isMixed(null)).toBe(false);
  });

  it('reads the part of each timed piece from its first visible character', () => {
    expect(piecePartsOf(['推', '門', ' (我', '好) ', '再'], 'A')).toEqual(['A', 'A', 'B', 'B', 'A']);
  });
});

describe('segments: when they apply', () => {
  it('applies in a duet, or once a part is chosen, and not in a solo song', () => {
    expect(segmentsOn([{ singer: 'A' }, {}], null)).toBe(true);
    expect(segmentsOn([{}, {}], 'B')).toBe(true);
    expect(segmentsOn([{}, {}], null)).toBe(false);
  });
});

const note = (start: number, end: number): ScoreNote => ({ start, end, midi: 60, velocity: 80 });
const run = (count: number, from = 0, each = 1): ScoreNote[] => Array.from({ length: count }, (_, at) => note(from + at * each, from + at * each + each * 0.9));

describe('characters over notes', () => {
  it('cuts Chinese into one unit a character, with punctuation staying beside its neighbour', () => {
    expect(singUnits('推門出去 (我把燈) 走，').map((unit) => unit.text)).toEqual(['推', '門', '出', '去 ', '(我', '把', '燈) ', '走，']);
  });

  it('never loses a character: the pieces joined are the line', () => {
    for (const text of ['推門出去 (我把燈留下來) 回家走不回來', "Keep on (dreaming), hold on!", '“Hi,” she said… ok', 'さよなら 안녕 ABC']) {
      expect(singUnits(text).map((unit) => unit.text).join('')).toBe(text);
    }
  });

  it('cuts Latin words into syllables by vowel groups', () => {
    expect(syllableParts('morning')).toEqual(['mor', 'ning']);
    expect(syllableParts('river')).toEqual(['ri', 'ver']);
    expect(syllableParts('stone')).toEqual(['stone']);
    expect(syllableParts('together')).toEqual(['to', 'get', 'her']);
    expect(syllableParts('hmm')).toEqual(['hmm']);
    expect(singUnits('The morning light').map((unit) => unit.text)).toEqual(['The ', 'mor', 'ning ', 'light']);
  });

  it('gives each unit one note when the counts are equal', () => {
    const notes = run(3);
    expect(spreadUnits(3, notes)).toEqual([
      { start: 0, end: 0.9 },
      { start: 1, end: 1.9 },
      { start: 2, end: 2.9 },
    ]);
  });

  it('gives a unit several notes when notes outnumber units (a held syllable)', () => {
    const spans = spreadUnits(2, run(5));
    expect(spans[0]).toEqual({ start: 0, end: 1.9 });
    expect(spans[1]).toEqual({ start: 2, end: 4.9 });
  });

  it('shares a note between units only when units outnumber notes, splitting its length equally', () => {
    const spans = spreadUnits(4, [note(0, 2), note(4, 6)]);
    expect(spans).toEqual([
      { start: 0, end: 1 },
      { start: 1, end: 2 },
      { start: 4, end: 5 },
      { start: 5, end: 6 },
    ]);
    expect(spreadUnits(2, [])).toEqual([]);
  });
});

describe('timing the characters of a line', () => {
  const song = (seconds: number): number => seconds + 10;

  it('puts the plain words on the own part and the bracketed words on the other part', () => {
    const own = [note(0, 1), note(1, 2), note(4, 5), note(5, 6)];
    const other = [note(2, 3), note(3, 4)];
    const words = timeChars('甲乙 (丙丁) 戊己', own, [other], song) ?? [];
    expect(words.map((word) => word.text)).toEqual(['甲', '乙 ', '(丙', '丁) ', '戊', '己']);
    expect(words.map((word) => word.start)).toEqual([10, 11, 12, 13, 14, 15]);
    expect(words.map((word) => word.end)).toEqual([11, 12, 13, 14, 15, 16]);
  });

  it('shares the own part notes when the other part is silent in the line', () => {
    const words = timeChars('甲 (乙)', run(2), [[]], song) ?? [];
    expect(words.map((word) => word.start)).toEqual([10, 11]);
  });

  it('never lets a word start before the one before it', () => {
    const words = timeChars('甲 (乙) 丙', [note(5, 6), note(6, 7)], [[note(0, 1)]], song) ?? [];
    expect(words.map((word) => word.start)).toEqual([...words.map((word) => word.start)].sort((x, y) => x - y));
  });

  it('is null for a line with nothing to sing, no notes, or too many pieces', () => {
    expect(timeChars('...', run(2), [], song)).toBeNull();
    expect(timeChars('甲', [], [], song)).toBeNull();
    expect(timeChars('甲'.repeat(201), run(5), [], song)).toBeNull();
  });
});

describe('timeFromScore gives the lines their characters', () => {
  const a = [note(0, 1), note(1, 2), note(2, 3), note(4, 5), note(5, 6)];

  it('fills words for every line, left to right, ending at the last note', () => {
    const timing = timeFromScore('甲乙丙\n丁戊', { a, b: [] }, (seconds) => seconds);
    const lines = timing?.lyrics.lines ?? [];
    expect(lines[0]?.words?.map((word) => word.text)).toEqual(['甲', '乙', '丙']);
    expect(lines[0]?.words?.map((word) => word.start)).toEqual([0, 1, 2]);
    expect(lines[0]?.words?.at(-1)?.end).toBe(3);
    expect(lines[1]?.words?.map((word) => word.start)).toEqual([4, 5]);
    expect(timing?.countsOff).toBe(false);
  });

  it('times a bracketed stretch from the other part inside the line', () => {
    const timing = timeFromScore('甲乙 (丙)', { a: [note(0, 1), note(1, 2), note(2, 3)], b: [note(2.5, 3.5)] }, (seconds) => seconds);
    const words = timing?.lyrics.lines[0]?.words ?? [];
    expect(words.map((word) => word.start)).toEqual([0, 1, 2.5]);
    expect(timing?.lyrics.lines[0]?.singer).toBe('A');
  });

  it('lays the bracketed groups over the other part\'s phrases one to one, and the plain words over the lead part\'s', () => {
    const lead = [note(0, 1), note(1, 2), note(3, 4), note(10, 11), note(11, 12), note(13, 14), note(20, 21), note(21, 22), note(22, 23)];
    const echo = [note(2.5, 3.5), note(12.5, 13.5)];
    const timing = timeFromScore('甲乙 (丙) 丁\n戊己 (庚) 辛\n壬癸', { a: lead, b: echo }, (seconds) => seconds);
    const lines = timing?.lyrics.lines ?? [];
    expect(lines.map((line) => line.singer)).toEqual(['A', 'A', 'A']);
    expect(lines[0]?.words?.map((word) => [word.text.trim(), word.start])).toEqual([['甲', 0], ['乙', 1], ['(丙)', 2.5], ['丁', 3]]);
    expect(lines[1]?.words?.map((word) => word.start)).toEqual([10, 11, 12.5, 13]);
    expect(lines[0]?.start).toBe(0);
    expect(timing?.report).toContain('Singer 2: 2 lines over 2 phrases');
  });

  it('says when the counts of lines and phrases disagree badly', () => {
    expect(countsDisagree(10, 10)).toBe(false);
    expect(countsDisagree(10, 9)).toBe(false);
    expect(countsDisagree(31, 25)).toBe(true);
    expect(countsDisagree(10, 5)).toBe(true);
    expect(countsDisagree(3, 12)).toBe(true);
    const timing = timeFromScore('a\nb\nc\nd\ne\nf\ng\nh', { a: [note(0, 1), note(5, 6)], b: [] }, (seconds) => seconds);
    expect(timing?.countsOff).toBe(true);
  });
});

describe('the fill of a word that knows its end', () => {
  const line: TimedLine = {
    text: '甲乙',
    section: 0,
    start: 0,
    end: 6,
    auto: 0,
    sure: true,
    words: [
      { text: '甲', start: 0, end: 1 },
      { text: '乙', start: 4, end: 5 },
    ],
  };

  it('fills over its own note and holds, instead of stretching to the next word', () => {
    expect(wordFills(line, 0.5)).toEqual([0.5, 0]);
    expect(wordFills(line, 2)).toEqual([1, 0]);
    expect(wordFills(line, 4.5)).toEqual([1, 0.5]);
    expect(wordFills(line, 9)).toEqual([1, 1]);
  });

  it('lights a whole word at its start when motion is reduced', () => {
    expect(wordFills(line, 0.01, false)).toEqual([1, 0]);
  });

  it('is kept with the song and read back, and an old two-part word still reads', () => {
    const lyrics: SongLyrics = { text: '甲乙', method: 'score', lines: [line] };
    const stored = encodeLyrics(lyrics);
    expect(stored.lines[0]?.w).toEqual([['甲', 0, 1], ['乙', 4, 5]]);
    expect(decodeLyrics(JSON.parse(JSON.stringify(stored)))?.lines[0]?.words).toEqual(line.words);
    const old = { ...stored, lines: [{ ...stored.lines[0], w: [['甲', 0], ['乙', 4]] }] };
    expect(decodeLyrics(old)?.lines[0]?.words).toEqual([{ text: '甲', start: 0 }, { text: '乙', start: 4 }]);
  });
});

describe('what a score does by itself', () => {
  const base: AutoState = { hasLead: true, mapped: false, fitTried: false, fitting: false, wantFit: false, pending: false, plainText: false };

  it('imports first, then the lyrics are pasted: fit at once, time when the text comes', () => {
    expect(autoStep({ ...base, wantFit: true, pending: true })).toBe('fit');
    expect(autoStep({ ...base, wantFit: true, fitting: true })).toBe('idle');
    expect(autoStep({ ...base, mapped: true })).toBe('idle');
    expect(autoStep({ ...base, mapped: true, pending: true, plainText: true })).toBe('time');
  });

  it('pastes first, then imports: one fit, then the timing', () => {
    expect(autoStep({ ...base, wantFit: true, pending: true, plainText: true })).toBe('fit');
    expect(autoStep({ ...base, mapped: true, wantFit: false, pending: true, plainText: true })).toBe('time');
  });

  it('times again when the match or the parts change, and not for timestamped text', () => {
    expect(autoStep({ ...base, mapped: true, pending: true, plainText: true })).toBe('time');
    expect(autoStep({ ...base, mapped: true, pending: true, plainText: false })).toBe('idle');
  });

  it('does nothing without a singing part, and does not try a fit twice', () => {
    expect(autoStep({ ...base, hasLead: false, wantFit: true })).toBe('idle');
    expect(autoStep({ ...base, wantFit: true, fitTried: true })).toBe('idle');
    expect(autoStep({ ...base, pending: true, plainText: true })).toBe('fit');
  });

  it('opens Adjust only for a poor fit or lines that do not match the phrases', () => {
    expect(adjustNeeded('poor', false)).toBe(true);
    expect(adjustNeeded('good', true)).toBe(true);
    expect(adjustNeeded('good', false)).toBe(false);
    expect(adjustNeeded('check', false)).toBe(false);
    expect(adjustNeeded(null, false)).toBe(false);
  });
});
