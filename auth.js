(() => {
  const SUPABASE_URL = 'https://abpvncfdcdojvmnqbvpx.supabase.co';
  const SUPABASE_KEY = 'sb_publishable_GDucIorPZ-AKzM3XEvp8AA_18W-vitq';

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

  if (!openButton || !dialog || !form) return;

  if (!window.supabase?.createClient) {
    openButton.disabled = true;
    return;
  }

  const client = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false
    }
  });

  let session = null;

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

  function setSignedIn(next) {
    session = next;
    openButton.textContent = next ? 'Log out' : 'Log in';
    for (const element of document.querySelectorAll('[data-auth-only]')) {
      element.hidden = !next;
    }
  }

  async function refreshSession() {
    try {
      const { data } = await client.auth.getSession();
      setSignedIn(data.session);
    } catch {
      setSignedIn(null);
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
    if (!dialog.open) dialog.showModal();
    requestAnimationFrame(() => usernameInput.focus());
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

    const { error } = await client.auth.signInWithPassword({ email, password });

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
    openButton.focus();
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
