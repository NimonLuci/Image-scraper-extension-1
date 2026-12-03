# Gallery Image Scraper

A browser extension. You open the page with the thumbnail grid, click the
toolbar icon, and it:

1. **Finds every thumbnail that's a link** (`<img>` inside an `<a href>`).
2. **Splits them into same-site vs external** by comparing the link's
   hostname to the current page's hostname (subdomains count as "same site"
   by default — this is configurable).
3. **Ignores the external ones** entirely — it never opens or downloads
   anything from a linked thumbnail that points at another domain.
4. For every remaining same-site thumbnail, it **fetches that detail page**
   in the background (no visible tabs open) and works out which image on
   it is the *real* full-resolution image — not the thumbnail — using, in
   order: Open Graph `og:image`, Twitter Card image, `<link rel=image_src>`,
   JSON-LD `image`, then (as a fallback) the largest `<img>` on the page
   whose filename doesn't look like a thumbnail (`thumb`, `_small`, `icon`,
   `avatar`, etc.).
5. **Downloads every resolved image** into a `gallery-scrape/` subfolder of
   your browser's normal downloads folder, with up to a few pages fetched
   in parallel. No fixed count — it processes however many qualifying
   thumbnails the page actually has.

It's one extension working on whatever page you're currently looking at —
there's no "paste a URL" step; you navigate to the gallery page yourself and
click the extension icon.

## Install (load unpacked)

Works in any Chromium-based browser (Edge, Brave, Opera GX, Chrome, Vivaldi)
and in Firefox.

**Edge / Brave / Opera GX / Chrome:**
1. Go to `edge://extensions`, `brave://extensions`, `opera://extensions`, or
   `chrome://extensions`.
2. Turn on **Developer mode** (toggle, usually top-right).
3. Click **Load unpacked** and select this `image-scraper-extension` folder.

**Firefox:**
1. Go to `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on…** and select `manifest.json` inside this
   folder.
   (Temporary add-ons are removed when Firefox restarts — for a permanent
   install you'd need to sign it through Mozilla's add-on developer hub,
   which isn't necessary just to use it yourself.)

## Using it

1. Navigate to the gallery/listing page.
2. Click the extension icon → **Scan this page**. It'll report how many
   same-site thumbnails it found and how many external ones it ignored.
3. Click **Download all**. A progress bar and a live log show each page
   as it's fetched, which image URL was picked, and whether the download
   succeeded.
4. You can close the popup — the job keeps running in the background.
   Reopening the popup picks the progress back up.

## When the automatic detection gets it wrong

The heuristics cover the common gallery patterns, but no single rule works
on every site. Click **Site-specific settings** (bottom-right of the
popup) to set, per hostname:

- **Thumbnail CSS selector** — narrows which `<img>` elements on the page
  count as thumbnails at all (useful if the page has lots of unrelated
  images and the default "any `<img>` inside a link" is too broad, or too
  narrow because the real thumbnails use a non-`<img>` background-image
  trick that this selector targets differently).
- **Full-image id/class hint** — if the detail page's real image has a
  distinctive `id` or `class` (e.g. `id="main-photo"`), enter `main-photo`
  here and that's checked before the generic heuristics.

Other tunable settings on that page: minimum thumbnail pixel size (filters
out small icons/UI chrome so they're never treated as gallery items),
whether subdomains count as "same site", URL substrings to always exclude
(e.g. `/ads/`), and how many detail pages are fetched in parallel.

## How "same site" is decided

By default, `images.example.com` and `example.com` are treated as the same
site (subdomains allowed) — toggle this off in settings if that's too loose
for a particular site. There's no public-suffix-list lookup, so something
like `example.co.uk` is compared as `co.uk` would be for a two-label domain;
if that misclassifies a site you use, the per-site minimum-size / exclude
settings can route around it, or say so and it can be special-cased.

## Limitations worth knowing about

- It only follows thumbnails that are inside an `<a href="...">`. Some
  sites open a lightbox purely via JavaScript with no real link underneath
  (e.g. `onclick` handlers, no `href`) — those won't be picked up as-is.
  If you hit one of these, say which site and the detection can be
  extended for that pattern.
- The full-image heuristics are best-effort; the per-site override exists
  specifically for sites where the automatic pick is wrong.
- Pages behind a login work as long as you're logged in in that same
  browser profile (requests are sent `credentials: 'include'`), but
  anything requiring interactive steps (CAPTCHA, 2FA) to even view the
  detail page isn't handled.
