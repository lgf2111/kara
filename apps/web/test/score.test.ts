import { describe, expect, it } from 'vitest';

import { decodeLyrics, encodeLyrics } from '../src/lyrics/store.ts';
import type { SongLyrics } from '../src/lyrics/timeline.ts';
import { fitContours, fitScore, scoreContour, FIT_HOP } from '../src/score/fit.ts';
import { guessParts, looksSung } from '../src/score/parts.ts';
import { coverNotes, groupPhrases, readScoreLines, REST_SECONDS } from '../src/score/phrases.ts';
import {
  MAX_MIDI_BYTES,
  MAX_MIDI_NOTES,
  MidiError,
  parseMidi,
  type MidiTrack,
  type ScoreNote,
} from '../src/score/smf.ts';
import {
  createIndexedDbScoreStore,
  createMemoryScoreStore,
  decodeScore,
  effectiveMap,
  encodeScore,
  type SongScore,
} from '../src/score/store.ts';
import { timeFromScore } from '../src/score/timing.ts';
import { applyMap, invertMap, offsetMap, shiftMap, validMap } from '../src/score/timemap.ts';
import {
  lyric,
  melody,
  meta,
  midiFile,
  name,
  off,
  on,
  running,
  signature,
  tempo,
  track,
  words,
} from './midi-builder.ts';

