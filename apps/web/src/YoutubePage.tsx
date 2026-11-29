import { Alert, AlertDescription, AlertTitle } from '@kara/ui/react/alert';
import { Button } from '@kara/ui/react/button';
import { useState, type ReactNode } from 'react';

import { SiteNav } from './components/SiteNav.tsx';
import helperCode from './youtube/kara-helper.py?raw';
import ruleCode from './youtube/kara-rule.js?raw';

const CODE_CLASS =
  'rounded-md border border-border bg-muted px-1.5 py-0.5 font-mono text-[0.9em] text-foreground';
const STEPS_CLASS =
  'mt-6 list-decimal space-y-6 pl-6 text-[15px] leading-7 marker:font-semibold marker:text-foreground';

function Code({ children }: { readonly children: string }) {
  return <code className={CODE_CLASS}>{children}</code>;
}

function Step({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <li className="pl-1">
      <h3 className="font-semibold text-foreground">{title}</h3>
      <div className="mt-1 text-muted-foreground">{children}</div>
    </li>
  );
}

/** A file to read, copy or save: the same text either way. */
function CodeFile({ name, type, code }: { readonly name: string; readonly type: string; readonly code: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <figure className="mt-4 overflow-hidden rounded-xl border border-border bg-card">
      <figcaption className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2">
        <span className="font-mono text-sm text-foreground">{name}</span>
        <span className="ml-auto flex gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="min-h-11"
            onClick={() => {
              void navigator.clipboard.writeText(code).then(() => {
                setCopied(true);
              });
            }}
          >
            {copied ? 'Copied' : 'Copy'}
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="min-h-11"
            render={<a href={`data:${type};charset=utf-8,${encodeURIComponent(code)}`} download={name} />}
          >
            Download {name}
          </Button>
        </span>
      </figcaption>
      <pre className="max-h-96 overflow-auto p-4 font-mono text-[12.5px] leading-5 text-foreground">
        <code>{code}</code>
      </pre>
    </figure>
  );
}

