"use strict";
class Networking {
    bus;
    libcurl;
    libcurl_src = "/libs/libcurl/libcurl.mjs";
    libcurl_wasm = "/libs/libcurl/libcurl.wasm";
    external = {
        fetch: window.fetch, // Default until another thing is registered ig
    };
    WebSocket;
    Socket;
    TLSSocket;
    constructor(wisp_server, wisp_fallback) {
        this.wispServer = wisp_server;
        this.wispServers = [...new Set([wisp_server, wisp_fallback].filter(Boolean))];
        this.reconnectDelay = 2000;
        this.reconnectTimer = null;
        this.connecting = false;
        this.busReady = new Promise((resolve) => {
            this.resolveBus = resolve;
        });
        this.connectUpstream();
        //@ts-ignore
        import(this.libcurl_src).then(async (m) => {
            this.libcurl = m.libcurl;
            this.libcurl.load_wasm(this.libcurl_wasm);
            this.busReady.then(() => {
                this.libcurl.transport = this.bus.getFakeWSProxySocket();
            });
        });
        document.addEventListener("libcurl_load", () => {
            this.libcurl.set_websocket(this.activeWisp || wisp_server);
            this.external.fetch = this.libcurl.fetch;
            Object.assign(this, {
                WebSocket: this.libcurl.WebSocket,
                Socket: this.libcurl.WispConnection,
                TLSSocket: this.libcurl.TLSSocket,
            });
            console.debug("libcurl.js ready!");
        });
    }
    connectUpstream() {
        if (this.reconnectTimer || this.connecting)
            return;
        this.connecting = true;
        const urls = this.wispServers.length
            ? [...this.wispServers]
            : [this.wispServer];
        // Prefer the server that worked last time (important on school
        // networks where only the fallback is reachable).
        if (this.activeWisp && urls.includes(this.activeWisp)) {
            urls.splice(urls.indexOf(this.activeWisp), 1);
            urls.unshift(this.activeWisp);
        }
        const tryNext = async (index) => {
            if (index >= urls.length) {
                this.connecting = false;
                this.scheduleReconnect();
                return;
            }
            const url = urls[index];
            let ws;
            try {
                ws = await new Promise((resolve, reject) => {
                    const socket = new WebSocket(url);
                    const timer = setTimeout(() => {
                        try {
                            socket.close();
                        }
                        catch {
                            // ignore
                        }
                        reject(new Error(`timed out connecting to ${url}`));
                    }, 2500);
                    socket.addEventListener("open", () => {
                        clearTimeout(timer);
                        resolve(socket);
                    }, { once: true });
                    socket.addEventListener("error", () => {
                        clearTimeout(timer);
                        reject(new Error(`failed to connect to ${url}`));
                    }, { once: true });
                    socket.addEventListener("close", () => {
                        clearTimeout(timer);
                        reject(new Error(`closed while connecting to ${url}`));
                    }, { once: true });
                });
            }
            catch (e) {
                console.debug("wisp connection failed", url, e.message);
                return tryNext(index + 1);
            }
            this.connecting = false;
            this.reconnectDelay = 2000;
            this.activeWisp = url;
            const previous = this.activeSocket;
            this.activeSocket = ws;
            if (this.bus) {
                this.bus.setUpstreamProvider(ws);
            }
            else {
                this.bus = new WispBus(ws);
            }
            this.resolveBus?.(this.bus);
            console.debug("wisp upstream connected", url);
            // Retire the socket we replaced; its close event must not trigger
            // another reconnect now that a newer upstream is active.
            if (previous && previous !== ws) {
                try {
                    previous.close();
                }
                catch {
                    // ignore
                }
            }
            ws.addEventListener("close", () => {
                console.debug("wisp upstream closed", url);
                if (this.activeSocket !== ws)
                    return;
                this.activeSocket = null;
                this.scheduleReconnect();
            });
        };
        tryNext(0);
    }
    scheduleReconnect() {
        if (this.reconnectTimer)
            return;
        const delay = this.reconnectDelay;
        this.reconnectDelay = Math.min(this.reconnectDelay * 2, 30000);
        console.debug(`wisp upstream reconnecting in ${delay} ms`);
        this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            this.connectUpstream();
        }, delay);
    }
    loopback = {
        addressMap: new Map(),
        call: async (port, request) => {
            return await this.loopback.addressMap.get(port)(request);
        },
        set: async (port, handler) => {
            this.loopback.addressMap.set(port, handler);
        },
        deregister: async (port) => {
            this.loopback.addressMap.delete(port);
        },
    };
    fetch = async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input.toString());
        if (url.hostname === "localhost") {
            // we will assume if theres no port, its 80, god forbid it being 443
            const port = Number(url.port) || 80;
            let request;
            if (typeof input === "string" || input instanceof URL) {
                request = new Request(input, init);
            }
            else if (input instanceof Request) {
                request = input;
            }
            if (this.loopback.addressMap.has(port)) {
                return this.loopback.call(port, request);
            }
        }
        return this.external.fetch.call(this.libcurl ?? window, input, init);
    };
}
//# sourceMappingURL=Networking.js.map