/* global workbox, bootStrapFSReady, idbKeyval, cacheenabled, opfs, filerfs, opfssh, filersh, serveFile, corsheaders */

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
		!/^\/(?:$|index\.html$|anura(?:\/|$)|unkernel\/|files\.html$|files\.js$|styles\.css$|auth(?:-client)?\.js$|gate\.js$|vendor\/|CNAME$|\.nojekyll$)/.test(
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
