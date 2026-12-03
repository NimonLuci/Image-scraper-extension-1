const ext = (typeof browser !== 'undefined') ? browser : chrome;

const DEFAULTS = {
  minThumbSize: 48,
  allowSubdomains: true,
  excludePatterns: [],
  concurrency: 2,
  requestDelayMs: 600,
  maxRetries: 6,
  verifyFullImage: false,
  siteOverrides: {}
};

const minThumbSizeEl = document.getElementById('minThumbSize');
const allowSubdomainsEl = document.getElementById('allowSubdomains');
const excludePatternsEl = document.getElementById('excludePatterns');
const concurrencyEl = document.getElementById('concurrency');
const requestDelayMsEl = document.getElementById('requestDelayMs');
const maxRetriesEl = document.getElementById('maxRetries');
const verifyFullImageEl = document.getElementById('verifyFullImage');
const overrideTableBody = document.querySelector('#overrideTable tbody');
const addOverrideBtn = document.getElementById('addOverrideBtn');
const saveBtn = document.getElementById('saveBtn');
const statusEl = document.getElementById('status');

function addOverrideRow(hostname = '', thumbSelector = '', fullImageSelector = '') {
  const tr = document.createElement('tr');
  tr.innerHTML = `
    <td><input type="text" class="host" placeholder="example.com" value="${escapeAttr(hostname)}"></td>
    <td><input type="text" class="thumbSel" placeholder="img.gallery-thumb" value="${escapeAttr(thumbSelector)}"></td>
    <td><input type="text" class="fullSel" placeholder="#main-image" value="${escapeAttr(fullImageSelector)}"></td>
    <td><button type="button" class="removeRow">✕</button></td>
  `;
  tr.querySelector('.removeRow').addEventListener('click', () => tr.remove());
  overrideTableBody.appendChild(tr);
}

function escapeAttr(s) {
  return String(s).replace(/"/g, '&quot;');
}

addOverrideBtn.addEventListener('click', () => addOverrideRow());

async function load() {
  const settings = await ext.storage.local.get(DEFAULTS);
  minThumbSizeEl.value = settings.minThumbSize;
  allowSubdomainsEl.checked = settings.allowSubdomains;
  excludePatternsEl.value = (settings.excludePatterns || []).join('\n');
  concurrencyEl.value = settings.concurrency;
  requestDelayMsEl.value = settings.requestDelayMs;
  maxRetriesEl.value = settings.maxRetries;
  verifyFullImageEl.checked = settings.verifyFullImage;

  overrideTableBody.innerHTML = '';
  const overrides = settings.siteOverrides || {};
  const hosts = Object.keys(overrides);
  if (hosts.length === 0) {
    addOverrideRow();
  } else {
    for (const host of hosts) {
      const o = overrides[host];
      addOverrideRow(host, o.thumbSelector || '', o.fullImageSelector || '');
    }
  }
}

async function save() {
  const siteOverrides = {};
  for (const tr of overrideTableBody.querySelectorAll('tr')) {
    const host = tr.querySelector('.host').value.trim();
    const thumbSelector = tr.querySelector('.thumbSel').value.trim();
    const fullImageSelector = tr.querySelector('.fullSel').value.trim();
    if (!host) continue;
    siteOverrides[host] = { thumbSelector, fullImageSelector };
  }

  const settings = {
    minThumbSize: parseInt(minThumbSizeEl.value, 10) || DEFAULTS.minThumbSize,
    allowSubdomains: allowSubdomainsEl.checked,
    excludePatterns: excludePatternsEl.value.split('\n').map((s) => s.trim()).filter(Boolean),
    concurrency: Math.max(1, Math.min(10, parseInt(concurrencyEl.value, 10) || DEFAULTS.concurrency)),
    requestDelayMs: Math.max(0, parseInt(requestDelayMsEl.value, 10) || 0),
    maxRetries: Math.max(0, Math.min(10, parseInt(maxRetriesEl.value, 10) || 0)),
    verifyFullImage: verifyFullImageEl.checked,
    siteOverrides
  };

  await ext.storage.local.set(settings);
  statusEl.textContent = 'Saved.';
  setTimeout(() => { statusEl.textContent = ''; }, 1500);
}

saveBtn.addEventListener('click', save);
load();
