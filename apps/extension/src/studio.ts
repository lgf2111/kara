import '@kara/ui/theme.css';

import { handOffToServiceWorker } from './offscreen/hand-off.ts';
import { startStudio } from './studio/core.ts';

/**
 * The extension's Kara Studio: the model, the worklets and the runtime are
 * inside the package, and a finished file goes to the service worker to save.
 * Absolute paths, because the separation worker fetches the model and the
 * runtime too, and a relative path there resolves against the worker's own
 * directory.
 */
startStudio({
  weightsBase: '/weights/htdemucs-web',
  runtimePath: '/ort/',
  playbackWorkletUrl: '/stem-player.js',
  pitchWorkletUrl: '/signalsmith-stretch.js',
  download: handOffToServiceWorker,
});
