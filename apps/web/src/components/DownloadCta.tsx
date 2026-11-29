import { Download } from 'lucide-react';
import type { ReactNode } from 'react';

import { Button } from '@kara/ui/react/button';
import { cn } from '@kara/ui/recipes';

/** The one place the release URL is written. */
const RELEASE_URL =
  'https://github.com/lgf2111/kara/releases/latest/download/kara-stable.zip';

interface DownloadCtaProps {
  /** The quiet way out of this page: install steps, or Studio. */
  readonly secondary?: ReactNode;
  /** `repeat` is the second call after the install steps; it repeats no prose. */
  readonly placement?: 'top' | 'repeat';
  readonly className?: string;
}

/**
 * The primary action on both pages.
 *
 * It is an anchor, not a button with a script: the release is a file and the
 * browser knows how to fetch it. The policy allows navigation anywhere, and
 * the `download` attribute keeps the zip out of a tab.
 */
export function DownloadCta({ secondary, placement = 'top', className }: DownloadCtaProps) {
  const repeated = placement === 'repeat';
  return (
    <div className={cn('flex flex-col gap-4', className)} data-placement={placement}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <Button
          size="xl"
          render={<a href={RELEASE_URL} download />}
          className="w-full sm:w-auto"
        >
          <Download className="size-5" aria-hidden="true" />
          Download the extension
        </Button>
        {secondary}
      </div>
      {repeated ? null : (
        <p className="text-[13px] leading-5 text-muted-foreground">
          Free &middot; Chrome, Edge or Brave 116+ &middot; 90 MB zip with the model inside
        </p>
      )}
    </div>
  );
}
