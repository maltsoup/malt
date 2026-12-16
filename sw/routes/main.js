/* global workbox, bootStrapFSReady, idbKeyval, cacheenabled, opfs, filerfs, opfssh, filersh, serveFile, corsheaders */

// Where the GTA V web port's own build lives. Its page loads everything from
// /b/ and /data/ on its origin. Those requests are fetched from fiveplay.lol
// through the freewisp.org Wisp relay, because the user's network may block
// fiveplay.lol directly.
const GTA_UPSTREAM = "https://fiveplay.lol/";

// The game's large assets are mirrored in a public Hugging Face dataset, like
// the GTA VI media site. /b/ and /data/ map straight onto paths in the
// dataset. A missing file or a Hugging Face hiccup falls back to the Wisp
// relay below, so a partial upload or an unavailable mirror never blocks it.
const GTA_HF_BASE =
	"https://huggingface.co/datasets/maltsoup/gta5webport-assets/resolve/main/";
const GTA_HF_TIMEOUT = 30000;
const gtaHfMisses = new Set();
// Hugging Face's unauthenticated resolver quota is 3000 requests per 300 s.
// The game reads a large archive in many small ranges (the boot set alone has
// over 2200), so keep the signed CDN URL each resolver response redirects to
// and fetch later ranges of the same file straight from it. Only the first
// range per file spends a resolver request.
const gtaHfCdnUrls = new Map();
const gtaHfResolving = new Map();
const GTA_HF_CDN_TTL = 300000;
const GTA_HF_CDN_MARGIN = 60000;
// Hugging Face stores many dataset files as text/plain, but module and
// classic workers reject scripts unless they are served with a JavaScript
// MIME type. Map the game's file types explicitly so the engine loads the
// same way it does from fiveplay.lol.
const GTA_MIME_TYPES = {
	js: "application/javascript; charset=utf-8",
	mjs: "application/javascript; charset=utf-8",
	wasm: "application/wasm",
	json: "application/json; charset=utf-8",
	html: "text/html; charset=utf-8",
	htm: "text/html; charset=utf-8",
	css: "text/css; charset=utf-8",
	wgsl: "text/plain; charset=utf-8",
	webp: "image/webp",
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	svg: "image/svg+xml",
	woff: "font/woff",
	woff2: "font/woff2",
	mp3: "audio/mpeg",
	ogg: "audio/ogg",
	mp4: "video/mp4",
	webm: "video/webm",
};

function rememberGtaHfCdn(pathname, target, responseUrl) {
	if (!responseUrl || responseUrl === target) return;
	let until = Date.now() + GTA_HF_CDN_TTL;
	try {
		const expires = Number(new URL(responseUrl).searchParams.get("Expires"));
		if (Number.isFinite(expires) && expires > 0) {
			until = expires * 1000 - GTA_HF_CDN_MARGIN;
		}
	} catch {}
	if (until > Date.now()) gtaHfCdnUrls.set(pathname, { url: responseUrl, until });
}

async function fetchGtaHfUrl(target, headers) {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), GTA_HF_TIMEOUT);
	try {
		return await fetch(target, {
			method: "GET",
			headers,
			mode: "cors",
			credentials: "omit",
			redirect: "follow",
			cache: "default",
			signal: controller.signal,
		});
	} catch (e) {
		return null;
	} finally {
		clearTimeout(timer);
	}
}

