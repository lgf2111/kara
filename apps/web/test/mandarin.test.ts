import { describe, expect, it } from 'vitest';

import type { Emissions } from '../src/lyrics/ctc.ts';
import { alignMandarin, classesOf, compactRows, planMandarin } from '../src/lyrics/mandarin.ts';
import { TRADITIONAL, SIMPLIFIED } from '../src/lyrics/simplified.ts';
import { hanShare, lyricsLanguage, parseLyrics } from '../src/lyrics/text.ts';
import { timeLines } from '../src/lyrics/timeline.ts';

/** A small made-up model: the blank, an unknown marker, five characters and an end marker. */
const TOKENS = ['<blank>', '<unk>', '我', '们', '一', '起', '走', '<sos/eos>'];

/** Made-up scores over TOKENS: every frame is sure of one class, '-' for the blank. */
function scoresOf(frames: string): Float32Array {
  const logp = new Float32Array(frames.length * TOKENS.length).fill(Math.log(0.001));
  [...frames].forEach((character, frame) => {
    const id = character === '-' ? 0 : TOKENS.indexOf(character);
    logp[frame * TOKENS.length + id] = Math.log(0.97);
  });
  return logp;
}

describe('which model the lyrics call for', () => {
  it('reads the share of Chinese characters, and picks a language', () => {
    expect(hanShare(parseLyrics('我们一起走'))).toBe(1);
    expect(hanShare(parseLyrics('我们 ab'))).toBe(0.5);
    expect(hanShare(parseLyrics('かな'))).toBe(0);
    expect(lyricsLanguage(parseLyrics('Hello there'))).toBe('english');
    expect(lyricsLanguage(parseLyrics('我們一起走\n(一起)走'))).toBe('mandarin');
    expect(lyricsLanguage(parseLyrics('我们 sing it'))).toBeNull();
    expect(lyricsLanguage(parseLyrics('ありがとう'))).toBeNull();
  });
});

describe('the folding table', () => {
  it('lines up one simplified character for each traditional one', () => {
    expect([...TRADITIONAL]).toHaveLength([...SIMPLIFIED].length);
    expect(TRADITIONAL.indexOf('們')).toBeGreaterThanOrEqual(0);
    expect([...SIMPLIFIED][[...TRADITIONAL].indexOf('們')]).toBe('们');
  });
});

describe('spelling Chinese lines', () => {
  const classes = classesOf(TOKENS);

  it('takes one-character tokens only, never the blank', () => {
    expect([...classes.keys()]).toEqual(['我', '们', '一', '起', '走']);
  });

  it('gives each sung character a symbol, folding traditional forms, and keeps the rest with a neighbour', () => {
    const plan = planMandarin(parseLyrics('我們一起，走!\n一 ok'), classes);
    expect([...plan.keep]).toEqual([2, 3, 4, 5, 6].map((id) => id));
    expect(plan.units[0]?.map((unit) => unit.text)).toEqual(['我', '們', '一', '起，', '走!']);
    expect(plan.units[0]?.every((unit) => unit.symbol >= 0)).toBe(true);
    // The syllable of "ok" is sung but is not one of the model's characters.
    expect(plan.units[1]?.map((unit) => unit.symbol >= 0)).toEqual([true, false]);
    expect([...plan.spelling.owner]).toEqual([-1, 0, 0, 0, 0, 0, -1, 1, -1]);
  });

  it('has nothing to place when no character is known', () => {
    const plan = planMandarin(parseLyrics('龘龘'), classes);
    expect(plan.keep).toHaveLength(0);
    expect(alignMandarin({ logp: new Float32Array(30), frames: 10, classes: 2, frameSeconds: 0.02 }, plan, 1)).toBeNull();
  });
});

describe('cutting scores down to the characters in use', () => {
  it('keeps the blank, the chosen characters, and the best of the rest', () => {
    const scores = Float32Array.from([-0.1, -5, -3, -2, -4, -4, -4, -0.5]);
    const rows = compactRows(scores, TOKENS.length, Int32Array.from([3, 2]));
    // Blank, 们, 我, then the best class that is not the blank: <sos/eos>.
    expect([...rows]).toEqual([-0.1, -2, -3, -0.5].map((value) => Math.fround(value)));
  });
});

