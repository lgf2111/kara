# The browser extension: whole-track analysis and a vocal switch

A Chrome extension that takes the vocal out of a video's audio while the tab is playing, on the
machine it is playing on. Press Start karaoke in the page, or Start in the toolbar popup. The
extension reads the video's own audio stream once, separates the whole track into drums, bass,
other and vocals with the same htdemucs model the web app uses, and holds the four stems in memory
for as long as the session lasts. The video keeps playing normally the entire time.

The **Play the original track** switch goes live as soon as the separated audio has caught up with the playhead —
usually well before the whole track is finished — and the rest carries on being separated in the
background. The switch means:

- **Off** (where Start leaves it) mutes the video and plays the four stems mixed to the levels in
  the panel, in whatever key was asked for, with a mute and a solo switch on every stem. The
  default has every level at full and the vocal stem muted, so what sounds is karaoke; pressing M
  under the Vocals knob brings the separated vocal in over the backing, and moving drums, bass or
  other is the mixer.
- **On** plays the original track, the video's own sound, untouched.

The same switch is in the toolbar popup while a session is live. The code still calls the two
positions the `original` and `instrumental` modes.

The stems follow the video's own clock, so a pause holds and a resume carries on from the same
place. A seek behind the separated frontier works immediately; a seek ahead of it plays the video's
own sound until the frontier arrives, and then the stems take over. There is no delay between the
picture and the sound, because there is no delay: whatever is in hand is played at the video's
position.

## What it does

1. **Finds the audio.** The extension knows no site. On a page the person turned it on for, the
   audio comes from one of the routes they set up on the Audio source page: a helper program on
   their own computer (`GET /audio?u=<page>`, and `/stems` when it can separate too), a rule of
   their own that reports an address through `kara.report`, a file they choose or drop on the panel,
   or, only when they press for it, the plain address the page's video element is already playing.
2. **Fetches and decodes it.** The offscreen document reads that stream in bounded range requests —
   one long GET gets cut off partway, a megabyte at a time does not — and decodes it to stereo at
   the model's 44.1 kHz. The video carries on playing from the page's own copy while this happens.
   When the helper can separate, the offscreen document downloads its four stems instead and the
   model never runs.
3. **Separates the whole track.** The decoded audio is pushed to a dedicated worker running the same
   separation engine as the web app, window by window, until the last hop is done. Each finished
   block is handed to the player as it arrives.
4. **Holds the stems in the player.** The audio worklet allocates eight buffers the length of the
   song when the track is decoded — left and right for each of the four stems — and every separated
   block is copied into them. The frontier — the end of the separated audio — moves forward; the
   player can play anything behind it. The original-track switch goes live as soon as that frontier has passed the
   playhead, while the rest is still being separated. The player mixes the four stereo stems with
   one ramped gain each, so a slider changes the sound without asking the model for anything.
5. **Follows the video.** Four times a second, and on every media event, the content script says
   where the video is and whether it is moving. The player anchors the stems to that clock. A seek
   is the next report with a different number in it; a pause is the next report saying nothing is
   moving; an ad is a report saying the video's own sound is the honest one. A seek beyond the
   frontier is also a report saying the video's own sound is the honest one, until the frontier
   reaches it.

The download and separation take a while — roughly a minute or two for a four-minute song on a GPU,
several minutes on WASM — but they happen once, while the video plays normally. The switch goes live
before they finish: as soon as the frontier reaches the playhead. Nothing is delayed afterwards.

## What the person sees

A panel in the bottom left of the player, in the theme the popup's light/dark toggle chose (Lilac
Daylight or Graphite; with no choice saved, the system setting), whatever the page's own colours. A
press of the toggle repaints an open panel at once. It lives in a closed shadow root so that none of its styles and
none of the page's can reach each other. It hides when the player hides its own controls and comes
back when they do, except while the pointer is resting on it. It takes no keyboard shortcut away:
every key the page handled before, it still handles. The two it adds — `[` and `]` for the key —
are read only while the focus is already inside the panel, which a closed shadow root can answer
and nothing else can see. Pointer, key and wheel events on the panel itself are stopped there, so
turning a stem knob does not also pause the video, seek it or change its volume.

The panel is a small console, not a settings page: a header with the Kara wordmark and a status
badge, one lead switch, one row of four stem knobs, and a key stepper. The mute and solo switches
are about thirty-three by thirty-six pixels, the key buttons thirty-six, and the primary action
forty-eight, so the controls are easy to hit over a moving picture.

- **Start karaoke** while nothing is running. Once a session exists, **Stop** at the right of the
  header stops it, and the badge says **Live**, **Preparing**, **Stopped** or **Not available**.
  Starting needs no special gesture any more because there is no tab capture to grant: the stream
  is the one the page itself reported.
