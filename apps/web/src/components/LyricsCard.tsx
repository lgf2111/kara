import { Copy, Mic, Minus, Plus, RotateCcw } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { Badge } from '@kara/ui/react/badge';
import { Button } from '@kara/ui/react/button';
import { Label } from '@kara/ui/react/label';
import { Progress } from '@kara/ui/react/progress';
import { Textarea } from '@kara/ui/react/textarea';

import type { ReadySong } from '../../../extension/src/studio/core.ts';
import { DuetSplit } from './DuetSplit.tsx';
import { ScoreRow } from './ScoreRow.tsx';
import type { WeightsSummary } from '../studio/weights.ts';
import { bestFor, pageStorage, type BestScore } from '../practice/best.ts';
import { partNotes, type SongScore } from '../score/store.ts';
import { turnAt } from '../lyrics/duet.ts';
import { formatLrc } from '../lyrics/export.ts';
import { isInterlude, parseLrc } from '../lyrics/lrc.ts';
import { isMixed, otherPart, piecePartsOf, segmentLine, segmentsOn } from '../lyrics/segments.ts';
import {
  modelLanguage,
  timeLyrics,
  type LyricsConnection,
  type TimingProgress,
} from '../lyrics/session.ts';
import {
  cycleSinger,
  isDuet,
  namesFor,
  NO_CHOICE,
  partName,
  vocalsFactor,
  type DuetChoice,
  type OtherPart,
  type Singer,
} from '../lyrics/singers.ts';
import type { LyricsLanguage } from '../lyrics/text.ts';
import {
  edited,
  holdFor,
  nudge,
  NUDGE_SECONDS,
  positionAt,
  resetLine,
  setDuet,
  setOffset,
  setSinger,
  setStart,
  shiftedLines,
  shiftOffset,
  syncOffset,
  wordFills,
  type Position,
  type SongLyrics,
  type TimedLine,
} from '../lyrics/timeline.ts';

const mmss = (seconds: number): string => {
  const whole = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(whole / 60))}:${String(whole % 60).padStart(2, '0')}`;
};

/** What the site has of each language's lyrics model; undefined until asked. */
type Models = Record<LyricsLanguage, WeightsSummary | null | undefined>;

/** Asks the site what it has of each lyrics model. */
function describeModels(connection: LyricsConnection, set: (models: Models) => void): void {
  void Promise.all([connection.describeModel('english'), connection.describeModel('mandarin')]).then(
    ([english, mandarin]) => {
      set({ english, mandarin });
    },
  );
}

const megabytes = (bytes: number): string => `${(bytes / 1_000_000).toFixed(1)} MB`;

/** What the lyrics model would cost, said before anyone presses the button. */
function modelLine(model: WeightsSummary | null | undefined, language: LyricsLanguage | null): string {
  if (model === undefined) {
    return '';
  }
  const mandarin = language === 'mandarin';
  const name = mandarin ? 'Mandarin lyrics model' : 'lyrics model';
  const found = mandarin ? 'These lyrics are in Chinese. ' : '';
  if (model === null) {
    return `${found}This site has no ${name}, so lyrics get rough timing.`;
  }
  if (model.kept) {
    return `${found}The ${name} is on this device.`;
  }
  return model.totalBytes === null
    ? `${found}The first time, Align lyrics downloads the ${name} and keeps it on this device.`
    : `${found}The first time, Align lyrics downloads the ${name} (${megabytes(model.totalBytes)}) and keeps it on this device.`;
}

function progressLine(progress: TimingProgress): { text: string; value: number | null } {
  switch (progress.stage) {
    case 'download': {
      const { doneBytes, totalBytes, fromCache } = progress.progress;
      if (fromCache) {
        return { text: 'Loading the lyrics model from this device…', value: null };
      }
      return {
        text:
          totalBytes === null
            ? `Downloading the lyrics model, once: ${megabytes(doneBytes)}. It is kept on this device.`
            : `Downloading the lyrics model, once: ${megabytes(doneBytes)} of ${megabytes(totalBytes)}. It is kept on this device.`,
        value: totalBytes === null || totalBytes === 0 ? null : Math.round((doneBytes / totalBytes) * 100),
      };
    }
    case 'load':
      return { text: 'Loading the lyrics model…', value: null };
    case 'listen':
      return {
        text: `Listening to the vocal for each line… ${String(Math.round(progress.fraction * 100))}%`,
        value: Math.round(progress.fraction * 100),
      };
    case 'rough':
      return { text: 'Finding where the singing is…', value: null };
  }
}

/** What the card says once the lines are timed. */
function doneLine(lyrics: SongLyrics, askedForModel: boolean, language: LyricsLanguage | null): string {
  const unsure = lyrics.lines.filter((line) => !line.sure).length;
  if (lyrics.method === 'lrc') {
    return `Timestamps from your paste: ${lineCount(lyricLines(lyrics.lines))}. If they run early or late, use Fix timing.`;
  }
  if (lyrics.method === 'score') {
    return `Timed from the score: ${lineCount(lyricLines(lyrics.lines))}. If it runs early or late, adjust the score's match, or use Fix timing.`;
  }
  if (lyrics.method === 'rough') {
    return askedForModel
      ? 'These lyrics could not be matched to the voice, so they have rough timing. Use Fix timing to move a line.'
      : 'Rough timing: the lines are spread over the singing. Use Fix timing to move a line.';
  }
  const lines = `${String(lyrics.lines.length)} ${lyrics.lines.length === 1 ? 'line' : 'lines'}`;
  if (language === 'mandarin') {
    return `Matched ${lines} to the voice, as Chinese. The timing comes from the voice: use Fix timing to move any line that is off.`;
  }
  const voice = 'the voice';
  return unsure === 0
    ? `Matched ${lines} to ${voice}.`
    : `Matched ${lines} to ${voice}. ${String(unsure)} marked “not sure”: check those with Fix timing.`;
}

