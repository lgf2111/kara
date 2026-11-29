/**
 * Which tracks of a score are the two singers and which are the band. The
 * guess comes from the track names first, and from the shape of the notes
 * (one voice at a time, in a singing range) when the names say nothing.
 */

import type { MidiTrack } from './smf.ts';

/** Which track plays each part, by its index in the score. null for none. */
export interface PartChoice {
  readonly a: number | null;
  readonly b: number | null;
}

export interface PartGuess extends PartChoice {
  /** "mf" when the names said male and female, so the screen can say so. */
  readonly names: 'ab' | 'mf';
}

const MALE = /tenor|baritone|\bmale\b|\bman\b|\bboy\b|\bm\b|男/iu;
const FEMALE = /soprano|\balto\b|mezzo|female|woman|\bgirl\b|\blady\b|\bf\b|女/iu;
const BAND = /piano|guitar|drum|perc|string|synth|pad|organ|harp|violin|cello|brass|horn|flute|bass|accomp|backing|chord/iu;

/** At least this many notes for a track to be a voice. */
const MIN_VOICE_NOTES = 8;
/** The range a singing line sits in, as MIDI notes (median). */
const LOW_MEDIAN = 40;
const HIGH_MEDIAN = 90;
/** The share of notes that must be sung one at a time. */
const MIN_SINGLE_SHARE = 0.9;

/** The share of notes that do not overlap the next one by more than a moment. */
function singleShare(track: MidiTrack): number {
  let single = 0;
  track.notes.forEach((note, index) => {
    const next = track.notes[index + 1];
    if (next === undefined || next.start >= note.end - 0.05) {
      single += 1;
    }
  });
  return track.notes.length === 0 ? 0 : single / track.notes.length;
}

const median = (values: readonly number[]): number =>
  [...values].sort((left, right) => left - right)[Math.floor(values.length / 2)] ?? 0;

/** True when the track could be a person singing. */
export function looksSung(track: MidiTrack): boolean {
  return (
    !track.drums &&
    track.notes.length >= MIN_VOICE_NOTES &&
    singleShare(track) >= MIN_SINGLE_SHARE &&
    median(track.notes.map((note) => note.midi)) >= LOW_MEDIAN &&
    median(track.notes.map((note) => note.midi)) <= HIGH_MEDIAN
  );
}

export function guessParts(tracks: readonly MidiTrack[]): PartGuess {
  const voices = tracks.filter(looksSung);
  const male = voices.find((track) => MALE.test(track.name));
  const female = voices.find((track) => FEMALE.test(track.name));
  if (male !== undefined || female !== undefined) {
    return { a: male?.index ?? null, b: female?.index ?? null, names: 'mf' };
  }
  const unnamed = voices.filter((track) => !BAND.test(track.name));
  return { a: unnamed[0]?.index ?? null, b: unnamed[1]?.index ?? null, names: 'ab' };
}