async function gtaHfFetch(url, request) {
	if (url.pathname.startsWith("/data/batch")) return null;
	if (gtaHfMisses.has(url.pathname)) return null;
	const target = GTA_HF_BASE + url.pathname.replace(/^\/+/, "");
	const headers = new Headers();
	for (const name of ["range", "if-range", "accept"]) {
		const value = request.headers.get(name);
		if (value) headers.set(name, value);
	}
	let response = null;
	for (;;) {
		const cached = gtaHfCdnUrls.get(url.pathname);
		if (cached) {
			if (cached.until > Date.now()) response = await fetchGtaHfUrl(cached.url, headers);
			if (response && (response.ok || response.status === 416)) break;
			try {
				await response?.body?.cancel();
			} catch {}
			gtaHfCdnUrls.delete(url.pathname);
			response = null;
		}
		// Concurrent ranges of the same file (a split demand read or several
		// prefetch lanes) wait for the first resolver response instead of each
		// spending a resolver request on the same redirect.
		const pending = gtaHfResolving.get(url.pathname);
		if (pending) {
			if ((await pending) === "failed") return null;
			continue;
		}
		let settlePending = () => {};
		const gate = new Promise((resolve) => {
			settlePending = resolve;
		});
		gtaHfResolving.set(url.pathname, gate);
		response = await fetchGtaHfUrl(target, headers);
		let outcome = "failed";
		if (response && (response.ok || response.status === 416)) {
			outcome = "ok";
			if (response.ok) {
				rememberGtaHfCdn(url.pathname, target, response.url);
				if (gtaHfCdnUrls.has(url.pathname)) outcome = "cached";
			}
		}
		gtaHfResolving.delete(url.pathname);
		settlePending(outcome);
		if (!response) return null;
		if (!response.ok && response.status !== 416) {
			if (response.status === 404 || response.status === 403) {
				gtaHfMisses.add(url.pathname);
			}
			try {
				await response.body?.cancel();
			} catch {}
			return null;
		}
		break;
	}
	const out = new Headers();
	for (const name of [
		"content-type",
		"accept-ranges",
		"content-range",
		"etag",
		"last-modified",
		"cache-control",
		"expires",
	]) {
		const value = response.headers.get(name);
		if (value) out.set(name, value);
	}
	const ext = url.pathname.split("/").pop().split(".").pop().toLowerCase();
	if (GTA_MIME_TYPES[ext]) out.set("content-type", GTA_MIME_TYPES[ext]);
	// The body is already decoded by fetch, so an encoded length would be
	// wrong here.
	if (!response.headers.has("content-encoding") && response.headers.has("content-length")) {
		out.set("content-length", response.headers.get("content-length"));
	}
	out.delete("content-encoding");
	out.delete("transfer-encoding");
	out.delete("connection");
	if (!out.has("cache-control")) {
		out.set("cache-control", "public, max-age=2592000");
	}
	out.set("cross-origin-embedder-policy", "require-corp");
	out.set("cross-origin-resource-policy", "same-origin");
	out.set("access-control-allow-origin", "*");
	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers: out,
	});
}

// A service worker has no WebSocket API, so the /gta/ page runs libcurl's Wisp
// transport in a dedicated worker and registers a MessagePort here. The
// service worker relays each /b/ or /data/ request over that port.
let gtaPort = null;
let gtaSeq = 0;
const gtaPending = new Map();
const gtaPortWaiters = [];
let gtaPortRequest = null;

function notifyGtaPortWaiters() {
	const waiters = gtaPortWaiters.splice(0);
	for (const waiter of waiters) waiter();
}

function attachGtaPort(port) {
	if (gtaPort) {
		try {
			gtaPort.close();
		} catch {}
	}
	// Any requests waiting on the previous port can no longer complete.
	for (const pending of gtaPending.values()) {
		clearTimeout(pending.timer);
		pending.reject(new Error("GTA proxy port replaced"));
	}
	gtaPending.clear();
	gtaPort = port;
	port.onmessage = (event) => {
		const msg = event.data || {};
		if (msg.type !== "response") return;
		const pending = gtaPending.get(msg.id);
		if (!pending) return;
		gtaPending.delete(msg.id);
		clearTimeout(pending.timer);
		if (msg.ok) pending.resolve(msg);
		else pending.reject(new Error(msg.error || "GTA proxy fetch failed"));
	};
	port.onmessageerror = () => {
		for (const pending of gtaPending.values()) {
			clearTimeout(pending.timer);
			pending.reject(new Error("GTA proxy port error"));
		}
		gtaPending.clear();
	};
	port.start();
	port.postMessage({ type: "connected" });
	notifyGtaPortWaiters();
}

self.addEventListener("message", (event) => {
	if (event.data && event.data.type === "$gta$transport") {
		const port = event.ports && event.ports[0];
		if (port) attachGtaPort(port);
	}
});