const LANGUAGES =
  'Matching to the voice is made for English and Chinese (Mandarin) lyrics. Other languages written in the Latin alphabet may line up less closely; other scripts get rough timing.';

/** The lines that are sung, not interlude markers. */
const lyricLines = (lines: readonly TimedLine[]): number =>
  lines.filter((line) => !isInterlude(line.text)).length;

const lineCount = (count: number): string => `${String(count)} ${count === 1 ? 'line' : 'lines'}`;

/** The steps of the buttons that move every timestamped line. */
const OFFSET_STEPS = [-0.5, -0.1, 0.1, 0.5] as const;

/** "Lyrics +1.5 s": how far every timestamped line has been moved. */
function offsetLabel(seconds: number): string {
  const size = Math.abs(seconds);
  const tenths = Math.abs(Math.round(size * 10) - size * 10) < 1e-6;
  const sign = seconds > 0 ? '+' : seconds < 0 ? '−' : '';
  return `Lyrics ${sign}${size.toFixed(tenths ? 1 : 2)} s`;
}

const stepLabel = (step: number): string => `${step > 0 ? '+' : '−'}${Math.abs(step).toFixed(1)} s`;

/** Where the highlight was last put, so a resize can tell what changed. */
interface Placed {
  element: HTMLElement | null;
  index: number;
  key: string;
}

/**
 * Puts the one highlight under the button of line `index`. It glides there
 * from the line it was under, fades in where it lands when it was hidden, and
 * snaps when only the layout moved. Says which of those it was.
 */
function placeHighlight(
  track: HTMLElement,
  pill: HTMLElement,
  index: number,
  quiet: boolean,
  placed: Placed,
): 'moved' | 'resized' | 'none' {
  if (placed.element !== pill) {
    placed.element = pill;
    placed.index = -1;
    placed.key = '';
  }
  const row = index < 0 ? null : track.querySelector<HTMLElement>(`[data-line="${String(index)}"] > button`);
  if (row === null) {
    pill.style.opacity = '0';
    placed.index = -1;
    return 'none';
  }
  const from = track.getBoundingClientRect();
  const to = row.getBoundingClientRect();
  const x = to.left - from.left;
  const y = to.top - from.top;
  const key = [x, y, to.width, to.height].map((value) => Math.round(value)).join(' ');
  const same = index === placed.index;
  if (same && key === placed.key && pill.dataset['quiet'] === String(quiet)) {
    return 'none';
  }
  pill.dataset['glide'] = String(placed.index >= 0 && !same && !reducedMotion());
  pill.dataset['quiet'] = String(quiet);
  pill.style.transform = `translate(${String(x)}px, ${String(y)}px)`;
  pill.style.width = `${String(to.width)}px`;
  pill.style.height = `${String(to.height)}px`;
  pill.style.opacity = '1';
  placed.index = index;
  placed.key = key;
  return same ? 'resized' : 'moved';
}

/**
 * Scrolls the list so line `index` sits in its middle. A move of a few
 * pixels is skipped, so lines that come quickly do not shake the list.
 */
function centreLine(box: HTMLElement, index: number, behavior: ScrollBehavior): void {
  const row = box.querySelector<HTMLElement>(`[data-line="${String(index)}"]`);
  if (row === null) {
    return;
  }
  const middle = row.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop + row.offsetHeight / 2;
  const top = Math.round(Math.min(box.scrollHeight - box.clientHeight, Math.max(0, middle - box.clientHeight / 2)));
  if (Math.abs(top - box.scrollTop) >= 8) {
    box.scrollTo({ top, behavior });
  }
}

/** What the Fix timing chip says for a line's singer, and the part buttons. */
const singerChip = (singer: Singer | undefined, names: 'ab' | 'mf'): string =>
  singer === undefined ? 'None' : singer === 'both' ? 'Both' : partName(singer, names);

const OTHER_PARTS: readonly { readonly value: OtherPart; readonly label: string }[] = [
  { value: 'on', label: 'On' },
  { value: 'quieter', label: 'Quieter' },
  { value: 'off', label: 'Off' },
];

/** The honest limit, said beside the controls it limits. */
const DUET_LIMIT =
  'While the other part sings alone, the song’s vocals follow Other part; the rest of the time they follow the Vocals knob. The vocals hold both singers, so when both sing at once the voices can’t be split here.';

/** The dot that says the same thing in a badge. */
const SINGER_DOT: Readonly<Record<Singer, string>> = {
  A: 'bg-[var(--part-a)]',
  B: 'bg-[var(--part-b)]',
  both: 'bg-[var(--part-both)]',
};

/** The letter that marks a part in the legend and on a swatch, so colour is not the only cue. */
const partLetter = (singer: Singer, names: 'ab' | 'mf'): string =>
  singer === 'both' ? (names === 'mf' ? 'M+F' : 'A+B') : names === 'mf' ? (singer === 'A' ? 'M' : 'F') : singer;

const reducedMotion = (): boolean =>
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// Practice is its own chunk, fetched when a person opens it.
const PracticeView = lazy(() => import('./PracticeView.tsx'));

interface ScoreState {
  readonly score: SongScore | null;
  readonly matching: boolean;
  readonly unsure: boolean;
}

const NO_SCORE: ScoreState = { score: null, matching: false, unsure: false };

type View = 'empty' | 'edit' | 'working' | 'list';

