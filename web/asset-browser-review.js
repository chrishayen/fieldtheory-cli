const $ = selector => document.querySelector(selector);
const fold = name => name.normalize('NFKC').replace(/\s+/gu, ' ').trim().toLowerCase();
const stillImage = asset => asset.kind === 'image' && /\.(jpe?g|png|webp)$/i.test(asset.name);

export function createDatasetReview({ request, onAsset, onAliases, notify }) {
  let selected = null;
  const drafts = new Map();
  const post = (url, body) => request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const name = () => $('#dataset-person-name').value.trim();
  async function status() {
    if ($('#login').open) return;
    try {
      const result = await request('/api/people/status');
      $('#recognition-status').textContent = `Recognition: ${result.indexed.toLocaleString()} of ${result.total.toLocaleString()} files indexed; ${result.failed.toLocaleString()} failed. Refresh library to load new matches.`;
    } catch { /* The main library request owns authentication and connection notices. */ }
  }
  const poll = setInterval(status, 30000);
  window.addEventListener('pagehide', () => clearInterval(poll), { once: true });

  function contextChanged() {
    const option = $('#person').selectedOptions[0];
    const id = option?.value || '';
    $('#review-filter').disabled = !id.startsWith('person-');
    if ($('#review-filter').disabled) $('#review-filter').value = 'all';
    if (id === selected) return;
    selected = id;
    $('#dataset-person-name').value = id.startsWith('person-') ? option.textContent : '';
    $('#dataset-aliases').value = '';
    $('#dataset-trigger').value = $('#dataset-person-name').value.normalize('NFKD').replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_|_$/g, '').toLowerCase();
  }

  function cardActions(asset) {
    if (asset.kind !== 'image' || asset.recognition === 'excluded') return null;
    const panel = document.createElement('div');
    panel.className = 'dataset-card-review';
    panel.setAttribute('role', 'group');
    panel.setAttribute('aria-label', `Dataset review for ${asset.name}`);
    const selectedPerson = $('#person').value;
    const named = asset.people.filter(person => person.id.startsWith('person-'));
    const person = selectedPerson.startsWith('person-') ? selectedPerson : named.length === 1 ? named[0].id : '';
    const personName = selectedPerson.startsWith('person-') ? $('#person').selectedOptions[0].textContent : named.length === 1 ? named[0].name : '';
    const decision = asset.review[person] ?? Object.values(asset.review).find(item => fold(item.name) === fold(name()));
    const captionOnly = person.startsWith('person-') ? asset.captionMentions.includes(person) && !asset.faceMatches.includes(person) :
      asset.captionMentions.length > 0 && asset.faceMatches.length === 0;
    const status = document.createElement('p');
    status.className = 'dataset-state';
    status.setAttribute('role', 'status');
    status.textContent = decision?.state === 'approved' ? 'Approved for dataset' : decision?.state === 'excluded' ? 'Excluded from this person' :
      captionOnly ? 'Caption mention · face match unconfirmed' :
      asset.recognition === 'pending' ? 'Recognition pending · not reviewed' : asset.recognition === 'failed' ? 'Recognition failed · not reviewed' :
      asset.recognition === 'ambiguous' ? 'Uncertain face match · not reviewed' :
        asset.people.some(person => person.id.startsWith('person-')) ? 'Suggested · not reviewed' : 'Unassigned · not reviewed';
    const caption = document.createElement('input');
    caption.className = 'dataset-caption';
    caption.type = 'text';
    caption.maxLength = 4000;
    caption.placeholder = 'Optional image description for training';
    caption.setAttribute('aria-label', `Training description for ${asset.name}`);
    caption.value = drafts.get(asset.id) ?? decision?.caption ?? '';
    caption.addEventListener('input', () => drafts.set(asset.id, caption.value));
    const buttons = document.createElement('div');
    buttons.className = 'dataset-card-buttons';
    for (const [action, text] of [['approve', 'Approve'], ['exclude', 'Exclude'], ['reset', 'Reset']]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = action === 'approve' ? 'primary-button' : 'quiet-button';
      button.textContent = text;
      button.dataset.reviewAction = action;
      button.disabled = action === 'approve' && !stillImage(asset);
      button.addEventListener('click', async () => {
        if (button.getAttribute('aria-disabled') === 'true') return;
        const target = name() || personName;
        if (!target) { status.textContent = 'Choose the person for this photo in the Training dataset panel.'; return; }
        button.setAttribute('aria-disabled', 'true');
        try {
          const result = await post('/api/people/review', { assetId: asset.id, personName: target, person,
            replacePerson: person && fold(target) !== fold(personName) ? person : undefined,
            action, caption: caption.value });
          const card = panel.closest('.asset-card');
          const gallery = card.isConnected ? card.parentElement : null;
          const position = gallery ? Array.from(gallery.children).indexOf(card) : -1;
          const top = card.getBoundingClientRect().top;
          notify(action === 'approve' ? 'Image approved. Only approved images will be exported.' : 'Review saved.');
          onAsset(result.asset);
          const focusTarget = gallery && (Array.from(gallery.children).find(item => item.dataset.assetId === asset.id) ??
            gallery.children[Math.min(position, gallery.children.length - 1)]);
          if (focusTarget) {
            window.scrollBy(0, focusTarget.getBoundingClientRect().top - top);
            focusTarget.querySelector(`[data-review-action="${action}"]`)?.focus({ preventScroll: true });
          }
        } catch (error) { notify(error.message); }
        finally { button.removeAttribute('aria-disabled'); }
      });
      buttons.append(button);
    }
    panel.append(status, caption, buttons);
    return panel;
  }

  $('#merge-person-names').addEventListener('click', async () => {
    const button = $('#merge-person-names'); button.disabled = true;
    try {
      const aliases = $('#dataset-aliases').value.split(/[,\n]/).map(alias => alias.trim()).filter(Boolean);
      const result = await post('/api/people/aliases', { name: name(), aliases });
      await onAliases(result.person.id);
      notify('Person names combined across the archive.');
    } catch (error) { notify(error.message); }
    finally { button.disabled = false; }
  });
  $('#export-dataset').addEventListener('click', async () => {
    const button = $('#export-dataset'); button.disabled = true;
    try {
      const result = await post('/api/datasets/export', { person: name(), trigger: $('#dataset-trigger').value.trim() });
      $('#dataset-result').textContent = `${result.count} approved images exported to ${result.output}${result.duplicates ? ` (${result.duplicates} duplicates skipped)` : ''}`;
      notify('Dataset exported with matching captions and provenance.');
    } catch (error) { notify(error.message); }
    finally { button.disabled = false; }
  });
  return { contextChanged, cardActions, refreshStatus: status };
}
