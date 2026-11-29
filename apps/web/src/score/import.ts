/** A picked MIDI file, read into the score kept with a song. */

import { guessParts } from './parts.ts';
import { MAX_MIDI_BYTES, MidiError, parseMidi, type MidiScore } from './smf.ts';
import type { SongScore } from './store.ts';

/** The score kept for a parsed file, with the parts guessed from the track names. */
export function songScoreOf(midi: MidiScore, name: string): SongScore {
  const guess = guessParts(midi.tracks);
  return {
    name,
    duration: midi.duration,
    tracks: midi.tracks
      .filter((track) => track.notes.length > 0)
      .map((track) => ({ index: track.index, name: track.name, drums: track.drums, notes: track.notes })),
    a: guess.a,
    b: guess.b,
    names: guess.names,
    map: null,
    shift: 0,
    fit: null,
  };
}

/** Reads a picked file. Throws a {@link MidiError} whose message can be shown as it is. */
export async function readScoreFile(file: File): Promise<SongScore> {
  if (file.size > MAX_MIDI_BYTES) {
    throw new MidiError(`This file is too big for a MIDI score (more than ${String(MAX_MIDI_BYTES / (1024 * 1024))} MB).`);
  }
  const midi = parseMidi(new Uint8Array(await file.arrayBuffer()));
  const score = songScoreOf(midi, file.name);
  if (score.tracks.length === 0) {
    throw new MidiError('This MIDI file has no notes in it.');
  }
  return score;
}