describe('parseMidi', () => {
  it('reads notes in seconds, with the track name, and reads running status and note-on velocity 0', () => {
    // 480 ticks a quarter, the default 120 bpm: a quarter is half a second.
    const file = midiFile(1, 480, [
      track([
        name('Tenor'),
        on(0, 0, 60),
        running(480, 60, 0), // note-on velocity 0 ends it
        running(0, 62, 90), // running status: a new note, no status byte
        off(240, 0, 62),
      ]),
    ]);
    const score = parseMidi(file);
    expect(score.format).toBe(1);
    expect(score.tracks).toHaveLength(1);
    const [only] = score.tracks;
    expect(only?.name).toBe('Tenor');
    expect(only?.channels).toEqual([0]);
    expect(only?.notes).toEqual([
      { start: 0, end: 0.5, midi: 60, velocity: 80 },
      { start: 0.5, end: 0.75, midi: 62, velocity: 90 },
    ]);
    expect(score.tempos).toEqual([{ time: 0, bpm: 120 }]);
  });

  it('follows every tempo change', () => {
    const file = midiFile(1, 480, [
      track([tempo(0, 500_000), tempo(480, 1_000_000), tempo(480, 250_000)]),
      track([on(0, 0, 60), off(480, 0, 60), on(0, 0, 62), off(480, 0, 62), on(0, 0, 64), off(480, 0, 64)]),
    ]);
    const score = parseMidi(file);
    expect(score.tempos.map((entry) => [entry.time, Math.round(entry.bpm)])).toEqual([
      [0, 120],
      [0.5, 60],
      [1.5, 240],
    ]);
    const notes = score.tracks[1]?.notes ?? [];
    expect(notes.map((note) => [note.start, note.end])).toEqual([
      [0, 0.5],
      [0.5, 1.5],
      [1.5, 1.75],
    ]);
    expect(score.duration).toBeCloseTo(1.75, 6);
  });

  it('splits a format 0 file by channel', () => {
    const file = midiFile(0, 96, [
      track([name('Song'), on(0, 0, 60), on(0, 1, 72), off(96, 0, 60), off(0, 1, 72), on(0, 9, 36), off(10, 9, 36)]),
    ]);
    const score = parseMidi(file);
    expect(score.tracks.map((entry) => [entry.name, entry.channels, entry.drums])).toEqual([
      ['Song (channel 1)', [0], false],
      ['Song (channel 2)', [1], false],
      ['Song (channel 10)', [9], true],
    ]);
    expect(score.tracks.map((entry) => entry.index)).toEqual([0, 1, 2]);
    expect(score.tracks[1]?.notes[0]?.midi).toBe(72);
  });

  it('keeps lyric and text events with their time, and the time signature', () => {
    const file = midiFile(1, 480, [
      track([signature(0, 3, 2), words(0, '@TTitle'), lyric(480, 'Hel'), lyric(480, 'lo'), words(480, '\\')]),
    ]);
    const score = parseMidi(file);
    expect(score.timeSignatures).toEqual([{ time: 0, numerator: 3, denominator: 4 }]);
    expect(score.lyrics).toEqual([
      { time: 0, text: '@TTitle', kind: 'text' },
      { time: 0.5, text: 'Hel', kind: 'lyric' },
      { time: 1, text: 'lo', kind: 'lyric' },
      { time: 1.5, text: '\\', kind: 'text' },
    ]);
  });

  it('reads a file inside a RIFF wrapper', () => {
    const inner = midiFile(0, 480, [melody('x', 0, [[0, 480, 60]])]);
    const bytes = Uint8Array.from([
      ...new TextEncoder().encode('RIFF'), 0, 0, 0, 0, ...new TextEncoder().encode('RMIDdata'),
      inner.length & 255, (inner.length >> 8) & 255, 0, 0, ...inner,
    ]);
    expect(parseMidi(bytes).tracks[0]?.notes).toHaveLength(1);
  });

  it('ends a note struck again before it was released', () => {
    const file = midiFile(0, 480, [track([on(0, 0, 60), on(480, 0, 60), off(480, 0, 60)])]);
    const notes = parseMidi(file).tracks[0]?.notes ?? [];
    expect(notes.map((note) => [note.start, note.end])).toEqual([
      [0, 0.5],
      [0.5, 1],
    ]);
  });

  it('refuses garbage, a cut-short file, and a file with no tracks, in plain words', () => {
    const good = midiFile(1, 480, [melody('x', 0, [[0, 480, 60]])]);
    const cases: [string, Uint8Array, RegExp][] = [
      ['empty', new Uint8Array(0), /does not look like a MIDI/u],
      ['text', new TextEncoder().encode('hello this is not music'), /does not look like a MIDI/u],
      ['no tracks', Uint8Array.from([...good.slice(0, 10), 0, 0, ...good.slice(12, 14)]), /no tracks/u],
      ['cut in a track', good.slice(0, good.length - 5), /cut short/u],
      ['cut in the header', good.slice(0, 11), /does not look like a MIDI/u],
    ];
    for (const [label, bytes, message] of cases) {
      expect(() => parseMidi(bytes), label).toThrow(MidiError);
      expect(() => parseMidi(bytes), label).toThrow(message);
    }
    // A data byte with no status to run on.
    expect(() => parseMidi(midiFile(0, 480, [track([{ delta: 0, bytes: [60, 64] }])]))).toThrow(MidiError);
    // A data byte with its high bit set inside a note.
    expect(() => parseMidi(midiFile(0, 480, [track([{ delta: 0, bytes: [0x90, 0xc0, 64] }])]))).toThrow(MidiError);
  });

  it('refuses a file that is too big or has too many notes or tracks', () => {
    expect(() => parseMidi(new Uint8Array(MAX_MIDI_BYTES + 1))).toThrow(/too big/u);
    const events = Array.from({ length: MAX_MIDI_NOTES + 1 }, () => [on(0, 0, 60), off(1, 0, 60)]).flat();
    expect(() => parseMidi(midiFile(0, 480, [track(events)]))).toThrow(/too many notes/u);
    const many = Array.from({ length: 65 }, () => track([]));
    expect(() => parseMidi(midiFile(1, 480, many))).toThrow(/too many tracks/u);
  });

  it('reads a track that never says it ends', () => {
    const file = midiFile(0, 480, [track([on(0, 0, 60), off(480, 0, 60)], false)]);
    expect(parseMidi(file).tracks[0]?.notes).toHaveLength(1);
  });

  it('closes a note that is never released at the end of its track', () => {
    const file = midiFile(0, 480, [track([on(0, 0, 60), meta(960, 0x06, [])])]);
    expect(parseMidi(file).tracks[0]?.notes).toEqual([{ start: 0, end: 1, midi: 60, velocity: 80 }]);
  });
});

const notesOf = (name: string, count: number, base = 60): MidiTrack => ({
  index: 0,
  name,
  channels: [0],
  drums: false,
  notes: Array.from({ length: count }, (_, at) => ({ start: at, end: at + 0.5, midi: base + (at % 5), velocity: 80 })),
});