/** The YouTube guide: the extension knows no site, so this page is where that setup lives. */
export function YoutubePage() {
  return (
    <>
      <a
        href="#main"
        className="sr-only rounded-lg bg-background text-sm font-medium text-foreground focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:px-4 focus:py-3"
      >
        Skip to content
      </a>
      <SiteNav current="youtube" />
      <main id="main" tabIndex={-1} className="mx-auto w-full max-w-3xl px-4 pb-20 sm:px-6">
        <div className="py-10 sm:py-14">
          <h1 className="text-balance text-[34px] font-semibold leading-[1.05] tracking-[-0.035em] sm:text-[44px]">
            Use Kara on YouTube
          </h1>
          <p className="mt-4 max-w-[62ch] text-[16px] leading-7 text-muted-foreground">
            The Kara extension takes the vocal out of audio you give it, and plays the backing in
            time with the video. It does not know any site by itself. Here are two ways to give it
            the audio of a YouTube video. Set one up once, and every video works.
          </p>
        </div>

        <Alert>
          <AlertTitle>Your tools, your responsibility</AlertTitle>
          <AlertDescription>
            Both ways run code on your own computer that you choose to run. Kara does not make,
            check or control them. Whether you may download a video&rsquo;s audio depends on where
            you are and on the site&rsquo;s terms; that is yours to check.
          </AlertDescription>
        </Alert>

        <section aria-labelledby="helper-title" className="mt-14">
          <h2 id="helper-title" className="text-2xl font-semibold tracking-[-0.02em]">
            Way 1: the audio helper <span className="text-base font-medium text-primary">Recommended</span>
          </h2>
          <p className="mt-3 text-[15px] leading-7 text-muted-foreground">
            A small program on your computer fetches the audio with yt-dlp and, if you install
            demucs, separates it too. That is faster than separating in the browser, and the
            extension only has to play the parts in time with the video.
          </p>
          <ol className={STEPS_CLASS}>
            <Step title="Install Python 3 and yt-dlp">
              <p>
                With Python 3 installed, run <Code>python3 -m pip install yt-dlp</Code>. For the
                separation, add <Code>python3 -m pip install demucs</Code>. Without demucs the
                helper only fetches the audio and Kara separates it in the browser.
              </p>
            </Step>
            <Step title="Save the helper and start it">
              <p>
                Save <Code>kara-helper.py</Code> below, then run{' '}
                <Code>python3 kara-helper.py --extension chrome-extension://…</Code>, with the
                address Kara shows under Audio source in place of the dots. It listens on{' '}
                <Code>127.0.0.1:8787</Code>, which only this computer can reach, and answers only
                Kara. Keep the window open while you sing.
              </p>
            </Step>
            <Step title="Point Kara at it">
              <p>
                In Kara&rsquo;s popup choose Audio source, then Local helper. Keep the address{' '}
                <Code>http://127.0.0.1:8787</Code> and press Test. Chrome asks once to let Kara
                talk to it; allow it. Test should say the helper answered.
              </p>
            </Step>
            <Step title="Sing">
              <p>
                Open a video, press Show Kara on this site in the popup, then Start in the panel.
                The first time a video is used, the helper downloads and separates it, which takes
                a minute or two; after that it is instant.
              </p>
            </Step>
          </ol>
          <CodeFile name="kara-helper.py" type="text/x-python" code={helperCode} />
        </section>

        <section aria-labelledby="rule-title" className="mt-14">
          <h2 id="rule-title" className="text-2xl font-semibold tracking-[-0.02em]">
            Way 2: a rule, with nothing to install
          </h2>
          <p className="mt-3 text-[15px] leading-7 text-muted-foreground">
            A rule is a short script Kara runs on the pages you name. This one asks the page for
            the audio address of the video and hands it to Kara, which reads it and separates it
            in your browser.
          </p>
          <ol className={STEPS_CLASS}>
            <Step title="Open My own sources">
              <p>In Kara&rsquo;s popup choose Audio source, then My own sources.</p>
            </Step>
            <Step title="Turn on Allow user scripts">
              <p>
                Chrome runs a rule only once you allow it. Open <Code>chrome://extensions</Code>,
                find Kara, choose Details and turn on <strong>Allow user scripts</strong>. On
                Chrome older than 138, turn on <strong>Developer mode</strong> at the top right
                instead. Then press Check again in Kara.
              </p>
            </Step>
            <Step title="Add the rule">
              <p>
                Name it YouTube, put <Code>https://www.youtube.com/*</Code> in the pages box, and
                paste the code below or choose the saved <Code>kara-rule.js</Code>. Press Save
                rule.
              </p>
            </Step>
            <Step title="Sing">
              <p>
                Open a video, show Kara on the site and press Start. The first time, Kara asks to
                read audio from the host the audio is on; allow it once and it covers every video.
              </p>
            </Step>
          </ol>
          <CodeFile name="kara-rule.js" type="text/javascript" code={ruleCode} />
        </section>

        <section aria-labelledby="test-title" className="mt-14">
          <h2 id="test-title" className="text-2xl font-semibold tracking-[-0.02em]">
            Check it works
          </h2>
          <ul className="mt-4 list-disc space-y-3 pl-5 text-[15px] leading-7 text-muted-foreground">
            <li>
              With the helper running, <Code>curl http://127.0.0.1:8787/health</Code> prints{' '}
              <Code>ok</Code>.
            </li>
            <li>
              <Code>{'curl -o test.audio "http://127.0.0.1:8787/audio?u=<a video address>"'}</Code>{' '}
              saves that video&rsquo;s audio. If it fails, the helper&rsquo;s window says why;
              updating yt-dlp (<Code>python3 -m pip install -U yt-dlp</Code>) fixes most problems.
            </li>
            <li>
              The rule: open a video with Kara&rsquo;s panel shown. Start should begin reading the
              audio within a few seconds. If YouTube changes how its page works, the rule can stop
              finding the audio; the helper keeps working as long as yt-dlp does.
            </li>
          </ul>
        </section>
      </main>
    </>
  );
}
