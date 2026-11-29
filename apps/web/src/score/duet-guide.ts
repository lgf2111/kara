/**
 * What the duet helper is told about a score: every note of both parts on the
 * song's clock and in the recording's key, part A as Voice 1 and part B as
 * Voice 2. The helper then decides who sings each line from the score.
 */

import type { DuetGuideNote } from '../../../extension/src/audio/duet-client.ts';
import type { DuetMix, DuetStatus } from '../../../extension/src/audio/duet.ts';
import { QUIETER, type DuetChoice } from '../lyrics/singers.ts';
import { buildTrack } from '../practice/scoring.ts';
import { effectiveMap, partNotes, type SongScore } from './store.ts';

/** The guide, or null when the score has not both parts placed on the song. */
export function duetGuide(score: SongScore): DuetGuideNote[] | null {
  if (score.map === null || score.a === null || score.b === null) {
    return null;
  }
  const map = effectiveMap(score);
  const transpose = score.fit?.transpose ?? 0;
  const part = (which: 'a' | 'b', voice: 1 | 2): DuetGuideNote[] =>
    buildTrack(partNotes(score, which), map, [], transpose)
      .notes.filter((note) => note.end > Math.max(0, note.start))
      // The helper refuses a guide with a pitch outside MIDI's range.
      .map((note) => ({ voice, start: Math.max(0, note.start), end: note.end, midi: Math.min(127, Math.max(0, note.midi)) }));
  const one = part('a', 1);
  const two = part('b', 2);
  return one.length > 0 && two.length > 0 ? [...one, ...two] : null;
}

/** The person's own part silent, the other part as they set it on the card. */
export function duetMixFor(choice: DuetChoice): DuetMix {
  const other = choice.other === 'on' ? 1 : choice.other === 'quieter' ? QUIETER : 0;
  const levels: [number, number] =
    choice.mine === 'A' ? [1, other] : choice.mine === 'B' ? [other, 1] : [1, 1];
  return {
    levels,
    muted: [choice.mine === 'A', choice.mine === 'B'],
    soloed: [false, false],
  };
}

/** The helper's line, with its running count while it works ("Mapping who sings when: 40 of 256"). */
export function duetStatusText(duet: DuetStatus | undefined): string {
  const detail = duet?.detail ?? '';
  const progress = duet?.state === 'preparing' ? duet.progress : null;
  return progress !== null && progress.total > 1 && detail !== ''
    ? `${detail}: ${Math.min(progress.done, progress.total)} of ${progress.total}`
    : detail;
}
