# Image Data Saver

Save mobile data on **Firefox** and **Firefox for Android** by keeping small thumbnails and UI icons intact while blocking heavy images until you tap to load them — and reusing loaded images from a local on-device cache. 🖼️⚡

- **AMO Add-on ID**: `image-data-saver@zzskm.github.io`
- **Repository**: `https://github.com/zzskm/image-data-saver`
- **License**: [MIT](LICENSE)

---

## ✨ What It Does

- **Keep Thumbnails, Block Only Heavy Images** — Inspects HTTP `Content-Length` headers *before* downloading image bodies so small thumbnails, avatars, and icons (default `≤ 50 KB`) load normally while large images are canceled before downloading.
- **Tap-to-Load with File Size Preview** — Blocked images show a clean clickable placeholder with the exact file size (e.g., `167 KB`). Tapping an image inside a link (`<a>`) or lightbox loads the image without navigating away.
- **Local Image Cache (IndexedDB + LRU)** — Every image you tap is saved locally on your device. Revisiting a page restores cached images instantly with **0 network bytes**, with configurable max item count and cache size (MB).
- **One-Tap "Load All" & Per-Site Whitelist** — Load every blocked image on the current page in one tap, or exempt trusted sites from the popup.

## 🎛️ Flexible Filtering

- **Customizable Size Threshold** — Quick presets (`0 KB` block all, `30`, `50`, `100`, `200 KB`) or any custom KB limit in Options.
- **Thumbnail URL Patterns** — Automatically allow known thumbnail paths (e.g., `/mini/`, `/thumb/`, `_thumb`, `/avatar`, `/icon`) plus custom `re:` regular expressions.
- **Unknown Size Handling** — Choose whether to block or allow images whose servers omit `Content-Length`.
- **Site Whitelist** — Exempt specific domains (including subdomains) with one tap from the popup or via the Options page.

## 🔄 How Hybrid Loading Works

1. **Cached Hit (`onBeforeRequest`)** — If an image is already in IndexedDB, the network request is canceled immediately (`0 bytes`) and restored from local cache.
2. **Header Check (`onHeadersReceived`)** — Small thumbnails (`≤ threshold`) and SVG icons pass straight through; large images are canceled before their body downloads.
3. **Tap to Fetch & Cache** — Tapping a placeholder fetches the image in the background (with cookies and the original page `Referer` for hotlink-protected sites), saves it in IndexedDB, and displays it via `blob:`.
4. **Automatic CSP Fallback** — On strict sites whose `Content-Security-Policy` blocks `blob:` URLs in `img-src`, the extension falls back seamlessly to allowing the original image URL directly — without ever weakening or modifying CSP headers.

## ⚡ Built for Mobile & Real Websites

- Full `<picture>`, `<source>`, and `srcset` responsive image support
- Distinguishes extension-blocked images from genuine HTTP 404 errors so site-side fallbacks (e.g., `.webp` → `.jpg`) keep working
- Clean light & dark mode placeholder and UI styling
- Zero build step, zero bundler, plain vanilla JavaScript

## 🔒 Privacy First

**100% local.** Image Data Saver does **not** collect, track, or transmit any personal data or browsing history (`data_collection_permissions.required: ["none"]`). All settings and cached images stay strictly on your device.

## 🔐 Permissions Explained

- **`webRequest` & `webRequestBlocking`** — Inspect `Content-Length` headers before downloading image bodies, cancel heavy or already-cached images, and pass the page `Referer` when fetching user-tapped images.
- **`<all_urls>`** — Apply image data saving across all websites you visit (except whitelisted domains).
- **`storage`** — Save your preferences, thumbnail patterns, site whitelist, and CSP fallback URL list locally.
- **`unlimitedStorage`** — Prevent mobile browsers from unexpectedly evicting your local IndexedDB image cache.

Works on **Firefox Desktop** and **Firefox for Android**.

## ⚠️ Known Limitations & Site Behaviors

1. **Animated GIFs Served as `<video>` (MP4/WebM)**
   - Many modern mobile sites convert animated GIFs into HTML5 `<video>` streams rather than `<img>` elements. Because Image Data Saver targets image requests (`types: ["image"]`), video streams are not blocked.
2. **CSS `background-image` Above Threshold**
   - Small CSS background thumbnails (such as list thumbnails under 50 KB) load automatically. Very large CSS `background-image` assets above the threshold are also blocked to save data, though click-to-load placeholders apply to `<img>` elements (use **Whitelist** or **Disable** for sites that rely on huge CSS backgrounds).
3. **Strict CSP Sites (`blob:` Blocked)**
   - To preserve site security and comply with Mozilla policies, Image Data Saver never alters `Content-Security-Policy` headers. On sites that disallow `blob:` in `img-src`, the extension automatically falls back to direct loading + browser cache.

---

## 🛠️ Development & Testing

```bash
npm test          # Run unit tests
npm run lint      # Validate with Mozilla web-ext linter
npm run build     # Build AMO Listed ZIP in dist/
npm run build:dev # Build Unlisted Android test ZIP (-dev ID) in dist/
npm run run:desktop
```
