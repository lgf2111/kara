import { Moon, Sun } from 'lucide-react';
import { useEffect, useSyncExternalStore } from 'react';

import { applyChoice, currentTheme, setChoice, type ThemeChoice } from '../theme-mode.ts';
import { cn } from '../recipes.ts';
import { Button } from './button.tsx';

const DARK_QUERY = '(prefers-color-scheme: dark)';

/** The root's class changing, or the system setting moving under a page with no class. */
function subscribe(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  const system = matchMedia(DARK_QUERY);
  system.addEventListener('change', onChange);
  return () => {
    observer.disconnect();
    system.removeEventListener('change', onChange);
  };
}

function showing(): ThemeChoice {
  return currentTheme(document.documentElement, matchMedia(DARK_QUERY).matches);
}

/**
 * One button that sets the opposite of the theme on screen, and keeps it. Its
 * name says what a press does ("Switch to dark mode"), and the icon is the
 * mode it switches to. The page's `theme-color` follows the theme, read from
 * the same token the page paints with. `onChoose` hears every choice, for a
 * surface that has to tell somewhere other than this page's localStorage.
 */
export function ThemeToggle({
  className,
  onChoose,
}: {
  readonly className?: string;
  readonly onChoose?: (choice: ThemeChoice) => void;
}) {
  const theme = useSyncExternalStore(subscribe, showing, () => 'light');
  const next: ThemeChoice = theme === 'dark' ? 'light' : 'dark';
  const label = `Switch to ${next} mode`;

  useEffect(() => {
    const ground = getComputedStyle(document.documentElement).getPropertyValue('--background').trim();
    if (ground !== '') {
      for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
        meta.setAttribute('content', ground);
      }
    }
  }, [theme]);

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className={cn('size-10', className)}
      aria-label={label}
      title={label}
      onClick={() => {
        setChoice(next);
        applyChoice(document.documentElement, next);
        onChoose?.(next);
      }}
    >
      {next === 'dark' ? <Moon aria-hidden="true" /> : <Sun aria-hidden="true" />}
    </Button>
  );
}
