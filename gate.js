(() => {
  const root = document.documentElement;
  const auth = window.maltAuth;
  const current = location.pathname + location.search + location.hash;
  let settled = false;

  function loginPage() {
    const url = new URL('/', location.origin);
    url.searchParams.set('next', current);
    url.searchParams.set('login', '1');
    return url.href;
  }

  function deny() {
    if (settled) return;
    settled = true;
    location.replace(loginPage());
  }

  function allow() {
    if (settled) return;
    settled = true;
    root.removeAttribute('data-auth-gate');
  }

  if (!auth?.client) {
    deny();
    return;
  }

  // getSession() normally resolves from local storage without a network
  // round-trip. The timeout only covers a broken/blocked Supabase client.
  const timer = setTimeout(deny, 10000);
  auth.client.auth
    .getSession()
    .then(({ data }) => {
      clearTimeout(timer);
      if (data.session) allow();
      else deny();
    })
    .catch(() => {
      clearTimeout(timer);
      deny();
    });
})();
