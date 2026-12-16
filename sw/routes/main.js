/* global workbox, bootStrapFSReady, idbKeyval, cacheenabled, opfs, filerfs, opfssh, filersh, serveFile, corsheaders */

// Where the GTA V web port's own build is mirrored. Its page loads
// everything from /b/, /data/ and (on the Pages mirror) /__chunks/ on its
// origin, so those paths are proxied from here. The mirror stores the big
// files as 4 MB pieces because Cloudflare Pages ignores Range; the original
// fiveplay.lol host is kept as a fallback for /b/ and /data/.
const GTA_MIRROR = "https://gta5-87g.pages.dev/";
const GTA_UPSTREAM = "https://fiveplay.lol/";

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

// GTA V web port: the game shell (gta/shell.html) requests its loader,
// engine, shaders and streamed game data from /b/, /data/ and /__chunks/ on
// this origin. Proxy those paths to the mirror so the game runs here; a
// cross-origin frame can never be cross-origin isolated, and the engine
// needs SharedArrayBuffer. Range requests are forwarded and streamed back
// rather than buffered, and the next origin is tried if one fails.
workbox.routing.registerRoute(
	({ url, request }) =>
		url.origin === self.location.origin &&
		request.method === "GET" &&
		request.mode !== "navigate" &&
		(url.pathname.startsWith("/b/") ||
			url.pathname.startsWith("/data/") ||
			url.pathname.startsWith("/__chunks/")),
	async ({ request, url }) => {
		const origins = url.pathname.startsWith("/__chunks/")
			? [GTA_MIRROR]
			: [GTA_MIRROR, GTA_UPSTREAM];
		const headers = new Headers();
		headers.set("accept", request.headers.get("accept") || "*/*");
		const range = request.headers.get("range");
		if (range) headers.set("range", range);
		let response = null;
		for (const origin of origins) {
			const target = new URL(url.pathname + url.search, origin);
			try {
				const attempt = await fetch(target.href, {
					headers,
					credentials: "omit",
					redirect: "follow",
					cache: "no-store",
				});
				if (attempt.ok) {
					response = attempt;
					break;
				}
				// A missing piece on the mirror is not a reason to try fiveplay.
				await attempt.body?.cancel();
			} catch (e) {
				console.debug("GTA-SW: could not reach", target.href, e);
			}
		}
		if (!response) {
			return new Response("", {
				status: 502,
				headers: corsheaders,
			});
		}
		const out = new Headers();
		for (const name of [
			"content-type",
			"accept-ranges",
			"content-range",
			"etag",
			"last-modified",
		]) {
			const value = response.headers.get(name);
			if (value) out.set(name, value);
		}
		// The body has already been decoded, so the upstream length/encoding
		// would be wrong here (wrong lengths break wasm streaming).
		out.set("cache-control", "no-store");
		// Worker script loads are COEP-checked even on this origin; opt the
		// response in fully like the unkernel route does, or the engine
		// worker is blocked with ERR_BLOCKED_BY_RESPONSE.
		out.set("cross-origin-embedder-policy", "require-corp");
		out.set("cross-origin-resource-policy", "same-origin");
		out.set("access-control-allow-origin", "*");
		return new Response(response.body, {
			status: response.status,
			statusText: response.statusText,
			headers: out,
		});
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
		!/^\/(?:$|index\.html$|fake-error\.html$|cover\.js$|anura(?:\/|$)|unkernel\/|meteor\/|gd\/|xcloud\/|gta\/|files\.html$|files\.js$|styles\.css$|auth(?:-client)?\.js$|gate\.js$|vendor\/|chunk-index\.js$|chunk-fetch\.js$|__support\/|__chunks\/|CNAME$|\.nojekyll$)/.test(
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
