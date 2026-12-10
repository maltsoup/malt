# Malt

The personal site of Malt — a simple coming-soon landing page.

## Files

- `index.html` — page content.
- `styles.css` — layout and theme.
- `script.js` — copies the site link and updates the year.
- `auth.js` — simple username/password check.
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

The header **Log in** button uses a simple username and password check in
`auth.js` (username `malt`, password `1221`). It is a light gate only:
since the check runs entirely in the browser, anyone can read the
credentials in the page source. A successful login is remembered in this
origin's `localStorage` until **Log out** is clicked.

## Local preview

```sh
python3 -m http.server 8080
```

Then open <http://localhost:8080/>.
