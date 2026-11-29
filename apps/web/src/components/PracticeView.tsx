import { Headphones, Mic, Pause, Play, Repeat, RotateCcw, X } from 'lucide-react';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';

import { Badge } from '@kara/ui/react/badge';
import { Button } from '@kara/ui/react/button';

import type { ReadySong } from '../../../extension/src/studio/core.ts';
import type { LyricsConnection } from '../lyrics/session.ts';
import { partName, vocalsFactor, type DuetChoice, type OtherPart } from '../lyrics/singers.ts';
import { shiftedLines, type SongLyrics } from '../lyrics/timeline.ts';
import { bestFor, pageStorage, recordBest, type BestScore } from '../practice/best.ts';
import { drawLane, type LaneColours, type LaneWord, type VoicePoint } from '../practice/draw.ts';
import { displayPitch, laneGeometry, pitchRange } from '../practice/lane.ts';
import { INITIAL_PRACTICE, practiceReducer, type MicState } from '../practice/machine.ts';
import { MicError, micAllowed, openMic, type PracticeMic } from '../practice/mic.ts';
import { GOOD_RATE } from '../score/fit.ts';
import {
  buildTrack,
  createJudge,
  foldedCents,
  pitchCredit,
  type Judge,
  type PracticeSummary,
  type PracticeTrack,
} from '../practice/scoring.ts';
import { effectiveMap, partNotes, type SongScore } from '../score/store.ts';

/** Seconds of song before a phrase when jumping to it, so the person can hear it coming. */
const LEAD_SECONDS = 1.5;
/** Seconds of song before the first note when starting from the top. */
const INTRO_SECONDS = 3;
/** One beat of the count-in. */
const BEAT_MS = 800;
/** How much of the voice's past is drawn, in seconds. */
const TRAIL_SECONDS = 2.5;
/** After the last note, this long before the result. */
const OUTRO_SECONDS = 1.5;
/** Resuming goes back this far, to get back into it. */
const RESUME_BACK_SECONDS = 2;

const SPEEDS = [0.75, 1] as const;

const OTHER_PARTS: readonly { readonly value: OtherPart; readonly label: string }[] = [
  { value: 'on', label: 'On' },
  { value: 'quieter', label: 'Quieter' },
  { value: 'off', label: 'Off' },
];

const reducedMotion = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The tokens the canvas paints with, resolved by the browser from the page's theme. */
function readColours(probe: HTMLElement, part: 'A' | 'B'): LaneColours {
  const resolve = (value: string): string => {
    probe.style.color = value;
    return getComputedStyle(probe).color;
  };
  return {
    well: resolve('var(--muted)'),
    row: resolve('var(--border)'),
    part: resolve(part === 'A' ? 'var(--part-a)' : 'var(--part-b)'),
    hit: resolve('var(--success)'),
    miss: resolve('var(--muted-foreground)'),
    muted: resolve('var(--muted-foreground)'),
    voice: resolve('var(--foreground)'),
    ground: resolve('var(--card)'),
    text: resolve('var(--muted-foreground)'),
  };
}

/** The words of my part, on the song's clock, sorted. */
function wordsFor(lyrics: SongLyrics | null, part: 'A' | 'B', duet: boolean): LaneWord[] {
  if (lyrics === null) {
    return [];
  }
  const words: LaneWord[] = [];
  for (const line of shiftedLines(lyrics)) {
    if (duet && line.singer !== undefined && line.singer !== 'both' && line.singer !== part) {
      continue;
    }
    const pieces = line.words ?? [{ text: line.text, start: line.start, end: line.end }];
    pieces.forEach((piece, index) => {
      const text = piece.text.trim();
      if (text !== '') {
        words.push({ text, start: piece.start, end: piece.end ?? pieces[index + 1]?.start ?? line.end });
      }
    });
  }
  return words.sort((left, right) => left.start - right.start);
}

/** A short name for a phrase: its first words, or its number. */
function phraseLabel(words: readonly LaneWord[], start: number, end: number, index: number): string {
  const own = words.filter((word) => word.start >= start - 0.3 && word.start <= end + 0.1).map((word) => word.text);
  if (own.length === 0) {
    return `Phrase ${String(index + 1)}`;
  }
  const joined = own.join(' ').replace(/\s+/gu, ' ');
  return joined.length > 26 ? `${joined.slice(0, 24).trimEnd()}…` : joined;
}

const headline = (score: number): string =>
  score >= 85 ? 'Brilliant singing' : score >= 70 ? 'Nice singing' : score >= 50 ? 'Good start' : 'Keep going';

const thousands = new Intl.NumberFormat('en');

