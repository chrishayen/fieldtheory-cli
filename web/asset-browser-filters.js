export const assetDate = asset => asset.source === 'Bookmarks' ? asset.bookmarkedAt : asset.modifiedAt;

export function listPeople(assets) {
  return [...new Map(assets.flatMap(asset => [...asset.people, ...Object.entries(asset.review ?? {}).map(([id, item]) => ({ id, name: item.name, inferred: false }))]).map(person => [person.id, person])).values()]
    .filter(person => person.id.startsWith('person-'))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function chronological(a, b, oldest = false) {
  const first = assetDate(a), second = assetDate(b);
  if (!first || !second) return first ? -1 : second ? 1 : a.name.localeCompare(b.name);
  return (oldest ? first.localeCompare(second) : second.localeCompare(first)) || a.name.localeCompare(b.name);
}

export function filterAssets(assets, { search = '', source = '', kind = 'all', collection = '', person = '', review = 'all', order = 'newest' } = {}) {
  const terms = search.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const filtered = assets.filter(asset => {
    const text = `${asset.name} ${asset.relativePath} ${asset.collection} ${asset.source} ${asset.people.map(person => person.name).join(' ')}`.toLowerCase();
    const decision = asset.review?.[person]?.state ?? 'pending';
    const matchesReview = review === 'face' ? (asset.faceMatches ?? []).includes(person) :
      review === 'caption' ? (asset.captionMentions ?? []).includes(person) && !(asset.faceMatches ?? []).includes(person) :
      !person || review === 'all' || decision === review;
    const matchesPerson = person === '__unassigned__' ? !asset.people.some(item => item.id.startsWith('person-')) :
      !person || (review === 'excluded' ? decision === 'excluded' : asset.people.some(item => item.id === person));
    return (!source || source === asset.source) && (kind === 'all' || kind === asset.kind) &&
      (!collection || collection === asset.collection) &&
      matchesPerson && matchesReview && terms.every(term => text.includes(term));
  });
  return filtered.sort((a, b) => {
    if (order === 'name') return a.name.localeCompare(b.name, undefined, { numeric: true });
    if (order === 'largest') return b.bytes - a.bytes;
    if (order === 'person') {
      const first = a.people[0]?.name, second = b.people[0]?.name;
      if (!first || !second) return first ? -1 : second ? 1 : chronological(a, b);
      return first.localeCompare(second) || chronological(a, b);
    }
    return chronological(a, b, order === 'oldest');
  });
}