function requestGtaPort() {
	if (gtaPort) return Promise.resolve(gtaPort);
	if (!gtaPortRequest) {
		gtaPortRequest = (async () => {
			const clients = await self.clients.matchAll({
				type: "window",
				includeUncontrolled: true,
			});
			for (const client of clients) {
				try {
					const url = new URL(client.url);
					if (
						url.origin === self.location.origin &&
						(url.pathname === "/gta" ||
							url.pathname === "/gta/" ||
							url.pathname === "/gta/index.html")
					) {
						client.postMessage({ type: "$gta$port-request" });
					}
				} catch {}
			}
			if (gtaPort) return gtaPort;
			return await new Promise((resolve) => {
				let timer = 0;
				const waiter = () => {
					clearTimeout(timer);
					resolve(gtaPort);
				};
				gtaPortWaiters.push(waiter);
				timer = setTimeout(() => {
					const index = gtaPortWaiters.indexOf(waiter);
					if (index >= 0) gtaPortWaiters.splice(index, 1);
					resolve(gtaPort);
				}, 10000);
			});
		})().finally(() => {
			gtaPortRequest = null;
		});
	}
	return gtaPortRequest;
}

async function gtaProxyFetch(target, request, body) {
	const port = await requestGtaPort();
	if (!port) throw new Error("GTA proxy transport is not connected");
	const headers = { accept: request.headers.get("accept") || "*/*" };
	const range = request.headers.get("range");
	if (range) headers.range = range;
	const contentType = request.headers.get("content-type");
	if (contentType) headers["content-type"] = contentType;
	const id = ++gtaSeq;
	return await new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			gtaPending.delete(id);
			reject(new Error("GTA proxy fetch timed out"));
		}, 300000);
		gtaPending.set(id, { resolve, reject, timer });
		try {
			const transfer = body instanceof ArrayBuffer && body.byteLength > 0 ? [body] : [];
			port.postMessage(
				{
					type: "fetch",
					id,
					url: target,
					method: request.method || "GET",
					headers,
					body: transfer.length ? body : null,
				},
				transfer,
			);
		} catch (e) {
			clearTimeout(timer);
			gtaPending.delete(id);
			reject(e);
		}
	});
}

async function gtaProxyResponse(request, url) {
	const target = new URL(url.pathname + url.search, GTA_UPSTREAM);
	let body = null;
	if (request.method !== "GET" && request.method !== "HEAD") {
		body = await request.arrayBuffer();
	}
	let result;
	try {
		result = await gtaProxyFetch(target.href, request, body);
	} catch (e) {
		console.debug("GTA-SW: Wisp proxy request failed", target.href, e);
		return new Response("", {
			status: 502,
			headers: corsheaders,
		});
	}
	const source = new Headers();
	for (const pair of result.headers || []) {
		if (!Array.isArray(pair) || pair.length < 2) continue;
		try {
			source.append(pair[0], pair[1]);
		} catch {}
	}
	const out = new Headers();
	for (const name of [
		"content-type",
		"accept-ranges",
		"content-range",
		"etag",
		"last-modified",
		"x-uncompressed-length",
		"x-run-lengths",
	]) {
		const value = source.get(name);
		if (value) out.set(name, value);
	}
	if (result.body && typeof result.body.byteLength === "number") {
		out.set("content-length", String(result.body.byteLength));
	}
	// The body has already been decoded, so the upstream length/encoding
	// would be wrong here (wrong lengths break wasm streaming).
	out.delete("content-encoding");
	out.set("cache-control", "no-store");
	// Worker script loads are COEP-checked even on this origin; opt the
	// response in fully like the unkernel route does, or the engine
	// worker is blocked with ERR_BLOCKED_BY_RESPONSE.
	out.set("cross-origin-embedder-policy", "require-corp");
	out.set("cross-origin-resource-policy", "same-origin");
	out.set("access-control-allow-origin", "*");
	return new Response(result.body, {
		status: result.status || 200,
		statusText: result.statusText || "",
		headers: out,
	});
}

async function isolationResponse(response) {
	const headers = new Headers(response.headers);
	// The body has already been decoded by fetch, so these would be wrong
	// (and can break the synthetic response).
	headers.delete("content-encoding");
	headers.delete("content-length");
	headers.delete("transfer-encoding");
	headers.delete("connection");
	headers.set("cache-control", "no-store");
	for (const [name, value] of Object.entries(corsheaders)) {
		headers.set(name, value);
	}
	return new Response(await response.arrayBuffer(), {
		status: response.status,
		statusText: response.statusText,
		headers,
	});
}

