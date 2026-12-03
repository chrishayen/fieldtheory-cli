import { bookmarkAssetDetails } from './bookmark-asset-details.js';
import { combineNamedPeople, supportsPeople, type AssetPerson } from './asset-people.js';
import { applyReviews, identityLookup, normalizedName, personId, readCuration, type PersonReview } from './people-curation.js';
import { readPeopleCatalog, personLabel } from './bookmark-people-store.js';
import { scanMediaArchive, type ArchivedAsset, type AssetRoot } from './media-archive.js';

export { assetRoots, type AssetRoot } from './media-archive.js';
export interface MediaAsset extends ArchivedAsset {
  bookmarkedAt: string | null;
  people: AssetPerson[];
  suggestedPeople: AssetPerson[];
  review: Record<string, PersonReview>;
  recognition: 'pending' | 'complete' | 'failed' | 'ambiguous' | 'excluded';
  faceMatches: string[];
  captionMentions: string[];
}
export interface AssetCatalog { assets: MediaAsset[]; files: Map<string, string>; warnings: string[]; scannedAt: string }

export async function scanAssets(roots: AssetRoot[]): Promise<AssetCatalog> {
  const curation = await readCuration();
  const [archive, dates, index] = await Promise.all([
    scanMediaArchive(roots), bookmarkAssetDetails(curation.identities), readPeopleCatalog(),
  ]);
  const groups = new Map(index.groups.map(group => [group.id, group]));
  const identities = identityLookup(curation.identities);
  const identityId = (name: string) => identities.get(normalizedName(name))?.id ?? personId(name);
  const assets = archive.assets.map(asset => {
    const file = archive.files.get(asset.id)!;
    const eligible = supportsPeople(asset.source);
    const face = eligible ? index.assets[file] : undefined;
    const hint = eligible ? dates.get(file)?.captionHint : undefined;
    const facePeople = (face?.status === 'complete' ? face.groupIds : []).flatMap(id => {
      const group = groups.get(id);
      return group ? [{ id, name: personLabel(group), inferred: Boolean(group.name) }] : [];
    });
    return { ...asset, bookmarkedAt: dates.get(file)?.bookmarkedAt ?? null,
      recognition: !eligible ? 'excluded' as const : face?.ambiguous ? 'ambiguous' as const : face?.status ?? 'pending' as const,
      faceMatches: facePeople.filter(person => person.inferred).map(person => identityId(person.name)),
      captionMentions: hint ? [identityId(hint.name)] : [],
      people: [...facePeople, ...(hint ? [{ id: identityId(hint.name), name: hint.name, inferred: true }] : [])],
    };
  });
  const named = combineNamedPeople(assets, curation.identities).map(asset => ({ ...asset, suggestedPeople: asset.people }));
  return { ...archive, assets: applyReviews(named, curation).map(asset => supportsPeople(asset.source) ? asset :
    { ...asset, people: [], suggestedPeople: [], review: {} }) };
}
