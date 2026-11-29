import { packet } from '../protocol.ts';

/**
 * The extension's way of saving a file the engine has made.
 *
 * An offscreen document and an extension page cannot call `chrome.downloads`;
 * only the service worker can, so the engine's object URL is handed to it and
 * it starts the download. This is the whole of what the extension adds to
 * "save this": the engine itself only knows that something saves a file, which
 * is what lets a website give it a plain link instead.
 */
export function handOffToServiceWorker(url: string, filename: string): void {
  chrome.runtime
    .sendMessage(packet('background', { type: 'request-download', url, filename }))
    .catch(() => undefined);
}
