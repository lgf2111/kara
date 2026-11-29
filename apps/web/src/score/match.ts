/**
 * Which phrase of a part each lyric unit is sung in, found by size. A unit is
 * a line, or a bracketed stretch of a line that the other part sings; its size
 * is the characters or syllables it has, and a phrase's size is its notes. The
 * units and the phrases are walked together in time order, and the walk that
 * leaves the least size mismatch wins. A unit may take several phrases, and
 * several units may share one phrase; a phrase or a unit may also be left out,
 * at a price, so one stray phrase does not push everything after it out of place.
 */

import { singUnits } from './chars.ts';
import { coverNotes, type Cover, type ScorePhrase } from './phrases.ts';
import type { ScoreNote } from './smf.ts';

/** The most phrases one unit may span, and the most units one phrase may hold. */
const MAX_GROUP = 4;
/** Added for each extra phrase or unit in a group, so a plain one-to-one match wins a tie. */
const GROUP_PENALTY = 0.5;
/** What leaving a phrase or a unit out costs, before its size: more than a small mismatch, less than a big one. */
/** What a note beyond the unit's size costs, against 1 for a note short of it. */
const OVER_NOTES = 1;
/** With as many units as phrases, in-order pairing stands while each unit is within this many notes, or this share of its phrase, of its size. */
const IN_ORDER_SLACK = 2;
const IN_ORDER_SHARE = 0.4;
const SKIP_BASE = 4;
const SKIP_PER_SIZE = 0.25;

/** A note held for several syllables is rarer than a syllable held over several notes, so too many notes cost less than too few. */
const mismatch = (size: number, notes: number): number => (notes > size ? OVER_NOTES * (notes - size) : size - notes);

/** How many units a text is sung in. Never less than one. */
const sizeOf = (text: string): number => Math.max(1, singUnits(text).length);

interface Step {
  /** The state this one was reached from, and how. */
  readonly item: number;
  readonly phrase: number;
}

/** Free seconds between a unit and the stretch it is known to be sung near, then {@link NEAR_PER_SECOND} for each more. */
const NEAR_SLACK = 1.5;
const NEAR_PER_SECOND = 2;

/** One piece of lyrics to place. */
export interface MatchItem {
  readonly text: string;
  /** When it is already known to be sung around then (the score's seconds), as the other part's words of the same line are. */
  readonly near?: {
    readonly start: number;
    readonly end: number;
    /** True when this unit comes after words of that stretch in the text, so it is not sung before it begins. */
    readonly after: boolean;
  };
}

/**
 * Which notes each of `items` covers, in order, matched by size (see the top
 * of this file). A unit left out is given the one note where the previous one
 * ended, so it still shows. Every unit gets a cover.
 */
