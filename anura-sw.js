/* global workbox */

// rev 2 (malt): the catch-all route only matches same-origin requests.
// Returning false from a workbox handler for a cross-origin request made the
// whole fetch fail, which blocked cross-origin x86 images (and fonts).

// was a workaround for a firefox quirk where crossOriginIsolated
// is not reported properly in a service worker, now its just assumed for
// compatibility with UV
Object.defineProperty(globalThis, "crossOriginIsolated", {
	value: true,
	writable: false,
});

// Importing mime
importScripts("/libs/mime/mime.iife.js");
importScripts("/libs/idb-keyval/idb-keyval.js");
importScripts("/libs/comlink/comlink.min.umd.js");
importScripts("/libs/workbox/workbox-v7.4.0/workbox-sw.js");

workbox.setConfig({
	debug: false,
	modulePathPrefix: "/libs/workbox/workbox-v7.4.0",
});

workbox.core.skipWaiting();
workbox.core.clientsClaim();

importScripts("/sw/consts.js", "/sw/messages.js", "/sw/fs.js");
importScripts(
	"/sw/routes/fs.js?v=6",
	"/sw/routes/display.js?v=5",
	"/sw/routes/dav.js?v=5",
	"/sw/routes/filepicker.js",
	"/sw/routes/proxy.js",
	"/sw/routes/main.js?v=21",
);

// A new worker must not keep serving the previous build's files from Filer's
// cache. The page's old Boot.js can be stuck on a cached /MILESTONE response,
// so it cannot be relied on to invalidate /anura_files.
const SW_BUILD = "6";
(async () => {
	await bootStrapFSReady;
	const previous = await idbKeyval.get("anura-sw-build");
	if (previous === SW_BUILD) return;
	try {
		const sh = opfssh || filersh;
		await sh.promises.rm("/anura_files", { recursive: true });
		console.debug("ANURA-SW: invalidated system files for", SW_BUILD);
	} catch (e) {
		console.debug("ANURA-SW: system files already invalid", e);
	}
	await idbKeyval.set("anura-sw-build", SW_BUILD);
})();

(async () => {
	for (const client of await self.clients.matchAll()) {
		client.postMessage({
			anura_target: "anura.sw.reinit",
		});
	}
})();
