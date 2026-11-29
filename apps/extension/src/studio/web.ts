import { probeGpu } from '../../../web/src/separation/backend-choice.ts';
import { decideBackend } from '../../../web/src/separation/backend-policy.ts';
import {
  describeLyricsModel,
  lyricsStore,
  type LyricsConnection,
} from '../../../web/src/lyrics/session.ts';
import { createIndexedDbScoreStore, createMemoryScoreStore } from '../../../web/src/score/store.ts';
import { ensureWeights, WEIGHTS_PATH } from '../../../web/src/studio/weights.ts';
import { startStudio } from './core.ts';
import {
  canKeepSongs,
  contentSongId,
  createDeviceStemCache,
  createSongHistory,
  localStorageNotes,
  type LibraryConnection,
  type LibraryEvent,
} from './history.ts';

/**
 * Kara Studio on the web, at kara.leeguanfeng.com/.
 *
 * The same page as the extension's, started with the website's answers to the
 * three things that differ: the model is fetched once and kept in Cache
 * Storage instead of shipping in a package, the separated stems are kept in
 * this site's own OPFS stem cache so a song opens again without separating
 * (or in this tab's memory when the browser cannot keep them), a finished file
 * is saved with a link instead of a service worker, and the person is told
 * when this browser cannot use the GPU, because the CPU does the same work far
 * more slowly.
 * Nothing here is uploaded: the page's policy allows it no other origin, and
 * the picked file itself is never written anywhere.
 */

/** Saves a blob URL as a file, the way any page does. */
function saveWithLink(url: string, filename: string): void {
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.hidden = true;
  // Some browsers only follow a link that is in the document.
  document.body.append(link);
  link.click();
  link.remove();
}

const NO_GPU_NOTICE =
  'This browser has no WebGPU, so separating takes several minutes instead of one or two. ' +
  'Chrome 116+ on a desktop is faster.';

/**
 * One probe for the page and the first file. The answer is a fact about this
 * browser, not about the song, so it is read once and the notice is shown
 * before anyone picks a file: the cost of the wait is part of choosing.
 */
const gpu = probeGpu();

function showBrowserNotice(): void {
  void gpu.then((capability) => {
    const choice = decideBackend({ capability, override: null, blockedReason: null });
    const notice = document.querySelector<HTMLElement>('#notice');
    if (notice === null) {
      return;
    }
    notice.textContent = choice.backend === 'wasm' ? NO_GPU_NOTICE : '';
    notice.hidden = choice.backend !== 'wasm';
  });
}

showBrowserNotice();

/**
 * Asked once, before the first song: a browser either can keep songs or
 * cannot, and the list says which before anyone picks a file.
 */
const keepsSongs = await canKeepSongs();
// An imported score lives in IndexedDB on this device, beside the song it
// belongs to; without a list of songs it lasts as long as this tab.
const scores = keepsSongs && typeof indexedDB !== 'undefined' ? createIndexedDbScoreStore() : createMemoryScoreStore();
const history = createSongHistory({
  cache: keepsSongs ? createDeviceStemCache() : null,
  notes: localStorageNotes(),
  scores,
});
// What an interrupted write or an older version left is tidied before the
// list is first read. A failure leaves the list as it is; it is not a reason
// to stop the studio.
await history.prepare().catch(() => undefined);

const listeners = new Set<(event: LibraryEvent) => void>();
const tell = (event: LibraryEvent): void => {
  for (const listener of listeners) {
    listener(event);
  }
};

const studio = startStudio({
  weightsBase: WEIGHTS_PATH.replace(/\/$/u, ''),
  runtimePath: '/spike-ort/',
  playbackWorkletUrl: '/stem-player.js',
  pitchWorkletUrl: '/signalsmith-stretch.js',
  download: saveWithLink,
  engine: {
    createSeparator: () =>
      new Worker(new URL('./cached-separator.worker.ts', import.meta.url), { type: 'module' }),
    // The separated stems, kept on this device (never the picked file
    // itself), or held in this tab's memory when the browser cannot keep them.
    cache: history.cache,
    prepareCache: () => history.prepare(),
  },
  // By content, so the same song finds its stems whatever the file is called.
  songId: (file) => contentSongId(file),
  library: {
    has: (songId) => history.has(songId),
    saved: (song) => {
      void history
        .remember(song.songId, song)
        .then((dropped) => {
          tell({ type: 'saved', dropped });
        })
        .catch(() => {
          tell({ type: 'saved', dropped: [] });
        });
    },
    lost: () => {
      tell({ type: 'lost' });
    },
  },
  prepareModel: async (ui) => {
    const capability = await gpu;
    const choice = decideBackend({
      capability,
      override: null,
      blockedReason: null,
    });
    ui.notice(choice.backend === 'wasm' ? NO_GPU_NOTICE : null);
    await ensureWeights(WEIGHTS_PATH.replace(/\/$/u, ''), (progress) => {
      ui.progress(progress);
    });
  },
});

/** What the page's list of songs is given once the studio is running. */
export const library: LibraryConnection = {
  history,
  open: (song) =>
    studio.openSaved({
      songId: song.songId,
      title: song.title,
      fileName: song.fileName,
      seconds: song.seconds,
      peaks: history.peaks(song.key),
    }),
  subscribe: (listener) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};

/**
 * What the page's lyrics card is given: the studio's clock and vocal, and the
 * song list's note for each song, which is where the lyrics are kept.
 */
export const lyrics: LyricsConnection = {
  keeps: history.persistent,
  onSong: (listener) => studio.onSong(listener),
  position: () => studio.position(),
  playing: () => studio.playing(),
  setPlaying: (playing) => {
    studio.setPlaying(playing);
  },
  seek: (seconds) => {
    studio.seek(seconds);
  },
  setRate: (rate) => {
    studio.setRate(rate);
  },
  key: () => studio.key(),
  setVocalsGate: (gate) => {
    studio.setVocalsGate(gate);
  },
  vocals: () => studio.vocals(),
  duet: {
    startDuet: (config, guide) => {
      studio.startDuet(config, guide);
    },
    setDuetMix: (mix) => {
      studio.setDuetMix(mix);
    },
    clearDuet: () => {
      studio.clearDuet();
    },
    onDuet: (listener) => studio.onDuet(listener),
  },
  ...lyricsStore(history),
  describeModel: describeLyricsModel,
  scores,
  // The same policy as separation: WebGPU only where the half-precision
  // shaders this model's weights need are there.
  backend: async () =>
    decideBackend({ capability: await gpu, override: null, blockedReason: null }).backend,
};
