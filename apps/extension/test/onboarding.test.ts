import { describe, expect, it } from 'vitest';

import { grantOrigin } from '../src/onboarding/App.tsx';
import { normaliseSource, NO_SOURCE } from '../src/source-store.ts';

describe('normaliseSource', () => {
  it('keeps a good setting', () => {
    expect(normaliseSource({ done: true, helper: 'http://127.0.0.1:8787' })).toEqual({
      done: true,
      helper: 'http://127.0.0.1:8787',
    });
  });

  it('drops a helper address that is not loopback, and starts with nothing set', () => {
    expect(normaliseSource({ done: true, helper: 'http://evil.com' }).helper).toBeNull();
    expect(normaliseSource(null)).toEqual(NO_SOURCE);
    expect(NO_SOURCE).toEqual({ done: false, helper: null });
  });
});

describe('grantOrigin', () => {
  it('takes a plain web origin', () => {
    expect(grantOrigin('?grant=https%3A%2F%2Fmedia.example.test')).toBe('https://media.example.test');
    expect(grantOrigin('?grant=http%3A%2F%2F127.0.0.1%3A9000')).toBe('http://127.0.0.1:9000');
  });

  it('refuses anything else', () => {
    for (const bad of ['', '?grant=', '?grant=file%3A%2F%2F%2Fetc', '?grant=https%3A%2F%2Fa.test%2Fpath', '?grant=javascript%3Aalert(1)']) {
      expect(grantOrigin(bad), bad).toBeNull();
    }
  });
});
