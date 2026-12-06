# Image Data Saver

A lightweight **Firefox** and **Firefox for Android** extension that saves mobile data by keeping small thumbnails and UI icons intact while blocking large images until you tap to load them — and reusing loaded images from a local IndexedDB cache.

- **AMO ID**: `image-data-saver@zzskm.github.io`
- **Repository**: `https://github.com/zzskm/image-data-saver`
- **License**: [MIT](LICENSE)

## Features

- **Keep Thumbnails, Block Only Large Images (2-Stage Filtering)**
  - Inspects `Content-Length` response headers via `webRequest.onHeadersReceived` before image bodies download: small thumbnails, icons, and avatars under the threshold (default **50 KB**) load normally while larger images are canceled before downloading.
  - Supports customizable thumbnail URL patterns (e.g., `/mini/`, `/thumb/`, `_thumb`, `/avatar`, `/icon`) and a configurable KB threshold (`0 KB` to block all images, or any custom limit).
- **Tap-to-Load with File Size Preview**
  - Blocked images show a clean clickable placeholder displaying the image's file size (e.g., `167 KB`).
  - Tapping a blocked image inside a link (`<a>`) or lightbox loads the image without navigating away.
- **Hybrid Local Caching (IndexedDB + Automatic CSP Fallback)**
  - Tapped images are fetched in the background (preserving cookies and the page `Referer` for hotlink-protected images) and stored in an **IndexedDB LRU cache** (configurable max item count & max MB).
  - Revisiting a cached image cancels the network request at `onBeforeRequest` (0 bytes transferred) and restores it immediately from local cache.
  - If a strict website CSP blocks `blob:` URLs in `img-src`, the extension automatically falls back to allowing the original image URL directly without modifying any CSP headers.
- **Responsive & Site-Friendly**
  - Handles `<picture>`, `<source>`, and `srcset` responsive images.
  - Distinguishes extension-blocked images from genuine HTTP 404/network errors so site-side error fallbacks (such as `.webp` → `.jpg`) continue working normally.
- **Mobile-Friendly Controls**
  - Popup UI for one-tap global ON/OFF, per-site whitelist, "Load all images on this page", quick KB threshold presets (`0 / 30 / 50 / 100 / 200 KB`), and cache stats/clear.
  - Full Options page for custom thresholds, thumbnail URL patterns, whitelist management, and cache limits.

## Privacy

Image Data Saver does **not** collect, track, or transmit any user data or browsing history to external servers (`data_collection_permissions.required: ["none"]`). All preferences and cached images remain strictly local on your device.

## Project Structure

```text
image-data-saver/
├── src/                    # Extension root (packaged directly by web-ext)
│   ├── manifest.json       # MV2 + gecko_android + data_collection_permissions
│   ├── background.js       # IndexedDB LRU cache + 2-stage webRequest filter
│   ├── content.js          # Placeholders, tap-to-load, <picture>/CSP fallback
│   ├── lib/
│   │   ├── settings.js     # Defaults, validation, host/byte utilities
│   │   └── filter.js       # Pure request-filtering and srcset parsing logic
│   ├── popup/              # Toolbar / Android extension popup UI
│   ├── options/            # Detailed settings page
│   └── icons/              # 48/96/128 PNG & SVG icons
├── scripts/
│   ├── generate-icons.mjs  # Zero-dependency PNG icon generator
│   └── build-dev.mjs       # Builds Unlisted test ZIP with -dev add-on ID
├── tests/
│   └── filter.test.mjs     # Node.js unit tests
├── LICENSE
└── package.json
```

## Development & Testing

### Unit Tests & Linting
```bash
npm test
npm run lint
```

### Quick Desktop Testing (Mobile Simulation, No ADB Needed)
```bash
npm run run:desktop
```
Toggle Responsive Design Mode (`Ctrl + Shift + M`) with an Android Firefox User-Agent to test mobile websites directly.

### Testing on Firefox for Android Without ADB (Unlisted `.xpi`)
1. Build a dev package using a separate `-dev` ID (`image-data-saver-dev@zzskm.github.io`) so it does not conflict with the public Listed ID:
   ```bash
   npm run build:dev
   ```
2. Upload `dist/image_data_saver_dev-1.0.0.zip` to [AMO Developer Hub](https://addons.mozilla.org/developers/) under **On your own (Unlisted)** and download the signed `.xpi`.
3. Transfer the `.xpi` to your Android device, open Firefox for Android → **Settings → About Firefox** → tap the Firefox logo 5 times to enable the debug menu → **Settings → Install extension from file**.

### Building for AMO Public Release
```bash
npm run lint
npm run build
```
Upload `dist/image_data_saver-1.0.0.zip` to AMO under **On this site (Listed)** with both **Firefox** and **Firefox for Android** selected.
