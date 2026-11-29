/**
 * Pasted lyrics, read into the lines a person will see and sing.
 *
 * Nothing here knows about audio. A blank line ends a section; a line that is
 * only a label in brackets ("[Chorus]", "(Verse 2)") is a section heading the
 * singer does not sing, so it ends a section too and is not a line of its own.
 * Every other line is kept as it was typed, in the order it was typed, so a
 * chorus pasted three times is three lines that come three times.
 */

import { readPrefix, type Singer } from './singers.ts';

export interface LyricLine {
  readonly text: string;
  /** Which section the line is in, counted from 0. */
  readonly section: number;
  /** Who sings it, when the paste said (`M:`, `[B]`, `Both:`). */
  readonly singer?: Singer;
}

/** The most text a paste may carry, so a stray paste of a whole book stays cheap. */
export const MAX_LYRICS_CHARACTERS = 20_000;
/** The most lines kept from a paste. */
export const MAX_LYRIC_LINES = 400;

const LABEL = /^\s*[[(][^\])]{0,40}[\])]\s*$/u;

export function parseLyrics(text: string): readonly LyricLine[] {
  const lines: LyricLine[] = [];
  let section = 0;
  let open = false;
  for (const raw of text.slice(0, MAX_LYRICS_CHARACTERS).split(/\r\n|\r|\n/u)) {
    const spaced = raw.replace(/\s+/gu, ' ').trim();
    const prefix = readPrefix(spaced);
    const line = prefix === null ? spaced : spaced.slice(prefix.length).trim();
    if (line === '' || LABEL.test(line)) {
      if (open) {
        section += 1;
        open = false;
      }
      continue;
    }
    lines.push(prefix === null ? { text: line, section } : { text: line, section, singer: prefix.singer });
    open = true;
    if (lines.length === MAX_LYRIC_LINES) {
      break;
    }
  }
  return lines;
}

/** Letters with their accents taken off, which is how the lyrics model spells. */
function plainLetters(text: string): string {
  return text.normalize('NFKD').replace(/\p{M}/gu, '');
}

/**
 * A line as the lyrics model spells it: capital A to Z and the apostrophe,
 * words split on anything else. Letters from other alphabets are dropped,
 * which is why {@link latinShare} decides first whether the model is any use.
 */
export function spellWords(text: string): readonly string[] {
  return plainLetters(text)
    .toUpperCase()
    .replace(/[\u2018\u2019\u02bc]/gu, "'")
    .split(/[^A-Z']+/u)
    .map((word) => word.replace(/^'+|'+$/gu, ''))
    .filter((word) => word !== '');
}

/**
 * The share of the letters in the lyrics that are in the Latin alphabet, from
 * 0 to 1. Lyrics with no letters at all count as 0.
 */
export function latinShare(lines: readonly LyricLine[]): number {
  let latin = 0;
  let letters = 0;
  for (const line of lines) {
    for (const character of plainLetters(line.text)) {
      if (/\p{L}/u.test(character)) {
        letters += 1;
        if (/[A-Za-z]/u.test(character)) {
          latin += 1;
        }
      }
    }
  }
  return letters === 0 ? 0 : latin / letters;
}

/** Below this share of Latin letters, the English lyrics model is not offered. */
export const LATIN_NEEDED = 0.8;

/**
 * The share of the letters in the lyrics that are Chinese characters, from 0
 * to 1. Kana and hangul are letters too, so Japanese and Korean lyrics fall
 * short of it.
 */
export function hanShare(lines: readonly LyricLine[]): number {
  let han = 0;
  let letters = 0;
  for (const line of lines) {
    for (const character of line.text) {
      if (/\p{L}/u.test(character)) {
        letters += 1;
        if (/\p{Script=Han}/u.test(character)) {
          han += 1;
        }
      }
    }
  }
  return letters === 0 ? 0 : han / letters;
}

/** Below this share of Chinese characters, the Mandarin lyrics model is not offered. */
export const HAN_NEEDED = 0.8;

/** The languages a lyrics model is made for. */
export type LyricsLanguage = 'english' | 'mandarin';

/** Which lyrics model the text calls for, or null when none is made for it. */
export function lyricsLanguage(lines: readonly LyricLine[]): LyricsLanguage | null {
  if (latinShare(lines) >= LATIN_NEEDED) {
    return 'english';
  }
  return hanShare(lines) >= HAN_NEEDED ? 'mandarin' : null;
}

/**
 * About how long a line takes to sing, in syllables: vowel groups for words in
 * the Latin alphabet, one per character for scripts such as Chinese or
 * Japanese, where a character is a syllable. Never less than one, so a line of
 * "Oh!" still gets a moment.
 */
export function syllables(text: string): number {
  let count = 0;
  for (const word of plainLetters(text).toLowerCase().split(/\s+/u)) {
    const latin = word.replace(/[^a-z]/gu, '');
    if (latin !== '') {
      const groups = latin.match(/[aeiouy]+/gu)?.length ?? 0;
      // A silent final e ("stone") is not a syllable of its own.
      const silent = groups > 1 && /[^aeiouy]e$/u.test(latin) ? 1 : 0;
      count += Math.max(1, groups - silent);
    }
    for (const character of word) {
      if (/\p{L}/u.test(character) && !/[a-z]/u.test(character)) {
        count += 1;
      }
    }
  }
  return Math.max(1, count);
}
