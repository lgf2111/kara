/**
 * Whose turn it is in a duet, and what the vocals stem should do about it.
 * Nothing here knows about audio nodes: the card asks, per frame, for a
 * number, and the studio ramps its vocals gain to it.
 */

import { vocalsFactor, type DuetChoice, type Singer } from './singers.ts';
import { positionAt, type Position, type TimedLine } from './timeline.ts';

/** How long before a change of singer the "next" cue shows. */
export const CUE_SECONDS = 4;

export interface Turn {
  /** Who is singing now; undefined between lines or when the line is not marked. */
  readonly now: Singer | undefined;
  /** The singer coming up, once the change is within {@link CUE_SECONDS}; else undefined. */
  readonly next: { readonly singer: Singer; readonly in: number } | undefined;
}

/**
 * The turn at `seconds`, for lines already shifted by any offset. The cue
 * looks at the next line that starts after now: when its singer differs from
 * the one singing and it is near, it is announced.
 */
export function turnAt(
  lines: readonly TimedLine[],
  seconds: number,
  hold: number,
  position: Position = positionAt(lines, seconds, hold),
): Turn {
  const now = lines[position.current]?.singer;
  const coming = lines[position.next];
  const wait = coming === undefined ? Infinity : coming.start - seconds;
  const next =
    coming?.singer !== undefined && coming.singer !== now && wait <= CUE_SECONDS
      ? { singer: coming.singer, in: Math.max(0, wait) }
      : undefined;
  return { now, next };
}

/**
 * The multiple of the Vocals setting the vocals stem plays at, at `seconds`.
 * Between lines nobody is known to sing alone, so the stem is as set.
 */
export function vocalsGateAt(
  lines: readonly TimedLine[],
  seconds: number,
  hold: number,
  choice: DuetChoice,
): number {
  return vocalsFactor(lines[positionAt(lines, seconds, hold).current]?.singer, choice);
}
