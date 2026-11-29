// Kara rule for YouTube: finds the audio of the video you are watching and
// reports it to Kara. Paste it into Kara's "My own sources" with the pattern
//   https://www.youtube.com/*
// It runs only on those pages. It asks YouTube for the video once more, as
// the page itself, with a client that still returns plain audio addresses,
// and reports the loudest audio-only one. Live streams are skipped.

const CLIENT = {
  clientName: 'VISIONOS',
  clientVersion: '1.02',
  deviceMake: 'Apple',
  deviceModel: 'RealityDevice17,1',
  userAgent:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15',
  osName: 'visionOS',
  osVersion: '26.5.23O471',
};
const CLIENT_ID = '101';

function config(key) {
  const cfg = window.ytcfg;
  return cfg?.get?.(key) ?? cfg?.data_?.[key];
}

async function pageConfig() {
  for (let tries = 0; tries < 80; tries += 1) {
    if (typeof config('INNERTUBE_API_KEY') === 'string') {
      const client = config('INNERTUBE_CONTEXT')?.client ?? {};
      return {
        key: config('INNERTUBE_API_KEY'),
        visitorData: client.visitorData ?? config('VISITOR_DATA'),
        hl: client.hl ?? 'en',
        gl: client.gl ?? 'US',
      };
    }
    await new Promise((done) => setTimeout(done, 100));
  }
  return null;
}

function loudest(formats, wanted) {
  let best = null;
  for (const format of formats ?? []) {
    const ok =
      typeof format.url === 'string' &&
      format.url.startsWith('https://') &&
      typeof format.mimeType === 'string' &&
      wanted(format.mimeType);
    if (ok && (best === null || (format.bitrate ?? 0) > (best.bitrate ?? 0))) {
      best = format;
    }
  }
  return best;
}

// Says in the page's console why no audio was reported.
function why(reason) {
  console.warn(`Kara rule: no audio, ${reason}.`);
  return null;
}

async function find(videoId) {
  const cfg = await pageConfig();
  if (cfg === null) return why('the page settings never appeared');
  const visitor = typeof cfg.visitorData === 'string' && cfg.visitorData !== '' ? cfg.visitorData : undefined;
  const response = await fetch(`/youtubei/v1/player?key=${encodeURIComponent(cfg.key)}&prettyPrint=false`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      'X-YouTube-Client-Name': CLIENT_ID,
      'X-YouTube-Client-Version': CLIENT.clientVersion,
      ...(visitor ? { 'X-Goog-Visitor-Id': visitor } : {}),
    },
    body: JSON.stringify({
      context: { client: { ...CLIENT, hl: cfg.hl, gl: cfg.gl, ...(visitor ? { visitorData: visitor } : {}) } },
      videoId,
      contentCheckOk: true,
      racyCheckOk: true,
    }),
  });
  if (!response.ok) return why(`YouTube answered ${response.status}`);
  const player = await response.json();
  if (player.playabilityStatus?.status !== 'OK' || player.videoDetails?.videoId !== videoId) {
    return why(`YouTube said ${player.playabilityStatus?.status}: ${player.playabilityStatus?.reason ?? ''}`);
  }
  if (player.videoDetails.isLive === true) return why('live streams are skipped');
  const data = player.streamingData ?? {};
  const audio = (type) => type.startsWith('audio/');
  const best = loudest(data.adaptiveFormats, audio) ?? loudest(data.formats, audio);
  return best === null
    ? why('no audio address in the answer')
    : { url: best.url, mimeType: best.mimeType, contentLength: Number(best.contentLength), title: player.videoDetails.title };
}

let asked = null;

function check() {
  const videoId = new URL(location.href).searchParams.get('v');
  if (videoId === null || !/^[\w-]{11}$/.test(videoId) || videoId === asked) return;
  asked = videoId;
  find(videoId)
    .then((stream) => {
      if (stream !== null && asked === videoId) kara.report(stream);
    })
    .catch((error) => {
      why(String(error));
      asked = null;
    });
}

// The page changes video without reloading, so look again on each change.
document.addEventListener('yt-navigate-finish', check);
window.addEventListener('popstate', check);
check();
