(() => {
  const USERNAME = 'malt';
  const PASSWORD = '1221';
  const STORAGE_KEY = 'malt-auth';
  const STORAGE_VALUE = 'signed-in';

  const openButton = document.querySelector('[data-auth-open]');
  const label = document.querySelector('[data-auth-label]');
  const dialog = document.querySelector('#auth-dialog');
  const closeButton = document.querySelector('[data-auth-close]');
  const form = document.querySelector('[data-auth-form]');
  const usernameInput = document.querySelector('[data-auth-username]');
  const passwordInput = document.querySelector('[data-auth-password]');
  const errorEl = document.querySelector('[data-auth-error]');
  const accountView = document.querySelector('[data-auth-account]');
  const accountName = document.querySelector('[data-auth-account-name]');
  const logoutButton = document.querySelector('[data-auth-logout]');
  const title = document.querySelector('#auth-title');
  const lede = document.querySelector('[data-auth-lede]');
  const note = document.querySelector('.auth-note');

  if (!openButton || !label || !dialog || !form) return;

  function readSession() {
    try {
      return localStorage.getItem(STORAGE_KEY) === STORAGE_VALUE;
    } catch {
      return false;
    }
  }

  function writeSession(signedIn) {
    try {
      if (signedIn) localStorage.setItem(STORAGE_KEY, STORAGE_VALUE);
      else localStorage.removeItem(STORAGE_KEY);
    } catch {
      /* Storage may be unavailable; the session just won't persist. */
    }
  }

  let signedIn = readSession();

  function setError(message) {
    errorEl.textContent = message || '';
    errorEl.hidden = !message;
  }

  function setSignedIn(next) {
    signedIn = next;

    openButton.dataset.signedIn = signedIn ? 'true' : 'false';
    openButton.setAttribute('aria-label', signedIn ? `Account, signed in as ${USERNAME}` : 'Log in');
    label.textContent = signedIn ? 'Account' : 'Log in';

    form.hidden = signedIn;
    accountView.hidden = !signedIn;
    accountName.textContent = signedIn ? USERNAME : '';
    title.textContent = signedIn ? 'Signed in' : 'Log in';
    lede.textContent = signedIn
      ? 'Welcome back. More is coming soon.'
      : 'Enter your username and password.';
    note.textContent = signedIn
      ? 'Your session stays on this device.'
      : 'Only the owner can sign in.';

    if (!signedIn) setError('');
  }

  function openDialog() {
    setError('');
    if (!signedIn) form.reset();
    if (!dialog.open) dialog.showModal();
    requestAnimationFrame(() => {
      if (signedIn) logoutButton.focus();
      else usernameInput.focus();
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

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const username = usernameInput.value.trim();
    const password = passwordInput.value;

    if (!username || !password) {
      setError('Enter your username and password.');
      return;
    }

    if (username.toLowerCase() !== USERNAME || password !== PASSWORD) {
      setError('That username and password don’t match.');
      return;
    }

    writeSession(true);
    setSignedIn(true);
    form.reset();
    closeDialog();
    openButton.focus();
  });

  logoutButton.addEventListener('click', () => {
    writeSession(false);
    setSignedIn(false);
    closeDialog();
    openButton.focus();
  });

  setSignedIn(signedIn);
})();