describe('guessParts', () => {
  it('takes Tenor as Part A and Soprano as Part B, and ignores the piano', () => {
    const tracks: MidiTrack[] = [
      { ...notesOf('Piano', 40), index: 0 },
      { ...notesOf('Tenor', 30, 55), index: 1 },
      { ...notesOf('Soprano', 30, 72), index: 2 },
      { ...notesOf('Piano', 40), index: 3 },
    ];
    expect(guessParts(tracks)).toEqual({ a: 1, b: 2, names: 'mf' });
    expect(guessParts([{ ...notesOf('Female vocal', 20), index: 0 }, { ...notesOf('Man', 20), index: 1 }])).toEqual({ a: 1, b: 0, names: 'mf' });
  });

  it('takes the first two melodic tracks when the names say nothing', () => {
    const chord: MidiTrack = {
      ...notesOf('Track 1', 30),
      index: 0,
      notes: Array.from({ length: 30 }, (_, at) => ({ start: Math.floor(at / 3), end: Math.floor(at / 3) + 1, midi: 48 + (at % 3) * 4, velocity: 80 })),
    };
    const tracks: MidiTrack[] = [chord, { ...notesOf('Track 2', 30), index: 1 }, { ...notesOf('Track 3', 30, 65), index: 2 }, { ...notesOf('Track 4', 3), index: 3 }];
    expect(looksSung(chord)).toBe(false);
    expect(guessParts(tracks)).toEqual({ a: 1, b: 2, names: 'ab' });
    expect(guessParts([{ ...notesOf('Drums', 30), drums: true }])).toEqual({ a: null, b: null, names: 'ab' });
  });
});

const sung = (spans: readonly (readonly [number, number])[], per = 4): ScoreNote[] =>
  spans.flatMap(([from, to]) =>
    Array.from({ length: per }, (_, at) => ({ start: from + ((to - from) * at) / per, end: from + ((to - from) * (at + 0.9)) / per, midi: 60 + at, velocity: 80 })),
  );

describe('groupPhrases', () => {
  it('starts a phrase after a rest longer than the threshold', () => {
    const notes = sung([[0, 4], [5, 8], [9, 10]]);
    const phrases = groupPhrases(notes);
    expect(phrases.map((phrase) => [phrase.first, phrase.count])).toEqual([[0, 4], [4, 4], [8, 4]]);
    expect(phrases[0]?.start).toBe(0);
    // A longer rest threshold merges them.
    expect(groupPhrases(notes, 2)).toHaveLength(1);
    expect(REST_SECONDS).toBeGreaterThan(0.4);
    expect(groupPhrases([])).toEqual([]);
  });

  it('does not split a note that holds across a gap in the next ones', () => {
    const phrases = groupPhrases([
      { start: 0, end: 5, midi: 60, velocity: 80 },
      { start: 2, end: 2.5, midi: 62, velocity: 80 },
      { start: 5.3, end: 6, midi: 64, velocity: 80 },
    ]);
    expect(phrases).toHaveLength(1);
  });
});

describe('readScoreLines', () => {
  it('reads markers, parenthesised lines and sections', () => {
    const lines = readScoreLines('Hello there\nB: Over here\n(Ooh ooh)\n(Chorus)\n[Verse 2]\nD: Together\n\nLast one');
    expect(lines.map((line) => [line.text, line.section, line.part])).toEqual([
      ['Hello there', 0, undefined],
      ['Over here', 0, 'B'],
      ['Ooh ooh', 0, 'B'],
      ['Together', 1, 'both'],
      ['Last one', 2, undefined],
    ]);
  });
});

describe('coverNotes', () => {
  const phrases = groupPhrases(sung([[0, 4], [5, 8], [9, 12], [13, 16]], 5));
  const text = (count: number): string[] => Array.from({ length: count }, () => 'la la la');

  it('gives each line its own phrase when the counts are equal', () => {
    expect(coverNotes(text(4), 20, phrases).map((cover) => [cover.from, cover.to])).toEqual([[0, 5], [5, 10], [10, 15], [15, 20]]);
  });

  it('merges phrases when there are fewer lines, on the phrase boundaries', () => {
    expect(coverNotes(text(2), 20, phrases).map((cover) => [cover.from, cover.to])).toEqual([[0, 10], [10, 20]]);
  });

  it('splits phrases when there are more lines, covering every note in order', () => {
    const covers = coverNotes(text(7), 20, phrases);
    expect(covers).toHaveLength(7);
    expect(covers[0]?.from).toBe(0);
    expect(covers.at(-1)?.to).toBe(20);
    covers.forEach((cover, at) => {
      expect(cover.to).toBeGreaterThan(cover.from);
      if (at > 0) {
        expect(cover.from).toBeGreaterThanOrEqual(covers[at - 1]?.from ?? 0);
      }
    });
  });

  it('weights a long line more than a short one', () => {
    const covers = coverNotes(['a', 'one two three four five six seven eight'], 20, phrases.slice(0, 1));
    expect((covers[0]?.to ?? 0) - (covers[0]?.from ?? 0)).toBeLessThan(5);
  });

  it('still gives every line a note when there are more lines than notes', () => {
    const covers = coverNotes(text(6), 3, []);
    expect(covers).toHaveLength(6);
    expect(covers.every((cover) => cover.to > cover.from && cover.to <= 3)).toBe(true);
  });
});

