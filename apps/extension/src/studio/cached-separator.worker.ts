/// <reference lib="webworker" />
import { installWeightCache } from '../../../web/src/studio/weights.ts';
import '../separation/separator.worker.ts';

/**
 * The extension's separation worker, started on a website.
 *
 * Identical to the one the extension runs, except that its `fetch` looks in
 * Cache Storage for the model before it asks the network, because that is where
 * `ensureWeights` left it. The worker's own listener is attached by the import
 * above; this only has to patch `fetch` before the first message is handled,
 * and module evaluation finishes before any message can be.
 */
installWeightCache();
