import { readFileSync } from 'node:fs';

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { YoutubePage } from '../src/YoutubePage.tsx';

const helper = readFileSync(new URL('../src/youtube/kara-helper.py', import.meta.url), 'utf8');
/** The address as it sits in an attribute. */
const attr = (text: string): string => encodeURIComponent(text).replaceAll('&', '&amp;').replaceAll("'", '&#x27;');

const rule = readFileSync(new URL('../src/youtube/kara-rule.js', import.meta.url), 'utf8');

describe('the YouTube guide', () => {
  const html = renderToStaticMarkup(<YoutubePage />);

  it('offers the helper first, as the recommended way, and the rule second', () => {
    expect(html.indexOf('Way 1: the audio helper')).toBeGreaterThan(-1);
    expect(html.indexOf('Way 1')).toBeLessThan(html.indexOf('Way 2'));
    expect(html).toMatch(/Way 1: the audio helper <span[^>]*>Recommended/u);
  });

  it('lets both files be copied or saved, with the exact text shown', () => {
    expect(html).toContain('download="kara-helper.py"');
    expect(html).toContain('download="kara-rule.js"');
    expect(html).toContain(`href="data:text/x-python;charset=utf-8,${attr(helper)}"`);
    expect(html).toContain(`href="data:text/javascript;charset=utf-8,${attr(rule)}"`);
    expect(html.match(/>Copy</gu)).toHaveLength(2);
  });

  it('says how to allow user scripts and how to test, and whose tools these are', () => {
    expect(html).toContain('<strong>Allow user scripts</strong>');
    expect(html).toContain('chrome://extensions');
    expect(html).toContain('curl http://127.0.0.1:8787/health');
    expect(html).toContain('Your tools, your responsibility');
  });
});

describe('the helper as published', () => {
  it('binds to loopback only and never uses a shell', () => {
    expect(helper).toContain('ThreadingHTTPServer(("127.0.0.1", options.port), Handler)');
    expect(helper).not.toMatch(/shell\s*=\s*True|os\.system|os\.popen/u);
    expect(helper).not.toMatch(/^\s*(?:import|from)\s+(?!argparse|os|re|shutil|subprocess|sys|threading|http\.server|pathlib|urllib\.parse)/mu);
  });
});
