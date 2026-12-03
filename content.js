// Injected on demand (via chrome.scripting.executeScript) into the active tab
// when the user clicks "Scan this page" in the popup. Not a persistent
// content script, so it isn't listed in manifest.json's content_scripts.
//
// Job: find every "thumbnail" on the page (an <img> wrapped in a clickable
// link), resolve where that link actually goes, and split them into:
//   - sameSite: the link points at another page on THIS site -> candidate
//               for "open it, find the real image, download it"
//   - external: the link points at a different domain -> ignored, per the
//               user's requirement not to follow thumbnails to other sites
//
// This runs once per scan and returns a plain JSON-serializable result;
// it does not itself fetch anything or do the downloading (background.js
// does that), so it stays fast and side-effect free.

(function () {
  const ext = (typeof browser !== 'undefined') ? browser : chrome;

  function getSettings() {
    // Defaults; options.js lets the user override these via storage.
    return ext.storage.local.get({
      minThumbSize: 48, // px; images smaller than this are treated as UI
                         // chrome (icons, avatars, nav arrows), not gallery
                         // thumbnails, and skipped
      allowSubdomains: true, // "same site" includes subdomains of the
                              // current page's registrable domain
      excludePatterns: [], // array of substrings; any href containing one
                            // is dropped even if same-site (e.g. "/ads/")
      siteOverrides: {} // { hostname: { thumbSelector, linkSelector } }
    });
  }

  // Best-effort "registrable domain" extraction without a public-suffix
  // list: strips to the last two labels (example.com from a.b.example.com).
  // Good enough for the common case; options.js lets a user turn subdomain
  // matching off entirely if a site's structure confuses this.
  function registrableDomain(hostname) {
    const parts = hostname.split('.').filter(Boolean);
    if (parts.length <= 2) return hostname;
    return parts.slice(-2).join('.');
  }

  function isSameSite(linkUrl, pageUrl, allowSubdomains) {
    try {
      const a = new URL(linkUrl);
      const b = new URL(pageUrl);
      if (a.hostname === b.hostname) return true;
      if (!allowSubdomains) return false;
      return registrableDomain(a.hostname) === registrableDomain(b.hostname);
    } catch (e) {
      return false;
    }
  }

  function isUsableHref(href) {
    if (!href) return false;
    const h = href.trim().toLowerCase();
    if (h === '' || h === '#') return false;
    if (h.startsWith('javascript:')) return false;
    if (h.startsWith('mailto:')) return false;
    if (h.startsWith('tel:')) return false;
    return true;
  }

  function elementVisibleArea(img) {
    // naturalWidth/Height reflect the real decoded image size even if CSS
    // has scaled the element down, which is what we want: a 2000px photo
    // displayed at 100px in a grid is still a real thumbnail, not an icon.
    const w = img.naturalWidth || img.width || 0;
    const h = img.naturalHeight || img.height || 0;
    return w * h;
  }

  function collectCandidates(settings) {
    const pageUrl = location.href;
    const override = settings.siteOverrides[location.hostname];
    const thumbSelector = (override && override.thumbSelector) || 'img';
    const minArea = settings.minThumbSize * settings.minThumbSize;

    const seen = new Set();
    const sameSite = [];
    const external = [];
    const skippedTooSmall = [];
    const skippedNoLink = [];

    const imgs = Array.from(document.querySelectorAll(thumbSelector));

    for (const img of imgs) {
      // Walk up to the nearest ancestor <a href>. This is the dominant
      // pattern for "click thumbnail -> go to detail/full-image page".
      const anchor = img.closest('a[href]');
      const thumbSrc = img.currentSrc || img.src || '';

      if (!anchor) {
        skippedNoLink.push(thumbSrc);
        continue;
      }

      const href = anchor.getAttribute('href');
      if (!isUsableHref(href)) {
        skippedNoLink.push(thumbSrc);
        continue;
      }

      let absHref;
      try {
        absHref = new URL(href, pageUrl).href;
      } catch (e) {
        skippedNoLink.push(thumbSrc);
        continue;
      }

      if (settings.excludePatterns.some((p) => p && absHref.includes(p))) {
        continue;
      }

      // Size gate only applies when the browser has actually measured the
      // image (naturalWidth > 0); lazy-loaded images with no natural size
      // yet are let through rather than dropped as "too small".
      const area = elementVisibleArea(img);
      if (area > 0 && area < minArea) {
        skippedTooSmall.push(thumbSrc);
        continue;
      }

      if (seen.has(absHref)) continue;
      seen.add(absHref);

      const entry = { detailUrl: absHref, thumbSrc, pageUrl };
      if (isSameSite(absHref, pageUrl, settings.allowSubdomains)) {
        sameSite.push(entry);
      } else {
        external.push(entry);
      }
    }

    return {
      pageUrl,
      pageTitle: document.title,
      sameSite,
      external,
      skippedTooSmall: skippedTooSmall.length,
      skippedNoLink: skippedNoLink.length
    };
  }

  return getSettings().then((settings) => collectCandidates(settings));
})();
