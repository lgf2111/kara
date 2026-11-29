/**
 * The lane's geometry: where a moment of the song and a pitch land on the
 * canvas. The song flows right to left past a fixed "now" line, so a note
 * reaches the line at the moment it should be sung. Pure, in CSS pixels.
 */

import { nearestOctave } from './scoring.ts';

export interface LaneGeometry {
  readonly width: number;
  readonly height: number;
  /** Where now is, from the left. */
  readonly nowX: number;
  readonly pxPerSecond: number;
  /** The lowest and highest note rows shown. */
  readonly low: number;
  readonly high: number;
  /** The band the notes are drawn in; the lyrics sit under it. */
  readonly top: number;
  readonly bottom: number;
}

/** The height kept under the notes for the words. */
export const LYRICS_ROW = 30;
const TOP_PAD = 12;
/** At least an octave of rows, so a small range does not fill the lane with huge bars. */
const MIN_SPAN = 12;

/** How fast the song moves: slower on a narrow screen, so a phrase still fits. */
export const pxPerSecondFor = (width: number): number => (width < 560 ? 110 : width < 900 ? 140 : 170);

export function laneGeometry(width: number, height: number, low: number, high: number): LaneGeometry {
  return {
    width,
    height,
    nowX: Math.round(Math.min(260, Math.max(64, width * 0.26))),
    pxPerSecond: pxPerSecondFor(width),
    low,
    high,
    top: TOP_PAD,
    bottom: Math.max(TOP_PAD + 40, height - LYRICS_ROW),
  };
}

export const timeToX = (geometry: LaneGeometry, now: number, seconds: number): number =>
  geometry.nowX + (seconds - now) * geometry.pxPerSecond;

export const xToTime = (geometry: LaneGeometry, now: number, x: number): number =>
  now + (x - geometry.nowX) / geometry.pxPerSecond;

/** The stretch of the song on screen at `now`, in seconds. */
export const visibleWindow = (geometry: LaneGeometry, now: number): readonly [number, number] => [
  xToTime(geometry, now, 0),
  xToTime(geometry, now, geometry.width),
];

/** The height of one note row. */
export const rowHeight = (geometry: LaneGeometry): number =>
  (geometry.bottom - geometry.top) / (geometry.high - geometry.low + 1);

/** The centre of a (fractional) note's row; higher notes are higher up. */
export const midiToY = (geometry: LaneGeometry, midi: number): number =>
  geometry.bottom - (midi - geometry.low + 0.5) * rowHeight(geometry);

/** The rows to show for a set of notes: a note of room either side, at least an octave in all. */
export function pitchRange(midis: readonly number[]): { readonly low: number; readonly high: number } {
  if (midis.length === 0) {
    return { low: 57, high: 57 + MIN_SPAN };
  }
  let low = Math.min(...midis) - 1;
  let high = Math.max(...midis) + 1;
  if (high - low < MIN_SPAN) {
    const grow = MIN_SPAN - (high - low);
    low -= Math.floor(grow / 2);
    high += Math.ceil(grow / 2);
  }
  return { low, high };
}

/**
 * Where the person's pitch is drawn: in the octave nearest the note they
 * should be singing, so a lower or higher voice still lands on the bar; with
 * no note to sing, in the octave nearest the middle of the lane.
 */
export function displayPitch(sung: number, target: number | null, low: number, high: number): number {
  const shown = nearestOctave(sung, target ?? (low + high) / 2);
  return Math.min(high + 0.5, Math.max(low - 0.5, shown));
}

/**
 * The notes on screen: indices [from, to) of `starts` (sorted) whose note
 * may overlap [windowStart, windowEnd], given the longest note.
 */
export function visibleRange(
  starts: readonly number[],
  longest: number,
  windowStart: number,
  windowEnd: number,
): readonly [number, number] {
  const firstAtOrAfter = (value: number): number => {
    let lowIndex = 0;
    let highIndex = starts.length;
    while (lowIndex < highIndex) {
      const middle = (lowIndex + highIndex) >> 1;
      if ((starts[middle] ?? 0) < value) {
        lowIndex = middle + 1;
      } else {
        highIndex = middle;
      }
    }
    return lowIndex;
  };
  return [firstAtOrAfter(windowStart - longest), firstAtOrAfter(windowEnd + 1e-9)];
}

/**
 * Words laid along the lyrics row: each at its start, pushed right just
 * enough not to run into the word before. `widths` are the measured widths.
 */
export function layWords(xs: readonly number[], widths: readonly number[], gap = 4): readonly number[] {
  const out: number[] = [];
  let reach = -Infinity;
  xs.forEach((x, index) => {
    const at = Math.max(x, reach + gap);
    out.push(at);
    reach = at + (widths[index] ?? 0);
  });
  return out;
}
