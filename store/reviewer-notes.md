# Notes to reviewer (paste into "Notes to Reviewer")

No remote code, no bundler, no minification. The uploaded files are the `src/` folder as is, zipped with `web-ext build -s src`.

Permissions:
- webRequest, webRequestBlocking, <all_urls>: read the size of image and video responses, cancel the ones over the user's limit, and send a Referer (the browser's default policy: only the origin to other sites) when the user taps to load one.
- storage, unlimitedStorage: settings, and a local IndexedDB cache of images the user chose to load.

No data leaves the device (data_collection_permissions: none). Images viewed in private windows are never written to storage.

To test: open any page with large photos. Images over 50 KB become "Tap to load" placeholders; tap one to load it, or use "Load …" in the toolbar popup. The "Load all images on this page" button drawn in each placeholder loads every held-back image of that page in place, and the ones that turn up later while scrolling.
