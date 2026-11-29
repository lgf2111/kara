/**
 * Fitting a score to a song by its melody: the pitch of the lead part, in
 * the score's own seconds, is warped onto the pitch measured in the vocals
 * stem, and the warp becomes a {@link TimeMap}.
 *
 * Pitches are compared by pitch class, so a score an octave off still fits,
 * and the score is tried in every key from six semitones down to six up. The
 * warp is dynamic time warping over a band around the straight line between
 * the two clocks, on a grid of {@link FIT_HOP} seconds. Everything here is
 * pure and runs in a worker; the page only hears the result.
 */

import { detectPitch, downsampleForPitch, PITCH_CLARITY, PITCH_MAX_HZ, PITCH_MIN_HZ } from '../../../extension/src/audio/pitch.ts';
import type { ScoreNote } from './smf.ts';
import type { TimeMap } from './timemap.ts';

/** The grid both pitch lines are laid on, in seconds. */
export const FIT_HOP = 0.05;
const ANALYSIS_RATE = 16_000;
const FRAME = 1024;
/** Keys tried, in semitones. */
export const TRANSPOSITIONS: readonly number[] = [-6, -5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5, 6];
/** Cost of a pitched frame against an unpitched one. */
const MISMATCH_COST = 0.6;
/** Stretching the score over one more frame of the song costs this, except through silence. */
const STEP_COST = 0.4;
const QUIET_STEP_COST = 0.01;
/** A frame this close, in semitones, to the score's pitch class is a hit. */
const HIT_SEMITONES = 1;
const WINDOW_SECONDS = 4;
const WEAK_RATE = 0.5;
/** The least a good fit's frames must hit. */
export const GOOD_RATE = 0.65;
export const POOR_RATE = 0.45;
const SMOOTH_FRAMES = 6;
const ANCHOR_FRAMES = 10;
const MIN_SLOPE = 0.05;
/** Singing frames further apart than this are in different runs. */
const RUN_GAP_SECONDS = 0.2;

export type FitLevel = 'good' | 'check' | 'poor';

export interface FitResult {
  /** Null when the fit was too poor to use. */
  readonly map: TimeMap | null;
  readonly level: FitLevel;
  /** Share of the lead part's pitched frames the warped song sings in tune, 0 to 1. */
  readonly rate: number;
  /** How many semitones the score was moved to fit. */
  readonly transpose: number;
  /** Stretches of the score, in its own seconds, that did not fit. */
  readonly weak: readonly (readonly [number, number])[];
  readonly message: string;
}

/** The pitch of the vocals every {@link FIT_HOP}: fractional MIDI, NaN where there is none. */
export function measureContour(samples: Float32Array, sampleRate: number, onProgress?: (fraction: number) => void): Float32Array {
  const low = downsampleForPitch(samples, sampleRate, ANALYSIS_RATE);
  const frames = Math.floor(low.length / (FIT_HOP * ANALYSIS_RATE));
  const out = new Float32Array(frames).fill(Number.NaN);
  const frame = new Float32Array(FRAME);
  for (let k = 0; k < frames; k += 1) {
    const start = Math.round(k * FIT_HOP * ANALYSIS_RATE) - FRAME / 2;
    frame.fill(0);
    for (let at = Math.max(0, -start); at < FRAME && start + at < low.length; at += 1) {
      frame[at] = low[start + at] ?? 0;
    }
    const reading = detectPitch(frame, ANALYSIS_RATE, { minHz: PITCH_MIN_HZ, maxHz: PITCH_MAX_HZ, minClarity: PITCH_CLARITY });
    if (reading.midi !== null) {
      out[k] = reading.midi;
    }
    if (k % 200 === 0) {
      onProgress?.(k / frames);
    }
  }
  return out;
}

/** The pitch the score sings every {@link FIT_HOP}: MIDI, NaN in a rest. */
export function scoreContour(notes: readonly ScoreNote[]): Float32Array {
  const last = notes.reduce((end, note) => Math.max(end, note.end), 0);
  const out = new Float32Array(Math.ceil(last / FIT_HOP) + 1).fill(Number.NaN);
  for (const note of notes) {
    const to = Math.min(out.length - 1, Math.floor(note.end / FIT_HOP));
    for (let k = Math.ceil(note.start / FIT_HOP); k <= to; k += 1) {
      out[k] = note.midi;
    }
  }
  return out;
}

