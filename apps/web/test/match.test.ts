import { describe, expect, it } from 'vitest';

import { guessParts } from '../src/score/parts.ts';
import { matchPhrases } from '../src/score/match.ts';
import { groupPhrases } from '../src/score/phrases.ts';
import { parseMidi, type ScoreNote } from '../src/score/smf.ts';
import { timeFromScore } from '../src/score/timing.ts';
import { melody, midiFile } from './midi-builder.ts';

/** Ticks in a second at 480 per quarter note and the default 120 beats a minute. */
const TICKS = 960;
const NOTE = 0.25;
const POOL = '雲潮沙燈舟岸霧帆星河風月';

/** `count` notes of a quarter second each, one after the other, from `start` seconds. */
const run = (start: number, count: number): (readonly [number, number, number])[] =>
  Array.from({ length: count }, (_, at): readonly [number, number, number] => [Math.round((start + at * NOTE) * TICKS), Math.round(NOTE * TICKS), 60 + (at % 5)]);

/** A score of two singers, Tenor then Soprano, read back the way the studio reads a file. */
function score(tenor: readonly (readonly [number, number])[], soprano: readonly (readonly [number, number])[]): { a: readonly ScoreNote[]; b: readonly ScoreNote[] } {
  const bytes = midiFile(1, 480, [
    melody('Tenor', 0, tenor.flatMap(([start, count]) => run(start, count))),
    melody('Soprano', 1, soprano.flatMap(([start, count]) => run(start, count))),
  ]);
  const read = parseMidi(bytes);
  const parts = guessParts(read.tracks);
  return { a: read.tracks[parts.a ?? 0]?.notes ?? [], b: read.tracks[parts.b ?? 1]?.notes ?? [] };
}

const chars = (seed: number, count: number): string => Array.from({ length: count }, (_, at) => POOL[(seed * 5 + at) % POOL.length]).join('');

