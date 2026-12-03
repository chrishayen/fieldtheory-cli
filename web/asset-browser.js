import { assetDate, filterAssets, listPeople } from './asset-browser-filters.js';
import { createDatasetReview } from './asset-browser-review.js';
const $ = selector => document.querySelector(selector);
const state = { assets: [], filtered: [], source: '', kind: 'all', visible: 80, current: -1 };
const datasetReview = createDatasetReview({ request, notify: notice,
  onAsset: asset => {
    state.assets[state.assets.findIndex(item => item.id === asset.id)] = asset;
    renderPeople(); updateFilteredAssets(); renderGallery(false, asset.id);
    if ($('#preview').open) {
      const index = state.filtered.findIndex(item => item.id === asset.id);
      if (index < 0) $('#preview').close(); else openPreview(index);
    }
  },
  onAliases: async id => { await load(); $('#person').value = id; datasetReview.contextChanged(); filter(); },
});
const number = value => value.toLocaleString();
const date = value => new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const mediaUrl = asset => `/media/${asset.id}`;

function bytes(value) {
  if (value < 1024) return `${value} B`;
  const unit = Math.min(Math.floor(Math.log(value) / Math.log(1024)), 4);
  return `${(value / 1024 ** unit).toFixed(unit > 1 ? 1 : 0)} ${['B', 'KB', 'MB', 'GB', 'TB'][unit]}`;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.classList.add('icon');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

async function request(url, options) {
  const response = await fetch(url, options);
  if (response.status === 401) {
    if (!$('#login').open) $('#login').showModal();
    if ($('#preview').open) $('#preview').close();
    throw new Error('Enter your access key to open the library.');
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error || 'Could not load the library. Check the connection and try Refresh library.');
  }
  return response.json();
}

function notice(message = '') {
  $('#notice').textContent = message;
  $('#notice').hidden = !message;
}

function renderSources() {
  const counts = new Map();
  for (const asset of state.assets) counts.set(asset.source, (counts.get(asset.source) || 0) + 1);
  $('#sources').replaceChildren();
  for (const source of ['', 'Bookmarks', 'X', 'Instagram', 'Reddit', 'Custom']) {
    if (source === 'Custom' && !counts.has(source)) continue;
    const button = element('button', `source-button source-${source.toLowerCase()}`);
    button.setAttribute('aria-pressed', String(state.source === source));
    button.append(source ? element('span', 'source-indicator') : icon('grid'),
      element('span', '', source || 'All assets'),
      element('span', 'count', number(source ? counts.get(source) || 0 : state.assets.length)));
    button.addEventListener('click', () => {
      state.source = source;
      $('#collection').value = '';
      renderSources();
      renderCollections();
      renderPeople();
      filter();
    });
    $('#sources').append(button);
  }
  $('#source-name').textContent = state.source || 'All assets';
}

function renderCollections() {
  const selected = $('#collection').value;
  const collections = [...new Set(state.assets.filter(asset => !state.source || asset.source === state.source)
    .map(asset => asset.collection))].sort((a, b) => a.localeCompare(b));
  $('#collection').replaceChildren(new Option('All collections', ''), ...collections.map(name => new Option(name, name)));
  $('#collection').value = collections.includes(selected) ? selected : '';
}

function updateFilteredAssets() {
  state.filtered = filterAssets(state.assets, { search: $('#search').value, source: state.source,
    kind: state.kind, collection: $('#collection').value, person: $('#person').value, review: $('#review-filter').value, order: $('#sort').value });
}

function filter() {
  updateFilteredAssets();
  state.visible = 80;
  renderGallery();
}

function renderPeople() {
  const selected = $('#person').value;
  const people = listPeople(state.assets);
  const options = people.map(person => new Option(person.name, person.id));
  $('#person').replaceChildren(new Option('All people', ''), new Option('Unassigned / needs review', '__unassigned__'), ...options);
  $('#person').value = selected === '__unassigned__' || people.some(person => person.id === selected) ? selected : '';
  datasetReview.contextChanged();
}

const videoObserver = new IntersectionObserver(entries => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    const video = entry.target;
    video.src = video.dataset.src;
    videoObserver.unobserve(video);
  }
}, { rootMargin: '150px' });

