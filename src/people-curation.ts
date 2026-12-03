import { createHash } from 'node:crypto';
import path from 'node:path';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { readJson, writeJson } from './fs.js';
import { dataDir } from './paths.js';
import type { AssetPerson } from './asset-people.js';

export interface PersonIdentity { id: string; name: string; aliases: string[] }
export interface PersonReview { name: string; state: 'approved' | 'excluded'; sha256?: string; caption: string }
export interface PeopleCuration {
  schemaVersion: 1;
  identities: PersonIdentity[];
  reviews: Record<string, Record<string, PersonReview>>;
}
export const normalizedName = (name: string) => name.normalize('NFKC').replace(/\s+/gu, ' ').trim().toLowerCase();
export const personId = (name: string) => `person-${createHash('sha256').update(normalizedName(name)).digest('hex')}`;
export const curationPath = () => path.join(dataDir(), 'people-curation.json');

export async function readCuration(): Promise<PeopleCuration> {
  try {
    const store = await readJson<PeopleCuration>(curationPath());
    if (store.schemaVersion !== 1 || !Array.isArray(store.identities) || !store.reviews) throw new Error('Invalid people curation store');
    return store;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { schemaVersion: 1, identities: [], reviews: {} };
    throw error;
  }
}

export function identityLookup(identities: PersonIdentity[]): Map<string, PersonIdentity> {
  const lookup = new Map<string, PersonIdentity>();
  for (const identity of identities) {
    for (const alias of [identity.name, ...identity.aliases]) {
      const key = normalizedName(alias);
      if (!key || (lookup.has(key) && lookup.get(key)!.id !== identity.id)) throw new Error(`Conflicting person alias: ${alias}`);
      lookup.set(key, identity);
    }
  }
  return lookup;
}

export function saveIdentity(store: PeopleCuration, name: string, aliases: string[] = []): PersonIdentity {
  if (!name.trim() || name.length > 100 || aliases.some(alias => !alias.trim() || alias.length > 100)) throw new Error('Person names must contain 1–100 characters');
  const lookup = identityLookup(store.identities);
  const owners = new Set([name, ...aliases].flatMap(alias => { const owner = lookup.get(normalizedName(alias)); return owner ? [owner.id] : []; }));
  const existing = lookup.get(normalizedName(name));
  const merged = store.identities.filter(item => owners.has(item.id));
  const identity = { id: existing?.id ?? merged[0]?.id ?? personId(name), name: name.trim(),
    aliases: [...new Set([...merged.flatMap(item => [item.name, ...item.aliases]), ...aliases].map(alias => alias.trim()))].filter(alias => normalizedName(alias) !== normalizedName(name)) };
  const next = store.identities.filter(item => !owners.has(item.id));
  next.push(identity);
  identityLookup(next);
  store.identities = next;
  for (const decisions of Object.values(store.reviews)) {
    const previous = [...owners].flatMap(id => decisions[id] ? [decisions[id]] : []);
    if (!previous.length) continue;
    for (const id of owners) delete decisions[id];
    decisions[identity.id] = { ...(previous.find(item => item.state === 'excluded') ?? previous[0]), name: identity.name };
  }
  return identity;
}

let mutation = Promise.resolve();
async function curationLock(): Promise<() => Promise<void>> {
  const lock = `${curationPath()}.lock`;
  await mkdir(dataDir(), { recursive: true });
  const deadline = Date.now() + 10000;
  while (true) {
    try {
      await mkdir(lock);
      await writeFile(path.join(lock, 'pid'), String(process.pid));
      return () => rm(lock, { recursive: true, force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      try {
        const pid = Number(await readFile(path.join(lock, 'pid'), 'utf8'));
        if (Number.isSafeInteger(pid) && pid > 0) {
          try { process.kill(pid, 0); }
          catch (check) { if ((check as NodeJS.ErrnoException).code === 'ESRCH') { await rm(lock, { recursive: true, force: true }); continue; } }
        }
      } catch (read) { if ((read as NodeJS.ErrnoException).code !== 'ENOENT') throw read; }
      if (Date.now() >= deadline) throw new Error('Another process is saving person reviews; try again');
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
}
export function updateCuration<T>(change: (store: PeopleCuration) => T | Promise<T>): Promise<T> {
  const result = mutation.then(async () => {
    const unlock = await curationLock();
    try {
      const store = await readCuration();
      const value = await change(store);
      await writeJson(curationPath(), store);
      return value;
    } finally { await unlock(); }
  });
  mutation = result.then(() => undefined, () => undefined);
  return result;
}

export function applyReviews<T extends { id: string; suggestedPeople: AssetPerson[] }>(assets: T[], store: PeopleCuration) {
  return assets.map(asset => {
    const review = store.reviews[asset.id] ?? {};
    const people = new Map(asset.suggestedPeople.map(person => [person.id, person]));
    for (const [id, decision] of Object.entries(review)) {
      if (decision.state === 'excluded') people.delete(id);
      else people.set(id, { id, name: decision.name, inferred: false });
    }
    return { ...asset, people: [...people.values()].sort((a, b) => a.name.localeCompare(b.name)), review };
  });
}