/** The cost of one score frame against one measured frame, 0 to 1. */
function cost(score: number, measured: number, shift: number): number {
  const a = Number.isNaN(score);
  const b = Number.isNaN(measured);
  if (a && b) {
    return 0;
  }
  if (a || b) {
    return MISMATCH_COST;
  }
  const d = Math.abs((((measured - score - shift) % 12) + 18) % 12 - 6);
  return d < 0.5 ? 0 : Math.min(1, (d - 0.5) / 1.5);
}

interface Warp {
  /** Total cost over the path, per step. */
  readonly cost: number;
  /** For each score frame, the measured frame it is matched to (fractional). */
  readonly through: Float64Array;
  readonly path: readonly (readonly [number, number])[];
}

/**
 * Dynamic time warping of `score` onto `measured` inside a band. With
 * `trace` false only the cost is found, which is all choosing a key needs.
 */
function warp(score: Float32Array, measured: Float32Array, shift: number, band: number, trace: boolean): Warp {
  const rows = score.length;
  const cols = measured.length;
  const width = 2 * band + 1;
  const centre = (i: number): number => (rows === 1 ? 0 : Math.round((i * (cols - 1)) / (rows - 1)));
  const rowsOf = [new Float64Array(cols).fill(Infinity), new Float64Array(cols).fill(Infinity)];
  const spans: [number, number][] = [[0, -1], [0, -1]];
  const back = trace ? new Uint8Array(rows * width) : null;
  const first: number[] = [];
  for (let i = 0; i < rows; i += 1) {
    const cur = rowsOf[i % 2] as Float64Array;
    const prev = rowsOf[(i + 1) % 2] as Float64Array;
    const old = spans[i % 2] as [number, number];
    cur.fill(Infinity, Math.max(0, old[0] - 1), Math.min(cols, old[1] + 2));
    const lo = Math.max(0, centre(i) - band);
    const hi = Math.min(cols - 1, centre(i) + band);
    first.push(lo);
    spans[i % 2] = [lo, hi];
    const s = score[i] ?? Number.NaN;
    for (let j = lo; j <= hi; j += 1) {
      const c = cost(s, measured[j] ?? Number.NaN, shift);
      const step = Number.isNaN(s) && Number.isNaN(measured[j] ?? Number.NaN) ? QUIET_STEP_COST : STEP_COST;
      let best: number;
      let choice: number;
      if (i === 0 && j === 0) {
        best = 0;
        choice = 0;
      } else {
        const diagonal = i > 0 && j > 0 ? (prev[j - 1] ?? Infinity) : Infinity;
        const up = i > 0 ? (prev[j] ?? Infinity) + step : Infinity;
        const left = j > 0 ? (cur[j - 1] ?? Infinity) + step : Infinity;
        best = diagonal;
        choice = 0;
        if (up < best) {
          best = up;
          choice = 1;
        }
        if (left < best) {
          best = left;
          choice = 2;
        }
      }
      cur[j] = best + c;
      if (back !== null) {
        back[i * width + (j - lo)] = choice;
      }
    }
  }
  const total = (rowsOf[(rows - 1) % 2] as Float64Array)[cols - 1] ?? Infinity;
  const through = new Float64Array(rows);
  const path: [number, number][] = [];
  if (back !== null && Number.isFinite(total)) {
    let i = rows - 1;
    let j = cols - 1;
    const sums = new Float64Array(rows);
    const counts = new Float64Array(rows);
    for (;;) {
      path.push([i, j]);
      sums[i] = (sums[i] ?? 0) + j;
      counts[i] = (counts[i] ?? 0) + 1;
      if (i === 0 && j === 0) {
        break;
      }
      const choice = back[i * width + (j - (first[i] ?? 0))] ?? 0;
      if (choice === 0) {
        i -= 1;
        j -= 1;
      } else if (choice === 1) {
        i -= 1;
      } else {
        j -= 1;
      }
      if (i < 0 || j < 0) {
        break;
      }
    }
    for (let k = 0; k < rows; k += 1) {
      through[k] = (sums[k] ?? 0) / Math.max(1, counts[k] ?? 1);
    }
    path.reverse();
  }
  return { cost: total / (rows + cols), through, path };
}

