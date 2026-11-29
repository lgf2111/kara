# Deploying to Cloudflare Pages

The site is static and self-contained: weights, the ONNX runtime and the OCR assets are all served from its own origin, so the Content-Security-Policy needs no exceptions.

## How it ships

Deploys are automatic. The Cloudflare Pages project is connected to the git repository, so every push to `main` publishes the site; nobody runs a deploy by hand. Nothing in `.github/workflows` deploys it: `ci.yml` only checks the code and packages the extension, and `publish-stable.yml` and `release.yml` publish the extension's download. The Pages build command and output directory are set in the Cloudflare dashboard, and no file in this repo records them.

To build the same bundle locally, for instance to test the site from a build:

```sh
pnpm --filter ./apps/web build
node scripts/prepare-deploy.mjs
```

`prepare-deploy.mjs` copies into `apps/web/dist` the htdemucs weights (`/weights/htdemucs-web/`), the lyrics weights when present (English `/weights/lyrics-align/`, Mandarin `/weights/lyrics-zh/`) and the ONNX runtime (`/spike-ort/`). It needs `models/htdemucs-web` locally (it is gitignored).

Pages refuses any asset over 25 MiB. The runtime's wasm is 27 MiB, so it ships gzipped (`ort-wasm-simd-threaded.asyncify.wasm.gz`) and the separation worker unzips it before handing the bytes to the runtime. The script fails if any file is still over the limit.

Headers (cross-origin isolation, CSP) come from `apps/web/public/_headers`.

## The pages

`/` is Kara Studio on the web (`/studio/` redirects to it): pick a file, separate it on the device, set the levels and the key, play it, save the backing as a WAV. It is the extension's studio (`apps/extension/src/studio/`) and the extension's engine, started with the website's answers to what differs: `apps/extension/src/studio/web.ts` is the engine entry, and `apps/web/src/main.tsx` renders the engine's markup into `apps/web/index.html` before that module loads.

`/extension/` is the install guide: what the browser needs, the download, loading the unpacked folder, and how to use the panel. It shares the nav and the download link with the studio (`apps/web/src/install.tsx`, `apps/web/src/InstallPage.tsx`, `apps/web/extension/index.html`). Both pages are React shells whose `theme-color` comes from `packages/ui/src/theme.css` at build time.

- **The model is fetched once.** `apps/web/src/studio/weights.ts` downloads the 21 pieces (about 126 MB) into Cache Storage with byte progress, and the separation worker reads them from there. The deploy writes `weights/htdemucs-web/sizes.json` so the size can be said before the first byte moves (a static host answers HEAD without a length).
- **The lyrics model is fetched only when asked for.** Kara Studio's Lyrics card lines pasted lyrics up with the separated vocal. **Align lyrics** downloads the lyrics model (`/weights/lyrics-align/`, four pieces, 66.5 MB) into the same Cache Storage, saying its size first from that folder's `sizes.json`; the lyrics worker (`apps/web/src/lyrics/lyrics.worker.ts`) runs it on WebGPU or WASM. **Rough timing** needs no download. `node scripts/spike/models.mjs lyrics` fetches the pinned file into `models/lyrics-align` and cuts it into pieces; `prepare-deploy.mjs` copies it when it is there and warns when it is not, in which case the site offers rough timing only. Chinese lyrics (mostly Chinese characters, traditional or simplified) use a second model, `/weights/lyrics-zh/` (four pieces, 65.5 MB), fetched the same way and only for such lyrics: a wav2vec2 that hears about 4,200 characters, fine-tuned on AISHELL-1 (`kehanlu/mandarin-wav2vec2-aishell1`, pinned by revision and by the hash of each file). That repository publishes PyTorch weights only, so the same `models.mjs lyrics` run converts them (`scripts/spike/convert-mandarin.py`, 4-bit weights, run with pinned tools through `uv`) and writes the model's characters into the manifest; the converted file is not byte-pinned, the manifest carries its hash for the worker to check. The repository declares no licence; the site's owner decided to serve it anyway, so a deploy that has the folder serves it, and without it, Chinese lyrics get rough timing and the card says the Mandarin model is not on this site. Each Chinese line comes back with a time for every character, which is what makes a line fill character by character. A song's timed lyrics live in its note in `kara.studio.songs`, so removing the song or **Clear all** removes them too; they are never sent anywhere.
- **Songs are kept on the visitor's device.** `studio/history.ts` puts the separated stems in the extension's own stem cache (`apps/extension/src/cache/`: OPFS, Opus, the same code and format), on this site's origin, keyed by a SHA-256 of the file's bytes, so the same song opens again without separating whatever it is called. The **Your songs** list under the drop zone (`apps/web/src/components/SongHistory.tsx`) shows each song's name, length, size on disk and when it was added, opens one without separating, and removes one or all. It keeps the last 20 songs, up to 500 MB, and drops the oldest first. A small note per song (the full file name and the waveform's peaks) is kept in `localStorage` under `kara.studio.songs`. The picked file itself is never written anywhere and nothing is uploaded.
- **The memory fallback.** A browser that cannot write OPFS from the page, or has no Opus encoder, gets `studio/memory-cache.ts` instead: the one song's stems, as 16-bit samples, in the tab's memory for the export, and the list says plainly that nothing is saved.
- **The worklets** (`stem-player.js`, `signalsmith-stretch.js`) are built by `prepare-deploy.mjs` into the site root, so test the page from a build (`vite build`, `prepare-deploy.mjs`, `vite preview`), not from `vite dev`.
- **CSP.** `connect-src` carries `blob:` so the page can read back the file the person picked; it is this tab's memory, not a network.

