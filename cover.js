(() => {
  if (window.maltCover) return;

  const PASS_KEY = 'malt-cover-pass';
  const AUTH_KEY = /^sb-.*-auth-token(?:\.\d+)?$/;
  const FAKE_KEY = 'malt-fake-error';
  const FAKE_TRIGGER_KEY = 'malt-fake-error-trigger';
  const FAKE_REVEALED_KEY = 'malt-fake-revealed';
  const FAKE_INTERNAL_RELOAD_KEY = 'malt-fake-internal-reload';
  const COVER_URL = '/fake-error.html?v=5';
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
      'z-index:2147483647;background:#fff}';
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

  function fallbackPage(host) {
    const name = host || 'this site';
    return (
      '<!doctype html><html><head><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<title>' + name + '</title><style>' +
      'html,body{height:100%}body{margin:0;background:#fff;color:#202124;' +
      'font:14px/1.5 system-ui,"Segoe UI",Arial,sans-serif;display:grid;' +
      'place-items:center;text-align:center}h1{font-size:1.4rem;' +
      'font-weight:400;margin:0 0 .6rem}p{margin:0;color:#5f6368}' +
      '</style></head><body><main><h1>This site can’t be reached</h1>' +
      '<p><strong>' + name + '</strong>’s server IP address could not be found.</p>' +
      '<p style="margin-top:1rem;color:#80868b">ERR_NAME_NOT_RESOLVED</p>' +
      '</main><script>let n=0,t=0;' +
      'function r(){parent.postMessage({type:"malt-fake-reveal"},"*");}' +
      'addEventListener("keydown",e=>{' +
      'if(e.key==="Control"&&!e.repeat&&!e.altKey&&!e.shiftKey&&!e.metaKey){' +
      'n+=1;clearTimeout(t);if(n>=2){n=0;r();}' +
      'else{t=setTimeout(()=>n=0,700);}return;}n=0;clearTimeout(t);});' +
      '<\/script></body></html>'
    );
  }

  function putCover(html, setTitle = true) {
    ensureStyle();
    rememberTitle();
    root.setAttribute('data-malt-cover', '');
    if (!frame) {
      frame = document.createElement('iframe');
      frame.id = 'malt-cover-frame';
      frame.title = 'This site can’t be reached';
      frame.setAttribute('aria-hidden', 'false');
      frame.setAttribute('tabindex', '0');
      root.appendChild(frame);
    }
    frame.srcdoc = html;
    try {
      frame.addEventListener(
        'load',
        () => {
          if (!frame) return;
          try {
            frame.focus();
          } catch {}
        },
        { once: true },
      );
    } catch {}
    if (setTitle && location.hostname) {
      document.title = location.hostname;
      startTitleGuard(location.hostname);
    }
    try {
      if (document.body) document.body.inert = true;
    } catch {}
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
    if (frame) return location.hostname || '';
    const host = location.hostname || '';
    putCover(fallbackPage(host));
    return host;
  }

  function loadCover(host) {
    // The real page has the details, retry button and gestures. The fallback
    // above is only for a failed fetch. Resolve against the document URL, not
    // a cross-origin <base> (GD points its base at jsDelivr).
    fetch(new URL(COVER_URL, location.href).href)
      .then((response) => {
        if (!response.ok) throw new Error('cover ' + response.status);
        return response.text();
      })
      .then((html) => {
        if (!frame) return;
        if (host) html = html.split('malt.pepr.org').join(host);
        frame.srcdoc = html;
      })
      .catch(() => {});
  }

  function show() {
    const host = cover();
    if (location.hostname) {
      rememberTitle();
      document.title = location.hostname;
      startTitleGuard(location.hostname);
    }
    loadCover(host);
  }

  // Signed-in visitor with the setting on: cover the whole document on every
  // load. The page keeps loading behind it (gate.js/auth.js keep the cover up
  // through allow()), and the reveal gesture just removes the overlay.
  function startDisguise() {
    if (disguise && frame) return;
    clearFakeRevealed();
    disguise = true;
    const host = location.hostname || '';
    putCover(fallbackPage(host), false);
    loadCover(host);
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
      frame.remove();
      frame = null;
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
  };

  ensureStyle();

  window.addEventListener('message', (event) => {
    if (!frame || event.source !== frame.contentWindow) return;
    const type = event.data && event.data.type;
    if (type === 'malt-fake-reveal') reveal();
    else if (type === 'malt-fake-reload') location.reload();
  });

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
    // iframe and its fallback are attached afterwards, then filled with the
    // real error page over fetch/srcdoc.
    window.stop();
    const host = cover();
    loadCover(host);
    return;
  }

  if (token && !pass) {
    root.setAttribute('data-auth-check', '');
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
