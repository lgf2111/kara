/// <reference lib="dom" />
/**
 * Getting the separation model onto this device, once, and keeping it there.
 *
 * The model is 21 pieces and about 126 MB. A website cannot ship that inside a
 * package the way the extension does, so the first visit has to fetch it and
 * every visit after has to find it where it was left. Cache Storage is the
 * place: it holds `Response` objects by URL, outlives the tab, and is readable
 * from the separation worker, which is where the model is actually used.
 *
 * Two halves. `ensureWeights` runs on the page: it fetches what is missing,
 * piece by piece, and says exactly how many bytes it has and how many there
 * will be. `installWeightCache` runs in the worker and makes its own `fetch`
 * look in the cache first, so the runtime that loads each piece never knows the
 * difference and nothing about the separation code changes.
 *
 * A piece is stored only when it has arrived whole, so a connection that dies
 * halfway costs the piece it was in, not the pieces before it.
 *
 * The lyrics model is kept the same way, under its own path in the same
 * cache, and is fetched only when a person asks to line lyrics up.
 */

export const WEIGHTS_CACHE = 'kara-weights-v1';

/** Where the model lives on this origin. The worker's fetch patch keys on it. */
export const WEIGHTS_PATH = '/weights/htdemucs-web/';

const MANIFEST = 'htdemucs_split_manifest.json';

/**
 * The size of every piece, written beside the model when the site is built.
 * A static host answers a HEAD without a length, so asking it piece by piece
 * would leave the total unknown, and the point of knowing is to say it before
 * the first byte moves.
 */
const SIZES = 'sizes.json';

export interface WeightsProgress {
  readonly doneBytes: number;
  /** Null when the server did not say how big a piece is. */
  readonly totalBytes: number | null;
  /** True when everything was already on this device. */
  readonly fromCache: boolean;
}

/** The part of `Cache` this uses, so a test can hand in a map. */
export interface CacheLike {
  match(request: string): Promise<Response | undefined>;
  put(request: string, response: Response): Promise<void>;
  delete(request: string): Promise<boolean>;
  keys(): Promise<readonly { readonly url: string }[]>;
}

export interface WeightsDeps {
  readonly fetch: typeof fetch;
  readonly openCache: () => Promise<CacheLike>;
}

/**
 * Which model this is. The separation model is the default; the lyrics model
 * is kept the same way, in the same cache, under its own path.
 */
export interface WeightsModel {
  /** The manifest's file name, beside the pieces. */
  readonly manifest: string;
  /** What the person is told the download is, in an error. */
  readonly name: string;
}

export const SEPARATION_MODEL: WeightsModel = { manifest: MANIFEST, name: 'separation model' };

const browserDeps = (): WeightsDeps => ({
  fetch: (input, init) => fetch(input, init),
  openCache: () => caches.open(WEIGHTS_CACHE),
});

interface Manifest {
  readonly pieces: readonly { readonly file: string }[];
}

const join = (base: string, file: string): string => `${base.replace(/\/+$/u, '')}/${file}`;

/** A path on this origin as the cache spells its keys. */
const absolute = (url: string): string =>
  new URL(url, (globalThis as { location?: { href: string } }).location?.href).href;

function lengthOf(response: Response): number | null {
  const header = response.headers.get('content-length');
  const length = header === null ? Number.NaN : Number(header);
  return Number.isFinite(length) && length > 0 ? length : null;
}

/** The sizes the site was built with, or none when it has no such file. */
async function sizeIndex(base: string, deps: WeightsDeps): Promise<Record<string, number>> {
  try {
    const response = await deps.fetch(join(base, SIZES), { cache: 'no-cache' });
    return response.ok ? ((await response.json()) as Record<string, number>) : {};
  } catch {
    return {};
  }
}

/** The size a piece will be, asked of the server without downloading it. */
async function sizeOf(url: string, deps: WeightsDeps): Promise<number | null> {
  try {
    const response = await deps.fetch(url, { method: 'HEAD' });
    return response.ok ? lengthOf(response) : null;
  } catch {
    return null;
  }
}

/** Reads a body whole, counting as it goes, and returns the bytes. */
async function readCounting(
  response: Response,
  onBytes: (bytes: number) => void,
): Promise<Uint8Array<ArrayBuffer>> {
  const reader = response.body?.getReader();
  if (reader === undefined) {
    const whole = new Uint8Array(await response.arrayBuffer());
    onBytes(whole.byteLength);
    return whole;
  }
  const parts: Uint8Array[] = [];
  let read = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    parts.push(value);
    read += value.byteLength;
    onBytes(value.byteLength);
  }
  const whole = new Uint8Array(read);
  let at = 0;
  for (const part of parts) {
    whole.set(part, at);
    at += part.byteLength;
  }
  return whole;
}

/**
 * Makes sure every piece of the model is in Cache Storage.
 *
 * The manifest is fetched fresh every time and compared with the copy kept
 * beside the pieces: if the model was redeployed, the old pieces are dropped
 * rather than mixed with new ones. Returns when the whole model is there.
 */
