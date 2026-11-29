/**
 * What a score does by itself. Adding a score is the only step a person
 * takes: the card fits it to the vocals (waiting for the vocals to be
 * separated if they are not yet) and times the lyrics from it, now or as soon
 * as they are pasted, and again whenever the match or the parts change.
 * Nothing here touches the page: the card asks what to do next and does it.
 */

export interface AutoState {
  /** A part with notes is chosen, so there is something to fit and to time with. */
  readonly hasLead: boolean;
  /** The score has a map to the song (a fit, or a tapped start). */
  readonly mapped: boolean;
  /** An automatic fit has already been tried for this lead part. */
  readonly fitTried: boolean;
  /** A fit is running right now. */
  readonly fitting: boolean;
  /** Something asked for a fit: the score was just added, or its lead part changed. */
  readonly wantFit: boolean;
  /** Something asked for the lyrics to be timed: a score was added, the text changed, the match or parts changed. */
  readonly pending: boolean;
  /** The lyrics are plain lines (not timestamped) and not empty. */
  readonly plainText: boolean;
}

/** Fitting waits for the vocals to be separated by itself, so there is no step for that. */
export type AutoStep = 'idle' | 'fit' | 'time';

/** The next thing to do, or idle when there is nothing to do until something changes. */
export function autoStep(state: AutoState): AutoStep {
  if (!state.hasLead) {
    return 'idle';
  }
  if (!state.mapped) {
    if (state.fitting || state.fitTried || !(state.wantFit || (state.pending && state.plainText))) {
      return 'idle';
    }
    return 'fit';
  }
  return state.pending && state.plainText ? 'time' : 'idle';
}

/**
 * Whether the Adjust area opens by itself: only when the fit was poor or the
 * lines and phrases disagree badly. Otherwise it stays as the person left it.
 */
export const adjustNeeded = (fit: 'good' | 'check' | 'poor' | null, countsOff: boolean): boolean =>
  fit === 'poor' || countsOff;

/** The one sentence said when {@link adjustNeeded}. */
export const POOR_FIT_SENTENCE = "This score doesn't line up well with the song. Open Adjust to set the start.";
