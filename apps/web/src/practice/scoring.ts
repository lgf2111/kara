/**
 * Singing judged against a score: the notes of one part laid on the song's
 * clock, and a judge that hears the person's pitch frame by frame and scores
 * each note on pitch and on timing.
 *
 * Pitch is compared by pitch class, so a voice an octave (or two) away from
 * the score still sings the right note. A frame within {@link FULL_CENTS} is
 * full credit and within {@link PARTIAL_CENTS} half. A note's pitch is the
 * share of it held in tune, so a long note is judged on how much of it was
 * held, not on its first moment. Its timing is how close to the note's start
 * the person came in, with room for the fit's drift. Notes in a stretch the
 * fit could not match are never judged. Pure: the page feeds it, tests drive it.
 */

import { groupPhrases } from '../score/phrases.ts';
import type { ScoreNote } from '../score/smf.ts';
import { applyMap, type TimeMap } from '../score/timemap.ts';

/** Within this many cents of the note (in any octave): full credit. */
export const FULL_CENTS = 50;
/** Within this many: half credit. Further is a miss. */
export const PARTIAL_CENTS = 100;
/** How far the fitted map may drift from the recording, in seconds. */
export const DRIFT_SECONDS = 0.07;
/** Coming in this close to a note's start (plus the drift) is on time. */
export const ONSET_SECONDS = 0.15;
const ONSET_FULL = ONSET_SECONDS + DRIFT_SECONDS;
/** Coming in this late, or later, earns nothing for timing. */
export const ONSET_ZERO_SECONDS = 0.6;
/** A note held in tune for at least this share of it is lit as hit. */
export const HIT_SHARE = 0.5;
/** Pitch is most of a note's score; timing is the rest. */
const PITCH_WEIGHT = 0.75;
/** A phrase under this score is offered to sing again. */
export const RETRY_BELOW = 60;
const MAX_RETRY = 3;
/** The longest one frame may stand for, so a stall is not a held note. */
const MAX_FRAME_SECONDS = 0.1;
/** A jump in the clock bigger than this, or any step back, is a seek. */
const SEEK_SECONDS = 0.5;

/** One note to sing, on the song's clock. */
export interface LaneNote {
  readonly start: number;
  readonly end: number;
  /** The note to sing, already moved to the song's key and the person's key. */
  readonly midi: number;
  /** Which phrase it belongs to. */
  readonly phrase: number;
  /** In a stretch where the score does not match the recording: shown, never judged. */
  readonly excluded: boolean;
}

export interface LanePhrase {
  readonly start: number;
  readonly end: number;
  /** Index of its first note, and how many it has. */
  readonly first: number;
  readonly count: number;
  /** Every note in it is excluded. */
  readonly excluded: boolean;
}

/** A stretch of the song (its own seconds) that is not judged. */
export type Stretch = readonly [number, number];

export interface PracticeTrack {
  readonly notes: readonly LaneNote[];
  readonly phrases: readonly LanePhrase[];
  /** The weak stretches on the song's clock, for the lane to grey out. */
  readonly weak: readonly Stretch[];
}

/**
 * The notes of a part on the song's clock. `weak` is in the score's seconds,
 * as the fit keeps it; `transpose` is added to every note (the fit's key
 * change plus the person's key setting).
 */
export function buildTrack(
  notes: readonly ScoreNote[],
  map: TimeMap,
  weak: readonly Stretch[],
  transpose: number,
): PracticeTrack {
  const sorted = [...notes].sort((left, right) => left.start - right.start);
  const phrases = groupPhrases(sorted);
  const inWeak = (note: ScoreNote): boolean => weak.some(([from, to]) => note.start < to && note.end > from);
  const phraseOf = new Int32Array(sorted.length);
  phrases.forEach((phrase, index) => {
    phraseOf.fill(index, phrase.first, phrase.first + phrase.count);
  });
  const laid: LaneNote[] = sorted.map((note, index) => {
    const start = applyMap(map, note.start);
    return {
      start,
      end: Math.max(start + 0.02, applyMap(map, note.end)),
      midi: note.midi + transpose,
      phrase: phraseOf[index] ?? 0,
      excluded: inWeak(note),
    };
  });
  return {
    notes: laid,
    phrases: phrases.map((phrase) => {
      const own = laid.slice(phrase.first, phrase.first + phrase.count);
      return {
        start: own[0]?.start ?? 0,
        end: Math.max(...own.map((note) => note.end)),
        first: phrase.first,
        count: phrase.count,
        excluded: own.every((note) => note.excluded),
      };
    }),
    weak: weak.map(([from, to]) => [applyMap(map, from), applyMap(map, to)] as const),
  };
}

