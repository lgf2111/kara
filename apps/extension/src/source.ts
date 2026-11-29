/**
 * Where a page's audio comes from, as pure functions.
 *
 * The audio is served by a small program the person runs on their own computer
 * (the helper), reported by a source rule of theirs, or is a file they choose
 * themselves. This file holds the checks those routes share: which helper
 * address is acceptable, what the requests look like, and whether a file
 * looks like the wrong one.
 */

export const DEFAULT_HELPER_BASE = 'http://127.0.0.1:8787';

/**
 * The helper address, or null when it is not one this extension may talk to.
 *
 * Only a plain http origin on this computer: `localhost`, `127.0.0.1` or
 * `[::1]`, with an optional port. A path, query, fragment or login in the
 * address is refused rather than stripped, so what the person typed is what is
 * used. The result is the bare origin, with no trailing slash.
 */
export function parseHelperBase(input: string): string | null {
  const text = input.trim();
  const match = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::(\d{1,5}))?\/?$/iu.exec(text);
  if (match === null) {
    return null;
  }
  const port = match[2];
  if (port !== undefined && (Number(port) < 1 || Number(port) > 65535)) {
    return null;
  }
  const host = (match[1] ?? '').toLowerCase();
  return `http://${host}${port === undefined ? '' : `:${String(Number(port))}`}`;
}

/** The permission pattern that covers a helper origin, with any port. */
export function helperPermission(base: string): string {
  return `${new URL(base).protocol}//${new URL(base).hostname}/*`;
}

/**
 * The pattern a grant for an audio host covers. Media hosts hand out numbered
 * subdomains, so a grant is for the parent domain (two labels, or three under
 * a two-letter country code such as `co.uk`); an address or a short name is
 * granted as it is.
 */
export function accessPattern(origin: string): string {
  const { protocol, host, hostname } = new URL(origin);
  const labels = hostname.split('.');
  const keep = labels.length > 2 && (labels.at(-2)?.length ?? 0) <= 3 && labels.at(-1)?.length === 2 ? 3 : 2;
  return labels.length <= keep || /^[\d.]+$|^\[/u.test(hostname)
    ? `${protocol}//${host}/*`
    : `${protocol}//*.${labels.slice(-keep).join('.')}/*`;
}

/** The host a grant names, in words: `cdn.example` for `*.cdn.example`. */
export const grantHost = (origin: string): string => new URL(accessPattern(origin).replace('*.', '')).host;

/** A page address the helper may be asked about: http(s), and not absurdly long. */
const MAX_PAGE_LENGTH = 2048;
function helperQuery(base: string, path: string, page: string): string | null {
  const origin = parseHelperBase(base);
  return origin === null || page.length > MAX_PAGE_LENGTH || !/^https?:\/\//iu.test(page)
    ? null
    : `${origin}/${path}?u=${encodeURIComponent(page)}`;
}

/** Where a page's audio is asked for. Null unless both inputs are valid. */
export function audioUrl(base: string, page: string): string | null {
  return helperQuery(base, 'audio', page);
}

/** Where a page's separated stems are asked for (a helper may not offer them). */
export function stemsUrl(base: string, page: string): string | null {
  return helperQuery(base, 'stems', page);
}

/** Where the helper is asked whether it is there. */
export function healthUrl(base: string): string | null {
  const origin = parseHelperBase(base);
  return origin === null ? null : `${origin}/health`;
}

/** How far a file's length may differ from the video's before it is flagged. */
export const DURATION_TOLERANCE_SECONDS = 2;

/** Whether an audio file's length is far enough from the video's to be suspect. */
export function durationMismatch(videoSeconds: number, audioSeconds: number): boolean {
  if (!Number.isFinite(videoSeconds) || !Number.isFinite(audioSeconds) || videoSeconds <= 0) {
    return false;
  }
  return Math.abs(videoSeconds - audioSeconds) > DURATION_TOLERANCE_SECONDS;
}

/** The sentence shown when the lengths disagree. */
export const MISMATCH_TEXT =
  'This audio is a different length from the video. It may be the wrong file or a different cut, so the vocal may drift.';

/**
 * The start of the reason given when Kara may not read the host the audio is
 * on; the origin follows. The panel keys on it to offer an Allow button.
 */
export const NEEDS_ACCESS = 'Kara needs access to';

/** The start of the reason given when no source has audio for this page. */
export const NO_AUDIO = 'No audio for this page';

/** The wording the panel keys on to offer the helper's recovery buttons. */
export const HELPER_PROBLEM = 'Your audio helper';

/** What the onboarding page's Test button can say. */
export type HelperTest = 'connected' | 'unreachable' | 'invalid';

/**
 * Asks a helper whether it is there. `connected` only for a 200 from `/health`
 * on a loopback address; `invalid` when the address is not one this extension
 * may talk to, so nothing is requested at all.
 */
export async function testHelper(
  base: string,
  fetcher: (url: string) => Promise<{ readonly status: number }> = (url) =>
    fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(3000) }),
): Promise<HelperTest> {
  const url = healthUrl(base);
  if (url === null) {
    return 'invalid';
  }
  try {
    return (await fetcher(url)).status === 200 ? 'connected' : 'unreachable';
  } catch {
    return 'unreachable';
  }
}

/** The port in a helper address, with the scheme's default for none given. */
export function helperPort(base: string): number {
  const port = new URL(base).port;
  return port === '' ? 80 : Number(port);
}
