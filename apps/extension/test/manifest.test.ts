import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { buildManifest } from '../src/manifest.ts';

describe('buildManifest', () => {
  it('asks for the permissions the audio side needs and no more', () => {
    expect(buildManifest().permissions).toEqual([
      'offscreen',
      'storage',
      'downloads',
      'scripting',
      'activeTab',
    ]);
    expect(buildManifest().optional_permissions).toEqual(['userScripts']);
    expect(buildManifest().minimum_chrome_version).toBe('120');
  });

  it('asks for no permission Chrome rejects for an extension, in either edition', () => {
    // Packaged-app-only names make chrome://extensions list an error against
    // an extension that otherwise loads. The microphone needs no entry here:
    // getUserMedia works from an extension page and an offscreen document.
    const appOnly = [
      'audioCapture',
      'videoCapture',
      'serial',
      'socket',
      'usbDevices',
      'fileSystem',
      'bluetooth',
    ];

    for (const manifest of [buildManifest(), buildManifest({ stable: true })]) {
      for (const name of appOnly) {
        expect(manifest.permissions).not.toContain(name);
      }
    }
  });

  it('is granted no site at install, and may ask for any one later', () => {
    const manifest = buildManifest();

    expect(manifest.host_permissions).toEqual(['http://127.0.0.1/*']);
    expect(manifest.optional_host_permissions).toEqual(['http://*/*', 'https://*/*']);
    expect(manifest.content_scripts).toEqual([]);
    expect(manifest.manifest_version).toBe(3);
  });

  it('adds localhost only when the build asks for it', () => {
    const local = buildManifest({ localhost: true });

    expect(local.host_permissions).toEqual(['http://localhost/*', 'http://127.0.0.1/*']);
    expect(local.content_scripts[0]?.matches).toEqual(['http://localhost/*']);
    expect(buildManifest({ localhost: false }).host_permissions).toEqual(['http://127.0.0.1/*']);
  });

  it('drops the loopback helper in the stable edition', () => {
    const stable = buildManifest({ stable: true });

    expect(stable.host_permissions).toEqual([]);
    expect(stable.permissions).toEqual(buildManifest().permissions);
  });

  it('runs a built-in site rule and grants its audio host only when the build names one', () => {
    const github = buildManifest({
      stable: true,
      siteRule: { matches: ['https://video.example/*'], hosts: ['https://*.media.example/*'] },
    });

    expect(github.host_permissions).toEqual(['https://video.example/*', 'https://*.media.example/*']);
    expect(github.content_scripts).toEqual([
      {
        matches: ['https://video.example/*'],
        js: ['site-rule.js'],
        run_at: 'document_start',
        all_frames: false,
        world: 'MAIN',
      },
    ]);
    expect(buildManifest({ stable: true }).content_scripts).toEqual([]);
  });

  it('points both icon sets at files that exist', () => {
    const manifest = buildManifest();
    const icons = new URL('../public/', import.meta.url);

    for (const size of ['16', '32', '48', '128'] as const) {
      const path = manifest.icons[size];

      expect(manifest.action.default_icon[size]).toBe(path);
      expect(path).toBe(`icons/icon${size}.png`);
      expect(existsSync(fileURLToPath(new URL(path, icons)))).toBe(true);
    }
  });

  it('lets the extension fetch its own audio without a remote origin anywhere', () => {
    const policy = buildManifest().content_security_policy.extension_pages;

    expect(policy).toBe("script-src 'self' 'wasm-unsafe-eval'; object-src 'self'");
  });

  it('may save the finished recording, because only it can', () => {
    expect(buildManifest().permissions).toContain('downloads');
  });
});
