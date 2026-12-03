import { createHash } from 'node:crypto';
import { identityLookup, normalizedName, type PersonIdentity } from './people-curation.js';

export interface AssetPerson { id: string; name: string; inferred: boolean }
export const supportsPeople = (source: string) => source !== 'Reddit';

const displayName = (name: string) => name.normalize('NFKC').replace(/\s+/gu, ' ').trim();
const nameKey = (name: string) => displayName(name).toLowerCase();

/** One named person across all assets and sources; unnamed face groups retain their identities. */
export function combineNamedPeople<T extends { people: AssetPerson[] }>(assets: T[], identities: PersonIdentity[] = []): T[] {
  const named = new Map<string, AssetPerson>();
  const aliases = identityLookup(identities);
  for (const asset of assets) {
    for (const person of asset.people) {
      if (!person.inferred) continue;
      const identity = aliases.get(normalizedName(person.name));
      const key = nameKey(identity?.name ?? person.name);
      const name = displayName(identity?.name ?? person.name);
      const previous = named.get(key);
      if (previous && previous.name.localeCompare(name) <= 0) continue;
      named.set(key, {
        id: identity?.id ?? `person-${createHash('sha256').update(key).digest('hex')}`,
        name, inferred: true,
      });
    }
  }
  return assets.map(asset => {
    const people = new Map<string, AssetPerson>();
    for (const person of asset.people) {
      const identity = aliases.get(normalizedName(person.name));
      const combined = person.inferred ? named.get(nameKey(identity?.name ?? person.name))! : person;
      people.set(combined.id, combined);
    }
    return { ...asset, people: [...people.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)) };
  });
}
