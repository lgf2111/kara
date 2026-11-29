import { describe, expect, it } from 'vitest';

import { allBest, bestFor, keepBestOnly, PRACTICE_BEST_KEY, recordBest, type BestStorage } from '../src/practice/best.ts';
import {
  displayPitch,
  laneGeometry,
  layWords,
  midiToY,
  pitchRange,
  timeToX,
  visibleRange,
  visibleWindow,
  xToTime,
} from '../src/practice/lane.ts';
import { INITIAL_PRACTICE, practiceReducer, type PracticeEvent, type PracticeState } from '../src/practice/machine.ts';
import {
  buildTrack,
  createJudge,
  foldedCents,
  nearestOctave,
  onsetCredit,
  pitchCredit,
  RETRY_BELOW,
  type LaneNote,
  type LanePhrase,
} from '../src/practice/scoring.ts';
import type { ScoreNote } from '../src/score/smf.ts';
import { offsetMap, type TimeMap } from '../src/score/timemap.ts';

const FRAME = 1 / 60;

const note = (start: number, end: number, midi: number, phrase = 0, excluded = false): LaneNote => ({ start, end, midi, phrase, excluded });

/** One phrase per run of notes. */
function phrasesOf(notes: readonly LaneNote[]): LanePhrase[] {
  const out: LanePhrase[] = [];
  notes.forEach((one, index) => {
    const last = out.at(-1);
    if (last !== undefined && notes[index - 1]?.phrase === one.phrase) {
      out[out.length - 1] = { ...last, count: last.count + 1, end: one.end };
    } else {
      out.push({ start: one.start, end: one.end, first: index, count: 1, excluded: one.excluded });
    }
  });
  return out;
}

/** Feeds frames from `from` to `to` with `pitch(at)` as the reading. */
function sing(judge: ReturnType<typeof createJudge>, from: number, to: number, pitch: (at: number) => number | null): void {
  for (let at = from; at <= to + 1e-9; at += FRAME) {
    judge.feed(at, pitch(at));
  }
}

describe('practice pitch', () => {
  it('folds octaves: the same pitch class in any octave is in tune', () => {
    expect(foldedCents(69, 69)).toBe(0);
    expect(foldedCents(57, 69)).toBe(0);
    expect(foldedCents(81, 69)).toBe(0);
    expect(foldedCents(45.3, 69)).toBeCloseTo(30);
    expect(foldedCents(69.7, 69)).toBeCloseTo(70);
    // Never more than a tritone either way.
    expect(Math.abs(foldedCents(63, 69))).toBe(600);
    expect(foldedCents(70, 69)).toBeCloseTo(100);
    expect(foldedCents(68, 69)).toBeCloseTo(-100);
    expect(nearestOctave(45.2, 69)).toBeCloseTo(69.2);
  });

  it('gives full credit within 50 cents, half within 100, none beyond', () => {
    expect(pitchCredit(0)).toBe(1);
    expect(pitchCredit(50)).toBe(1);
    expect(pitchCredit(-49)).toBe(1);
    expect(pitchCredit(51)).toBe(0.5);
    expect(pitchCredit(-100)).toBe(0.5);
    expect(pitchCredit(101)).toBe(0);
    expect(pitchCredit(600)).toBe(0);
  });

  it('times an entry: on time within 150 ms plus the drift, falling to nothing at 600 ms', () => {
    expect(onsetCredit(0)).toBe(1);
    expect(onsetCredit(0.15)).toBe(1);
    expect(onsetCredit(-0.21)).toBe(1);
    expect(onsetCredit(0.4)).toBeGreaterThan(0);
    expect(onsetCredit(0.4)).toBeLessThan(1);
    expect(onsetCredit(0.6)).toBe(0);
    expect(onsetCredit(null)).toBe(0);
  });
});