/**
 * Pasted lyrics that follow the song: the empty state, the timing run, and the
 * lines with the one being sung lit.
 *
 * Like the list of songs, this is React's own subtree beside the engine's
 * markup. It reads the studio's clock every frame while it shows lines and
 * re-renders only when the lit line changes. The lyrics are kept in the saved
 * song's note, so they come back when the song is opened again and go when
 * it is removed. They are never sent anywhere.
 */
export function LyricsCard({ lyrics: connecting }: { readonly lyrics: Promise<LyricsConnection> }) {
  const [connection, setConnection] = useState<LyricsConnection | null>(null);
  const [song, setSong] = useState<ReadySong | null>(null);
  const [lyrics, setLyrics] = useState<SongLyrics | null>(null);
  const [view, setView] = useState<View>('empty');
  const [draft, setDraft] = useState('');
  const [progress, setProgress] = useState<TimingProgress | null>(null);
  const [message, setMessage] = useState('');
  const [failure, setFailure] = useState('');
  const [models, setModels] = useState<Models>({ english: undefined, mandarin: undefined });
  const [position, setPosition] = useState<Position>({ current: -1, next: -1 });
  const [follow, setFollow] = useState(true);
  const [fixing, setFixing] = useState(false);
  const [copied, setCopied] = useState(false);
  /** The LRC text to copy by hand when the clipboard refused it. */
  const [byHand, setByHand] = useState<string | null>(null);
  const [now, setNow] = useState(0);
  const [turn, setTurn] = useState<{ now: Singer | undefined; next: Singer | undefined }>({
    now: undefined,
    next: undefined,
  });
  const [scoreState, setScoreState] = useState<ScoreState>(NO_SCORE);
  const [practising, setPractising] = useState(false);
  const [adjustRequest, setAdjustRequest] = useState(0);
  /** My part when there are no lyrics to keep it in. */
  const [looseChoice, setLooseChoice] = useState<DuetChoice>(NO_CHOICE);
  const [best, setBest] = useState<BestScore | null>(null);
  const [slots, setSlots] = useState<{ entry: HTMLElement | null; stage: HTMLElement | null }>({ entry: null, stage: null });
  const practiceButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const scroller = useRef<HTMLDivElement>(null);
  const handBox = useRef<HTMLTextAreaElement>(null);
  const copiedTimer = useRef<number>(0);
  const track = useRef<HTMLDivElement>(null);
  const pill = useRef<HTMLDivElement>(null);
  const placed = useRef<Placed>({ element: null, index: -1, key: '' });
  const following = useRef(follow);
  const run = useRef(0);
  const ids = { title: useId(), field: useId(), hint: useId(), languages: useId(), hand: useId() };
  const timedPaste = useMemo(() => parseLrc(draft), [draft]);
  const shifted = useMemo(() => (lyrics === null ? [] : shiftedLines(lyrics)), [lyrics]);
  const hold = lyrics === null ? 0 : holdFor(lyrics);
  const names = lyrics?.names ?? 'ab';
  const choice = lyrics?.duet ?? (lyrics === null ? looseChoice : NO_CHOICE);
  const duet = lyrics !== null && isDuet(lyrics.lines);
  // While practising, the practice screen sets the vocals itself.
  const gating = view === 'list' && duet && !practising;
  // Brackets in a duet are the other singer's words; see segments.ts for when this applies.
  const segmenting = lyrics !== null && segmentsOn(lyrics.lines, choice.mine);
  const lineSegments = useMemo(
    () => (lyrics === null || !segmenting ? [] : lyrics.lines.map((line) => segmentLine(line.text, line.singer))),
    [lyrics, segmenting],
  );
  const showLegend = lineSegments.some((segments) => segments !== null);
  const mixedNow = isMixed(lineSegments[position.current] ?? null);
  /** Sets the sweep on the words of the lit line; re-pointed at every render. */
  const paintWords = useRef<(index: number, seconds: number) => void>(() => undefined);
  paintWords.current = (index, seconds) => {
    const line = shifted[index];
    const box = track.current;
    if (line?.words === undefined || box === null) {
      return;
    }
    const fills = wordFills(line, seconds, !reducedMotion());
    box.querySelectorAll<HTMLElement>(`[data-line="${String(index)}"] .lyric-word`).forEach((word, at) => {
      const fill = (fills[at] ?? 0).toFixed(3);
      if (word.dataset['fill'] !== fill) {
        word.dataset['fill'] = fill;
        word.style.setProperty('--fill', fill);
      }
    });
  };

  useEffect(() => {
    let live = true;
    void connecting.then((from) => {
      if (live) {
        setConnection(from);
      }
    });
    return () => {
      live = false;
    };
  }, [connecting]);

  // A new song empties the card, then brings back the lyrics kept with it.
  useEffect(() => {
    if (connection === null) {
      return;
    }
    return connection.onSong((next) => {
      run.current += 1;
      const mine = run.current;
      setSong(next);
      setLyrics(null);
      setView('empty');
      setDraft('');
      setProgress(null);
      setMessage('');
      setFailure('');
      setFixing(false);
      setFollow(true);
      setPosition({ current: -1, next: -1 });
      setPractising(false);
      setLooseChoice(NO_CHOICE);
      setBest(null);
      if (next === null) {
        return;
      }
      const storage = pageStorage();
      setBest(storage === null ? null : bestFor(storage, next.songId));
      void connection.load(next.songId).then((kept) => {
        if (mine !== run.current || kept === null) {
          return;
        }
        setLyrics(kept);
        setView('list');
      });
      describeModels(connection, mine === run.current ? setModels : () => undefined);
    });
  }, [connection]);

  // The lit line follows the clock: play, pause, a seek, a restart.
  useEffect(() => {
    if (connection === null || lyrics === null || view !== 'list') {
      return;
    }
    let frame = 0;
    let last: Position = { current: -2, next: -2 };
    let lastSecond = -1;
    let lastTurn = '';
    let lastGate = Number.NaN;
    const tick = (): void => {
      const seconds = connection.position();
      const next = positionAt(shifted, seconds, hold);
      if (next.current !== last.current || next.next !== last.next) {
        last = next;
        setPosition(next);
      }
      paintWords.current(next.current, seconds);
      const said = turnAt(shifted, seconds, hold, next);
      const key = `${said.now ?? '-'} ${said.next?.singer ?? '-'}`;
      if (key !== lastTurn) {
        lastTurn = key;
        setTurn({ now: said.now, next: said.next?.singer });
      }
      if (gating) {
        const gate = vocalsFactor(said.now, choice);
        if (gate !== lastGate) {
          lastGate = gate;
          connection.setVocalsGate(gate);
        }
      }
      const second = Math.floor(seconds * 10);
      if (second !== lastSecond) {
        lastSecond = second;
        setNow(seconds);
      }
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [connection, lyrics, shifted, hold, view, gating, choice]);

  // Without a duet to follow, the vocals are left as the Vocals knob has them.
  useEffect(() => {
    if (!gating && !practising) {
      connection?.setVocalsGate(1);
    }
  }, [connection, gating, practising]);

  // The page's slots for the Practice button and the practice screen.
  useEffect(() => {
    setSlots({ entry: document.getElementById('practiceEntry'), stage: document.getElementById('practiceStage') });
  }, []);

  // While practising, the practice screen takes the studio's place.
  useEffect(() => {
    const mixer = document.getElementById('mixer');
    if (mixer === null) {
      return;
    }
    if (practising) {
      mixer.dataset['practice'] = 'true';
      document.getElementById('practiceStage')?.scrollIntoView({ block: 'start', behavior: 'auto' });
    } else {
      delete mixer.dataset['practice'];
      if (returnFocus.current) {
        returnFocus.current = false;
        practiceButton.current?.focus();
      }
    }
    return () => {
      delete mixer.dataset['practice'];
    };
  }, [practising]);

  // A new best is shown on the button as soon as it is set.
  useEffect(() => {
    const read = (): void => {
      const storage = pageStorage();
      setBest(storage === null || song === null ? null : bestFor(storage, song.songId));
    };
    window.addEventListener('kara-practice-best', read);
    return () => {
      window.removeEventListener('kara-practice-best', read);
    };
  }, [song]);

  // One highlight under the lit line, gliding from line to line. It is a
  // single box behind the list, so a change of line moves it instead of
  // switching one row off and another on, and it takes the size of the row
  // it is under, so wrapped lines of any height are covered.
  const quiet = lyrics?.method === 'lrc' && isInterlude(lyrics.lines[position.current]?.text ?? 'line');
  useLayoutEffect(() => {
    if (
      track.current !== null &&
      pill.current !== null &&
      scroller.current !== null &&
      placeHighlight(track.current, pill.current, position.current, quiet, placed.current) === 'resized' &&
      following.current
    ) {
      centreLine(scroller.current, position.current, 'auto');
    }
    if (connection !== null) {
      paintWords.current(position.current, connection.position());
    }
  }, [position.current, quiet, lyrics, fixing, view]);

  useEffect(() => {
    following.current = follow;
  }, [follow]);

  // Keep the lit line in the middle of the list, unless the person has
  // scrolled the list themselves.
  useEffect(() => {
    if (follow && scroller.current !== null && position.current >= 0) {
      centreLine(scroller.current, position.current, reducedMotion() ? 'auto' : 'smooth');
    }
  }, [follow, position.current, view, lyrics]);

  // A change of width or Fix timing moves the rows: the highlight snaps to
  // its row's new place and the list is centred again, without animating.
  useEffect(() => {
    const box = scroller.current;
    const rows = track.current;
    const highlight = pill.current;
    if (box === null || rows === null || highlight === null) {
      return;
    }
    const resized = new ResizeObserver(() => {
      const { index } = placed.current;
      if (
        index >= 0 &&
        placeHighlight(rows, highlight, index, highlight.dataset['quiet'] === 'true', placed.current) === 'resized' &&
        following.current
      ) {
        centreLine(box, index, 'auto');
      }
    });
    resized.observe(rows);
    return () => {
      resized.disconnect();
    };
  }, [view, lyrics]);

  const save = useCallback(
    (next: SongLyrics | null): void => {
      if (connection === null || song === null) {
        return;
      }
      void connection.save(song.songId, next);
    },
    [connection, song],
  );

  const change = (next: SongLyrics): void => {
    setLyrics(next);
    save(next);
  };

  const align = (useModel: boolean): void => {
    if (connection === null || song === null) {
      return;
    }
    const mine = run.current;
    const text = draft;
    setView('working');
    setFailure('');
    setMessage('');
    setProgress(null);
    timeLyrics(connection, text, useModel, (update) => {
      if (mine === run.current) {
        setProgress(update);
      }
    })
      .then((result) => {
        if (mine !== run.current) {
          return;
        }
        // Who sings what comes from the new paste; the person's own choice stays.
        const timed: SongLyrics = lyrics?.duet === undefined ? result : { ...result, duet: lyrics.duet };
        setLyrics(timed);
        setView('list');
        setFollow(true);
        setFixing(false);
        const used = useModel ? modelLanguage(text) : null;
        setMessage(doneLine(timed, used !== null, used));
        save(timed);
        describeModels(connection, mine === run.current ? setModels : () => undefined);
      })
      .catch((cause: unknown) => {
        if (mine !== run.current) {
          return;
        }
        setView(lyrics === null ? 'empty' : 'edit');
        setFailure(cause instanceof Error ? cause.message : 'The lyrics could not be timed.');
      });
  };

  // Timestamped lyrics need nothing timed: they are shown at once. Moving
  // all lines is about this copy of the song, so it is kept across an edit.
  const applyTimestamps = (lines: readonly TimedLine[]): void => {
    const timed: SongLyrics = {
      text: draft,
      method: 'lrc',
      lines,
      offset: lyrics?.method === 'lrc' ? (lyrics.offset ?? 0) : 0,
      ...(namesFor(draft) === 'mf' ? { names: 'mf' as const } : {}),
      ...(lyrics?.duet === undefined ? {} : { duet: lyrics.duet }),
    };
    setLyrics(timed);
    setView('list');
    setFollow(true);
    setFixing(false);
    setFailure('');
    setMessage(doneLine(timed, false, null));
    save(timed);
  };

  // Lines timed from a score replace the lyrics; the person's own part choice stays.
  // The report of how they matched is the score's own, kept behind its Adjust.
  const applyScore = (result: SongLyrics): void => {
    const timed: SongLyrics = lyrics?.duet === undefined ? result : { ...result, duet: lyrics.duet };
    setLyrics(timed);
    setView('list');
    setFollow(true);
    setFixing(false);
    setFailure('');
    setMessage('');
    save(timed);
  };

  const copyTimestamps = (): void => {
    if (lyrics === null) {
      return;
    }
    const text = formatLrc(shifted, names);
    window.clearTimeout(copiedTimer.current);
    setByHand(null);
    navigator.clipboard.writeText(text).then(
      () => {
        setCopied(true);
        copiedTimer.current = window.setTimeout(() => {
          setCopied(false);
        }, 2000);
      },
      () => {
        setCopied(false);
        setByHand(text);
      },
    );
  };

  // The text to copy by hand is shown selected.
  useEffect(() => {
    if (byHand !== null) {
      handBox.current?.focus();
      handBox.current?.select();
    }
  }, [byHand]);

  // A different set of lyrics leaves nothing of the last copy on screen, and the timer goes with the card.
  useEffect(() => {
    window.clearTimeout(copiedTimer.current);
    setCopied(false);
    setByHand(null);
    return () => {
      window.clearTimeout(copiedTimer.current);
    };
  }, [lyrics?.text, lyrics?.offset]);

  const remove = (): void => {
    setLyrics(null);
    setDraft('');
    setView('empty');
    setFixing(false);
    setMessage('Lyrics removed from this song.');
    save(null);
  };

  const stopFollowing = (): void => {
    setFollow(false);
  };

  if (connection === null || song === null) {
    return null;
  }

  const practiceScore = scoreState.score;
  const canPractise =
    practiceScore !== null && (partNotes(practiceScore, 'a').length > 0 || partNotes(practiceScore, 'b').length > 0);

  const language = modelLanguage(draft);
  const model = models[language ?? 'english'];
  const canModel = language !== null && model !== null;
  const latinHint =
    draft.trim() !== '' && language === null
      ? 'These lyrics are mostly not in the Latin alphabet or in Chinese characters, so they will get rough timing.'
      : '';

  const entry =
    canPractise && slots.entry !== null
      ? createPortal(
          <div className="practice-entry flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3" data-practice-entry>
            <div className="min-w-0">
              <p className="text-[14px] font-semibold">Practice with the score</p>
              <p className="text-[12.5px] leading-5 text-muted-foreground">
                {best === null
                  ? 'Sing along to moving notes and get a score for pitch and timing.'
                  : `Sing along to moving notes. Your best: ${String(best.score)}.`}
              </p>
            </div>
            <Button
              ref={practiceButton}
              type="button"
              size="lg"
              className="w-full sm:w-auto"
              aria-expanded={practising}
              data-practice-open
              onClick={() => {
                setPractising(true);
              }}
            >
              <Mic aria-hidden="true" />
              Practice
            </Button>
          </div>,
          slots.entry,
        )
      : null;

  const stage =
    practising && canPractise && slots.stage !== null && practiceScore !== null
      ? createPortal(
          <Suspense
            fallback={
              <p role="status" className="practice-loading text-[13px] text-muted-foreground">
                Loading practice…
              </p>
            }
          >
            <PracticeView
              connection={connection}
              song={song}
              score={practiceScore}
              lyrics={lyrics}
              choice={choice}
              matching={scoreState.matching}
              unsure={scoreState.unsure}
              onChoice={(next) => {
                if (lyrics === null) {
                  setLooseChoice(next);
                } else {
                  change(setDuet(lyrics, next));
                }
              }}
              onAdjust={() => {
                setPractising(false);
                setAdjustRequest((count) => count + 1);
              }}
              onClose={() => {
                returnFocus.current = true;
                setPractising(false);
              }}
            />
          </Suspense>,
          slots.stage,
        )
      : null;

  return (
    <section
      aria-labelledby={ids.title}
      className="lyrics-card flex min-w-0 flex-col gap-3 rounded-xl border border-border bg-card p-4 text-card-foreground"
    >
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 id={ids.title} className="text-[15px] font-semibold">
            Lyrics
          </h3>
          {view === 'list' && lyrics !== null ? (
            <Badge variant={lyrics.method === 'rough' ? 'outline' : 'secondary'}>
              {lyrics.method === 'rough'
                ? 'Rough timing'
                : lyrics.method === 'lrc'
                  ? 'Timestamps from your paste'
                  : lyrics.method === 'score'
                    ? 'Timed from the score'
                    : 'Matched to the voice'}
            </Badge>
          ) : null}
        </div>
        {view === 'list' && lyrics !== null ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant={fixing ? 'secondary' : 'outline'}
              className="h-11"
              aria-pressed={fixing}
              onClick={() => {
                setFixing(!fixing);
              }}
            >
              {fixing ? 'Done' : 'Fix timing'}
            </Button>
            <Button
              type="button"
              variant="outline"
              className="h-11"
              onClick={() => {
                setDraft(lyrics.text);
                setFixing(false);
                setMessage('');
                setView('edit');
              }}
            >
              Edit
            </Button>
          </div>
        ) : null}
      </div>

      {view === 'empty' || view === 'edit' ? (
        <div className="flex flex-col gap-3">
          <Label htmlFor={ids.field} className="sr-only">
            Lyrics text
          </Label>
          <Textarea
            id={ids.field}
            value={draft}
            placeholder="Paste the lyrics here"
            rows={6}
            className="max-h-72"
            aria-describedby={`${ids.languages} ${ids.hint}`}
            onChange={(event) => {
              setDraft(event.target.value);
            }}
          />
          <p id={ids.languages} className="text-[12.5px] leading-5 text-muted-foreground">
            {timedPaste === null
              ? `Kara finds when each line is sung, on this device; the lyrics never leave it. ${LANGUAGES}`
              : `These lyrics have timestamps (${lineCount(lyricLines(timedPaste))}), so they are used as they are: nothing to download or align. The lyrics never leave this device.`}
          </p>
          <p id={ids.hint} className="text-[12.5px] leading-5 text-foreground empty:hidden">
            {timedPaste === null ? latinHint : ''}
          </p>
          <div className="flex flex-wrap gap-2">
            {timedPaste === null ? (
              <>
                <Button
                  type="button"
                  size="lg"
                  disabled={draft.trim() === ''}
                  onClick={() => {
                    align(canModel);
                  }}
                >
                  {view === 'edit' ? 'Align again' : 'Align lyrics'}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="lg"
                  disabled={draft.trim() === ''}
                  onClick={() => {
                    align(false);
                  }}
                >
                  Rough timing (no download)
                </Button>
              </>
            ) : (
              <Button
                type="button"
                size="lg"
                onClick={() => {
                  applyTimestamps(timedPaste);
                }}
              >
                Use timestamps
              </Button>
            )}
            {view === 'edit' ? (
              <Button
                type="button"
                variant="ghost"
                size="lg"
                onClick={() => {
                  setFailure('');
                  setView('list');
                }}
              >
                Cancel
              </Button>
            ) : null}
          </div>
          <p className="text-[12.5px] leading-5 text-muted-foreground empty:hidden">
            {timedPaste === null ? modelLine(model, language) : ''}
          </p>
        </div>
      ) : null}

      {view === 'working' ? (
        <div className="flex flex-col gap-2">
          <Progress
            value={progress === null ? null : progressLine(progress).value}
            aria-label="Timing the lyrics"
          />
          <p role="status" aria-live="polite" className="text-[13px] leading-5 text-muted-foreground">
            {progress === null ? 'Getting the vocal ready…' : progressLine(progress).text}
          </p>
        </div>
      ) : null}

      {view === 'list' && lyrics !== null ? (
        <>
          {fixing ? (
            <p className="text-[12.5px] leading-5 text-muted-foreground">
              {lyrics.method === 'lrc'
                ? `Tap the line being sung now (${mmss(now)}) and every line moves with it, or move all lines by a step.`
                : `Tap a line as it starts to set it to now (${mmss(now)}), or move it by half a second.`}
            </p>
          ) : null}
          {fixing && lyrics.method === 'lrc' ? (
            <div role="group" aria-label="Move all lines" className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <p aria-live="polite" className="text-[15px] font-medium tabular-nums">
                  {offsetLabel(lyrics.offset ?? 0)}
                </p>
                <Button
                  type="button"
                  variant="ghost"
                  className="h-11"
                  disabled={(lyrics.offset ?? 0) === 0}
                  aria-label="Reset all lines to their timestamps"
                  onClick={() => {
                    change(setOffset(lyrics, 0));
                  }}
                >
                  <RotateCcw aria-hidden="true" />
                  Reset
                </Button>
              </div>
              <div className="grid grid-cols-4 gap-2 sm:max-w-md">
                {OFFSET_STEPS.map((step) => (
                  <Button
                    key={step}
                    type="button"
                    variant="outline"
                    className="h-11 tabular-nums"
                    aria-label={`All lines ${Math.abs(step).toFixed(1)} s ${step < 0 ? 'earlier' : 'later'}`}
                    onClick={() => {
                      change(shiftOffset(lyrics, step));
                    }}
                  >
                    {stepLabel(step)}
                  </Button>
                ))}
              </div>
            </div>
          ) : null}
          {duet ? (
            <div role="group" aria-label="Duet" className="flex flex-col gap-2" data-duet-panel>
              <div className="grid gap-2 sm:grid-cols-2">
                <div role="group" aria-label="My part" className="flex flex-col gap-1">
                  <p className="text-[12.5px] font-medium text-muted-foreground">My part</p>
                  <div className="grid grid-cols-3 gap-2">
                    {([null, 'A', 'B'] as const).map((part) => (
                      <Button
                        key={part ?? 'none'}
                        type="button"
                        variant={choice.mine === part ? 'secondary' : 'outline'}
                        className="h-11 px-2"
                        aria-pressed={choice.mine === part}
                        onClick={() => {
                          change(setDuet(lyrics, { ...choice, mine: part }));
                        }}
                      >
                        {part === null ? 'None' : partName(part, names)}
                      </Button>
                    ))}
                  </div>
                </div>
                <div role="group" aria-label="Other part" className="flex flex-col gap-1">
                  <p className="text-[12.5px] font-medium text-muted-foreground">Other part</p>
                  <div className="grid grid-cols-3 gap-2">
                    {OTHER_PARTS.map(({ value, label }) => (
                      <Button
                        key={value}
                        type="button"
                        variant={choice.other === value ? 'secondary' : 'outline'}
                        className="h-11 px-2"
                        aria-pressed={choice.other === value}
                        disabled={choice.mine === null}
                        onClick={() => {
                          change(setDuet(lyrics, { ...choice, other: value }));
                        }}
                      >
                        {label}
                      </Button>
                    ))}
                  </div>
                </div>
              </div>
              <p className="text-[12.5px] leading-5 text-muted-foreground">{DUET_LIMIT}</p>
              <div className="flex min-h-7 flex-wrap items-center justify-between gap-2" aria-live="off">
                <p data-turn={turn.now ?? 'none'} className="flex items-center gap-2 text-[13px] font-medium">
                  {turn.now === undefined ? null : (
                    <>
                      <span aria-hidden="true" className={`size-2.5 rounded-full ${SINGER_DOT[turn.now]}`} />
                      {`Singing: ${singerChip(turn.now, names)}`}
                    </>
                  )}
                </p>
                <p data-cue={turn.next ?? 'none'} className="text-[13px] text-muted-foreground">
                  {turn.next === undefined ? null : `Next: ${singerChip(turn.next, names)}`}
                </p>
              </div>
            </div>
          ) : null}
          {showLegend ? (
            <ul aria-label="Colours" data-legend className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px] text-muted-foreground">
              {(['A', 'B', 'both'] as const).map((part) => (
                <li key={part} data-legend-part={part} className="flex items-center gap-1.5">
                  <span aria-hidden="true" className={`lyric-swatch ${SINGER_DOT[part]}`}>
                    {partLetter(part, names)}
                  </span>
                  {singerChip(part, names)}
                </li>
              ))}
            </ul>
          ) : null}
          <div className="relative">
            <div
              ref={scroller}
              className="lyrics-lines max-h-80 overflow-y-auto overscroll-contain rounded-lg"
              onWheel={stopFollowing}
              onTouchMove={stopFollowing}
              onKeyDown={(event) => {
                if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(event.key)) {
                  stopFollowing();
                }
              }}
              onPointerDown={(event) => {
                // A press on the list itself, not a line: its scrollbar.
                if (event.target === event.currentTarget) {
                  stopFollowing();
                }
              }}
            >
              <div ref={track} className="relative">
                <div
                  ref={pill}
                  aria-hidden="true"
                  data-pill
                  data-glide="false"
                  data-quiet="false"
                  data-part={turn.now ?? 'none'}
                  data-mixed={mixedNow}
                  className="pointer-events-none absolute top-0 left-0 rounded-lg bg-primary opacity-0 transition-[opacity,background-color] duration-250 ease-out data-[glide=true]:transition-[transform,width,height,opacity,background-color] data-[part=B]:bg-[var(--success)] data-[part=both]:bg-accent data-[quiet=true]:bg-muted motion-reduce:transition-none"
                />
                <ol aria-label="Lyric lines" className="relative flex flex-col gap-0.5">
                  {lyrics.lines.map((line, index) => {
                    const current = index === position.current;
                    const upcoming = index === position.next;
                    const sectionStart = index > 0 && line.section !== lyrics.lines[index - 1]?.section;
                    const start = shifted[index]?.start ?? line.start;
                    const interlude = lyrics.method === 'lrc' && isInterlude(line.text);
                    const words = current ? line.words : undefined;
                    const segments = lineSegments[index] ?? null;
                    const mixed = isMixed(segments);
                    return (
                      <li
                        key={index}
                        data-line={index}
                        data-singer={line.singer ?? 'none'}
                        data-mixed={mixed}
                        data-state={current ? 'current' : upcoming ? 'next' : 'other'}
                        className={`flex flex-wrap items-center justify-end gap-1 ${sectionStart ? 'mt-3' : ''}`}
                      >
                        {/* At least 12rem wide, so on a phone the nudge buttons wrap under the line. */}
                        <button
                          type="button"
                          aria-current={current ? 'true' : undefined}
                          className={`flex min-h-11 min-w-48 flex-1 items-center gap-2 rounded-lg px-3 py-2 text-left text-[15px] leading-6 outline-none transition-colors duration-250 ease-out focus-visible:ring-3 focus-visible:ring-ring/55 motion-reduce:transition-none ${
                            duet ? 'lyric-bar' : ''
                          } ${
                            interlude ? 'italic' : ''
                          } ${
                            current
                              ? interlude || mixed
                                ? 'text-foreground'
                                : line.singer === 'both'
                                  ? 'text-accent-foreground'
                                  : 'text-primary-foreground'
                              : upcoming && !interlude
                                ? 'text-foreground hover:bg-accent'
                                : 'text-muted-foreground hover:bg-accent hover:text-accent-foreground'
                          }`}
                          onClick={() => {
                            if (fixing) {
                              change(
                                lyrics.method === 'lrc'
                                  ? syncOffset(lyrics, index, connection.position())
                                  : setStart(lyrics, index, connection.position()),
                              );
                            } else {
                              connection.seek(Math.max(0, start));
                              setFollow(true);
                            }
                          }}
                        >
                          <span className="min-w-0 flex-1">
                            {words === undefined ? (
                              segments === null ? (
                                line.text
                              ) : (
                                segments.map((segment, at) => (
                                  <span key={at} className="lyric-seg" data-seg={segment.part}>
                                    {segment.text}
                                  </span>
                                ))
                              )
                            ) : (
                              <>
                                <span className="sr-only">{line.text}</span>
                                <span aria-hidden="true">
                                  {words.map((word, at) => (
                                    <span
                                      key={at}
                                      className="lyric-word"
                                      data-fill="0"
                                      {...(segments === null ? {} : { 'data-seg': piecePartsOf(words.map((piece) => piece.text), line.singer)[at] })}
                                    >
                                      {word.text}
                                    </span>
                                  ))}
                                </span>
                              </>
                            )}
                            <span className="sr-only">
                              {line.singer === undefined ? '' : `, ${singerChip(line.singer, names)}`}
                              {fixing
                                ? `, starts at ${mmss(start)}. ${lyrics.method === 'lrc' ? 'Line up all lines with now' : 'Set to now'}`
                                : `, at ${mmss(start)}`}
                            </span>
                          </span>
                          {fixing ? (
                            <span
                              aria-hidden="true"
                              className={`text-[12.5px] tabular-nums ${current ? '' : 'text-muted-foreground'}`}
                            >
                              {mmss(start)}
                            </span>
                          ) : null}
                          {current && line.singer !== undefined ? (
                            <Badge
                              variant="outline"
                              data-turn-badge={line.singer}
                              className={
                                mixed
                                  ? 'border-foreground/40 text-foreground'
                                  : line.singer === 'both'
                                    ? 'border-accent-foreground/50 text-accent-foreground'
                                    : 'border-primary-foreground/50 text-primary-foreground'
                              }
                            >
                              {mixed ? `${singerChip(line.singer, names)} + ${singerChip(otherPart(line.singer), names)}` : singerChip(line.singer, names)}
                            </Badge>
                          ) : null}
                          {!line.sure && lyrics.method === 'aligned' ? (
                            <Badge variant="outline" className={current ? 'border-primary-foreground/50 text-primary-foreground' : 'text-muted-foreground'}>
                              Not sure
                            </Badge>
                          ) : null}
                        </button>
                        {fixing ? (
                          <span className="flex items-center">
                          <Button
                            type="button"
                            variant="outline"
                            className="h-11 min-w-11 px-2"
                            data-singer-chip={line.singer ?? 'none'}
                            aria-label={`Who sings “${line.text}”: ${singerChip(line.singer, names)}. Tap to change`}
                            onClick={() => {
                              change(setSinger(lyrics, index, cycleSinger(line.singer)));
                            }}
                          >
                            <span
                              aria-hidden="true"
                              className={`size-2.5 rounded-full ${line.singer === undefined ? 'border border-muted-foreground' : SINGER_DOT[line.singer]}`}
                            />
                            {singerChip(line.singer, names)}
                          </Button>
                          </span>
                        ) : null}
                        {fixing && lyrics.method !== 'lrc' ? (
                          <span className="flex items-center gap-1">
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-lg"
                              aria-label={`Move “${line.text}” half a second earlier`}
                              onClick={() => {
                                change(nudge(lyrics, index, -NUDGE_SECONDS));
                              }}
                            >
                              <Minus aria-hidden="true" />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-lg"
                              aria-label={`Move “${line.text}” half a second later`}
                              onClick={() => {
                                change(nudge(lyrics, index, NUDGE_SECONDS));
                              }}
                            >
                              <Plus aria-hidden="true" />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-lg"
                              aria-label={`Reset “${line.text}”`}
                              disabled={!edited(line)}
                              onClick={() => {
                                change(resetLine(lyrics, index));
                              }}
                            >
                              <RotateCcw aria-hidden="true" />
                            </Button>
                          </span>
                        ) : null}
                      </li>
                    );
                  })}
                </ol>
              </div>
            </div>
            {!follow ? (
              <Button
                type="button"
                variant="secondary"
                className="absolute right-2 bottom-2 h-11 shadow-sm"
                onClick={() => {
                  setFollow(true);
                }}
              >
                Follow
              </Button>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" className="h-11" onClick={copyTimestamps}>
              <Copy aria-hidden="true" />
              Copy as timestamps
            </Button>
            <p role="status" aria-live="polite" data-copied className="text-[13px] leading-5 text-foreground empty:hidden">
              {copied ? 'Copied' : ''}
            </p>
          </div>
          {byHand === null ? null : (
            <div className="flex flex-col gap-1">
              <Label htmlFor={ids.hand}>The browser would not copy. Copy this by hand.</Label>
              <Textarea id={ids.hand} ref={handBox} readOnly rows={6} value={byHand} />
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[12.5px] leading-5 text-muted-foreground">
              {connection.keeps
                ? 'Kept with this song on this device. Removing the song removes them.'
                : 'This browser keeps no songs, so these lyrics last until another song is opened.'}
            </p>
            <Button type="button" variant="destructive" className="h-11" onClick={remove}>
              Remove lyrics
            </Button>
          </div>
        </>
      ) : null}

      <ScoreRow
        connection={connection}
        song={song}
        text={view === 'list' && lyrics !== null ? lyrics.text : draft}
        editing={view === 'empty' || view === 'edit'}
        kept={lyrics === null ? null : lyrics.text}
        method={lyrics === null ? null : lyrics.method}
        onTimed={applyScore}
        onScore={setScoreState}
        adjustRequest={adjustRequest}
      />
      {connection !== null && scoreState.score !== null ? (
        <DuetSplit
          connection={connection}
          score={scoreState.score}
          choice={choice}
          onChoice={
            duet
              ? null
              : (next) => {
                  if (lyrics === null) {
                    setLooseChoice(next);
                  } else {
                    change(setDuet(lyrics, next));
                  }
                }
          }
        />
      ) : null}

      <p role="status" aria-live="polite" className="text-[13px] leading-5 text-foreground empty:hidden">
        {message}
      </p>
      <p role="alert" className="text-[13px] leading-5 text-destructive empty:hidden">
        {failure}
      </p>
      {entry}
      {stage}
    </section>
  );
}