/** What the microphone block says in each state. */
const MIC_WORDS: Readonly<Record<MicState, string>> = {
  off: 'Kara listens to your voice to score your singing. The sound stays on this device: nothing is recorded or sent.',
  asking: 'Allow the microphone in the box your browser shows.',
  on: 'Sing a note: the bar moves when Kara hears you.',
  denied: 'The microphone is blocked for this site. Allow it from the icon in the address bar, then try again.',
  missing: 'No microphone was found. Plug one in, then try again.',
  failed: 'The microphone could not be opened. Close any other app using it, then try again.',
  lost: 'The microphone stopped. Check it is plugged in, then turn it back on.',
};

export interface PracticeViewProps {
  readonly connection: LyricsConnection;
  readonly song: ReadySong;
  readonly score: SongScore;
  readonly lyrics: SongLyrics | null;
  readonly choice: DuetChoice;
  /** The score has no match to the song yet: it is still being fitted. */
  readonly matching: boolean;
  /** The match is poor or unsure, so scoring may be off. */
  readonly unsure: boolean;
  readonly onChoice: (choice: DuetChoice) => void;
  readonly onAdjust: () => void;
  readonly onClose: () => void;
}

/**
 * Practice: the notes of my part move toward a fixed line in time with the
 * song, my voice is drawn over them, and each note is scored on pitch and
 * timing. It replaces the studio's cards while it is open; Stop or Esc goes
 * back. Nothing heard by the microphone leaves this device.
 */
