/**
 * Rough timing, with no download: where the vocal stem is loud enough to be
 * singing, and the pasted lines spread over those stretches by how long each
 * takes to sing.
 *
 * It cannot tell one word from another, so it is never sure of a line: it
 * knows when someone is singing and how much text there is, and puts a line
 * where the share of the singing so far matches the share of the text so far.
 * Then each line moves to the nearest place a phrase begins, if one is close,
 * because a line usually begins where the voice comes back in.
 */

import { syllables, type LyricLine } from './text.ts';

/** A stretch of the song with singing in it, in seconds. */
export interface Phrase {
  readonly start: number;
  readonly end: number;
}

/** How often loudness is measured. */
const STEP_SECONDS = 0.02;
/** Over how long each measurement is taken. */
const SPAN_SECONDS = 0.04;
/** Quieter than this, in dB below full scale, is never singing. */
const FLOOR_DB = -55;
/** A dip shorter than this is a breath inside a phrase, not a gap. */
const BRIDGE_SECONDS = 0.35;
/** A burst shorter than this is a click or a breath, not singing. */
const SHORTEST_SECONDS = 0.15;
/** How far a line may move to meet a phrase start, and further for a new section. */
const SNAP_SECONDS = 2;
const SNAP_SECTION_SECONDS = 4;

function percentile(sorted: Float32Array, share: number): number {
  return sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))] ?? FLOOR_DB;
}

/** The stretches of `samples` that are loud enough, for long enough, to be singing. */
export function findPhrases(samples: Float32Array, sampleRate: number): readonly Phrase[] {
  const step = Math.max(1, Math.round(STEP_SECONDS * sampleRate));
  const span = Math.max(step, Math.round(SPAN_SECONDS * sampleRate));
  const count = Math.max(0, Math.floor((samples.length - span) / step) + 1);
  if (count === 0) {
    return [];
  }
  const level = new Float32Array(count);
  for (let frame = 0; frame < count; frame += 1) {
    let sum = 0;
    const from = frame * step;
    for (let at = from; at < from + span; at += 1) {
      const value = samples[at] ?? 0;
      sum += value * value;
    }
    level[frame] = 10 * Math.log10(sum / span + 1e-12);
  }
  const sorted = level.slice().sort();
  const quiet = percentile(sorted, 0.1);
  const loud = percentile(sorted, 0.95);
  if (loud < FLOOR_DB) {
    return [];
  }
  // A third of the way from the quiet to the loud, but never more than 30 dB
  // under the loud part: a stem with a little bleed still has a floor.
  const threshold = Math.max(FLOOR_DB, quiet + (loud - quiet) / 3, loud - 30);
  const voiced = Array.from(level, (value) => value >= threshold);

  const runs: Phrase[] = [];
  let open = -1;
  for (let frame = 0; frame <= count; frame += 1) {
    const on = frame < count && voiced[frame] === true;
    if (on && open < 0) {
      open = frame;
    } else if (!on && open >= 0) {
      runs.push({ start: (open * step) / sampleRate, end: (frame * step + span) / sampleRate });
      open = -1;
    }
  }
  const bridged: Phrase[] = [];
  for (const run of runs) {
    const last = bridged.at(-1);
    if (last !== undefined && run.start - last.end < BRIDGE_SECONDS) {
      bridged[bridged.length - 1] = { start: last.start, end: run.end };
    } else {
      bridged.push(run);
    }
  }
  return bridged.filter((phrase) => phrase.end - phrase.start >= SHORTEST_SECONDS);
}

/** Where each line roughly is, in the order the lines were pasted. */
export function roughTiming(
  lines: readonly LyricLine[],
  phrases: readonly Phrase[],
  duration: number,
): readonly Phrase[] {
  if (lines.length === 0) {
    return [];
  }
  const weights = lines.map((line) => syllables(line.text));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const sung = phrases.length > 0 ? phrases : [{ start: 0, end: Math.max(duration, lines.length) }];
  const voiced = sung.reduce((sum, phrase) => sum + (phrase.end - phrase.start), 0);

  // A point on the clock that is `offset` seconds into the singing.
  const at = (offset: number): number => {
    let left = offset;
    for (const phrase of sung) {
      const length = phrase.end - phrase.start;
      if (left <= length) {
        return phrase.start + left;
      }
      left -= length;
    }
    return sung.at(-1)?.end ?? 0;
  };

  const starts: number[] = [];
  const ends: number[] = [];
  let done = 0;
  weights.forEach((weight) => {
    starts.push(at((done / total) * voiced));
    done += weight;
    // Just short of the next line's share, so a line ends inside its phrase.
    ends.push(at((done / total) * voiced - 1e-6));
  });

  // Each line moves to the nearest phrase start close enough, which no
  // earlier line has taken, keeping the lines in their pasted order.
  const openings = sung.map((phrase) => phrase.start);
  let floor = -Infinity;
  let used = -1;
  starts.forEach((start, index) => {
    const reach =
      index > 0 && lines[index]?.section !== lines[index - 1]?.section
        ? SNAP_SECTION_SECONDS
        : SNAP_SECONDS;
    let best = -1;
    for (let candidate = used + 1; candidate < openings.length; candidate += 1) {
      const opening = openings[candidate] ?? 0;
      if (opening <= floor) {
        continue;
      }
      if (Math.abs(opening - start) <= reach &&
        (best < 0 || Math.abs(opening - start) < Math.abs((openings[best] ?? 0) - start))) {
        best = candidate;
      }
    }
    if (best >= 0) {
      starts[index] = openings[best] ?? start;
      used = best;
    }
    floor = starts[index] ?? floor;
  });

  return starts.map((start, index) => {
    const next = starts[index + 1] ?? Infinity;
    const end = Math.min(next, Math.max(ends[index] ?? start, start + 0.5));
    return { start, end: Math.max(start, end) };
  });
}
