import { Trash2 } from 'lucide-react';
import { useCallback, useEffect, useId, useState } from 'react';

import { Button } from '@kara/ui/react/button';

import { formatBytes } from '../../../extension/src/cache/status.ts';
import type {
  HistoryListing,
  HistorySong,
  LibraryConnection,
} from '../../../extension/src/studio/history.ts';
import { allBest, keepBestOnly, pageStorage, type BestScore } from '../practice/best.ts';

const mmss = (seconds: number): string => {
  const whole = Math.max(0, Math.round(seconds));
  return `${String(Math.floor(whole / 60))}:${String(whole % 60).padStart(2, '0')}`;
};

const DAY = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });

/** "Added today" reads better than today's date, and is what a person checks for. */
function added(at: number, now: Date): string {
  const when = new Date(at);
  return when.toDateString() === now.toDateString() ? 'Added today' : `Added ${DAY.format(when)}`;
}

const count = (songs: number): string => `${String(songs)} ${songs === 1 ? 'song' : 'songs'}`;

const megabytes = (bytes: number): string => `${String(Math.round(bytes / 1_000_000))} MB`;

function Row({
  song,
  best,
  busy,
  onOpen,
  onRemove,
}: {
  readonly song: HistorySong;
  /** The song's best practice score, when it has one. */
  readonly best: BestScore | undefined;
  readonly busy: boolean;
  readonly onOpen: (song: HistorySong) => void;
  readonly onRemove: (song: HistorySong) => void;
}) {
  const meta = useId();
  return (
    <li className="flex items-center gap-1 rounded-lg border border-border bg-background">
      <button
        type="button"
        className="flex min-h-14 min-w-0 flex-1 flex-col items-start justify-center rounded-lg px-3 py-2 text-left outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/55 disabled:opacity-50"
        aria-label={`Open ${song.title}`}
        aria-describedby={meta}
        disabled={busy}
        onClick={() => {
          onOpen(song);
        }}
      >
        <span className="block w-full truncate text-[14px] font-semibold text-foreground">
          {song.title}
        </span>
        <span id={meta} className="block text-[12.5px] leading-5 text-muted-foreground">
          {`${mmss(song.seconds)} · ${formatBytes(song.bytes)} · ${added(song.addedAt, new Date())}${best === undefined ? '' : ` · Practice best ${String(best.score)}`}`}
        </span>
      </button>
      <Button
        type="button"
        variant="ghost"
        size="icon-lg"
        className="mr-1 text-muted-foreground"
        aria-label={`Remove ${song.title}`}
        title="Remove from this device"
        disabled={busy}
        onClick={() => {
          onRemove(song);
        }}
      >
        <Trash2 aria-hidden="true" />
      </Button>
    </li>
  );
}

/**
 * The songs already separated on this device, under the drop zone.
 *
 * The engine owns the rest of the card and writes it directly; this list is
 * React's own subtree, and only it re-renders. It reads the store again after
 * every change rather than keeping a copy, because the engine saves a song on
 * its own schedule and the store is the one thing both sides agree on.
 */
