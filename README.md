# Malt

A minimal private launcher: signed-out visitors see a fake DNS error until
they double-tap Ctrl (or tap twice on a touch-only device), then a flat dark
background with centered “coming soon” text and a white login button.
Signed-in visitors get app cards for unkernel, AnuraOS, xCloud, Meteor,
Geometry Dash, GTA V and Files.

## Files

- `index.html` — page markup.
- `styles.css` — flat dark theme.
- `auth.js` — homepage login UI and signed-in/out state.
- `auth-client.js` — shared Supabase client and safe `?next=` handling.
- `cover.js` — site-wide signed-out cover and signed-in fake-error disguise;
  stops the page and shows the fake DNS error until Ctrl is double-tapped.
  The Chrome error markup is inlined so drawing the cover never waits on a
  second request that a school filter or a busy connection could delay.
- `gate.js` — session check for the entry pages.
- `files.html` — the signed-in file storage page.
- `files.js` — storage UI and presigned upload/download handling.
- `gd/index.html` — local copy of the Geometry Dash webport page; its
  original base href loads the game assets from jsDelivr.
- `gta/index.html` — fake-error entry page for the GTA V web port. It draws
  the Chrome error cover in a shadow root and, after double-Ctrl, fetches the
  original `https://fiveplay.lol/v1.html` through the Wisp proxy and injects
  its styles, markup and scripts straight into this document (no frames at
  all). The service worker serves its `/b/` and `/data/` requests from the
  Hugging Face asset mirror first and falls back to `fiveplay.lol` through the
  same Wisp relay.
- `gta/proxy-worker.js` — dedicated module worker for the `/gta/` page. It
  loads libcurl.js (`libs/libcurl/`) and keeps an `HTTPSession` over
  `wss://wisp.freewisp.org/`, relaying the page fetch and any `/b/` or
  `/data/` files missing from the mirror over a MessagePort because service
  workers cannot open WebSockets themselves.
- `gta/upload-hf.py` — resumable downloader/uploader that mirrors the current
  upstream build and data set to the public Hugging Face dataset
  `maltsoup/gta5webport-assets` with the same `/b/` and `/data/` paths.
- `xcloud/index.html` — fake-error entry page for xCloud. It shows the
  local error page and loads the app into a hidden overlay after double-Ctrl.
- `xcloud/app.html` — self-hosted copy of the xCloud single-file build from
  `maltsoup/xCloud-single-file`; its API base points at
  `english.127broadband.net` instead of the page origin.
- `meteor/index.html` — loader for the METEORWEB single-file game. It
  downloads four slices from CDNs, then replaces itself with the game.
- `vendor/supabase.js` — vendored Supabase JS 2.120.0.
- `unkernel/` — the static unkernel build served at `/unkernel/`.
- `.nojekyll` — tells GitHub Pages to serve the files as-is.
- `CNAME` — custom domain (`malt.pepr.org`).

## Hosting

Hosted on GitHub Pages with the custom domain set to `malt.pepr.org`.
The current DNS record is:

| Type | Host | Target            |
| ---- | ---- | ----------------- |
| A    | malt | `185.199.108.153` |

GitHub recommends a CNAME to `maltsoup.github.io` for subdomains, but
the single A record above works and HTTPS is enabled. The other GitHub
Pages IPs are `185.199.109.153`, `185.199.110.153`, and
`185.199.111.153`.

## Login

The white **Log in** button opens two fields — username and password — and
authenticates against the `personal-archive` Supabase project
(`abpvncfdcdojvmnqbvpx`). Usernames are mapped to the email address
Supabase Auth expects in `auth.js` (`malt` → `malt@hot-shot.com`), so the
password is never stored in the page source. While signed in, the button
reads **Log out** and clears the session when clicked. Sessions are
remembered in this origin's `localStorage`.

