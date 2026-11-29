import { describe, expect, it } from 'vitest';

import { duetGuide, duetMixFor } from '../src/score/duet-guide.ts';
import type { SongScore } from '../src/score/store.ts';

// An invented two-part score: part A low, part B high, then both together.
const SCORE: SongScore = {
  name: 'two parts.mid',
  duration: 10,
  tracks: [
    { index: 0, name: 'Low', drums: false, notes: [{ start: 0, end: 1, midi: 55, velocity: 80 }, { start: 4, end: 5, midi: 57, velocity: 80 }] },
    { index: 1, name: 'High', drums: false, notes: [{ start: 2, end: 3, midi: 64, velocity: 80 }, { start: 4, end: 5, midi: 126, velocity: 80 }] },
  ],
  a: 0,
  b: 1,
  names: 'ab',
  map: { score: [0, 10], song: [-0.5, 9.5] },
  shift: 0,
  fit: { level: 'good', rate: 1, transpose: 2, weak: [] },
};

describe('duet guide', () => {
  it('sends both parts on the song clock, in the recording key, inside MIDI range', () => {
    expect(duetGuide(SCORE)).toEqual([
      { voice: 1, start: 0, end: 0.5, midi: 57 },
      { voice: 1, start: 3.5, end: 4.5, midi: 59 },
      { voice: 2, start: 1.5, end: 2.5, midi: 66 },
      { voice: 2, start: 3.5, end: 4.5, midi: 127 },
    ]);
  });

  it('sends nothing until both parts are chosen and placed on the song', () => {
    expect(duetGuide({ ...SCORE, map: null })).toBeNull();
    expect(duetGuide({ ...SCORE, b: null })).toBeNull();
  });

  it('silences the person’s own part and sets the other as chosen', () => {
    expect(duetMixFor({ mine: 'A', other: 'quieter' })).toEqual({ levels: [1, 0.25], muted: [true, false], soloed: [false, false] });
    expect(duetMixFor({ mine: 'B', other: 'off' })).toEqual({ levels: [0, 1], muted: [false, true], soloed: [false, false] });
    expect(duetMixFor({ mine: null, other: 'on' }).muted).toEqual([false, false]);
  });
});
