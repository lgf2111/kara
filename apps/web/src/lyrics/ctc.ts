/**
 * Lining pasted lines up with the singing: forced alignment over the lyrics
 * model's per-frame letter probabilities.
 *
 * The model listens to the vocal stem and says, every 20 ms, how likely each
 * letter is (or "nothing new", the blank). Forced alignment does not ask the
 * model what was sung; it is told the text and finds the single most likely
 * way that exact text, in that exact order, lays over the frames. That is why
 * a chorus pasted twice lands on the chorus twice, and why the result is a
 * time for every line rather than a transcript.
 *
 * Between two lines, and before the first and after the last, there is one
 * extra symbol that stands for "singing that is not in the text": an ad-lib,
 * a backing vocal, a verse that was not pasted. It scores a little below the
 * best real letter in every frame, so it only wins where no line fits. Without
 * it, an ad-lib drags the start of the next line back to meet it.
 *
 * Everything here is arithmetic on arrays, so it is tested with made-up
 * probabilities and runs the same in the alignment worker.
 */

import { spellWords, type LyricLine } from './text.ts';

/** The lyrics model's letters, as its vocabulary numbers them. */
export const VOCABULARY: Readonly<Record<string, number>> = {
  "'": 27,
  A: 7,
  B: 24,
  C: 19,
  D: 14,
  E: 5,
  F: 20,
  G: 21,
  H: 11,
  I: 10,
  J: 29,
  K: 26,
  L: 15,
  M: 17,
  N: 9,
  O: 8,
  P: 23,
  Q: 30,
  R: 13,
  S: 12,
  T: 6,
  U: 16,
  V: 25,
  W: 18,
  X: 28,
  Y: 22,
  Z: 31,
};
/** "Nothing new in this frame." */
export const BLANK = 0;
/** The model's word boundary. */
export const WORD_BREAK = 4;
/** The number of classes the model scores per frame. */
export const CLASSES = 32;
/** A symbol for singing that is not in the pasted text. Not a model class. */
const ELSEWHERE = -1;
/** How much less likely than the best letter "not in the text" is, in nats. */
const ELSEWHERE_PENALTY = 2;
/**
 * The most cells the alignment table may have. Each is a byte, so this keeps
 * a long song with long lyrics inside 120 MB; past it, frames are pooled.
 */
const MAX_CELLS = 120_000_000;

/** Per-frame log probabilities, `frames` rows of `classes`. */
export interface Emissions {
  readonly logp: Float32Array;
  readonly frames: number;
  readonly classes: number;
  /** How long one frame is. */
  readonly frameSeconds: number;
}

/** Where one pasted line was found. */
export interface AlignedLine {
  readonly start: number;
  readonly end: number;
  /** How sure the model was of the letters it put there, from 0 to 1. */
  readonly confidence: number;
  /** False when the line had no letters the model can hear, or none were placed. */
  readonly found: boolean;
  /** Where each sung character of the line starts, for models that place characters. */
  readonly units?: readonly AlignedUnit[];
}

/** One sung character of a line, with the silent text (punctuation, spaces) that goes with it. */
export interface AlignedUnit {
  readonly text: string;
  readonly start: number;
}

/** The lyrics as the symbols the alignment walks through, and whose each one is. */
export interface Spelling {
  readonly symbols: Int32Array;
  /** The line a symbol belongs to, or -1 for a word break or "not in the text". */
  readonly owner: Int32Array;
}

export function spell(lines: readonly LyricLine[]): Spelling {
  const symbols: number[] = [ELSEWHERE];
  const owner: number[] = [-1];
  lines.forEach((line, index) => {
    const words = spellWords(line.text);
    words.forEach((word, at) => {
      if (at > 0) {
        symbols.push(WORD_BREAK);
        owner.push(-1);
      }
      for (const letter of word) {
        const id = VOCABULARY[letter];
        if (id !== undefined) {
          symbols.push(id);
          owner.push(index);
        }
      }
    });
    if (words.length > 0) {
      symbols.push(ELSEWHERE);
      owner.push(-1);
    }
  });
  return { symbols: Int32Array.from(symbols), owner: Int32Array.from(owner) };
}

/**
 * Pools runs of `factor` frames into one, averaging their log probabilities,
 * so a very long song fits the table. Timing gets coarser by the same factor.
 */
