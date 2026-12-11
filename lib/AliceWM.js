"use strict";
/**
 * the purpose of the following code is to give a demo of
 * how to realize the floating dialog using javascript.
 *It was written without any consideration of cross-browser compatibility,
 * and it can be run successfully under the firefox 3.5.7.
 *
 * nope nope this code has NOT been stolen rafflesia did NOT make it :thumbsup:
 */
const minimizedSnappedWindows = [];
const snappedWindows = [];
let splitBar = null;
class WindowInformation {
    title;
    height;
    width;
    minwidth;
    minheight;
    resizable;
    args;
}
class WMWindow extends EventTarget {
    app;
    element;
    content;
    maximized;
    oldstyle;
    dragging = false;
    dragForceX;
    dragForceY;
    originalLeft;
    originalTop;
    resizable;
    width;
    height;
    mouseLeft;
    mouseTop;
    wininfo;
    state;
    onfocus = () => { };
    onresize = () => { };
    onclose = () => { };
    onmaximize = () => { };
    onsnap = () => { };
    onunmaximize = () => { };
    snapped = false;
    clampWindows;
    justresized = false;
    minimizing = false;
    mouseover = false;
    resizeMoveHandler = null;
    resizeEndHandler = null;
    get title() {
        if (!this.state.title && this.app) {
            return this.app.name;
        }
        return this.state.title;
    }
    set title(title) {
        this.state.title = title;
    }
    #args;
    get args() {
        return this.#args;
    }
    maximizeImg;
    maximizeSvg;
    restoreSvg;
    constructor(wininfo, app) {
        super();
        this.app = app;
        this.#args = wininfo.args || [];
        this.wininfo = wininfo;
        this.state = $state({
            title: wininfo.title,
        });
        this.resizable = wininfo.resizable || true;
        this.clampWindows = !!anura.settings.get("clampWindows");
        this.maximizeSvg = (h("svg", { xmlns: "http://www.w3.org/2000/svg", "xmlns:xlink": "http://www.w3.org/1999/xlink", width: "12px", height: "12px", viewBox: "0 0 12 12", version: "1.1" },
            h("g", { id: "surface1" },
                h("path", { style: " stroke:none;fill-rule:evenodd;fill-opacity:1;", d: "M 11.5 0.5 L 11.5 11.5 L 0.5 11.5 L 0.5 0.5 Z M 10 10 L 2 10 L 2 2 L 10 2 Z M 10 10 " }))));
        this.restoreSvg = (h("svg", { xmlns: "http://www.w3.org/2000/svg", "xmlns:xlink": "http://www.w3.org/1999/xlink", width: "12px", height: "12px", viewBox: "0 0 12 12", version: "1.1" },
            h("g", { id: "surface1" },
                h("path", { style: " stroke:none;fill-rule:evenodd;fill-opacity:1;", d: "M 11.5 8 L 4 8 L 4 0.5 L 11.5 0.5 Z M 5.5 6.5 L 5.5 2 L 10 2 L 10 6.5 Z M 2 4 L 0.5 4 L 0.5 11.5 L 8 11.5 L 8 10 L 2 10 Z M 2 4 " }))));
        this.element = (h("div", { class: "aliceWMwin opacity0", style: `
                    width: ${wininfo.width};
                    height: ${wininfo.height};
                    ${anura.platform.type === "mobile" ? "top: 5px!important; left: 5px!important;" : ""}
                `, "on:pointerover": () => {
                this.mouseover = true;
            }, "on:pointerout": () => {
                this.mouseover = false;
            }, "on:pointerdown": this.focus.bind(this) },
            (this.resizable && (h("div", { class: "resizers" },
                h("div", { class: "resize-edge left" }),
                h("div", { class: "resize-edge right" }),
                h("div", { class: "resize-edge top" }),
                h("div", { class: "resize-edge bottom" }),
                h("div", { class: "resize-corner top-left" }),
                h("div", { class: "resize-corner top-right" }),
                h("div", { class: "resize-corner bottom-left" }),
                h("div", { class: "resize-corner bottom-right" })))) ||
                "",
            h("div", { class: "title", "on:pointerdown": (evt) => {
                    deactivateFrames();
                    if (anura.platform.type !== "mobile") {
                        this.dragging = true;
                        this.originalLeft = this.element.offsetLeft;
                        this.originalTop = this.element.offsetTop;
                        this.mouseLeft = evt.clientX;
                        this.mouseTop = evt.clientY;
                    }
                }, "on:pointerup": (evt) => {
                    reactivateFrames();
                    if (this.dragging) {
                        this.handleDrag(evt);
                        this.dragging = false;
                    }
                }, "on:dblclick": () => {
                    this.maximize();
                }, "on:pointermove": (evt) => {
                    // do the dragging during the mouse move
                    if (this.dragging) {
                        this.handleDrag(evt);
                    }
                } },
                h("div", { class: "titleContent" }, use(this.state.title)),
                h("button", { class: "windowButton minimize", "on:click": () => {
                        this.minimizing = true;
                        this.minimize();
                    } },
                    h("svg", { xmlns: "http://www.w3.org/2000/svg", "xmlns:xlink": "http://www.w3.org/1999/xlink", width: "12px", height: "12px", viewBox: "0 0 12 12", version: "1.1" },
                        h("g", { id: "surface1" },
                            h("path", { style: " stroke:none;fill-rule:evenodd;fill-opacity:1;", d: "M 0.5 10 L 11.5 10 L 11.5 11.5 L 0.5 11.5 Z M 0.5 10 " })))),
                h("button", { class: "windowButton maximize", "on:click": this.maximize.bind(this) }, (this.maximizeImg = this.maximizeSvg)),
                h("button", { class: "windowButton close", "on:click": this.close.bind(this) },
                    h("svg", { xmlns: "http://www.w3.org/2000/svg", "xmlns:xlink": "http://www.w3.org/1999/xlink", width: "12px", height: "12px", viewBox: "0 0 12 12", version: "1.1" },
                        h("g", { id: "surface1" },
                            h("path", { style: " stroke:none;fill-rule:evenodd;fill-opacity:1;", d: "M 11.5 1.609375 L 10.390625 0.5 L 6 4.890625 L 1.609375 0.5 L 0.5 1.609375 L 4.890625 6 L 0.5 10.390625 L 1.609375 11.5 L 6 7.109375 L 10.390625 11.5 L 11.5 10.390625 L 7.109375 6 Z M 11.5 1.609375 " }))))),
            (this.content = (h("div", { class: "content", style: "width: 100%; padding:0; margin:0;" })))));
        this.width = parseFloat(getComputedStyle(this.element, null)
            .getPropertyValue("width")
            .replace("px", ""));
        this.height = parseFloat(getComputedStyle(this.element, null)
            .getPropertyValue("height")
            .replace("px", ""));
        this.onDocumentPointerMove = (evt) => {
            if (this.dragging) {
                this.handleDrag(evt);
            }
        };
        document.addEventListener("pointermove", this.onDocumentPointerMove);
        // a very elegant way of detecting if the user clicked on an iframe inside of the window. credit to https://gist.github.com/jaydson/1780598
        this.onWindowBlur = () => {
            if (this.mouseover) {
                this.focus();
            }
        };
        window.addEventListener("blur", this.onWindowBlur);
        this.onWindowResize = async () => {
            if (this.maximized || this.snapped) {
                this.remaximize();
            }
        };
        window.addEventListener("resize", this.onWindowResize);
        // finish the dragging when release the mouse button
        this.onDocumentPointerUp = (evt) => {
            reactivateFrames();
            const snapPreview = document.getElementById("snapPreview");
            if (snapPreview) {
                snapPreview.style.opacity = "0";
                setTimeout(() => {
                    snapPreview.remove();
                }, 200);
            }
            evt = evt || window.event;
            if (this.dragging) {
                this.handleDrag(evt);
                if (this.clampWindows) {
                    const forceX = this.dragForceX;
                    const forceY = this.dragForceY;
                    this.dragForceX = 0;
                    this.dragForceY = 0;
                    const snapDirection = this.getSnapDirection(forceX, forceY);
                    if (snapDirection) {
                        this.snap(snapDirection);
                    }
                }
                this.dragging = false;
            }
        };
        document.addEventListener("pointerup", this.onDocumentPointerUp);
        const resizers = [
            //@ts-ignore
            ...this.element.querySelectorAll(".resize-corner"),
            //@ts-ignore
            ...this.element.querySelectorAll(".resize-edge"),
        ];
        const minimum_size = 20;
        let original_width = 0;
        let original_height = 0;
        let original_x = 0;
        let original_y = 0;
        let original_mouse_x = 0;
        let original_mouse_y = 0;
        let sentResize = false;
        for (let i = 0; i < resizers.length; i++) {
            const currentResizer = resizers[i];
            currentResizer.addEventListener("pointerdown", (e) => {
                e.preventDefault();
                if (anura.platform.type === "mobile")
                    return;
                original_width = parseFloat(getComputedStyle(this.element, null)
                    .getPropertyValue("width")
                    .replace("px", ""));
                original_height = parseFloat(getComputedStyle(this.element, null)
                    .getPropertyValue("height")
                    .replace("px", ""));
                deactivateFrames();
                original_x = this.element.getBoundingClientRect().left;
                original_y = this.element.getBoundingClientRect().top;
                original_mouse_x = e.pageX;
                original_mouse_y = e.pageY;
                if (this.resizeMoveHandler) {
                    window.removeEventListener("pointermove", this.resizeMoveHandler);
                }
                if (this.resizeEndHandler) {
                    window.removeEventListener("pointerup", this.resizeEndHandler);
                }
                const endResize = () => {
                    reactivateFrames();
                    window.removeEventListener("pointermove", resize);
                    window.removeEventListener("pointerup", endResize);
                    this.resizeMoveHandler = null;
                    this.resizeEndHandler = null;
                    this.element.classList.remove("resizing");
                    if (!sentResize) {
                        this.dispatchEvent(new MessageEvent("resize", {
                            data: {
                                width: this.width,
                                height: this.height,
                            },
                        }));
                        // TODO: Sometimes attempting to resize just does nothing?
                        // This if statement blocks against an error being spit out, but there is a bug here
                        if (typeof this.onresize === "function") {
                            this.onresize(this.width, this.height);
                            sentResize = true;
                        }
                    }
                };
                this.resizeMoveHandler = resize;
                this.resizeEndHandler = endResize;
                this.element.classList.add("resizing");
                window.addEventListener("pointermove", resize);
                window.addEventListener("pointerup", endResize);
            });
            const resize = (e) => {
                this.dragForceX = 0;
                this.dragForceY = 0;
                const pageX = e.pageX;
                const pageY = e.pageY;
                sentResize = false;
                if (this.maximized) {
                    this.unmaximize();
                }
                if (this.snapped) {
                    if (splitBar) {
                        return;
                    }
                    const direction = this.getSnapDirectionFromPosition(original_x, original_width);
                    if ((direction === "left" &&
                        !currentResizer.classList.contains("right")) ||
                        (direction === "right" &&
                            !currentResizer.classList.contains("left"))) {
                        return;
                    }
                }
                if (currentResizer.classList.contains("bottom-right")) {
                    const width = original_width + (pageX - original_mouse_x);
                    const height = original_height + (pageY - original_mouse_y);
                    if (width > minimum_size) {
                        this.element.style.width = width + "px";
                    }
                    if (height > minimum_size) {
                        this.element.style.height = height + "px";
                    }
                }
                else if (currentResizer.classList.contains("bottom-left")) {
                    const height = original_height + (pageY - original_mouse_y);
                    const width = original_width - (pageX - original_mouse_x);
                    if (height > minimum_size) {
                        this.element.style.height = height + "px";
                    }
                    if (width > minimum_size) {
                        this.element.style.width = width + "px";
                        this.element.style.left =
                            original_x + (pageX - original_mouse_x) + "px";
                    }
                }
                else if (currentResizer.classList.contains("top-right")) {
                    const width = original_width + (pageX - original_mouse_x);
                    const height = original_height - (pageY - original_mouse_y);
                    if (width > minimum_size) {
                        this.element.style.width = width + "px";
                    }
                    if (height > minimum_size) {
                        this.element.style.height = height + "px";
                        this.element.style.top =
                            original_y + (pageY - original_mouse_y) + "px";
                    }
                }
                else if (currentResizer.classList.contains("top-left")) {
                    const width = original_width - (pageX - original_mouse_x);
                    const height = original_height - (pageY - original_mouse_y);
                    if (width > minimum_size) {
                        this.element.style.width = width + "px";
                        this.element.style.left =
                            original_x + (pageX - original_mouse_x) + "px";
                    }
                    if (height > minimum_size) {
                        this.element.style.height = height + "px";
                        this.element.style.top =
                            original_y + (pageY - original_mouse_y) + "px";
                    }
                }
                else if (currentResizer.classList.contains("left")) {
                    const width = original_width - (pageX - original_mouse_x);
                    if (width > minimum_size) {
                        this.element.style.width = width + "px";
                        this.element.style.left =
                            original_x + (pageX - original_mouse_x) + "px";
                    }
                }
                else if (currentResizer.classList.contains("right")) {
                    const width = original_width + (pageX - original_mouse_x);
                    if (width > minimum_size) {
                        this.element.style.width = width + "px";
                    }
                }
                else if (currentResizer.classList.contains("top")) {
                    const width = original_height - (pageY - original_mouse_y);
                    if (width > minimum_size) {
                        this.element.style.height = width + "px";
                        this.element.style.top =
                            original_y + (pageY - original_mouse_y) + "px";
                    }
                }
                else if (currentResizer.classList.contains("bottom")) {
                    const height = original_height + (pageY - original_mouse_y);
                    if (height > minimum_size) {
                        this.element.style.height = height + "px";
                    }
                }
                this.width = parseFloat(getComputedStyle(this.element, null)
                    .getPropertyValue("width")
                    .replace("px", ""));
                this.height = parseFloat(getComputedStyle(this.element, null)
                    .getPropertyValue("height")
                    .replace("px", ""));
            };
        }
        if (!anura.settings.get("disable-animation"))
            this.element.classList.add("scaletransition");
        if (anura.platform.type === "mobile") {
            this.maximize();
        }
        setTimeout(() => this.element.classList.remove("opacity0"), 10);
        this.pid = anura.processes.state.procs.length;
        anura.processes.register(this);
    }
    handleDrag(evt) {
        const clientX = evt.clientX;
        const clientY = evt.clientY;
        const offsetX = this.originalLeft + clientX - this.mouseLeft;
        const offsetY = this.originalTop + clientY - this.mouseTop;
        if (this.clampWindows) {
            const newOffsetX = Math.min(window.innerWidth - this.element.clientWidth, Math.max(0, offsetX));
            const newOffsetY = Math.min(window.innerHeight - 49 - this.element.clientHeight, Math.max(0, offsetY));
            this.element.style.left = newOffsetX + "px";
            this.element.style.top = newOffsetY + "px";
            if (offsetX !== newOffsetX || offsetY !== newOffsetY) {
                this.dragForceX = Math.abs(offsetX - newOffsetX);
                this.dragForceY = Math.abs(offsetY - newOffsetY);
                const snapDirection = this.getSnapDirection(this.dragForceX, this.dragForceY);
                if (snapDirection) {
                    const preview = document.getElementById("snapPreview");
                    if (!preview) {
                        document.body.appendChild(this.snapPreview(snapDirection));
                    }
                    else {
                        const direction = preview.classList[0]?.split("-")[1];
                        if (direction !== snapDirection) {
                            preview.remove();
                            document.body.appendChild(this.snapPreview(snapDirection));
                        }
                    }
                }
            }
            else {
                this.dragForceX = 0;
                this.dragForceY = 0;
                const preview = document.getElementById("snapPreview");
                if (preview) {
                    preview.style.opacity = "0";
                    setTimeout(() => {
                        preview.remove();
                    }, 200);
                }
            }
        }
        else {
            this.element.style.left = offsetX + "px";
            this.element.style.top = offsetY + "px";
        }
        if (this.maximized || this.snapped) {
            this.unmaximize();
            this.originalLeft = this.element.offsetLeft;
            this.originalTop = this.element.offsetTop;
            this.mouseLeft = clientX;
            this.mouseTop = clientY;
        }
    }
    focus() {
        this.element.style.setProperty("z-index", (getHighestZindex() + 1).toString());
        normalizeZindex();
        this.dispatchEvent(new Event("focus"));
        this.onfocus();
    }
    close() {
        anura.processes.remove(this.pid);
        document.removeEventListener("pointermove", this.onDocumentPointerMove);
        document.removeEventListener("pointerup", this.onDocumentPointerUp);
        window.removeEventListener("blur", this.onWindowBlur);
        window.removeEventListener("resize", this.onWindowResize);
        if (this.resizeMoveHandler) {
            window.removeEventListener("pointermove", this.resizeMoveHandler);
            this.resizeMoveHandler = null;
        }
        if (this.resizeEndHandler) {
            window.removeEventListener("pointerup", this.resizeEndHandler);
            this.resizeEndHandler = null;
        }
        this.element.classList.remove("resizing");
        if (typeof taskbar !== "undefined") {
            taskbar.maximizedWins = taskbar.maximizedWins.filter((win) => win !== this);
            taskbar.updateRadius();
        }
        const snappedIndex = snappedWindows.findIndex((x) => x.window === this);
        if (snappedIndex !== -1)
            snappedWindows.splice(snappedIndex, 1);
        const minimizedSnappedIndex = minimizedSnappedWindows.findIndex((x) => x.window === this);
        if (minimizedSnappedIndex !== -1)
            minimizedSnappedWindows.splice(minimizedSnappedIndex, 1);
        if (splitBar && (splitBar.leftWindow === this || splitBar.rightWindow === this)) {
            WMSplitBar.prototype.cleanup();
        }
        if (!anura.settings.get("disable-animation"))
            this.element.classList.add("scaletransition");
        this.dispatchEvent(new Event("close"));
        this.onclose();
        this.element.classList.add("opacity0");
        this.element.style.pointerEvents = "none";
        let finished = false;
        let finishResolve = null;
        let closingPromise = null;
        const finish = () => {
            if (finished)
                return;
            finished = true;
            try {
                if (window.__maltFirefoxClosing === closingPromise) {
                    window.__maltFirefoxClosing = null;
                }
            }
            catch { }
            if (finishResolve) {
                finishResolve();
                finishResolve = null;
            }
            this.unloadFrames();
            this.element.remove();
            // TODO, Remove this and make it an event
            anura.removeStaleApps();
        };
        let shutdownFrame = null;
        for (const frame of this.content.querySelectorAll("iframe")) {
            try {
                if (typeof frame.contentWindow?.__maltFirefoxShutdown === "function") {
                    shutdownFrame = frame;
                    break;
                }
            }
            catch { }
        }
        if (!shutdownFrame) {
            setTimeout(finish, 200);
        }
        else {
            // LSNG writes localStorage to the OPFS profile five seconds after
            // a write. Keep the (invisible) Gecko instance alive briefly so
            // that write can finish; the host-side shutdown flushes prefs and
            // the tab list immediately. Hide the window from the taskbar and
            // block a second Gecko instance until this one is gone.
            const hold = 6500;
            const started = Date.now();
            try {
                const windows = this.app?.windows;
                const index = windows ? windows.indexOf(this) : -1;
                if (index !== -1) {
                    windows.splice(index, 1);
                }
                taskbar.updateTaskbar();
                alttab.update();
            }
            catch { }
            closingPromise = new Promise((resolve) => {
                finishResolve = resolve;
            });
            window.__maltFirefoxClosing = closingPromise;
            const timer = setTimeout(finish, hold + 1000);
            const finishSoon = () => {
                clearTimeout(timer);
                const left = hold - (Date.now() - started);
                if (left > 0) {
                    setTimeout(finish, left);
                }
                else {
                    finish();
                }
            };
            try {
                Promise.resolve(shutdownFrame.contentWindow.__maltFirefoxShutdown()).then(finishSoon, finishSoon);
            }
            catch {
                finishSoon();
            }
        }
    }
    unloadFrames() {
        for (const frame of this.content.querySelectorAll("iframe")) {
            try {
                frame.src = "about:blank";
            }
            catch { }
            frame.remove();
        }
    }
    togglemaximize() {
        if (!this.maximized) {
            this.maximize();
        }
        else {
            this.unmaximize();
        }
    }
    maximize() {
        if (this.maximized || this.snapped) {
            // Unmaximize if already maximized (this will be done anyways) because titlebar click
            return;
        }
        this.dispatchEvent(new Event("maximize"));
        this.onmaximize();
        this.oldstyle = this.element.getAttribute("style");
        const width = window.innerWidth ||
            document.documentElement.clientWidth ||
            document.body.clientWidth;
        const height = window.innerHeight ||
            document.documentElement.clientHeight ||
            document.body.clientHeight;
        if (!anura.settings.get("disable-animation"))
            this.element.classList.add("maxtransition");
        this.element.classList.add("scaletransition");
        this.element.style.top = "0";
        this.element.style.left = "0";
        this.element.style.width = `${width}px`;
        this.element.style.height = `${height - 49}px`;
        if (!anura.settings.get("disable-animation"))
            setTimeout(() => {
                this.element.classList.remove("maxtransition");
                this.element.classList.remove("scaletransition");
            }, 200);
        this.maximizeImg = this.restoreSvg;
        this.justresized = true;
        this.maximized = true;
        this.dispatchEvent(new MessageEvent("resize", {
            data: { width: this.width, height: this.height },
        }));
        this.onresize(this.width, this.height);
    }
    async unmaximize() {
        await sleep(10);
        if (this.snapped) {
            if (this.minimizing) {
                this.minimizing = false;
                return;
            }
            this.snapped = false;
            const thisSnappedWindow = snappedWindows.find((x) => x.window === this);
            snappedWindows.splice(snappedWindows.indexOf(thisSnappedWindow), 1);
            WMSplitBar.prototype.cleanup();
            this.maximizeImg = this.maximizeSvg;
            this.element.setAttribute("style", this.oldstyle);
            this.justresized = true;
            this.dispatchEvent(new MessageEvent("resize", {
                data: { width: this.width, height: this.height },
            }));
            this.onresize(this.width, this.height);
            return;
        }
        this.dispatchEvent(new Event("unmaximize"));
        this.onunmaximize();
        if (!anura.settings.get("disable-animation"))
            this.element.classList.add("maxtransition");
        this.element.classList.add("scaletransition");
        this.element.setAttribute("style", this.oldstyle);
        if (!anura.settings.get("disable-animation"))
            setTimeout(() => {
                this.element.classList.remove("maxtransition");
                this.element.classList.remove("scaletransition");
            }, 200);
        this.maximizeImg = this.maximizeSvg;
        await sleep(10); // Race condition as a feature
        this.justresized = true;
        this.maximized = false;
        this.dispatchEvent(new MessageEvent("resize", {
            data: { width: this.width, height: this.height },
        }));
        this.onresize(this.width, this.height);
    }
    async remaximize() {
        // Do not call the maximize event here, as we are just fixing the window size
        if (!(this.maximized || this.snapped)) {
            return;
        }
        const width = (window.innerWidth ||
            document.documentElement.clientWidth ||
            document.body.clientWidth) - 4;
        const height = window.innerHeight ||
            document.documentElement.clientHeight ||
            document.body.clientHeight;
        if (this.snapped) {
            splitBar?.splitWindowsAround(width / 2);
            this.element.style.height = `${height - 49}px`;
            return;
        }
        const oldwidth = parseFloat(this.element.style.width);
        const oldheight = parseFloat(this.element.style.height);
        // Determine if the change in size is higher than some threshold to prevent sluggish animations
        const animx = Math.abs(oldwidth - width) > 0.1 * Math.max(oldwidth, width) &&
            !anura.settings.get("disable-animation");
        const animy = Math.abs(oldheight - height) > 0.1 * Math.max(oldheight, height) &&
            !anura.settings.get("disable-animation");
        animx && this.element.classList.add("remaxtransitionx");
        animy && this.element.classList.add("remaxtransitiony");
        this.element.style.top = "0";
        this.element.style.left = "0";
        this.element.style.width = `${width}px`;
        this.element.style.height = `${height - 49}px`;
        animx &&
            setTimeout(() => {
                this.element.classList.remove("remaxtransitionx");
            }, 200);
        animy &&
            setTimeout(() => {
                this.element.classList.remove("remaxtransitiony");
            }, 200);
    }
    minimize() {
        if (this.snapped) {
            const thisSnappedWindow = snappedWindows.find((x) => x.window === this);
            minimizedSnappedWindows.push(thisSnappedWindow);
            snappedWindows.splice(snappedWindows.indexOf(thisSnappedWindow), 1);
            WMSplitBar.prototype.cleanup();
        }
        this.element.classList.add("opacity0");
        // This is to make sure that you cannot interact with the window while it is minimized
        setTimeout(() => {
            this.element.style.display = "none";
        }, 200);
    }
    unminimize() {
        if (this.element.style.display !== "none" ||
            !this.element.classList.contains("opacity0")) {
            return;
        }
        if (this.snapped) {
            const thisSnappedWindow = minimizedSnappedWindows.find((x) => x.window === this);
            if (!thisSnappedWindow) {
                this.snapped = false;
                this.unminimize();
                return;
            }
            snappedWindows.push(thisSnappedWindow);
            minimizedSnappedWindows.splice(minimizedSnappedWindows.indexOf(thisSnappedWindow), 1);
            const leftSnappedWindows = snappedWindows.filter((x) => x.direction === "left");
            const rightSnappedWindows = snappedWindows.filter((x) => x.direction === "right");
            if (thisSnappedWindow.direction === "left") {
                const otherLeftSnappedWindows = leftSnappedWindows.filter((x) => x.window !== this);
                otherLeftSnappedWindows.forEach((x) => {
                    x.window.minimize();
                });
                if (rightSnappedWindows.length === 1) {
                    WMSplitBar.prototype.cleanup(); // Just in case
                    const bar = new WMSplitBar(this, rightSnappedWindows[0].window);
                    const width = window.innerWidth ||
                        document.documentElement.clientWidth ||
                        document.body.clientWidth;
                    if (!anura.settings.get("disable-animation"))
                        bar.leftWindow.element.classList.add("remaxtransitionx");
                    bar.splitWindowsAround(width / 2);
                    if (!anura.settings.get("disable-animation"))
                        setTimeout(() => {
                            bar.leftWindow.element.classList.remove("remaxtransitionx");
                        }, 200);
                }
            }
            if (thisSnappedWindow.direction === "right") {
                const otherRightSnappedWindows = rightSnappedWindows.filter((x) => x.window !== this);
                otherRightSnappedWindows.forEach((x) => {
                    x.window.minimize();
                });
                if (leftSnappedWindows.length === 1) {
                    WMSplitBar.prototype.cleanup(); // Just in case
                    const bar = new WMSplitBar(leftSnappedWindows[0].window, this);
                    const width = window.innerWidth ||
                        document.documentElement.clientWidth ||
                        document.body.clientWidth;
                    if (!anura.settings.get("disable-animation"))
                        bar.leftWindow.element.classList.add("remaxtransitionx");
                    bar.splitWindowsAround(width / 2);
                    if (!anura.settings.get("disable-animation"))
                        setTimeout(() => {
                            bar.leftWindow.element.classList.remove("remaxtransitionx");
                        });
                }
            }
        }
        this.element.style.display = "";
        if (!anura.settings.get("disable-animation"))
            this.element.classList.add("scaletransition");
        setTimeout(() => {
            this.element.classList.remove("opacity0");
        }, 10);
    }
    snap(snapDirection) {
        this.dragging = false;
        this.oldstyle = this.element.getAttribute("style");
        const width = window.innerWidth ||
            document.documentElement.clientWidth ||
            document.body.clientWidth;
        const height = window.innerHeight ||
            document.documentElement.clientHeight ||
            document.body.clientHeight;
        let scaledWidth = width;
        if (snapDirection !== "top") {
            scaledWidth = width / 2;
            snappedWindows.forEach((x) => {
                if (x.direction === snapDirection) {
                    x.window.minimize();
                }
            });
            snappedWindows.push({
                window: this,
                direction: snapDirection,
            });
        }
        if (snappedWindows.find((x) => x.direction === "left") &&
            snappedWindows.find((x) => x.direction === "right") &&
            !splitBar &&
            snapDirection !== "top" &&
            snappedWindows[0]?.direction !== snappedWindows[1]?.direction) {
            const bar = new WMSplitBar(snappedWindows.find((x) => x.direction === "left").window, snappedWindows.find((x) => x.direction === "right").window);
            bar.splitWindowsAround(width / 2);
            if (!anura.settings.get("disable-animation"))
                setTimeout(() => {
                    bar.leftWindow.element.classList.remove("remaxtransitionx");
                }, 200);
        }
        this.dispatchEvent(new MessageEvent("snap", {
            data: { snapDirection: snapDirection },
        }));
        this.onsnap(snapDirection);
        switch (snapDirection) {
            case "left":
                this.element.style.width = scaledWidth - 4 + "px";
                this.element.style.height = height - 49 + "px";
                this.element.style.top = "0px";
                this.element.style.left = "0px";
                break;
            case "right":
                this.element.style.width = scaledWidth - 4 + "px";
                this.element.style.height = height - 49 + "px";
                this.element.style.top = "0px";
                this.element.style.left = scaledWidth + "px";
                break;
            case "top":
                this.maximize();
                this.dragging = false;
                return;
            case "ne":
                this.element.style.width = width / 2 + "px";
                this.element.style.height = (height - 49) / 2 + "px";
                this.element.style.top = "0px";
                this.element.style.left = width - this.element.clientWidth + "px";
                break;
            case "nw":
                this.element.style.width = width / 2 + "px";
                this.element.style.height = (height - 49) / 2 + "px";
                this.element.style.top = "0px";
                this.element.style.left = "0px";
                break;
            case "se":
                this.element.style.width = width / 2 + "px";
                this.element.style.height = (height - 49) / 2 + "px";
                this.element.style.top = height - 49 - this.element.clientHeight + "px";
                this.element.style.left = width - this.element.clientWidth + "px";
                break;
            case "sw":
                this.element.style.width = width / 2 + "px";
                this.element.style.height = (height - 49) / 2 + "px";
                this.element.style.top = height - 49 - this.element.clientHeight + "px";
                this.element.style.left = "0px";
                break;
        }
        this.dispatchEvent(new MessageEvent("resize", {
            data: { width: this.width, height: this.height },
        }));
        this.onresize(this.width, this.height);
        this.maximizeImg = this.restoreSvg;
        this.snapped = true;
    }
    getSnapDirection(forceX, forceY) {
        if (forceX > 20 && forceY > 20) {
            if (this.element.offsetLeft === 0 && this.element.offsetTop === 0) {
                return "nw";
            }
            if (this.element.offsetLeft + this.element.clientWidth ===
                window.innerWidth &&
                this.element.offsetTop === 0) {
                return "ne";
            }
            if (this.element.offsetTop + this.element.clientHeight ==
                window.innerHeight - 49 &&
                this.element.offsetLeft == 0) {
                return "sw";
            }
            if (this.element.offsetTop + this.element.clientHeight ==
                window.innerHeight - 49 &&
                this.element.offsetLeft + this.element.clientWidth == window.innerWidth) {
                return "se";
            }
        }
        if (forceX > 20) {
            if (this.element.offsetLeft == 0) {
                // Snap to left
                return "left";
            }
            // Snap to right
            return "right";
        }
        if (forceY > 20 && this.element.offsetTop == 0) {
            // Snap to top
            return "top";
        }
        return null;
    }
    getSnapDirectionFromPosition(left, width) {
        if (left === 0) {
            return "left";
        }
        const windowWidth = window.innerWidth ||
            document.documentElement.clientWidth ||
            document.body.clientWidth;
        if (left + width === windowWidth) {
            return "right";
        }
        return null;
    }
    snapPreview(side) {
        const width = window.innerWidth ||
            document.documentElement.clientWidth ||
            document.body.clientWidth;
        const height = window.innerHeight ||
            document.documentElement.clientHeight ||
            document.body.clientHeight;
        let scaledWidth = width;
        let scaledHeight = height;
        if (side !== "top") {
            scaledWidth = width / 2;
        }
        if (["ne", "nw", "se", "sw"].includes(side)) {
            scaledWidth = width / 2;
            scaledHeight = (height - 49) / 2;
        }
        let previewSide = side;
        if (["ne", "se"].includes(side)) {
            previewSide = "right";
        }
        else if (["nw", "sw"].includes(side)) {
            previewSide = "left";
        }
        const elem = (h("div", { class: `snapPreview-${side}`, id: "snapPreview", style: `${previewSide}: 0px; width: ${scaledWidth}px; height: ${scaledHeight}px; opacity: 0; ` }));
        setTimeout(() => {
            elem.style.removeProperty("opacity");
        }, 10);
        return elem;
    }
    pid;
    stdout = new ReadableStream();
    stdin = new WritableStream();
    stderr = new ReadableStream();
    kill = this.close;
    get alive() {
        return this.element.isConnected;
    }
}
class WMSplitBar {
    dragging = false;
    mouseLeft;
    originalLeft;
    leftWindow;
    rightWindow;
    element = (h("div", { id: "snapSplitBar", style: `background-color: rgba(0, 0, 0, 0)`, "on:mouseover": () => {
            this.fadeIn();
        }, "on:mouseout": () => {
            this.fadeOut();
        }, "on:pointerdown": (evt) => {
            deactivateFrames();
            this.dragging = true;
            this.mouseLeft = evt.clientX;
            this.originalLeft = this.element.offsetLeft;
        }, "on:pointerup": (evt) => {
            reactivateFrames();
            if (this.dragging) {
                this.handleDrag(evt);
                this.dragging = false;
            }
        } },
        h("div", null)));
    cleanup() {
        if (splitBar) {
            splitBar.instantRemove();
            splitBar = null;
        }
    }
    constructor(leftWindow, rightWindow) {
        this.cleanup();
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        splitBar = this;
        this.leftWindow = leftWindow;
        this.rightWindow = rightWindow;
        const width = window.innerWidth ||
            document.documentElement.clientWidth ||
            document.body.clientWidth;
        this.element.style.left = width / 2 - 4 + "px";
        this.element.style.zIndex = getHighestZindex() + "";
        document.body.appendChild(this.element);
        setTimeout(() => {
            this.element.style.removeProperty("background-color");
        }, 10);
        document.addEventListener("pointermove", (evt) => {
            if (this.dragging) {
                this.handleDrag(evt);
            }
        });
    }
    handleDrag(evt) {
        this.splitWindowsAround(
        // Add 4 to account for the center of the bar
        this.originalLeft + evt.clientX - this.mouseLeft + 4);
    }
    splitWindowsAround(x) {
        const width = window.innerWidth ||
            document.documentElement.clientWidth ||
            document.body.clientWidth;
        // Subtract 4 to account for the center of the bar
        this.element.style.left = x - 4 + "px";
        this.leftWindow.element.style.width = x - 4 + "px";
        this.leftWindow.element.style.left = "0px";
        this.rightWindow.element.style.width = width - x - 4 + "px";
        this.rightWindow.element.style.left = x + "px";
    }
    fadeIn() {
        this.element.style.backgroundColor = "rgba(0, 0, 0, 1)";
    }
    fadeOut() {
        this.element.style.removeProperty("background-color");
    }
    remove() {
        this.dragging = false;
        this.element.style.backgroundColor = "rgba(0, 0, 0, 0)";
        setTimeout(() => {
            this.element.remove();
        }, 200);
    }
    instantRemove() {
        this.dragging = false;
        this.element.remove();
    }
}
// eslint-disable-next-line prefer-const
let AliceWM = {
    create: function (givenWinInfo, app) {
        // Default param
        let wininfo = {
            title: "",
            minheight: 40,
            minwidth: 40,
            width: "1000px",
            height: "500px",
            resizable: true,
        };
        // Param given in argument
        if (typeof givenWinInfo == "object")
            wininfo = givenWinInfo;
        if (typeof givenWinInfo == "string")
            // Only title given
            wininfo.title = givenWinInfo;
        const win = new WMWindow(wininfo, app);
        document.body.appendChild(win.element);
        win.focus();
        if (anura.platform.type !== "mobile") {
            center(win.element);
        }
        return win;
    },
};
function deactivateFrames() {
    let i;
    const frames = document.getElementsByTagName("iframe");
    for (i = 0; i < frames.length; ++i) {
        frames[i].style.pointerEvents = "none";
    }
}
function reactivateFrames() {
    let i;
    const frames = document.getElementsByTagName("iframe");
    for (i = 0; i < frames.length; ++i) {
        frames[i].style.pointerEvents = "auto";
    }
}
function getHighestZindex() {
    const allWindows = Array.from(document.querySelectorAll(".aliceWMwin"));
    let highestZindex = 0;
    for (const wmwindow of allWindows) {
        if (Number(wmwindow.style.getPropertyValue("z-index")) >= highestZindex)
            highestZindex = Number(wmwindow.style.getPropertyValue("z-index"));
    }
    return highestZindex;
}
async function normalizeZindex() {
    const allWindows = Array.from(document.querySelectorAll(".aliceWMwin"));
    let lowestZindex = 9999;
    for (const wmwindow of allWindows) {
        if (Number(wmwindow.style.getPropertyValue("z-index")) <= lowestZindex)
            lowestZindex = Number(wmwindow.style.getPropertyValue("z-index"));
    }
    const normalizeValue = lowestZindex - 1;
    for (const wmwindow of allWindows) {
        wmwindow.style.setProperty("z-index", (Number(wmwindow.style.getPropertyValue("z-index")) - normalizeValue).toString());
    }
}
/**
 * place the given dom element in the center of the browser window
 * @param {Object} element
 */
function center(element) {
    if (element) {
        element.style.left = (window.innerWidth - element.offsetWidth) / 2 + "px";
        element.style.top = (window.innerHeight - element.offsetHeight) / 2 + "px";
    }
}
//# sourceMappingURL=AliceWM.js.map