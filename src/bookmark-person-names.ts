import { normalizedName, type PersonIdentity } from './people-curation.js';
import type { BookmarkRecord } from './types.js';
import type { MediaFetchEntry } from './bookmark-media.js';

export interface PersonHint { name: string; evidence: string }
const word = (letter: string) => /[\p{L}\p{N}_]/u.test(letter);

function nameSpans(text: string, name: string): { start: number; end: number }[] {
  const spans = [];
  let position = text.indexOf(name);
  while (position >= 0) {
    // Full Japanese/Chinese names often adjoin honorifics; Latin names require word boundaries.
    if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(name) ||
      (!word(text[position - 1] ?? '') && !word(text[position + name.length] ?? ''))) spans.push({ start: position, end: position + name.length });
    position = text.indexOf(name, position + 1);
  }
  return spans;
}

export function captionHints(entries: MediaFetchEntry[], bookmarks: BookmarkRecord[], identities: PersonIdentity[]): Map<string, PersonHint> {
  const matches = new Map<string, PersonHint>();
  const conflicts = new Set<string>();
  const byId = new Map(bookmarks.map(bookmark => [bookmark.id, bookmark]));
  const cached = new Map<string, PersonHint | null>();
  const vocabulary = identities.map(person => ({ ...person, foldedAliases: [person.name, ...person.aliases].map(normalizedName) }));
  for (const entry of entries) {
    if (entry.status !== 'downloaded' || !entry.localPath || entry.sourceUrl.includes('/profile_images/')) continue;
    if (!cached.has(entry.bookmarkId)) {
      const bookmark = byId.get(entry.bookmarkId);
      const text = normalizedName([bookmark?.text, bookmark?.quotedTweet?.text].filter(Boolean).join('\n'));
      const spans = vocabulary.flatMap(person => person.foldedAliases.flatMap(alias => nameSpans(text, alias).map(span => ({ ...span, person }))));
      const longest = spans.filter(span => !spans.some(other => other.start <= span.start && other.end >= span.end && other.end - other.start > span.end - span.start));
      const people = [...new Map(longest.map(span => [span.person.id, span.person])).values()];
      cached.set(entry.bookmarkId, people.length === 1 ? { name: people[0].name, evidence: entry.bookmarkId } : null);
    }
    const hint = cached.get(entry.bookmarkId);
    if (hint && !conflicts.has(entry.localPath)) {
      const previous = matches.get(entry.localPath);
      if (previous && previous.name !== hint.name) { matches.delete(entry.localPath); conflicts.add(entry.localPath); }
      else matches.set(entry.localPath, hint);
    }
  }
  return matches;
}
