import { cn } from '@kara/ui/recipes';
import { ThemeToggle } from '@kara/ui/react/theme-toggle';

import { WordmarkMark } from './WordmarkMark.tsx';

export type CurrentPage = 'studio' | 'extension' | 'youtube';

const LINKS: readonly { readonly href: string; readonly label: string; readonly page: CurrentPage }[] = [
  { href: '/', label: 'Studio', page: 'studio' },
  { href: '/extension/', label: 'Install guide', page: 'extension' },
  { href: '/youtube/', label: 'YouTube', page: 'youtube' },
];

/** The site's one header: the wordmark, the way between the rooms, and the theme switch. */
export function SiteNav({ current }: { readonly current: CurrentPage }) {
  return (
    <header className="border-b border-border">
      <div className="mx-auto flex h-16 w-full max-w-6xl items-center gap-4 px-4 sm:px-6">
        <a
          href="/"
          className="inline-flex min-h-11 items-center gap-2.5 rounded-lg text-foreground"
        >
          <WordmarkMark className="size-7 text-primary" />
          <span className="text-[17px] font-bold tracking-[-0.02em]">Kara</span>
        </a>
        <nav aria-label="Kara" className="ml-auto flex items-center gap-1">
          {LINKS.map((link) => {
            const here = link.page === current;
            return (
              <a
                key={link.href}
                href={link.href}
                aria-current={here ? 'page' : undefined}
                className={cn(
                  'inline-flex min-h-11 items-center rounded-lg px-3 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground',
                  here && 'bg-muted font-medium text-foreground',
                )}
              >
                {link.label}
              </a>
            );
          })}
          <ThemeToggle className="size-11" />
        </nav>
      </div>
    </header>
  );
}