The login panel also has a **Register** button below **Log in**; clicking it
shows that accounts are requested by adding `malths` on Discord. The
password field has an eye button to show or hide the password.

Once the signed-out cover is revealed, the homepage shows only “coming soon”
and the login button. After signing in, the unkernel, AnuraOS, xCloud,
Meteor, Geometry Dash, GTA V and Files cards appear and “coming soon”
disappears.
The login state is shared across the origin through Supabase's
`localStorage` session.

Every entry page — `/`, `/unkernel/` (including its probe pages), `/anura/`,
`/files.html`, `/browser/`, `/xcloud/`, `/gta/`, `/meteor/` and `/gd/` — checks for a
stored session before its own scripts run. Without one, `cover.js` appends a
full-screen copy of the fake `ERR_NAME_NOT_RESOLVED` page and calls
`window.stop()`, so the real page body, game bundles and downloads never
start. Double-tap Ctrl on the cover (or tap the page twice on a touch-only
device) to open `/?login=1`; the login dialog then returns to the requested
page (`?next=<path>`) after a successful login. A page opened with a stored
session stays hidden until `gate.js` confirms the session with Supabase.

This is a client-side gate on a static GitHub Pages site: it keeps the entry
pages out of the signed-out UI and stops them from loading, but it cannot
make the JavaScript, WASM or image files themselves secret.

## unkernel

