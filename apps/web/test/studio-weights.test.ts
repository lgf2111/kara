import { describe, expect, it } from 'vitest';

import {
  describeWeights,
  ensureWeights,
  installWeightCache,
  type CacheLike,
  type WeightsProgress,
} from '../src/studio/weights.ts';

const BASE = 'https://kara.test/weights/htdemucs-web';
const MANIFEST = JSON.stringify({ pieces: [{ file: 'a.onnx' }, { file: 'b.onnx' }] });

/** A `Cache` that is a map, keyed by URL. */
function memoryCache(): CacheLike & { readonly entries: Map<string, Response> } {
  const entries = new Map<string, Response>();
  return {
    entries,
    match: (request) => Promise.resolve(entries.get(request)?.clone()),
    put: (request, response) => {
      entries.set(request, response);
      return Promise.resolve();
    },
    delete: (request) => Promise.resolve(entries.delete(request)),
    keys: () => Promise.resolve([...entries.keys()].map((url) => ({ url }))),
  };
}

/** A server with two pieces of 3 and 5 bytes, that counts what it was asked for. */
function server(manifest = MANIFEST) {
  const asked: string[] = [];
  const bodies: Record<string, Uint8Array<ArrayBuffer>> = {
    [`${BASE}/a.onnx`]: new Uint8Array([1, 2, 3]),
    [`${BASE}/b.onnx`]: new Uint8Array([4, 5, 6, 7, 8]),
  };
  const fetcher: typeof fetch = (input, init) => {
    const url = String(input);
    asked.push(`${init?.method ?? 'GET'} ${url}`);
    if (url.endsWith('htdemucs_split_manifest.json')) {
      return Promise.resolve(new Response(manifest));
    }
    const body = bodies[url];
    if (body === undefined) {
      return Promise.resolve(new Response('', { status: 404 }));
    }
    return Promise.resolve(
      new Response(init?.method === 'HEAD' ? null : body, {
        headers: { 'content-length': String(body.byteLength) },
      }),
    );
  };
  return { fetch: fetcher, asked };
}

describe('ensureWeights', () => {
  it('names the total before fetching, then counts real bytes up to it', async () => {
    const cache = memoryCache();
    const { fetch: fetcher } = server();
    const seen: WeightsProgress[] = [];
    await ensureWeights(BASE, (progress) => seen.push(progress), {
      fetch: fetcher,
      openCache: () => Promise.resolve(cache),
    });

    expect(seen[0]).toEqual({ doneBytes: 0, totalBytes: 8, fromCache: false });
    expect(seen.at(-1)).toEqual({ doneBytes: 8, totalBytes: 8, fromCache: false });
    expect(seen.every((progress) => progress.doneBytes <= 8)).toBe(true);
    expect(cache.entries.has(`${BASE}/a.onnx`)).toBe(true);
    expect(cache.entries.has(`${BASE}/b.onnx`)).toBe(true);
  });

  it('fetches nothing but the manifest the second time', async () => {
    const cache = memoryCache();
    const deps = { openCache: () => Promise.resolve(cache) };
    await ensureWeights(BASE, () => undefined, { ...deps, fetch: server().fetch });

    const second = server();
    const seen: WeightsProgress[] = [];
    await ensureWeights(BASE, (progress) => seen.push(progress), { ...deps, fetch: second.fetch });

    expect(second.asked).toEqual([`GET ${BASE}/htdemucs_split_manifest.json`]);
    expect(seen).toEqual([{ doneBytes: 8, totalBytes: 8, fromCache: true }]);
  });

  it('resumes: a piece that arrived is not fetched again', async () => {
    const cache = memoryCache();
    const deps = { openCache: () => Promise.resolve(cache) };
    const first = server();
    const dying: typeof fetch = (input, init) =>
      String(input).endsWith('b.onnx') && init?.method !== 'HEAD'
        ? Promise.resolve(new Response('', { status: 503 }))
        : first.fetch(input, init);
    await expect(ensureWeights(BASE, () => undefined, { ...deps, fetch: dying })).rejects.toThrow(
      /could not be downloaded \(503\)/u,
    );

    const second = server();
    await ensureWeights(BASE, () => undefined, { ...deps, fetch: second.fetch });
    expect(second.asked).toContain(`GET ${BASE}/b.onnx`);
    expect(second.asked).not.toContain(`GET ${BASE}/a.onnx`);
  });

  it('drops the old pieces when the model was redeployed', async () => {
    const cache = memoryCache();
    const deps = { openCache: () => Promise.resolve(cache) };
    await ensureWeights(BASE, () => undefined, { ...deps, fetch: server().fetch });

    const redeployed = server(JSON.stringify({ pieces: [{ file: 'a.onnx' }] }));
    await ensureWeights(BASE, () => undefined, { ...deps, fetch: redeployed.fetch });

    expect(redeployed.asked).toContain(`GET ${BASE}/a.onnx`);
    expect(cache.entries.has(`${BASE}/b.onnx`)).toBe(false);
  });

  it('says plainly when the model is not there', async () => {
    const missing: typeof fetch = () => Promise.resolve(new Response('', { status: 404 }));
    await expect(
      ensureWeights(BASE, () => undefined, {
        fetch: missing,
        openCache: () => Promise.resolve(memoryCache()),
      }),
    ).rejects.toThrow(/could not be found \(404\)/u);
  });
});

