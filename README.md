# Image Data Saver

Keep small thumbnails visible, block heavy images until tapped, and reuse loaded images from a local on-device cache. Built for **Firefox** and **Firefox for Android**.

- **AMO ID**: `image-data-saver@zzskm.github.io`
- **License**: [MIT](LICENSE)

## Features

- **Thumbnails stay, heavy images wait** — Checks `Content-Length` before downloading image bodies. Small thumbnails and icons (default `≤ 50 KB`) load normally; larger images show a tap-to-load placeholder with file size and format.
- **Videos too** — `<video>` files (mp4, webm…) over the same limit become a tap-to-play placeholder. Small clips (up to 8 MB) are cached after the first tap; larger ones stream directly. Audio is never blocked. Can be turned off in Settings.
- **Placeholders that keep the layout** — A placeholder takes the image's declared size when the page provides it, and a square (16:9 for videos) otherwise, so pages do not collapse into thin strips. Adapts to light and dark pages.
- **Tap to load & cache locally** — Tapped images are stored in an on-device IndexedDB LRU cache (configurable count & MB limit) and restored with zero network traffic on revisit.
- **Flexible controls** — Global ON/OFF, per-site whitelist, one-tap "Load everything on this page" (images and videos; videos load without autoplay), quick KB presets (`0 / 30 / 50 / 100 / 200 KB` or custom), and editable thumbnail URL patterns (`/mini/`, `/thumb/`, etc.) under Advanced. Settings save as you change them.
- **Safe site compatibility** — Supports `<picture>` / `srcset` (`imageset`), redirect chains, and strict CSP fallback without modifying security headers; prevents link navigation when tapping blocked images; preserves site 404 fallbacks.
- **Localized UI** — Built-in English, Korean (`ko`), and Japanese (`ja`) support.

## Privacy & Permissions

- **100% local & Private Browsing safe** — No analytics, tracking, or external servers (`data_collection_permissions: none`). Images viewed in Private Windows are never written to persistent storage.
- **`webRequest` / `webRequestBlocking` / `<all_urls>`** — Inspect image and video sizes, cancel heavy or cached files, and send the page `Referer` when fetching tapped ones.
- **`storage` / `unlimitedStorage`** — Store settings and local IndexedDB image cache on your device.

## Notes

- Targets `<img>`, responsive image and media requests (`types: ["image", "imageset", "media"]`). Within `media`, only video files are blocked; audio, subtitles and playlists pass through.
- Streaming players that build video from segments (HLS / DASH via Media Source Extensions) fetch data with XHR/fetch, not as `media`, so they are not affected.
- Large CSS `background-image` assets above the threshold are blocked to save data; use the site whitelist if a site depends on them.

## Development

```bash
npm test          # Unit tests
npm run lint      # Mozilla web-ext lint
npm run build     # AMO Listed ZIP (dist/)
npm run build:dev # Unlisted Android test ZIP (-dev ID)
npm run run:desktop
```
