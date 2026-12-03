const ext = (typeof browser !== 'undefined') ? browser : chrome;

const scanBtn = document.getElementById('scanBtn');
const downloadBtn = document.getElementById('downloadBtn');
const cancelBtn = document.getElementById('cancelBtn');
const scanSummary = document.getElementById('scanSummary');
const progressWrap = document.getElementById('progressWrap');
const progressBar = document.getElementById('progressBar');
const progressText = document.getElementById('progressText');
const logEl = document.getElementById('log');
const optionsLink = document.getElementById('optionsLink');

let lastScan = null; // { sameSite, external, pageTitle, pageUrl }
let pollHandle = null;

optionsLink.addEventListener('click', (e) => {
  e.preventDefault();
  ext.runtime.openOptionsPage();
});

function log(line, cls) {
  const div = document.createElement('div');
  if (cls) div.className = cls;
  div.textContent = line;
  logEl.appendChild(div);
  logEl.scrollTop = logEl.scrollHeight;
}

async function getActiveTab() {
  const [tab] = await ext.tabs.query({ active: true, currentWindow: true });
  return tab;
}

scanBtn.addEventListener('click', async () => {
  scanBtn.disabled = true;
  scanSummary.textContent = 'Scanning page…';
  logEl.textContent = '';
  try {
    const tab = await getActiveTab();
    if (!tab || !tab.url || !/^https?:/i.test(tab.url)) {
      scanSummary.textContent = 'This page can’t be scanned (not http/https).';
      scanBtn.disabled = false;
      return;
    }

    const [{ result }] = await ext.scripting.executeScript({
      target: { tabId: tab.id },
      files: ['content.js']
    });

    lastScan = result;
    const n = result.sameSite.length;
    const x = result.external.length;
    scanSummary.innerHTML =
      `Found <b>${n}</b> same-site thumbnail${n === 1 ? '' : 's'} to open & download.<br>` +
      `Ignored <b>${x}</b> thumbnail${x === 1 ? '' : 's'} linking to other sites.` +
      (result.skippedTooSmall ? `<br>Skipped ${result.skippedTooSmall} tiny images (icons/UI).` : '') +
      (result.skippedNoLink ? `<br>Skipped ${result.skippedNoLink} images with no page link.` : '');

    downloadBtn.disabled = n === 0;
  } catch (e) {
    scanSummary.textContent = 'Scan failed: ' + (e && e.message ? e.message : e);
  } finally {
    scanBtn.disabled = false;
  }
});

downloadBtn.addEventListener('click', async () => {
  if (!lastScan || lastScan.sameSite.length === 0) return;
  downloadBtn.disabled = true;
  scanBtn.disabled = true;
  cancelBtn.disabled = false;
  progressWrap.classList.remove('hidden');
  logEl.textContent = '';

  await ext.runtime.sendMessage({ type: 'START_SCRAPE', items: lastScan.sameSite });
  startPolling();
});

cancelBtn.addEventListener('click', async () => {
  await ext.runtime.sendMessage({ type: 'CANCEL_JOB' });
  cancelBtn.disabled = true;
});

function renderJob(job) {
  if (!job) return;
  const pct = job.total ? Math.round((job.done / job.total) * 100) : 0;
  progressBar.style.width = pct + '%';
  progressText.textContent =
    `${job.done}/${job.total} processed — ${job.downloaded} downloaded, ${job.failed} failed` +
    (job.status === 'cancelled' ? ' (cancelled)' : job.status === 'done' ? ' (finished)' : '');

  logEl.textContent = '';
  for (const r of job.results) {
    if (r.status === 'ok') {
      log('✓ ' + shortUrl(r.detailUrl) + '  →  ' + shortUrl(r.fullImageUrl), 'ok');
    } else {
      log('✗ ' + shortUrl(r.detailUrl) + '  (' + r.error + ')', 'err');
    }
  }

  if (job.status === 'done' || job.status === 'cancelled') {
    cancelBtn.disabled = true;
    scanBtn.disabled = false;
    if (pollHandle) clearInterval(pollHandle);
  }
}

function shortUrl(u) {
  if (!u) return '';
  try {
    const url = new URL(u);
    return url.hostname + url.pathname.slice(0, 40);
  } catch (e) {
    return u;
  }
}

function startPolling() {
  if (pollHandle) clearInterval(pollHandle);
  pollHandle = setInterval(async () => {
    const { job } = await ext.runtime.sendMessage({ type: 'GET_JOB' });
    renderJob(job);
  }, 500);
}

// If the popup is reopened while a job is already running, pick it back up.
(async function resumeIfRunning() {
  const { job } = await ext.runtime.sendMessage({ type: 'GET_JOB' });
  if (job && job.status === 'running') {
    progressWrap.classList.remove('hidden');
    downloadBtn.disabled = true;
    cancelBtn.disabled = false;
    renderJob(job);
    startPolling();
  }
})();
