import { Kbd } from '@kara/ui/react/kbd';
import { Button } from '@kara/ui/react/button';

import { DownloadCta } from './components/DownloadCta.tsx';
import { SiteNav } from './components/SiteNav.tsx';

const CODE_CLASS =
  'rounded-md border border-border bg-muted px-1.5 py-0.5 font-mono text-[0.9em] text-foreground';

function Code({ children }: { readonly children: string }) {
  return <code className={CODE_CLASS}>{children}</code>;
}

/** The install guide: a sell at the top, then the one-minute procedure. */
export function InstallPage() {
  return (
    <>
      <a
        href="#main"
        className="sr-only rounded-lg bg-background text-sm font-medium text-foreground focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:px-4 focus:py-3"
      >
        Skip to content
      </a>
      <SiteNav current="extension" />
      <main id="main" tabIndex={-1} className="mx-auto w-full max-w-3xl px-4 pb-20 sm:px-6">
        <div className="py-10 sm:py-14">
          <h1 className="text-balance text-[34px] font-semibold leading-[1.05] tracking-[-0.035em] sm:text-[44px]">
            Get the Kara extension
          </h1>
          <p className="mt-4 max-w-[62ch] text-[16px] leading-7 text-muted-foreground">
            Kara adds a vocal switch, a key change and a mixer to the video you are already
            watching, so you can sing along to the backing. It runs on your computer: no account,
            nothing uploaded.
          </p>
          <DownloadCta
            className="mt-8"
            secondary={
              <Button
                variant="outline"
                size="xl"
                render={<a href="/" />}
                className="w-full sm:w-auto"
              >
                Use Kara Studio instead
              </Button>
            }
          />
          <p className="mt-3 max-w-[58ch] text-[13px] leading-5 text-muted-foreground">
            Not in the Chrome Web Store, so Chrome loads it from a folder. About a minute, once.
          </p>
        </div>

        <section
          id="requirements"
          aria-labelledby="requirements-title"
          className="scroll-mt-24 rounded-xl border border-border bg-card p-5 sm:p-6"
        >
          <h2 id="requirements-title" className="text-xl font-semibold tracking-[-0.02em]">
            What it needs
          </h2>
          <div className="mt-3 space-y-3 text-[15px] leading-7 text-muted-foreground">
            <p>
              Kara separates the song on this computer, so it needs{' '}
              <strong className="font-medium text-foreground">WebGPU</strong> and{' '}
              <strong className="font-medium text-foreground">Chrome 120 or newer</strong>. Edge,
              Brave and Opera work too, on a Windows, Mac, Linux or ChromeOS computer. Phones,
              tablets, Safari and Firefox are not supported. A desktop with a graphics card is faster than a laptop
              without one; without WebGPU the same work takes several minutes instead of one or
              two. With the audio helper and demucs, your computer separates outside the browser
              and WebGPU does not matter.
            </p>
            <h3 className="pt-1 text-[15px] font-semibold text-foreground">
              How to turn on WebGPU
            </h3>
            <p>
              Open <Code>chrome://gpu</Code> and look for <strong>WebGPU</strong> under Graphics
              Feature Status. If it says disabled, update Chrome first; on a Mac, update macOS too
              (Ventura or newer). On a managed computer WebGPU can be switched off by policy, and
              nothing in Kara overrides that.
            </p>
          </div>
        </section>

        <section aria-labelledby="install-title" className="mt-14">
          <h2 id="install-title" className="text-2xl font-semibold tracking-[-0.02em]">
            Install it in Chrome
          </h2>
          <ol className="mt-6 list-decimal space-y-6 pl-6 text-[15px] leading-7 marker:font-semibold marker:text-foreground">
            <li className="pl-1">
              <h3 className="font-semibold text-foreground">Unzip it somewhere permanent</h3>
              <p className="mt-1 text-muted-foreground">
                Right-click the zip and extract it, for example into <Code>Documents/Kara</Code>.
                Chrome reads the extension from this folder every time it starts, so do not move
                or delete it afterwards.
              </p>
            </li>
            <li className="pl-1">
              <h3 className="font-semibold text-foreground">Open the extensions page</h3>
              <p className="mt-1 text-muted-foreground">
                Type <Code>chrome://extensions</Code> into the address bar and press Enter. Chrome
                does not let a web page open this for you.
              </p>
            </li>
            <li className="pl-1">
              <h3 className="font-semibold text-foreground">Turn on Developer mode</h3>
              <p className="mt-1 text-muted-foreground">
                The switch is at the top right. It has to stay on, or Chrome disables the
                extension when it restarts.
              </p>
            </li>
            <li className="pl-1">
              <h3 className="font-semibold text-foreground">Click &ldquo;Load unpacked&rdquo;</h3>
              <p className="mt-1 text-muted-foreground">
                Choose the unzipped folder, the one that has <Code>manifest.json</Code> directly
                inside it. If you see a single folder inside a folder, go one level deeper.
              </p>
            </li>
            <li className="pl-1">
              <h3 className="font-semibold text-foreground">Pin it, if you like</h3>
              <p className="mt-1 text-muted-foreground">
                Click the puzzle-piece icon in Chrome&rsquo;s toolbar and pin Kara, so its button
                is always in reach.
              </p>
            </li>
          </ol>

          <div className="mt-8 rounded-xl border border-border bg-muted p-5 sm:p-6">
            <h2 className="text-xl font-semibold tracking-[-0.02em]">
              Ready? Download the extension
            </h2>
            <DownloadCta placement="repeat" className="mt-4" />
          </div>
        </section>

        <section aria-labelledby="use-title" className="mt-14">
          <h2 id="use-title" className="text-2xl font-semibold tracking-[-0.02em]">
            How to use it
          </h2>
          <ol className="mt-6 list-decimal space-y-6 pl-6 text-[15px] leading-7 marker:font-semibold marker:text-foreground">
            <li className="pl-1">
              <h3 className="font-semibold text-foreground">Choose an audio source</h3>
              <p className="mt-1 text-muted-foreground">
                Kara opens its Audio source page once it is installed, and the popup&rsquo;s Audio
                source row opens it again. The GitHub download already works on YouTube. The Chrome
                Web Store edition knows no site by itself: a local helper or a rule gives it the
                audio, or you choose a file each time.{' '}
                <a
                  href="/youtube/"
                  className="font-medium text-primary underline decoration-primary/40 underline-offset-4 hover:decoration-primary"
                >
                  Setting it up for YouTube
                </a>{' '}
                takes a few minutes.
              </p>
            </li>
            <li className="pl-1">
              <h3 className="font-semibold text-foreground">Open a video and show Kara</h3>
              <p className="mt-1 text-muted-foreground">
                Pick the song you want to sing to, open Kara&rsquo;s popup and press Show Kara on
                this site. Chrome asks once for that site.
              </p>
            </li>
            <li className="pl-1">
              <h3 className="font-semibold text-foreground">Press &ldquo;Start karaoke&rdquo;</h3>
              <p className="mt-1 text-muted-foreground">
                A small Kara panel sits at the bottom left of the player. You can also press Start
                in the toolbar icon&rsquo;s popup. The video keeps playing while Kara works.
              </p>
            </li>
            <li className="pl-1">
              <h3 className="font-semibold text-foreground">Wait for the bar</h3>
              <p className="mt-1 text-muted-foreground">
                Kara separates the song into vocals, drums, bass and the rest. A four-minute song
                takes a minute or two with a GPU, longer without. The switch goes live before it is
                finished.
              </p>
            </li>
            <li className="pl-1">
              <h3 className="font-semibold text-foreground">Sing along</h3>
              <p className="mt-1 text-muted-foreground">
                Once it starts, the vocal is out and the backing plays. The{' '}
                <strong className="font-medium text-foreground">Play the original track</strong>{' '}
                switch at the top of the panel brings back the video&rsquo;s own sound; switch it
                off to sing again. Every part has a knob for its level, and its own mute and solo.
              </p>
            </li>
            <li className="pl-1">
              <h3 className="font-semibold text-foreground">Change the key</h3>
              <p className="mt-1 text-muted-foreground">
                Move the key up or down to fit your voice. <Kbd>[</Kbd> and <Kbd>]</Kbd> do the
                same while the panel has focus.
              </p>
            </li>
            <li className="pl-1">
              <h3 className="font-semibold text-foreground">Save the backing</h3>
              <p className="mt-1 text-muted-foreground">
                Press <strong className="font-medium text-foreground">Save audio</strong> at the
                bottom of the panel to save what you are hearing as a WAV, in the key it is
                playing in. Mute, solo or change a level first: what is mixed is what lands in the
                file.
              </p>
            </li>
          </ol>
          <p className="mt-6 text-[15px] leading-7 text-muted-foreground">
            No video?{' '}
            <a
              href="/"
              className="inline-flex min-h-11 items-center font-medium text-primary underline decoration-primary/40 underline-offset-4 hover:decoration-primary"
            >
              Kara Studio
            </a>{' '}
            does the same for a song file you already have.
          </p>
        </section>

        <section aria-labelledby="help-title" className="mt-14">
          <h2 id="help-title" className="text-2xl font-semibold tracking-[-0.02em]">
            Good to know
          </h2>
          <ul className="mt-4 list-disc space-y-3 pl-5 text-[15px] leading-7 text-muted-foreground marker:text-muted-foreground">
            <li>
              <strong className="font-semibold text-foreground">Updates are manual.</strong> To
              take a new version, download and unzip it over the old folder, then press reload on
              Kara&rsquo;s card in <Code>chrome://extensions</Code>.
            </li>
            <li>
              <strong className="font-semibold text-foreground">Nothing is uploaded.</strong> The
              audio is separated on your machine and never sent anywhere.
            </li>
            <li>
              <strong className="font-semibold text-foreground">The panel is missing?</strong>{' '}
              Reload the tab, check that the popup says Kara is on for this site, and that Kara
              is switched on in <Code>chrome://extensions</Code>.
            </li>
            <li>
              <strong className="font-semibold text-foreground">
                Chrome warns about Developer mode extensions
              </strong>{' '}
              when it starts. That is expected for an extension loaded from a folder; you can
              dismiss it.
            </li>
          </ul>
        </section>
      </main>
    </>
  );
}
