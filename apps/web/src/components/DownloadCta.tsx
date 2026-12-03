import { Download, Store } from 'lucide-react';
import type { ReactNode } from 'react';

import { Button } from '@kara/ui/react/button';
import { cn } from '@kara/ui/recipes';

/** The one place the release URL is written. The GitHub zip has YouTube built in. */
const RELEASE_URL =
  'https://github.com/lgf2111/kara/releases/latest/download/kara-stable.zip';

// shortcut: a store search until the listing is published; swap in the listing URL then.
const STORE_URL = 'https://chromewebstore.google.com/search/Kara%20karaoke';

interface DownloadCtaProps {
  /** The quiet way out of this page: install steps, or Studio. */
  readonly secondary?: ReactNode;
  /** `repeat` is the second call after the install steps; it repeats no prose. */
  readonly placement?: 'top' | 'repeat';
  readonly className?: string;
}

/**
 * The primary action on both pages: two ways to install.
 *
 * GitHub is a zip with YouTube built in, loaded unpacked. The Chrome Web Store
 * edition has no YouTube rule; the person adds it from /youtube/.
 * Both are anchors: the release is a file and the browser knows how to fetch
 * it, and the `download` attribute keeps the zip out of a tab.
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
        <Button
          variant="outline"
          size="xl"
          render={<a href={STORE_URL} target="_blank" rel="noreferrer" />}
          className="w-full sm:w-auto"
        >
          <Store className="size-5" aria-hidden="true" />
          Chrome Web Store
        </Button>
      </div>
      {repeated ? null : (
        <p className="text-[13px] leading-5 text-muted-foreground">
          The download comes from GitHub with YouTube built in: unzip it and load it unpacked. From
          the Chrome Web Store you{' '}
          <a href="/youtube/" className="font-medium text-primary underline underline-offset-4">
            add YouTube yourself
          </a>
          . Free &middot; Chrome, Edge, Brave or Opera on a computer &middot; 90 MB with the model inside
        </p>
      )}
      {secondary === undefined ? null : <div>{secondary}</div>}
    </div>
  );
}
