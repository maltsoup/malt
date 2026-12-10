# Malt

The personal site of Malt — a simple coming-soon landing page.

## Files

- `index.html` — page content.
- `styles.css` — layout and theme.
- `script.js` — copies the site link and updates the year.
- `auth.js` — email/password login against Supabase.
- `vendor/supabase.js` — vendored Supabase JS 2.120.0.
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

The contact line is intentionally a placeholder; replace
`Contact <span>coming soon</span>` in `index.html` when there is a real
contact link.

## Login

The header **Log in** button signs in with email and password against the
`personal-archive` Supabase project (`abpvncfdcdojvmnqbvpx`). The
publishable key is in `auth.js` and is safe to expose in the browser; all
data access is protected by Supabase RLS. Signups are disabled in the
project, so only existing accounts can sign in.

Sessions are stored in this origin's `localStorage`. The archive app is
served from the Supabase origin, which is a separate browser origin, so
it may ask you to sign in there separately.

## Local preview

```sh
python3 -m http.server 8080
```

Then open <http://localhost:8080/>.
