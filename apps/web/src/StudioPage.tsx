import { Pause, Play, ShieldCheck, Upload } from 'lucide-react';
import { useEffect, useRef } from 'react';

import { Badge } from '@kara/ui/react/badge';
import { Button } from '@kara/ui/react/button';
import { Card } from '@kara/ui/react/card';

import { OTHER_PLATFORMS_NOTE } from '../../extension/src/popup/popup-view.ts';
import type { LibraryConnection } from '../../extension/src/studio/history.ts';
import { DownloadCta } from './components/DownloadCta.tsx';
import { LyricsCard } from './components/LyricsCard.tsx';
import { SiteNav } from './components/SiteNav.tsx';
import { SongHistory } from './components/SongHistory.tsx';
import type { LyricsConnection } from './lyrics/session.ts';

/**
 * The studio page.
 *
 * React owns the markup and the engine owns the state: every element core.ts
 * looks up is here with the same id and the same initial `hidden` value, and
 * the page never re-renders after mount, so the engine's own DOM writes are
 * not overwritten. The file picker, the drop zone and the transport are wired
 * by the engine, not by React. The list of saved songs and the lyrics card are
 * the exceptions: each is its own React subtree, which the engine never
 * touches.
 */
export function StudioPage({
  library,
  lyrics,
}: {
  readonly library: Promise<LibraryConnection>;
  readonly lyrics: Promise<LyricsConnection>;
}) {
  const file = useRef<HTMLInputElement>(null);

  /*
   * The engine writes the reason into #status and marks it `error`; an alert
   * is what a screen reader should hear for a dead end, while the ready line
   * is only a status. Nothing is re-rendered; two attributes change.
   */
  useEffect(() => {
    const status = document.querySelector<HTMLElement>('#status');
    if (status === null) {
      return;
    }
    const sync = (): void => {
      const failed = status.dataset['kind'] === 'error';
      status.setAttribute('role', failed ? 'alert' : 'status');
      status.setAttribute('aria-live', failed ? 'assertive' : 'polite');
    };
    const observer = new MutationObserver(sync);
    observer.observe(status, { attributes: true, attributeFilter: ['data-kind'] });
    sync();
    return () => {
      observer.disconnect();
    };
  }, []);

  return (
    <>
      <a
        href="#main"
        className="sr-only rounded-lg bg-background text-sm font-medium text-foreground focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:px-4 focus:py-3"
      >
        Skip to content
      </a>
      <SiteNav current="studio" />
      <main id="main" tabIndex={-1} className="pb-16 sm:pb-24">
        <section
          aria-labelledby="hero-title"
          className="studio-hero mx-auto grid w-full max-w-6xl items-start gap-10 px-4 py-10 sm:px-6 lg:grid-cols-[minmax(0,55fr)_minmax(0,45fr)] lg:gap-14 lg:py-16"
        >
          <div className="max-w-2xl">
            <h1
              id="hero-title"
              className="text-balance text-[34px] font-semibold leading-[1.05] tracking-[-0.035em] md:text-[44px]"
            >
              Take the vocal out. Sing the song.
            </h1>
            <p className="hero-lede mt-5 max-w-[54ch] text-[15px] leading-7 text-muted-foreground">
              Kara takes the vocal out of a song so you can sing over the backing. Use it on a
              YouTube video with the extension, or drop in a song file you own here. Change the
              key to fit your voice. Everything runs on your computer: nothing is uploaded.
            </p>
            <DownloadCta
              className="hero-cta mt-8"
              secondary={
                <Button
                  variant="outline"
                  size="xl"
                  render={<a href="/extension/" />}
                  className="w-full sm:w-auto"
                >
                  How to install
                </Button>
              }
            />
          </div>

          <Card className="file-card gap-0 overflow-hidden border-border p-0 shadow-sm">
            <div className="file-intro flex flex-col gap-3 border-b border-border px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 id="file-title" className="text-[15px] font-semibold">
                  Or use a song file
                </h2>
                <p className="mt-1 text-[13px] leading-5 text-muted-foreground">
                  Separated here, in this tab.
                </p>
              </div>
              <Badge variant="outline" className="w-fit text-muted-foreground">
                <ShieldCheck aria-hidden="true" />
                Stays on this device
              </Badge>
            </div>

            <div className="studio-body p-5">
              <p id="notice" role="status" hidden />

              <div id="drop">
                <span className="drop-icon" aria-hidden="true">
                  <Upload className="size-5" />
                </span>
                <strong>Drop a song here</strong>
                <span>MP3, WAV, M4A, FLAC or OGG</span>
                <input
                  ref={file}
                  id="file"
                  type="file"
                  accept="audio/*,.mp3,.wav,.m4a,.flac,.ogg"
                  hidden
                />
                <Button id="choose" type="button" variant="outline" size="lg" className="mt-3">
                  Choose a file
                </Button>
                <p className="drop-note">{OTHER_PLATFORMS_NOTE}</p>
              </div>

              <div id="working" hidden>
                <div className="min-w-0">
                  <strong id="fileName" className="block truncate text-[15px] font-semibold">
                    &mdash;
                  </strong>
                  <p className="mt-1 text-[13px] leading-5 text-muted-foreground">
                    Keep this tab open while it works.
                  </p>
                </div>
                <div
                  id="bar"
                  className="bar"
                  role="progressbar"
                  aria-label="Getting the song ready"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={0}
                >
                  <span id="barFill" className="bar-fill" />
                </div>
                <p id="workingStatus" className="working-status" role="status" aria-live="polite">
                  Reading the file&hellip;
                </p>
              </div>

              <div id="mixer" className="studio" hidden>
                {/* The practice screen, while it is open; the lyrics card fills it. */}
                <div id="practiceStage" />
                <section className="deck" aria-label="Playback">
                  <div className="transport">
                    <button id="play" type="button" className="play" aria-label="Play the mix">
                      <Play className="play-glyph size-5" fill="currentColor" aria-hidden="true" />
                      <Pause className="pause-glyph size-5" fill="currentColor" aria-hidden="true" />
                    </button>
                    <div className="now">
                      <h2 id="songName">&mdash;</h2>
                      <span className="clock" id="clock" role="status" aria-live="off">
                        <b id="elapsed">0:00</b> / <span id="total">0:00</span>
                      </span>
                    </div>
                  </div>
                  <div className="wave-well dark">
                    <canvas
                      id="wave"
                      className="wave"
                      height={88}
                      aria-label="The song, with the playhead"
                    />
                  </div>
                  <div className="key-read" aria-hidden="true">
                    <span className="key-cap">Key</span>
                    <span className="key-words" id="keyWords">
                      Original key
                    </span>
                  </div>
                  {/* The Practice button, once the song has a score; the lyrics card fills it. */}
                  <div id="practiceEntry" />
                </section>

                <LyricsCard lyrics={lyrics} />

                <div id="panelSlot" />

                <p className="studio-note">
                  The file is a 44.1 kHz WAV. What is mixed here is what lands in it, so mute or
                  solo before you save.
                </p>
              </div>

              <p id="status" role="status" aria-live="polite" />

              <div className="error-actions">
                <Button
                  type="button"
                  variant="outline"
                  size="lg"
                  onClick={() => file.current?.click()}
                >
                  Try another file
                </Button>
              </div>

              <SongHistory library={library} />
            </div>
          </Card>
        </section>
      </main>
    </>
  );
}