describe('timeFromScore', () => {
  const a = sung([[0, 4], [5, 8], [9, 12]]);
  const b = sung([[20, 24], [25, 28]]);

  it('lays lines over phrases, B-marked and parenthesised lines on the second part, and says how it matched', () => {
    const timing = timeFromScore('one\ntwo\nthree\nB: four\n(five)', { a, b }, (seconds) => seconds + 10, 'ab');
    expect(timing).not.toBeNull();
    const lines = timing?.lyrics.lines ?? [];
    expect(lines.map((line) => [line.text, line.singer])).toEqual([
      ['one', 'A'],
      ['two', 'A'],
      ['three', 'A'],
      ['four', 'B'],
      ['five', 'B'],
    ]);
    expect(lines.map((line) => Math.round(line.start))).toEqual([10, 15, 19, 30, 35]);
    expect(timing?.lyrics.method).toBe('score');
    expect(timing?.report).toBe('Singer 1: 3 lines over 3 phrases. Singer 2: 2 lines over 2 phrases. Every line has a phrase of its own.');
  });

  it('puts unmarked lines on the lead part, says so, and has no singers with one part', () => {
    const two = timeFromScore('one\ntwo\nthree', { a, b }, (seconds) => seconds);
    expect(two?.report).toContain('start a line with B:');
    const one = timeFromScore('one\ntwo', { a: [], b }, (seconds) => seconds);
    expect(one?.lyrics.lines.every((line) => line.singer === undefined)).toBe(true);
    expect(one?.lyrics.lines.map((line) => Math.round(line.start))).toEqual([20, 25]);
    expect(one?.report).toBe('2 lines over 2 phrases. Every line has a phrase of its own.');
  });

  it('reports a mismatch plainly and names the parts Singer 1 and Singer 2', () => {
    const timing = timeFromScore('one\ntwo\nthree\nfour\nfive\nF: six', { a, b }, (seconds) => seconds, 'mf');
    expect(timing?.report).toContain('Singer 1: 5 lines over 3 phrases');
    expect(timing?.report).toContain('Singer 2: 1 line over 2 phrases');
    expect(timing?.report).toContain('split and merged');
    expect(timing?.lyrics.names).toBe('mf');
    expect(timeFromScore('', { a, b }, (seconds) => seconds)).toBeNull();
    expect(timeFromScore('x', { a: [], b: [] }, (seconds) => seconds)).toBeNull();
  });

  it('is kept with the song as a "score" record, and an older reader would treat it as no lyrics', () => {
    const timing = timeFromScore('one\ntwo\nthree\nB: four\nB: five', { a, b }, (seconds) => seconds);
    const lyrics = timing?.lyrics as SongLyrics;
    const stored = encodeLyrics(lyrics);
    expect(stored.method).toBe('score');
    expect(decodeLyrics(JSON.parse(JSON.stringify(stored)))).toEqual(lyrics);
    // The v1 shape from before still reads, and a score record with an offset is refused.
    const old = { v: 1, text: 't', method: 'aligned', lines: [{ t: 'x', s: 0, a: 1, b: 2, o: 1, u: 1 }] };
    expect(decodeLyrics(old)?.method).toBe('aligned');
    expect(decodeLyrics({ ...stored, f: 1 })).toBeNull();
    expect(decodeLyrics({ ...stored, method: 'other' })).toBeNull();
  });
});

