// Fetches the GTA V site through the freewisp.org Wisp relay. A service
// worker cannot open a WebSocket, so the /gta/ page runs libcurl's Wisp
// transport in this dedicated worker and relays the service worker's /b/ and
// /data/ requests through it.
import { libcurl } from '/libs/libcurl/libcurl.mjs';

const WISP_URL = 'wss://wisp.freewisp.org/';

let ready = null;
let session = null;

function setup() {
  if (ready) return ready;
  ready = (async () => {
    await new Promise((resolve, reject) => {
      libcurl.onload = () => resolve();
      libcurl.load_wasm('/libs/libcurl/libcurl.wasm').catch(reject);
    });
    libcurl.set_websocket(WISP_URL);
    session = new libcurl.HTTPSession();
  })().catch((e) => {
    ready = null;
    throw e;
  });
  return ready;
}

self.onmessage = async (event) => {
  const msg = event.data || {};
  if (msg.type !== 'fetch') return;
  const { id } = msg;
  try {
    await setup();
    const headers = {};
    if (msg.headers && typeof msg.headers === 'object') {
      for (const [name, value] of Object.entries(msg.headers)) {
        if (typeof value === 'string' && value) headers[name] = value;
      }
    }
    // Keep the body and Content-Length the same; the service worker relays
    // the bytes as-is.
    if (!Object.keys(headers).some((name) => name.toLowerCase() === 'accept-encoding')) {
      headers['accept-encoding'] = 'identity';
    }
    const options = {
      method: msg.method || 'GET',
      headers,
    };
    if (msg.body) options.body = msg.body;
    const response = await session.fetch(msg.url, options);
    const body = await response.arrayBuffer();
    self.postMessage(
      {
        id,
        ok: true,
        status: response.status,
        statusText: response.statusText,
        headers: response.raw_headers || [],
        body,
      },
      [body],
    );
  } catch (e) {
    self.postMessage({
      id,
      ok: false,
      error: e && e.stack ? String(e.stack) : String(e),
    });
  }
};