`kara.leeguanfeng.com` is a Pages custom domain on this project. `leeguanfeng.com` is served by Namecheap's DNS, not Cloudflare's, so the record is made there: `CNAME kara -> kara-5v7.pages.dev`.

## The extension artifact

The Chrome extension is built separately. The CI `package-extension` job runs on every push to
`main` (and on manual dispatch), fetches the htdemucs weights, builds the unpacked extension, and
uploads `kara-extension.zip` as an artifact.

To build the same thing locally:

```sh
node scripts/spike/models.mjs fetch htdemucs-web
pnpm --filter @kara/extension build:unpacked
cd apps/extension/dist && zip -r ../../../kara-extension.zip .
```

Load `apps/extension/dist` as an unpacked extension, or unzip the artifact and load the folder.
`pnpm --filter @kara/extension build` without weights is useful for checking the shell, but it
cannot separate audio.

## The stable download

The website's button points at `https://github.com/lgf2111/kara/releases/latest/download/kara-stable.zip`. The code and the releases both live in the public `lgf2111/kara` repo; the workflows publish to the repo they run in.

**Every green push to `main` refreshes the download.** When `ci` finishes successfully on a push to `main`, `publish-stable.yml` builds the stable edition from that exact commit and publishes it to `lgf2111/kara` as the release tagged `stable`, named "Kara for Chrome (latest build)". The previous zip is replaced. The release notes name the source commit and its date. It is marked as the latest release every time, so `releases/latest/download/kara-stable.zip` always resolves to it, even after a version tag has been made. A red `ci`, a pull request, a manual `ci` run, or a fork never publishes. If two pushes land close together, the older publish is cancelled and the newer one wins.

**A tag makes a named version.** Pushing a `v*` tag (for example `v0.1.4-stable`) runs `release.yml`, which builds the same zip and attaches it to a release with that tag in `lgf2111/kara`, for people who want to pin a version. It can also be started by hand with a tag. Right after a tag release, that release is the latest until the next push to `main` refreshes `stable`; both carry the same `kara-stable.zip`.

`build-stable.yml` is the shared build both of them call: it fetches the weights, runs `pnpm --filter @kara/extension build:stable`, and zips `apps/extension/dist` with `INSTALL.txt`, `NOTICE` and `LICENSE` and without the debug page. It holds no secret. Publishing uses the workflow's own `GITHUB_TOKEN`: only the publish job gets `contents: write`, and no other secret is needed. In the repo's Settings → Actions → General, Workflow permissions may stay read-only, since the job asks for write itself. The extension's manifest version is not changed per build.

`scripts/lib/release-workflows.test.mjs` checks that the triggers, the permissions and the asset name stay as described here.

## Moving the site to the public repo

The Pages project was connected to the private `kara-source` repo, which is archived. To point it at `lgf2111/kara`, by hand in the Cloudflare dashboard:

1. Write down the current settings first: Workers & Pages → the `kara` project → Settings → Build: build command, output directory, root directory, and any environment variables (Node version included).
2. Settings → Build → Git repository → **Manage**. If the dashboard offers to change the repository, choose `lgf2111/kara`, branch `main`. If it does not, disconnect the repository, then connect `lgf2111/kara` with the same production branch.
3. If the Cloudflare GitHub app does not list `lgf2111/kara`, add the repo to the app's access in GitHub → Settings → Applications → Cloudflare Workers and Pages → Configure.
4. If the dashboard only allows a new project: create one from `lgf2111/kara` with the settings from step 1, move the `kara.leeguanfeng.com` custom domain to it, and change the Namecheap record `CNAME kara` to the new `*.pages.dev` name.
5. Push to `main` (or retry the latest deployment) and check that the site loads, `/extension/` and `/youtube/` included, and that the download button fetches `kara-stable.zip`.


To make the same zip locally:

```sh
node scripts/spike/models.mjs fetch htdemucs-web
pnpm --filter @kara/extension build:stable
cd apps/extension/dist && rm -rf test
cp ../../../docs/install.txt INSTALL.txt && cp ../../../NOTICE ../../../LICENSE .
zip -qr ../../../kara-stable.zip .
```
