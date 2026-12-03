// Service worker (Chromium) / event page (Firefox). Does the actual network
// work: for every same-site detail-page URL the content script found, fetch
// that page's HTML, work out which image on it is the REAL full-resolution
// image (as opposed to the thumbnail that linked to it), and download it.
//
// Runs as a job the popup starts and can be reopened to watch; progress is
// persisted to storage.local (not just kept in memory) because Chromium can
// kill and respawn the service worker mid-job, and we don't want that to
// lose track of what's already been downloaded.

const ext = (typeof browser !== 'undefined') ? browser : chrome;

const JOB_KEY = 'scrapeJob';

const THUMB_HINTS = [
  'thumb', 'thumbnail', '_small', '-small', '_tn', '-tn', 'icon', 'avatar',
  'sprite', 'logo', '_s.', '-s.', 'preview_', '_preview'
];

function looksLikeThumbnail(url) {
  const u = url.toLowerCase();
  return THUMB_HINTS.some((h) => u.includes(h));
}

const IMAGE_EXT_RE = /\.(jpe?g|png|gif|webp|avif|bmp|svg)(\?|#|$)/i;

function absolutize(maybeRelative, baseUrl) {
  try {
    return new URL(maybeRelative, baseUrl).href;
  } catch (e) {
    return null;
  }
}

// Pull every <img ...> tag's src/width/height out of raw HTML with regex
// instead of a DOM parser. Service workers have no `document`/DOMParser,
// and this avoids needing an offscreen document just to read attributes.
function extractImgTags(html) {
  const out = [];
  const re = /<img\b[^>]*>/gi;
  let m;
  while ((m = re.exec(html))) {
    const tag = m[0];
    const src =
      attr(tag, 'src') || attr(tag, 'data-src') || attr(tag, 'data-original') ||
      attr(tag, 'data-full') || firstFromSrcset(attr(tag, 'srcset'));
    if (!src) continue;
    const width = parseInt(attr(tag, 'width') || '0', 10) || 0;
    const height = parseInt(attr(tag, 'height') || '0', 10) || 0;
    out.push({ src, width, height });
  }
  return out;
}

function attr(tag, name) {
  const re = new RegExp(name + '\\s*=\\s*("([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'i');
  const m = re.exec(tag);
  if (!m) return null;
  return m[2] !== undefined ? m[2] : (m[3] !== undefined ? m[3] : m[4]);
}

function firstFromSrcset(srcset) {
  if (!srcset) return null;
  // "url1 1x, url2 2x" or "url1 480w, url2 960w" -> take the last (usually
  // largest) candidate.
  const parts = srcset.split(',').map((s) => s.trim().split(/\s+/)[0]).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : null;
}

function metaContent(html, nameOrProperty) {
  const re = new RegExp(
    '<meta\\s+[^>]*(?:property|name)\\s*=\\s*["\']' + nameOrProperty +
    '["\'][^>]*content\\s*=\\s*["\']([^"\']+)["\']|' +
    '<meta\\s+[^>]*content\\s*=\\s*["\']([^"\']+)["\'][^>]*(?:property|name)\\s*=\\s*["\']' +
    nameOrProperty + '["\']',
    'i'
  );
  const m = re.exec(html);
  if (!m) return null;
  return m[1] || m[2] || null;
}

function linkHref(html, rel) {
  const re = new RegExp(
    '<link\\s+[^>]*rel\\s*=\\s*["\']' + rel +
    '["\'][^>]*href\\s*=\\s*["\']([^"\']+)["\']|' +
    '<link\\s+[^>]*href\\s*=\\s*["\']([^"\']+)["\'][^>]*rel\\s*=\\s*["\']' +
    rel + '["\']',
    'i'
  );
  const m = re.exec(html);
  if (!m) return null;
  return m[1] || m[2] || null;
}

function jsonLdImage(html) {
  const re = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    try {
      const data = JSON.parse(m[1]);
      const candidates = Array.isArray(data) ? data : [data];
      for (const c of candidates) {
        const img = c && c.image;
        if (!img) continue;
        if (typeof img === 'string') return img;
        if (Array.isArray(img) && typeof img[0] === 'string') return img[0];
        if (img && typeof img === 'object' && img.url) return img.url;
      }
    } catch (e) {
      // not valid JSON, or not the shape we expect -> ignore and keep going
    }
  }
  return null;
}

// Heuristic ladder, most to least reliable, for "which image on this detail
// page is the real/full image the user wanted".
function findFullImageUrl(html, detailUrl, override) {
  const tryUrl = (raw) => {
    if (!raw) return null;
    const abs = absolutize(raw, detailUrl);
    return abs;
  };

  if (override && override.fullImageSelector) {
    // Selector-based override can't run without a DOM, so when set we
    // instead treat it as an attribute-bearing regex hint: look for that
    // exact id/class string near an <img> tag. Documented in options.html.
    const idOrClass = override.fullImageSelector.replace(/^[.#]/, '');
    const re = new RegExp('<img\\b[^>]*(?:id|class)\\s*=\\s*["\'][^"\']*' + idOrClass + '[^"\']*["\'][^>]*>', 'i');
    const m = re.exec(html);
    if (m) {
      const src = attr(m[0], 'src') || attr(m[0], 'data-src');
      const abs = tryUrl(src);
      if (abs) return abs;
    }
  }

  const og = tryUrl(metaContent(html, 'og:image') || metaContent(html, 'og:image:secure_url'));
  if (og) return og;

  const tw = tryUrl(metaContent(html, 'twitter:image'));
  if (tw) return tw;

  const linkImg = tryUrl(linkHref(html, 'image_src'));
  if (linkImg) return linkImg;

  const ld = tryUrl(jsonLdImage(html));
  if (ld) return ld;

  // Fall back to the largest <img> on the page that isn't obviously a
  // thumbnail/icon/logo by filename.
  const imgs = extractImgTags(html)
    .map((i) => ({ ...i, abs: tryUrl(i.src) }))
    .filter((i) => i.abs && IMAGE_EXT_RE.test(i.abs) && !looksLikeThumbnail(i.abs));

  if (imgs.length === 0) return null;

  imgs.sort((a, b) => (b.width * b.height) - (a.width * a.height));
  const withDims = imgs.find((i) => i.width && i.height);
  return (withDims || imgs[0]).abs;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Global pacer: spaces out the *start* of every outgoing request (detail-page
// fetches and HEAD checks alike) by at least the current pace, even across
// concurrent workers. A site returning 429 almost always means "too many
// requests too close together", and per-worker delays alone don't fix that
// since N workers starting at once still fire N requests simultaneously.
//
// The pace is adaptive (AIMD), not fixed: ANY request hitting 429/503 -
// whichever item it belongs to - doubles the pace for every future request
// in this job, because a 429 on one item means the other concurrent items
// are about to get the same response; retrying only the stuck item while
// everyone else keeps hammering at the old rate just spreads the failures
// around instead of fixing them. After enough consecutive successes the
// pace is eased back down, but never below the user's configured minimum.
let nextAllowedTime = 0;
let currentPaceMs = 0;
let consecutiveSuccesses = 0;
const MAX_PACE_MS = 20000;

function resetPacer(baseDelayMs) {
  nextAllowedTime = 0;
  currentPaceMs = baseDelayMs;
  consecutiveSuccesses = 0;
}

function registerThrottled() {
  currentPaceMs = Math.min(Math.max(currentPaceMs, 500) * 2, MAX_PACE_MS);
  consecutiveSuccesses = 0;
}

function registerSuccess(baseDelayMs) {
  consecutiveSuccesses += 1;
  if (consecutiveSuccesses >= 12) {
    currentPaceMs = Math.max(baseDelayMs, Math.round(currentPaceMs * 0.85));
    consecutiveSuccesses = 0;
  }
}

async function paceRequest() {
  const now = Date.now();
  const wait = Math.max(0, nextAllowedTime - now);
  nextAllowedTime = Math.max(now, nextAllowedTime) + currentPaceMs;
  if (wait > 0) await sleep(wait);
}

// Wraps a fetch call with: adaptive global pacing, and on 429/503 a retry
// that honors the Retry-After header when the server sends one, falling
// back to exponential backoff (2s, 4s, 8s, ...) otherwise.
async function fetchWithRetry(url, options, settings) {
  const maxRetries = settings.maxRetries;
  let attempt = 0;
  while (true) {
    await paceRequest();
    const res = await fetch(url, options);

    if (res.status !== 429 && res.status !== 503) {
      registerSuccess(settings.requestDelayMs);
      return res;
    }

    registerThrottled();
    if (attempt >= maxRetries) return res;

    const retryAfterHeader = res.headers.get('retry-after');
    let waitMs;
    if (retryAfterHeader && /^\d+$/.test(retryAfterHeader.trim())) {
      waitMs = parseInt(retryAfterHeader, 10) * 1000;
    } else {
      waitMs = 2000 * Math.pow(2, attempt);
    }
    waitMs = Math.min(waitMs, 60000);
    await sleep(waitMs);
    attempt += 1;
  }
}

async function fetchText(url, settings) {
  const res = await fetchWithRetry(url, { credentials: 'include' }, settings);
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.text();
}

async function headIsImage(url, settings) {
  if (!settings.verifyFullImage) return true; // skip the extra request entirely
  try {
    const res = await fetchWithRetry(url, { method: 'HEAD', credentials: 'include' }, settings);
    if (res.status === 429 || res.status === 503) return true; // don't fail the download over a still-throttled HEAD
    const ct = res.headers.get('content-type') || '';
    return ct.startsWith('image/');
  } catch (e) {
    // Some servers reject HEAD; don't block the download on that alone.
    return true;
  }
}

function filenameFor(url, index, pageTitle) {
  try {
    const u = new URL(url);
    const base = u.pathname.split('/').filter(Boolean).pop() || 'image';
    const safe = base.replace(/[^a-zA-Z0-9._-]/g, '_');
    if (/\.[a-z0-9]+$/i.test(safe)) return safe;
    return safe + '.jpg';
  } catch (e) {
    return 'image_' + index + '.jpg';
  }
}

async function getJob() {
  const data = await ext.storage.local.get(JOB_KEY);
  return data[JOB_KEY] || null;
}

async function setJob(job) {
  await ext.storage.local.set({ [JOB_KEY]: job });
}

async function updateJob(patch) {
  const job = (await getJob()) || {};
  const updated = { ...job, ...patch };
  await setJob(updated);
  return updated;
}

// Toolbar-icon badge + tooltip: the one indicator that's visible whether or
// not the popup is open, so progress is readable even after clicking away.
function updateBadge(job) {
  if (!job || !job.total) {
    ext.action.setBadgeText({ text: '' });
    ext.action.setTitle({ title: 'Gallery Image Scraper' });
    return;
  }

  ext.action.setBadgeText({ text: `${job.done}/${job.total}` });

  let color = '#3478f6'; // running
  if (job.status === 'done') color = job.failed > 0 ? '#d9822b' : '#1a7f37'; // orange if some failed, green if clean
  else if (job.status === 'cancelled') color = '#888888';
  ext.action.setBadgeBackgroundColor({ color });

  const state = job.status === 'done' ? ' — finished' : job.status === 'cancelled' ? ' — cancelled' : ' — in progress';
  ext.action.setTitle({
    title: `Gallery Image Scraper: ${job.done}/${job.total} processed, ${job.downloaded} downloaded, ${job.failed} failed${state}`
  });
}

async function runJob(items, settings) {
  const job = {
    status: 'running',
    total: items.length,
    done: 0,
    downloaded: 0,
    failed: 0,
    startedAt: Date.now(),
    results: [] // { detailUrl, status: 'ok'|'error'|'skipped', fullImageUrl?, error? }
  };
  await setJob(job);
  updateBadge(job);

  resetPacer(settings.requestDelayMs || 600); // fresh adaptive pacing clock for this job
  const concurrency = Math.max(1, Math.min(10, settings.concurrency || 1));
  const override = (settings.siteOverrides || {})[new URL(items[0].pageUrl).hostname];

  let nextIndex = 0;
  let downloadCounter = 0;

  async function worker() {
    while (true) {
      const i = nextIndex++;
      if (i >= items.length) return;
      const item = items[i];
      let entry = { detailUrl: item.detailUrl };

      try {
        const html = await fetchText(item.detailUrl, settings);
        const fullUrl = findFullImageUrl(html, item.detailUrl, override);

        if (!fullUrl) {
          entry = { ...entry, status: 'error', error: 'no full image found' };
        } else {
          const ok = await headIsImage(fullUrl, settings);
          if (!ok) {
            entry = { ...entry, status: 'error', error: 'resolved URL is not an image', fullImageUrl: fullUrl };
          } else {
            downloadCounter += 1;
            const filename = filenameFor(fullUrl, downloadCounter, item.pageTitle);
            await ext.downloads.download({ url: fullUrl, filename: 'gallery-scrape/' + filename, conflictAction: 'uniquify' });
            entry = { ...entry, status: 'ok', fullImageUrl: fullUrl };
          }
        }
      } catch (e) {
        entry = { ...entry, status: 'error', error: String(e && e.message || e) };
      }

      const current = await getJob();
      if (!current || current.status === 'cancelled') return;
      current.done += 1;
      if (entry.status === 'ok') current.downloaded += 1;
      else current.failed += 1;
      current.results.push(entry);
      await setJob(current);
      updateBadge(current);
    }
  }

  await Promise.all(Array.from({ length: concurrency }, worker));

  const finalJob = await getJob();
  if (finalJob && finalJob.status !== 'cancelled') {
    finalJob.status = 'done';
    finalJob.finishedAt = Date.now();
    await setJob(finalJob);
  }
  updateBadge(finalJob);
}

ext.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message && message.type === 'START_SCRAPE') {
    ext.storage.local.get({
      concurrency: 1,
      requestDelayMs: 600,
      maxRetries: 6,
      verifyFullImage: false,
      allowSubdomains: true,
      excludePatterns: [],
      siteOverrides: {}
    }).then((settings) => {
      runJob(message.items, settings);
    });
    sendResponse({ started: true });
    return true;
  }

  if (message && message.type === 'GET_JOB') {
    getJob().then((job) => sendResponse({ job }));
    return true;
  }

  if (message && message.type === 'CANCEL_JOB') {
    updateJob({ status: 'cancelled' }).then((job) => {
      updateBadge(job);
      sendResponse({ cancelled: true });
    });
    return true;
  }

  return false;
});