const pitchedCount = (values: Float32Array): number => values.reduce((n, value) => n + (Number.isNaN(value) ? 0 : 1), 0);

/** First and last index of a pitched stretch, ignoring a stray frame or two. */
function pitchedSpan(values: Float32Array, minRun: number): [number, number] | null {
  const window = (at: number): number => {
    let n = 0;
    for (let k = at; k < Math.min(values.length, at + 10); k += 1) {
      n += Number.isNaN(values[k] ?? Number.NaN) ? 0 : 1;
    }
    return n;
  };
  let from = -1;
  let to = -1;
  for (let k = 0; k < values.length; k += 1) {
    if (window(k) >= minRun) {
      from = k;
      break;
    }
  }
  for (let k = values.length - 1; k >= 0; k -= 1) {
    if (window(Math.max(0, k - 9)) >= minRun) {
      to = k;
      break;
    }
  }
  return from < 0 || to < from ? null : [from, to];
}

/** Every second frame, for the cheap search over keys. */
const coarse = (values: Float32Array): Float32Array => values.filter((_, index) => index % 2 === 0);

const circular = (value: number): number => Math.abs((((value % 12) + 18) % 12) - 6);

/**
 * Fits `notes` (the lead part, in the score's seconds) to a measured pitch
 * line. `measured` comes from {@link measureContour}.
 */
