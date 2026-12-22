(function () {
  "use strict";

  const { extractHostname, formatBytes } = globalThis.CTLSettings;
  const { describeFormat } = globalThis.CTLPlaceholder;
  const { t, applyI18n } = globalThis.CTLI18n;

  applyI18n(document);

  const viewerTitle = document.getElementById("viewerTitle");
  const sourceLink = document.getElementById("sourceLink");
  const summaryText = document.getElementById("summaryText");
  const modeFeedBtn = document.getElementById("modeFeedBtn");
  const modeGridBtn = document.getElementById("modeGridBtn");
  const hideSmallBtn = document.getElementById("hideSmallBtn");
  const loadAllBtn = document.getElementById("loadAllBtn");
  const stateBanner = document.getElementById("stateBanner");
  const gallery = document.getElementById("gallery");

  const lightbox = document.getElementById("lightbox");
  const lbCounter = document.getElementById("lbCounter");
  const lbMeta = document.getElementById("lbMeta");
  const lbCloseBtn = document.getElementById("lbCloseBtn");
  const lbImage = document.getElementById("lbImage");
  const lbStatus = document.getElementById("lbStatus");
  const lbPrevBtn = document.getElementById("lbPrevBtn");
  const lbNextBtn = document.getElementById("lbNextBtn");
  const lbOpenOrigLink = document.getElementById("lbOpenOrigLink");
  const lbSaveBtn = document.getElementById("lbSaveBtn");

  const MAX_CONCURRENT = 4;
  const params = new URLSearchParams(window.location.search);
  const sessionId = params.get("id") || "";

  let allEntries = [];
  let visibleEntries = [];
  let hideSmall = true;
  let mode = "feed"; // "feed" | "grid"
  let lightboxPos = -1;
  let observer = null;
  let activeFetches = 0;
  const fetchQueue = [];
  const createdObjectUrls = new Set();

  function isHttpUrl(url) {
    return typeof url === "string" && /^https?:\/\//i.test(url);
  }

  function formatMetaLine(entry) {
    const parts = [];
    if (entry.naturalWidth && entry.naturalHeight) {
      parts.push(`${entry.naturalWidth}×${entry.naturalHeight}`);
    } else if (entry.width && entry.height) {
      parts.push(`${entry.width}×${entry.height}`);
    }
    const size = formatBytes(entry.sizeBytes);
    const fmt = describeFormat(entry.contentType, entry.filename || entry.url);
    const sizeFmt = [size, fmt].filter(Boolean).join(" · ");
    if (sizeFmt) parts.push(sizeFmt);
    return parts.join(" · ");
  }

  function downloadFilename(entry, index) {
    if (entry.filename) return entry.filename;
    const num = String(index + 1).padStart(2, "0");
    const fmt = describeFormat(entry.contentType, entry.url).toLowerCase();
    return fmt ? `image-${num}.${fmt}` : `image-${num}`;
  }

  function triggerDownload(blobUrl, filename) {
    const a = document.createElement("a");
    a.href = blobUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      a.remove();
    }, 150);
  }

  function showBanner(text) {
    stateBanner.textContent = text;
    stateBanner.hidden = false;
    gallery.hidden = true;
    hideSmallBtn.hidden = true;
    loadAllBtn.hidden = true;
  }

  function updateSummary() {
    const shown = visibleEntries.length;
    const total = allEntries.length;
    const smallCount = allEntries.filter((e) => e.isSmall).length;

    let knownBytes = 0;
    let remaining = 0;
    for (const entry of visibleEntries) {
      if (typeof entry.sizeBytes === "number" && entry.sizeBytes > 0) {
        knownBytes += entry.sizeBytes;
      }
      if (entry.state === "idle" || entry.state === "error") {
        remaining++;
      }
    }

    const parts = [];
    if (smallCount > 0 && hideSmall) {
      parts.push(t("viewerCountFiltered", [shown, total]));
    } else {
      parts.push(t("viewerCount", [shown]));
    }
    if (knownBytes > 0) {
      parts.push(formatBytes(knownBytes));
    }
    summaryText.textContent = parts.join(" · ");

    if (smallCount > 0) {
      hideSmallBtn.hidden = false;
      hideSmallBtn.setAttribute("aria-pressed", String(hideSmall));
      hideSmallBtn.textContent = t("viewerHideSmall", [smallCount]);
    } else {
      hideSmallBtn.hidden = true;
    }

    if (remaining > 0) {
      loadAllBtn.hidden = false;
      loadAllBtn.textContent = t("viewerLoadRemaining", [remaining]);
    } else {
      loadAllBtn.hidden = true;
    }
  }

  function updateCardUI(entry) {
    const { el, mediaEl, statusEl, imgEl, badgeEl, metaEl, nameEl, saveBtn } = entry.dom;
    const idx = visibleEntries.indexOf(entry);
    const numLabel = `#${idx >= 0 ? idx + 1 : entry.index + 1}`;
    const metaLine = formatMetaLine(entry);

    el.classList.toggle("is-loaded", entry.state === "loaded");
    // Holding the image's place keeps the ones below it off screen, so they are not fetched yet.
    if (entry.width && entry.height) {
      mediaEl.classList.add("has-ratio");
      mediaEl.style.setProperty("--ratio", `${entry.width} / ${entry.height}`);
    }
    badgeEl.textContent = [numLabel, describeFormat(entry.contentType, entry.filename || entry.url)]
      .filter(Boolean)
      .join(" · ");
    metaEl.textContent = [numLabel, metaLine].filter(Boolean).join(" · ");
    nameEl.textContent = entry.filename || entry.alt || entry.url;
    saveBtn.disabled = entry.state !== "loaded" || !entry.blobUrl;

    statusEl.classList.remove("is-error");
    statusEl.replaceChildren();

    if (entry.state === "loaded" && entry.blobUrl) {
      imgEl.hidden = false;
      statusEl.hidden = true;
      if (imgEl.getAttribute("src") !== entry.blobUrl) {
        imgEl.src = entry.blobUrl;
      }
      if (entry.alt) imgEl.alt = entry.alt;
      mediaEl.setAttribute("aria-label", entry.alt || metaEl.textContent);
    } else {
      imgEl.hidden = true;
      statusEl.hidden = false;
      if (entry.state === "loading") {
        const spinner = document.createElement("span");
        spinner.className = "spinner";
        spinner.setAttribute("aria-hidden", "true");
        const label = document.createElement("span");
        label.textContent = t("phLoading");
        statusEl.append(spinner, label);
      } else if (entry.state === "error") {
        statusEl.classList.add("is-error");
        const idxEl = document.createElement("span");
        idxEl.className = "status-index";
        idxEl.textContent = numLabel;
        const label = document.createElement("span");
        label.textContent = t("phRetry");
        statusEl.append(idxEl, label);
      } else {
        const idxEl = document.createElement("span");
        idxEl.className = "status-index";
        idxEl.textContent = numLabel;
        statusEl.append(idxEl);
        if (metaLine) {
          const m = document.createElement("span");
          m.textContent = metaLine;
          statusEl.append(m);
        }
      }
    }

    if (lightboxPos >= 0 && visibleEntries[lightboxPos] === entry) {
      renderLightbox();
    }
  }

  function buildCard(entry) {
    const li = document.createElement("li");
    li.className = "card";

    const mediaEl = document.createElement("div");
    mediaEl.className = "card-media";
    mediaEl.setAttribute("role", "button");
    mediaEl.setAttribute("tabindex", "0");

    const imgEl = document.createElement("img");
    imgEl.className = "card-img";
    imgEl.decoding = "async";
    imgEl.hidden = true;
    imgEl.addEventListener("load", () => {
      if (imgEl.naturalWidth > 0 && imgEl.naturalHeight > 0) {
        entry.naturalWidth = imgEl.naturalWidth;
        entry.naturalHeight = imgEl.naturalHeight;
        updateCardUI(entry);
      }
    });

    const statusEl = document.createElement("div");
    statusEl.className = "card-status";

    const badgeEl = document.createElement("span");
    badgeEl.className = "grid-badge size";

    mediaEl.append(imgEl, statusEl, badgeEl);

    const openOrRetry = () => {
      if (entry.state === "error" || entry.state === "idle") {
        enqueueFetch(entry, true);
        return;
      }
      const pos = visibleEntries.indexOf(entry);
      if (pos >= 0) openLightbox(pos);
    };
    mediaEl.addEventListener("click", openOrRetry);
    mediaEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        openOrRetry();
      }
    });

    const barEl = document.createElement("div");
    barEl.className = "card-bar";

    const infoEl = document.createElement("div");
    infoEl.className = "card-info";

    const metaEl = document.createElement("span");
    metaEl.className = "card-meta size";

    const nameEl = document.createElement("span");
    nameEl.className = "card-name";

    infoEl.append(metaEl, nameEl);

    const saveBtn = document.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = "btn save-btn";
    saveBtn.textContent = t("viewerSave");
    saveBtn.disabled = true;
    saveBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!entry.blobUrl) return;
      const idx = visibleEntries.indexOf(entry);
      triggerDownload(entry.blobUrl, downloadFilename(entry, idx >= 0 ? idx : entry.index));
    });

    barEl.append(infoEl, saveBtn);
    li.append(mediaEl, barEl);

    entry.dom = { el: li, mediaEl, statusEl, imgEl, badgeEl, metaEl, nameEl, saveBtn };
    updateCardUI(entry);
    return li;
  }

  function ensureObserver() {
    if (observer || typeof IntersectionObserver !== "function") return observer;
    observer = new IntersectionObserver(
      (records) => {
        for (const rec of records) {
          if (!rec.isIntersecting) continue;
          const entry = rec.target._ctlEntry;
          if (!entry) continue;
          observer.unobserve(rec.target);
          if (entry.state === "idle") {
            enqueueFetch(entry, false);
          }
        }
      },
      { rootMargin: "600px 0px" }
    );
    return observer;
  }

  function enqueueFetch(entry, priority) {
    if (!entry) return;
    // Queued entries already count as loading; the one being looked at goes first.
    if (fetchQueue.includes(entry)) {
      if (priority) {
        const at = fetchQueue.indexOf(entry);
        fetchQueue.splice(at, 1);
        fetchQueue.unshift(entry);
      }
      return;
    }
    if (entry.state === "loaded" || entry.state === "loading") return;
    entry.state = "loading";
    updateCardUI(entry);
    if (priority) fetchQueue.unshift(entry);
    else fetchQueue.push(entry);
    pumpQueue();
  }

  function pumpQueue() {
    while (activeFetches < MAX_CONCURRENT && fetchQueue.length > 0) {
      const entry = fetchQueue.shift();
      activeFetches++;
      fetchEntry(entry).finally(() => {
        activeFetches--;
        updateSummary();
        pumpQueue();
      });
    }
  }

  async function fetchEntry(entry) {
    try {
      const res = await browser.runtime.sendMessage({
        type: "FETCH_VIEWER_IMAGE",
        sessionId,
        url: entry.url
      });

      if (res && res.ok && res.blob) {
        const typedBlob =
          res.contentType && res.blob.type !== res.contentType
            ? res.blob.slice(0, res.blob.size, res.contentType)
            : res.blob;
        const blobUrl = URL.createObjectURL(typedBlob);
        createdObjectUrls.add(blobUrl);
        entry.blobUrl = blobUrl;
        entry.sizeBytes = res.size || typedBlob.size || entry.sizeBytes;
        entry.contentType = res.contentType || typedBlob.type || entry.contentType;
        entry.filename = res.filename || entry.filename;
        entry.state = "loaded";
        updateCardUI(entry);
        return;
      }
    } catch (_) {}

    entry.state = "error";
    updateCardUI(entry);
  }

  function renderGallery() {
    if (observer) observer.disconnect();
    const hasLarge = allEntries.some((e) => !e.isSmall);
    if (!hasLarge) hideSmall = false;

    visibleEntries = hideSmall ? allEntries.filter((e) => !e.isSmall) : allEntries.slice();
    gallery.replaceChildren();

    const obs = ensureObserver();
    const frag = document.createDocumentFragment();
    for (const entry of visibleEntries) {
      if (!entry.dom) buildCard(entry);
      else updateCardUI(entry);
      entry.dom.el._ctlEntry = entry;
      frag.appendChild(entry.dom.el);
    }
    gallery.appendChild(frag);
    gallery.hidden = false;
    stateBanner.hidden = true;

    for (const entry of visibleEntries) {
      if (entry.state === "idle") {
        if (obs) obs.observe(entry.dom.el);
        else enqueueFetch(entry, false);
      }
    }
    updateSummary();
  }

  function setMode(nextMode) {
    mode = nextMode === "grid" ? "grid" : "feed";
    gallery.classList.toggle("is-feed", mode === "feed");
    gallery.classList.toggle("is-grid", mode === "grid");
    modeFeedBtn.setAttribute("aria-pressed", String(mode === "feed"));
    modeGridBtn.setAttribute("aria-pressed", String(mode === "grid"));
  }

  function renderLightbox() {
    if (lightboxPos < 0 || lightboxPos >= visibleEntries.length) return;
    const entry = visibleEntries[lightboxPos];
    lbCounter.textContent = `${lightboxPos + 1} / ${visibleEntries.length}`;
    lbMeta.textContent = [formatMetaLine(entry), downloadFilename(entry, lightboxPos)]
      .filter(Boolean)
      .join(" · ");
    lbPrevBtn.disabled = lightboxPos <= 0;
    lbNextBtn.disabled = lightboxPos >= visibleEntries.length - 1;
    lbOpenOrigLink.href = isHttpUrl(entry.url) ? entry.url : "#";
    lbOpenOrigLink.hidden = !isHttpUrl(entry.url);

    if (entry.state === "loaded" && entry.blobUrl) {
      lbImage.hidden = false;
      lbStatus.hidden = true;
      if (lbImage.getAttribute("src") !== entry.blobUrl) {
        lbImage.src = entry.blobUrl;
      }
      lbImage.alt = entry.alt || "";
      lbSaveBtn.disabled = false;
    } else {
      lbImage.hidden = true;
      lbStatus.hidden = false;
      lbStatus.textContent = entry.state === "error" ? t("phRetry") : t("phLoading");
      lbSaveBtn.disabled = true;
      if (entry.state !== "error") enqueueFetch(entry, true);
    }
  }

  function openLightbox(pos) {
    lightboxPos = pos;
    lightbox.hidden = false;
    document.body.classList.add("has-lightbox");
    renderLightbox();
    lbCloseBtn.focus();
  }

  function closeLightbox() {
    lightboxPos = -1;
    lightbox.hidden = true;
    lbImage.removeAttribute("src");
    document.body.classList.remove("has-lightbox");
  }

  modeFeedBtn.addEventListener("click", () => setMode("feed"));
  modeGridBtn.addEventListener("click", () => setMode("grid"));

  hideSmallBtn.addEventListener("click", () => {
    hideSmall = !hideSmall;
    renderGallery();
  });

  loadAllBtn.addEventListener("click", () => {
    for (const entry of visibleEntries) {
      if (entry.state === "idle" || entry.state === "error") {
        if (observer && entry.dom) observer.unobserve(entry.dom.el);
        enqueueFetch(entry, false);
      }
    }
    updateSummary();
  });

  lbCloseBtn.addEventListener("click", closeLightbox);
  lbPrevBtn.addEventListener("click", () => {
    if (lightboxPos > 0) {
      lightboxPos--;
      renderLightbox();
    }
  });
  lbNextBtn.addEventListener("click", () => {
    if (lightboxPos < visibleEntries.length - 1) {
      lightboxPos++;
      renderLightbox();
    }
  });
  lbSaveBtn.addEventListener("click", () => {
    if (lightboxPos < 0 || lightboxPos >= visibleEntries.length) return;
    const entry = visibleEntries[lightboxPos];
    if (!entry.blobUrl) return;
    triggerDownload(entry.blobUrl, downloadFilename(entry, lightboxPos));
  });
  lbStatus.addEventListener("click", () => {
    const entry = visibleEntries[lightboxPos];
    if (entry && entry.state === "error") enqueueFetch(entry, true);
  });
  lightbox.addEventListener("click", (e) => {
    if (e.target === lightbox || e.target.id === "lbStage") closeLightbox();
  });
  document.addEventListener("keydown", (e) => {
    if (lightboxPos < 0) return;
    if (e.key === "Escape") {
      closeLightbox();
    } else if (e.key === "ArrowLeft" && lightboxPos > 0) {
      lightboxPos--;
      renderLightbox();
    } else if (e.key === "ArrowRight" && lightboxPos < visibleEntries.length - 1) {
      lightboxPos++;
      renderLightbox();
    }
  });

  window.addEventListener("pagehide", (e) => {
    if (e.persisted) return;
    for (const url of createdObjectUrls) {
      try {
        URL.revokeObjectURL(url);
      } catch (_) {}
    }
    createdObjectUrls.clear();
  });

  async function init() {
    if (!sessionId) {
      showBanner(t("viewerSessionMissing"));
      return;
    }
    let session = null;
    try {
      session = await browser.runtime.sendMessage({ type: "GET_VIEWER_SESSION", sessionId });
    } catch (_) {}

    if (!session || !session.ok || !Array.isArray(session.items) || session.items.length === 0) {
      showBanner(t("viewerSessionMissing"));
      return;
    }

    const title = session.pageTitle || extractHostname(session.pageUrl) || t("viewerHeading");
    viewerTitle.textContent = title;
    document.title = `${title} — ${t("viewerHeading")}`;

    if (isHttpUrl(session.pageUrl)) {
      sourceLink.href = session.pageUrl;
      sourceLink.textContent = extractHostname(session.pageUrl) || session.pageUrl;
      sourceLink.hidden = false;
    }

    allEntries = session.items.map((item, index) => ({
      ...item,
      index,
      naturalWidth: null,
      naturalHeight: null,
      blobUrl: "",
      state: "idle",
      dom: null
    }));

    hideSmall = allEntries.some((e) => !e.isSmall);
    renderGallery();
  }

  init();
})();
