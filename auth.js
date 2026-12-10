(() => {
  const SUPABASE_URL = 'https://abpvncfdcdojvmnqbvpx.supabase.co';
  const SUPABASE_KEY = 'sb_publishable_GDucIorPZ-AKzM3XEvp8AA_18W-vitq';

  const openButton = document.querySelector('[data-auth-open]');
  const label = document.querySelector('[data-auth-label]');
  const dialog = document.querySelector('#auth-dialog');
  const closeButton = document.querySelector('[data-auth-close]');
  const form = document.querySelector('[data-auth-form]');
  const emailInput = document.querySelector('[data-auth-email]');
  const passwordInput = document.querySelector('[data-auth-password]');
  const errorEl = document.querySelector('[data-auth-error]');
  const submitButton = document.querySelector('[data-auth-submit]');
  const accountView = document.querySelector('[data-auth-account]');
  const accountEmail = document.querySelector('[data-auth-account-email]');
  const logoutButton = document.querySelector('[data-auth-logout]');
  const title = document.querySelector('#auth-title');
  const lede = document.querySelector('[data-auth-lede]');
  const note = document.querySelector('.auth-note');

  if (!openButton || !label || !dialog || !form) return;

  if (!window.supabase?.createClient) {
    openButton.disabled = true;
    openButton.title = 'Login is unavailable right now.';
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

  function setSignedIn(signedIn) {
    const email = signedIn && session?.user?.email ? session.user.email : '';

    openButton.dataset.signedIn = signedIn ? 'true' : 'false';
    openButton.setAttribute(
      'aria-label',
      signedIn && email ? `Account, signed in as ${email}` : 'Log in'
    );
    label.textContent = signedIn ? 'Account' : 'Log in';

    form.hidden = signedIn;
    accountView.hidden = !signedIn;
    accountEmail.textContent = email;
    title.textContent = signedIn ? 'Owner account' : 'Owner log in';
    lede.textContent = signedIn
      ? 'You’re signed in. The archive is still being built.'
      : 'Sign in with the account for your personal archive.';
    note.textContent = signedIn
      ? 'Your session stays on this device.'
      : 'Only the owner can sign in.';

    if (!signedIn) setError('');
  }

  async function refreshSession() {
    try {
      const { data, error } = await client.auth.getSession();
      session = error ? null : data.session;
    } catch {
      session = null;
    }
    setSignedIn(!!session);
  }

  client.auth.onAuthStateChange((_event, nextSession) => {
    session = nextSession;
    setSignedIn(!!session);
  });

  function openDialog() {
    setError('');
    if (!session) form.reset();
    if (!dialog.open) dialog.showModal();
    requestAnimationFrame(() => {
      if (session) logoutButton.focus();
      else emailInput.focus();
    });
  }

  function closeDialog() {
    if (dialog.open) dialog.close();
  }

  openButton.addEventListener('click', openDialog);
  closeButton.addEventListener('click', closeDialog);

  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) closeDialog();
  });

  dialog.addEventListener('close', () => setError(''));

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const email = emailInput.value.trim();
    const password = passwordInput.value;

    if (!email || !password) {
      setError('Enter your email and password.');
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
    closeDialog();
    openButton.focus();
  });

  logoutButton.addEventListener('click', async () => {
    logoutButton.disabled = true;
    logoutButton.textContent = 'Logging out…';
    await client.auth.signOut();
    logoutButton.disabled = false;
    logoutButton.textContent = 'Log out';
    closeDialog();
    openButton.focus();
  });

  function friendlyError(error) {
    const message = String(error?.message || '').toLowerCase();
    if (message.includes('invalid login')) return 'That email and password don’t match.';
    if (message.includes('email not confirmed')) return 'This account hasn’t been confirmed yet.';
    if (message.includes('rate limit')) return 'Too many attempts. Wait a minute, then try again.';
    if (message.includes('fetch') || message.includes('network')) {
      return 'Could not reach Supabase. Check your connection.';
    }
    return error?.message || 'Could not log in.';
  }

  refreshSession();
})();
