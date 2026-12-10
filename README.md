# Malt

The personal site of Malt — a simple coming-soon landing page.

## Files

- `index.html` — page content.
- `styles.css` — layout and theme.
- `script.js` — copies the site link and updates the year.
- `auth.js` — username/password login via Supabase.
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

The header **Log in** button shows two fields — username and password — and
authenticates against the `personal-archive` Supabase project
(`abpvncfdcdojvmnqbvpx`). Usernames are mapped to the email address
Supabase Auth expects in `auth.js` (`malt` → `malt@hot-shot.com`), so the
password is never stored in the page source. Auth sessions are remembered
in this origin's `localStorage` until **Log out** is clicked.

## Local preview

```sh
python3 -m http.server 8080
```

Then open <http://localhost:8080/>.