async function embeddedResponse(response) {
	const headers = new Headers(response.headers);
	headers.delete("content-encoding");
	headers.delete("content-length");
	headers.delete("transfer-encoding");
	headers.delete("connection");
	headers.set("cache-control", "no-store");
	// A cross-origin isolated launcher requires every embedded same-origin
	// document to opt in. Use credentialless so same-origin apps can still
	// load no-cors resources (wallpapers) that GitHub Pages cannot label
	// with CORP. COOP is not needed on a frame; leave it alone.
	headers.set("cross-origin-embedder-policy", "credentialless");
	headers.set("cross-origin-resource-policy", "same-origin");
	return new Response(await response.arrayBuffer(), {
		status: response.status,
		statusText: response.statusText,
		headers,
	});
}

// The Anura entry page must be cross-origin isolated for apps that use
// SharedArrayBuffer (the marketplace Firefox/WASM app, for example). GitHub
// Pages cannot send COOP/COEP, so fetch the page from the network on every
// navigation and add the headers in the worker. Keeping this network-first
// also means the login gate in the HTML is never served from a stale cache.
workbox.routing.registerRoute(
	({ url, request }) =>
		url.origin === self.location.origin &&
		request.mode === "navigate" &&
		(url.pathname === "/anura" ||
			url.pathname === "/anura/" ||
			url.pathname === "/anura/index.html"),
	async ({ request }) => {
		try {
			const response = await fetch(request, { cache: "no-store" });
			return await isolationResponse(response);
		} catch (e) {
			console.debug("ANURA-SW: could not fetch Anura entry", e);
			return new Response(offlineError(), {
				status: 503,
				headers: {
					"content-type": "text/html; charset=utf-8",
					...corsheaders,
				},
			});
		}
	},
	"GET",
);

// The homepage can show Anura in a full-screen layer, and a child frame is
// only cross-origin isolated when its top-level page is as well. Add the same
// headers to the launcher navigation so the embedded Anura (and its
// SharedArrayBuffer apps) work without leaving the original URL.
workbox.routing.registerRoute(
	({ url, request }) =>
		url.origin === self.location.origin &&
		request.mode === "navigate" &&
		(url.pathname === "/" || url.pathname === "/index.html"),
	async ({ request }) => {
		try {
			const response = await fetch(request, { cache: "no-store" });
			return await isolationResponse(response);
		} catch (e) {
			console.debug("ANURA-SW: could not fetch launcher", e);
			return new Response(
				"<!doctype html><meta charset=utf-8><title>Malt</title><p>Malt is offline. Reconnect and reload.",
				{
					status: 503,
					headers: {
						"content-type": "text/html; charset=utf-8",
						...corsheaders,
					},
				},
			);
		}
	},
	"GET",
);

// The GTA entry page runs the web port in its own document, and the game
// needs SharedArrayBuffer. A standalone visit must be cross-origin isolated
// too, so add COOP/COEP on every navigation to that entry.
workbox.routing.registerRoute(
	({ url, request }) =>
		url.origin === self.location.origin &&
		request.mode === "navigate" &&
		(url.pathname === "/gta" ||
			url.pathname === "/gta/" ||
			url.pathname === "/gta/index.html"),
	async ({ request }) => {
		try {
			const response = await fetch(request, { cache: "no-store" });
			return await isolationResponse(response);
		} catch (e) {
			console.debug("GTA-SW: could not fetch GTA entry", e);
			return new Response(offlineError(), {
				status: 503,
				headers: {
					"content-type": "text/html; charset=utf-8",
					...corsheaders,
				},
			});
		}
	},
	"GET",
);

// The launcher opens same-origin links in an iframe on a cross-origin
// isolated page. Chrome blocks such a frame unless the framed document sends
// COEP, so add just that header for embedded navigations. Standalone visits
// keep their existing headers and behavior.
workbox.routing.registerRoute(
	({ url, request }) =>
		url.origin === self.location.origin &&
		request.mode === "navigate" &&
		(request.destination === "iframe" ||
			request.headers.get("sec-fetch-dest") === "iframe"),
	async ({ request }) => {
		try {
			const response = await fetch(request, { cache: "no-store" });
			return await embeddedResponse(response);
		} catch (e) {
			console.debug("ANURA-SW: could not fetch embedded page", e);
			return new Response(
				"<!doctype html><meta charset=utf-8><title>Malt</title><p>This app is offline. Reconnect and reload.</p>",
				{
					status: 503,
					headers: {
						"content-type": "text/html; charset=utf-8",
						"cross-origin-embedder-policy": "require-corp",
						"cache-control": "no-store",
					},
				},
			);
		}
	},
	"GET",
);

