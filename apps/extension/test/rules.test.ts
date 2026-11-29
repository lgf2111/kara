import { describe, expect, it } from 'vitest';

import { exportRules, normaliseRules, parsePatterns, ruleScript, validPattern } from '../src/rules.ts';

describe('validPattern', () => {
  it('takes web page patterns', () => {
    for (const good of ['https://video.example/*', '*://*.example.test/watch*', 'http://127.0.0.1:9000/*']) {
      expect(validPattern(good), good).toBe(true);
    }
  });

  it('refuses anything broader or not for web pages', () => {
    for (const bad of ['<all_urls>', 'file:///*', 'https://*', 'chrome://extensions/*', 'https://a b/*', 'https://ex*ample.com/*', '']) {
      expect(validPattern(bad), bad).toBe(false);
    }
  });

  it('reads one per line and names the first bad one', () => {
    expect(parsePatterns(' https://a.test/*\n\nhttps://b.test/v* ')).toEqual({
      matches: ['https://a.test/*', 'https://b.test/v*'],
    });
    expect(parsePatterns('https://a.test/*\n<all_urls>')).toEqual({ bad: '<all_urls>' });
  });
});

describe('normaliseRules', () => {
  const rule = { id: 'rule-1', name: 'Mine', matches: ['https://a.test/*'], code: 'kara.report({url:"x"})', enabled: true };

  it('keeps a good rule and drops bad ones', () => {
    expect(normaliseRules([rule])).toEqual([rule]);
    expect(normaliseRules([{ ...rule, id: '_x' }, { ...rule, matches: ['<all_urls>'] }, null, 'x'])).toEqual([]);
    expect(normaliseRules({})).toEqual([]);
  });

  it('exports without ids, and an export reads back', () => {
    const text = exportRules([rule]);
    expect(text).not.toContain('rule-1');
    const back = normaliseRules((JSON.parse(text) as object[]).map((item) => ({ ...item, id: 'rule-2' })));
    expect(back).toEqual([{ ...rule, id: 'rule-2' }]);
  });
});

describe('ruleScript', () => {
  it('posts what the rule reports, to this window only, and again when asked', () => {
    const posted: unknown[] = [];
    let listener: ((event: { source: unknown; data: unknown }) => void) | undefined;
    const window = {
      postMessage: (data: unknown, target: string) => {
        posted.push({ data, target });
      },
      addEventListener: (_: string, fn: typeof listener) => {
        listener = fn;
      },
    };
    const location = { href: 'https://a.test/v?x=1', origin: 'https://a.test' };
    const script = ruleScript('kara.report({ url: "https://cdn.test/a.m4a", contentLength: 10, title: 7 });');
    new Function('window', 'location', script)(window, location);
    const one = {
      data: {
        kara: 'kara/1',
        stream: { url: 'https://cdn.test/a.m4a', mimeType: undefined, contentLength: 10, title: undefined, page: 'https://a.test/v?x=1' },
      },
      target: 'https://a.test',
    };
    expect(posted).toEqual([one]);
    listener?.({ source: window, data: { kara: 'kara/1', request: 'stream' } });
    listener?.({ source: {}, data: { kara: 'kara/1', request: 'stream' } });
    expect(posted).toEqual([one, one]);
  });
});
