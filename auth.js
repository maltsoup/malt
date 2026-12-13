(() => {
  // A homepage cached from before the auth gate has no data-auth-out marker.
  // Reload it once through a fresh URL so the old centered layout cannot keep
  // being served from the browser or school proxy cache.
  try {
    const url = new URL(location.href);
    if (
      (url.pathname === '/' || url.pathname === '/index.html') &&
      !document.querySelector('[data-auth-out]') &&
      !url.searchParams.has('fresh')
    ) {
      url.searchParams.set('fresh', '1');
      location.replace(url.pathname + url.search + url.hash);
      return;
    }
  } catch {}

  // Usernames map to the email Supabase Auth uses behind the scenes.
  const USERNAME_EMAILS = {
    malt: 'malt@hot-shot.com'
  };

  const openButton = document.querySelector('[data-auth-open]');
  const dialog = document.querySelector('#auth-dialog');
  const form = document.querySelector('[data-auth-form]');
  const usernameInput = document.querySelector('[data-auth-username]');
  const passwordInput = document.querySelector('[data-auth-password]');
  const errorEl = document.querySelector('[data-auth-error]');
  const submitButton = document.querySelector('[data-auth-submit]');
  const passwordToggle = document.querySelector('[data-password-toggle]');
  const registerButton = document.querySelector('[data-register-toggle]');
  const registerNote = document.querySelector('#register-note');
  const focusSentinel = document.querySelector('[data-auth-focus-sentinel]');

  if (!openButton || !dialog || !form) return;

  const auth = window.maltAuth;
  const cover = window.maltCover;
  if (!auth?.client) {
    openButton.disabled = true;
    document.documentElement.dataset.authState = 'out';
    cover?.deny();
    return;
  }

  const client = auth.client;
  const params = new URLSearchParams(location.search);
  const next = auth.safeNext(params.get('next'));
  const loginRequested = params.get('login') === '1';
  let session = null;
  let redirecting = false;

  function setError(message) {
    errorEl.textContent = message || '';
    errorEl.hidden = !message;
  }

  function setPasswordVisible(visible) {
    passwordInput.type = visible ? 'text' : 'password';
    if (passwordToggle) {
      passwordToggle.setAttribute('aria-pressed', String(visible));
      passwordToggle.setAttribute('aria-label', visible ? 'Hide password' : 'Show password');
    }
  }

  function setRegisterOpen(open) {
    if (!registerButton || !registerNote) return;
    registerNote.hidden = !open;
    registerButton.setAttribute('aria-expanded', String(open));
  }

  function setSignedIn(nextSession) {
    session = nextSession;
    document.documentElement.dataset.authState = nextSession ? 'in' : 'out';
    openButton.textContent = nextSession ? 'Log out' : 'Log in';
    for (const element of document.querySelectorAll('[data-auth-only]')) {
      element.hidden = !nextSession;
    }
    if (!nextSession) {
      document.getElementById('settings-dialog')?.close();
    }
    if (nextSession && next && !redirecting) {
      const here = location.pathname + location.search + location.hash;
      if (next !== here) {
        redirecting = true;
        location.assign(next);
      }
    }
    if (nextSession) {
      cover?.clearPass();
      cover?.allow();
    } else if (loginRequested || cover?.hasPass()) {
      cover?.allow();
    } else {
      cover?.deny();
    }
  }

  async function refreshSession() {
    // The cover hides the page until this settles. Do not leave it blank
    // forever when Supabase is unreachable but a stored token exists.
    let done = false;
    const finish = (nextSession) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      setSignedIn(nextSession);
      if (!nextSession && loginRequested) openDialog();
    };
    const timer = setTimeout(() => finish(null), 10000);
    try {
      const { data } = await client.auth.getSession();
      finish(data.session);
    } catch {
      finish(null);
    }
  }

  client.auth.onAuthStateChange((_event, nextSession) => {
    setSignedIn(nextSession);
  });

  function openDialog() {
    setError('');
    form.reset();
    setPasswordVisible(false);
    setRegisterOpen(false);
    // showModal() focuses the first focusable element. On a touch device,
    // focus the invisible sentinel so the username field does not open the
    // on-screen keyboard before the user taps it.
    const physicalKeyboard = matchMedia('(hover: hover) and (pointer: fine)').matches && navigator.maxTouchPoints === 0;
    if (focusSentinel && !physicalKeyboard) {
      focusSentinel.setAttribute('autofocus', '');
    } else if (focusSentinel) {
      focusSentinel.removeAttribute('autofocus');
    }
    if (!dialog.open) dialog.showModal();
    if (focusSentinel) focusSentinel.removeAttribute('autofocus');
    if (physicalKeyboard) {
      requestAnimationFrame(() => usernameInput.focus({ preventScroll: true }));
    }
  }

  function closeDialog() {
    if (dialog.open) dialog.close();
  }

  openButton.addEventListener('click', async () => {
    if (!session) {
      openDialog();
      return;
    }

    openButton.disabled = true;
    try {
      await client.auth.signOut();
      cover?.clearPass();
      const url = new URL(location.href);
      url.searchParams.delete('next');
      url.searchParams.delete('login');
      history.replaceState({}, '', url.pathname + url.search + url.hash);
      setSignedIn(null);
    } finally {
      openButton.disabled = false;
    }
  });

  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) closeDialog();
  });

  dialog.addEventListener('close', () => {
    setError('');
    setPasswordVisible(false);
    setRegisterOpen(false);
  });

  passwordToggle?.addEventListener('click', () => {
    setPasswordVisible(passwordInput.type === 'password');
  });

  registerButton?.addEventListener('click', () => {
    if (registerNote) setRegisterOpen(registerNote.hidden);
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const username = usernameInput.value.trim().toLowerCase();
    const password = passwordInput.value;

    if (!username || !password) {
      setError('Enter your username and password.');
      return;
    }

    const email = USERNAME_EMAILS[username];
    if (!email) {
      setError('Incorrect username or password.');
      return;
    }

    setError('');
    submitButton.disabled = true;
    submitButton.textContent = 'Logging in…';

    const { data, error } = await client.auth.signInWithPassword({ email, password });

    submitButton.disabled = false;
    submitButton.textContent = 'Log in';

    if (error) {
      setError(friendlyError(error));
      return;
    }

    form.reset();
    setPasswordVisible(false);
    setRegisterOpen(false);
    closeDialog();
    setSignedIn(data.session || null);
    if (!redirecting) openButton.focus();
  });

  function friendlyError(error) {
    const message = String(error?.message || '').toLowerCase();
    if (message.includes('invalid login')) return 'Incorrect username or password.';
    if (message.includes('rate limit')) return 'Too many attempts. Try again in a minute.';
    if (message.includes('email not confirmed')) return 'This account isn’t confirmed.';
    if (message.includes('fetch') || message.includes('network')) {
      return 'Couldn’t reach the server. Check your connection.';
    }
    return 'Couldn’t log in. Try again.';
  }

  refreshSession();
})();
