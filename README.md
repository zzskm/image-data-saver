# Image Data Saver

Keep small thumbnails visible, block heavy images until tapped, and reuse loaded images from a local on-device cache. Built for **Firefox** and **Firefox for Android**.

- **AMO ID**: `image-data-saver@zzskm.github.io`
- **License**: [MIT](LICENSE)

## Features

- **Thumbnails stay, heavy images wait** — Checks `Content-Length` before downloading image bodies. Small thumbnails and icons (default `≤ 50 KB`) load normally; larger images show a clickable placeholder with file size.
- **Tap to load & cache locally** — Tapped images are stored in an on-device IndexedDB LRU cache (configurable count & MB limit) and restored with zero network traffic on revisit.
- **Flexible controls** — Global ON/OFF, per-site whitelist, one-tap "Load all on page", quick KB presets (`0 / 30 / 50 / 100 / 200 KB` or custom), and editable thumbnail URL patterns (`/mini/`, `/thumb/`, etc.).
- **Safe site compatibility** — Supports `<picture>` / `srcset` (`imageset`), redirect chains, and strict CSP fallback without modifying security headers; prevents link navigation when tapping blocked images; preserves site 404 fallbacks.
- **Localized UI** — Built-in English, Korean (`ko`), and Japanese (`ja`) support.

## Privacy & Permissions

- **100% local & Private Browsing safe** — No analytics, tracking, or external servers (`data_collection_permissions: none`). Images viewed in Private Windows are never written to persistent storage.
- **`webRequest` / `webRequestBlocking` / `<all_urls>`** — Inspect image `Content-Length`, cancel heavy or cached images, and send the page `Referer` when fetching tapped images.
- **`storage` / `unlimitedStorage`** — Store settings and local IndexedDB image cache on your device.

## Notes

- Targets `<img>` and responsive image requests (`types: ["image", "imageset"]`); animated GIFs served as HTML5 `<video>` are not blocked.
- Large CSS `background-image` assets above the threshold are blocked to save data; use the site whitelist if a site depends on them.

## Development

```bash
npm test          # Unit tests
npm run lint      # Mozilla web-ext lint
npm run build     # AMO Listed ZIP (dist/)
npm run build:dev # Unlisted Android test ZIP (-dev ID)
npm run run:desktop
```