/** How far `sung` is from `target` in cents, by pitch class: -600 to 600. */
export function foldedCents(sung: number, target: number): number {
  const semitones = sung - target;
  return (semitones - 12 * Math.round(semitones / 12)) * 100;
}

/** `sung` moved by whole octaves to sit nearest `target`. */
export const nearestOctave = (sung: number, target: number): number => target + foldedCents(sung, target) / 100;

/** The credit one frame earns against a note: 1, 0.5 or 0. */
export function pitchCredit(cents: number): number {
  const off = Math.abs(cents);
  return off <= FULL_CENTS ? 1 : off <= PARTIAL_CENTS ? 0.5 : 0;
}

/** The credit for coming in `error` seconds from a note's start; null for never. */
export function onsetCredit(error: number | null): number {
  if (error === null || !Number.isFinite(error)) {
    return 0;
  }
  const off = Math.abs(error);
  if (off <= ONSET_FULL) {
    return 1;
  }
  return off >= ONSET_ZERO_SECONDS ? 0 : (ONSET_ZERO_SECONDS - off) / (ONSET_ZERO_SECONDS - ONSET_FULL);
}

/** How one note went. All shares are 0 to 1. */
export interface NoteResult {
  /** The share of the note held in tune. */
  readonly pitch: number;
  readonly timing: number;
  readonly score: number;
  readonly hit: boolean;
}

/** What the lane draws for a note at this moment. */
export interface NoteLight {
  /** 0 to 1 of the note held in tune so far. */
  readonly held: number;
  /** Null until the note is over (or when it is excluded or was skipped). */
  readonly result: NoteResult | null;
}

export interface PracticeSummary {
  /** Out of 100, over the notes that were judged. */
  readonly score: number;
  readonly pitch: number;
  readonly timing: number;
  /** Rises by up to 100 for each note. */
  readonly points: number;
  readonly judged: number;
  readonly hits: number;
  readonly streak: number;
  readonly bestStreak: number;
  /** Notes in weak stretches, never judged. */
  readonly excluded: number;
  /** Each phrase's score out of 100, or null when none of it was judged. */
  readonly phrases: readonly (number | null)[];
  readonly bestPhrase: number | null;
  /** Phrases to sing again, worst first. */
  readonly retry: readonly number[];
}

export interface Judge {
  /** One reading of the microphone at song time `at`: fractional MIDI, or null for no clear pitch. */
  feed(at: number, midi: number | null): void;
  /** The clock moved by a seek: notes from `at` on are sung again, notes skipped are not judged. */
  jump(at: number): void;
  light(index: number): NoteLight;
  summary(): PracticeSummary;
  /** The note being sung at `at`, or the next one; -1 after the last. */
  targetAt(at: number): number;
}

interface Slot {
  held: number;
  onset: number | null;
  /** A frame fell in the note's window since it was last reset. */
  seen: boolean;
  result: NoteResult | null;
}

const mean = (values: readonly number[]): number =>
  values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;