export function poolFrames(emissions: Emissions, factor: number): Emissions {
  if (factor <= 1) {
    return emissions;
  }
  const { logp, frames, classes } = emissions;
  const pooled = Math.ceil(frames / factor);
  const out = new Float32Array(pooled * classes);
  for (let frame = 0; frame < pooled; frame += 1) {
    const from = frame * factor;
    const to = Math.min(frames, from + factor);
    for (let k = 0; k < classes; k += 1) {
      let sum = 0;
      for (let at = from; at < to; at += 1) {
        sum += logp[at * classes + k] ?? 0;
      }
      out[frame * classes + k] = sum / (to - from);
    }
  }
  return { logp: out, frames: pooled, classes, frameSeconds: emissions.frameSeconds * factor };
}

/**
 * The best path through the CTC graph of `symbols`, as the state each frame
 * is in. State 2i+1 is symbol i; even states are the blanks around them.
 * Returns null when there are more symbols than frames to put them in.
 */
export function forceAlign(emissions: Emissions, symbols: Int32Array): Int32Array | null {
  const { logp, frames, classes } = emissions;
  const states = 2 * symbols.length + 1;
  if (frames === 0 || symbols.length === 0 || symbols.length > frames) {
    return null;
  }
  const elsewhere = new Float32Array(frames);
  for (let frame = 0; frame < frames; frame += 1) {
    let best = -Infinity;
    for (let k = 0; k < classes; k += 1) {
      if (k !== BLANK) {
        best = Math.max(best, logp[frame * classes + k] ?? -Infinity);
      }
    }
    elsewhere[frame] = best - ELSEWHERE_PENALTY;
  }
  const symbolOf = (state: number): number =>
    state % 2 === 0 ? BLANK : (symbols[(state - 1) >> 1] ?? BLANK);
  const score = (frame: number, state: number): number => {
    const symbol = symbolOf(state);
    return symbol === ELSEWHERE ? (elsewhere[frame] ?? -Infinity) : (logp[frame * classes + symbol] ?? -Infinity);
  };
  // A symbol may be skipped to only from two states back, past a blank, and
  // only when it differs from that one: a doubled letter needs its blank.
  const canSkip = new Uint8Array(states);
  for (let state = 3; state < states; state += 2) {
    canSkip[state] = symbolOf(state) !== symbolOf(state - 2) ? 1 : 0;
  }

  let previous = new Float64Array(states).fill(-Infinity);
  let current = new Float64Array(states);
  const back = new Uint8Array(frames * states);
  previous[0] = score(0, 0);
  previous[1] = score(0, 1);
  for (let frame = 1; frame < frames; frame += 1) {
    const row = frame * states;
    // A state further on than the frames so far could have reached is
    // unreachable, and one that cannot finish in the frames left is hopeless.
    const lowest = Math.max(0, states - 2 * (frames - frame) - 1);
    const highest = Math.min(states - 1, 2 * frame + 1);
    current.fill(-Infinity);
    for (let state = lowest; state <= highest; state += 1) {
      let best = previous[state] ?? -Infinity;
      let from = 0;
      const one = state > 0 ? (previous[state - 1] ?? -Infinity) : -Infinity;
      if (one > best) {
        best = one;
        from = 1;
      }
      if (canSkip[state] === 1) {
        const two = previous[state - 2] ?? -Infinity;
        if (two > best) {
          best = two;
          from = 2;
        }
      }
      current[state] = best + score(frame, state);
      back[row + state] = from;
    }
    [previous, current] = [current, previous];
  }
  let state =
    (previous[states - 1] ?? -Infinity) >= (previous[states - 2] ?? -Infinity)
      ? states - 1
      : states - 2;
  if (!Number.isFinite(previous[state] ?? -Infinity)) {
    return null;
  }
  const path = new Int32Array(frames);
  for (let frame = frames - 1; frame >= 0; frame -= 1) {
    path[frame] = state;
    state -= back[frame * states + state] ?? 0;
  }
  return path;
}

/** A letter's own frames count as heard when the model gives it at least this. */
const HEARD = Math.log(0.1);

/**
 * Where each line is, read off the path: from the first frame of its first
 * letter to just after the last frame where one of its letters was clearly
 * heard. CTC holds a line's last letter through the silence after it, so the
 * end is where the letters stop being likely, not where the state changes.
 */
