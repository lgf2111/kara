import { afterEach, describe, expect, it, vi } from 'vitest';

import { THEME_KEY } from '@kara/ui/theme-mode';

import { readTheme, watchTheme, writeTheme } from '../src/theme-store.ts';

type Listener = (changes: Record<string, { newValue?: unknown }>, area: string) => void;

/** chrome.storage.local and onChanged, backed by a map. */
function fakeChrome(initial: Record<string, unknown> = {}, failing = false) {
  const values: Record<string, unknown> = { ...initial };
  const listeners = new Set<Listener>();
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: async (key: string) => {
          if (failing) {
            throw new Error('storage is gone');
          }
          return Object.hasOwn(values, key) ? { [key]: values[key] } : {};
        },
        set: async (patch: Record<string, unknown>) => {
          Object.assign(values, patch);
        },
      },
      onChanged: {
        addListener: (listener: Listener) => listeners.add(listener),
        removeListener: (listener: Listener) => listeners.delete(listener),
      },
    },
  });
  return { values, listeners };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the theme in chrome.storage.local', () => {
  it('uses the key the popup and the site use for localStorage', () => {
    expect(THEME_KEY).toBe('kara.theme');
  });

  it('reads no choice when nothing is saved, so the system decides', async () => {
    fakeChrome();
    expect(await readTheme()).toBeNull();
  });

  it('reads what the popup wrote', async () => {
    const store = fakeChrome();
    await writeTheme('light');
    expect(store.values[THEME_KEY]).toBe('light');
    expect(await readTheme()).toBe('light');
  });

  it('treats nonsense and a failed read as no choice', async () => {
    fakeChrome({ [THEME_KEY]: 'purple' });
    expect(await readTheme()).toBeNull();
    fakeChrome({ [THEME_KEY]: 'dark' }, true);
    expect(await readTheme()).toBeNull();
  });

  it('hears a change to the key in local storage, and nothing else', () => {
    const store = fakeChrome();
    const heard: unknown[] = [];
    const stop = watchTheme((choice) => heard.push(choice));
    const [listener] = [...store.listeners];
    listener?.({ [THEME_KEY]: { newValue: 'dark' } }, 'local');
    listener?.({ [THEME_KEY]: { newValue: 'light' } }, 'sync');
    listener?.({ 'kara.settings': { newValue: {} } }, 'local');
    listener?.({ [THEME_KEY]: { newValue: 'light' } }, 'local');
    listener?.({ [THEME_KEY]: {} }, 'local');
    expect(heard).toEqual(['dark', 'light', null]);
    stop();
    expect(store.listeners.size).toBe(0);
  });
});
