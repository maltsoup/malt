(() => {
  const SUPABASE_URL = 'https://abpvncfdcdojvmnqbvpx.supabase.co';
  const SUPABASE_KEY = 'sb_publishable_GDucIorPZ-AKzM3XEvp8AA_18W-vitq';

  if (window.maltAuth?.client) return;
  if (!window.supabase?.createClient) {
    window.maltAuth = null;
    return;
  }

  const client = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false
    }
  });

  // Only allow redirects that stay on this origin. This keeps ?next= from
  // being usable as an open redirect.
  function safeNext(value) {
    if (!value) return '';
    try {
      const url = new URL(value, location.origin);
      if (url.origin !== location.origin) return '';
      if (!url.pathname.startsWith('/')) return '';
      return url.pathname + url.search + url.hash;
    } catch {
      return '';
    }
  }

  window.maltAuth = { client, safeNext };
})();