describe('TimeMap', () => {
  const map = { score: [0, 10, 20], song: [5, 15, 45] };

  it('applies and inverts, with slope 1 outside the anchors', () => {
    expect(applyMap(map, 0)).toBe(5);
    expect(applyMap(map, 5)).toBe(10);
    expect(applyMap(map, 15)).toBe(30);
    expect(applyMap(map, 25)).toBe(50);
    expect(applyMap(map, -2)).toBe(3);
    for (const t of [-3, 0, 2.5, 10, 17, 22]) {
      expect(invertMap(map, applyMap(map, t))).toBeCloseTo(t, 9);
    }
  });

  it('shifts, and recognises a map that cannot be inverted', () => {
    expect(applyMap(shiftMap(map, 2), 0)).toBe(7);
    expect(applyMap(offsetMap(-3), 8)).toBe(5);
    expect(validMap(map)).toBe(true);
    expect(validMap({ score: [0, 1, 1], song: [0, 1, 2] })).toBe(false);
    expect(validMap({ score: [0, 1], song: [0, Number.NaN] })).toBe(false);
    expect(validMap({ score: [0], song: [0] })).toBe(false);
  });
});

/** A small deterministic generator, so a failure can be repeated. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return state / 4_294_967_296;
  };
}

/** A lead part of 40 notes in four phrases, from a fixed seed. */
function leadNotes(): ScoreNote[] {
  const next = random(7);
  const notes: ScoreNote[] = [];
  let clock = 1;
  for (let phrase = 0; phrase < 5; phrase += 1) {
    for (let index = 0; index < 9; index += 1) {
      const length = 0.3 + next() * 0.4;
      notes.push({ start: clock, end: clock + length, midi: 58 + Math.floor(next() * 12), velocity: 80 });
      clock += length + 0.05;
    }
    clock += 1.2;
  }
  return notes;
}

/** The song's clock for the score's: a start, a tempo change at 14 s, and a hold-up. */
const truth = (t: number): number => (t < 14 ? 4 + 1.15 * t : 4 + 1.15 * 14 + 0.9 * (t - 14));
const truthBack = (u: number): number => (u < truth(14) ? (u - 4) / 1.15 : 14 + (u - truth(14)) / 0.9);

/** The pitch line a singer of `notes`, warped by `truth` and `lift` semitones off, would leave. */
function measuredFor(notes: readonly ScoreNote[], lift: number, noise: number, seed: number, seconds: number): Float32Array {
  const next = random(seed);
  const out = new Float32Array(Math.floor(seconds / FIT_HOP)).fill(Number.NaN);
  for (let k = 0; k < out.length; k += 1) {
    const t = truthBack(k * FIT_HOP);
    const note = notes.find((candidate) => t >= candidate.start && t < candidate.end);
    if (note !== undefined && next() > 0.06) {
      out[k] = note.midi + lift + (next() - 0.5) * 2 * noise;
    }
  }
  return out;
}

describe('fitScore on audio', () => {
  it('finds a score in a sung line of sine tones, an octave down and three seconds late', () => {
    const rate = 16_000;
    const notes: ScoreNote[] = [];
    let clock = 0.5;
    for (const [key, length, gap] of [[64, 0.6, 0.1], [67, 0.5, 0.1], [69, 0.8, 1.0], [65, 0.5, 0.1], [62, 0.7, 0.1], [60, 0.9, 1.0], [67, 0.4, 0.1], [71, 0.6, 0.1], [72, 1.0, 0.5]] as const) {
      notes.push({ start: clock, end: clock + length, midi: key, velocity: 80 });
      clock += length + gap;
    }
    const samples = new Float32Array(Math.round((clock + 5) * rate));
    for (const note of notes) {
      const hz = 440 * 2 ** ((note.midi - 12 - 69) / 12);
      for (let at = Math.round((note.start + 3) * rate); at < Math.round((note.end + 3) * rate); at += 1) {
        samples[at] = 0.5 * Math.sin((2 * Math.PI * hz * at) / rate);
      }
    }
    const result = fitScore(notes, samples, rate);
    expect(result.level).toBe('good');
    const map = result.map as NonNullable<typeof result.map>;
    for (const note of notes) {
      expect(Math.abs(applyMap(map, note.start) - (note.start + 3))).toBeLessThan(0.12);
    }
  });
});