`/unkernel/` is a build of the [unkernel](https://github.com/pithings/unkernel)
web app from the fork at
[maltsoup/unkernel](https://github.com/maltsoup/unkernel), version
`v0.3.0-261208-e33fa0c`. It is plain static files: no server code, no
iframes, and no third-party origin at runtime.

The fork changes only the mount point: Vite's `base` is `/unkernel/`
(`KW_BASE=/unkernel/`), so assets, the manifest, the service worker, the
guest preview routes, and the distro URLs all stay under that path. The
kernel and distro images are self-hosted from GitHub Pages; the Wisp
network proxy is `wss://wisp.mercurywork.shop/` (`KW_WISP`), since
`wisp.unkernel.dev` only accepts unkernel.dev origins.

Rebuild from the fork with Node 24 and pnpm:

```sh
KW_BASE=/unkernel/ \
KW_KERNEL=/path/to/unkernel.wasm \
KW_DISTROS=/path/to/distros \
KW_GL=/path/to/gl \
KW_VK=/path/to/vk \
KW_WISP=wss://wisp.mercurywork.shop/ \
pnpm -C web build
```

Then copy `web/.output/public/` to `unkernel/`, drop the `.br`, `.gz`, and
`.zst` siblings (GitHub Pages compresses on its own), and add the build's
`index.html` shell. The browser needs WebAssembly JSPI (Chrome/Edge 137+,
Firefox 153+, Safari 27+). GitHub Pages cannot send COOP/COEP, so a direct
visit to `/unkernel/` is not cross-origin isolated and runs unkernel without
SharedArrayBuffer; the kernel still boots normally on one CPU.

When **Keep same URL** opens unkernel over the launcher, the service worker
adds COOP/COEP to the frame and labels its assets, so the kernel runs
cross-origin isolated (SharedArrayBuffer, multiple CPUs). unkernel
unregisters any root-scope service worker while booting, which would remove
those headers mid-boot and stop its module worker. The guard at the top of
`unkernel/index.html` keeps `/anura-sw.js` registered; preserve that script
when updating the unkernel build. Its own preview worker at `/unkernel/vm/`
is left alone.

## Keep same URL

The same-URL launcher is opt-in. A signed-in user can open **Settings**
(the gear next to **Log out**) and turn on **Keep same URL**; it is off by
default. When it is on, same-origin links on the homepage open in a
full-screen layer over the launcher, so the address bar stays on the
launcher URL. That currently covers **unkernel**, **AnuraOS**, **xCloud**,
**Meteor**, **Files**, **Geometry Dash** and **GTA V**. The app cards stop
being links and expose no target URL while the same-URL layer is on (their
real `href`s return when the setting is turned off), so the browser's link
preview/status bar and link-blocking extensions do not see `/gd/` and the
like. Other external links, downloads, and
Ctrl/Cmd/middle-click keep their normal browser behavior. The **← Malt**
button in the top-right closes the layer. The first launch may reload once
while the service worker adds
COOP/COEP to the launcher; after that the layer opens immediately. When
the setting is off, every link navigates normally and the address bar
changes to the app's URL. The Meteor loader's own **← Malt** link is shown
only when **Keep same URL** is on; standalone visits with it off use the
browser's back button.

## Fake error cover

**Settings → Fake NAME NOT RESOLVED** is off by default. When it is on, a
fresh tab (and a reload, when **Show it again** includes reloads) is covered
as a whole — the launcher's main menu included — with a copy of Chrome's
`ERR_NAME_NOT_RESOLVED` page (`fake-error.html`). The page keeps running
underneath the cover. Double-tap Ctrl to reveal it (two quick taps on a
touch-only device); the cover disappears in place. A mouse double-click does
not reveal it. The same gesture is used by the standalone fake-error page
this was copied from.

Once revealed, the cover stays out of the way while you click through the
site in the same tab, including opening xCloud or another app. It comes back
only when **Show it again** says so: **On tab change** re-covers the page
when you leave and return to the tab, **On reload** re-covers it when the
page is reloaded, and **Both** does either. A fresh tab starts covered again.

With **Keep same URL** on, opening a same-origin app keeps the launcher
loaded, shows the app cover over it, and leaves the URL unchanged. With
**Keep same URL** off, the link navigates normally and the destination page
shows its own full-page cover when one is due; the URL changes as usual.

**Show it again** chooses when the launcher's app cover returns after you
reveal it: **On tab change**, **On reload**, or **Both**. With **Keep same
URL** off, the same rules apply to whole-page loads, so a normal link click
does not ask again. The fake page is local static HTML and loads no
third-party resources. Its markup is also inlined in `cover.js`, and the
launcher and xCloud shells use that inlined copy for their own covers, so a
tab return always draws the styled Chrome clone even if `fake-error.html`
cannot be fetched. Keep the copy in `cover.js` in sync with
`fake-error.html` when editing either one. Its **Reload** button reloads the
page (and restores the open app when the launcher is in use). This is a
visual disguise, not a security boundary. The separate signed-out site gate
above always uses the same page, and the app's own files are unchanged.
xCloud and GTA V have their own copies of this shell at `/xcloud/` and
`/gta/`, so the launcher does not stack a second cover on top of them.

## xCloud

The **xCloud** card opens `/xcloud/`, a small entry page. With **Fake NAME
NOT RESOLVED** on, it shows the same `ERR_NAME_NOT_RESOLVED` page as the rest
of the site and loads `/xcloud/app.html` into a hidden full-screen overlay
only after double-Ctrl (or two taps on a touch-only device). It fetches the
bundle and assigns it to the overlay frame's `srcdoc`, so the running app's
document URL is `about:srcdoc` instead of a normal `https://malt.pepr.org/...`
page. No xCloud request is made before the reveal. With the setting off, the
page opens the app directly. If the cover was already revealed in this tab,
opening xCloud from another page shows it directly instead of asking again.
Switching tabs covers it again when **Show it again** includes tab changes;
showing it again does not reload the app, so its page state survives. Direct
visits to `xcloud/app.html` return to the `/xcloud/` shell.

`xcloud/app.html` is a self-hosted copy of the single-file xCloud build from
[maltsoup/xCloud-single-file](https://github.com/maltsoup/xCloud-single-file).
jsDelivr serves HTML files as plain text, so linking to its `index.html`
would show the source instead of running the app. The copy in this repo is
served by GitHub Pages with a normal `text/html` content type. The bundle
embeds its pages, styles and scripts, so only the API calls leave the page.

The build normally derives its API origin from `location.origin`. Because
this copy is served from `malt.pepr.org`, the fallback is pinned to
`https://english.127broadband.net`; users can still override it in the
app's connection settings. xCloud's own virtual history keeps the browser
on the `/xcloud/` entry page while its internal pages change. It also works
inside the **Keep same URL** frame, which loads the `/xcloud/` entry page;
the service worker adds the COEP header the launcher needs.

Because the app now runs inside a frame, the entry page delegates
microphone, camera, display-capture and fullscreen permission to it. The app
also adds the same features (and `allowfullscreen`) to the VM/session frames
xCloud creates, so Selkies can use the microphone and fullscreen. If Chrome
has already remembered a block for the site, reset its Microphone and Camera
site permissions and allow them again.

The `srcdoc` frame is not sandboxed, so it stays same-origin: storage,
microphone, camera and fullscreen delegation work normally. Loading the app
this way also keeps extensions that only inspect ordinary http(s) documents
from treating the xCloud app itself as a proxy/filter-bypass page when it
enters fullscreen. Add `?src=1` to the entry page to restore the old direct
`app.html` frame for debugging.

The upstream build also ships a "cloaking engine" that blocks school filter
and monitoring endpoints (GoGuardian, Securly, ContentKeeper, and others),
hides their overlay elements, spoofs tab visibility, and intercepts timers.
That has been replaced with a no-op shim in this copy. It is not needed for
xCloud, and keeping it makes StudentKeeper/ContentKeeper classify the page
as a proxy or filter-bypass tool. The shim keeps the `XcloudCloak` API that
the app calls, but it no longer renames the tab, blocks monitoring traffic,
or interferes with fullscreen.

## GTA V

The **GTA V** card opens `/gta/`, which uses the same own-cover entry as
`/xcloud/`: with **Fake NAME NOT RESOLVED** on, it shows the local error page
and injects the game only after double-Ctrl. The game is not framed: the
shell's `<style>`, markup and scripts are injected straight into the `/gta/`
document (`#gta-root`), so the page contains no iframes or other embedded
documents at all. The Chrome error cover is rendered into a shadow root above
it, so the game's own stylesheet cannot restyle the cover and the cover
cannot leak styles into the game. No game request is made before the reveal,
and a same-tab reveal carries over so clicking the card from an
already-revealed launcher starts the game directly.

The upstream engine refuses to start unless it is cross-origin isolated: it
needs `SharedArrayBuffer`, and a cross-origin frame can never be isolated, no
matter what headers it sends. The game page is therefore part of this origin.
`fiveplay.lol` is blocked on some networks, so the page itself is fetched
through the [freewisp.org](https://freewisp.org/) Wisp relay at
`wss://wisp.freewisp.org/` using the bundled libcurl.js build. The service
worker cannot open a WebSocket, so `/gta/index.html` starts
`gta/proxy-worker.js` (a dedicated module worker running libcurl.js's
`HTTPSession` over Wisp) and registers a MessagePort with the worker. The
worker uses that port to fetch the upstream `v1.html` page before injection.

The game's own `/b/` and `/data/` files are served from the public Hugging
Face dataset
[`maltsoup/gta5webport-assets`](https://huggingface.co/datasets/maltsoup/gta5webport-assets)
by `sw/routes/main.js`, which maps each URL path directly to the same path in
the dataset and forwards Range requests (keeping `206 Partial Content`). If a
file is absent or Hugging Face fails, the request falls back to `fiveplay.lol`
through the same Wisp worker, so a partial upload or mirror outage never
blocks the game. The service worker reuses Hugging Face's signed CDN URL for
later ranges of the same file, so repeated range reads of a large archive do
not exhaust Hugging Face's unauthenticated resolver rate limit. The engine's `POST /data/batch` requests and generated
`/data/batchc/<hash>.bin` cache files are relayed the same way (request body,
`X-Run-Lengths` and response bytes preserved), since those batches depend on
the upstream build's data version and are not in the static mirror. `/gta/`,
the proxy worker script, and `/b/` and `/data/` responses all carry
COOP/COEP/CORP headers, both for standalone visits and inside the **Keep same
URL** layer, so the game keeps working in the launcher frame.

The upstream page's third-party ad tags and Cloudflare's injected analytics
beacon are stripped by `stripAds` before injection. To populate or refresh the
Hugging Face mirror (about 19.5 GB of data), log in with the Hugging Face CLI
and run:

```sh
hf auth login
python3 gta/upload-hf.py --repo maltsoup/gta5webport-assets
```

The script discovers the current build from `/v1.html`, downloads the build
and data files from `fiveplay.lol` into `~/.cache/gta5webport-assets`
(resumable), uploads the small boot-critical files first, then the rest. The
public freewisp relay caps transfer per session, so a game session that hits
the relay before the mirror is populated may need a reload.

## Meteor

The **Meteor** card opens `/meteor/`, a small loader for the
[METEORWEB](https://github.com/Down1oads/METEORWEB) fan port of Meteor
Client 26.2 inside Eaglercraft 26.2. The upstream build is one 143.6 MiB
HTML file split into four slices; the loader streams them with a progress
bar, joins them in memory and calls `document.write`, then the game runs
from `/meteor/`. With **Keep same URL** on it runs inside Malt's app
layer; with the setting off the browser navigates to `/meteor/` directly.

The slices are pinned to commit
`afdf3964c0fce468fc3f4fbf456b7971cd26a923` and build
`d76f813d7541`. jsDelivr refuses files over 20 MB, so it only serves the
small final slice; the three 45 MiB slices come from the project's GitHub
Pages, with raw GitHub as the immutable fallback. All three origins send
`Access-Control-Allow-Origin: *`. Later loads reuse the browser's HTTP
cache when it has retained the slices, and the first boot takes a while
because the 143.6 MiB document still has to be parsed.

Eaglercraft stores worlds in IndexedDB and throws a crash report if the
first directory write fails, which is common when site data is blocked or
the disk is full. Before downloading, the loader writes a small test
record to a scratch database. If that fails, it shows a recovery panel
instead of booting into a crash: **Play without saving** starts with
Eaglercraft's `ramdiskMode` (worlds live in memory and vanish when the tab
closes), while **Reset saved game data** deletes Meteor's IndexedDB
databases and retries. A `crashReportShow` hook adds the same recovery
button to Eaglercraft's own crash screen, and records the issue so the
next visit opens the panel. Storage checks are skipped in no-save mode.

Open a singleplayer world, then press **Right Shift** for Meteor's GUI.
Features that need a desktop (Discord RPC, raw sockets, Microsoft login)
are unavailable, as upstream documents. METEORWEB is an unofficial fan
port, not an official Meteor or Mojang release.

## Geometry Dash

The **Geometry Dash** card opens a local copy of the browser webport at
`/gd/`. With **Keep same URL** on it runs inside Malt's full-screen app
layer; with the setting off it navigates to `/gd/` like a normal page. The
page keeps the webport's original
`<base href="https://cdn.jsdelivr.net/gh/Ale7208/geometry-dash-wasm/">`,
so the game's WASM, data chunks and other runtime files load from jsDelivr
exactly as they do on <https://gd-webport.pages.dev/>. In the layer the
launcher URL stays put and **← Malt** returns to the homepage. When the
fake error cover is on, it covers the game too.

The game's own root-scoped shell service worker is intentionally not
registered in this copy: on Malt that scope belongs to `anura-sw.js`. The
loader still caches the game chunks in Cache Storage. The webport source is
[Ale7208/Geometry-Dash-Webport](https://github.com/Ale7208/Geometry-Dash-Webport);
the asset source is
[Ale7208/geometry-dash-wasm](https://github.com/Ale7208/geometry-dash-wasm).

### Online levels and accounts

Boomlings blocks requests from cloud/datacenter ASNs, so the webport's plain
CORS proxies cannot load online levels or complete a login. This copy adds
[epoxy](https://github.com/MercuryWorkshop/epoxy-tls): TLS runs inside
WebAssembly and is tunneled over a
[WISP](https://github.com/MercuryWorkshop/wisp-protocol) relay, while the
relay only forwards encrypted bytes. The TLS session still ends in this page,
so a relay cannot read passwords, session tokens or level data. The client is
vendored at `libs/epoxy/epoxy-bundled.js` (the minimal epoxy build,
AGPL-3.0-only; see `libs/epoxy/LICENSE` and
<https://github.com/MercuryWorkshop/epoxy-tls>). The 300 MB game payload is
still loaded from jsDelivr and is not copied here.

`gd/index.html` tries the encrypted transport first for `boomlings.com`,
RobTop's account-sync hosts (`robtopgames.net` / `.org` / `.com`, currently
`https://www.robtopgames.net` from `getAccountURL.php`) and Newgrounds audio
downloads (`newgrounds.com` and `ngfiles.com`), and falls back to the old
proxy list for everything else. A body containing `password` or `gjp2` is
never handed to a plain proxy, even when every WISP relay is unreachable. That
includes `Request`, stream, `Blob`, `FormData`, `URLSearchParams` and buffer
bodies: if the body cannot be read as form text it is treated as secret.

Boomlings Cloudflare-challenges `getAccountURL.php` and the
`database/accounts/syncGJAccountNew.php` / `backupGJAccountNew.php` paths for
datacenter IPs. The wrapper therefore re-targets those two account paths to
the account host when the game posts them to `boomlings.com`, and if
`getAccountURL.php` comes back blocked or without a URL it answers with
`https://www.robtopgames.net` (the documented account server) so cloud load
and save can still reach the account host through the encrypted transport.
Append `?acctdebug=1` to log each account request's field names and value
lengths (never the values) and the server reply.

Newgrounds' download page (`www.newgrounds.com/audio/download/<id>`) returns
403 to datacenter ASNs and to WISP relays, but the actual files live on
`audio.ngfiles.com`, which works through the relay. The `getGJSongInfo.php`
response includes the real file URL in field 10 (usually RobTop's mirror at
`geometrydashcontent.b-cdn.net`, or `audio.ngfiles.com` for songs RobTop does
not mirror). A download from `newgrounds.com/audio/download/<id>` tries that
URL first, then the RobTop mirror, then Newgrounds itself; if the game skipped
the info call, the wrapper requests it once. The `ngfiles.com` path goes
through the encrypted transport; the RobTop mirror goes through the CORS proxy
list.

This build uses `wss://wisp.freewisp.org/` as its only WISP relay. Any old
`localStorage.gdWispUrl` value is removed on load, and the old `?wisp=` /
`?relay=` overrides are gone. `?netdebug=1` shows a small transport badge and
logs each attempt to the console.

### Jukebox and local songs

Press **Tab** in the game to open the tools menu, then choose **Jukebox**.
The Jukebox is a small standalone tool, not a mod loader: it keeps an MP3
library in this browser and serves those bytes when the game asks for a
Newgrounds song. Files never leave the browser, and no account body is
involved.

- Add songs with an MP3 file, an MP3 URL, or a Newgrounds ID. **Check &
  download** uses the same field-10 / RobTop mirror / Newgrounds chain as the
  game, through the encrypted transport.
- Level song IDs appear in the list when an online level page loads. The level
  response embeds its `SongInfoObject`, so the Jukebox also captures IDs for
  levels that never call `getGJSongInfo`.
- Open the Jukebox for a listed song ID to see its **NONGs** from the same
  Song File Hub and Auto Nong indexes used by the fleym.nongd Jukebox mod
  (`FlafyDev/auto-nong-indexes` v2). Search by song or artist, then press
  **Download & use** on a hosted entry. The level's normal download action
  then receives those stored bytes; its name and artist are shown on the level
  page. YouTube-only entries are listed but cannot be downloaded, matching the
  mod.
- The indexes are fetched directly in a hidden same-origin frame, not through
  the game's CORS relays. They are cached in IndexedDB database
  `gdjukebox_indexes` for 24 hours; **Refresh** downloads both lists again.
- Select a library song, then press **Use** on an ID to replace it.
  **Use for every song** replaces every Newgrounds download instead.
- Replacement also applies to a song the game has already cached:
  `<id>.mp3` files in the virtual filesystem are overwritten in place, and
  the decoded audio buffer is refreshed. Removing a mapping deletes the
  cached replacement so the original song can be downloaded again.
- The library uses IndexedDB database `gdmods` (stores `songs` and `blobs`);
  settings live in `localStorage.gd.jukebox.v1`, with the old
  `gdmods.settings.v1` value migrated on first use. Recent level IDs use
  `localStorage.gd.jukebox.recent.v1`. **Clear songs** in the tools menu
  removes all downloaded songs.
- While the Jukebox is open, game keyboard input is paused; Tab cycles
  controls inside the panel and Escape closes it.

## AnuraOS

The AnuraOS entry point at <https://malt.pepr.org/anura/> is a static build of
[AnuraOS](https://github.com/MercuryWorkshop/anuraOS) (continuous build of
2026-11-04, commit `cc18239e5bf78e580265f09180cd079f9bc92f20`).

AnuraOS loads its runtime and apps from absolute paths (`/lib`, `/libs`,
`/apps`, `/bin`, `/bios`, `/sw`, ...), so the build's files live at the
repository root and only its entry page is under `anura/`. The entry page
starts with `<base href="/">`, which makes the app's relative URLs
(`assets/oobe/...`, `apps/...`, `cache-load.json`) resolve against the root
instead of `/anura/`. The homepage, unkernel and the Files page keep their
original paths.

`config.json` sets:

- `defaultsettings.wisp-url` to `wss://wisp.mercurywork.shop/`, with
  `wss://wisp.freewisp.org/` as `wisp-fallback-url` (freewisp is the one
  that works on the school network; Mercury Workshop is more reliable and
  does not drop idle sockets every ~20 s);
- the Alpine kernel, initrd and rootfs to
  [maltsoup/anura-rootfs-cdn](https://github.com/maltsoup/anura-rootfs-cdn);
- the Alpine rootfs to 64 chunks of 16 MiB (`chunks/00` ... `chunks/63`,
  1 GiB in total), served from jsDelivr's main, Fastly and Gcore hostnames,
  with raw GitHub as the last fallback.

The 16 MiB chunks stay under jsDelivr's 20 MB per-file limit, and jsDelivr
usually reaches school networks that block `raw.githubusercontent.com`.
All four URL sets serve identical bytes; `anura-rootfs-cdn` is a
byte-identical mirror of the images served by <https://anura.pro/> (which
sends no CORS headers), and its `SHA256SUMS` records the whole-image
checksum.

The OOBE downloads chunks two at a time and retries each host up to three
times (with a 60 s per-request timeout) before switching to the next host.
Each chunk is validated by size and written straight into the x86 image's
IndexedDB parts, instead of collecting a second 1 GiB blob in memory. A
failed install keeps the completed chunks, so reloading the page resumes
instead of starting over. A chunk that cannot be fetched from any host stops
with a clear notification; the previous 21-chunk mirror in `anura-rootfs`
remains available.

The app registers a service worker at `/anura-sw.js` with scope `/`, so it
controls the whole origin. Its catch-all route excludes the homepage,
`/anura/`, unkernel, Files, the auth gate and the site's own files. The entry
page is always fetched from GitHub Pages so a stale cached copy cannot skip
the login gate. This keeps the rest of the site on the network and out of
Anura's cache.

Patches applied to the upstream static build:

- the service-worker catch-all route matches only same-origin requests
  (upstream returned `false` for cross-origin requests, failing the x86
  image downloads);
- `WispBus` maps incoming stream IDs back to the ID each virtual client
  sent (v86 keys its TCP connections by them; without this its TCP stalled
  once libcurl had consumed bus IDs);
- `Networking.fetch` invokes the fallback `window.fetch` with the right
  receiver before libcurl loads;
- `Networking` races the configured Wisp and its fallback, reconnects with
  backoff when the active socket drops, and keeps `wsproxyURL` in sync with
  the socket actually in use;
- the entry page lives at `anura/index.html` with `<base href="/">`; the
  OOBE fetches `cache-load.json` absolutely, but the entry page itself is
  always fetched from the network so the auth gate cannot be bypassed by a
  cached copy;
- the manifest's `start_url` is `/anura/`;
- the x86 installer retries failed downloads across four CDN hostnames,
  writes each chunk straight to IndexedDB, resumes after a reload, limits
  itself to two chunks at a time and reports a failed install instead of
  hanging;
- the `/display` and `/blob` service-worker routes match only those exact
  paths, and the WebDAV route matches only `/dav` (the old regexes also
  matched the service worker's own route scripts);
- a new `anura-sw.js` build invalidates `/anura_files` once, so an update
  cannot keep serving the previous build's cached scripts; the changed
  route scripts are imported with a `?v=6` marker and `Boot` forces a
  service-worker update check;
- `cache-load.json` uses root-relative paths without `./` prefixes;
- `anura-sw.js` and `lib/Boot.js` carry a `?v=6` marker so browsers pick up
  the new worker, and `MILESTONE` changes on deploy so existing installs
  invalidate `/anura_files` and re-preload the new build.

The earlier root-layout copy at <https://maltsoup.github.io/> remains as a
fallback but is no longer linked from the site.

Deployment note: only the repository-root `index.html` belongs to the home
page. When copying a build, exclude that one file (`--exclude /index.html`);
a bare `--exclude index.html` also skips `browser/index.html`,
`apps/fsapp.app/index.html` and `apps/marketplace.app/index.html`, which
breaks the Browser, Files and Marketplace apps.

The browser needs WebAssembly and a service worker (both GitHub Pages
compatible). GitHub Pages cannot send COOP/COEP, so the page is not
cross-origin isolated; AnuraOS's Linux VM does not use SharedArrayBuffer and
boots normally.

AnuraOS's runtime stays at the repository root because the upstream build
hardcodes `/lib`, `/libs`, `/apps`, `/bin`, `/bios` and `/sw`, and its app
loader builds iframe URLs from those paths. Moving them under `/anura/apps`
would require patching the build, the app loader and the service worker. It
would not add real access control, since GitHub Pages serves static files
regardless of the page gate.

## Files

Signed-in accounts get 5 GB of private storage. The **Files** card appears on
the home page only while a session is active; `files.html` also checks the
session and redirects signed-out visitors to the login page.

The browser never sees the Hugging Face S3 keys. It calls the `malt-storage`
Supabase Edge Function with its access token; the function verifies the user,
maps them to `users/<supabase user id>/` in the private
`maltsoup/malt-storage` bucket, enforces the 5 GB quota, and returns
short-lived presigned URLs for uploads and downloads. The function source and
deployment notes live in `../malt-storage/`.

## Local preview

```sh
python3 -m http.server 8080
```

Then open <http://localhost:8080/>. (Python's server does not support Range
requests, which unkernel needs for the distro images; use a range-capable
static server such as `npx serve` for `/unkernel/`.)