describe('aligning Chinese lines', () => {
  const classes = classesOf(TOKENS);
  const lines = parseLyrics('我们一起\n走');
  const plan = planMandarin(lines, classes);
  /** The made-up singing, cut down as the worker does it. */
  const emissionsOf = (frames: string): Emissions => ({
    logp: compactRows(scoresOf(frames), TOKENS.length, plan.keep),
    frames: frames.length,
    classes: plan.keep.length + 2,
    frameSeconds: 0.02,
  });

  it('finds each line, and where each of its characters starts', () => {
    const aligned = alignMandarin(emissionsOf('--我-们--一-起-----走--'), plan, lines.length);
    expect(aligned?.map((line) => Math.round(line.start * 50))).toEqual([2, 15]);
    expect(aligned?.[0]?.units?.map((unit) => [unit.text, Math.round(unit.start * 50)])).toEqual([
      ['我', 2],
      ['们', 4],
      ['一', 7],
      ['起', 9],
    ]);
    expect(aligned?.[1]?.units?.map((unit) => unit.text)).toEqual(['走']);
  });

  it('keeps a line lit until its last character has been sung, even when the model barely heard it', () => {
    const frames = '--我-们--一-起-----';
    const logp = scoresOf(frames);
    // The last character is faint: 0.05 is under what counts as heard.
    logp[9 * TOKENS.length + TOKENS.indexOf('起')] = Math.log(0.05);
    logp[9 * TOKENS.length] = Math.log(0.9);
    const one = parseLyrics('我们一起');
    const own = planMandarin(one, classes);
    const aligned = alignMandarin(
      { logp: compactRows(logp, TOKENS.length, own.keep), frames: frames.length, classes: own.keep.length + 2, frameSeconds: 0.02 },
      own,
      1,
    );
    const line = aligned?.[0];
    expect(line?.units?.at(-1)?.start).toBeCloseTo(0.18);
    expect(line?.end ?? 0).toBeGreaterThanOrEqual(0.18 + 0.2);
  });

  it('spreads a piece the model has no class for between the ones around it', () => {
    const text = parseLyrics('我 ok 们');
    const own = planMandarin(text, classes);
    const frames = '--我------们--';
    const aligned = alignMandarin(
      {
        logp: compactRows(scoresOf(frames), TOKENS.length, own.keep),
        frames: frames.length,
        classes: own.keep.length + 2,
        frameSeconds: 0.02,
      },
      own,
      1,
    );
    const starts = aligned?.[0]?.units?.map((unit) => Math.round(unit.start * 50));
    expect(starts?.[0]).toBe(2);
    expect(starts?.at(-1)).toBe(9);
    expect(starts?.[1]).toBeGreaterThan(2);
    expect(starts?.[1]).toBeLessThan(9);
  });

  it('becomes the words of the line, so the characters fill as they are sung', () => {
    const aligned = alignMandarin(emissionsOf('--我-们--一-起-----走--'), plan, lines.length);
    const timed = timeLines(lines, aligned, [], [], 5);
    expect(timed[0]?.words?.map((word) => word.text).join('')).toBe('我们一起');
    expect(timed[0]?.words?.map((word) => word.start)).toEqual([0.04, 0.08, 0.14, 0.18]);
    expect(timed[1]?.words).toHaveLength(1);
  });

  it('never marks a line placed by characters not sure, however faint the model was', () => {
    const aligned = alignMandarin(emissionsOf('--我-们--一-起-----走--'), plan, lines.length)?.map((line) => ({
      ...line,
      confidence: 0,
    }));
    const timed = timeLines(lines, aligned ?? null, [], [{ start: 0, end: 0.5 }], 5);
    expect(timed.every((line) => line.sure)).toBe(true);
  });

  it('puts no words on a line that was not placed', () => {
    const timed = timeLines(parseLyrics('我们'), null, [{ start: 0, end: 1 }], [], 5);
    expect(timed[0]?.words).toBeUndefined();
  });
});