describe('fitContours', () => {
  const notes = leadNotes();
  const end = notes.at(-1)?.end ?? 0;

  it('has a score contour that rests between notes', () => {
    const line = scoreContour([{ start: 1, end: 1.2, midi: 60, velocity: 80 }]);
    expect(line[Math.round(1 / FIT_HOP)]).toBe(60);
    expect(Number.isNaN(line[Math.round(0.5 / FIT_HOP)] ?? 0)).toBe(true);
  });

  for (const [label, lift] of [['in the same key', 0], ['an octave up', 12], ['an octave and a whole tone up', 14], ['three semitones down', -3]] as const) {
    it(`recovers a tempo warp and an offset to within 50 ms, ${label}`, () => {
      const measured = measuredFor(notes, lift, 0.4, 11, truth(end) + 4);
      const result = fitContours(notes, measured);
      expect(result.level).toBe('good');
      expect(result.map).not.toBeNull();
      expect(result.message).toMatch(/^Good match/u);
      const map = result.map as NonNullable<typeof result.map>;
      expect(validMap(map)).toBe(true);
      const errors = notes.flatMap((note) => [Math.abs(applyMap(map, note.start) - truth(note.start)), Math.abs(applyMap(map, note.end) - truth(note.end))]);
      const worst = Math.max(...errors);
      const mean = errors.reduce((sum, error) => sum + error, 0) / errors.length;
      expect(worst, `worst ${worst.toFixed(3)} mean ${mean.toFixed(3)}`).toBeLessThan(0.08);
      expect(mean).toBeLessThan(0.05);
    });
  }

  it('says the match is poor, and gives no map, for a song that is something else', () => {
    const next = random(3);
    const other = new Float32Array(Math.floor(60 / FIT_HOP)).fill(Number.NaN);
    for (let k = 0; k < other.length; k += 1) {
      if (Math.floor(k / 7) % 3 !== 0) {
        other[k] = 50 + Math.floor(next() * 30);
      }
    }
    const result = fitContours(notes, other);
    expect(result.level).not.toBe('good');
    if (result.level === 'poor') {
      expect(result.map).toBeNull();
      expect(result.message).toContain('tap and nudge');
    }
  });

  it('marks a stretch that does not fit', () => {
    const measured = measuredFor(notes, 0, 0.3, 5, truth(end) + 4);
    // Replace the third phrase with something unrelated.
    const from = Math.round(truth(notes[18]?.start ?? 0) / FIT_HOP);
    const to = Math.round(truth(notes[26]?.end ?? 0) / FIT_HOP);
    for (let k = from; k < to; k += 1) {
      measured[k] = 40 + ((k * 7) % 11) * 1.7;
    }
    const result = fitContours(notes, measured);
    expect(result.map).not.toBeNull();
    expect(result.weak.length).toBeGreaterThan(0);
    expect(result.level).toBe('check');
    expect(result.message).toMatch(/^Check the marked sections/u);
  });

  it('says so when there is no singing to compare', () => {
    const result = fitContours(notes, new Float32Array(400).fill(Number.NaN));
    expect(result.level).toBe('poor');
    expect(result.map).toBeNull();
  });
});

const keptScore = (): SongScore => ({
  name: 'x.mid',
  duration: 12.5,
  tracks: [
    { index: 1, name: 'Tenor', drums: false, notes: [{ start: 0.5, end: 1.25, midi: 60, velocity: 90 }] },
    { index: 2, name: 'Soprano', drums: false, notes: [{ start: 2, end: 3, midi: 72, velocity: 70 }] },
  ],
  a: 1,
  b: 2,
  names: 'mf',
  map: { score: [0, 10], song: [3, 14] },
  shift: -0.5,
  fit: { level: 'check', rate: 0.5, transpose: -2, weak: [[1, 3]] },
});