// unkernel is excluded from the cache route, but its module worker still
// runs under the launcher's COEP. Label its non-navigation responses so the
// worker script is allowed to load. The vm/ preview URLs have their own
// worker and must keep going through it.
workbox.routing.registerRoute(
	({ url, request }) =>
		url.origin === self.location.origin &&
		url.pathname.startsWith("/unkernel/") &&
		!url.pathname.startsWith("/unkernel/vm/") &&
		request.mode !== "navigate",
	async ({ request }) => {
		const response = await fetch(request);
		const headers = new Headers(response.headers);
		// The body has already been decoded, so these would be wrong.
		headers.delete("content-encoding");
		headers.delete("content-length");
		headers.delete("transfer-encoding");
		headers.delete("connection");
		// Worker script loads are COEP-checked even in a credentialless frame.
		// CORP alone was not enough in Chromium, so opt the response in fully.
		headers.set("cross-origin-embedder-policy", "require-corp");
		headers.set("cross-origin-resource-policy", "same-origin");
		headers.set("access-control-allow-origin", "*");
		// Keep range responses partial so the distro images stream instead of
		// being buffered whole in the worker.
		return new Response(response.body, {
			status: response.status,
			statusText: response.statusText,
			headers,
		});
	},
	"GET",
);

// GTA V web port: the original page loads its loader, engine, shaders and
// streamed game data from /b/ and /data/ on this origin. Serve those paths
// from the Hugging Face asset mirror first; anything not there (or if the
// mirror is unreachable) is fetched from fiveplay.lol through the
// freewisp.org Wisp relay, so the game runs same-origin here even when
// fiveplay.lol is blocked on the local network. Range requests are forwarded
// and the returned bytes keep their 206 status either way.
workbox.routing.registerRoute(
	({ url, request }) =>
		url.origin === self.location.origin &&
		request.method === "GET" &&
		request.mode !== "navigate" &&
		(url.pathname.startsWith("/b/") || url.pathname.startsWith("/data/")),
	async ({ request, url }) => {
		const mirrored = await gtaHfFetch(url, request);
		if (mirrored) return mirrored;
		return await gtaProxyResponse(request, url);
	},
	"GET",
);

// The engine fetches small compressible files in batches with
// POST /data/batch (JSON list of file path + byte range). The host answers
// with the concatenated slices and an X-Run-Lengths header, and caches
// completed boot batches as /data/batchc/<hash>.bin. Those POSTs cannot come
// from the static Hugging Face mirror, so relay them to fiveplay.lol through
// Wisp as well.
workbox.routing.registerRoute(
	({ url, request }) =>
		url.origin === self.location.origin &&
		request.method === "POST" &&
		request.mode !== "navigate" &&
		(url.pathname.startsWith("/data/") || url.pathname.startsWith("/b/")),
	async ({ request, url }) => await gtaProxyResponse(request, url),
	"POST",
);

// The /gta/ page's Wisp transport worker is loaded from a cross-origin
// isolated document, so it needs the COEP/CORP headers as well. The entry HTML
// itself is handled above.
workbox.routing.registerRoute(
	({ url, request }) =>
		url.origin === self.location.origin &&
		request.method === "GET" &&
		url.pathname === "/gta/proxy-worker.js",
	async ({ request }) => {
		try {
			const response = await fetch(request, { cache: "no-store" });
			const headers = new Headers(response.headers);
			headers.delete("content-encoding");
			headers.delete("content-length");
			headers.set("cache-control", "no-store");
			headers.set("cross-origin-embedder-policy", "require-corp");
			headers.set("cross-origin-resource-policy", "same-origin");
			headers.set("access-control-allow-origin", "*");
			return new Response(await response.arrayBuffer(), {
				status: response.status,
				statusText: response.statusText,
				headers,
			});
		} catch (e) {
			return new Response("", { status: 502, headers: corsheaders });
		}
	},
	"GET",
);

