"use strict";
class OobeView {
    state = $state({
        color: "white",
        text: "#202124",
        step: 0,
        offlineEnabled: true,
        v86Enabled: false,
        localfsdriver: false,
        dlsize: "0MB",
    });
    constructor() {
        useChange([this.state.offlineEnabled, this.state.v86Enabled], () => {
            this.state.dlsize = "0MB";
            if (this.state.offlineEnabled) {
                this.state.dlsize = "~25MB";
            }
            if (this.state.v86Enabled) {
                this.state.dlsize = "1GB";
                if (this.state.offlineEnabled) {
                    this.state.dlsize = "~1GB";
                }
            }
        });
    }
    css = css `
		color-scheme: light;
		z-index: 9996;
		position: absolute;
		width: 100%;
		height: 100%;
		top: 0;
		left: 0;
		display: flex;
		justify-content: center;
		align-content: center;
		flex-wrap: wrap;

		--matter-onsurface-rgb: #121212 !important;
		* {
			--matter-helper-theme: 26, 115, 232 !important;
		}

		#content {
			padding: 79.6px 40px 23.8px 40px;
			width: ${anura.platform.type === "mobile" ? "100vw;" : "1040px;"};
			height: ${anura.platform.type === "mobile" ? "100vh;" : "680px;"};
			box-sizing: border-box;

			&:has(#features) {
				padding-top: 0;
			}
		}

		#content .screen {
			width: 100%;
			height: 100%;
		}

		.screen h1 {
			margin: 48px 0 0 0;
		}

		.screen #subtitle {
			margin: 16px 0 64px 0;
			font-size: 24px;
			/* https://partnermarketinghub.withgoogle.com/brands/chromebook/visual-identity/visual-identity/color-palette/ */
			color: #5f6368;
		}

		.screen #gridContent {
			display: grid;
			grid-template-columns: auto minmax(0, 1fr);
			grid-template-rows: minmax(0, 1fr) minmax(0, 1fr);
		}

		.screen #gridContent #topButtons {
			grid-column: 1 / span 1;
			grid-row: 1 / span 1;
		}

		.screen #gridContent #bottomButtons {
			align-self: end;
			justify-self: start;
			grid-column: 1 / span 1;
			grid-row: 2 / span 1;
		}

		.screen .preferredButton {
			background-color: rgb(26, 115, 232);
			border-radius: 16px;
			border-style: none;
			color: white;
			height: 2em;
			padding-left: 1em;
			padding-right: 1em;
			transition: 0s;
		}

		.screen .preferredButton:hover {
			background-color: rgb(26, 115, 232);
			filter: brightness(1.1);
		}

		.screen button {
			background-color: var(--oobe-bg);
			border-radius: 16px;
			border: 1px solid gray;
			color: rgb(26, 115, 232);
			height: 2em;
			margin: 0.5em;
			padding-left: 1em;
			padding-right: 1em;
			cursor: pointer;
			font-family: var(--theme-font-sans);
		}

		.screen #animation {
			grid-column: 2 / span 1;
			grid-row: 1 / span 2;
			margin-left: auto;
			display: ${anura.platform.type === "mobile" ? "none;" : "unset;"};
		}

		.material-symbols-outlined {
			font-size: 1rem;
		}

		.sub {
			color: #96969f;
			font-size: 1.05rem;
			display: flex;
			align-items: center;
			& > .material-symbols-outlined {
				font-size: 1.1rem;
			}
		}

		#features #subtitle {
			margin-bottom: 2rem;
		}
	`;
    steps = [
        {
            elm: (h("div", { class: "screen", id: "welcome" },
                h("h1", null, "Welcome to AnuraOS"),
                h("div", { id: "subtitle" }, "Effortless. Modern. Powerful."),
                h("div", { id: "gridContent" },
                    h("img", { id: "animation", src: "assets/oobe/welcome.gif" }),
                    h("div", { id: "bottomButtons" },
                        h("button", { "on:click": () => this.nextStep(), class: "preferredButton" }, "Get Started"))))),
            on: () => { },
        },
        {
            elm: (h("div", { class: "screen", id: "features" },
                h("h1", null, "Choose your experience"),
                h("div", { id: "subtitle" }, "What kind of Anura user are you?"),
                h("label", { class: "matter-checkbox" },
                    h("input", { type: "checkbox", "bind:checked": use(this.state.offlineEnabled) }),
                    h("span", null, "Offline Functionality")),
                h("div", { class: "sub" },
                    h("span", { class: "material-symbols-outlined" }, "info"),
                    "\u00A0This allows you to use AnuraOS without an internet connection."),
                h("br", null),
                h("label", { class: "matter-checkbox" },
                    h("input", { type: "checkbox", "bind:checked": use(this.state.v86Enabled) }),
                    h("span", null, "Linux Emulation")),
                h("div", { class: "sub" },
                    h("span", { class: "material-symbols-outlined" }, "info"),
                    "\u00A0This allows you to run Linux applications on AnuraOS."),
                h("br", null),
                h("label", { class: "matter-checkbox" },
                    h("input", { type: "checkbox", "bind:checked": use(this.state.localfsdriver) }),
                    h("span", null, "Experimental OPFS Driver")),
                h("div", { class: "sub" },
                    h("span", { class: "material-symbols-outlined" }, "info"),
                    "\u00A0Use experimental OPFS based filesystem driver. Comes with a speed improvement at the cost of system stability."),
                h("br", null),
                h("div", { id: "size", class: "sub" },
                    h("span", { class: "material-symbols-outlined" }, "download"),
                    "\u00A0",
                    use(this.state.dlsize),
                    " download"),
                h("div", { class: "sub" },
                    h("span", { class: "material-symbols-outlined" }, "info"),
                    "\u00A0These features can always be enabled in Settings."),
                h("div", { id: "gridContent" },
                    h("img", { id: "animation", src: "assets/oobe/checking_for_update.gif" }),
                    h("div", { id: "bottomButtons" },
                        h("button", { "on:click": async () => {
                                anura.settings.set("x86-disabled", !this.state.v86Enabled);
                                anura.settings.set("use-sw-cache", this.state.offlineEnabled);
                                anura.settings.set("applist", [
                                    ...anura.settings.get("applist"),
                                    this.state.v86Enabled ? "anura.term" : "anura.ashell",
                                ]);
                                if (this.state.localfsdriver) {
                                    await window.idbKeyval.set("bootFromOPFS", true);
                                    navigator.serviceWorker.controller?.postMessage({
                                        anura_target: "anura.bootFromOPFS",
                                        value: true,
                                    });
                                }
                                this.nextStep();
                            }, class: "preferredButton" },
                            h("div", { style: {
                                    display: "flex",
                                    alignItems: "center",
                                    fontSize: "0.7rem!important",
                                } },
                                $if(use(this.state.v86Enabled), h("span", null, "Next"), h("span", null,
                                    h("span", null, "Finish"))),
                                $if(use(this.state.v86Enabled), h("span", { class: "material-symbols-outlined" }, "chevron_right")))))))),
            on: () => { },
        },
        {
            elm: (h("div", { class: "screen", id: "downloadingFiles" },
                h("div", { id: "assetsDiv", style: "display:none;" }),
                h("h1", null, "Downloading assets"),
                h("div", { id: "subtitle", style: "color: white;" }, "For the best experience, AnuraOS needs to download required assets."),
                h("img", { src: "/assets/oobe/spinner.gif" }),
                h("br", null),
                h("span", { id: "tracker" }))),
            on: async () => {
                await navigator.serviceWorker.controller.postMessage({
                    anura_target: "anura.cache",
                    value: anura.settings.get("use-sw-cache"),
                });
                this.state.color = "var(--material-bg)";
                this.state.text = "whitesmoke";
                if (!anura.settings.get("x86-disabled")) {
                    await anura.settings.set("x86-image", "alpine");
                    try {
                        await installx86();
                    }
                    catch (e) {
                        console.error("x86 install failed", e);
                        const outOfSpace = e?.name === "QuotaExceededError" || /quota/i.test(String(e));
                        anura.notifications.add({
                            title: outOfSpace
                                ? "Not enough storage for Linux"
                                : "Linux image download failed",
                            description: outOfSpace
                                ? "Chrome will not let this site store the 1 GB image. Free some space on the Chromebook, then click here to resume. Completed chunks are saved."
                                : "Your downloaded chunks are saved. Check your connection, then click here to reload and resume.",
                            timeout: 0,
                            callback: () => location.reload(),
                        });
                        return;
                    }
                }
                if (anura.settings.get("use-sw-cache"))
                    await preloadFiles();
                console.debug("Cached important files");
                this.complete();
            },
        },
    ];
    element = (h("div", { class: this.css, style: {
            backgroundColor: use(this.state.color),
            color: use(this.state.text),
        } },
        h("div", { id: "oobe-top" },
            h("div", { id: "content" }, use(this.state.step, (step) => this.steps[step].elm)))));
    nextStep() {
        this.state.step++;
        const step = this.steps[this.state.step];
        if (step.on)
            step.on();
    }
    async complete() {
        await anura.settings.set("oobe-complete", true);
        if (this.state.localfsdriver) {
            await anura.fs.promises.writeFile("/opfs/anura_settings.json", JSON.stringify(anura.settings.cache));
            window.location.reload(); // need to reboot to go through firstboot again if using new opfs driver
        }
        document.dispatchEvent(new Event("anura-login-completed"));
        this.element.remove();
    }
}
async function fetchWithRetry(urls, attempts = 3, expectedSize = 0) {
    let lastError;
    for (const url of urls.filter(Boolean)) {
        for (let attempt = 1; attempt <= attempts; attempt++) {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 60000);
            try {
                const response = await fetch(url, {
                    cache: "no-store",
                    signal: controller.signal,
                });
                if (!response.ok) {
                    throw new Error(`HTTP ${response.status}`);
                }
                const blob = await response.blob();
                if (blob.size === 0) {
                    throw new Error("empty response");
                }
                if (expectedSize && blob.size !== expectedSize) {
                    throw new Error(`got ${blob.size} bytes, expected ${expectedSize}`);
                }
                return blob;
            }
            catch (e) {
                lastError = e;
                console.warn(`download failed (${attempt}/${attempts})`, url, e);
                if (attempt < attempts)
                    await sleep(600 * attempt);
            }
            finally {
                clearTimeout(timer);
            }
        }
    }
    throw lastError || new Error("download failed");
}
async function installx86(tracker = document.getElementById("tracker")) {
    console.debug("installing x86");
    try {
        await anura.fs.promises.mkdir("/boot");
    }
    catch (e) {
        // Resuming after a failed install leaves /boot in place. Filer's
        // mkdir throws a confusing TypeError when the directory exists.
        const stat = await anura.fs.promises.stat("/boot").catch(() => null);
        if (!stat || !stat.isDirectory())
            throw e;
    }
    const x86image = anura.settings.get("x86-image");
    const image = anura.config.x86[x86image];
    tracker.innerText = "Downloading x86 kernel";
    const bzimage = await fetchWithRetry([
        image.bzimage,
        image["bzimage-fallback"],
        image["bzimage-fallback-2"],
        image["bzimage-fallback-3"],
    ]);
    anura.fs.writeFile("/boot/bzimage", Filer.Buffer(await bzimage.arrayBuffer()));
    tracker.innerText = "Downloading x86 initrd";
    const initrd = await fetchWithRetry([
        image.initrd,
        image["initrd-fallback"],
        image["initrd-fallback-2"],
        image["initrd-fallback-3"],
    ]);
    anura.fs.writeFile("/boot/initrd.img", Filer.Buffer(await initrd.arrayBuffer()));
    if (typeof image.rootfs === "string") {
        const urls = [
            image.rootfs,
            image["rootfs-fallback"],
            image["rootfs-fallback-2"],
            image["rootfs-fallback-3"],
        ].filter((url) => typeof url === "string");
        const blob = await fetchWithRetry(urls);
        //@ts-ignore
        await anura.x86hdd.loadfile(blob);
    }
    else if (image.rootfs) {
        console.debug("fetching");
        const chunkSize = Number(image["rootfs-chunk-size"]) || 16 * 1024 * 1024;
        const totalSize = Number(image["rootfs-size"]) ||
            image.rootfs.length * chunkSize;
        const signature = `${x86image}:${totalSize}:${chunkSize}:${image.rootfs[0]}:${image.rootfs[image.rootfs.length - 1]}`;
        // Ask Chrome to keep the 1 GiB image instead of evicting it when the
        // Chromebook gets low on space.
        if (navigator.storage?.persist) {
            try {
                await navigator.storage.persist();
            }
            catch (e) {
                console.debug("storage.persist failed", e);
            }
        }
        const already = await anura.x86hdd.beginInstall(totalSize, signature);
        const remaining = [];
        for (let i = 0; i < image.rootfs.length; i++) {
            if (!already.has(i))
                remaining.push(i);
        }
        let next = 0;
        let doneSoFar = already.size;
        let failed = false;
        if (already.size) {
            console.debug(`resuming install: ${already.size}/${image.rootfs.length} chunks already written`);
            tracker.innerHTML = `Resuming x86 rootfs. ${already.size}/${image.rootfs.length} chunks already installed`;
        }
        // Two chunks at a time keeps peak memory low on 4 GB Chromebooks.
        const concurrency = Math.min(2, remaining.length);
        const urlsFor = (assigned) => [
            image.rootfs[assigned],
            image["rootfs-fallback"]?.[assigned],
            image["rootfs-fallback-2"]?.[assigned],
            image["rootfs-fallback-3"]?.[assigned],
        ];
        const worker = async () => {
            while (!failed) {
                const position = next++;
                if (position >= remaining.length)
                    return;
                const assigned = remaining[position];
                const expectedSize = Math.min(chunkSize, totalSize - assigned * chunkSize);
                try {
                    const blob = await fetchWithRetry(urlsFor(assigned), 3, expectedSize);
                    await anura.x86hdd.writeChunk(assigned, blob, chunkSize, totalSize);
                    doneSoFar++;
                    tracker.innerHTML = `Downloading x86 rootfs. Chunk ${doneSoFar}/${image.rootfs.length} done`;
                    console.debug(image.rootfs.length - doneSoFar + " chunks to go");
                }
                catch (e) {
                    failed = true;
                    console.error("Error on chunk " + assigned, e);
                    throw e;
                }
            }
        };
        try {
            await Promise.all(Array.from({ length: concurrency }, worker));
        }
        catch (e) {
            throw new Error(`x86 rootfs download failed: ${e.message}`);
        }
        if (failed)
            throw new Error("x86 rootfs download failed");
        tracker.innerText = "Finalizing x86 rootfs";
        await anura.x86hdd.completeInstall();
    }
    console.debug("done");
}
async function preloadFiles(tracker = document.getElementById("tracker")) {
    try {
        const list = await (await fetch("/cache-load.json")).json();
        /*
         * The list has a few items that aren't exactly real
         * as a result of the developers schizophrenia.
         * Because of this, there will be a few errors on the fetch.
         * These can safely be ignored, just like the voices in
         * the developers head.
         */
        const chunkSize = 10;
        const promises = [];
        let i = 0;
        for (const item in list) {
            promises.push(fetch("/" + String(list[item]).replace(/^\/+/, "")));
            if (Number(item) % chunkSize === chunkSize - 1) {
                await Promise.all(promises);
            }
            tracker.innerText = `Downloading anura system files, chunk ${i}/${list.length}`;
            i++;
        }
        await Promise.all(promises);
    }
    catch (e) {
        console.warn("error durring oobe preload", e);
    }
}
//# sourceMappingURL=OobeView.js.map