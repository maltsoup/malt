"use strict";
class Settings {
    cache = {};
    fs;
    constructor(fs, inital) {
        this.fs = fs;
        this.cache = inital;
        navigator.serviceWorker.ready.then((isReady) => {
            // During an update the old worker can be gone before the new one
            // activates; the SW asks clients to re-init in that case.
            isReady.active?.postMessage({
                anura_target: "anura.cache",
                value: this.cache["use-sw-cache"],
            });
            console.debug("ANURA-SW: For this boot, cache will be " +
                (this.cache["use-sw-cache"] ? "enabled" : "disabled"));
        });
    }
    static async new(fs, defaultsettings) {
        const configuredWisp = defaultsettings["wisp-url"];
        const initial = defaultsettings;
        if (!initial["i-am-a-true-gangsta"]) {
            initial["i-am-a-true-gangsta"] = false;
        }
        if (!initial["wisp-url"]) {
            let url = "";
            if (location.protocol == "https:") {
                url += "wss://";
            }
            else {
                url += "ws://";
            }
            url += window.location.origin.split("://")[1];
            url += "/";
            initial["wisp-url"] = url;
        }
        if (!initial["x86-memory"]) {
            initial["x86-memory"] = 512;
        }
        if (!initial["wallpaper-fit"]) {
            initial["wallpaper-fit"] = "cover";
        }
        if (!initial["wallpaper-contain-color"]) {
            initial["wallpaper-contain-color"] = "#000000";
        }
        if (!initial["theme"]) {
            initial["theme"] = new Theme();
        }
        if (!initial["user-xapps"]) {
            initial["user-xapps"] = [];
        }
        if (!initial["disable-regedit-warning"]) {
            initial["disable-regedit-warning"] = false;
        }
        let saveSettings = false;
        try {
            const raw = await fs.promises.readFile("/anura_settings.json");
            // This Uint8Array is actuallly a buffer, so JSON.parse can handle it
            Object.assign(initial, JSON.parse(raw));
        }
        catch (e) {
            saveSettings = true;
        }
        // Existing installs still point at freewisp, which drops idle
        // connections. Move them to the configured Wisp once; the fallback
        // list keeps freewisp for networks that block the new default.
        if (!initial["wisp-migrated-v2"]) {
            initial["wisp-migrated-v2"] = true;
            saveSettings = true;
            if (initial["wisp-url"] === "wss://wisp.freewisp.org/" &&
                configuredWisp &&
                configuredWisp !== initial["wisp-url"]) {
                initial["wisp-url"] = configuredWisp;
            }
        }
        if (saveSettings) {
            fs.writeFile("/anura_settings.json", JSON.stringify(initial));
        }
        return new Settings(fs, initial);
    }
    get(prop) {
        return this.cache[prop];
    }
    has(prop) {
        return prop in this.cache;
    }
    async set(prop, val, subprop) {
        console.debug("Setting " + prop + " to " + val);
        if (subprop) {
            this.cache[prop][subprop] = val;
        }
        else {
            this.cache[prop] = val;
        }
        this.save();
    }
    async save() {
        console.debug("Saving settings to fs", this.cache);
        await this.fs.promises.writeFile("/anura_settings.json", JSON.stringify(this.cache));
    }
    async remove(prop, subprop) {
        console.warn("anura.settings.remove() is a debug feature, and should not be used outside of development.");
        if (subprop) {
            delete this.cache[prop][subprop];
        }
        else {
            delete this.cache[prop];
        }
        this.save();
    }
}
//# sourceMappingURL=Settings.js.map