- **A bar, while it is getting ready**, with one line under it naming the stage and — once this
  machine has timed a window — about how long is left for the whole track, not for the first usable
  audio. While the controls are already live, a thin bar under the footer says *Rest of the song
  still separating · NN%*. *Getting ready* below says what the stages are and why there is no
  countdown.
- **No paused announcement.** A pause is visible in the video, so the panel keeps its controls and
  drops the status line rather than telling somebody a thing they can already see.
- **Play the original track**, the lead switch in a tinted row, with the hint *Hear the song as
  released*. Off, the default once a session starts, the video is muted and the stems are faded
  up, so the person sings along with the vocal out; on, the stems are faded out and the video is
  unmuted. The label and the switch agree: on is the song as released. The fade is thirty
  milliseconds on one gain. One switch rather than a two-option segmented bar: the two are one
  choice, not two destinations.
- **Four knobs in one row**, Vocals, Drums, Bass and Other, left to right, each with its name under
  it and its M and S under that. A knob is a slider to a screen reader (its value 0 to 100) and to
  the keyboard: the arrows move it one point, Page Up and Page Down ten, Home and End to the ends.
  With the pointer over it, the wheel or a trackpad turns it, about ten points a mouse notch, and
  the page neither scrolls nor hears the wheel; a vertical drag moves it too, 120 pixels for the
  whole range. Its filled arc is the level and the number inside reads it. In Studio, where there
  is room, the same four are long sliders, one row each, all on screen with nothing folded.
- **Vocals**, always called that, muted or not. While the original track is off it is the
  separated vocal, from 0 to 100 over the backing. It starts at 100 but muted, so the backing alone
  sounds; its readout says *off*, its dial dims, its spoken name is *Vocals: off*, its M button is
  named *Unmute vocals*, and its description (and tooltip) says the vocals are silent until M
  brings them back. Unmute it and the description says they play over the backing, and the M button
  is named *Mute vocals* again. With the original track on, it is an ordinary **Vocals** level and
  shows its level even while the separated stem is muted, because the video's own vocal is what
  plays.
- **Drums, bass, other**, each a level of its own, 0 to 100, and a Reset puts the desk back to
  full, unmuted and unsoloed. At
  full the three add back up to the instrumental the old single slider played, so nothing is
  louder than the recording. Pulling the bass down for a bass line, or the drums down to practise a
  fill, is a change of mix rather than a second separation.
- **M** and **S** for every stem, side by side under its knob (beside its slider in Studio). M mutes that stem exactly as if its
  slider were at zero, without losing where the slider was; S solos it, so the other stems go
  quiet while the switch is on. More than one stem can be soloed, and mute wins over solo. The
  slider keeps its position while a switch is on, so unmuting or unsoloing gives the balance back
  rather than a guess. A pressed M is filled destructive with a dark label; a pressed S is filled
  primary with the primary label, so the state reads at a glance and without colour alone. A
  muted stem's value reads *off* in the destructive colour and its dial or slider dims; while
  anything is soloed, the stems that are not soloed sit at sixty percent but still work.
- **Key**, a segmented minus, the words and plus — *Key +2*, *Key −3*, or *Original key* at nought
  — with a ghost **Original** that only appears when there is something to reset. Six semitones
  either way, in whole steps, and `[` and `]` do the same without the aiming. *Changing the key*
  below is what it costs and why it stops at six.
- **Save audio**, a full-width secondary button forty-eight pixels tall, with a download icon and
  the same left and right edges as every other control. A ghost **Reset** sits below it, aligned
  right. The header, the switch, the knobs, the key row and that footer never scroll away; in a
  short player the spacing tightens instead, and only an open Advanced drawer scrolls, so Stop and
  Save audio cannot disappear below the fold. While the rest
  of the song is still separating, the thin progress bar sits eight pixels under Reset.

The icons are inline SVG paths in the Lucide vocabulary ShadCN builds on, assembled with
`createElementNS`: the repository holds no binaries, and building elements rather than assigning
markup keeps the extension clear of the page's HTML sinks.

## The mixer

htdemucs returns four sources, and the extension keeps all four apart from the model to the
speaker. It used to add drums, bass and other together and call the result the instrumental,
because a vocal switch was the only control. A mixer needs the difference: turning the drums down
and turning the backing down are two different requests.

Each stem has a gain between nought and one, never a boost. At one, the four add back up to the
mixture the video played, because htdemucs applies no mask and the stems sum to its input. That
makes a mix safe by construction: no setting of the four can clip a source that did not already
clip. It is also why the default is the honest one — every slider at one, with only the vocal
muted; pressing M then adds back the part karaoke removed, at the level already chosen.

Mute and solo sit beside the gain rather than replacing it. Muting a stem sets its effective gain
to nought but leaves the slider where the person put it; soloing a stem silences the others while
it is on, and several stems can be soloed together. If both switches are pressed on one stem, mute
wins, which is what a hardware desk does and the only reading that cannot surprise anybody. The
panel reads the switches back from `aria-pressed`, the same state a screen reader sees.

