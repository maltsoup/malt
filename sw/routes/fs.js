/* global workbox, corsheaders, Buffer */

/*
 * Malt: the upstream Firefox/WASM app does not expose its Gecko instance and
 * its tab drag does not work in this SingleProcess build (the platform drag
 * service is unavailable). Append a small adapter to the app bundle when it
 * is served. It captures the Gecko instance, restores the last tab list from
 * localStorage, and reorders tabs with gBrowser.moveTabTo() on mouse drag.
 * It also saves user prefs explicitly and keeps the Gecko instance alive for
 * a few seconds after the app window closes, because this build uses LSNG,
 * which flushes localStorage to the OPFS profile five seconds after a write.
 */
function maltFirefoxPatch() {
	if (globalThis.__maltFirefoxPatch) return;
	const GeckoClass =
		typeof Ce !== "undefined"
			? Ce
			: typeof W !== "undefined" && W
				? W.k
				: undefined;
	if (
		!GeckoClass ||
		!GeckoClass.prototype ||
		typeof GeckoClass.prototype.load !== "function"
	)
		return;
	globalThis.__maltFirefoxPatch = true;

	const STORAGE_KEY = "malt-firefox-tabs-v1";
	const SAVE_INTERVAL = 1000;
	const RESTORE_DELAY = 3000;

	let lastTabs = null;
	let lastSavedJson = null;

	const tabSnapshot = `JSON.stringify([...gBrowser.tabContainer.allTabs]
		.filter(t => !t.closing && !t.hidden)
		.map(t => {
			let url = t.linkedBrowser?.currentURI?.spec || "";
			if (!url || url === "about:blank" || url.startsWith("about:newtab")) {
				url = t.getAttribute("malt-last-url") || "";
				if (!url) {
					const label = String(t.label || "");
					// A tab that is still loading can label itself with the
					// domain before its URL commits.
					if (/^[a-z0-9.-]+\\.[a-z]{2,}(?::\\d+)?(?:\\/.*)?$/i.test(label)) {
						url = "https://" + label;
					}
				}
				if (url) {
					try { t.setAttribute("malt-last-url", url); } catch (e) {}
				}
			} else {
				try { t.setAttribute("malt-last-url", url); } catch (e) {}
			}
			return {
				url,
				title: t.label || "",
				pinned: !!t.pinned,
				active: !!t.selected
			};
		}))`;

	function saveTabs(instance, force) {
		if (!force && instance.__maltSaveReady === false) return Promise.resolve();
		try {
			return instance.evalChrome(tabSnapshot).then((json) => {
				if (!json) return;
				let tabs;
				try {
					tabs = JSON.parse(json);
				} catch {
					return;
				}
				tabs = tabs.filter(
					(t) =>
						t.url &&
						t.url !== "about:blank" &&
						!t.url.startsWith("about:newtab")
				);
				if (!tabs.length) return;
				const serialized = JSON.stringify(tabs);
				if (serialized === lastSavedJson) return;
				lastSavedJson = serialized;
				lastTabs = tabs;
				try {
					localStorage.setItem(STORAGE_KEY, serialized);
				} catch {}
			}).catch(() => {});
		} catch {
			return Promise.resolve();
		}
	}

	// Firefox normally reads prefs.js during profile startup, but the OPFS
	// profile is still mounting at that point in this WASM build, so the file
	// is silently skipped. Re-read it once the pref service is up, and save
	// user prefs shortly after changes instead of rewriting the file forever
	// (the build's dirty flag never clears).
	function initPrefs(instance) {
		const script = `(() => {
			try {
				if (typeof Services === "undefined" || !Services.prefs || !Services.dirsvc)
					return "not-ready";
				if (window.__maltPrefsInit) return "ready";
				window.__maltPrefsInit = true;
				const prefsFile = () => {
					const file = Services.dirsvc.get("ProfD", Ci.nsIFile).clone();
					file.append("prefs.js");
					return file;
				};
				try {
					const file = prefsFile();
					if (file.exists() && typeof Services.prefs.readUserPrefsFromFile === "function") {
						Services.prefs.readUserPrefsFromFile(file);
					}
				} catch (e) {}
				window.__maltSavePrefsNow = () => {
					try {
						Services.prefs.savePrefFile(prefsFile());
						return "saved";
					} catch (e) {
						return "error";
					}
				};
				try {
					let timer = null;
					Services.prefs.addObserver("", {
						observe: () => {
							if (timer) return;
							timer = setTimeout(() => {
								timer = null;
								window.__maltSavePrefsNow();
							}, 1500);
						}
					});
				} catch (e) {}
				// Persist prefs the app set before the observer was installed.
				setTimeout(() => window.__maltSavePrefsNow(), 5000);
				return "ready";
			} catch (e) {
				return "error";
			}
		})()`;
		runChromeWithRetry(instance, script, (result) => {
			if (result === "not-ready") return false;
			return true;
		}, 30);
	}

	function savePrefs(instance) {
		try {
			return instance.evalChrome(`(() => {
				try {
					if (typeof window.__maltSavePrefsNow === "function")
						return window.__maltSavePrefsNow();
					if (typeof Services === "undefined" || !Services.prefs) return "not-ready";
					const file = Services.dirsvc.get("ProfD", Ci.nsIFile).clone();
					file.append("prefs.js");
					Services.prefs.savePrefFile(file);
					return "saved";
				} catch (e) {
					return "error";
				}
			})()`).catch(() => {});
		} catch {
			return Promise.resolve();
		}
	}

	function muteTabs(instance) {
		try {
			return instance.evalChrome(`(() => {
				try {
					for (const t of gBrowser.tabs) {
						try {
							const b = t.linkedBrowser;
							if (b && !b.audioMuted) b.audioMuted = true;
						} catch (e) {}
					}
					return "muted";
				} catch (e) {
					return "error";
				}
			})()`).catch(() => {});
		} catch {
			return Promise.resolve();
		}
	}

	function shutdown() {
		const instance = globalThis.__maltGecko;
		if (!instance) return Promise.resolve();
		muteTabs(instance);
		return Promise.allSettled([
			saveTabs(instance, true),
			savePrefs(instance),
		]);
	}
	globalThis.__maltFirefoxShutdown = shutdown;

	// evalChrome() can run before browser.xhtml is ready. Keep trying for a
	// while and let the callback decide whether the result is final.
	function runChromeWithRetry(instance, script, done, tries) {
		let left = tries;
		const attempt = () => {
			if (left-- <= 0) {
				done("exhausted");
				return;
			}
			let pending;
			try {
				pending = instance.evalChrome(script);
			} catch {
				setTimeout(attempt, 1000);
				return;
			}
			Promise.resolve(pending)
				.then((result) => {
					if (done(result) === false) setTimeout(attempt, 1000);
				})
				.catch(() => setTimeout(attempt, 1000));
		};
		attempt();
	}

	function restoreTabs(instance) {
		let raw;
		try {
			raw = localStorage.getItem(STORAGE_KEY);
		} catch {
			instance.__maltSaveReady = true;
			return;
		}
		let tabs;
		try {
			tabs = JSON.parse(raw);
		} catch {
			instance.__maltSaveReady = true;
			return;
		}
		if (!Array.isArray(tabs) || !tabs.length) {
			instance.__maltSaveReady = true;
			return;
		}
		const payload = JSON.stringify(tabs);
		const script = `(() => {
			if (window.__maltRestoringTabs) return "busy";
			if (typeof gBrowser === "undefined" || typeof Services === "undefined" || !gBrowser.tabContainer)
				return "not-ready";
			window.__maltRestoringTabs = true;
			try {
				const list = ${payload};
				if (!Array.isArray(list) || !list.length) return "empty";
				const signature = list.map((t) => String(t.url || "")).join("\\n");
				if (window.__maltRestoredSignature === signature) return "already";
				const principal = Services.scriptSecurityManager.getSystemPrincipal();
				const existing = [...gBrowser.tabContainer.allTabs];
				const added = [];
				for (const t of list) {
					const url = String(t.url || "");
					if (!url || url === "about:blank") continue;
					try {
						const tab = gBrowser.addTab(url, { triggeringPrincipal: principal, pinned: !!t.pinned });
						try { tab.setAttribute("malt-last-url", url); } catch (e) {}
						added.push({
							tab,
							active: !!t.active
						});
					} catch (e) {}
				}
				if (!added.length) return "none";
				for (const t of existing) {
					try { gBrowser.removeTab(t); } catch (e) {}
				}
				const active = added.find((entry) => entry.active);
				gBrowser.selectedTab = (active && active.tab) || added[0].tab;
				window.__maltRestoredSignature = signature;
				return "restored " + added.length;
			} finally {
				window.__maltRestoringTabs = false;
			}
		})()`;
		runChromeWithRetry(instance, script, (result) => {
			if (result === "exhausted") {
				instance.__maltSaveReady = true;
				return;
			}
			if (
				typeof result === "string" &&
				(result.startsWith("restored") ||
					result === "already" ||
					result === "none" ||
					result === "empty")
			) {
				instance.__maltSaveReady = true;
				return true;
			}
			return false;
		}, 30);
	}

	function installDrag(instance) {
		const script = `(() => {
			if (window.__maltTabDragInstalled) return "already";
			if (typeof gBrowser === "undefined" || !gBrowser.tabContainer) return "not-ready";
			const tc = gBrowser.tabContainer;
			let st = null;
			const getTab = (e) => e.target && e.target.closest ? e.target.closest("tab") : null;
			tc.addEventListener("mousedown", (e) => {
				if (e.button !== 0) return;
				if (e.target.closest && e.target.closest(".tab-close-button")) return;
				const tab = getTab(e);
				if (!tab) return;
				st = { tab, x: e.clientX };
			}, true);
			window.addEventListener("mousemove", (e) => {
				if (!st || !(e.buttons & 1)) return;
				if (Math.abs(e.clientX - st.x) < 5) return;
				const tabs = [...tc.allTabs].filter((t) => !t.hidden && !t.closing);
				let target = null;
				for (const t of tabs) {
					const r = t.getBoundingClientRect();
					if (e.clientX >= r.left && e.clientX < r.right) { target = t; break; }
				}
				if (!target) {
					let best = Infinity;
					for (const t of tabs) {
						const r = t.getBoundingClientRect();
						const d = Math.abs(e.clientX - (r.left + r.width / 2));
						if (d < best) { best = d; target = t; }
					}
				}
				if (!target || target === st.tab) return;
				const idx = tabs.indexOf(target);
				const cur = tabs.indexOf(st.tab);
				if (idx !== cur) gBrowser.moveTabTo(st.tab, idx);
				st.x = e.clientX;
			}, true);
			window.addEventListener("mouseup", () => { st = null; }, true);
			window.addEventListener("dragstart", (e) => {
				if (e.target.closest && e.target.closest("tab")) {
					e.preventDefault();
					e.stopPropagation();
				}
			}, true);
			window.__maltTabDragInstalled = true;
			return "installed";
		})()`;
		runChromeWithRetry(
			instance,
			script,
			(result) =>
				result === "installed" ||
				result === "already" ||
				result === "exhausted",
			30,
		);
	}

	const origInit = GeckoClass.prototype.init;
	GeckoClass.prototype.init = async function (...args) {
		const result = await origInit.apply(this, args);
		globalThis.__maltGecko = this;
		return result;
	};

	const origLoad = GeckoClass.prototype.load;
	GeckoClass.prototype.load = async function (...args) {
		const result = await origLoad.apply(this, args);
		globalThis.__maltGecko = this;
		this.__maltSaveReady = false;
		initPrefs(this);
		setTimeout(() => {
			installDrag(this);
			restoreTabs(this);
		}, RESTORE_DELAY);
		if (!this.__maltSaveTimer) {
			this.__maltSaveTimer = setInterval(() => saveTabs(this), SAVE_INTERVAL);
		}
		return result;
	};

	globalThis.addEventListener("pagehide", () => {
		if (lastTabs) {
			try {
				localStorage.setItem(STORAGE_KEY, JSON.stringify(lastTabs));
			} catch {}
		}
		if (globalThis.__maltGecko) {
			savePrefs(globalThis.__maltGecko);
		}
	});
	document.addEventListener("visibilitychange", () => {
		if (document.visibilityState === "hidden" && globalThis.__maltGecko) {
			saveTabs(globalThis.__maltGecko);
			savePrefs(globalThis.__maltGecko);
		}
	});
}