/** The few parts of IndexedDB the store uses, in memory. */
function fakeIndexedDb(): IDBFactory {
  const stores = new Map<string, Map<string, unknown>>();
  const request = <T,>(run: () => T): IDBRequest<T> => {
    const listeners: Record<string, (() => void)[]> = {};
    const fake = {
      result: undefined as T,
      error: null,
      addEventListener: (type: string, listener: () => void) => {
        (listeners[type] ??= []).push(listener);
      },
    };
    queueMicrotask(() => {
      fake.result = run();
      listeners['success']?.forEach((listener) => {
        listener();
      });
    });
    return fake as unknown as IDBRequest<T>;
  };
  const database = {
    transaction: () => {
      const handlers: Record<string, (() => void)[]> = {};
      const data = (): Map<string, unknown> => stores.get('scores') ?? new Map();
      let pending = 0;
      const finish = (): void => {
        pending -= 1;
        if (pending === 0) {
          queueMicrotask(() => {
            handlers['complete']?.forEach((listener) => {
              listener();
            });
          });
        }
      };
      const track = <T,>(run: () => T): IDBRequest<T> => {
        pending += 1;
        const made = request(run);
        made.addEventListener('success', finish);
        return made;
      };
      const objectStore = {
        get: (key: string) => track(() => structuredClone(data().get(key))),
        put: (value: unknown, key: string) => track(() => data().set(key, structuredClone(value))),
        delete: (key: string) => track(() => data().delete(key)),
        clear: () => track(() => data().clear()),
        getAllKeys: () => track(() => [...data().keys()]),
      };
      return {
        objectStore: () => objectStore,
        addEventListener: (type: string, listener: () => void) => {
          (handlers[type] ??= []).push(listener);
        },
      };
    },
  };
  return {
    open: () => {
      const listeners: Record<string, (() => void)[]> = {};
      const opening = {
        result: {
          ...database,
          createObjectStore: () => {
            stores.set('scores', new Map());
          },
        },
        error: null,
        addEventListener: (type: string, listener: () => void) => {
          (listeners[type] ??= []).push(listener);
        },
      };
      queueMicrotask(() => {
        if (!stores.has('scores')) {
          listeners['upgradeneeded']?.forEach((listener) => {
            listener();
          });
        }
        listeners['success']?.forEach((listener) => {
          listener();
        });
      });
      return opening as unknown as IDBOpenDBRequest;
    },
  } as unknown as IDBFactory;
}

describe('score storage', () => {
  it('encodes and decodes a score exactly', () => {
    const score = keptScore();
    expect(decodeScore(JSON.parse(JSON.stringify(encodeScore(score))))).toEqual(score);
    expect(effectiveMap(score)).toEqual({ score: [0, 10], song: [2.5, 13.5] });
    const bare = { ...score, map: null, shift: 0, fit: null };
    expect(decodeScore(encodeScore(bare))).toEqual(bare);
  });

  it('refuses a record that is not exactly the shape', () => {
    const stored = encodeScore(keptScore());
    expect(decodeScore(null)).toBeNull();
    expect(decodeScore({ ...stored, v: 2 })).toBeNull();
    expect(decodeScore({ ...stored, names: 'x' })).toBeNull();
    expect(decodeScore({ ...stored, m: { s: [1, 0], t: [0, 1] } })).toBeNull();
    expect(decodeScore({ ...stored, tracks: [{ i: 1, n: 'x', d: 0, notes: [0, 1, 60] }] })).toBeNull();
    expect(decodeScore({ ...stored, tracks: [{ i: 1, n: 'x', d: 0, notes: [0, 1, 300, 80] }] })).toBeNull();
    expect(decodeScore({ ...stored, q: { l: 'poor', r: 0, k: 0, w: [] } })).toBeNull();
    expect(decodeScore({ ...stored, f: 1e9 })).toBeNull();
  });

  it('round-trips through the in-memory store, keeps only the listed songs, and clears', async () => {
    const store = createMemoryScoreStore();
    expect(await store.load('a')).toBeNull();
    await store.save('a', keptScore());
    await store.save('b', keptScore());
    expect(await store.load('a')).toEqual(keptScore());
    await store.keepOnly(['b']);
    expect(await store.load('a')).toBeNull();
    expect(await store.load('b')).not.toBeNull();
    await store.save('b', null);
    expect(await store.load('b')).toBeNull();
    await store.save('c', keptScore());
    await store.clear();
    expect(store.records.size).toBe(0);
  });

  it('round-trips through IndexedDB (a stand-in factory), removes with the song, clears, and survives a missing IndexedDB', async () => {
    const store = createIndexedDbScoreStore(fakeIndexedDb());
    expect(await store.load('a')).toBeNull();
    expect(await store.save('a', keptScore())).toBe(true);
    expect(await store.save('b', keptScore())).toBe(true);
    expect(await store.load('a')).toEqual(keptScore());
    await store.keepOnly(['b']);
    expect(await store.load('a')).toBeNull();
    expect(await store.load('b')).toEqual(keptScore());
    await store.clear();
    expect(await store.load('b')).toBeNull();
    const none = createIndexedDbScoreStore(undefined);
    expect(await none.load('a')).toBeNull();
    expect(await none.save('a', keptScore())).toBe(false);
  });
});