export function fitContours(
  notes: readonly ScoreNote[],
  measured: Float32Array,
  onProgress: (fraction: number) => void = () => undefined,
): FitResult {
  const poor = (message: string, transpose = 0): FitResult => ({ map: null, level: 'poor', rate: 0, transpose, weak: [], message });
  const fullScore = scoreContour(notes);
  const scoreSpan = pitchedSpan(fullScore, 3);
  const songSpan = pitchedSpan(measured, 4);
  if (scoreSpan === null || songSpan === null) {
    return poor('No singing could be heard in the vocals, or the score has no notes to compare.');
  }
  const score = fullScore.slice(scoreSpan[0], scoreSpan[1] + 1);
  const song = measured.slice(songSpan[0], songSpan[1] + 1);
  const bandFor = (rows: number, cols: number): number => Math.max(300, Math.round(0.15 * Math.max(rows, cols)));

  // The key: every shift on a grid half as fine, the cheapest warp wins.
  const small = coarse(score);
  const smallSong = coarse(song);
  let shift = 0;
  let cheapest = Infinity;
  TRANSPOSITIONS.forEach((candidate, index) => {
    const found = warp(small, smallSong, candidate, Math.round(bandFor(small.length, smallSong.length) / 2), false).cost;
    if (found < cheapest) {
      cheapest = found;
      shift = candidate;
    }
    onProgress(0.05 + (0.6 * (index + 1)) / TRANSPOSITIONS.length);
  });

  const final = warp(score, song, shift, bandFor(score.length, song.length), true);
  onProgress(0.9);
  if (final.path.length === 0) {
    return poor('The score could not be fitted to the song.', shift);
  }

  // How much of the score's singing lands on matching singing.
  // A frame counts when most of the song frames it was stretched over are in tune with it, so a
  // score that is warped over a long stretch of the song cannot pick up a hit by luck.
  const cells = new Uint16Array(score.length);
  const tuned = new Uint16Array(score.length);
  for (const [i, j] of final.path) {
    const s = score[i] ?? Number.NaN;
    const m = song[j] ?? Number.NaN;
    cells[i] = (cells[i] ?? 0) + 1;
    if (!Number.isNaN(s) && !Number.isNaN(m) && circular(m - s - shift) <= HIT_SEMITONES) {
      tuned[i] = (tuned[i] ?? 0) + 1;
    }
  }
  const hit = new Uint8Array(score.length);
  for (let i = 0; i < score.length; i += 1) {
    hit[i] = 2 * (tuned[i] ?? 0) > (cells[i] ?? 0) ? 1 : 0;
  }
  const pitched = pitchedCount(score);
  const hits = hit.reduce((sum, value) => sum + value, 0);
  const rate = pitched === 0 ? 0 : hits / pitched;
  const windowFrames = Math.round(WINDOW_SECONDS / FIT_HOP);
  const weak: [number, number][] = [];
  for (let from = 0; from < score.length; from += windowFrames) {
    let n = 0;
    let h = 0;
    for (let k = from; k < Math.min(score.length, from + windowFrames); k += 1) {
      if (!Number.isNaN(score[k] ?? Number.NaN)) {
        n += 1;
        h += hit[k] ?? 0;
      }
    }
    if (n >= 20 && h / n < WEAK_RATE) {
      const range: [number, number] = [(scoreSpan[0] + from) * FIT_HOP, (scoreSpan[0] + Math.min(score.length, from + windowFrames)) * FIT_HOP];
      const lastRange = weak.at(-1);
      if (lastRange !== undefined && lastRange[1] >= range[0]) {
        lastRange[1] = range[1];
      } else {
        weak.push(range);
      }
    }
  }
  const level: FitLevel = rate < POOR_RATE ? 'poor' : rate < GOOD_RATE || weak.length > 0 ? 'check' : 'good';
  if (level === 'poor') {
    return { map: null, level, rate, transpose: shift, weak, message: 'The score does not match the vocals closely enough to be placed automatically. Use the tap and nudge controls instead.' };
  }

  // The path as a smooth line, from the singing frames only: through a rest the path wanders for
  // free, so a rest would pull the notes on either side of it out of place.
  const times: number[] = [];
  const raw: number[] = [];
  for (let k = 0; k < score.length; k += 1) {
    if (!Number.isNaN(score[k] ?? Number.NaN)) {
      times.push((scoreSpan[0] + k) * FIT_HOP);
      raw.push((songSpan[0] + (final.through[k] ?? 0)) * FIT_HOP);
    }
  }
  // Runs of singing, so that nothing is averaged across a rest, and a run's first and last frames are anchors.
  const runs: [number, number][] = [];
  for (let k = 0; k < times.length; k += 1) {
    const last = runs.at(-1);
    if (last !== undefined && (times[k] ?? 0) - (times[k - 1] ?? 0) <= RUN_GAP_SECONDS) {
      last[1] = k;
    } else {
      runs.push([k, k]);
    }
  }
  const smooth = raw.map((_, k) => {
    const [from, to] = runs.find((run) => k >= run[0] && k <= run[1]) ?? [k, k];
    const reach = Math.min(SMOOTH_FRAMES, k - from, to - k);
    let sum = 0;
    for (let at = k - reach; at <= k + reach; at += 1) {
      sum += raw[at] ?? 0;
    }
    return sum / (2 * reach + 1);
  });
  const picks: number[] = [];
  for (const [from, to] of runs) {
    for (let k = from; k < to; k += ANCHOR_FRAMES) {
      picks.push(k);
    }
    picks.push(to);
  }
  const mapScore: number[] = [];
  const mapSong: number[] = [];
  for (const k of picks) {
    const t = times[k] ?? 0;
    let u = smooth[k] ?? 0;
    const lastT = mapScore.at(-1);
    const lastU = mapSong.at(-1);
    if (lastT !== undefined && lastU !== undefined) {
      u = Math.max(u, lastU + MIN_SLOPE * (t - lastT));
    }
    mapScore.push(t);
    mapSong.push(u);
  }
  if (mapScore.length < 2) {
    return poor('The score is too short to fit.', shift);
  }
  const keyNote = shift === 0 ? '' : ` The score is ${String(Math.abs(shift))} ${Math.abs(shift) === 1 ? 'semitone' : 'semitones'} ${shift > 0 ? 'below' : 'above'} the song.`;
  onProgress(1);
  return {
    map: { score: mapScore, song: mapSong },
    level,
    rate,
    transpose: shift,
    weak,
    message:
      level === 'good'
        ? `Good match: ${String(Math.round(rate * 100))}% of the singing lines up.${keyNote}`
        : `Check the marked sections: ${String(Math.round(rate * 100))}% of the singing lines up.${keyNote}`,
  };
}

/** The whole fit: the vocals' pitch, then {@link fitContours}. */
export function fitScore(
  notes: readonly ScoreNote[],
  samples: Float32Array,
  sampleRate: number,
  onProgress: (fraction: number) => void = () => undefined,
): FitResult {
  const measured = measureContour(samples, sampleRate, (fraction) => {
    onProgress(0.05 * fraction);
  });
  return fitContours(notes, measured, onProgress);
}
