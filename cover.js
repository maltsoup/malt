(() => {
  if (window.maltCover) return;

  const PASS_KEY = 'malt-cover-pass';
  const AUTH_KEY = /^sb-.*-auth-token(?:\.\d+)?$/;
  const FAKE_KEY = 'malt-fake-error';
  const FAKE_TRIGGER_KEY = 'malt-fake-error-trigger';
  const FAKE_REVEALED_KEY = 'malt-fake-revealed';
  const FAKE_INTERNAL_RELOAD_KEY = 'malt-fake-internal-reload';
  const root = document.documentElement;
  let frame = null;
  let originalTitle = '';
  let revealing = false;
  let disguise = false;
  let pageRevealed = false;
  let titleGuardHost = '';
  let titleGuardTimer = 0;
  let titleGuardObserver = null;
  let latestTitle = '';

  // Embedded overlays (a bookmarklet or embedding page) can arm this page so
  // a plain Tab hides/shows that overlay. Top-level Tab navigation is untouched.
  let embedArmed = false;
  const armedEmbedFrames = new WeakSet();

  function loginPath() {
    return location.pathname === '/' || location.pathname === '/index.html';
  }

  function passActive() {
    if (!loginPath()) return false;
    try {
      return sessionStorage.getItem(PASS_KEY) === '1';
    } catch {
      return false;
    }
  }

  function hasToken() {
    try {
      return Object.keys(localStorage).some((key) => AUTH_KEY.test(key));
    } catch {
      return false;
    }
  }

  // Settings → Fake NAME NOT RESOLVED. It is stored by the launcher; reading
  // it here lets the disguise cover whole-page loads, not just app frames.
  function fakePrefs() {
    try {
      const trigger = localStorage.getItem(FAKE_TRIGGER_KEY);
      return {
        enabled: localStorage.getItem(FAKE_KEY) === '1',
        trigger: trigger === 'tab' || trigger === 'reload' ? trigger : 'both',
      };
    } catch {
      return { enabled: false, trigger: 'both' };
    }
  }

  function fakeEnabled() {
    return fakePrefs().enabled;
  }

  function fakeRevealed() {
    try {
      return sessionStorage.getItem(FAKE_REVEALED_KEY) === '1';
    } catch {
      return false;
    }
  }

  function clearFakeRevealed() {
    try {
      sessionStorage.removeItem(FAKE_REVEALED_KEY);
      sessionStorage.removeItem(FAKE_INTERNAL_RELOAD_KEY);
    } catch {}
  }

  // Some pages reload themselves once after the user opens them (Anura picks
  // up the worker's COOP/COEP headers, the launcher gets cross-origin
  // isolated for an app). That internal reload must not count as the user
  // reloading the page and asking for the cover again, so mark it one-shot.
  function markInternalReload() {
    try {
      sessionStorage.setItem(FAKE_INTERNAL_RELOAD_KEY, '1');
    } catch {}
  }

  function takeInternalReload() {
    try {
      const marked = sessionStorage.getItem(FAKE_INTERNAL_RELOAD_KEY) === '1';
      if (marked) sessionStorage.removeItem(FAKE_INTERNAL_RELOAD_KEY);
      return marked;
    } catch {
      return false;
    }
  }

  function navigationReloaded() {
    try {
      const entry = performance.getEntriesByType?.('navigation')?.[0];
      if (entry?.type) return entry.type === 'reload';
    } catch {}
    try {
      return performance.navigation?.type === 1;
    } catch {
      return false;
    }
  }

  // A fresh load in a new tab is covered. Once the user has revealed the
  // cover in this tab, plain link navigation should not ask again. Only a
  // reload does, and only when the Show it again setting includes reload.
  // A marked internal reload is skipped once so opening an app does not make
  // the cover return.
  function shouldCoverOnLoad() {
    const fake = fakePrefs();
    if (!fake.enabled) return false;
    if (!fakeRevealed()) return true;
    if (!navigationReloaded()) {
      // A stale marker from an interrupted reload must not hide a real one.
      try {
        sessionStorage.removeItem(FAKE_INTERNAL_RELOAD_KEY);
      } catch {}
      return false;
    }
    if (takeInternalReload()) return false;
    return fake.trigger === 'reload' || fake.trigger === 'both';
  }

  function markFakeRevealed() {
    try {
      sessionStorage.setItem(FAKE_REVEALED_KEY, '1');
    } catch {}
  }

  function ensureStyle() {
    if (document.getElementById('malt-cover-style')) return;
    const style = document.createElement('style');
    style.id = 'malt-cover-style';
    style.textContent =
      'html[data-malt-cover],html[data-auth-check]{background:#fff}' +
      'html[data-malt-cover] body,html[data-auth-check] body{visibility:hidden!important}' +
      '#malt-cover-frame{position:fixed;inset:0;width:100%;height:100%;border:0;' +
      'z-index:2147483647;background:#fff}' +
      '#malt-cover-frame[hidden]{display:none}';
    (document.head || root).appendChild(style);
  }

  function rememberTitle() {
    if (!originalTitle) originalTitle = document.title;
  }

  // Pages keep running behind the cover and some of them rewrite the tab
  // title (xCloud, unkernel). Hold the fake hostname by watching the <title>
  // node too: xCloud's single-file client replaces its text directly, which
  // bypasses a document.title setter.
  function restoreCoverTitle() {
    const host = titleGuardHost;
    if (!host) return;
    const node = document.querySelector('title');
    const current = node ? node.textContent : document.title;
    if (current === host) return;
    // Some apps build their title from document.title, so a title that
    // contains the fake hostname is already polluted; keep the real one.
    if (current && !current.includes(host)) latestTitle = current;
    if (node) node.textContent = host;
    else document.title = host;
  }

  function startTitleGuard(host) {
    if (!host) return;
    if (titleGuardHost === host) {
      restoreCoverTitle();
      return;
    }
    stopTitleGuard();
    titleGuardHost = host;
    if (document.title && document.title !== host && !document.title.includes(host)) {
      latestTitle = document.title;
    }
    document.title = host;
    const head = document.head || document.documentElement;
    titleGuardObserver = new MutationObserver(restoreCoverTitle);
    titleGuardObserver.observe(head, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    titleGuardTimer = setInterval(restoreCoverTitle, 1000);
    restoreCoverTitle();
  }

  function stopTitleGuard() {
    clearInterval(titleGuardTimer);
    titleGuardTimer = 0;
    if (titleGuardObserver) titleGuardObserver.disconnect();
    titleGuardObserver = null;
    titleGuardHost = '';
  }

  // The Chrome error clone is inlined from fake-error.html so drawing the
  // cover never waits on a second request that a school filter or a slow
  // network can delay or block. Keep this in sync with fake-error.html.
  const COVER_HTML = `<!doctype html>
<html dir="ltr" lang="en">
<head>
<meta charset="utf-8">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#fff">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>This site can’t be reached</title>
<style>
/* Chrome's network error page, reproduced from Chromium's neterror.css,
   interstitial_core.css, interstitial_common.css and error strings. */

a {
  color: var(--link-color);
}

body {
  --background-color: #fff;
  --error-code-color: var(--google-gray-700);
  --google-blue-50: rgb(232, 240, 254);
  --google-blue-100: rgb(210, 227, 252);
  --google-blue-300: rgb(138, 180, 248);
  --google-blue-600: rgb(26, 115, 232);
  --google-blue-700: rgb(25, 103, 210);
  --google-gray-50: rgb(248, 249, 250);
  --google-gray-100: rgb(241, 243, 244);
  --google-gray-300: rgb(218, 220, 224);
  --google-gray-500: rgb(154, 160, 166);
  --google-gray-600: rgb(128, 134, 139);
  --google-gray-700: rgb(95, 99, 104);
  --google-gray-800: rgb(60, 64, 67);
  --google-gray-900: rgb(32, 33, 36);
  --heading-color: var(--google-gray-900);
  --link-color: rgb(88, 88, 88);
  --primary-button-fill-color-active: var(--google-blue-700);
  --primary-button-fill-color: var(--google-blue-600);
  --primary-button-text-color: #fff;
  --quiet-background-color: rgb(247, 247, 247);
  --secondary-button-border-color: var(--google-gray-500);
  --secondary-button-fill-color: #fff;
  --secondary-button-hover-border-color: var(--google-gray-600);
  --secondary-button-hover-fill-color: var(--google-gray-50);
  --secondary-button-text-color: var(--google-gray-700);
  --small-link-color: var(--google-gray-700);
  --text-color: var(--google-gray-700);
  background: var(--background-color);
  color: var(--text-color);
  font-family: Roboto, system-ui, "Segoe UI", Arial, sans-serif;
  font-size: 75%;
  overflow-wrap: break-word;
}

.nav-wrapper .secondary-button {
  background: var(--secondary-button-fill-color);
  border: 1px solid var(--secondary-button-border-color);
  color: var(--secondary-button-text-color);
  float: none;
  margin: 0;
  padding: 8px 16px;
}

.hidden {
  display: none;
}

html {
  -webkit-text-size-adjust: 100%;
  text-size-adjust: 100%;
  font-size: 125%;
}

.icon {
  background-repeat: no-repeat;
  background-size: 100% auto;
}

button {
  border: 0;
  border-radius: 20px;
  box-sizing: border-box;
  color: var(--primary-button-text-color);
  cursor: pointer;
  float: right;
  font-size: .875em;
  margin: 0;
  padding: 8px 16px;
  transition: box-shadow 150ms cubic-bezier(0.4, 0, 0.2, 1);
  user-select: none;
}

.neterror button {
  background: var(--primary-button-fill-color);
}

button:active {
  background: var(--primary-button-fill-color-active);
  outline: 0;
}

#details {
  margin: 0 0 50px;
}

#details p:not(:first-of-type) {
  margin-top: 20px;
}

.secondary-button:active {
  border-color: white;
  box-shadow: 0 1px 2px 0 rgba(60, 64, 67, .3),
      0 2px 6px 2px rgba(60, 64, 67, .15);
}

.secondary-button:hover {
  background: var(--secondary-button-hover-fill-color);
  border-color: var(--secondary-button-hover-border-color);
  text-decoration: none;
}

.error-code {
  color: var(--error-code-color);
  font-size: .8em;
  margin-top: 12px;
  text-transform: uppercase;
}

h1 {
  color: var(--heading-color);
  font-size: 1.6em;
  font-weight: normal;
  line-height: 1.25em;
  margin-bottom: 16px;
}

.icon {
  height: 72px;
  margin: 0 0 40px;
  width: 72px;
}

.interstitial-wrapper {
  box-sizing: border-box;
  font-size: 1em;
  line-height: 1.6em;
  margin: 14vh auto 0;
  max-width: 600px;
  width: 100%;
}

#main-message > p {
  display: inline;
}

.nav-wrapper {
  margin-top: 51px;
}

.nav-wrapper::after {
  clear: both;
  content: "";
  display: table;
  width: 100%;
}

.small-link {
  color: var(--small-link-color);
  font-size: .875em;
}

@media (max-width: 700px) {
  .interstitial-wrapper {
    padding: 0 10%;
  }
}

@media (max-width: 420px) {
  button,
  [dir="rtl"] button,
  .small-link {
    float: none;
    font-size: .825em;
    font-weight: 500;
    margin: 0;
    width: 100%;
  }

  button {
    padding: 16px 24px;
  }

  #details {
    margin: 20px 0;
  }

  #details p:not(:first-of-type) {
    margin-top: 10px;
  }

  .secondary-button:not(.hidden) {
    display: block;
    margin-top: 20px;
    text-align: center;
    width: 100%;
  }

  .interstitial-wrapper {
    padding: 0 5%;
  }

  .nav-wrapper {
    margin-top: 30px;
  }

  .nav-wrapper .secondary-button {
    border: 0;
    margin: 16px 0 0;
    margin-inline-end: 0;
    padding-bottom: 16px;
    padding-top: 16px;
  }
}

/* Fixed footer on phone-sized or short windows. */
@media (min-width: 240px) and (max-width: 420px) and (min-height: 401px),
       (min-width: 421px) and (min-height: 240px) and (max-height: 560px) {
  body .nav-wrapper {
    background: var(--background-color);
    bottom: 0;
    box-shadow: 0 -12px 24px var(--background-color);
    left: 0;
    margin: 0 auto;
    max-width: 736px;
    padding-inline: 24px;
    position: fixed;
    right: 0;
    width: 100%;
    z-index: 2;
  }

  .interstitial-wrapper {
    max-width: 736px;
  }

  #details,
  #main-content {
    padding-bottom: 40px;
  }

  #details {
    padding-top: 5.5vh;
  }

  button.small-link {
    color: var(--google-blue-600);
  }
}

@media (max-width: 420px) and (orientation: portrait),
       (max-height: 560px) {
  body {
    margin: 0 auto;
  }

  button,
  [dir="rtl"] button,
  button.small-link,
  .nav-wrapper .secondary-button {
    font-family: Roboto-Regular, Helvetica;
    font-size: .933em;
    margin: 6px 0;
    transform: translateZ(0);
  }

  .nav-wrapper {
    box-sizing: border-box;
    padding-bottom: 8px;
    width: 100%;
  }

  #details {
    box-sizing: border-box;
    height: auto;
    margin: 0;
    opacity: 1;
    transition: opacity 250ms cubic-bezier(0.4, 0, 0.2, 1);
  }

  #details.hidden,
  #main-content.hidden {
    height: 0;
    opacity: 0;
    overflow: hidden;
    padding-bottom: 0;
    transition: none;
  }

  h1 {
    font-size: 1.5em;
    margin-bottom: 8px;
  }

  .icon {
    margin-bottom: 5.69vh;
  }

  .interstitial-wrapper {
    box-sizing: border-box;
    margin: 7vh auto 12px;
    padding: 0 24px;
    position: relative;
  }

  .interstitial-wrapper p {
    font-size: .95em;
    line-height: 1.61em;
    margin-top: 8px;
  }

  #main-content {
    margin: 0;
    transition: opacity 100ms cubic-bezier(0.4, 0, 0.2, 1);
  }

  .small-link {
    border: 0;
  }

  .suggested-left > #control-buttons,
  .suggested-right > #control-buttons {
    float: none;
    margin: 0;
  }
}

@media (min-width: 421px) and (min-height: 500px) and (max-height: 560px) {
  .interstitial-wrapper {
    margin-top: 10vh;
  }
}

@media (min-height: 400px) and (orientation: portrait) {
  .interstitial-wrapper {
    margin-bottom: 145px;
  }
}

@media (min-height: 299px) {
  .nav-wrapper {
    padding-bottom: 16px;
  }
}

@media (min-height: 500px) and (max-height: 650px) and (max-width: 414px) and (orientation: portrait) {
  .interstitial-wrapper {
    margin-top: 7vh;
  }
}

@media (min-height: 650px) and (max-width: 414px) and (orientation: portrait) {
  .interstitial-wrapper {
    margin-top: 10vh;
  }
}

@media (max-height: 400px) and (orientation: portrait),
       (max-height: 239px) and (orientation: landscape),
       (max-width: 419px) and (max-height: 399px) {
  .interstitial-wrapper {
    display: flex;
    flex-direction: column;
    margin-bottom: 0;
  }

  #details {
    flex: 1 1 auto;
    order: 0;
  }

  #main-content {
    flex: 1 1 auto;
    order: 0;
  }

  .nav-wrapper {
    flex: 0 1 auto;
    margin-top: 8px;
    order: 1;
    padding-inline: 0;
    position: relative;
    width: 100%;
  }

  button,
  .nav-wrapper .secondary-button {
    padding: 16px 24px;
  }

  button.small-link {
    color: var(--google-blue-600);
  }
}

@media (max-width: 239px) and (orientation: portrait) {
  .nav-wrapper {
    padding-inline: 0;
  }
}

/* neterror.css */
h1 {
  margin-top: 0;
  overflow-wrap: break-word;
}

h1 span {
  font-weight: 500;
}

a {
  text-decoration: none;
}

.icon {
  user-select: none;
  display: inline-block;
}

.icon-generic {
  content: image-set(
    url("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEgAAABIAQMAAABvIyEEAAAABlBMVEUAAABTU1OoaSf/AAAAAXRSTlMAQObYZgAAAENJREFUeF7tzbEJACEQRNGBLeAasBCza2lLEGx0CxFGG9hBMDDxRy/72O9FMnIFapGylsu1fgoBdkXfUHLrQgdfrlJN1BdYBjQQm3UAAAAASUVORK5CYII=") 1x,
    url("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAJAAAACQAQMAAADdiHD7AAAABlBMVEUAAABTU1OoaSf/AAAAAXRSTlMAQObYZgAAAFJJREFUeF7t0cENgDAMQ9FwYgxG6WjpaIzCCAxQxVggFuDiCvlLOeRdHR9yzjncHVoq3npu+wQUrUuJHylSTmBaespJyJQoObUeyxDQb3bEm5Au81c0pSCD8HYAAAAASUVORK5CYII=") 2x
  );
}

#suggestions-list a {
  color: var(--google-blue-600);
}

#suggestions-list p {
  margin-block-end: 0;
}

#suggestions-list ul {
  margin-top: 0;
}

.single-suggestion {
  list-style-type: none;
  padding-inline-start: 0;
}

.link-button {
  color: rgb(66, 133, 244);
  display: inline-block;
  font-weight: bold;
  text-transform: uppercase;
}

.secondary-button {
  background: #d9d9d9;
  color: #696969;
  margin-inline-end: 16px;
}

.suggestions {
  margin-top: 18px;
}

.suggestion-header {
  font-weight: bold;
  margin-bottom: 4px;
}

.suggestion-body {
  color: #777;
}

@media (max-width: 640px), (max-height: 640px) {
  h1 {
    margin: 0 0 15px;
  }

  .suggestions {
    margin-top: 10px;
  }

  .suggestion-header {
    margin-bottom: 0;
  }
}

#details-button {
  box-shadow: none;
  min-width: 0;
}

.suggested-left > #control-buttons,
.suggested-right > #details-button {
  float: left;
}

.suggested-right > #control-buttons,
.suggested-left > #details-button {
  float: right;
}

.suggested-left .secondary-button {
  margin-inline-end: 0;
  margin-inline-start: 16px;
}

#details-button.singular {
  float: none;
}

#buttons::after {
  clear: both;
  content: "";
  display: block;
  width: 100%;
}

@media (max-width: 420px) {
  .suggested-left > #control-buttons,
  .suggested-right > #control-buttons {
    float: none;
  }
}

@media (max-height: 350px) {
  h1 {
    margin: 0 0 15px;
  }

  .interstitial-wrapper {
    margin-top: 5%;
  }

  .nav-wrapper {
    margin-top: 30px;
  }
}

@media (min-width: 420px) and (max-width: 736px) and
       (min-height: 240px) and (max-height: 420px) and
       (orientation: landscape) {
  .interstitial-wrapper {
    margin-bottom: 100px;
  }
}

@media (max-width: 240px) {
  button {
    padding-inline-end: 12px;
    padding-inline-start: 12px;
  }

  .interstitial-wrapper {
    overflow: inherit;
    padding: 0 8px;
  }
}

@media (max-width: 120px) {
  button {
    width: auto;
  }
}

@media (prefers-color-scheme: dark) {
  body {
    --background-color: var(--google-gray-900);
    --error-code-color: var(--google-gray-500);
    --heading-color: var(--google-gray-500);
    --link-color: var(--google-blue-300);
    --primary-button-fill-color-active: rgb(129, 162, 208);
    --primary-button-fill-color: var(--google-blue-300);
    --primary-button-text-color: var(--google-gray-900);
    --quiet-background-color: var(--background-color);
    --secondary-button-border-color: var(--google-gray-700);
    --secondary-button-fill-color: var(--google-gray-900);
    --secondary-button-hover-fill-color: rgb(48, 51, 57);
    --secondary-button-text-color: var(--google-blue-300);
    --small-link-color: var(--google-blue-300);
    --text-color: var(--google-gray-500);
  }

  .icon {
    filter: invert(1);
  }

  #suggestions-list a {
    color: var(--link-color);
  }
}

#main-frame-error:not(.showing-details) #details {
  display: none;
}

@media (min-width: 240px) and (max-width: 420px) and (min-height: 401px),
       (min-height: 240px) and (max-height: 560px) and (min-width: 421px) {
  #main-frame-error.showing-details #main-content {
    display: none;
  }
}
</style>
</head>
<body class="neterror">
<div id="main-frame-error" class="interstitial-wrapper">
  <div id="main-content">
    <div class="icon icon-generic"></div>
    <div id="main-message">
      <h1><span>This site can’t be reached</span></h1>
      <p><strong id="failed-host">malt.pepr.org</strong>’s server IP address could not be found.</p>

      <div id="suggestions-list">
        <p>Try:</p>
        <ul>
          <li>Checking the connection</li>
          <li><a href="#buttons" id="details-link">Checking the proxy, firewall, and DNS configuration</a></li>
          <li><a href="#" id="diagnose-link">Running Connectivity Diagnostics</a></li>
        </ul>
      </div>

      <div class="error-code">ERR_NAME_NOT_RESOLVED</div>
    </div>
  </div>

  <div id="buttons" class="nav-wrapper suggested-right">
    <div id="control-buttons">
      <button id="reload-button" class="blue-button text-button" type="button">Reload</button>
    </div>
    <button id="details-button" class="secondary-button text-button small-link" type="button">Details</button>
  </div>

  <div id="details">
    <div class="suggestions">
      <div class="suggestion-header">Check your Internet connection</div>
      <div class="suggestion-body">Check any cables and reboot any routers, modems, or other network devices you may be using.</div>
    </div>
    <div class="suggestions">
      <div class="suggestion-header">Check your DNS settings</div>
      <div class="suggestion-body">Contact your network administrator if you're not sure what this means.</div>
    </div>
    <div class="suggestions">
      <div class="suggestion-header">Try disabling network prediction</div>
      <div class="suggestion-body">Go to the Chrome menu &gt; <span>Settings</span> &gt; <span>Advanced</span> and deselect "<span>Use a prediction service to load pages more quickly.</span>" If this does not resolve the issue, we recommend selecting this option again for improved performance.</div>
    </div>
    <div class="suggestions">
      <div class="suggestion-header">Allow Chrome to access the network in your firewall or antivirus settings.</div>
      <div class="suggestion-body">If it is already listed as a program allowed to access the network, try removing it from the list and adding it again.</div>
    </div>
    <div class="suggestions">
      <div class="suggestion-header">If you use a proxy server…</div>
      <div class="suggestion-body">Check your proxy settings or contact your network administrator to make sure the proxy server is working. If you don't believe you should be using a proxy server: You can disable any proxies configured for a connection from the settings page.</div>
    </div>
  </div>
</div>

<script>
(() => {
  // Show the hostname the page is actually on, like Chrome's error page. In
  // the launcher's cover frame this is the launcher host, not the app path.
  let label = '';
  if (/^https?:$/.test(location.protocol) && location.hostname) {
    label = location.hostname;
  } else if (location.protocol === 'file:') {
    try {
      label = decodeURI(location.href);
    } catch {
      label = location.href;
    }
  }
  if (label) {
    document.getElementById('failed-host').textContent = label;
    document.title = label;
  }

  // The site-wide gate fills this page into an about:srcdoc frame, whose
  // origin is opaque ("null"), so a same-origin target would throw. The
  // parent checks event.source before acting on the message.
  function tellParent(type) {
    const target = location.origin && location.origin !== 'null' ? location.origin : '*';
    window.parent.postMessage({ type }, target);
  }

  const errorPage = document.getElementById('main-frame-error');
  const detailsButton = document.getElementById('details-button');

  function toggleHelpBox() {
    const isShowing = errorPage.classList.toggle('showing-details');
    detailsButton.textContent = isShowing ? 'Hide details' : 'Details';
  }

  detailsButton.addEventListener('click', toggleHelpBox);
  document.getElementById('details-link').addEventListener('click', (event) => {
    event.preventDefault();
    toggleHelpBox();
  });
  document.getElementById('diagnose-link').addEventListener('click', (event) => {
    event.preventDefault();
  });
  document.getElementById('reload-button').addEventListener('click', () => {
    if (window.parent !== window) {
      tellParent('malt-fake-reload');
    } else {
      location.reload();
    }
  });

  // Touch-only devices have no Ctrl key. Keep the two-tap fallback there so
  // the signed-out gate cannot lock a phone out of login, but never reveal on
  // a double-click from a mouse or trackpad: a keyboard device uses Ctrl Ctrl.
  const touchOnly = matchMedia('(hover: none) and (pointer: coarse)').matches;
  if (touchOnly) {
    let pageTaps = 0;
    let pageTapTimer = 0;
    document.addEventListener('click', (event) => {
      if (event.target.closest?.('a,button')) return;
      pageTaps += 1;
      clearTimeout(pageTapTimer);
      if (pageTaps >= 2) {
        pageTaps = 0;
        if (window.parent !== window) tellParent('malt-fake-reveal');
      } else {
        pageTapTimer = setTimeout(() => {
          pageTaps = 0;
        }, 500);
      }
    });
  }

  // Two taps of Ctrl reveal the app behind the launcher's cover, matching the
  // gesture used by the standalone fake-error page.
  let ctrlTaps = 0;
  let ctrlTapTimer = 0;
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Control' && !event.repeat &&
        !event.altKey && !event.shiftKey && !event.metaKey) {
      ctrlTaps += 1;
      clearTimeout(ctrlTapTimer);
      if (ctrlTaps >= 2) {
        ctrlTaps = 0;
        if (window.parent !== window) {
          tellParent('malt-fake-reveal');
        }
      } else {
        ctrlTapTimer = setTimeout(() => {
          ctrlTaps = 0;
        }, 700);
      }
      return;
    }
    ctrlTaps = 0;
    clearTimeout(ctrlTapTimer);
  }, true);

  // An embedding page can arm this frame so the Tab key hides/shows the
  // overlay there. Tab navigation stays untouched unless armed.
  let embedArmed = false;
  addEventListener('message', (event) => {
    if (event.source !== window.parent) return;
    const type = event.data && event.data.type;
    if (type === 'malt-embed-arm') embedArmed = true;
  });
  document.addEventListener('keydown', (event) => {
    if (!embedArmed) return;
    if (event.key !== 'Tab' || event.repeat ||
        event.ctrlKey || event.altKey || event.metaKey) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    tellParent('malt-embed-toggle');
  }, true);
})();
</script>
</body>
</html>
`;

  function coverHtml(host) {
    return COVER_HTML.split('malt.pepr.org').join(host || 'this site');
  }

  // Embedded overlay support: an embedding page posts malt-embed-arm to its
  // framed site page. Each armed frame grabs a plain Tab press and passes a
  // toggle request up to the embedding page. Frames only opt in when their
  // own parent arms them, so normal top-level Tab navigation is unchanged.
  function armEmbedFrame(child) {
    if (!child || !embedArmed) return;
    try {
      child.contentWindow?.postMessage({ type: 'malt-embed-arm' }, '*');
    } catch {}
    if (armedEmbedFrames.has(child)) return;
    armedEmbedFrames.add(child);
    try {
      child.addEventListener('load', () => {
        if (!embedArmed) return;
        try {
          child.contentWindow?.postMessage({ type: 'malt-embed-arm' }, '*');
        } catch {}
      });
    } catch {}
  }

  function armEmbed() {
    if (embedArmed) return;
    embedArmed = true;
    document.addEventListener('keydown', onEmbedKey, true);
    if (frame) armEmbedFrame(frame);
    let frames = [];
    try {
      frames = Array.from(document.querySelectorAll('iframe'));
    } catch {}
    for (const child of frames) armEmbedFrame(child);
  }

  function onEmbedKey(event) {
    if (!embedArmed) return;
    if (event.key !== 'Tab' || event.repeat ||
        event.ctrlKey || event.altKey || event.metaKey) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    try {
      window.parent.postMessage({ type: 'malt-embed-toggle' }, '*');
    } catch {}
  }

  function newCoverFrame() {
    const iframe = document.createElement('iframe');
    iframe.id = 'malt-cover-frame';
    iframe.title = 'This site can’t be reached';
    iframe.setAttribute('aria-hidden', 'true');
    iframe.setAttribute('tabindex', '0');
    iframe.hidden = true;
    root.appendChild(iframe);
    return iframe;
  }

  function putCover(html, setTitle = true) {
    ensureStyle();
    rememberTitle();
    root.setAttribute('data-malt-cover', '');
    if (!frame) frame = newCoverFrame();
    armEmbedFrame(frame);
    // Keep the parsed Chrome clone between reveals. Reassigning srcdoc would
    // make the browser parse a fresh document every tab return, which can
    // paint a blank white frame on a slow school Chromebook.
    if (!frame.srcdoc || frame.srcdoc !== html) {
      frame.srcdoc = html;
      try {
        frame.addEventListener(
          'load',
          () => {
            if (!frame || frame.hidden) return;
            try {
              frame.focus();
            } catch {}
          },
          { once: true },
        );
      } catch {}
    }
    frame.hidden = false;
    frame.setAttribute('aria-hidden', 'false');
    try {
      frame.focus({ preventScroll: true });
    } catch {}
    if (setTitle && location.hostname) {
      document.title = location.hostname;
      startTitleGuard(location.hostname);
    }
    try {
      if (document.body) document.body.inert = true;
    } catch {}
  }

  // Parse the cover once, hidden, so a tab return can display it without a
  // fresh iframe load. Only pages that may need a cover pay for this.
  function preloadCover() {
    if (frame) return;
    ensureStyle();
    frame = newCoverFrame();
    frame.srcdoc = coverHtml(location.hostname || '');
  }

  // In disguise mode the parser keeps running, so a page whose <title> comes
  // after cover.js (GD) would overwrite the fake hostname. Save the real title
  // after parsing, then replace it; allow() puts it back on reveal.
  function setDisguiseTitleSoon() {
    const host = location.hostname || '';
    const apply = () => {
      if (!frame || !disguise) return;
      rememberTitle();
      if (host) document.title = host;
      startTitleGuard(host);
    };
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', apply, { once: true });
    } else {
      apply();
    }
  }

  function cover() {
    const host = location.hostname || '';
    putCover(coverHtml(host));
    return host;
  }

  function show() {
    cover();
    if (location.hostname) {
      rememberTitle();
      document.title = location.hostname;
      startTitleGuard(location.hostname);
    }
  }

  // Signed-in visitor with the setting on: cover the whole document on every
  // load. The page keeps loading behind it (gate.js/auth.js keep the cover up
  // through allow()), and the reveal gesture just removes the overlay.
  function startDisguise() {
    if (disguise && frame) return;
    clearFakeRevealed();
    disguise = true;
    putCover(coverHtml(location.hostname || ''), false);
    setDisguiseTitleSoon();
  }

  // Put the whole-page cover back after the user leaves and returns to this
  // tab, or after a reload that asks for it. Used by the launcher when no app
  // frame is open; standalone pages call it from the visibility handler below.
  function recover() {
    if (!fakeEnabled() || !hasToken()) return false;
    if (window.top !== window) return false;
    if (root.hasAttribute('data-malt-own-cover')) return false;
    if (disguise && frame) return false;
    startDisguise();
    return true;
  }

  function allow() {
    // A session check must not remove the disguise before the user reveals
    // it. Only the reveal gesture, or a failed session (deny), ends it.
    if (disguise) return;
    stopTitleGuard();
    root.removeAttribute('data-malt-cover');
    root.removeAttribute('data-auth-check');
    if (frame) {
      frame.hidden = true;
      frame.setAttribute('aria-hidden', 'true');
    }
    try {
      if (document.body) document.body.inert = false;
    } catch {}
    const title = latestTitle || originalTitle;
    latestTitle = '';
    if (title) document.title = title;
  }

  function deny() {
    if (passActive()) {
      allow();
      return;
    }
    // No valid session: this is now the signed-out login gate, not the
    // in-place disguise, so reveal should go to the login page.
    disguise = false;
    show();
  }

  function clearPass() {
    try {
      sessionStorage.removeItem(PASS_KEY);
    } catch {}
  }

  function reveal() {
    if (revealing) return;
    if (disguise) {
      disguise = false;
      pageRevealed = true;
      // A reveal ends any pending internal-reload exemption: the next real
      // reload should ask again.
      clearFakeRevealed();
      markFakeRevealed();
      allow();
      try {
        window.dispatchEvent(new CustomEvent('malt-fake-page-revealed'));
      } catch {}
      return;
    }
    revealing = true;
    try {
      sessionStorage.setItem(PASS_KEY, '1');
    } catch {}
    const next = new URLSearchParams(location.search).get('next');
    const url = new URL('/', location.origin);
    if (!loginPath()) {
      url.searchParams.set('next', location.pathname + location.search + location.hash);
    } else if (next) {
      url.searchParams.set('next', next);
    }
    url.searchParams.set('login', '1');
    location.replace(url.href);
  }

  window.maltCover = {
    allow,
    deny,
    show,
    recover,
    reveal,
    clearPass,
    graceReload: markInternalReload,
    hasPass: passActive,
    hasToken,
    isDisguise: () => disguise,
    pageRevealed: () => pageRevealed,
    errorHtml: coverHtml,
  };

  ensureStyle();

  window.addEventListener('message', (event) => {
    const type = event.data && event.data.type;
    if (
      type === 'malt-embed-arm' &&
      window.parent !== window &&
      event.source === window.parent
    ) {
      armEmbed();
      return;
    }
    if (
      type === 'malt-embed-toggle' &&
      embedArmed &&
      event.source !== window &&
      event.source !== window.parent
    ) {
      try {
        window.parent.postMessage({ type: 'malt-embed-toggle' }, '*');
      } catch {}
      return;
    }
    if (!frame || frame.hidden || event.source !== frame.contentWindow) return;
    if (type === 'malt-fake-reveal') reveal();
    else if (type === 'malt-fake-reload') location.reload();
  });

  // Let an embedding page know it can arm this frame even if its load event
  // fired before the host attached its listener.
  if (window.parent !== window) {
    try {
      window.parent.postMessage({ type: 'malt-embed-ready' }, '*');
    } catch {}
  }

  // Keep the gesture working when the cover iframe has not taken focus, the
  // same fallback the launcher uses for its app cover.
  let ctrlTaps = 0;
  let ctrlTimer = 0;
  document.addEventListener(
    'keydown',
    (event) => {
      if (!frame) return;
      if (
        event.key === 'Control' &&
        !event.repeat &&
        !event.altKey &&
        !event.shiftKey &&
        !event.metaKey
      ) {
        ctrlTaps += 1;
        clearTimeout(ctrlTimer);
        if (ctrlTaps >= 2) {
          ctrlTaps = 0;
          reveal();
        } else {
          ctrlTimer = setTimeout(() => {
            ctrlTaps = 0;
          }, 700);
        }
        return;
      }
      ctrlTaps = 0;
      clearTimeout(ctrlTimer);
    },
    true,
  );

  const token = hasToken();
  const pass = passActive();

  if (!fakeEnabled()) clearFakeRevealed();

  if (!token && !pass) {
    // Stop the parser so the app's own HTML, scripts and downloads never run
    // behind the cover. Everything that should survive is created after
    // stop(): it also cancels a srcdoc load that was already pending, so the
    // iframe is attached afterwards and filled from the inlined Chrome page.
    window.stop();
    cover();
    return;
  }

  if (token && !pass) {
    root.setAttribute('data-auth-check', '');
    if (
      fakeEnabled() &&
      window.top === window &&
      !root.hasAttribute('data-malt-own-cover')
    ) {
      preloadCover();
    }
    // Only a top-level page gets the whole-page disguise. Apps opened in the
    // launcher's full-screen iframe already have the launcher's cover; a
    // second one inside the frame would need another reveal and show through
    // after the outer cover is dismissed. The xCloud entry page supplies its
    // own fake error page and overlay, so it opts out of this one.
    if (
      fakeEnabled() &&
      window.top === window &&
      !root.hasAttribute('data-malt-own-cover') &&
      shouldCoverOnLoad()
    ) {
      startDisguise();
    }
  }

  // The launcher has its own app-frame cover, so it handles a tab return when
  // an app is open and asks us to recover when no app is open. Standalone app
  // pages use this handler directly. xCloud and the launcher opt out because
  // they draw their own cover.
  let pageWasHidden = document.hidden;
  document.addEventListener('visibilitychange', () => {
    const wasHidden = pageWasHidden;
    pageWasHidden = document.hidden;
    if (!wasHidden || pageWasHidden || !fakeEnabled() || !hasToken()) return;
    if (window.top !== window) return;
    if (root.hasAttribute('data-malt-own-cover')) return;
    if (loginPath() && document.body?.classList.contains('app-open')) return;
    const fake = fakePrefs();
    if (fake.trigger !== 'tab' && fake.trigger !== 'both') return;
    recover();
  });
})();