export function matchPhrases(items: readonly MatchItem[], notes: readonly ScoreNote[], phrases: readonly ScorePhrase[]): readonly Cover[] {
  const noteCount = notes.length;
  const texts = items.map((item) => item.text);
  const n = texts.length;
  const p = phrases.length;
  if (n === 0 || noteCount === 0) {
    return [];
  }
  if (p === 0) {
    return coverNotes(texts, noteCount, phrases);
  }
  const size = texts.map(sizeOf);
  if (n === p) {
    // As many units as phrases: in order, unless a unit is clearly the wrong size even for this part's own density of notes.
    const density = noteCount / size.reduce((sum, each) => sum + each, 0);
    if (size.every((each, at) => Math.abs(each * density - (phrases[at]?.count ?? 0)) <= Math.max(IN_ORDER_SLACK, IN_ORDER_SHARE * (phrases[at]?.count ?? 0)))) {
      return coverNotes(texts, noteCount, phrases);
    }
  }
  const held = phrases.map((phrase) => phrase.count);
  /** How far a unit is from where it is known to be sung, when it covers notes `from` up to `to`. */
  const far = (unit: number, from: number, to: number): number => {
    const near = items[unit]?.near;
    if (near === undefined) {
      return 0;
    }
    const begins = notes[from]?.start ?? 0;
    const gap = Math.max(0, near.start - (notes[to - 1]?.end ?? 0), begins - near.end);
    const early = near.after ? Math.max(0, near.start - NEAR_SLACK - begins) : 0;
    return NEAR_PER_SECOND * (Math.max(0, gap - NEAR_SLACK) + early);
  };
  /** Where each of the units `first` up to `last` is when they share `phrase`, by their sizes. */
  const share = (phrase: number, first: number, last: number): Cover[] => {
    const only = phrases[phrase];
    const count = only?.count ?? 1;
    const total = size.slice(first, last).reduce((sum, each) => sum + each, 0);
    let cut = 0;
    return size.slice(first, last).map((each, at) => {
      const begin = Math.min(count - 1, Math.round((count * cut) / total));
      cut += each;
      const end = first + at === last - 1 ? count : Math.max(begin + 1, Math.round((count * cut) / total));
      return { from: (only?.first ?? 0) + begin, to: (only?.first ?? 0) + Math.min(count, end) };
    });
  };
  const width = p + 1;
  const best = new Float64Array((n + 1) * width).fill(Infinity);
  const from: (Step | undefined)[] = Array.from({ length: (n + 1) * width }, () => undefined);
  best[0] = 0;
  const reach = (item: number, phrase: number, cost: number, fromItem: number, fromPhrase: number): void => {
    const at = item * width + phrase;
    if (cost < (best[at] ?? Infinity)) {
      best[at] = cost;
      from[at] = { item: fromItem, phrase: fromPhrase };
    }
  };
  for (let item = 0; item <= n; item += 1) {
    for (let phrase = 0; phrase <= p; phrase += 1) {
      const here = best[item * width + phrase] ?? Infinity;
      if (here === Infinity) {
        continue;
      }
      if (item < n) {
        reach(item + 1, phrase, here + SKIP_BASE + SKIP_PER_SIZE * (size[item] ?? 1), item, phrase);
      }
      if (phrase < p) {
        reach(item, phrase + 1, here + SKIP_BASE + SKIP_PER_SIZE * (held[phrase] ?? 1), item, phrase);
      }
      if (item < n && phrase < p) {
        // One unit over one or more phrases.
        let notesHeld = 0;
        for (let k = 1; k <= MAX_GROUP && phrase + k <= p; k += 1) {
          notesHeld += held[phrase + k - 1] ?? 0;
          const first = phrases[phrase]?.first ?? 0;
          const last = phrases[phrase + k - 1];
          const apart = far(item, first, (last?.first ?? 0) + (last?.count ?? 1));
          reach(item + 1, phrase + k, here + mismatch(size[item] ?? 1, notesHeld) + GROUP_PENALTY * (k - 1) + apart, item, phrase);
        }
        // Several units in one phrase.
        let sized = size[item] ?? 1;
        for (let m = 2; m <= MAX_GROUP && item + m <= n; m += 1) {
          sized += size[item + m - 1] ?? 1;
          const apart = share(phrase, item, item + m).reduce((sum, cover, at) => sum + far(item + at, cover.from, cover.to), 0);
          reach(item + m, phrase + 1, here + mismatch(sized, held[phrase] ?? 0) + GROUP_PENALTY * (m - 1) + apart, item, phrase);
        }
      }
    }
  }
  // Walk back from the end, noting which units landed on which phrases.
  const covers: (Cover | undefined)[] = Array.from({ length: n }, () => undefined);
  let item = n;
  let phrase = p;
  while (item > 0 || phrase > 0) {
    const step = from[item * width + phrase];
    if (step === undefined) {
      return coverNotes(texts, noteCount, phrases);
    }
    const units = item - step.item;
    const spanned = phrase - step.phrase;
    if (units === 1 && spanned >= 1) {
      const first = phrases[step.phrase];
      const last = phrases[phrase - 1];
      covers[step.item] = { from: first?.first ?? 0, to: (last?.first ?? 0) + (last?.count ?? 1) };
    } else if (units >= 2 && spanned === 1) {
      share(step.phrase, step.item, item).forEach((cover, at) => {
        covers[step.item + at] = cover;
      });
    }
    item = step.item;
    phrase = step.phrase;
  }
  let reached = 0;
  return covers.map((cover) => {
    if (cover === undefined) {
      const lone = Math.min(reached, noteCount - 1);
      return { from: lone, to: lone + 1 };
    }
    reached = cover.to;
    return cover;
  });
}
