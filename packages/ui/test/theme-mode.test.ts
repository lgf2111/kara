import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  THEME_KEY,
  applyChoice,
  currentTheme,
  getChoice,
  parseChoice,
  setChoice,
} from '../src/theme-mode.ts';

/** The few bits of Storage the module touches, backed by a map. */
function memory(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key: string): string | null => values.get(key) ?? null,
    setItem: (key: string, value: string): void => {
      values.set(key, value);
    },
  };
}

const throwing = {
  getItem: (): never => {
    throw new DOMException('denied', 'SecurityError');
  },
  setItem: (): never => {
    throw new DOMException('full', 'QuotaExceededError');
  },
};

/** A root element's classList, as a set. */
function root(...classes: string[]) {
  const set = new Set(classes);
  return {
    set,
    classList: {
      add: (...names: string[]): void => {
        for (const name of names) {
          set.add(name);
        }
      },
      remove: (...names: string[]): void => {
        for (const name of names) {
          set.delete(name);
        }
      },
      contains: (name: string): boolean => set.has(name),
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('parseChoice', () => {
  it('reads light and dark, and anything else as no choice', () => {
    expect(parseChoice('light')).toBe('light');
    expect(parseChoice('dark')).toBe('dark');
    for (const other of [undefined, null, '', 'system', 'Dark', 1, {}]) {
      expect(parseChoice(other), JSON.stringify(other)).toBeNull();
    }
  });
});

describe('getChoice', () => {
  it('is no choice by default, so the system setting decides', () => {
    expect(getChoice(memory())).toBeNull();
  });

  it('returns a stored light or dark', () => {
    expect(getChoice(memory({ [THEME_KEY]: 'light' }))).toBe('light');
    expect(getChoice(memory({ [THEME_KEY]: 'dark' }))).toBe('dark');
  });

  it('ignores a stored value that is neither', () => {
    for (const bad of ['', 'system', 'Dark', 'dark ', 'null', '{"theme":"dark"}']) {
      expect(getChoice(memory({ [THEME_KEY]: bad })), bad).toBeNull();
    }
  });

  it('is no choice when storage throws or is missing', () => {
    expect(getChoice(throwing)).toBeNull();
    expect(getChoice(null)).toBeNull();
  });

  it('is no choice when the browser will not even hand over localStorage', () => {
    vi.stubGlobal('localStorage', undefined);
    expect(getChoice()).toBeNull();
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get: () => {
        throw new DOMException('blocked', 'SecurityError');
      },
    });
    expect(getChoice()).toBeNull();
    expect(setChoice('dark')).toBe(false);
  });

  it('reads the page storage by default', () => {
    vi.stubGlobal('localStorage', memory({ [THEME_KEY]: 'dark' }));
    expect(getChoice()).toBe('dark');
  });
});

describe('setChoice', () => {
  it('stores light and dark under one key', () => {
    const storage = memory();
    expect(setChoice('dark', storage)).toBe(true);
    expect(storage.values.get(THEME_KEY)).toBe('dark');
    expect(setChoice('light', storage)).toBe(true);
    expect(getChoice(storage)).toBe('light');
  });

  it('reports false, and does not throw, when the browser will not keep it', () => {
    expect(setChoice('dark', throwing)).toBe(false);
    expect(setChoice('dark', null)).toBe(false);
  });
});

describe('applyChoice', () => {
  it('puts the choice on the root and takes the other off', () => {
    const element = root('light', 'other');
    applyChoice(element, 'dark');
    expect([...element.set].sort()).toEqual(['dark', 'other']);
    applyChoice(element, 'light');
    expect([...element.set].sort()).toEqual(['light', 'other']);
  });

  it('leaves the system in charge for null', () => {
    const element = root('dark', 'other');
    applyChoice(element, null);
    expect([...element.set]).toEqual(['other']);
  });
});

describe('currentTheme', () => {
  it('follows the system when the root has no class', () => {
    expect(currentTheme(root(), true)).toBe('dark');
    expect(currentTheme(root(), false)).toBe('light');
  });

  it('lets a class beat the system, in both directions', () => {
    expect(currentTheme(root('light'), true)).toBe('light');
    expect(currentTheme(root('dark'), false)).toBe('dark');
  });
});
