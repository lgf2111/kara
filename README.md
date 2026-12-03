# Kara

_Kara_ as in "empty", as in karaoke. Take the vocal out of a song, change its key and sing along to the
backing. Kara Studio does it for a file you own; the Chrome extension does it for
the audio of a video you are watching.

Everything runs on your machine. The web app and extension do their work in the browser; the
optional audio helper and the opt-in duet helper are local loopback processes. There is no remote server that sees your music.

**Supported browsers:** Google Chrome, Microsoft Edge, Brave and Opera on a Windows, Mac, Linux or
ChromeOS computer. Phones, tablets, Safari and Firefox are not supported; the site says so instead
of loading.

## Where we stand

The website is Kara Studio: pick a song from your own folder, separate it with htdemucs in the
browser, then use the same panel as the extension. The singer is out from the start, and the
**Play the original track** switch brings the song back as released. Sliders (knobs over a video)
set the vocal and the drums, bass and other stems, the key moves up or down, and **Save audio**
writes the mix as a WAV. Paste a song's lyrics and the **Lyrics** card lights each line as it is
sung, matched to the separated vocal on the device (English and Chinese lyrics; other text gets rough timing).
The site's main button, **Download the extension**, fetches the
latest release, and `/extension/` is the install guide.

The Chrome extension puts that panel over a video on any site you allow. It knows no site by
itself: its **Audio source** page says where the audio comes from, either a local helper on
`127.0.0.1` (recommended; it can also do the separation), your own rules, or a file you choose.
The website has setup guides for particular sites. The website, the toolbar popup and the panel are Lilac Daylight and follow the
system setting to Graphite; the popup's light/dark toggle sets the panel too. **Duet (beta)** is an
opt-in second pass: a native local helper splits the vocal stem into two voices, with panel
calibration for the hard lines.

## The rules this project holds itself to

These are not preferences. They are enforced in code, in tests and in CI.

1. **The audio comes from you, on your own machine.** The web app takes a file from your own
   device. The extension takes audio from a source you set up: a file, a helper you run, or a
   rule you write. Either way it is processed locally: nothing is uploaded anywhere, and nothing is
   redistributed.
2. **Your audio never leaves your device.** Decoding, separation, transcription and playback all
   happen in the browser. The audio helper and the opt-in duet helper are loopback processes on `127.0.0.1`; no audio is
   uploaded to a remote origin. The page may only talk to its own origin: `connect-src 'self'` in
   the Content-Security-Policy, with no code that uploads audio anywhere.
3. **No copyrighted material in this repository**, or on the deployed site. Test
   fixtures are synthesised with ffmpeg, or carry a clear licence. A CI guard fails the build if
   audio, video or model weights are ever committed.
4. **Exports carry no audio.** What you share with a friend is a recipe: a fingerprint, timings and
   settings. Your friend plays their own copy of the song. Lyric text is excluded by default and
   including it is a labelled opt-in at export time.

Kara helps you sing the music you already own. It is not a way to acquire music.

## Getting started

Requires Node 24 or newer and pnpm 12.

```sh
pnpm install
pnpm run hooks:install   # commit-msg hook, see below
pnpm run dev             # http://localhost:5173
```

The opt-in duet helper is separate and needs Python 3.12; see
[tools/duet-helper/README.md](tools/duet-helper/README.md).

## Install the extension

There are two editions of the same karaoke extension (no Duet helper, no microphone practice
scoring). Each tagged release attaches both zips, built by CI with the separation weights inside.

- **GitHub, with YouTube built in.** Download `kara-stable.zip` from
  [Releases](https://github.com/lgf2111/kara/releases/latest), unzip it somewhere permanent, then
  `chrome://extensions` → Developer mode → **Load unpacked** → that folder. YouTube works straight
  away: the rule from the website's YouTube guide ships inside, and YouTube is granted at install.
  Built by `pnpm --filter @kara/extension build:stable`.
- **Chrome Web Store, without YouTube.** `kara-store.zip` is the store upload. It knows no site by
  itself; its users add the YouTube rule from the website's `/youtube/` page.
  Built by `pnpm --filter @kara/extension build:store`.

The GitHub edition is the one exception to rule 1 above: it ships a source rule rather than
waiting for one you write. The duet features are still in the source and are built by
`pnpm --filter @kara/extension build:unpacked` (the full edition), which is not released.

## Commands

| Command                  | What it does                                               |
| ------------------------ | ---------------------------------------------------------- |
| `pnpm run dev`           | Vite dev server for `apps/web`                             |
| `pnpm run build`         | Production build of every package that has one             |
| `pnpm run lint`          | ESLint over the workspace                                  |
| `pnpm run typecheck`     | `tsc --noEmit` per package, including the Node scripts     |
| `pnpm run test`          | Vitest, once                                               |
| `pnpm run check:media`   | Fails if the index tracks media, weights or anything big    |
| `pnpm run check:attribution` | Fails if commits or files name the tools behind them    |
| `pnpm run verify`        | All of the above, in CI order                              |
| `pnpm --filter @kara/extension build` | Unpacked extension shell; weights if `models/` is present |
| `pnpm --filter @kara/extension build:unpacked` | Extension with weights; fails if they are missing |
| `cd tools/duet-helper && python -m pytest` | Duet helper unit tests                    |
| `cd tools/duet-helper && python -m ruff check kara_duet tests` | Duet helper lint |
| `python tools/duet-helper/bridge.py` | Local duet bridge; see `tools/duet-helper/README.md` |

## Repository layout

```
apps/web          static site: Kara Studio and the extension install page, all processing in the browser
packages/ui       shared theme (Lilac Daylight, Graphite), shadcn recipes and components
apps/extension    Chrome extension: audio sources, separation, mixer, duet UI
tools/duet-helper native UNMIXX + calibrated voice map + local bridge
scripts           repo guards, run locally and in CI
docs/DESIGN.md    architecture, data model, recipe format, legal rationale
docs/browser-support.md  what runs in which browser, and the Safari workarounds
docs/deploy.md    how the site is deployed, and the extension artifact
.github/workflows CI: web/extension checks, guards, helper tests, packaged extension
.githooks         tracked git hooks
```

## Commits

Commits say what changed, not which tools were involved: no co-authorship trailers, no tool names,
in messages or in code. `pnpm run hooks:install` points `core.hooksPath` at `.githooks`, which
rejects such a message before it is written, and the `guards` job in CI checks the whole pull
request range.

Conventional commits, straight to `main`. Before pushing, run `pnpm run verify` and, if the duet
helper changed, its checks (`ruff` and `pytest` under `tools/duet-helper`). Leave `main` green.

## Licence

The source is MIT; see [LICENSE](LICENSE). The weights and libraries that ship inside a release
package carry their own terms — mostly MIT, plus the non-commercial UNMIXX checkpoint that the
optional duet helper fetches and never redistributes. [NOTICE](NOTICE) lists them one by one.