The levels and switches are session-only, like the key in the panel: another song starts at the
default because a balance chosen for one song is not a decision about every song after it. The
whole mix travels as one message rather than separate patches, so a status report can never show
one balance while the player is playing another. The player resolves it to four effective gains
and ramps each over thirty milliseconds, so moving a slider or pressing M or S does not click.

The cost is memory: the player holds eight buffers rather than four. The sums are the easy part;
see *Limits* for what that comes to on a long track.

## Duet (beta)

The four-stem mixer removes the whole vocal. **Duet** is a second, opt-in pass
that splits the vocal stem into two voices so one singer can be muted instead of
both. It is not part of normal preparation and it never blocks it: the single
Vocals row stays live while the second pass runs.

The split is done by the native `tools/duet-helper` process, not by the browser.
The extension sends only the mono vocal stem to `127.0.0.1`, where the helper
runs UNMIXX and a voice map, and returns two 44.1 kHz WAVs. Nothing leaves the
machine. The helper is started separately:

```bash
cd tools/duet-helper
source .venv/bin/activate
python bridge.py
```

It prints a token. Paste the URL and token into the popup's **Duet helper**
section and press Save; the service worker reads them from
`chrome.storage.local` and hands them to the offscreen document with the
session (and again after a Save while it is running). The helper's setup and
CLI are in `tools/duet-helper/README.md`.

What the person sees:

- **Duet** on the Vocals row once normal preparation is complete. Pressing it
  starts the second pass and leaves the normal controls usable.
- **A second progress line** under the vocal row: *Splitting the two voices*,
  then *Mapping who sings when*. The percentage is the helper's real progress,
  and **Cancel** stops the job and returns to the single vocal.
- **Two voice rows** when it finishes: Voice 1 and Voice 2, each with a level,
  M and S, exactly like a stem. The backing rows and key control stay where they
  were. The two voices are mono, so they are added to both output channels.
- **Swap** exchanges which separated stream is called Voice 1. The row controls
  stay with the label.
- **Fix line** is the calibration: pause on a line where only one singer sings,
  press Fix line, then **This is Voice 1** or **This is Voice 2**. The helper
  uses that three-second line as an anchor, re-labels the map, re-renders from
  the saved streams, and the panel reloads the WAVs. The model is not run again.
- **Single vocal** returns to the ordinary one-vocal stem and the normal mixer.
- If the helper is missing, has the wrong token, or the song cannot be mapped,
  the error appears under the vocal row with a retry button. Karaoke itself is
  untouched.

The voice map is heuristic by necessity. Solo lines are rendered from the
untouched vocal stem; simultaneous lines use the separated streams; unison
lines are copied to both voices because they cannot be split. The helper reports
low-confidence seconds and the panel says so. A high male register and a low
female register can be acoustically close, which is why **Fix line** exists.

The engine keeps one extra mono copy of the vocal stem (about 52 MB for a
five-minute song) so the upload can be encoded when Duet is pressed. The helper
keeps the raw streams and a `map.json` under `~/.kara-duet/jobs` for a day, so a
calibration is a re-render rather than another five-minute model run.

The full run is roughly five to eight minutes on an M1 Mac with MPS, depending
on the song; a calibration is a few seconds. CPU-only is much slower. The
feature is deliberately opt-in for that reason.

## The popup

The action has a popup, and it is no longer the only place a session can start — the panel in the
page starts just as well, because no tab capture permission is involved. The popup stays because it
is the one window that exists even when the person is not on a video: it shows the state of the tab
it was opened over, the Start or Stop button, the remembered key, and the debug report.

It is a small React tree built from the shared shadcn components in `@kara/ui/react`, in the light
Lilac Daylight tokens. The decisions about what to say still live in `src/popup/popup-view.ts`,
where they are tested; `src/popup.ts` is the data layer for the tab, storage, settings and messages,
and `src/popup/App.tsx` only draws the snapshot it is given. The state comes out of
`chrome.storage.session`, where the service worker leaves the last status report as it routes it. A
popup cannot have been listening when a report went past, because it did not exist; so it reads the
last one and then follows `chrome.storage.onChanged`, which is a push. The bar moves four times a
second with nobody polling anything.

The header is the Kara mark and the page kind. Under it is one status block — a headline, a muted
line, and a bar while the song is getting ready — and one full-width primary action, **Start
karaoke**, **Stop**, or **Try again** after a failure. A live session also shows the **Play the
original track** switch, mirroring the one in the panel (off while singing along), and the line under the status says in plain words what the
vocal is doing (*The vocal is off. You hear the backing only.*). The settings rows use the same 48 px rhythm as the panel:

- **Key for the next song**, a small stepper. It is the remembered default and the running session
  at once: pressing it moves both. The panel's buttons move only the session, because nudging the
  key for one song is not a decision about every song after it.
