import test from 'node:test';
import assert from 'node:assert/strict';
import { captionHints } from '../src/bookmark-person-names.js';
import { personId } from '../src/people-curation.js';

const identities = [
  { id: personId('Mio Imada'), name: 'Mio Imada', aliases: ['imada mio', '今田美桜'] },
  { id: personId('Alex Rivera'), name: 'Alex Rivera', aliases: [] },
];
const entry = (id: string, sourceUrl = 'https://pbs.twimg.com/media/photo.jpg') => ({ bookmarkId: id, localPath: `/${id}.jpg`,
  tweetId: id, tweetUrl: '', sourceUrl, status: 'downloaded' as const, fetchedAt: '' });
const bookmark = (id: string, text: string) => ({ id, text, tweetId: id, url: '', syncedAt: '' });

test('local caption hints recognize explicit aliases, quoted text, and Japanese honorifics', () => {
  const entries = [entry('one'), entry('two'), entry('three')];
  const bookmarks = [bookmark('one', 'IMADA MIO portrait'), bookmark('two', '今田美桜さんの写真'),
    { ...bookmark('three', 'A portrait'), quotedTweet: { id: 'q', text: 'Mio Imada', url: '' } }];
  const hints = captionHints(entries, bookmarks, identities);
  assert.equal(hints.size, 3);
  assert.ok([...hints.values()].every(hint => hint.name === 'Mio Imada'));
});

test('multiple names, posting account names, avatars, and partial Latin matches cannot name a face', () => {
  const entries = [entry('multi'), entry('author'), entry('avatar', 'https://pbs.twimg.com/profile_images/a.jpg'), entry('partial')];
  const bookmarks = [bookmark('multi', 'Mio Imada and Alex Rivera'),
    { ...bookmark('author', 'Photo'), authorName: 'Mio Imada' }, bookmark('avatar', 'Mio Imada'), bookmark('partial', 'Alex Riverabrook')];
  assert.equal(captionHints(entries, bookmarks, identities).size, 0);
});

test('conflicting captions for the same file supply no identity hint', () => {
  const entries = [{ ...entry('one'), localPath: '/shared.jpg' }, { ...entry('two'), localPath: '/shared.jpg' }];
  const bookmarks = [bookmark('one', 'Mio Imada portrait'), bookmark('two', 'Alex Rivera portrait')];
  assert.equal(captionHints(entries, bookmarks, identities).size, 0);
});

test('a full name takes precedence over a contained first name without hiding a separately mentioned person', () => {
  const vocabulary = [...identities, { id: personId('Alex'), name: 'Alex', aliases: [] }];
  const hints = captionHints([entry('one'), entry('two')], [bookmark('one', 'Alex Rivera portrait'), bookmark('two', 'Alex and Alex Rivera')], vocabulary);
  assert.equal(hints.get('/one.jpg')?.name, 'Alex Rivera');
  assert.ok(!hints.has('/two.jpg'));
});