export function SongHistory({ library }: { readonly library: Promise<LibraryConnection> }) {
  const [connection, setConnection] = useState<LibraryConnection | null>(null);
  const [listing, setListing] = useState<HistoryListing | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [bests, setBests] = useState<Readonly<Record<string, BestScore>>>({});

  const refresh = useCallback(async (from: LibraryConnection): Promise<void> => {
    const next = await from.history.list().catch(() => null);
    setListing(next ?? { songs: [], bytes: 0 });
    const storage = pageStorage();
    if (storage !== null) {
      // A best score goes with its song, as its lyrics do.
      if (next !== null) {
        keepBestOnly(storage, next.songs.map((song) => song.songId));
      }
      setBests(allBest(storage));
    }
  }, []);

  // A practice run that sets a new best says so, and the list shows it.
  useEffect(() => {
    const read = (): void => {
      const storage = pageStorage();
      setBests(storage === null ? {} : allBest(storage));
    };
    window.addEventListener('kara-practice-best', read);
    return () => {
      window.removeEventListener('kara-practice-best', read);
    };
  }, []);

  useEffect(() => {
    let live = true;
    let unsubscribe = (): void => undefined;
    void library.then((from) => {
      if (!live) {
        return;
      }
      setConnection(from);
      void refresh(from);
      unsubscribe = from.subscribe((event) => {
        if (event.type === 'saved' && event.dropped.length > 0) {
          setMessage(
            event.dropped.length === 1
              ? `The oldest song, ${event.dropped[0]?.title ?? ''}, was removed to make room.`
              : `The ${String(event.dropped.length)} oldest songs were removed to make room.`,
          );
        }
        void refresh(from);
      });
    });
    return () => {
      live = false;
      unsubscribe();
    };
  }, [library, refresh]);

  const open = (song: HistorySong): void => {
    if (connection === null) {
      return;
    }
    setMessage('');
    // The mixer opens at the top of the card; on a phone that is off screen.
    document.getElementById('file-title')?.scrollIntoView({ block: 'nearest' });
    void connection.open(song);
  };

  const remove = (song: HistorySong): void => {
    if (connection === null) {
      return;
    }
    setBusy(true);
    void connection.history
      .remove(song.key)
      .then(
        () => {
          setMessage(`Removed ${song.title} from this device.`);
        },
        () => {
          setMessage(`${song.title} could not be removed. Try again.`);
        },
      )
      .finally(() => {
        setBusy(false);
        void refresh(connection);
      });
  };

  const clear = (): void => {
    if (connection === null) {
      return;
    }
    setBusy(true);
    void connection.history
      .clear()
      .then(
        () => {
          setMessage('Cleared. No songs are kept on this device now.');
        },
        () => {
          setMessage('The songs could not be cleared. Try again.');
        },
      )
      .finally(() => {
        setBusy(false);
        void refresh(connection);
      });
  };

  const history = connection?.history ?? null;
  const songs = listing?.songs ?? [];

  return (
    <section
      id="history"
      aria-labelledby="history-title"
      className="mt-6 border-t border-border pt-5"
    >
      <div className="flex min-h-11 items-center justify-between gap-3">
        <h2 id="history-title" className="text-[15px] font-semibold">
          Your songs
        </h2>
        {history?.persistent === true && songs.length > 0 ? (
          <Button
            type="button"
            variant="outline"
            className="h-11"
            disabled={busy}
            onClick={clear}
          >
            Clear all
          </Button>
        ) : null}
      </div>

      {history === null || listing === null ? (
        <p className="mt-1 text-[13px] leading-5 text-muted-foreground">
          Looking for songs on this device&hellip;
        </p>
      ) : history.persistent ? (
        <>
          <p className="mt-1 text-[13px] leading-5 text-muted-foreground">
            <strong className="font-medium text-foreground">
              Saved on this device only. Clear any time.
            </strong>{' '}
            Your song file never leaves this device; its separated parts stay here until you clear
            them, so the song opens again without waiting.
          </p>
          {songs.length === 0 ? (
            <p className="mt-3 rounded-lg border border-dashed border-border px-3 py-4 text-[13px] leading-5 text-muted-foreground">
              No songs yet. A song you open here is listed, and opens at once next time.
            </p>
          ) : (
            <>
              <ul aria-labelledby="history-title" className="mt-3 flex flex-col gap-2">
                {songs.map((song) => (
                  <Row key={song.key} song={song} best={bests[song.songId]} busy={busy} onOpen={open} onRemove={remove} />
                ))}
              </ul>
              <p className="mt-3 text-[13px] leading-5 text-muted-foreground">
                {`${count(songs.length)} · ${formatBytes(listing.bytes)} on this device`}
              </p>
            </>
          )}
          <p className="mt-1 text-[12.5px] leading-5 text-muted-foreground">
            {`Keeps your last ${String(history.songLimit)} songs, up to ${megabytes(history.byteLimit)}. The oldest is removed first.`}
          </p>
        </>
      ) : (
        <p className="mt-1 text-[13px] leading-5 text-muted-foreground">
          This browser cannot keep songs on this device, so each song is separated again when you
          open it. Nothing is saved.
        </p>
      )}

      <p role="status" aria-live="polite" className="mt-2 text-[13px] leading-5 text-foreground empty:hidden">
        {message}
      </p>
    </section>
  );
}
