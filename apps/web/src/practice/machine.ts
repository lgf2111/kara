/**
 * The practice screen's states: set up, count in, sing, pause, see the
 * result. The microphone's state rides along, because it decides what can
 * start and it can stop a song by going away. Pure: the view dispatches and
 * reacts to what comes back.
 */

export type PracticePhase = 'setup' | 'countin' | 'playing' | 'paused' | 'result' | 'stopped';

/** off: not asked yet. lost: it was on and went away (unplugged, or taken by another app). */
export type MicState = 'off' | 'asking' | 'on' | 'denied' | 'missing' | 'failed' | 'lost';

export interface PracticeState {
  readonly phase: PracticePhase;
  readonly mic: MicState;
  /** The number on screen while counting in: 3, 2, 1. */
  readonly count: number;
  /** Why it is paused: the person did it, or the microphone went. */
  readonly pausedBy: 'person' | 'mic' | null;
}

export type PracticeEvent =
  | { readonly type: 'mic'; readonly mic: MicState }
  | { readonly type: 'start' }
  /** One beat of the count-in. */
  | { readonly type: 'beat' }
  /** Space, or the play button. */
  | { readonly type: 'toggle' }
  | { readonly type: 'end' }
  | { readonly type: 'retry' }
  /** A phrase was chosen: from the result it sings again; otherwise the song only moves. */
  | { readonly type: 'jump' }
  | { readonly type: 'stop' };

export const COUNT_FROM = 3;

export const INITIAL_PRACTICE: PracticeState = { phase: 'setup', mic: 'off', count: COUNT_FROM, pausedBy: null };

const countIn = (state: PracticeState): PracticeState => ({ ...state, phase: 'countin', count: COUNT_FROM, pausedBy: null });

export function practiceReducer(state: PracticeState, event: PracticeEvent): PracticeState {
  if (state.phase === 'stopped') {
    return state;
  }
  switch (event.type) {
    case 'mic': {
      const next = { ...state, mic: event.mic };
      if (event.mic !== 'on' && (state.phase === 'playing' || state.phase === 'countin')) {
        return { ...next, phase: 'paused', pausedBy: 'mic' };
      }
      return next;
    }
    case 'start':
      return state.phase === 'setup' && state.mic === 'on' ? countIn(state) : state;
    case 'beat':
      if (state.phase !== 'countin') {
        return state;
      }
      return state.count > 1 ? { ...state, count: state.count - 1 } : { ...state, phase: 'playing', count: 0 };
    case 'toggle':
      if (state.phase === 'playing' || state.phase === 'countin') {
        return { ...state, phase: 'paused', pausedBy: 'person' };
      }
      if (state.phase === 'paused') {
        return state.mic === 'on' ? countIn(state) : state;
      }
      return state;
    case 'end':
      return state.phase === 'playing' ? { ...state, phase: 'result', pausedBy: null } : state;
    case 'retry':
    case 'jump':
      if (state.phase === 'result' || (event.type === 'retry' && state.phase === 'paused')) {
        return state.mic === 'on' ? countIn(state) : { ...state, phase: 'setup', pausedBy: null };
      }
      return state;
    case 'stop':
      return { ...state, phase: 'stopped' };
  }
}