describe('practice judge', () => {
  const tune = [note(1, 2, 60, 0), note(2, 3, 62, 0), note(5, 6, 64, 1), note(6, 8, 65, 1)];

  it('scores a note sung in tune and on time as a hit, and the score rises as notes pass', () => {
    const judge = createJudge(tune, phrasesOf(tune));
    sing(judge, 0, 3.8, (at) => (at >= 1 && at < 2 ? 60.1 : at >= 2 && at < 3 ? 62 - 0.2 : null));
    const first = judge.summary();
    expect(first.judged).toBe(2);
    expect(first.hits).toBe(2);
    expect(first.points).toBeGreaterThan(180);
    expect(first.score).toBeGreaterThan(90);
    expect(judge.light(0).result?.hit).toBe(true);
    expect(judge.light(0).result?.timing).toBe(1);
    expect(first.streak).toBe(2);
  });

  it('forgives a voice an octave below and two above', () => {
    const judge = createJudge(tune, phrasesOf(tune));
    sing(judge, 0, 3.8, (at) => (at < 2 ? 48 : 86));
    expect(judge.summary().hits).toBe(2);
  });

  it('scores a wrong pitch low, and a partly right one in between', () => {
    const wrong = createJudge(tune, phrasesOf(tune));
    sing(wrong, 0, 3.8, () => 66);
    expect(wrong.summary().score).toBe(0);
    expect(wrong.summary().hits).toBe(0);
    const near = createJudge(tune, phrasesOf(tune));
    sing(near, 0, 3.8, (at) => (at < 2 ? 60.8 : 62.8));
    const summary = near.summary();
    expect(summary.pitch).toBeGreaterThan(40);
    expect(summary.pitch).toBeLessThan(60);
  });

  it('judges a long note on the share of it held', () => {
    const long = [note(1, 5, 60)];
    const held = createJudge(long, phrasesOf(long));
    sing(held, 0, 6, (at) => (at < 4 ? 60 : null));
    const result = held.light(0).result;
    expect(result?.pitch).toBeGreaterThan(0.7);
    expect(result?.pitch).toBeLessThan(0.8);
    expect(result?.hit).toBe(true);
    const short = createJudge(long, phrasesOf(long));
    sing(short, 0, 6, (at) => (at < 1.6 ? 60 : null));
    expect(short.light(0).result?.hit).toBe(false);
    expect(short.light(0).result?.pitch).toBeLessThan(0.2);
  });

  it('lights a note as it is held, before it is over', () => {
    const long = [note(1, 3, 60)];
    const judge = createJudge(long, phrasesOf(long));
    sing(judge, 0, 2, () => 60);
    expect(judge.light(0).held).toBeGreaterThan(0.45);
    expect(judge.light(0).result).toBeNull();
  });

  it('marks a late entry down for timing but not for what was held', () => {
    const one = [note(1, 3, 60)];
    const onTime = createJudge(one, phrasesOf(one));
    sing(onTime, 0, 4, (at) => (at >= 1.05 ? 60 : null));
    const late = createJudge(one, phrasesOf(one));
    sing(late, 0, 4, (at) => (at >= 1.45 ? 60 : null));
    const never = createJudge(one, phrasesOf(one));
    sing(never, 0, 4, (at) => (at >= 1.7 ? 60 : null));
    expect(onTime.light(0).result?.timing).toBe(1);
    expect(late.light(0).result?.timing).toBeGreaterThan(0);
    expect(late.light(0).result?.timing).toBeLessThan(1);
    expect(never.light(0).result?.timing).toBe(0);
    expect(late.light(0).result?.hit).toBe(true);
  });

  it('lets an entry a little early or late count, for the fit’s drift', () => {
    const one = [note(1, 1.5, 60)];
    const early = createJudge(one, phrasesOf(one));
    sing(early, 0, 2.5, (at) => (at >= 0.85 && at < 1.43 ? 60 : null));
    expect(early.light(0).result?.timing).toBe(1);
    expect(early.light(0).result?.hit).toBe(true);
  });

  it('never judges a note in a weak stretch, and says how many it left out', () => {
    const notes = [note(1, 2, 60, 0), note(3, 4, 62, 1, true), note(5, 6, 64, 2)];
    const judge = createJudge(notes, phrasesOf(notes));
    sing(judge, 0, 7, () => 30);
    const summary = judge.summary();
    expect(summary.judged).toBe(2);
    expect(summary.excluded).toBe(1);
    expect(summary.phrases[1]).toBeNull();
    expect(judge.light(1).result).toBeNull();
  });

  it('builds a track on the song’s clock with weak stretches marked, in the song’s key', () => {
    const score: ScoreNote[] = [
      { start: 0, end: 0.5, midi: 60, velocity: 80 },
      { start: 0.5, end: 1, midi: 62, velocity: 80 },
      { start: 3, end: 3.5, midi: 64, velocity: 80 },
      { start: 6, end: 6.5, midi: 65, velocity: 80 },
    ];
    const map: TimeMap = { score: [0, 10], song: [2, 22] };
    const track = buildTrack(score, map, [[2.5, 4]], 2);
    expect(track.notes.map((one) => one.start)).toEqual([2, 3, 8, 14]);
    expect(track.notes.map((one) => one.midi)).toEqual([62, 64, 66, 67]);
    expect(track.notes.map((one) => one.excluded)).toEqual([false, false, true, false]);
    expect(track.phrases.map((one) => [one.first, one.count, one.excluded])).toEqual([[0, 2, false], [2, 1, true], [3, 1, false]]);
    expect(track.weak).toEqual([[7, 10]]);
    expect(buildTrack(score, offsetMap(1), [], 0).notes[0]?.start).toBe(1);
  });

  it('does not judge notes skipped by a seek, and sings notes again after a seek back', () => {
    const judge = createJudge(tune, phrasesOf(tune));
    sing(judge, 0, 3.8, () => 30);
    expect(judge.summary().judged).toBe(2);
    // Jump past the second phrase's first note: only the last note is judged.
    sing(judge, 6.2, 9, (at) => (at >= 6 ? 65 : null));
    const skipped = judge.summary();
    expect(skipped.judged).toBe(3);
    expect(judge.light(2).result).toBeNull();
    // Back to the start: the first phrase is sung again, in tune this time.
    sing(judge, 0.5, 3.8, (at) => (at < 2 ? 60 : 62));
    const again = judge.summary();
    expect(again.judged).toBe(3);
    expect(again.phrases[0]).toBeGreaterThan(90);
  });

  it('keeps a streak of hits and resets it on a miss', () => {
    const notes = [note(1, 1.5, 60), note(2, 2.5, 60), note(3, 3.5, 60), note(4, 4.5, 60)];
    const judge = createJudge(notes, phrasesOf(notes));
    sing(judge, 0, 5.2, (at) => (at >= 2.8 && at < 3.7 ? null : 60));
    const summary = judge.summary();
    expect(summary.hits).toBe(3);
    expect(summary.bestStreak).toBe(2);
    expect(summary.streak).toBe(1);
  });

  it('names the best phrase and offers the weak ones to sing again, worst first', () => {
    const notes = [note(1, 2, 60, 0), note(3, 4, 60, 1), note(5, 6, 60, 2)];
    const judge = createJudge(notes, phrasesOf(notes));
    sing(judge, 0, 7, (at) => (at < 2.5 ? 60 : at < 4.5 ? 66 : at < 5.3 ? 60.8 : null));
    const summary = judge.summary();
    expect(summary.bestPhrase).toBe(0);
    expect(summary.phrases[1]).toBe(0);
    expect(summary.phrases[2]).toBeLessThan(RETRY_BELOW);
    expect(summary.retry).toEqual([1, 2]);
  });
});

