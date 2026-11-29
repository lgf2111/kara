/** The published rule, run against a fake page: what it asks for and what it reports. */
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const RULE = readFileSync(new URL('../src/youtube/kara-rule.js', import.meta.url), 'utf8');

interface Report {
  readonly url: string;
  readonly mimeType: string;
  readonly contentLength: number;
  readonly title: string;
}

function player(videoId: string, isLive = false): unknown {
  return {
    playabilityStatus: { status: 'OK' },
    videoDetails: { videoId, title: 'Invented song', isLive },
    streamingData: {
      adaptiveFormats: [
        { url: 'https://media.example/video', mimeType: 'video/mp4', bitrate: 900_000 },
        { url: 'https://media.example/low', mimeType: 'audio/mp4', bitrate: 48_000, contentLength: '100' },
        { url: 'https://media.example/high', mimeType: 'audio/webm; codecs="opus"', bitrate: 160_000, contentLength: '4321' },
        { url: 'http://media.example/plain', mimeType: 'audio/webm', bitrate: 999_000 },
      ],
    },
  };
}

/** Runs the rule on a page at `href`, and gives back what it asked and reported. */
function run(href: string, answer: (videoId: string) => unknown) {
  const reports: Report[] = [];
  const asked: { url: string; body: { videoId: string; context: { client: Record<string, unknown> } } }[] = [];
  const listeners = new Map<string, () => void>();
  const location = { href };
  const window = {
    ytcfg: { get: (key: string) => ({ INNERTUBE_API_KEY: 'test-key', INNERTUBE_CONTEXT: { client: { hl: 'en', gl: 'GB', visitorData: 'v1' } } })[key] },
    addEventListener: (name: string, listener: () => void) => listeners.set(name, listener),
  };
  const document = { addEventListener: (name: string, listener: () => void) => listeners.set(name, listener) };
  const fetch = async (url: string, init: { body: string }) => {
    const body = JSON.parse(init.body) as (typeof asked)[number]['body'];
    asked.push({ url, body });
    return new Response(JSON.stringify(answer(body.videoId)));
  };
  const kara = { report: (stream: Report) => reports.push(stream) };
  new Function('window', 'document', 'location', 'fetch', 'kara', RULE)(window, document, location, fetch, kara);
  const settle = () => new Promise((done) => setTimeout(done, 10));
  const go = async (next: string) => {
    location.href = next;
    listeners.get('yt-navigate-finish')?.();
    await settle();
  };
  return { reports, asked, settle, go };
}

describe('the YouTube rule', () => {
  it('reports the loudest https audio-only format of the video on the page', async () => {
    const page = run('https://www.youtube.com/watch?v=abcDEF12345', player);
    await page.settle();
    expect(page.reports).toEqual([
      { url: 'https://media.example/high', mimeType: 'audio/webm; codecs="opus"', contentLength: 4321, title: 'Invented song' },
    ]);
    expect(page.asked[0]?.url).toBe('/youtubei/v1/player?key=test-key&prettyPrint=false');
    expect(page.asked[0]?.body.videoId).toBe('abcDEF12345');
    expect(page.asked[0]?.body.context.client).toMatchObject({ clientName: 'VISIONOS', gl: 'GB', visitorData: 'v1' });
  });

  it('looks again when the page moves to another video, and not for the same one', async () => {
    const page = run('https://www.youtube.com/watch?v=abcDEF12345', player);
    await page.settle();
    await page.go('https://www.youtube.com/watch?v=abcDEF12345&t=40s');
    await page.go('https://www.youtube.com/watch?v=zyxWVU98765');
    expect(page.asked.map((call) => call.body.videoId)).toEqual(['abcDEF12345', 'zyxWVU98765']);
    expect(page.reports).toHaveLength(2);
  });

  it('skips live streams, pages that are not a video, and answers for another video', async () => {
    const live = run('https://www.youtube.com/watch?v=abcDEF12345', (id) => player(id, true));
    const home = run('https://www.youtube.com/', player);
    const other = run('https://www.youtube.com/watch?v=abcDEF12345', () => player('zyxWVU98765'));
    await Promise.all([live.settle(), home.settle(), other.settle()]);
    expect([live.reports, home.reports, other.reports, home.asked]).toEqual([[], [], [], []]);
  });
});
