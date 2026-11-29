import { describe, expect, it } from 'vitest';

import { pageKey } from '../src/content/page.ts';

describe('pageKey', () => {
  it('drops the fragment and keeps the query', () => {
    expect(pageKey('https://a.example/watch?x=1#t=3')).toBe('https://a.example/watch?x=1');
  });
  it('refuses anything that is not a web page', () => {
    expect(pageKey('chrome://extensions')).toBeNull();
    expect(pageKey('not a url')).toBeNull();
    expect(pageKey('blob:https://a.example/1')).toBeNull();
  });
});