export function readLines(
  emissions: Emissions,
  spelling: Spelling,
  path: Int32Array,
  lineCount: number,
): readonly AlignedLine[] {
  const { logp, classes, frameSeconds } = emissions;
  const first = new Array<number>(lineCount).fill(-1);
  const lastHeard = new Array<number>(lineCount).fill(-1);
  const lastAny = new Array<number>(lineCount).fill(-1);
  // The best probability each symbol reached in its own frames.
  const peak = new Float64Array(spelling.symbols.length).fill(-Infinity);
  for (let frame = 0; frame < path.length; frame += 1) {
    const state = path[frame] ?? 0;
    if (state % 2 === 0) {
      continue;
    }
    const symbol = (state - 1) >> 1;
    const line = spelling.owner[symbol] ?? -1;
    if (line < 0) {
      continue;
    }
    const value = logp[frame * classes + (spelling.symbols[symbol] ?? BLANK)] ?? -Infinity;
    peak[symbol] = Math.max(peak[symbol] ?? -Infinity, value);
    if (first[line] === -1) {
      first[line] = frame;
    }
    lastAny[line] = frame;
    if (value >= HEARD) {
      lastHeard[line] = frame;
    }
  }
  const sums = new Float64Array(lineCount);
  const counts = new Float64Array(lineCount);
  spelling.owner.forEach((line, symbol) => {
    if (line >= 0) {
      sums[line] = (sums[line] ?? 0) + Math.exp(peak[symbol] ?? -Infinity);
      counts[line] = (counts[line] ?? 0) + 1;
    }
  });
  return first.map((start, line) => {
    if (start < 0) {
      return { start: 0, end: 0, confidence: 0, found: false };
    }
    const heard = lastHeard[line] ?? -1;
    const last = Math.max(start, heard >= 0 ? heard : (lastAny[line] ?? start));
    return {
      start: start * frameSeconds,
      end: (last + 1) * frameSeconds,
      confidence: (counts[line] ?? 0) > 0 ? (sums[line] ?? 0) / (counts[line] ?? 1) : 0,
      found: true,
    };
  });
}

/** The aligned path and the emissions it is over, which may have been pooled. */
export interface Placed {
  readonly lines: readonly AlignedLine[];
  readonly path: Int32Array;
  readonly emissions: Emissions;
}

/**
 * Lays a spelling over the audio: pool frames if the table would be too big,
 * find the path, read the lines off it. Null when the text cannot be laid
 * over this audio at all (more symbols than frames, or none the model knows).
 */
export function alignSpelling(
  emissions: Emissions,
  spelling: Spelling,
  lineCount: number,
): Placed | null {
  if (!spelling.owner.some((owner) => owner >= 0)) {
    return null;
  }
  const states = 2 * spelling.symbols.length + 1;
  const pooled = poolFrames(emissions, Math.ceil((emissions.frames * states) / MAX_CELLS));
  const path = forceAlign(pooled, spelling.symbols);
  return path === null ? null : { lines: readLines(pooled, spelling, path, lineCount), path, emissions: pooled };
}

/**
 * The whole alignment: spell the lines, find the path, read the lines off it.
 * Null when the text cannot be laid over this audio at all (more letters than
 * frames, or no letters the model knows).
 */
export function alignLines(
  emissions: Emissions,
  lines: readonly LyricLine[],
): readonly AlignedLine[] | null {
  return alignSpelling(emissions, spell(lines), lines.length)?.lines ?? null;
}

/** Turns raw scores into log probabilities, row by row, in place. */
export function logSoftmaxRows(values: Float32Array, classes: number): Float32Array {
  for (let row = 0; row < values.length; row += classes) {
    let max = -Infinity;
    for (let k = 0; k < classes; k += 1) {
      max = Math.max(max, values[row + k] ?? -Infinity);
    }
    let sum = 0;
    for (let k = 0; k < classes; k += 1) {
      sum += Math.exp((values[row + k] ?? 0) - max);
    }
    const shift = max + Math.log(sum);
    for (let k = 0; k < classes; k += 1) {
      values[row + k] = (values[row + k] ?? 0) - shift;
    }
  }
  return values;
}