describe('lyric lines matched to phrases by size', () => {
  type Piece =
    | { readonly one: number }
    | { readonly pair: readonly [number, number] }
    | { readonly span: readonly [number, number] };
  const plan: readonly Piece[] = [
    { one: 9 }, { one: 8 }, { span: [6, 7] }, { pair: [6, 7] }, { one: 10 }, { pair: [7, 6] }, { one: 9 }, { pair: [6, 6] },
    { one: 8 }, { span: [7, 8] }, { pair: [7, 7] }, { one: 9 }, { pair: [6, 8] }, { one: 10 }, { pair: [8, 6] }, { one: 9 },
    { one: 8 }, { pair: [7, 9] }, { one: 9 }, { one: 10 }, { one: 8 }, { one: 9 }, { pair: [6, 7] },
  ];

  /** The 31 lines of the plan, who sings what and when, built from the plan alone. */
  function build(): { text: string; tenor: [number, number][]; soprano: [number, number][]; starts: number[]; echoes: (number | undefined)[] } {
    /** Where each line's own notes end. */
    const ends: number[] = [];
    const sizes: number[] = [];
    plan.forEach((piece) => {
      sizes.push(...('one' in piece ? [piece.one] : 'pair' in piece ? piece.pair : [piece.span[0] + piece.span[1]]));
    });
    const tenor: [number, number][] = [];
    const starts: number[] = [];
    let clock = 10;
    plan.forEach((piece) => {
      if ('one' in piece) {
        tenor.push([clock, piece.one]);
        starts.push(clock);
        ends.push(clock + piece.one * NOTE);
        clock += piece.one * NOTE + 1;
      } else if ('pair' in piece) {
        const [first, second] = piece.pair;
        tenor.push([clock, first + second]);
        starts.push(clock, clock + first * NOTE);
        ends.push(clock + first * NOTE, clock + (first + second) * NOTE);
        clock += (first + second) * NOTE + 1;
      } else {
        const [first, second] = piece.span;
        tenor.push([clock, first], [clock + first * NOTE + 1, second]);
        starts.push(clock);
        ends.push(clock + (first + second) * NOTE + 1);
        clock += (first + second) * NOTE + 2;
      }
    });
    expect(sizes).toHaveLength(31);
    // The other singer answers 20 of the lines, just after the line's own words.
    // She also hums for nine notes as the third line ends, which no line of the lyrics has.
    const soprano: [number, number][] = [[(ends[2] ?? 0) - 2.3, 9]];
    const echoes: (number | undefined)[] = [];
    const lines = sizes.map((size, at) => {
      const plain = chars(at, size);
      if (at % 3 === 2 || at === 30) {
        echoes.push(undefined);
        return plain;
      }
      const echo = at % 3 === 0 ? 3 : 2;
      const begins = (ends[at] ?? 0) + 0.3;
      soprano.push([begins, echo]);
      echoes.push(begins);
      return `${plain} (${chars(at + 40, echo)})`;
    });
    return { text: lines.join('\n'), tenor, soprano: soprano.sort((x, y) => x[0] - y[0]), starts, echoes };
  }

  it('puts every one of 31 lines on its own notes: some share a phrase, some span two, 20 are answered, and one hum has no line', () => {
    const made = build();
    const { a, b } = score(made.tenor, made.soprano);
    expect(groupPhrases(a)).toHaveLength(25);
    expect(groupPhrases(b)).toHaveLength(21);
    const timing = timeFromScore(made.text, { a, b }, (seconds) => seconds, 'mf');
    const lines = timing?.lyrics.lines ?? [];
    expect(timing?.report).toContain('Singer 1: 31 lines over 25 phrases. Singer 2: 20 lines over 21 phrases.');
    expect(lines).toHaveLength(31);
    lines.forEach((line, at) => {
      expect(line.start).toBeCloseTo(made.starts[at] ?? -1, 2);
      expect(line.words?.[0]?.start).toBeCloseTo(made.starts[at] ?? -1, 2);
      const echo = made.echoes[at];
      if (echo !== undefined) {
        const word = line.words?.find((each) => each.text.includes('('));
        expect([at, word?.start]).toEqual([at, expect.closeTo(echo, 2)]);
      }
    });
  });

  it('does not let a phrase of the other part that comes first be matched into a line', () => {
    // The female hums for nine notes before the male line begins; her one word comes after it.
    const { a, b } = score(
      [[10, 4], [43.4, 9]],
      [[39.3, 9], [51, 3]],
    );
    const timing = timeFromScore(`${chars(1, 4)}\n${chars(2, 9)} (${chars(3, 3)})`, { a, b }, (seconds) => seconds, 'mf');
    const second = timing?.lyrics.lines[1];
    expect(second?.start).toBeCloseTo(43.4, 2);
    expect(second?.words?.find((word) => word.text.includes('('))?.start).toBeCloseTo(51, 2);
  });
});

describe('matchPhrases', () => {
  const notesFor = (spans: readonly (readonly [number, number])[]): ScoreNote[] =>
    spans.flatMap(([start, count]) =>
      Array.from({ length: count }, (_, at) => ({ start: start + at * NOTE, end: start + (at + 0.9) * NOTE, midi: 60, velocity: 80 })),
    );
  const cover = (texts: readonly string[], spans: readonly (readonly [number, number])[]): number[][] => {
    const notes = notesFor(spans);
    return matchPhrases(
      texts.map((text) => ({ text })),
      notes,
      groupPhrases(notes),
    ).map((each) => [each.from, each.to]);
  };

  it('leaves out a short phrase that no line is sung in', () => {
    // Eight, then a six-note ad-lib, then eight more.
    expect(cover([chars(1, 8), chars(2, 8)], [[0, 8], [10, 6], [20, 8]])).toEqual([[0, 8], [14, 22]]);
  });

  it('spans phrases for a long line and splits one for two short lines, in order', () => {
    expect(cover([chars(1, 12), chars(2, 5), chars(3, 4)], [[0, 5], [10, 7], [20, 9]])).toEqual([[0, 12], [12, 17], [17, 21]]);
  });

  it('covers nothing when there is nothing, and always gives each line a cover', () => {
    expect(cover([], [[0, 4]])).toEqual([]);
    const covers = cover(['a', 'b', 'c'], [[0, 1]]);
    expect(covers).toHaveLength(3);
    covers.forEach((each) => expect(each[1]).toBeGreaterThan(each[0] ?? 0));
  });
});
