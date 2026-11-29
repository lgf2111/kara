import { describe, expect, it } from 'vitest';

import {
  accessPattern,
  audioUrl,
  durationMismatch,
  grantHost,
  healthUrl,
  helperPermission,
  helperPort,
  parseHelperBase,
  stemsUrl,
  testHelper,
} from '../src/source.ts';

describe('parseHelperBase', () => {
  it('accepts loopback origins, with or without a port', () => {
    expect(parseHelperBase('http://127.0.0.1:8787')).toBe('http://127.0.0.1:8787');
    expect(parseHelperBase(' http://localhost:9000/ ')).toBe('http://localhost:9000');
    expect(parseHelperBase('http://[::1]:8787')).toBe('http://[::1]:8787');
    expect(parseHelperBase('http://127.0.0.1')).toBe('http://127.0.0.1');
    expect(parseHelperBase('HTTP://LOCALHOST:80')).toBe('http://localhost:80');
  });

  it('refuses everything that is not this computer', () => {
    for (const bad of [
      'http://127.0.0.1.evil.com',
      'http://127.0.0.1.evil.com:8787',
      'http://evil.com',
      'http://localhost.evil.com',
      'http://user@127.0.0.1:8787',
      'http://127.0.0.1@evil.com',
      'http://evil.com@127.0.0.1',
      'http://127.0.0.1:8787@evil.com',
      'https://127.0.0.1:8787',
      'http://127.0.0.1:0',
      'http://127.0.0.1:65536',
      'http://127.0.0.1:99999999',
      'http://127.0.0.1:8787/audio',
      'http://127.0.0.1:8787?x=1',
      'http://127.0.0.1:8787#x',
      'http://0.0.0.0:8787',
      'http://[::2]:8787',
      'http://[::1',
      'http://127.1',
      '127.0.0.1:8787',
      '',
    ]) {
      expect(parseHelperBase(bad), bad).toBeNull();
    }
  });

  it('gives the permission pattern without a port', () => {
    expect(helperPermission('http://127.0.0.1:8787')).toBe('http://127.0.0.1/*');
    expect(helperPermission('http://[::1]:8787')).toBe('http://[::1]/*');
  });
});

describe('request urls', () => {
  it('builds the audio, stems and health urls, with the page encoded', () => {
    expect(audioUrl('http://127.0.0.1:8787', 'https://example.test/watch?a=1&b=2')).toBe(
      'http://127.0.0.1:8787/audio?u=https%3A%2F%2Fexample.test%2Fwatch%3Fa%3D1%26b%3D2',
    );
    expect(stemsUrl('http://127.0.0.1:8787', 'https://example.test/v')).toBe(
      'http://127.0.0.1:8787/stems?u=https%3A%2F%2Fexample.test%2Fv',
    );
    expect(healthUrl('http://localhost:8787')).toBe('http://localhost:8787/health');
  });

  it('builds nothing from a bad page or a bad address', () => {
    expect(audioUrl('http://127.0.0.1:8787', 'file:///etc/passwd')).toBeNull();
    expect(audioUrl('http://127.0.0.1:8787', 'javascript:alert(1)')).toBeNull();
    expect(audioUrl('http://127.0.0.1:8787', `https://example.test/${'a'.repeat(3000)}`)).toBeNull();
    expect(stemsUrl('http://127.0.0.1:8787', '')).toBeNull();
    expect(audioUrl('http://evil.com', 'https://example.test/v')).toBeNull();
    expect(healthUrl('http://evil.com')).toBeNull();
  });
});

describe('durationMismatch', () => {
  it('allows two seconds either way', () => {
    expect(durationMismatch(200, 200)).toBe(false);
    expect(durationMismatch(200, 202)).toBe(false);
    expect(durationMismatch(200, 198)).toBe(false);
  });

  it('flags more than two seconds', () => {
    expect(durationMismatch(200, 202.5)).toBe(true);
    expect(durationMismatch(200, 120)).toBe(true);
  });

  it('flags nothing it cannot compare', () => {
    expect(durationMismatch(0, 100)).toBe(false);
    expect(durationMismatch(Number.NaN, 100)).toBe(false);
    expect(durationMismatch(Number.POSITIVE_INFINITY, 100)).toBe(false);
  });
});

describe('testHelper', () => {
  it('says connected for a 200 from /health', async () => {
    const asked: string[] = [];
    const answer = await testHelper('http://127.0.0.1:8787', (url) => {
      asked.push(url);
      return Promise.resolve({ status: 200 });
    });
    expect(answer).toBe('connected');
    expect(asked).toEqual(['http://127.0.0.1:8787/health']);
  });

  it('says unreachable for another status or a failed request', async () => {
    expect(await testHelper('http://localhost:1', () => Promise.resolve({ status: 500 }))).toBe(
      'unreachable',
    );
    expect(await testHelper('http://localhost:1', () => Promise.reject(new Error('refused')))).toBe(
      'unreachable',
    );
  });

  it('says invalid, and asks nothing, for an address that is not loopback', async () => {
    let asked = false;
    const answer = await testHelper('http://127.0.0.1.evil.com', () => {
      asked = true;
      return Promise.resolve({ status: 200 });
    });
    expect(answer).toBe('invalid');
    expect(asked).toBe(false);
  });
});

describe('helperPort', () => {
  it('reads the port, or 80', () => {
    expect(helperPort('http://127.0.0.1:8787')).toBe(8787);
    expect(helperPort('http://localhost')).toBe(80);
  });
});

describe('accessPattern', () => {
  it('covers the parent domain of a numbered media host', () => {
    expect(accessPattern('https://r3---node-a1.media.example')).toBe('https://*.media.example/*');
    expect(accessPattern('https://a.b.cdn.co.uk')).toBe('https://*.cdn.co.uk/*');
    expect(grantHost('https://r3---node-a1.media.example')).toBe('media.example');
  });

  it('keeps a bare domain, an address and localhost exactly', () => {
    expect(accessPattern('https://media.example')).toBe('https://media.example/*');
    expect(accessPattern('http://10.0.0.2:8080')).toBe('http://10.0.0.2:8080/*');
    expect(accessPattern('http://localhost:3000')).toBe('http://localhost:3000/*');
    expect(accessPattern('http://[::1]:8787')).toBe('http://[::1]:8787/*');
  });
});