export default function PracticeView({
  connection,
  song,
  score,
  lyrics,
  choice,
  matching,
  unsure,
  onChoice,
  onAdjust,
  onClose,
}: PracticeViewProps) {
  const [state, dispatch] = useReducer(practiceReducer, INITIAL_PRACTICE);
  const hasA = partNotes(score, 'a').length > 0;
  const hasB = partNotes(score, 'b').length > 0;
  const duet = hasA && hasB;
  const [part, setPart] = useState<'A' | 'B'>(() => (duet ? (choice.mine ?? 'A') : hasA ? 'A' : 'B'));
  const [rate, setRate] = useState<number>(1);
  const [loop, setLoop] = useState(false);
  const [phrase, setPhrase] = useState(-1);
  const [result, setResult] = useState<{ summary: PracticeSummary; best: BestScore | null; isNew: boolean } | null>(null);
  const [heard, setHeard] = useState(false);
  const ids = { title: useId(), mic: useId(), status: useId() };

  const heading = useRef<HTMLHeadingElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const probe = useRef<HTMLSpanElement>(null);
  const meter = useRef<HTMLSpanElement>(null);
  const pointsText = useRef<HTMLSpanElement>(null);
  const streakText = useRef<HTMLSpanElement>(null);
  const chips = useRef<HTMLDivElement>(null);
  const mic = useRef<PracticeMic | null>(null);
  const phaseRef = useRef(state.phase);
  phaseRef.current = state.phase;
  const startAt = useRef(0);
  const resumeAt = useRef<number | null>(null);
  const loopPhrase = useRef<number | null>(null);
  const colours = useRef<LaneColours | null>(null);
  // The page re-renders often; the way out must not restart the phase's effect.
  const close = useRef(onClose);
  close.current = onClose;

  const map = score.map === null ? null : effectiveMap(score);
  // A fit that placed the score but matched little of the singing is as unsure as a poor one.
  const doubtful = unsure || (score.fit !== null && score.fit.rate < GOOD_RATE);
  const key = useMemo(() => connection.key(), [connection]);
  const transpose = (score.fit?.transpose ?? 0) + key;
  const weak = score.fit?.weak ?? [];
  // The map and the weak stretches come from the score, so the score is the dependency.
  const track: PracticeTrack | null = useMemo(
    () => (map === null ? null : buildTrack(partNotes(score, part === 'A' ? 'a' : 'b'), map, weak, transpose)),
    [score, part, transpose],
  );
  const otherTrack = useMemo(
    () => (map === null || !duet ? null : buildTrack(partNotes(score, part === 'A' ? 'b' : 'a'), map, [], 0)),
    [score, part, duet],
  );
  // A new judge for a new track, or for a retry from the top.
  const [judgeRun, setJudgeRun] = useState(0);
  const judged = useMemo(
    () => (track === null ? null : createJudge(track.notes, track.phrases)),
    // judgeRun is only a reason to make a new one.
    [track, judgeRun],
  );
  const judge = useRef<Judge | null>(judged);
  judge.current = judged;

  const words = useMemo(() => wordsFor(lyrics, part, duet), [lyrics, part, duet]);
  const wordStarts = useMemo(() => words.map((word) => word.start), [words]);
  const scene = useMemo(() => {
    if (track === null) {
      return null;
    }
    const range = pitchRange(track.notes.map((note) => note.midi));
    return {
      range,
      starts: track.notes.map((note) => note.start),
      longest: track.notes.reduce((most, note) => Math.max(most, note.end - note.start), 0),
      labels: track.phrases.map((one, index) => phraseLabel(words, one.start, one.end, index)),
      firstStart: track.phrases.find((one) => !one.excluded)?.start ?? track.notes[0]?.start ?? 0,
      lastEnd: track.notes.reduce((most, note) => Math.max(most, note.end), 0),
    };
  }, [track, words]);

  const voice = useRef<VoicePoint[]>([]);
  const recent = useRef<number[]>([]);

  // Open on the heading, and hand focus back to the page's Practice button on the way out.
  useEffect(() => {
    heading.current?.focus();
  }, []);

  const closeMic = useCallback((): void => {
    mic.current?.close();
    mic.current = null;
  }, []);

  const startMic = useCallback((): void => {
    closeMic();
    dispatch({ type: 'mic', mic: 'asking' });
    openMic(() => {
      closeMic();
      dispatch({ type: 'mic', mic: 'lost' });
    }).then(
      (opened) => {
        if (phaseRef.current === 'stopped') {
          opened.close();
          return;
        }
        mic.current = opened;
        dispatch({ type: 'mic', mic: 'on' });
      },
      (cause: unknown) => {
        dispatch({ type: 'mic', mic: cause instanceof MicError ? cause.problem : 'failed' });
      },
    );
  }, [closeMic]);

  // A microphone this site already has is opened at once: no prompt, no extra tap.
  useEffect(() => {
    let live = true;
    void micAllowed().then((allowed) => {
      if (live && allowed) {
        startMic();
      }
    });
    return () => {
      live = false;
    };
  }, [startMic]);

  // Leaving: the microphone is closed, the song paused and put back as it was.
  useEffect(
    () => () => {
      closeMic();
      connection.setPlaying(false);
      connection.setRate(1);
      connection.setVocalsGate(1);
    },
    [closeMic, connection],
  );

  useEffect(() => {
    connection.setRate(rate);
  }, [connection, rate]);

  // What each phase does to the song.
  useEffect(() => {
    if (state.phase === 'countin') {
      connection.setPlaying(false);
      connection.seek(startAt.current);
      judge.current?.jump(startAt.current);
      voice.current = [];
      const timer = window.setInterval(() => {
        dispatch({ type: 'beat' });
      }, BEAT_MS);
      return () => {
        window.clearInterval(timer);
      };
    }
    if (state.phase === 'playing') {
      connection.setPlaying(true);
    } else if (state.phase === 'paused' || state.phase === 'result') {
      connection.setPlaying(false);
    }
    if (state.phase === 'stopped') {
      close.current();
    }
    return undefined;
  }, [state.phase, connection]);

  // The result: kept as this song's best when it beats it.
  useEffect(() => {
    if (state.phase !== 'result' || judge.current === null) {
      return;
    }
    const summary = judge.current.summary();
    const storage = pageStorage();
    if (storage === null || summary.judged === 0) {
      setResult({ summary, best: storage === null ? null : bestFor(storage, song.songId), isNew: false });
      return;
    }
    const kept = recordBest(storage, song.songId, summary.score, Date.now());
    setResult({ summary, best: kept.best, isNew: kept.isNew });
    window.dispatchEvent(new CustomEvent('kara-practice-best'));
  }, [state.phase, song.songId]);

  // The theme's colours, read again whenever the theme changes.
  useEffect(() => {
    const read = (): void => {
      if (probe.current !== null) {
        colours.current = readColours(probe.current, part);
      }
    };
    read();
    const observer = new MutationObserver(read);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    const scheme = window.matchMedia('(prefers-color-scheme: dark)');
    scheme.addEventListener('change', read);
    return () => {
      observer.disconnect();
      scheme.removeEventListener('change', read);
    };
  }, [part]);

  const phraseAt = useCallback(
    (seconds: number): number => {
      if (track === null) {
        return -1;
      }
      let found = -1;
      track.phrases.forEach((one, index) => {
        if (one.start - LEAD_SECONDS <= seconds) {
          found = index;
        }
      });
      return found < 0 ? 0 : found;
    },
    [track],
  );

  // Every frame: the microphone, the judge, the vocals, the lane.
  useEffect(() => {
    if (track === null || scene === null) {
      return;
    }
    let frame = 0;
    let lastPhrase = -2;
    let hud: HTMLElement | null = null;
    let lastMeter = -1;
    let heardFor = 0;
    let counter = 0;
    // The canvas comes and goes with the phases, so its context is looked up when it is there.
    let drawnOn: HTMLCanvasElement | null = null;
    let context: CanvasRenderingContext2D | null = null;
    const tick = (): void => {
      frame = requestAnimationFrame(tick);
      const phase = phaseRef.current;
      const now = connection.position();
      const reading = mic.current?.read() ?? { level: 0, midi: null };

      // The meter in the set-up, written straight to its style: no re-render.
      if (meter.current !== null) {
        const level = Math.round(reading.level * 100) / 100;
        if (level !== lastMeter) {
          lastMeter = level;
          meter.current.style.transform = `scaleX(${String(Math.max(0.02, level))})`;
        }
        heardFor = reading.midi !== null && reading.level > 0.25 ? heardFor + 1 : Math.max(0, heardFor - 1);
        if (heardFor === 8) {
          setHeard(true);
        }
      }

      // The singing is smoothed over three frames, so one stray reading is not a spike.
      let sung: number | null = null;
      if (reading.midi !== null) {
        recent.current.push(reading.midi);
        if (recent.current.length > 3) {
          recent.current.shift();
        }
        const sorted = [...recent.current].sort((left, right) => left - right);
        sung = sorted[Math.floor(sorted.length / 2)] ?? reading.midi;
      } else {
        recent.current = [];
      }

      const judging = judge.current;
      if (phase === 'playing' && judging !== null) {
        judging.feed(now, sung);
        const target = track.notes[judging.targetAt(now)];
        const near = target !== undefined && now >= target.start - 0.3 ? target.midi : null;
        // With a note to sing, the voice is drawn in its octave; between notes,
        // in the octave it was last drawn in, so the line does not jump about.
        const previous = voice.current.at(-1)?.midi ?? null;
        voice.current.push({
          at: now,
          midi: sung === null ? null : displayPitch(sung, near ?? previous, scene.range.low, scene.range.high),
          tuned: sung !== null && near !== null && pitchCredit(foldedCents(sung, near)) > 0,
        });
        while (voice.current.length > 0 && (voice.current[0]?.at ?? now) < now - TRAIL_SECONDS) {
          voice.current.shift();
        }
        // Loop the chosen phrase.
        const looping = loopPhrase.current === null ? undefined : track.phrases[loopPhrase.current];
        if (looping !== undefined && now > looping.end + 0.8) {
          connection.seek(Math.max(0, looping.start - LEAD_SECONDS));
          voice.current = [];
        } else if (now >= scene.lastEnd + OUTRO_SECONDS || (!connection.playing() && now >= scene.lastEnd)) {
          dispatch({ type: 'end' });
        }
      }

      // The counters, written straight to their text a few times a second. They
      // are new elements each time the lane comes back, so those are written at once.
      counter += 1;
      if (judging !== null && pointsText.current !== null && streakText.current !== null && (counter % 6 === 0 || pointsText.current !== hud)) {
        hud = pointsText.current;
        const summary = judging.summary();
        pointsText.current.textContent = thousands.format(summary.points);
        streakText.current.textContent = String(summary.streak);
      }

      // Whose turn: my part is always silent; the other part follows Other part.
      if (phase === 'playing' || phase === 'countin') {
        const mine = track.phrases.some((one) => now >= one.start - 0.3 && now <= one.end + 0.3);
        const theirs = otherTrack?.phrases.some((one) => now >= one.start - 0.3 && now <= one.end + 0.3) ?? false;
        connection.setVocalsGate(mine || !theirs ? 0 : vocalsFactor(part === 'A' ? 'B' : 'A', { mine: part, other: choice.other }));
      }

      const current = phraseAt(now);
      if (current !== lastPhrase) {
        lastPhrase = current;
        setPhrase(current);
      }

      const box = wrap.current;
      const paint = colours.current;
      if (canvas.current !== drawnOn) {
        drawnOn = canvas.current;
        context = drawnOn?.getContext('2d') ?? null;
      }
      if (context !== null && box !== null && paint !== null && canvas.current !== null && (phase === 'countin' || phase === 'playing' || phase === 'paused')) {
        const width = box.clientWidth;
        const height = box.clientHeight;
        const ratio = Math.min(3, window.devicePixelRatio || 1);
        const element = canvas.current;
        if (element.width !== Math.round(width * ratio) || element.height !== Math.round(height * ratio)) {
          element.width = Math.round(width * ratio);
          element.height = Math.round(height * ratio);
        }
        context.setTransform(ratio, 0, 0, ratio, 0, 0);
        const geometry = laneGeometry(width, height, scene.range.low, scene.range.high);
        const shown = drawLane(context, {
          geometry,
          now,
          notes: track.notes,
          starts: scene.starts,
          longest: scene.longest,
          light: (index) => judging?.light(index) ?? { held: 0, result: null },
          weak: track.weak,
          words,
          wordStarts,
          voice: voice.current,
          colours: paint,
          font: `500 ${width < 560 ? '13' : '14'}px "Geist Variable", system-ui, sans-serif`,
        });
        element.dataset['bars'] = String(shown);
      }
    };
    tick();
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [connection, track, otherTrack, scene, words, wordStarts, part, choice.other, phraseAt]);

  // Keep the chip of the phrase being sung in view, inside its own strip.
  useLayoutEffect(() => {
    const strip = chips.current;
    const chip = strip?.querySelector<HTMLElement>(`[data-phrase="${String(phrase)}"]`);
    if (strip === null || chip === null || chip === undefined) {
      return;
    }
    const left = chip.offsetLeft - strip.clientWidth / 2 + chip.offsetWidth / 2;
    if (Math.abs(strip.scrollLeft - left) > 24) {
      strip.scrollTo({ left: Math.max(0, left), behavior: reducedMotion() ? 'auto' : 'smooth' });
    }
  }, [phrase]);

  const canStart = state.mic === 'on' && track !== null && track.notes.length > 0;

  const start = (): void => {
    if (scene === null) {
      return;
    }
    startAt.current = Math.max(0, scene.firstStart - INTRO_SECONDS);
    dispatch({ type: 'start' });
  };

  const toggle = (): void => {
    if (state.phase === 'paused') {
      startAt.current = resumeAt.current ?? Math.max(0, connection.position() - RESUME_BACK_SECONDS);
      resumeAt.current = null;
    }
    dispatch({ type: 'toggle' });
  };

  const goTo = (index: number, fromResult: boolean): void => {
    const target = track?.phrases[index];
    if (target === undefined) {
      return;
    }
    const at = Math.max(0, target.start - LEAD_SECONDS);
    if (loop || fromResult) {
      loopPhrase.current = index;
      setLoop(true);
    }
    if (fromResult) {
      startAt.current = at;
      setResult(null);
      dispatch({ type: 'jump' });
      return;
    }
    connection.seek(at);
    voice.current = [];
    if (state.phase === 'paused') {
      resumeAt.current = at;
    }
    setPhrase(index);
  };

  const retry = (): void => {
    if (scene === null) {
      return;
    }
    loopPhrase.current = null;
    setLoop(false);
    setResult(null);
    setJudgeRun((run) => run + 1);
    startAt.current = Math.max(0, scene.firstStart - INTRO_SECONDS);
    dispatch({ type: 'retry' });
  };

  const stop = useCallback((): void => {
    dispatch({ type: 'stop' });
  }, []);

  // Space plays and pauses (or starts, from the set-up), Esc stops. A focused button keeps its own Space.
  const onSpace = useRef<() => void>(() => undefined);
  onSpace.current = () => {
    if (state.phase === 'setup') {
      if (canStart && !matching) {
        start();
      }
    } else if (state.phase === 'countin' || state.phase === 'playing' || (state.phase === 'paused' && state.mic === 'on')) {
      toggle();
    }
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) {
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        stop();
        return;
      }
      const target = event.target instanceof Element ? event.target : null;
      if (event.key === ' ' && (target === null || target.closest('button, input, textarea, select, a, [role="switch"]') === null)) {
        event.preventDefault();
        onSpace.current();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
    };
  }, [stop]);

  const names = score.names;
  const label = (one: 'A' | 'B'): string => partName(one, names);
  const lane = state.phase === 'countin' || state.phase === 'playing' || state.phase === 'paused';
  const excludedNotes = track?.notes.filter((note) => note.excluded).length ?? 0;

  return (
    <section
      aria-labelledby={ids.title}
      data-practice-view
      data-phase={state.phase}
      data-mic={state.mic}
      className="practice-view flex min-w-0 flex-col gap-3 text-card-foreground"
    >
      <span ref={probe} aria-hidden="true" className="hidden" />
      {/* One row from 640 px up (the counters between the title and Stop); on a phone the counters drop under it. */}
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-5 gap-y-2">
        <div className="min-w-0 flex-1">
          <h2 ref={heading} id={ids.title} tabIndex={-1} className="text-[17px] font-semibold leading-6 outline-none">
            Practice
          </h2>
          <p className="truncate text-[13px] leading-5 text-muted-foreground">
            {song.title}
            {duet ? ` · ${label(part)}` : ''}
          </p>
        </div>
        <Button type="button" variant="outline" className="order-2 h-11 shrink-0 sm:order-3" onClick={stop} aria-keyshortcuts="Escape">
          <X aria-hidden="true" />
          Stop
        </Button>
      {lane ? (
        <div className="order-3 flex w-full items-baseline justify-between gap-5 tabular-nums sm:order-2 sm:w-auto sm:justify-end">
          <dl className="flex items-baseline gap-4" aria-label="Score so far">
            <div className="flex items-baseline gap-1.5">
              <dt className="text-[12.5px] text-muted-foreground">Points</dt>
              <dd className="min-w-[5ch] text-[20px] font-semibold leading-7" data-practice-points>
                <span ref={pointsText}>0</span>
              </dd>
            </div>
            <div className="flex items-baseline gap-1.5">
              <dt className="text-[12.5px] text-muted-foreground">Streak</dt>
              <dd className="min-w-[3ch] text-[20px] font-semibold leading-7" data-practice-streak>
                <span ref={streakText}>0</span>
              </dd>
            </div>
          </dl>
          <p className="text-right text-[12.5px] leading-7 whitespace-nowrap text-muted-foreground">
            {track !== null && phrase >= 0 ? `Phrase ${String(phrase + 1)} of ${String(track.phrases.length)}` : ''}
            {rate !== 1 ? ' · 0.75×' : ''}
          </p>
        </div>
      ) : null}
      </div>

      <p id={ids.status} role="status" aria-live="polite" className="sr-only">
        {state.phase === 'countin' ? String(state.count) : state.phase === 'paused' ? 'Paused' : ''}
      </p>

      {state.phase === 'setup' ? (
        <div className="practice-stage flex flex-col gap-4" data-practice-setup>
          {matching || track === null ? (
            <p role="status" className="rounded-lg bg-muted px-3 py-2 text-[13px] leading-5">
              {matching ? 'Kara is still matching the score to the song. Practice can start when it is done.' : 'This score has no match to the song yet.'}{' '}
              {matching ? null : (
                <button type="button" className="inline-flex min-h-11 items-center font-medium underline underline-offset-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/55" onClick={onAdjust}>
                  Adjust the score
                </button>
              )}
            </p>
          ) : doubtful ? (
            <p role="status" data-practice-unsure className="rounded-lg border border-border px-3 py-2 text-[13px] leading-5">
              This score doesn’t line up well, so scoring may be off — adjust it first.{' '}
              <button type="button" className="inline-flex min-h-11 items-center font-medium underline underline-offset-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/55" onClick={onAdjust}>
                Adjust the score
              </button>
            </p>
          ) : null}

          {duet ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <div role="group" aria-label="My part" className="flex flex-col gap-1">
                <p className="text-[12.5px] font-medium text-muted-foreground">My part</p>
                <div className="grid grid-cols-2 gap-2">
                  {(['A', 'B'] as const).map((one) => (
                    <Button
                      key={one}
                      type="button"
                      variant={part === one ? 'secondary' : 'outline'}
                      className="h-11"
                      aria-pressed={part === one}
                      onClick={() => {
                        setPart(one);
                        onChoice({ ...choice, mine: one });
                      }}
                    >
                      <span aria-hidden="true" className={`size-2.5 rounded-full ${one === 'A' ? 'bg-[var(--part-a)]' : 'bg-[var(--part-b)]'}`} />
                      {label(one)}
                    </Button>
                  ))}
                </div>
              </div>
              <div role="group" aria-label="Other part" className="flex flex-col gap-1">
                <p className="text-[12.5px] font-medium text-muted-foreground">Other part</p>
                <div className="grid grid-cols-3 gap-2">
                  {OTHER_PARTS.map(({ value, label: text }) => (
                    <Button
                      key={value}
                      type="button"
                      variant={choice.other === value ? 'secondary' : 'outline'}
                      className="h-11 px-2"
                      aria-pressed={choice.other === value}
                      onClick={() => {
                        onChoice({ mine: part, other: value });
                      }}
                    >
                      {text}
                    </Button>
                  ))}
                </div>
              </div>
            </div>
          ) : null}

          <div role="group" aria-labelledby={ids.mic} className="flex flex-col gap-2 rounded-lg bg-muted p-3" data-practice-mic>
            <p id={ids.mic} className="flex items-center gap-2 text-[14px] font-medium">
              <Mic aria-hidden="true" className="size-4" />
              Microphone
              {state.mic === 'on' ? (
                <Badge variant="outline" className="ml-1" data-practice-heard={heard}>
                  {heard ? 'Kara can hear you' : 'On'}
                </Badge>
              ) : null}
            </p>
            <p className={`text-[13px] leading-5 ${state.mic === 'denied' || state.mic === 'missing' || state.mic === 'failed' ? 'text-destructive' : 'text-muted-foreground'}`}>
              {MIC_WORDS[state.mic]}
            </p>
            {state.mic === 'on' ? (
              <div className="practice-meter" role="presentation">
                <span ref={meter} className="practice-meter-fill" />
              </div>
            ) : (
              <Button type="button" variant="outline" className="h-11 self-start" disabled={state.mic === 'asking'} onClick={startMic}>
                {state.mic === 'off' || state.mic === 'asking' ? 'Turn on the microphone' : 'Try again'}
              </Button>
            )}
          </div>

          <p className="flex items-start gap-2 text-[13px] leading-5 text-muted-foreground">
            <Headphones aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            Wear headphones, so the microphone hears you and not the song.
          </p>
          {transpose !== 0 && key !== 0 ? (
            <p className="text-[12.5px] leading-5 text-muted-foreground">
              {`The notes follow your key setting (${key > 0 ? '+' : '−'}${String(Math.abs(key))}).`}
            </p>
          ) : null}

          <Button type="button" size="xl" className="w-full sm:w-auto sm:self-start" disabled={!canStart || matching} onClick={start} data-practice-start>
            <Play fill="currentColor" aria-hidden="true" />
            Start singing
          </Button>
        </div>
      ) : null}

      {lane ? (
        <div className="relative">
          <div ref={wrap} className="practice-lane relative overflow-hidden rounded-lg" data-practice-lane>
            <canvas
              ref={canvas}
              className="absolute inset-0 size-full"
              role="img"
              aria-label="The notes of your part move toward the line. Your voice is the white line; a ticked bar was sung in tune."
            />
            {state.phase === 'countin' ? (
              <div className="pointer-events-none absolute inset-0 grid place-items-center" aria-hidden="true">
                <span key={state.count} className="practice-count text-[64px] font-semibold tabular-nums" data-practice-count>
                  {state.count}
                </span>
              </div>
            ) : null}
            {state.phase === 'paused' ? (
              <div className="absolute inset-0 grid place-items-center bg-background/70 p-4 text-center" data-practice-paused>
                <div className="flex max-w-sm flex-col items-center gap-3">
                  <p className="text-[15px] font-semibold">{state.pausedBy === 'mic' ? 'The microphone stopped' : 'Paused'}</p>
                  {state.pausedBy === 'mic' || state.mic !== 'on' ? (
                    <>
                      <p className="text-[13px] leading-5 text-muted-foreground">{MIC_WORDS[state.mic === 'on' ? 'on' : state.mic === 'lost' ? 'lost' : state.mic]}</p>
                      {state.mic === 'on' ? null : (
                        <Button type="button" variant="outline" className="h-11" disabled={state.mic === 'asking'} onClick={startMic}>
                          Turn the microphone back on
                        </Button>
                      )}
                    </>
                  ) : (
                    <p className="text-[13px] leading-5 text-muted-foreground">Press Space or Play to carry on.</p>
                  )}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {lane ? (
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Practice controls">
          <Button
            type="button"
            size="lg"
            className="h-11 min-w-28"
            data-practice-toggle
            aria-keyshortcuts="Space"
            disabled={state.phase === 'paused' && state.mic !== 'on'}
            onClick={toggle}
          >
            {state.phase === 'playing' || state.phase === 'countin' ? (
              <>
                <Pause fill="currentColor" aria-hidden="true" />
                Pause
              </>
            ) : (
              <>
                <Play fill="currentColor" aria-hidden="true" />
                Play
              </>
            )}
          </Button>
          <Button
            type="button"
            variant="outline"
            className="h-11"
            onClick={() => {
              goTo(Math.max(0, phrase), false);
            }}
          >
            <RotateCcw aria-hidden="true" />
            Restart phrase
          </Button>
          <Button
            type="button"
            variant={loop ? 'secondary' : 'outline'}
            className="h-11"
            aria-pressed={loop}
            data-practice-loop
            onClick={() => {
              const next = !loop;
              setLoop(next);
              loopPhrase.current = next ? Math.max(0, phrase) : null;
            }}
          >
            <Repeat aria-hidden="true" />
            Loop phrase
          </Button>
          <div role="group" aria-label="Speed" className="ml-auto grid grid-cols-2 gap-1 rounded-lg border border-border p-0.5">
            {SPEEDS.map((speed) => (
              <Button
                key={speed}
                type="button"
                variant={rate === speed ? 'secondary' : 'ghost'}
                className="h-10 min-w-14 px-2 tabular-nums"
                aria-pressed={rate === speed}
                aria-label={speed === 1 ? 'Normal speed' : 'Three quarters speed'}
                onClick={() => {
                  setRate(speed);
                }}
              >
                {speed === 1 ? '1×' : '0.75×'}
              </Button>
            ))}
          </div>
        </div>
      ) : null}

      {lane && track !== null && scene !== null ? (
        <div className="flex flex-col gap-1">
          <p className="text-[12.5px] font-medium text-muted-foreground">Jump to a phrase</p>
          <div ref={chips} className="practice-chips flex gap-2 overflow-x-auto pb-1" role="list" aria-label="Phrases">
            {track.phrases.map((one, index) => (
              <div role="listitem" key={index} className="shrink-0">
                <Button
                  type="button"
                  variant={index === phrase ? 'secondary' : 'outline'}
                  className={`h-11 max-w-56 ${one.excluded ? 'border-dashed text-muted-foreground' : ''}`}
                  data-phrase={index}
                  aria-current={index === phrase ? 'true' : undefined}
                  aria-label={`${scene.labels[index] ?? ''}${one.excluded ? ', not scored' : ''}${loop && loopPhrase.current === index ? ', looping' : ''}`}
                  onClick={() => {
                    goTo(index, false);
                  }}
                >
                  {loop && loopPhrase.current === index ? <Repeat aria-hidden="true" /> : null}
                  <span className="truncate">{scene.labels[index]}</span>
                </Button>
              </div>
            ))}
          </div>
          {track.weak.length > 0 && excludedNotes > 0 ? (
            <p className="text-[12.5px] leading-5 text-muted-foreground" data-practice-weak>
              The shaded parts aren’t scored: the score doesn’t line up with the recording there.
            </p>
          ) : null}
        </div>
      ) : null}

      {state.phase === 'result' ? (
        <div className="practice-stage flex max-w-2xl flex-col gap-4" data-practice-result aria-live="polite">
          {result === null ? null : result.summary.judged === 0 ? (
            <p className="text-[15px] leading-6">No notes were scored this time. Try again from the start.</p>
          ) : (
            <>
              <div className="flex flex-col gap-1">
                <p className="flex flex-wrap items-center gap-2 text-[15px] font-semibold">
                  {headline(result.summary.score)}
                  {result.isNew ? <Badge data-practice-best="new">New best</Badge> : null}
                  {!result.isNew && result.best !== null ? (
                    <Badge variant="outline" data-practice-best={result.best.score}>
                      {`Your best: ${String(result.best.score)}`}
                    </Badge>
                  ) : null}
                </p>
                <p className="flex items-baseline gap-1.5 tabular-nums">
                  <span className="text-[56px] font-semibold leading-none tracking-[-0.03em]" data-practice-final>
                    {result.summary.score}
                  </span>
                  <span className="text-[15px] text-muted-foreground">out of 100</span>
                </p>
                <p className="text-[12.5px] text-muted-foreground tabular-nums">
                  {`${thousands.format(result.summary.points)} points · ${String(result.summary.hits)} of ${String(result.summary.judged)} notes hit · best streak ${String(result.summary.bestStreak)}`}
                </p>
              </div>
              <dl className="grid grid-cols-2 gap-3">
                {(
                  [
                    ['Pitch', result.summary.pitch, 'How much of each note you held in tune.'],
                    ['Timing', result.summary.timing, 'How close you came in to the start of each note.'],
                  ] as const
                ).map(([name, value, hint]) => (
                  <div key={name} className="flex flex-col gap-1 rounded-lg bg-muted p-3" data-practice-measure={name.toLowerCase()}>
                    <dt className="flex items-baseline justify-between text-[13px] font-medium">
                      {name}
                      <span className="text-[17px] font-semibold tabular-nums">{value}</span>
                    </dt>
                    <dd className="flex flex-col gap-1">
                      <span className="practice-meter" aria-hidden="true">
                        <span className="practice-meter-fill" style={{ transform: `scaleX(${String(Math.max(0.02, value / 100))})` }} />
                      </span>
                      <span className="text-[12px] leading-4 text-muted-foreground">{hint}</span>
                    </dd>
                  </div>
                ))}
              </dl>
              {result.summary.bestPhrase !== null && scene !== null ? (
                <p className="text-[13px] leading-5">
                  <span className="text-muted-foreground">Best phrase: </span>
                  <span className="font-medium">{`“${scene.labels[result.summary.bestPhrase] ?? ''}”`}</span>
                  <span className="text-muted-foreground tabular-nums">{` · ${String(result.summary.phrases[result.summary.bestPhrase] ?? 0)}`}</span>
                </p>
              ) : null}
              {result.summary.retry.length > 0 && scene !== null ? (
                <div className="flex flex-col gap-1">
                  <p className="text-[13px] font-medium">Sing these again</p>
                  <div className="flex flex-wrap gap-2" data-practice-retry>
                    {result.summary.retry.map((index) => (
                      <Button
                        key={index}
                        type="button"
                        variant="outline"
                        className="h-11 max-w-full"
                        data-retry-phrase={index}
                        data-retry-score={result.summary.phrases[index] ?? 0}
                        onClick={() => {
                          goTo(index, true);
                        }}
                      >
                        <Repeat aria-hidden="true" />
                        <span className="truncate">{scene.labels[index]}</span>
                        <span className="text-muted-foreground tabular-nums">{result.summary.phrases[index]}</span>
                      </Button>
                    ))}
                  </div>
                </div>
              ) : null}
              {result.summary.excluded > 0 ? (
                <p className="text-[12.5px] leading-5 text-muted-foreground">
                  {`${String(result.summary.excluded)} ${result.summary.excluded === 1 ? 'note wasn’t' : 'notes weren’t'} scored, because the score doesn’t line up with the recording there.`}
                </p>
              ) : null}
            </>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="lg" onClick={retry} data-practice-retry-all>
              <RotateCcw aria-hidden="true" />
              Retry
            </Button>
            <Button type="button" variant="outline" size="lg" onClick={stop}>
              Done
            </Button>
          </div>
          <p className="text-[12.5px] leading-5 text-muted-foreground">Your best score is kept on this device only.</p>
        </div>
      ) : null}
      <span className="hidden" data-practice-phrase-scores={result === null ? '' : JSON.stringify(result.summary.phrases)} />
    </section>
  );
}
