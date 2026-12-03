// The engine imports a package that ships no declarations; the extension's
// shim is the one copy of them. A type reference is the way to add an ambient
// module to this program; an import would be a runtime request.
// eslint-disable-next-line @typescript-eslint/triple-slash-reference
/// <reference path="../../extension/src/signalsmith-stretch.d.ts" />
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';

import '../../extension/src/studio/studio.css';
import './site.css';
import type { LibraryConnection } from '../../extension/src/studio/history.ts';
import type { LyricsConnection } from './lyrics/session.ts';
import { StudioPage } from './StudioPage.tsx';
import { browserSupported } from './browser-support.ts';
import { UnsupportedBrowser } from './components/UnsupportedBrowser.tsx';

const container = document.getElementById('root');
if (container === null) {
  throw new Error('the page has no root');
}

/*
 * The engine looks its elements up when its module is evaluated, so the page
 * has to be in the DOM before the import below starts. flushSync makes the
 * first render commit now rather than at the next tick. Nothing re-renders
 * after that: core.ts writes the states itself.
 */
/*
 * The list of saved songs is React's, not the engine's, but it needs the
 * running studio. It is handed a promise now and the studio when it exists.
 */
let connect: (library: LibraryConnection) => void = () => undefined;
const library = new Promise<LibraryConnection>((resolve) => {
  connect = resolve;
});
// The lyrics card is the same: React's, handed the studio once it runs.
let connectLyrics: (lyrics: LyricsConnection) => void = () => undefined;
const lyrics = new Promise<LyricsConnection>((resolve) => {
  connectLyrics = resolve;
});

// Elsewhere the engine would crash (a phone) or never start (Safari), so it is not loaded at all.
if (!browserSupported()) {
  createRoot(container).render(<UnsupportedBrowser current="studio" />);
} else {
  flushSync(() => {
    createRoot(container).render(<StudioPage library={library} lyrics={lyrics} />);
  });

  void import('../../extension/src/studio/web.ts')
    .then((studio) => {
      connect(studio.library);
      connectLyrics(studio.lyrics);
    })
    .catch((cause: unknown) => {
      console.error('The studio could not start.', cause);
    });
}
