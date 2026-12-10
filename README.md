# Malt

A minimal coming-soon page: a flat dark background, centered “coming soon”
text, and a white login button in the top-right corner.

## Files

- `index.html` — page markup.
- `styles.css` — flat dark theme.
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

## Login

The white **Log in** button opens two fields — username and password — and
authenticates against the `personal-archive` Supabase project
(`abpvncfdcdojvmnqbvpx`). Usernames are mapped to the email address
Supabase Auth expects in `auth.js` (`malt` → `malt@hot-shot.com`), so the
password is never stored in the page source. While signed in, the button
reads **Log out** and clears the session when clicked. Sessions are
remembered in this origin's `localStorage`.

The login panel also has a **Register** button below **Log in**; clicking it
shows that accounts are requested by adding `malths` on Discord. The
password field has an eye button to show or hide the password.

## Local preview

```sh
python3 -m http.server 8080
```

Then open <http://localhost:8080/>.
