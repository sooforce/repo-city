# Repo City

See any GitHub repository as a 3D city. Folders become raised districts and files become buildings: **height = file size, color = language**.

Everything runs in the browser. The site asks GitHub's public API for the file list (two requests per repository) and draws the city with [three.js](https://threejs.org). There is no server or build step, and no sign-up.

## Features

- Isometric 3D city made of clean, flat-shaded blocks that you can orbit, pan and zoom
- Hover a building to see the file; click it for its size, language, depth, rank in its folder and a link to GitHub
- Click a plate to inspect a folder
- File search with `⌘K` / `Ctrl K` (or `/`)
- Language breakdown by size
- Share link (`?repo=owner/name`, optional `&ref=branch`) and PNG export
- Light and dark themes that follow your system, with a toggle
- Optional GitHub token for private repos and higher rate limits, stored only in your browser
- Phone layout with a bottom panel

## Run it locally

ES modules need a web server, so double-clicking `index.html` won't work:

```bash
python3 -m http.server 8000
# open http://localhost:8000
```

## Publish on GitHub Pages

1. Create a repository (for example `repo-city`) and upload these files to the root of its `main` branch.
2. Go to **Settings → Pages**, set **Source** to *Deploy from a branch*, and choose `main` and `/ (root)`.
3. After a minute or so the site is live at `https://<your-username>.github.io/repo-city/`.

## Files

| File | What it does |
| --- | --- |
| `index.html` | Page structure: the landing page, the city view and the token dialog |
| `style.css` | Design tokens (light and dark), layout and responsive rules |
| `app.js` | 3D rendering, GitHub requests, search, panel, sharing, export and theme |
| `layout.js` | Turns the file list into districts and buildings (squarified treemap); has no dependencies |

## Notes

- GitHub allows 60 unauthenticated API requests per hour per visitor. With a token the limit is 5,000.
- For very large repositories (over 100,000 files) GitHub returns only part of the file list, and the city shows a notice.
- Height uses file size because the GitHub tree API doesn't report line counts.