export function createJudge(notes: readonly LaneNote[], phrases: readonly LanePhrase[]): Judge {
  const slots: Slot[] = notes.map(() => ({ held: 0, onset: null, seen: false, result: null }));
  let lastAt: number | null = null;
  let streak = 0;
  let bestStreak = 0;
  /** Notes before this index are finished with (judged, skipped or excluded). */
  let cursor = 0;

  const finish = (index: number): void => {
    const note = notes[index];
    const slot = slots[index];
    if (note === undefined || slot === undefined) {
      return;
    }
    if (note.excluded || !slot.seen) {
      slot.result = null;
      return;
    }
    const pitch = Math.min(1, slot.held / Math.max(0.02, note.end - note.start));
    const timing = pitch > 0 ? onsetCredit(slot.onset === null ? null : slot.onset - note.start) : 0;
    const hit = pitch >= HIT_SHARE;
    slot.result = { pitch, timing, score: PITCH_WEIGHT * pitch + (1 - PITCH_WEIGHT) * timing, hit };
    streak = hit ? streak + 1 : 0;
    bestStreak = Math.max(bestStreak, streak);
  };

  const closesAt = (note: LaneNote): number => Math.max(note.end + DRIFT_SECONDS, note.start + ONSET_ZERO_SECONDS);

  const firstFrom = (at: number): number => {
    let index = 0;
    while (index < notes.length && closesAt(notes[index] as LaneNote) < at) {
      index += 1;
    }
    return index;
  };

  return {
    feed(at, midi) {
      if (!Number.isFinite(at)) {
        return;
      }
      if (lastAt !== null && (at < lastAt - 0.02 || at - lastAt > SEEK_SECONDS)) {
        this.jump(at);
      }
      const step = lastAt === null ? 1 / 60 : Math.min(MAX_FRAME_SECONDS, Math.max(0, at - lastAt));
      lastAt = at;
      // Which note this frame holds: the one it is inside, or the nearest within the drift.
      let holder = -1;
      let distance = Infinity;
      for (let index = cursor; index < notes.length; index += 1) {
        const note = notes[index] as LaneNote;
        if (note.start - ONSET_FULL > at) {
          break;
        }
        const slot = slots[index] as Slot;
        if (note.excluded) {
          continue;
        }
        if (slot.result !== null) {
          // Reached again after a seek back: this is a new attempt at it.
          slot.result = null;
          slot.held = 0;
          slot.onset = null;
        }
        if (at >= note.start - ONSET_FULL) {
          slot.seen = true;
        }
        if (midi !== null && slot.onset === null && at <= note.start + ONSET_ZERO_SECONDS && pitchCredit(foldedCents(midi, note.midi)) > 0) {
          slot.onset = at;
        }
        const away = at < note.start ? note.start - at : at > note.end ? at - note.end : 0;
        if (away <= DRIFT_SECONDS && away < distance) {
          distance = away;
          holder = index;
        }
      }
      if (holder >= 0 && midi !== null) {
        const note = notes[holder] as LaneNote;
        (slots[holder] as Slot).held += step * pitchCredit(foldedCents(midi, note.midi));
      }
      while (cursor < notes.length && closesAt(notes[cursor] as LaneNote) < at) {
        if ((slots[cursor] as Slot).result === null) {
          finish(cursor);
        }
        cursor += 1;
      }
    },
    jump(at) {
      // Half-sung notes are forgotten. A note already judged keeps its result
      // until it is reached and sung again, so a jump back to one phrase does
      // not wipe the ones after it.
      for (const slot of slots) {
        if (slot.result === null) {
          slot.held = 0;
          slot.onset = null;
          slot.seen = false;
        }
      }
      cursor = firstFrom(at);
      lastAt = at;
      streak = 0;
    },
    light(index) {
      const note = notes[index];
      const slot = slots[index];
      if (note === undefined || slot === undefined) {
        return { held: 0, result: null };
      }
      return { held: Math.min(1, slot.held / Math.max(0.02, note.end - note.start)), result: slot.result };
    },
    summary() {
      const judged = slots.flatMap((slot) => (slot.result === null ? [] : [slot.result]));
      const byPhrase = phrases.map((phrase) => {
        const own = slots.slice(phrase.first, phrase.first + phrase.count).flatMap((slot) => (slot.result === null ? [] : [slot.result.score]));
        return own.length === 0 ? null : Math.round(mean(own) * 100);
      });
      let bestPhrase: number | null = null;
      byPhrase.forEach((score, index) => {
        if (score !== null && (bestPhrase === null || score > (byPhrase[bestPhrase] ?? -1))) {
          bestPhrase = index;
        }
      });
      const retry = byPhrase
        .flatMap((score, index) => (score !== null && score < RETRY_BELOW ? [{ score, index }] : []))
        .sort((left, right) => left.score - right.score || left.index - right.index)
        .slice(0, MAX_RETRY)
        .map((entry) => entry.index);
      return {
        score: Math.round(mean(judged.map((result) => result.score)) * 100),
        pitch: Math.round(mean(judged.map((result) => result.pitch)) * 100),
        timing: Math.round(mean(judged.map((result) => result.timing)) * 100),
        points: Math.round(judged.reduce((sum, result) => sum + result.score * 100, 0)),
        judged: judged.length,
        hits: judged.filter((result) => result.hit).length,
        streak,
        bestStreak,
        excluded: notes.filter((note) => note.excluded).length,
        phrases: byPhrase,
        bestPhrase,
        retry,
      };
    },
    targetAt(at) {
      for (let index = 0; index < notes.length; index += 1) {
        if ((notes[index] as LaneNote).end >= at) {
          return index;
        }
      }
      return -1;
    },
  };
}