- **Show advanced controls**, the setting that decides whether the advanced section exists at all.
- **Saved songs**, the stem cache's size, with **Clear** and an inline confirmation. Clearing is
  refused while a session runs so the popup never deletes the entry being written; scores and
  settings live in other stores and are untouched.
- **Open Kara Studio**, which opens `https://kara.leeguanfeng.com/` in a new tab. The extension's
  own `studio.html` is not linked from here any more. It still ships in the package and runs the
  same studio with the model inside the extension; it wears the same theme as the website, Lilac
  Daylight (Graphite when the system or the page's toggle asks for dark). The mixer follows the
  page's theme; the waveform's well stays Graphite.

The advanced section is the only place diagnostics live. It shows the cache's own detail line, then
**Diagnostics** in three tabs: Session (status, stage, progress, model pieces, coverage, ETA,
analysed time, length), Analysis (backend, windows, compute time, download, sample rate, backend
reason) and Audio (mode, key, levels, switches, playhead, separated frontier). **Copy debug report**
sits there too, so nothing raw is on screen until somebody asks for it and nothing is copied by
accident. An error promotes the copy button out of advanced, beside **Try again**; an unsupported
machine offers the Studio link instead, never a retry that cannot work. The panel over the video has
no developer controls at all: it is a player, and the popup is the window.

The full edition also carries the beta sections under a **Beta** separator inside advanced: the
microphone permission, the duet helper connection and the local score history. The stable edition
compiles the whole group out, so its popup contains none of those nodes or their words.

## Changing the key

Six semitones either way, in whole steps, applied last of all: after the four stems are mixed and
before the output, so every stem comes out in the same key. The shift is a dedicated
**Signalsmith Stretch** worklet (MIT, WASM) after the player, not the simple phase vocoder
this used to carry. Its whole job is pitch and time shifting, it handles transients far better than
a bin-by-bin vocoder, and it is the difference between a key change that sounds like the song and
one that sounds like it is underwater. The video's own sound is not put through it: `original` means
the recording as it is.

The key belongs to the session rather than to the video: a seek, a pause, an ad or another video
leaves it exactly where the person put it, because none of those is a decision about their voice.
Only another press moves it, and the popup's copy is also remembered in `chrome.storage.sync`, so
the next song starts where the last one did.

**The latency is paid in the anchor only when the key is shifted.** At the original key the stems
bypass the shifter and the player reads the video's own position, so there is no delay and no
vocoder in a path with nothing to shift. Pressing a key fades the dry path out, inserts the
shifter, and fades it back in once its buffer holds the re-aimed audio. Signalsmith reports its own
delay — 120 ms at the default block size — and while it is in, the player reads the stems that far
ahead in output time, which is the playback rate's worth of source frames, so the sample the video
is showing is the sample the shifter is about to emit. The head is the video position plus the
shifter's latency, and every number the worklet reasons about — where an anchor lands, where a jump
lands, where the report says it is playing — is converted back to video time by subtracting it. The
cost is that the shifter holds 120 ms of audio: a seek, a pause or a rate change can leave that
much of the previous position or tempo in its buffer. It is the trade for the quality, and it is
why the block size is left at the library's default rather than shortened.

Six semitones is a product choice, not the library's limit: the control is for singing along, and a
key change past half an octave stops being useful long before the arithmetic stops working.

## Getting ready

Three things happen between pressing Start and the whole track being ready, and each owns a slice
of the bar:

| Stage | What it is waiting for | The bar |
| --- | --- | --- |
| Reading the audio | the stream fetched and decoded | 0% to 10% |
| Loading the model | twenty-one graph pieces fetched and compiled | 10% to 50% |
| Taking the vocal out | the whole track, window by window | 50% to 100% |

The switch does not wait for the third stage to finish. As soon as the frontier of finished blocks
passes the playhead, the report says `covered` and the controls appear; the bar continues for the
rest of the track.

The download is a ratio of bytes when the stream reported a length and a creep when it did not. The
model load is a ratio of pieces, which the runner reports. Separating is a ratio of windows: the
plan is known exactly before the first one runs, so the bar has a real total for the stage that
takes the longest. The fraction never goes backwards, because every input is a measurement and a
bar that retreats reads as a fault.

**The only estimate is the separating one.** Once this machine has timed a window, the remaining
windows times the median window cost is an honest *about how long is left*. Before the plan is
known there is no seconds figure at all: a countdown that is wrong is worse than no countdown,
which is what the old design proved.

The engine reports `{stage, fraction, pieces, aboutSeconds, covered}` in its status report as it
goes, so the panel and the popup draw the same bar from the same number and neither extrapolates
anything.

There is no "when ready" setting any more. Nothing has to give when the audio arrives, because the
video has been playing normally all along: the stems simply take over when the switch is turned on.

## How the stems follow the video

The page is the only thing that knows where the video is, so it says so — four times a second and
on every media event. A sample carries the wall instant it was taken, the video's `currentTime`,
whether it is playing, its rate, and whether an ad is on screen.

The offscreen document projects that sample to the instant it arrives and sends it to the player as
an anchor. The player's head becomes the anchored position, and between anchors it advances by the
video's rate. The audio clock and the video clock drift against each other by parts per million;
four anchors a second correct that without anybody hearing it.

- **A seek behind the frontier** moves the anchor by more than a few frames. The player fades out
  over ten milliseconds, lands the head at the new position, and fades back in. No reset, no
  re-priming, no waiting: that part of the track is already in hand.
- **A seek ahead of the frontier** is the video's own sound until the separated audio reaches the
  new position. The player is told not to play rather than fed zeros, and the next report after the
  frontier arrives anchors it there. The bar keeps moving; nothing is silent.
- **A correction of a few frames** is stepped without a fade, because a few frames is a tenth of a
  millisecond and fading over it would only make it louder.
- **A pause** is the report saying the video is not moving. The player mutes over twenty
  milliseconds and holds the head where it is. A resume anchors again and carries on from there:
  nothing is thrown away.
- **An ad** is the report saying the video's own sound is the honest one. The stems go quiet, the
  video is unmuted for its duration, and when the ad ends the next anchor lands at the post-ad
  position — a jump, faded like any other. There is no second preparation, which the old design
  could not avoid.
- **A rate change** is a tempo change, not a key change. The player reads the stems at the
  video's `playbackRate`, so it advances by that many source frames per output frame, and the
  Signalsmith shifter after it applies `-12 * log2(rate)` semitones on top of the chosen key. That
  cancels the transposition reading faster (or slower) would otherwise cause, so 0.5×, 0.75×,
  1.25× and 1.5× all keep the recording's pitch. The read-ahead the shifter needs is output time,
  so the head carries `rate` times as many source frames; a rate change takes the same ten
  millisecond fade as a seek because the shifter's buffered read-ahead belongs to the old tempo.
  Players commonly run from 0.25× to 2×, which is the range the player follows. Outside it the
  video's own pitch-preserved sound is the honest one, and the next supported anchor lands where
  the video is.
- **The end of the video** switches the mode back to original, so the end screen is not met in
  silence.

## The readiness band

The bottom of the player carries a two-pixel Lilac line from the start of the song to the end of
the separated audio, with a small marker at that frontier. It is drawn from `analyzedSeconds`, which
is the same prefix the player is allowed to play, so it answers the question the wait creates:
whether a particular point can be clicked and heard as karaoke yet. The overlay is passive —
`pointer-events: none` sends every click, drag and hover through to the page's own controls — so it
is information, not a second transport. It disappears when the frontier reaches the end. Sites
draw their seek bars in their own markup, so the line sits on the player element itself, and the
next status report reattaches it if the page tears it out.

The content script's half of the switch is the video's mute. It mutes the video exactly while the
stems are the sound being heard — instrumental mode, actually playing, at a speed the player can
follow, no ad, and the stems have reached the playhead — and undoes only a mute it applied itself.
A person who muted the video by hand stays muted when the original track is switched on; a person who
unmutes it by hand while the stems are playing has asked for the video's own sound, so the session
moves to original rather than muting them again.

## Where the audio comes from

**Audio the person points Kara at, and nothing else.** The extension ships knowing no site and no
way to get anyone's audio. The person chooses, on the Audio source page that opens on install:

- **Local helper** (recommended). A program they run on their own computer answers `GET /health`
  and `GET /audio?u=<page address>`, and may answer `GET /stems` with the four separated stems.
  Only a loopback address is accepted (`localhost`, `127.0.0.1`, `[::1]`), and the host permission
  for it is optional, asked for when they save. With stems from the helper the browser only
  downloads and plays; without, it separates the helper's audio itself.
- **My own sources.** Rules they write or paste: a name, Chrome match patterns, and code that runs
  through `chrome.userScripts` in the page's main world, only on matching pages, and calls
  `kara.report({ url, mimeType?, contentLength?, title? })`. The `userScripts` permission is
  optional and asked for on the first save; Chrome also needs its own user-scripts toggle, which the
  page detects and explains. The code is the person's own: Kara ships none and fetches none.
- **A file**, chosen or dropped on the panel. Each page remembers the file's hash, and a file whose
  length is more than about two seconds off the video's says so before it is used.
- **The page's own audio**, only after the person presses for it, when the video element plays a
  plain address.

Whatever the route, the audio is fetched to the device, separated locally and played back from
there. Nothing is uploaded and nothing is redistributed.

Kara asks for no site up front. "Show Kara on this site" in the popup asks for that one origin and
registers the content script there; a reported audio address on another host asks once, from the
panel, for that host's domain. The content security policy names no third-party script origin, and
everything loaded at runtime — the model's twenty-one graph pieces, the ONNX runtime's wasm, the
audio worklet and the separation worker — is read from the packed extension through
`chrome.runtime.getURL`.

## How it is put together

Seven parts, in the contexts Manifest V3 gives them.

| Where | File | What it owns |
| --- | --- | --- |
| Page world | the person's rules, through `chrome.userScripts` | Reporting an audio address with `kara.report` |
| Extension page | `onboarding.html`, `src/onboarding/` | The Audio source page: the helper, the rules, a host grant |
| Popup | `popup.html`, `src/popup.ts`, `src/popup/App.tsx` | The state, the start and stop, the remembered key, the debug report |
| Service worker | `src/background.ts` | The tab, the offscreen document's existence, the reported streams by page, the site grants, routing |
| Offscreen document | `src/offscreen.ts`, `src/offscreen/engine.ts` | The `AudioContext`, the fetch, the decode, the pitch shifter, and every block on to the player |
| Dedicated worker | `src/separation/separator.worker.ts` | The model, window by window |
| Audio worklet | `src/worklets/stem-player.worklet.ts` | Playing the whole track at the video's clock, through the key shifter when shifted |
| Content script | `src/content.ts` | The wiring: the panel, the mute, the media reports |

The pure files either side of them are where the arguing happens, and they are the ones with
tests: `audio/progress.ts` for the bar, `audio/status.ts` for the states and what moves between
them, `audio/media-time.ts` for projecting a report to now, `audio/mix-gain.ts` for every gain and
its ramp, `audio/stems.ts` for the four levels, their mute and solo switches, and their order,
`audio/key.ts` for the range of the key and the words it wears, `content/video-mute.ts` for when
the video steps aside, `content/panel-view.ts` and `popup/popup-view.ts` for the words, and
`settings.ts` for the shape of the setting.

The key shifter is not copied either: `signalsmith-stretch` is an MIT-licensed WASM worklet, packed
as `signalsmith-stretch.js` and loaded by the offscreen document as a static file, because an
extension page cannot load the Blob the package would otherwise build. It sits after the player,
reports its own latency so the player can read ahead by exactly that much, and is told the key as
one scheduled change. The extension's own player worklet stays a single self-contained file, so
nothing it pulls in survives as an `import` in the file `addModule` is handed.

The content script reads the page through one small file, `src/content/page.ts`: the biggest
video on the page, its parent as the player, the document's title, and the plain address the video
is playing, if it has one. Every question fails to null rather than throwing. The audio half reads
none of it, because media events are a web platform contract rather than any one site's.

A rule runs in the page's world, which has no Chrome API, so `kara.report` speaks through
`window.postMessage`. The content script treats what comes back with the same suspicion as anything
else the page says, and the service worker checks it again before keeping it. That is the whole
bridge: an address for the audio, no audio crossing it. A reported stream is filed under its tab and
its page address, so a late report for the previous video cannot make a start separate the wrong
song.

Starting is a `request-start` to the service worker, which owns the tab and the offscreen document.
The service worker answers with words when it has no audio for the page — no helper, no rule
report, no file — rather than guessing, and the panel offers the way out. A session belongs to one
video: navigating the tab, or the page swapping in another video, ends it, because a different song needs a different
separation.

The service worker has no `AudioContext`, no `fetch` of media it can keep alive, and no promise of
being alive in a second's time, so the audio lives in an offscreen document instead. It is created
with the `WORKERS` reason rather than `AUDIO_PLAYBACK` on purpose: Chrome closes an
`AUDIO_PLAYBACK` document after thirty seconds without sound, and preparing is minutes of silence
while the video is still the thing being heard. `WORKERS` has no lifetime limit, and the document
does own the separation worker as well as the audio context. Which tab is running, and the last
report about it, are kept in `chrome.storage.session` rather than in variables, because the service
worker is killed whenever Chrome feels like it, including while the audio is still playing.

Routing is asymmetric and worth knowing before looking for the other half. A `chrome.runtime`
message from a content script already reaches every extension context, the offscreen document
included, so a command travelling towards the audio needs no relay: every message is wrapped in an
envelope naming who it is for, and that is what stops the wrong context acting on it. A report
travelling back does need the relay, because reaching a tab means `chrome.tabs.sendMessage`, and
only the service worker has `chrome.tabs`.

Nothing of the separation engine is copied. `apps/extension/src/separation/engine.ts` imports
`apps/web/src/separation` across the workspace by relative path: the windowing, the crossfade, the
tiling guarantee, the float32 island patch WebGPU needs and the backend policy are all the tested
code the web app runs on a file. What the extension adds is a fetch at one end and a whole-track
player at the other.

## Why the whole track

The old design separated live, in real time, because `chrome.tabCapture` could only hear the tab as
it played. A live separator can only finalise a window once the next one has been run, so the
frontier of finished audio trails the present by a window, and the player has to hold that much
back. That is where the sixteen to eighteen seconds came from, and no amount of buffering made it
go away.

Reading the stream removes the constraint: the whole file exists before the first window runs.
`streaming.ts` still works in windows — the model's window is the model's window — but nothing is
due at any particular moment, so the engine can run the track from beginning to end and hand each
block over as it is finalised. The player plays behind the frontier and does not wait for the last
block. The cost is paid once, up front, behind a progress bar, instead of forever as a delay. It
also means the WASM backend is usable: at about 1.2× realtime it would have fallen behind a live
stream, but a file can be separated slowly — and when it cannot stay ahead of the playhead, the
video's own sound carries the session until it does, or until the whole track is ready.

The price is memory. A Float32 channel at 44.1 kHz is about 10.6 MB a minute, so the eight channels
that make up four stereo stems are about 85 MB a minute — around 340 MB for a four-minute song,
held by the worklet. The decoded stereo track is held in the offscreen document until it has been
pushed to the worker. It is session-first on purpose: the stems live in the worklet until it stops,
and nothing is written to disk. Reloading the page or navigating starts again.

## Build and load it

Weights first, once. They are gitignored and never committed:

```sh
node scripts/spike/models.mjs fetch htdemucs-web
```

Then build an unpacked extension that carries its own weights and runtime:

```sh
pnpm --filter @kara/extension run build:unpacked
```

Load `apps/extension/dist` at `chrome://extensions` with developer mode on, set up an audio
source on the page that opens, open a video, press Show Kara on this site in the popup, and press
Start. The badge says `...` while preparing, `♪` when
the original-track switch is live and `||` while the video is paused.

`pnpm --filter @kara/extension run build` is the same thing with the weights optional, which is
what CI runs: it has no `models/` directory and no business failing over it. A dist built that way
bundles and loads but cannot separate anything. Add `--localhost` to either to make the extension
match `http://localhost/*` as well, which is only useful for pointing it at the debug page.

The build is three vite builds into one `dist/`, because an extension's pieces are not all the
same kind of file: pages — the offscreen document, the popup, the Audio source page, the studio and
the debug page — and the service worker as ES modules, the player worklet as a single
self-contained file, and the content script as a classic IIFE.
`apps/extension/vite.config.ts` has the detail, and `scripts/build-extension.mjs` runs them and
then copies in the weights, the runtime and the Signalsmith pitch-shift worklet.

## The debug harness

The extension needs a browser profile with an unpacked extension in it, a video page, and an audio
source, none of which a test can have. But none of that is the part that can be wrong. The parts
that can be wrong are whether the whole track is read, separated and played where the video is —
and those only need a video and a file.

So `apps/extension/test/page.html` plays a local fixture in a `<video>`, hands the same fixture's
audio to the same `startEngine` the offscreen document calls, and reports the video's clock the way
the content script does. The fixture keeps playing while the engine reads, decodes and separates
the same track; once it is ready, switching the mode to `instrumental` mutes the video and the
stems play at its clock position.

```sh
node scripts/spike/make-fixtures.mjs                        # fixtures/generated, gitignored
pnpm --filter @kara/extension run build:unpacked
pnpm --filter @kara/extension run preview                    # http://localhost:5276
```

Then open `http://localhost:5276/test/page.html` and press Start, or drive
`/test/page.html?autoplay=1` in Playwright with `--autoplay-policy=no-user-gesture-required`.

- `__karaDebug.progress()` gives every fraction the bar has been at, whether it ever went
  backwards, the highest it reached and whether it got to `ready`.
- `__karaDebug.mediaSeconds()` is where the stems are playing. While the original track is off it should sit
  on the fixture's own clock, and a seek should move it to the new place rather than starting
  anything over.
- `__karaDebug.status()` and `.metrics()` are the engine's own reports; `.failure()` is what went
  wrong, if anything. `status().covered` is whether the separated audio has reached the playhead,
  which can be true while `status().status` is still `preparing`. `status().analyzedSeconds` is the
  end of the ready prefix, which is what the Lilac line along the player draws.
  `__karaDebug.pipeline()` adds the backend, its reason and the model's window count.
- `__karaDebug.setMode()`, `.setMix()`, `.setStem(stem, level)`, `.setMute(stem, muted)`,
  `.setSolo(stem, soloed)` and `.setTranspose()` move the controls without the panel.
  `.setGuide(level)` is the old name for the vocal stem and still works.
- `__karaDebug.dominantHz()` reads the loudest frequency coming out of the player off an
  `AnalyserNode` on its output, and `__karaDebug.peakHz(hz, spread)` reads the loudest within
  `spread` hertz of a known partial. The fixture is three partials of 110 Hz, and a pitch shifter
  moves every partial by the same ratio but not by the same amount, so the loudest one can change
  places after a shift. Looking where a chosen partial should have gone is the measurement that
  means something; the loudest bin is only a rough look.
- `__karaDebug.seek()`, `.pause()` and `.play()` drive the fixture, for testing what each does to
  the stems at once. `.setRate(rate)` changes the video's speed the way a player's speed menu does, and
  `.rate()` and `.muted()` read back the speed and the page's mute decision.
- `__karaDebug.start()` and `.stop()` are the page's own buttons.

Which are the Playwright assertions for the things this design changed:

```js
// The bar only ever goes forwards, and it gets there.
const run = await page.evaluate(() => window.__karaDebug.progress());
expect(run.monotonic).toBe(true);
expect(run.max).toBeGreaterThan(0.99);
expect(run.ready).toBe(true);

// The switch, a seek and a pause are all the same clock.
await page.evaluate(() => window.__karaDebug.setMode('instrumental'));
await page.waitForTimeout(1000);
expect(await page.evaluate(() => window.__karaDebug.mediaSeconds())).toBeCloseTo(
  await page.evaluate(() => document.querySelector('#video').currentTime),
  0,
);
await page.evaluate(() => window.__karaDebug.seek(90));
await page.waitForTimeout(1000);
expect(await page.evaluate(() => window.__karaDebug.mediaSeconds())).toBeCloseTo(90, 0);

// And the key moves the pitch by the ratio it claims.
const ratio = 2 ** (5 / 12);
const low = await page.evaluate(() => window.__karaDebug.peakHz(220, 20));
await page.evaluate(() => window.__karaDebug.setTranspose(5));
await page.waitForTimeout(1000);
const high = await page.evaluate(
  (wanted) => window.__karaDebug.peakHz(wanted, 25),
  220 * ratio,
);
expect(high / low).toBeCloseTo(ratio, 2);

// A speed change keeps the stems, the mute and the clock together.
await page.evaluate(() => window.__karaDebug.setRate(1.5));
await page.waitForTimeout(1000);
expect(await page.evaluate(() => window.__karaDebug.muted())).toBe(true);
expect(await page.evaluate(() => window.__karaDebug.mediaSeconds())).toBeCloseTo(
  await page.evaluate(() => document.querySelector('#video').currentTime),
  0,
);
await page.evaluate(() => window.__karaDebug.setRate(1));
```

The fixtures are synthesised: tones and pink noise for the audio. They are the only media this
repository ever sees, and they are gitignored.

## Limits

- **The wait to full quality is real, though the wait to first use is shorter.** The whole track has
  to be fetched, decoded and separated before every timestamp is playable. A four-minute song is
  roughly a minute or two on WebGPU and several minutes on WASM, plus the model load. The controls
  appear as soon as the frontier reaches the playhead — often within tens of seconds — but a seek
  ahead of the frontier is the video's own sound until it gets there. The bar is honest about the
  whole track.
- **Memory grows with the song.** The player holds eight Float32 channels — four stereo stems —
  which is about 340 MB for four minutes, doubling the old vocal-and-instrumental pair. The decoded
  track is held as well while it is being pushed. It is session-only; reloading the page starts
  again. There is no disk cache to come back to. The mixer is why: keeping the three backing
  sources apart is what makes a per-stem level possible, and the sum could not be decomposed again
  without another separation.
- **WebGPU is much faster; WASM is the fallback.** There is no refusal any more, because a file can
  be separated slowly. The backend policy trusts WebGPU where the adapter has `shader-f16` and falls
  back to WASM everywhere else; on WASM the frontier may never catch the playhead, so the switch can
  wait for the whole track. The popup's debug report says which backend ran and what a window cost.
- **The audio source is the person's.** A rule depends on the site it was written for and stops
  finding audio when that site changes; the helper depends on whatever program it runs. Kara says
  it has no audio for the page rather than guessing, and offers a file instead. Stream addresses
  also expire: a page left open for hours may need a reload before it can be read.
- **Any site's markup is not a contract.** The biggest video and its parent are a guess that holds
  on most players. When it does not, the panel is what is lost.
- **One tab at a time.** The model only fits on the GPU once, so starting a second session stops
  the first.
- **The key shifter is high quality, but it holds 120 ms of audio while it is in use.** Signalsmith
  Stretch is built for this rather than being a hand-rolled phase vocoder, so the old smearing and
  hollowness are gone. The delay is reported by the node and paid in the anchor, so steady playback
  stays in sync; the cost is that a seek, a pause or a rate change can leave up to 120 ms of the
  previous position or tempo in its buffer. The original key bypasses it entirely, so the cost is
  only paid while a key is shifted.
  Six semitones either way is a product choice, not the library's limit — the control is for
  singing along, and a key change past half an octave stops being useful long before the arithmetic
  stops working.
- **`original` is the recording, warts and all.** The key and the mixer apply to the stems, not to
  the video's own sound. That is what the word means, but it is worth knowing before reporting
  that the key control did nothing: it did nothing because there was no separation playing.
- **No icons in the toolbar.** The action uses Chrome's default, because the repository holds no
  binaries. The panel's own icons are inline SVG.
