import { ChevronDown } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';

import { Button } from '@kara/ui/react/button';
import { Progress } from '@kara/ui/react/progress';

import type { ReadySong } from '../../../extension/src/studio/core.ts';
import { parseLrc } from '../lyrics/lrc.ts';
import type { LyricsConnection } from '../lyrics/session.ts';
import { partName } from '../lyrics/singers.ts';
import type { SongLyrics, TimingMethod } from '../lyrics/timeline.ts';
import { adjustNeeded, autoStep, POOR_FIT_SENTENCE } from '../score/auto.ts';
import { partNotes, type SongScore } from '../score/store.ts';

// The reader, the preview and the fit are fetched when a score is added or
// kept with the song, not with the page.
const ScorePanel = lazy(() => import('./ScorePanel.tsx'));

/** How long the text must stand still before it is timed from the score. */
const TYPING_PAUSE_MS = 800;
/** How often the separation is asked whether the vocals are ready. */
const VOCALS_POLL_MS = 400;

type Phase = 'idle' | 'working' | 'poor' | 'failed';

const leadOf = (score: SongScore): number | null => (partNotes(score, 'a').length > 0 ? score.a : partNotes(score, 'b').length > 0 ? score.b : null);

/** The parts in play, as the card names them: "Male and Female". */
function partsLabel(score: SongScore): string {
  const name = (part: 'a' | 'b'): string => partName(part === 'a' ? 'A' : 'B', score.names);
  const have = (['a', 'b'] as const).filter((part) => partNotes(score, part).length > 0);
  return have.map(name).join(' and ');
}

/** Resolves with the vocals as soon as the stem is separated; rejects when aborted. */
function vocalsWhenReady(connection: LyricsConnection, signal: AbortSignal): Promise<NonNullable<ReturnType<LyricsConnection['vocals']>>> {
  return new Promise((resolve, reject) => {
    const look = (): void => {
      if (signal.aborted) {
        reject(new DOMException('Stopped.', 'AbortError'));
        return;
      }
      const vocal = connection.vocals();
      if (vocal === null) {
        window.setTimeout(look, VOCALS_POLL_MS);
      } else {
        resolve(vocal);
      }
    };
    look();
  });
}

/**
 * The Score row of the lyrics card: add a MIDI file and nothing else. The
 * score is fitted to the song and the lyrics are timed from it by themselves,
 * now or as soon as they are pasted; the card says so in one line. The
 * technical controls are behind Adjust, which opens by itself only when the
 * fit is poor.
 */
