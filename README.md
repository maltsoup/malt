# Malt

The personal site of Malt — a simple coming-soon landing page.

## Files

- `index.html` — page content.
- `styles.css` — layout and theme.
- `script.js` — copies the site link and updates the year.
- `CNAME` — custom domain (`malt.127broadband.net`).

## Hosting

Designed for GitHub Pages with the custom domain set to
`malt.127broadband.net`. The DNS record should be:

| Type  | Host | Target              |
| ----- | ---- | ------------------- |
| CNAME | malt | `maltsoup.github.io` |

The contact line is intentionally a placeholder; replace
`Contact <span>coming soon</span>` in `index.html` when there is a real
contact link.

## Local preview

```sh
python3 -m http.server 8080
```

Then open <http://localhost:8080/>.