function assetCard(asset) {
  const card = element('article', `asset-card source-${asset.source.toLowerCase()}`);
  card.dataset.assetId = asset.id;
  const button = element('button', 'asset-open');
  button.setAttribute('aria-label', `Preview ${asset.name}`);
  const thumbnail = element('span', 'thumbnail');
  if (asset.kind === 'audio') thumbnail.append(icon('audio'));
  else {
    const media = document.createElement(asset.kind === 'image' ? 'img' : 'video');
    if (asset.kind === 'image') {
      media.alt = '';
      media.loading = 'lazy';
      media.decoding = 'async';
      media.src = mediaUrl(asset);
    } else {
      media.preload = 'metadata';
      media.muted = true;
      media.playsInline = true;
      media.dataset.src = `${mediaUrl(asset)}#t=0.1`;
      videoObserver.observe(media);
    }
    media.addEventListener('error', () => { media.hidden = true; thumbnail.classList.add('failed'); }, { once: true });
    thumbnail.append(media);
  }
  const badge = element('span', 'media-badge');
  badge.append(icon(asset.kind), document.createTextNode(asset.name.split('.').pop().toUpperCase()));
  thumbnail.append(badge);
  const title = element('span', 'asset-name', asset.name);
  title.title = asset.name;
  button.append(thumbnail, title);
  button.addEventListener('click', () => openPreview(state.filtered.findIndex(item => item.id === asset.id)));
  const metadata = element('div', 'asset-meta');
  const collection = element('span', 'collection-name', asset.collection);
  collection.title = `${asset.source} / ${asset.relativePath}`;
  metadata.append(element('span', 'source-indicator'), collection, element('span', 'file-size', bytes(asset.bytes)));
  card.append(button, metadata);
  updateCardReview(card, asset);
  return card;
}

function updateCardReview(card, asset) {
  card.querySelector('.person-names')?.remove();
  card.querySelector('.dataset-card-review')?.remove();
  const names = asset.people.filter(person => person.id.startsWith('person-')).map(person => person.name);
  if (names.length) card.append(element('p', 'person-names', names.join(', ')));
  const review = datasetReview.cardActions(asset);
  if (review) card.append(review);
}

function renderGallery(append = false, changedAsset = '') {
  if (changedAsset) {
    const gallery = $('#gallery');
    const existing = new Map(Array.from(gallery.children).map(card => [card.dataset.assetId, card]));
    const visible = state.filtered.slice(0, state.visible);
    const keep = new Set(visible.map(asset => asset.id));
    for (const [id, card] of existing) if (!keep.has(id)) {
      card.querySelectorAll('video').forEach(video => videoObserver.unobserve(video));
      card.remove();
    }
    visible.forEach((asset, index) => {
      const card = existing.get(asset.id) ?? assetCard(asset);
      if (asset.id === changedAsset) updateCardReview(card, asset);
      if (gallery.children[index] !== card) gallery.insertBefore(card, gallery.children[index] ?? null);
    });
  } else {
    const start = append ? $('#gallery').childElementCount : 0;
    if (!append) { videoObserver.disconnect(); $('#gallery').replaceChildren(); }
    const fragment = document.createDocumentFragment();
    state.filtered.slice(start, state.visible).forEach(asset => fragment.append(assetCard(asset)));
    $('#gallery').append(fragment);
  }
  $('#gallery').setAttribute('aria-busy', 'false');
  const total = state.filtered.length;
  $('#result-count').textContent = `${number(total)} asset${total === 1 ? '' : 's'} · ${bytes(state.filtered.reduce((sum, asset) => sum + asset.bytes, 0))}`;
  $('#empty').hidden = total > 0;
  $('#empty-title').textContent = state.assets.length ? 'No matching assets' : 'Your archive starts here';
  $('#empty-description').textContent = state.assets.length ? 'Try another search, source, or media type.' :
    'Media downloaded with ft fetch-media will appear here. For a custom download folder, start the browser with ft assets --root /path/to/media, then refresh your library.';
  $('#clear-filters').hidden = !state.assets.length;
  $('#load-more').hidden = state.visible >= total;
  $('#loaded-count').textContent = total ? `Showing ${number(Math.min(state.visible, total))} of ${number(total)} assets` : '';
}

function clearPreview() {
  $('#preview-media').querySelectorAll('video, audio').forEach(media => {
    media.pause();
    media.removeAttribute('src');
    media.load();
  });
  $('#preview-media').replaceChildren();
}