describe('ensureWeights, on a host that answers HEAD without a length', () => {
  it('reads the total from the sizes file the build wrote, and never asks HEAD', async () => {
    const real = server();
    const asked: string[] = [];
    const fetcher: typeof fetch = (input, init) => {
      asked.push(`${init?.method ?? 'GET'} ${String(input)}`);
      if (String(input).endsWith('sizes.json')) {
        return Promise.resolve(new Response(JSON.stringify({ 'a.onnx': 3, 'b.onnx': 5 })));
      }
      return init?.method === 'HEAD' ? Promise.resolve(new Response(null)) : real.fetch(input, init);
    };
    const seen: WeightsProgress[] = [];
    await ensureWeights(BASE, (progress) => seen.push(progress), {
      fetch: fetcher,
      openCache: () => Promise.resolve(memoryCache()),
    });

    expect(seen[0]).toEqual({ doneBytes: 0, totalBytes: 8, fromCache: false });
    expect(asked.some((request) => request.startsWith('HEAD'))).toBe(false);
  });
});

describe('installWeightCache', () => {
  it('answers a model request from the cache and leaves every other request alone', async () => {
    const cache = memoryCache();
    await cache.put('https://kara.test/weights/htdemucs-web/a.onnx', new Response('cached'));
    const network: string[] = [];
    const scope = {
      location: { href: 'https://kara.test/assets/worker.js' },
      fetch: ((input: RequestInfo | URL) => {
        network.push(String(input));
        return Promise.resolve(new Response('network'));
      }) as typeof fetch,
    };
    installWeightCache(scope, () => Promise.resolve(cache));

    expect(await (await scope.fetch('/weights/htdemucs-web/a.onnx')).text()).toBe('cached');
    expect(await (await scope.fetch('/weights/htdemucs-web/b.onnx')).text()).toBe('network');
    expect(await (await scope.fetch('/spike-ort/ort.wasm.gz')).text()).toBe('network');
    expect(network).toEqual(['/weights/htdemucs-web/b.onnx', '/spike-ort/ort.wasm.gz']);
  });
});

describe('ensureWeights and describeWeights, for a second model in the same cache', () => {
  const LYRICS_BASE = 'https://kara.test/weights/lyrics-align';
  const LYRICS = { manifest: 'lyrics_manifest.json', name: 'lyrics model' };

  /** The lyrics model's server: one piece of 4 bytes, and its sizes file. */
  function lyricsServer(manifest = JSON.stringify({ pieces: [{ file: 'p00.bin' }] })) {
    const asked: string[] = [];
    const fetcher: typeof fetch = (input, init) => {
      const url = String(input);
      asked.push(`${init?.method ?? 'GET'} ${url}`);
      if (url.endsWith('lyrics_manifest.json')) {
        return Promise.resolve(new Response(manifest));
      }
      if (url.endsWith('sizes.json')) {
        return Promise.resolve(new Response(JSON.stringify({ 'p00.bin': 4 })));
      }
      if (url.endsWith('p00.bin') || url.endsWith('p01.bin')) {
        return Promise.resolve(new Response(new Uint8Array([1, 2, 3, 4]), { headers: { 'content-length': '4' } }));
      }
      return Promise.resolve(new Response('', { status: 404 }));
    };
    return { fetch: fetcher, asked };
  }

  it('says the size before anything is fetched, then that it is kept', async () => {
    const cache = memoryCache();
    const deps = { openCache: () => Promise.resolve(cache) };
    const first = lyricsServer();
    expect(await describeWeights(LYRICS_BASE, LYRICS, { ...deps, fetch: first.fetch })).toEqual({
      totalBytes: 4,
      kept: false,
    });
    expect(first.asked.some((request) => request.endsWith('.bin'))).toBe(false);

    await ensureWeights(LYRICS_BASE, () => undefined, { ...deps, fetch: first.fetch }, LYRICS);
    expect(await describeWeights(LYRICS_BASE, LYRICS, { ...deps, fetch: lyricsServer().fetch })).toEqual({
      totalBytes: 4,
      kept: true,
    });
  });

  it('is null when the site has no such model', async () => {
    const missing: typeof fetch = () => Promise.resolve(new Response('', { status: 404 }));
    expect(
      await describeWeights(LYRICS_BASE, LYRICS, { fetch: missing, openCache: () => Promise.resolve(memoryCache()) }),
    ).toBeNull();
  });

  it('names the model it could not find', async () => {
    const missing: typeof fetch = () => Promise.resolve(new Response('', { status: 404 }));
    await expect(
      ensureWeights(LYRICS_BASE, () => undefined, { fetch: missing, openCache: () => Promise.resolve(memoryCache()) }, LYRICS),
    ).rejects.toThrow(/The lyrics model could not be found/u);
  });

  it('a redeploy of one model leaves the other model’s pieces alone', async () => {
    const cache = memoryCache();
    const deps = { openCache: () => Promise.resolve(cache) };
    await ensureWeights(BASE, () => undefined, { ...deps, fetch: server().fetch });
    await ensureWeights(LYRICS_BASE, () => undefined, { ...deps, fetch: lyricsServer().fetch }, LYRICS);

    const redeployed = lyricsServer(JSON.stringify({ pieces: [{ file: 'p01.bin' }] }));
    await ensureWeights(LYRICS_BASE, () => undefined, { ...deps, fetch: redeployed.fetch }, LYRICS);

    expect(cache.entries.has(`${LYRICS_BASE}/p00.bin`)).toBe(false);
    expect(cache.entries.has(`${LYRICS_BASE}/p01.bin`)).toBe(true);
    expect(cache.entries.has(`${BASE}/a.onnx`)).toBe(true);
    expect(cache.entries.has(`${BASE}/b.onnx`)).toBe(true);
  });
});