workbox.routing.registerRoute(
	({ url }) =>
		url.origin === self.location.origin &&
		!/(\/config\.json|\/MILESTONE|\/COMMIT|\/x86images\/)/.test(url.href) &&
		// Keep the window manager and base styles fresh. They are small, and a
		// cached copy otherwise keeps old resize/teardown behavior forever when
		// offline support is enabled.
		!/\/(?:bundle\.css|lib\/AliceWM\.js|lib\/coreapps\/ExternalApp\.js)$/.test(
			url.pathname,
		) &&
		!/^\/(?:$|index\.html$|fake-error\.html$|cover\.js$|anura(?:\/|$)|unkernel\/|meteor\/|gd\/|xcloud\/|gta\/|files\.html$|files\.js$|styles\.css$|auth(?:-client)?\.js$|gate\.js$|vendor\/|CNAME$|\.nojekyll$)/.test(
			url.pathname,
		),
	async (event) => {
		await bootStrapFSReady;
		if (cacheenabled === undefined) {
			console.debug("retrieving cache value");
			cacheenabled = await idbKeyval.get("cacheenabled");
		}
		if (
			(!cacheenabled && event.url.pathname === "/" && !navigator.onLine) ||
			(!cacheenabled &&
				event.url.pathname === "/index.html" &&
				!navigator.onLine)
		) {
			return new Response(offlineError(), {
				status: 500,
				headers: { "content-type": "text/html" },
			});
		}
		if (!cacheenabled) {
			const fetchResponse = await fetch(event.request);
			return new Response(await fetchResponse.arrayBuffer(), {
				headers: {
					...Object.fromEntries(fetchResponse.headers.entries()),
					...corsheaders,
				},
			});
		}
		if (event.url.password)
			return new Response(
				"<script>window.location.href = window.location.href</script>",
				{ headers: { "content-type": "text/html" } },
			);
		const basepath = "/anura_files";
		let path = decodeURI(event.url.pathname);

		// Force Filer to be used in cache routes, as it does not require waiting for anura to be connected
		const fs = opfs || filerfs;
		const sh = opfssh || filersh;

		const response = await serveFile(`${basepath}${path}`, fs, sh);

		if (response.ok) {
			return response;
		} else {
			try {
				const fetchResponse = await fetch(event.request);
				// Promise so that we can return the response before we cache it, for faster response times
				return new Promise(async (resolve) => {
					const corsResponse = new Response(
						await fetchResponse.clone().arrayBuffer(),
						{
							headers: {
								...Object.fromEntries(fetchResponse.headers.entries()),
								...corsheaders,
							},
						},
					);

					resolve(corsResponse);

					if (fetchResponse.ok) {
						const buffer = await fetchResponse.clone().arrayBuffer();
						await sh.promises.mkdirp(
							`${basepath}${path.replace(/[^/]*$/g, "")}`,
						);
						// Explicitly use Filer's fs here, as
						// Buffers lose their inheritance when passed
						// to anura's fs, causing them to be treated as
						// strings
						await fs.promises.writeFile(
							`${basepath}${path}`,
							Buffer.from(buffer),
						);
					}
				}).catch((e) => {
					console.error("I hate this bug: ", e);
				});
			} catch (e) {
				return new Response(
					JSON.stringify({
						error: e.message,
						status: 500,
					}),
					{
						status: 500,
						headers: {
							"Content-Type": "application/json",
							...corsheaders,
						},
					},
				);
			}
		}
	},
);

// have to put this here because no cache
function offlineError() {
	return `<!DOCTYPE html>
            <html>
            <head>
            <style>
            body {
                font-family: "Roboto", RobotoDraft, "Droid Sans", Arial, Helvetica, -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
                text-align: center;
                background: black;
                color: white;
                overflow: none;
                margin: 0;
            }
            #wrapper {
              display: flex;
              flex-direction: column;
              align-items: center;
              justify-content: center;
              height: 100vh;
            }
            </style>
            </head>
            <body>
            <div id="wrapper">
            <h1>AnuraOS is offline without offline support enabled.</h1>
            <p>If you have offline support enabled and you are seeing this, please refresh the page.</p>
            </div>
            </body>
            </html>
            `;
}