export async function ensureWeights(
  base: string,
  onProgress: (progress: WeightsProgress) => void,
  deps: WeightsDeps = browserDeps(),
  model: WeightsModel = SEPARATION_MODEL,
): Promise<void> {
  const manifestUrl = join(base, model.manifest);
  const manifestResponse = await deps.fetch(manifestUrl, { cache: 'no-cache' });
  if (!manifestResponse.ok) {
    throw new Error(
      `The ${model.name} could not be found (${String(manifestResponse.status)}). Try again in a moment.`,
    );
  }
  const manifestText = await manifestResponse.text();
  const manifest = JSON.parse(manifestText) as Manifest;
  const cache = await deps.openCache();

  // Only this model's own pieces go: the cache holds more than one model.
  const kept = await cache.match(manifestUrl);
  if (kept !== undefined && (await kept.text()) !== manifestText) {
    const own = absolute(join(base, ''));
    for (const key of await cache.keys()) {
      if (key.url.startsWith(own)) {
        await cache.delete(key.url);
      }
    }
  }
  const store = (url: string, bytes: Uint8Array<ArrayBuffer>, type: string): Promise<void> =>
    cache.put(
      url,
      new Response(bytes, {
        headers: { 'content-type': type, 'content-length': String(bytes.byteLength) },
      }),
    );
  await store(manifestUrl, new TextEncoder().encode(manifestText), 'application/json');

  const urls = manifest.pieces.map((piece) => join(base, piece.file));
  const sizes = new Map<string, number | null>();
  const missing: string[] = [];
  for (const url of urls) {
    const hit = await cache.match(url);
    if (hit === undefined) {
      missing.push(url);
    } else {
      sizes.set(url, lengthOf(hit) ?? (await hit.arrayBuffer()).byteLength);
    }
  }
  if (missing.length === 0) {
    const bytes = [...sizes.values()].reduce<number>((sum, size) => sum + (size ?? 0), 0);
    onProgress({ doneBytes: bytes, totalBytes: bytes, fromCache: true });
    return;
  }

  // Said before a byte moves, so the person is told the size while they can
  // still change their mind.
  const index = await sizeIndex(base, deps);
  for (const url of missing) {
    const listed = index[url.slice(url.lastIndexOf('/') + 1)];
    sizes.set(url, typeof listed === 'number' && listed > 0 ? listed : await sizeOf(url, deps));
  }
  const sized = [...sizes.values()];
  const totalBytes = sized.some((size) => size === null)
    ? null
    : sized.reduce<number>((sum, size) => sum + (size ?? 0), 0);
  let doneBytes = urls
    .filter((url) => !missing.includes(url))
    .reduce((sum, url) => sum + (sizes.get(url) ?? 0), 0);
  onProgress({ doneBytes, totalBytes, fromCache: false });

  for (const url of missing) {
    const response = await deps.fetch(url);
    if (!response.ok) {
      throw new Error(
        `The ${model.name} could not be downloaded (${String(response.status)}). Try again in a moment.`,
      );
    }
    const before = doneBytes;
    const bytes = await readCounting(response, (count) => {
      doneBytes += count;
      onProgress({ doneBytes, totalBytes, fromCache: false });
    });
    // The server may have lied about the length, or compressed the body.
    doneBytes = before + bytes.byteLength;
    await store(url, bytes, 'application/octet-stream');
  }
  onProgress({ doneBytes, totalBytes: totalBytes === null ? doneBytes : totalBytes, fromCache: false });
}

/** What a model would cost to get, asked before anyone has to decide. */
export interface WeightsSummary {
  /** The whole model, in bytes; null when the site did not say. */
  readonly totalBytes: number | null;
  /** True when every piece is already on this device. */
  readonly kept: boolean;
}

/**
 * How big a model is and whether it is already here, without downloading a
 * piece of it. Null when this site has no such model to offer.
 */
export async function describeWeights(
  base: string,
  model: WeightsModel,
  deps: WeightsDeps = browserDeps(),
): Promise<WeightsSummary | null> {
  const manifestUrl = join(base, model.manifest);
  const response = await deps.fetch(manifestUrl, { cache: 'no-cache' }).catch(() => null);
  if (response === null || !response.ok) {
    return null;
  }
  const manifestText = await response.text();
  let manifest: Manifest;
  try {
    manifest = JSON.parse(manifestText) as Manifest;
  } catch {
    return null;
  }
  const cache = await deps.openCache();
  const kept = await cache.match(manifestUrl);
  const urls = manifest.pieces.map((piece) => join(base, piece.file));
  if (kept !== undefined && (await kept.text()) === manifestText) {
    let bytes = 0;
    let whole = true;
    for (const url of urls) {
      const hit = await cache.match(url);
      if (hit === undefined) {
        whole = false;
        break;
      }
      bytes += lengthOf(hit) ?? 0;
    }
    if (whole) {
      return { totalBytes: bytes, kept: true };
    }
  }
  const index = await sizeIndex(base, deps);
  const sizes = manifest.pieces.map((piece) => index[piece.file]);
  return {
    totalBytes: sizes.every((size) => typeof size === 'number' && size > 0)
      ? sizes.reduce<number>((sum, size) => sum + (size ?? 0), 0)
      : null,
    kept: false,
  };
}

/**
 * Makes this worker's `fetch` look in the model's cache first.
 *
 * Only requests under `/weights/` are touched; everything else, the runtime
 * included, goes where it always went. A miss falls through to the network,
 * so a worker started before the cache was full still works.
 */
export function installWeightCache(
  scope: { fetch: typeof fetch; location: { href: string } } = self,
  openCache: () => Promise<CacheLike> = () => caches.open(WEIGHTS_CACHE),
): void {
  const network = scope.fetch.bind(scope);
  scope.fetch = async (input, init) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
      scope.location.href,
    );
    if (url.pathname.startsWith('/weights/') && (init?.method ?? 'GET') === 'GET') {
      const hit = await (await openCache()).match(url.href);
      if (hit !== undefined) {
        return hit;
      }
    }
    return network(input, init);
  };
}
