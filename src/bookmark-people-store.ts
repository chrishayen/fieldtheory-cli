import path from 'node:path';
import { readJson } from './fs.js';
import { dataDir } from './paths.js';

export interface PersonGroup {
  id: string;
  name: string | null;
}
export interface FaceAsset {
  status: 'complete' | 'failed';
  groupIds: string[];
  ambiguous?: boolean;
}
export interface PeopleCatalog {
  schemaVersion: 3;
  total?: number;
  updatedAt?: string;
  groups: PersonGroup[];
  assets: Record<string, FaceAsset>;
}
export const peopleIndexPath = () => path.join(dataDir(), 'bookmark-people.json');
export const peopleCatalogPath = () => path.join(dataDir(), 'people-catalog.json');
export const personLabel = (group: Pick<PersonGroup, 'id' | 'name'>) => group.name || `Person ${group.id.slice(0, 8)}`;

export async function readPeopleCatalog(): Promise<PeopleCatalog> {
  try {
    const index = await readJson<PeopleCatalog>(peopleCatalogPath());
    if (index.schemaVersion !== 3) throw new Error('People index needs rebuilding with ArcFace. Run ft people --rebuild.');
    return index;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { schemaVersion: 3, groups: [], assets: {} };
    throw error;
  }
}