export function ScoreRow({
  connection,
  song,
  text,
  editing,
  kept,
  method,
  onTimed,
  onScore,
  adjustRequest = 0,
}: {
  readonly connection: LyricsConnection;
  readonly song: ReadySong;
  /** The lyrics as pasted, or as kept with the song. */
  readonly text: string;
  /** True while the card shows the paste box. */
  readonly editing: boolean;
  /** The text of the lyrics kept with the song, or null. */
  readonly kept: string | null;
  /** How the kept lyrics were timed. */
  readonly method: TimingMethod | null;
  readonly onTimed: (lyrics: SongLyrics) => void;
  /**
   * Hears the score kept with the song, whether it is still being matched,
   * and whether the match was poor, for the Practice button.
   */
  readonly onScore?: (state: { readonly score: SongScore | null; readonly matching: boolean; readonly unsure: boolean }) => void;
  /** Changes when something asks for Adjust to be opened and shown. */
  readonly adjustRequest?: number;
}) {
  const [score, setScore] = useState<SongScore | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState<Phase>('idle');
  const [fraction, setFraction] = useState<number | null>(null);
  const [message, setMessage] = useState('');
  const [report, setReport] = useState('');
  const [countsOff, setCountsOff] = useState(false);
  const [wantFit, setWantFit] = useState(false);
  const [pending, setPending] = useState(false);
  /** The lead track an automatic fit has been tried for. */
  const [tried, setTried] = useState<number | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const current = useRef(song.songId);
  current.current = song.songId;
  const latest = useRef({ score, text });
  latest.current = { score, text };
  const fitter = useRef<AbortController | null>(null);
  const timed = useRef(onTimed);
  timed.current = onTimed;
  const told = useRef(onScore);
  told.current = onScore;
  const group = useRef<HTMLDivElement>(null);

  const plain = text.trim() !== '' && parseLrc(text) === null;
  const lead = score === null ? null : leadOf(score);

  const stopFit = useCallback((): void => {
    fitter.current?.abort();
    fitter.current = null;
  }, []);

  useEffect(() => {
    let live = true;
    setScore(null);
    setError('');
    setOpen(false);
    setPhase('idle');
    setFraction(null);
    setMessage('');
    setReport('');
    setCountsOff(false);
    setWantFit(false);
    setPending(false);
    setTried(null);
    void connection.scores.load(song.songId).then((loaded) => {
      if (live) {
        setScore(loaded);
      }
    });
    return () => {
      live = false;
      stopFit();
    };
  }, [connection, song.songId, stopFit]);

  const change = useCallback(
    (next: SongScore | null): void => {
      setScore(next);
      void connection.scores.save(song.songId, next);
    },
    [connection, song.songId],
  );

  /** A change made in Adjust: time again, and fit again when the lead part moved. */
  const adjust = (next: SongScore): void => {
    if (score !== null && leadOf(next) !== leadOf(score)) {
      setWantFit(true);
      setTried(null);
    }
    setPending(true);
    change(next);
  };

  const runFit = useCallback(
    (from: SongScore): void => {
      const notes = partNotes(from, from.a !== null && partNotes(from, 'a').length > 0 ? 'a' : 'b');
      const controller = new AbortController();
      stopFit();
      fitter.current = controller;
      const mine = from.a !== null && partNotes(from, 'a').length > 0 ? from.a : from.b;
      setPhase('working');
      setFraction(null);
      setMessage('');
      void (async () => {
        try {
          const vocal = await vocalsWhenReady(connection, controller.signal);
          const { fitInWorker } = await import('../score/fit-client.ts');
          const result = await fitInWorker({ notes, samples: vocal.samples, sampleRate: vocal.sampleRate }, setFraction, controller.signal);
          if (controller.signal.aborted) {
            return;
          }
          const now = latest.current.score;
          setMessage(result.message);
          setTried(mine);
          if (result.map !== null && result.level !== 'poor' && now !== null) {
            change({
              ...now,
              map: result.map,
              shift: 0,
              fit: { level: result.level, rate: result.rate, transpose: result.transpose, weak: result.weak },
            });
          }
          const bad = adjustNeeded(result.level, false) || result.map === null;
          setPhase(bad ? 'poor' : 'idle');
          if (bad) {
            setOpen(true);
          }
        } catch (cause: unknown) {
          if (controller.signal.aborted) {
            return;
          }
          setTried(mine);
          setMessage(cause instanceof Error ? cause.message : 'The score could not be fitted.');
          setPhase('failed');
          setOpen(true);
        } finally {
          if (fitter.current === controller) {
            fitter.current = null;
            setFraction(null);
          }
        }
      })();
    },
    [change, connection, stopFit],
  );

  // A paste or an edit of the text, once it stands still, is timed from the score.
  useEffect(() => {
    if (score === null || !editing || text.trim() === '' || text === (kept ?? '')) {
      return;
    }
    const timer = window.setTimeout(() => {
      setPending(true);
    }, TYPING_PAUSE_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [score, text, editing, kept]);

  useEffect(() => {
    told.current?.({ score, matching: phase === 'working', unsure: phase === 'poor' || phase === 'failed' });
  }, [score, phase]);

  // Asked from outside (Practice's "Adjust the score"): open Adjust and bring it into view.
  useEffect(() => {
    if (adjustRequest === 0) {
      return;
    }
    setOpen(true);
    const frame = requestAnimationFrame(() => {
      const button = group.current?.querySelector<HTMLElement>('[data-score-adjust]');
      button?.scrollIntoView({ block: 'center' });
      button?.focus();
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [adjustRequest]);

  // Nothing to choose from: the one place a person has to look.
  useEffect(() => {
    if (score !== null && lead === null) {
      setOpen(true);
    }
  }, [score, lead]);

  // What to do next, whenever something has changed.
  const step =
    score === null
      ? 'idle'
      : autoStep({
          hasLead: lead !== null,
          mapped: score.map !== null,
          fitTried: tried !== null && tried === lead,
          fitting: phase === 'working',
          wantFit,
          pending,
          plainText: plain,
        });
  useEffect(() => {
    if (score === null) {
      return;
    }
    if (step === 'fit') {
      setWantFit(false);
      runFit(score);
    } else if (step === 'time') {
      setPending(false);
      void import('../score/timing.ts').then(async ({ timeFromScore }) => {
        const { applyMap } = await import('../score/timemap.ts');
        const { effectiveMap } = await import('../score/store.ts');
        const { score: now, text: said } = latest.current;
        if (now === null || current.current !== song.songId) {
          return;
        }
        const map = effectiveMap(now);
        const timing = timeFromScore(said, { a: partNotes(now, 'a'), b: partNotes(now, 'b') }, (seconds) => applyMap(map, seconds), now.names);
        if (timing === null) {
          return;
        }
        setReport(timing.report);
        setCountsOff(timing.countsOff);
        if (adjustNeeded(null, timing.countsOff)) {
          setOpen(true);
        }
        timed.current(timing.lyrics);
      });
    }
  }, [step, score, runFit, song.songId]);

  const pick = (file: File | undefined): void => {
    if (file === undefined) {
      return;
    }
    const mine = song.songId;
    setBusy(true);
    setError('');
    void import('../score/import.ts')
      .then(({ readScoreFile }) => readScoreFile(file))
      .then((read) => {
        if (mine === current.current) {
          stopFit();
          setOpen(false);
          setPhase('idle');
          setMessage('');
          setReport('');
          setCountsOff(false);
          setTried(null);
          setWantFit(true);
          setPending(true);
          change(read);
        }
      })
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : 'This file could not be read as a MIDI score.');
      })
      .finally(() => {
        setBusy(false);
      });
  };

  const remove = (): void => {
    stopFit();
    setPhase('idle');
    setFraction(null);
    setOpen(false);
    setPending(false);
    setWantFit(false);
    change(null);
  };

  let status = '';
  if (score !== null) {
    if (lead === null) {
      status = 'No singing part was found. Open Adjust to choose the tracks.';
    } else if (phase === 'working') {
      status = 'Matching the score to the song…';
    } else if (phase === 'poor' || phase === 'failed' || countsOff) {
      status = POOR_FIT_SENTENCE;
    } else if (score.map !== null && method === 'score') {
      status = `Matched to the score · ${partsLabel(score)}`;
    } else if (score.map !== null && text.trim() === '') {
      status = `Score matched · ${partsLabel(score)}. Paste the lyrics and they will be timed from it.`;
    } else if (score.map !== null && !plain) {
      status = 'These lyrics already have timestamps, so they do not need the score.';
    } else if (score.map !== null) {
      status = 'Timing the lyrics from the score…';
    }
  }

  return (
    <div ref={group} role="group" aria-label="Score" data-score className="flex flex-col gap-2 border-t border-border pt-3">
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-2">
        <h4 className="text-[14px] font-semibold">Score</h4>
        <Button
          type="button"
          variant="outline"
          className="h-11"
          disabled={busy}
          onClick={() => {
            input.current?.click();
          }}
        >
          {score === null ? 'Add a MIDI score' : 'Replace the score'}
        </Button>
        <input
          ref={input}
          type="file"
          accept=".mid,.midi,.kar,audio/midi,audio/x-midi"
          className="sr-only"
          tabIndex={-1}
          aria-label="MIDI score file"
          onChange={(event) => {
            pick(event.target.files?.[0]);
            event.target.value = '';
          }}
        />
      </div>
      {score === null ? (
        <p className="text-[12.5px] leading-5 text-muted-foreground">
          A MIDI score times the lyrics for you, word by word, and tells the two parts of a duet apart. The file is
          read and kept on this device; it is never sent anywhere.
        </p>
      ) : (
        <>
          <p role="status" aria-live="polite" data-score-status className="text-[13px] leading-5 text-foreground empty:hidden">
            {status}
          </p>
          {phase === 'working' ? (
            <Progress value={fraction === null ? null : Math.round(fraction * 100)} aria-label="Matching the score to the song" />
          ) : null}
          <div className="flex flex-col gap-2">
            <Button
              type="button"
              variant="ghost"
              className="h-11 self-start px-2"
              aria-expanded={open}
              aria-controls="score-adjust"
              data-score-adjust
              onClick={() => {
                setOpen(!open);
              }}
            >
              Adjust
              <ChevronDown aria-hidden="true" className={open ? 'rotate-180' : ''} />
            </Button>
            {open ? (
              <div id="score-adjust" role="region" aria-label="Adjust the score" className="flex flex-col gap-3 border-l border-border pl-3">
                <Suspense fallback={<p className="text-[12.5px] text-muted-foreground">Loading the score…</p>}>
                  <ScorePanel
                    connection={connection}
                    score={score}
                    text={text}
                    report={report}
                    message={message}
                    fitting={phase === 'working'}
                    fraction={fraction}
                    onChange={adjust}
                    onMessage={setMessage}
                    onFit={() => {
                      setTried(null);
                      setPending(true);
                      runFit(score);
                    }}
                    onTime={() => {
                      setPending(true);
                    }}
                    onRemove={remove}
                  />
                </Suspense>
              </div>
            ) : null}
          </div>
        </>
      )}
      <p role="alert" className="text-[13px] leading-5 text-destructive empty:hidden">
        {error}
      </p>
    </div>
  );
}
