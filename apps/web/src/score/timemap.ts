/**
 * The map from the score's own clock to the song's: a few anchors, joined by
 * straight lines. Both lists rise strictly, so the map can be run backwards.
 * Outside the first and last anchor the map keeps a slope of 1, so a score
 * that starts earlier or ends later than the fit still lands somewhere sane.
 */

export interface TimeMap {
  /** Seconds on the score's clock. */
  readonly score: readonly number[];
  /** The same moments on the song's clock. */
  readonly song: readonly number[];
}

/** The most anchors a stored map may have. */
export const MAX_ANCHORS = 2000;

/** A map that only moves the whole score by `offset` seconds. */
export const offsetMap = (offset: number): TimeMap => ({ score: [0, 1], song: [offset, 1 + offset] });

/** True when both lists are finite, as long as each other, and rise strictly. */
export function validMap(map: TimeMap): boolean {
  const { score, song } = map;
  return (
    score.length >= 2 &&
    score.length === song.length &&
    score.length <= MAX_ANCHORS &&
    score.every((value, index) => Number.isFinite(value) && Number.isFinite(song[index]) && (index === 0 || value > (score[index - 1] ?? 0) && (song[index] ?? 0) > (song[index - 1] ?? 0)))
  );
}

function through(from: readonly number[], to: readonly number[], value: number): number {
  const last = from.length - 1;
  if (value <= (from[0] ?? 0)) {
    return (to[0] ?? 0) + (value - (from[0] ?? 0));
  }
  if (value >= (from[last] ?? 0)) {
    return (to[last] ?? 0) + (value - (from[last] ?? 0));
  }
  let low = 0;
  let high = last;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if ((from[middle] ?? 0) <= value) {
      low = middle;
    } else {
      high = middle;
    }
  }
  const a = from[low] ?? 0;
  const b = from[high] ?? 0;
  const share = (value - a) / (b - a);
  return (to[low] ?? 0) + share * ((to[high] ?? 0) - (to[low] ?? 0));
}

/** Where a moment of the score falls in the song. */
export const applyMap = (map: TimeMap, score: number): number => through(map.score, map.song, score);

/** Which moment of the score is sung at a moment of the song. */
export const invertMap = (map: TimeMap, song: number): number => through(map.song, map.score, song);

/** The same map with every song time `delta` seconds later. */
export const shiftMap = (map: TimeMap, delta: number): TimeMap =>
  delta === 0 ? map : { score: map.score, song: map.song.map((value) => value + delta) };