describe('practice lane geometry', () => {
  const geometry = laneGeometry(1000, 300, 55, 72);

  it('puts now on the fixed line and the future to its right', () => {
    expect(timeToX(geometry, 10, 10)).toBe(geometry.nowX);
    expect(timeToX(geometry, 10, 11)).toBe(geometry.nowX + geometry.pxPerSecond);
    expect(timeToX(geometry, 10, 9)).toBeLessThan(geometry.nowX);
    expect(xToTime(geometry, 10, timeToX(geometry, 10, 12.34))).toBeCloseTo(12.34);
  });

  it('scrolls: the same note moves left as the song goes on', () => {
    const before = timeToX(geometry, 5, 8);
    const after = timeToX(geometry, 6, 8);
    expect(before - after).toBeCloseTo(geometry.pxPerSecond);
  });

  it('shows the window around now, more of it ahead than behind', () => {
    const [from, to] = visibleWindow(geometry, 20);
    expect(from).toBeLessThan(20);
    expect(to).toBeGreaterThan(20);
    expect(to - 20).toBeGreaterThan(20 - from);
    expect((to - from) * geometry.pxPerSecond).toBeCloseTo(1000);
  });

  it('is slower on a phone, so a phrase still fits', () => {
    const phone = laneGeometry(358, 220, 55, 72);
    expect(phone.pxPerSecond).toBeLessThan(geometry.pxPerSecond);
    const [from, to] = visibleWindow(phone, 0);
    expect(to - from).toBeGreaterThan(3);
    expect(phone.nowX).toBeGreaterThanOrEqual(64);
  });

  it('puts higher notes higher, inside the band above the lyrics', () => {
    expect(midiToY(geometry, 72)).toBeLessThan(midiToY(geometry, 55));
    expect(midiToY(geometry, 72)).toBeGreaterThanOrEqual(geometry.top);
    expect(midiToY(geometry, 55)).toBeLessThanOrEqual(geometry.bottom);
    expect(geometry.bottom).toBeLessThan(geometry.height);
  });

  it('shows at least an octave of rows', () => {
    expect(pitchRange([60, 62])).toEqual({ low: 55, high: 67 });
    expect(pitchRange([50, 75])).toEqual({ low: 49, high: 76 });
  });

  it('draws the voice in the octave of the note to sing, kept inside the lane', () => {
    expect(displayPitch(45.2, 69, 55, 72)).toBeCloseTo(69.2);
    expect(displayPitch(69, null, 55, 72)).toBeCloseTo(69);
    expect(displayPitch(40, null, 60, 62)).toBeGreaterThanOrEqual(59.5);
  });

  it('finds the notes on screen with a binary search', () => {
    const starts = [0, 1, 2, 3, 10, 11, 12];
    expect(visibleRange(starts, 1, 2.5, 10.5)).toEqual([2, 5]);
    expect(visibleRange(starts, 1, 20, 30)).toEqual([7, 7]);
    expect(visibleRange(starts, 1, -5, -1)).toEqual([0, 0]);
  });

  it('lays words along the row without letting them run together', () => {
    expect(layWords([0, 10, 100], [30, 20, 10])).toEqual([0, 34, 100]);
  });
});

