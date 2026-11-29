/**
 * The published helper, run for real against fakes: a yt-dlp and a demucs on
 * PATH that touch no network, and a local server standing in for the media.
 */
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, request, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const HELPER = fileURLToPath(new URL('../src/youtube/kara-helper.py', import.meta.url));
const PYTHON = execFileSync('python3', ['-c', 'import sys; print(sys.executable)']).toString().trim();
const KARA = `chrome-extension://${'a'.repeat(32)}`;
const PAGE = 'https://www.youtube.com/watch?v=abcDEF12345&t=30s&list=x';
const MEDIA = Buffer.from(Array.from({ length: 5000 }, (_, i) => i % 251));

const FAKE_YT_DLP = `#!/usr/bin/env python3
import os, sys, urllib.request
open(os.environ["FAKE_LOG"], "a").write(repr(sys.argv[1:]) + "\\n")
out = sys.argv[sys.argv.index("-o") + 1].replace("%(ext)s", "webm")
open(out, "wb").write(urllib.request.urlopen(os.environ["FAKE_MEDIA"]).read())
`;
const FAKE_DEMUCS = `#!/usr/bin/env python3
import os, sys, time
time.sleep(0.4)
out, source = sys.argv[sys.argv.index("-o") + 1], sys.argv[-1]
folder = os.path.join(out, "htdemucs", os.path.splitext(os.path.basename(source))[0])
os.makedirs(folder, exist_ok=True)
for stem in ("drums", "bass", "other", "vocals"):
    open(os.path.join(folder, stem + ".wav"), "w").write(stem)
`;

interface Running {
  readonly process: ChildProcess;
  readonly port: number;
}

/** A bin folder with python3 and the named fakes, and nothing else. */
function bin(root: string, fakes: Record<string, string>): string {
  const folder = mkdtempSync(join(root, 'bin-'));
  symlinkSync(PYTHON, join(folder, 'python3'));
  for (const [name, code] of Object.entries(fakes)) {
    writeFileSync(join(folder, name), code);
    chmodSync(join(folder, name), 0o755);
  }
  return folder;
}

function start(path: string, env: Record<string, string>, args: string[] = []): Promise<Running> {
  const child = spawn(PYTHON, ['-I', HELPER, '--port', '0', ...args], { env: { ...env, PATH: path } });
  return new Promise((resolve, reject) => {
    let said = '';
    child.stdout.on('data', (data: Buffer) => {
      said += data.toString();
      const port = /127\.0\.0\.1:(\d+)/u.exec(said)?.[1];
      if (port !== undefined) {
        resolve({ process: child, port: Number(port) });
      }
    });
    child.stderr.on('data', (data: Buffer) => {
      said += data.toString();
    });
    child.on('exit', () => {
      reject(new Error(said));
    });
  });
}

interface Answer {
  readonly status: number;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body: Buffer;
}

/** A request with exactly these headers, Host included. */
function ask(port: number, path: string, headers: Record<string, string> = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, headers: { Host: `127.0.0.1:${String(port)}`, ...headers } }, (res) => {
      const parts: Buffer[] = [];
      res.on('data', (part: Buffer) => parts.push(part));
      res.on('end', () => {
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(parts) });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

const q = (page: string): string => encodeURIComponent(page);

describe('the published helper', () => {
  const root = mkdtempSync(join(tmpdir(), 'kara-helper-'));
  const log = join(root, 'yt-dlp.log');
  let media: Server;
  let full: Running;
  let bare: Running;

  beforeAll(async () => {
    media = createServer((_req, res) => res.end(MEDIA));
    await new Promise<void>((done) => media.listen(0, '127.0.0.1', done));
    const address = media.address();
    const env = {
      FAKE_LOG: log,
      FAKE_MEDIA: `http://127.0.0.1:${String(typeof address === 'object' && address !== null ? address.port : 0)}/song`,
    };
    full = await start(bin(root, { 'yt-dlp': FAKE_YT_DLP, demucs: FAKE_DEMUCS }), { ...env, KARA_HELPER_CACHE: join(root, 'a') }, ['--extension', KARA]);
    bare = await start(bin(root, { 'yt-dlp': FAKE_YT_DLP }), { ...env, KARA_HELPER_CACHE: join(root, 'b') });
  });

  afterAll(() => {
    full.process.kill();
    bare.process.kill();
    media.close();
    rmSync(root, { recursive: true, force: true });
  });

  it('answers its health check', async () => {
    const answer = await ask(full.port, '/health');
    expect([answer.status, answer.body.toString()]).toEqual([200, 'ok']);
  });

  it('refuses anything that is not a YouTube video address', async () => {
    for (const page of [
      'http://www.youtube.com/watch?v=abcDEF12345',
      'https://www.youtube.com.evil.example/watch?v=abcDEF12345',
      'https://www.youtube.com/watch?v=short',
      'https://www.youtube.com/watch?v=abcDEF12345;rm',
      'https://evil.example/watch?v=abcDEF12345',
    ]) {
      expect((await ask(full.port, `/audio?u=${q(page)}`)).status, page).toBe(400);
    }
    expect((await ask(full.port, '/audio')).status).toBe(400);
  });

  it('refuses web pages, other extensions and other host names', async () => {
    expect((await ask(full.port, '/health', { Origin: 'https://evil.example' })).status).toBe(403);
    expect((await ask(full.port, '/health', { Origin: `chrome-extension://${'b'.repeat(32)}` })).status).toBe(403);
    expect((await ask(full.port, '/health', { Host: 'rebound.example:80' })).status).toBe(403);
    const kara = await ask(full.port, '/health', { Origin: KARA });
    expect([kara.status, kara.headers['access-control-allow-origin']]).toEqual([200, KARA]);
  });

  it('serves the audio in ranges, fetched once with the canonical address', async () => {
    const first = await ask(full.port, `/audio?u=${q(PAGE)}`, { Range: 'bytes=0-999', Origin: KARA });
    expect(first.status).toBe(206);
    expect(first.headers['content-range']).toBe(`bytes 0-999/${String(MEDIA.length)}`);
    expect(first.body.equals(MEDIA.subarray(0, 1000))).toBe(true);
    const rest = await ask(full.port, `/audio?u=${q('https://youtu.be/abcDEF12345')}`, { Range: 'bytes=4000-' });
    expect(rest.body.equals(MEDIA.subarray(4000))).toBe(true);
    const calls = readFileSync(log, 'utf8').trim().split('\n');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatch(/'--', 'https:\/\/www\.youtube\.com\/watch\?v=abcDEF12345'\]$/u);
  });

  it('separates in the background, then serves each stem', async () => {
    const stems = `/stems?u=${q(PAGE)}`;
    expect((await ask(full.port, stems)).status).toBe(202);
    let status = 202;
    for (let tries = 0; tries < 50 && status === 202; tries += 1) {
      await new Promise((done) => setTimeout(done, 100));
      status = (await ask(full.port, stems)).status;
    }
    expect(status).toBe(200);
    const vocals = await ask(full.port, `${stems}&stem=vocals`);
    expect([vocals.status, vocals.headers['content-type'], vocals.body.toString()]).toEqual([200, 'audio/wav', 'vocals']);
    expect((await ask(full.port, `${stems}&stem=../audio`)).status).toBe(404);
  });

  it('says 404 for stems without demucs, so the browser separates', async () => {
    expect((await ask(bare.port, `/stems?u=${q(PAGE)}`)).status).toBe(404);
  });
});
