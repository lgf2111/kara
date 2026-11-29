/** How many bars the popup's visualizer draws. */
export const LEVEL_BANDS = 24;

/**
 * An analyser's byte spectrum as `count` bars from 0 to 1, spaced by octave
 * rather than by hertz, so the bass is not one bar and the treble twenty.
 * The lowest bin is skipped: it is the DC offset, not a note.
 */
export function levelBands(bins: ArrayLike<number>, count: number = LEVEL_BANDS): number[] {
  const top = bins.length;
  const bands: number[] = [];
  let from = 1;
  for (let band = 0; band < count; band += 1) {
    // At least one bin a bar, so the low bars are not copies of each other.
    const to = Math.min(top, Math.max(from + 1, Math.floor(top ** ((band + 1) / count))));
    let loudest = 0;
    for (let bin = from; bin < to; bin += 1) {
      loudest = Math.max(loudest, bins[bin] ?? 0);
    }
    bands.push(loudest / 255);
    from = to;
  }
  return bands;
}
