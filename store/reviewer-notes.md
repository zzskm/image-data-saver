# Notes to reviewer (paste into "Notes to Reviewer")

No remote code, no bundler, no minification. The uploaded files are the `src/` folder as is, zipped with `web-ext build -s src`.

Permissions:
- webRequest, webRequestBlocking, <all_urls>: read the size of image and video responses, cancel the ones over the user's limit, and send a Referer (the browser's default policy: only the origin to other sites) when the user taps to load one.
- storage, unlimitedStorage: settings, and a local IndexedDB cache of images the user chose to load.

No data leaves the device (data_collection_permissions: none). Images viewed in private windows are never written to storage.

To test: open any page with large photos. Images over 50 KB become "Tap to load" placeholders; tap one to load it, or use "Load …" / "View all images" in the toolbar popup. "View all images" is also a button at the bottom left of pages with held-back images (closed shadow root, can be turned off in Settings). "View all images" opens `viewer/viewer.html` using an in-memory session from the background script; images are fetched only when viewed or requested, and private windows are never written to storage.
