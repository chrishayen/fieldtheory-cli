import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import type { AssetCatalog } from './asset-browser-catalog.js';
import { applyReviews, identityLookup, normalizedName, readCuration, saveIdentity, updateCuration } from './people-curation.js';
import { datasetImage, datasetRoot, exportDataset, imageDigest } from './people-dataset.js';
import { readPeopleCatalog } from './bookmark-people-store.js';
import { supportsPeople } from './asset-people.js';

async function body(request: IncomingMessage): Promise<Record<string, unknown>> {
  if (!request.headers['content-type']?.startsWith('application/json')) throw new Error('Send application/json');
  let data = '';
  for await (const chunk of request) { data += chunk; if (data.length > 16384) throw new Error('Request is too large'); }
  const value = JSON.parse(data);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a JSON object');
  return value;
}
const string = (value: unknown) => typeof value === 'string' ? value.trim() : '';
const send = (response: ServerResponse, status: number, value: unknown) => {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); response.end(JSON.stringify(value));
};

/** Authenticated, local curation and dataset operations; only catalogued files can be reviewed/exported. */
export async function peopleApi(request: IncomingMessage, response: ServerResponse, catalog: AssetCatalog, refresh: () => Promise<void>): Promise<boolean> {
  const route = new URL(request.url || '/', 'http://localhost').pathname;
  if (route === '/api/people/status' && request.method === 'GET') {
    const index = await readPeopleCatalog();
    const assets = Object.values(index.assets);
    send(response, 200, { total: index.total ?? assets.length, indexed: assets.length,
      failed: assets.filter(asset => asset.status === 'failed').length, ambiguous: assets.filter(asset => asset.ambiguous).length,
      namedGroups: index.groups.filter(group => group.name).length, updatedAt: index.updatedAt ?? null });
    return true;
  }
  if (!['/api/people/review', '/api/people/aliases', '/api/datasets/export'].includes(route)) return false;
  if (request.method !== 'POST') { send(response, 405, { error: 'Use POST' }); return true; }
  try {
    if (request.headers.origin && new URL(request.headers.origin).host !== request.headers.host) throw new Error('Cross-origin writes are not allowed');
    const data = await body(request);
    if (route === '/api/people/aliases') {
      if (!Array.isArray(data.aliases) || data.aliases.some(alias => typeof alias !== 'string')) throw new Error('Aliases must be a list of names');
      const person = await updateCuration(store => saveIdentity(store, string(data.name), data.aliases as string[]));
      await refresh();
      send(response, 200, { person });
    } else if (route === '/api/people/review') {
      const asset = catalog.assets.find(asset => asset.id === data.assetId);
      if (!asset) throw new Error('This file is no longer in the catalog');
      if (!supportsPeople(asset.source)) throw new Error('Reddit media is excluded from person groups');
      const action = string(data.action), name = string(data.personName);
      if (!['approve', 'exclude', 'reset'].includes(action)) throw new Error('Unknown review action');
      if (action === 'approve' && (asset.kind !== 'image' || !datasetImage(asset.name))) throw new Error('Dataset approval supports JPG, PNG and WEBP images');
      const source = catalog.files.get(asset.id)!;
      const digest = action === 'approve' ? await imageDigest(source) : undefined;
      const caption = string(data.caption);
      if (caption.length > 4000) throw new Error('Caption is too long');
      const updated = await updateCuration(store => {
        const current = [...asset.people, ...asset.suggestedPeople].find(item => item.id === data.person);
        const reviewed = asset.review[string(data.person)];
        const person = action !== 'approve' && (current || reviewed) ? { id: string(data.person), name: current?.name ?? reviewed.name } :
          identityLookup(store.identities).get(normalizedName(name)) ?? saveIdentity(store, name);
        const decisions = store.reviews[asset.id] ??= {};
        if (action === 'reset') delete decisions[person.id];
        else decisions[person.id] = { name: person.name, state: action === 'approve' ? 'approved' : 'excluded', sha256: digest, caption };
        const replaced = asset.people.find(item => item.id === data.replacePerson);
        if (action === 'approve' && replaced && replaced.id !== person.id) decisions[replaced.id] = { name: replaced.name, state: 'excluded', caption: '' };
        return applyReviews([asset], store)[0];
      });
      catalog.assets[catalog.assets.findIndex(item => item.id === asset.id)] = updated;
      send(response, 200, { asset: updated });
    } else {
      const store = await readCuration();
      const trigger = string(data.trigger);
      const output = path.join(datasetRoot(), `fieldtheory_${trigger}_${Date.now()}`);
      const result = await exportDataset(catalog, store, { person: string(data.person), trigger, output });
      send(response, 200, result);
    }
  } catch (error) { send(response, 400, { error: (error as Error).message }); }
  return true;
}