function openPreview(index) {
  if (index < 0 || index >= state.filtered.length) return;
  state.current = index;
  const asset = state.filtered[index];
  clearPreview();
  $('#preview-error').hidden = true;
  const media = document.createElement(asset.kind === 'image' ? 'img' : asset.kind);
  if (asset.kind === 'image') media.alt = asset.name;
  else { media.controls = true; media.preload = 'metadata'; media.playsInline = true; }
  media.src = mediaUrl(asset);
  media.addEventListener('error', () => { $('#preview-error').hidden = false; });
  $('#preview-media').append(media);
  $('#preview-name').textContent = asset.name;
  $('#preview-source').textContent = `${asset.source} / ${asset.collection}`;
  $('#preview-position').textContent = `${number(index + 1)} / ${number(state.filtered.length)}`;
  $('#previous').disabled = index === 0;
  $('#next').disabled = index === state.filtered.length - 1;
  $('#preview-details').replaceChildren();
  const saved = assetDate(asset);
  for (const [key, value] of [['Format', asset.mime], ['Size', bytes(asset.bytes)],
    [asset.source === 'Bookmarks' ? 'Bookmarked' : 'Saved', saved ? date(saved) : 'Unknown'],
    ['People', asset.people.filter(person => person.id.startsWith('person-')).map(person => `${person.name}${person.inferred ? ' (suggested)' : ' (reviewed)'}`).join(', ') || 'Unassigned'], ['File', asset.relativePath]]) {
    $('#preview-details').append(element('dt', '', key), element('dd', '', value));
  }
  $('#download').href = `${mediaUrl(asset)}?download=1`;
  $('#download').download = asset.name;
  $('#open-original').href = mediaUrl(asset);
  if (!$('#preview').open) $('#preview').showModal();
}

async function load(refresh = false) {
  $('#refresh').disabled = true;
  $('#gallery').setAttribute('aria-busy', 'true');
  try {
    const result = await request(refresh ? '/api/refresh' : '/api/assets', refresh ? { method: 'POST' } : undefined);
    state.assets = result.assets;
    void datasetReview.refreshStatus();
    $('#total-count').textContent = number(state.assets.length);
    $('#scan-time').textContent = `Updated ${new Date(result.scannedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    notice(result.warnings.slice(0, 3).join(' ') + (result.warnings.length > 3 ? ` (${result.warnings.length} files or folders skipped.)` : ''));
    renderSources();
    renderCollections();
    renderPeople();
    filter();
  } catch (error) {
    if (!$('#login').open) notice(error.message || 'Connection lost. Check the server and refresh the library.');
    $('#result-count').textContent = 'Library unavailable';
  } finally {
    $('#refresh').disabled = false;
    $('#gallery').setAttribute('aria-busy', 'false');
  }
}

async function connect(key) {
  $('#connect').disabled = true;
  $('#login-error').textContent = '';
  try {
    const response = await fetch('/api/session', { method: 'POST', headers: { Authorization: `Bearer ${key}` } });
    if (!response.ok) throw new Error('That access key is incorrect. Copy the key from the terminal and try again.');
    $('#access-key').value = '';
    $('#login').close();
    await load();
  } catch (error) {
    if (!$('#login').open) $('#login').showModal();
    $('#login-error').textContent = error.message || 'Could not connect to the server.';
  } finally { $('#connect').disabled = false; }
}

$('#login-form').addEventListener('submit', event => { event.preventDefault(); void connect($('#access-key').value.trim()); });
$('#login').addEventListener('cancel', event => event.preventDefault());
$('#refresh').addEventListener('click', () => load(true));
let searchTimer;
$('#search').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(filter, 120); });
$('#collection').addEventListener('change', filter);
$('#person').addEventListener('change', () => { datasetReview.contextChanged(); filter(); });
$('#review-filter').addEventListener('change', filter);
$('#sort').addEventListener('change', filter);
document.querySelectorAll('[data-kind]').forEach(button => button.addEventListener('click', () => {
  state.kind = button.dataset.kind;
  document.querySelectorAll('[data-kind]').forEach(item => item.setAttribute('aria-pressed', String(item === button)));
  filter();
}));
$('#clear-filters').addEventListener('click', () => {
  state.source = '';
  $('#search').value = '';
  $('#collection').value = '';
  $('#person').value = '';
  $('#review-filter').value = 'all';
  $('[data-kind="all"]').click();
  renderSources();
  renderCollections();
  renderPeople();
});
$('#load-more').addEventListener('click', () => { state.visible += 80; renderGallery(true); });
$('#previous').addEventListener('click', () => openPreview(state.current - 1));
$('#next').addEventListener('click', () => openPreview(state.current + 1));
$('#close-preview').addEventListener('click', () => $('#preview').close());
$('#preview').addEventListener('close', () => { clearPreview(); state.current = -1; });
$('#preview').addEventListener('click', event => { if (event.target === $('#preview')) $('#preview').close(); });
document.addEventListener('keydown', event => {
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName) || event.ctrlKey || event.metaKey || event.altKey) return;
  if ($('#preview').open) {
    if (/^(VIDEO|AUDIO)$/.test(document.activeElement.tagName)) return;
    if (event.key === 'ArrowLeft') { event.preventDefault(); openPreview(state.current - 1); }
    if (event.key === 'ArrowRight') { event.preventDefault(); openPreview(state.current + 1); }
  } else if (event.key === '/' && !$('#login').open) { event.preventDefault(); $('#search').focus(); }
});

const key = new URLSearchParams(location.hash.slice(1)).get('key');
if (key) { history.replaceState(null, '', location.pathname); await connect(key); }
else await load();
