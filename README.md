# Image Data Saver

Small thumbnails load as usual. Big images and videos wait for a tap, then stay on your device for next time. For **Firefox** and **Firefox for Android**.

![Image Data Saver holding back the big images on an article](store/screenshots/01-held-back.png)

- **AMO ID**: `image-data-saver@zzskm.github.io`
- **License**: [MIT](LICENSE)

## Features

- **Small files load, big ones wait.** Anything up to your limit (50 KB by default) loads normally. Bigger images and videos show their size, like "1.8 MB · JPG", and load when you tap.
- **The page keeps its shape.** Placeholders use the size the page gives, or a square (16:9 for videos) when it gives none. They follow light and dark pages.
- **Load once, keep it.** Whatever you tap is cached on your device and opens next time with no data.
- **Whole page in one tap.** The toolbar popup shows how much the page is holding back and loads it all. Videos never autoplay.
- **View all images.** A button on the page (or in the popup) opens every image in a scroll or grid view, with full-size view and save. The page button can be turned off in Settings.
- **Your rules.** Pause, always-load sites, a size limit, and thumbnail address patterns under Advanced. Settings save as you change them.
- **English, Korean and Japanese.**

## Privacy & Permissions

- **100% local & Private Browsing safe** — No analytics, tracking, or external servers (`data_collection_permissions: none`). Images viewed in Private Windows are never written to persistent storage.
- **`webRequest` / `webRequestBlocking` / `<all_urls>`** — Inspect image and video sizes, cancel heavy or cached files, and send a `Referer` when fetching tapped ones (only the origin to other sites, as browsers do by default).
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