const MALT_FIREFOX_PATCH =
	"\n/* malt-firefox-patch v5 */\n;(" + maltFirefoxPatch.toString() + ")();\n";

function isMaltFirefoxBundle(path) {
	const normalized = path.replace(/\/+/g, "/");
	return /(?:^|\/)com\.mozilla\.firefox\.app\/assets\/[^/]+\.js$/.test(normalized);
}

async function maybePatchFirefoxApp(path, response) {
	if (!isMaltFirefoxBundle(path) || !response.ok) return response;
	let text;
	try {
		text = await response.text();
	} catch {
		return response;
	}
	if (text.includes("malt-firefox-patch v5")) return response;
	const headers = new Headers(response.headers);
	headers.set("content-type", "text/javascript; charset=utf-8");
	headers.set("cache-control", "no-store");
	return new Response(text + MALT_FIREFOX_PATCH, {
		status: response.status,
		statusText: response.statusText,
		headers,
	});
}

async function serveFile(path, fsOverride, shOverride) {
	let fs;
	let sh;

	if (fsOverride && shOverride) {
		fs = fsOverride;
		sh = shOverride;
	} else {
		const { fs: fs_, sh: sh_ } = await currentFs();
		fs = fsOverride || fs_;
		sh = shOverride || sh_;
	}

	if (!fs) {
		// HOPEFULLY this will never happen,
		// as the filesystem should always have a backup
		return new Response(
			JSON.stringify({
				error: "No filesystem available.",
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

	try {
		const stats = await fs.promises.stat(path);
		if (stats.type === "DIRECTORY") {
			// Can't do withFileTypes because it is unserializable
			let entries = await Promise.all(
				(await fs.promises.readdir(path)).map(
					async (e) => await fs.promises.stat(`${path}/${e}`),
				),
			);
			return new Response(JSON.stringify(entries), {
				headers: {
					"Content-Type": "application/json",
					...corsheaders,
				},
			});
		}
		const type = mime.default.getType(path) || "application/octet-stream";

		const response = new Response(await fs.promises.readFile(path), {
			headers: {
				"Content-Type": type,
				"Content-Disposition": `inline; filename="${path.split("/").pop()}"`,
				...corsheaders,
			},
		});
		return maybePatchFirefoxApp(path, response);
	} catch (e) {
		return new Response(
			JSON.stringify({ error: e.message, code: e.code, status: 404 }),
			{
				status: 404,
				headers: {
					"Content-Type": "application/json",
					...corsheaders,
				},
			},
		);
	}
}

async function updateFile(path, data) {
	const { fs, sh } = await currentFs();
	switch (data.action) {
		case "write":
			await sh.promises.mkdirp(path.replace(/[^/]*$/g, ""));
			await fs.promises.writeFile(path, data.contents);
			return new Response(
				JSON.stringify({
					status: "ok",
				}),
				{
					headers: {
						"Content-Type": "application/json",
						...corsheaders,
					},
				},
			);
		case "delete":
			await sh.promises.rm(path, { recursive: true });
			return new Response(
				JSON.stringify({
					status: "ok",
				}),
				{
					headers: {
						"Content-Type": "application/json",
						...corsheaders,
					},
				},
			);
		case "touch":
			await sh.promises.touch(path);
			return new Response(
				JSON.stringify({
					status: "ok",
				}),
				{
					headers: {
						"Content-Type": "application/json",
						...corsheaders,
					},
				},
			);
		case "mkdir":
			await sh.promises.mkdirp(path);
			return new Response(
				JSON.stringify({
					status: "ok",
				}),
				{
					headers: {
						"Content-Type": "application/json",
						...corsheaders,
					},
				},
			);
	}
}

const fsRegex = /\/fs(\/.*)/;
workbox.routing.registerRoute(
	fsRegex,
	async ({ url }) => {
		let path = url.pathname.match(fsRegex)[1];
		path = decodeURI(path);
		return serveFile(path);
	},
	"GET",
);

workbox.routing.registerRoute(
	fsRegex,
	async ({ url, request }) => {
		let path = url.pathname.match(fsRegex)[1];
		let action =
			request.headers.get("x-fs-action") || url.searchParams.get("action");
		if (!action) {
			return new Response(
				JSON.stringify({
					error: "No action specified",
					status: 400,
				}),
				{
					status: 400,
					headers: {
						"Content-Type": "application/json",
						...corsheaders,
					},
				},
			);
		}
		path = decodeURI(path);
		let body = await request.arrayBuffer();
		return updateFile(path, {
			action,
			contents: Buffer.from(body),
		});
	},
	"POST",
);
