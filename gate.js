(() => {
  const cover = window.maltCover;
  const auth = window.maltAuth;
  let settled = false;

  function allow() {
    if (settled) return;
    settled = true;
    cover?.allow();
  }

  function deny() {
    if (settled) return;
    settled = true;
    cover?.deny();
  }

  if (cover?.hasPass()) {
    allow();
    return;
  }

  if (!auth?.client) {
    deny();
    return;
  }

  // getSession() normally resolves from local storage, refreshing an expired
  // access token when it can. The timeout only covers a broken/blocked
  // Supabase client.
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