/** A Storage held in memory. */
function memoryStorage(): BestStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
}

describe('practice best score', () => {
  it('keeps the best score per song under its own key, and only when it is beaten', () => {
    const storage = memoryStorage();
    expect(bestFor(storage, 'song-1')).toBeNull();
    expect(recordBest(storage, 'song-1', 61.4, 1000)).toEqual({ best: { score: 61, at: 1000 }, isNew: true, previous: null });
    expect(recordBest(storage, 'song-1', 55, 2000).isNew).toBe(false);
    expect(bestFor(storage, 'song-1')).toEqual({ score: 61, at: 1000 });
    expect(recordBest(storage, 'song-1', 80, 3000).previous).toEqual({ score: 61, at: 1000 });
    recordBest(storage, 'song-2', 40, 4000);
    expect(allBest(storage)).toEqual({ 'song-1': { score: 80, at: 3000 }, 'song-2': { score: 40, at: 4000 } });
    expect([...storage.data.keys()]).toEqual([PRACTICE_BEST_KEY]);
    expect(PRACTICE_BEST_KEY).not.toBe('kara.studio.songs');
  });

  it('reads nothing from a broken or foreign value, and tidies songs that went', () => {
    const storage = memoryStorage();
    storage.setItem(PRACTICE_BEST_KEY, '{not json');
    expect(allBest(storage)).toEqual({});
    storage.setItem(PRACTICE_BEST_KEY, JSON.stringify({ a: { s: 500, t: 1 }, b: { s: 'x', t: 1 }, c: { s: 70, t: 2 } }));
    expect(allBest(storage)).toEqual({ c: { score: 70, at: 2 } });
    keepBestOnly(storage, []);
    expect(storage.data.has(PRACTICE_BEST_KEY)).toBe(false);
  });

  it('fails quietly when the storage refuses', () => {
    const refusing: BestStorage = {
      getItem: () => {
        throw new Error('no');
      },
      setItem: () => {
        throw new Error('no');
      },
      removeItem: () => undefined,
    };
    expect(bestFor(refusing, 'x')).toBeNull();
    expect(recordBest(refusing, 'x', 50, 1).isNew).toBe(true);
  });
});

describe('practice states', () => {
  const run = (events: readonly PracticeEvent[], from: PracticeState = INITIAL_PRACTICE): PracticeState =>
    events.reduce(practiceReducer, from);

  it('cannot start without the microphone', () => {
    expect(run([{ type: 'start' }]).phase).toBe('setup');
    expect(run([{ type: 'mic', mic: 'denied' }, { type: 'start' }]).phase).toBe('setup');
  });

  it('counts in 3, 2, 1, then plays', () => {
    const counting = run([{ type: 'mic', mic: 'on' }, { type: 'start' }]);
    expect(counting).toMatchObject({ phase: 'countin', count: 3 });
    expect(run([{ type: 'beat' }], counting)).toMatchObject({ phase: 'countin', count: 2 });
    expect(run([{ type: 'beat' }, { type: 'beat' }], counting)).toMatchObject({ phase: 'countin', count: 1 });
    expect(run([{ type: 'beat' }, { type: 'beat' }, { type: 'beat' }], counting).phase).toBe('playing');
  });

  const playing = run([{ type: 'mic', mic: 'on' }, { type: 'start' }, { type: 'beat' }, { type: 'beat' }, { type: 'beat' }]);

  it('pauses and resumes with a count-in', () => {
    const paused = run([{ type: 'toggle' }], playing);
    expect(paused).toMatchObject({ phase: 'paused', pausedBy: 'person' });
    expect(run([{ type: 'toggle' }], paused)).toMatchObject({ phase: 'countin', count: 3 });
    // A press during the count-in holds it.
    expect(run([{ type: 'toggle' }, { type: 'toggle' }, { type: 'toggle' }], playing).phase).toBe('paused');
  });

  it('pauses when the microphone goes, and waits for it', () => {
    const lost = run([{ type: 'mic', mic: 'lost' }], playing);
    expect(lost).toMatchObject({ phase: 'paused', pausedBy: 'mic' });
    expect(run([{ type: 'toggle' }], lost).phase).toBe('paused');
    const back = run([{ type: 'mic', mic: 'on' }], lost);
    expect(back.phase).toBe('paused');
    expect(run([{ type: 'toggle' }], back).phase).toBe('countin');
  });

  it('shows the result at the end, and Retry or a phrase sings again', () => {
    const result = run([{ type: 'end' }], playing);
    expect(result.phase).toBe('result');
    expect(run([{ type: 'retry' }], result).phase).toBe('countin');
    expect(run([{ type: 'jump' }], result).phase).toBe('countin');
    // While singing, a jump only moves the song.
    expect(run([{ type: 'jump' }], playing).phase).toBe('playing');
    expect(run([{ type: 'end' }], run([{ type: 'toggle' }], playing)).phase).toBe('paused');
  });

  it('stops from anywhere, and stays stopped', () => {
    for (const state of [INITIAL_PRACTICE, playing, run([{ type: 'end' }], playing)]) {
      const stopped = run([{ type: 'stop' }], state);
      expect(stopped.phase).toBe('stopped');
      expect(run([{ type: 'start' }, { type: 'toggle' }], stopped).phase).toBe('stopped');
    }
  });
});
