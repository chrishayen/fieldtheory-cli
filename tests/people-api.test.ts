import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startAssetBrowser } from '../src/asset-browser-server.js';
import type { MediaAsset } from '../src/asset-browser-catalog.js';

test('authenticated review, alias correction, reset, and approved-only export work across sources', async () => {
  const previous = process.env.FT_DATA_DIR;
  const dir = await mkdtemp(path.join(tmpdir(), 'ft-people-api-'));
  process.env.FT_DATA_DIR = dir;
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aH1sAAAAASUVORK5CYII=', 'base64');
  const first = path.join(dir, 'media/one.png'), second = path.join(dir, 'profile-media/instagram/account/two.png'), unknown = path.join(dir, 'profile-media/account/three.png');
  const reddit = path.join(dir, 'subreddit-media/community/reddit.png');
  for (const file of [first, second, unknown, reddit]) { await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, png); }
  await writeFile(path.join(dir, 'people-catalog.json'), JSON.stringify({ schemaVersion: 3, groups: [
    { id: 'a', name: '今田美桜', samples: [] }, { id: 'b', name: 'imada mio', samples: [] }, { id: 'unknown', name: null, samples: [] },
  ], assets: {
    [first]: { status: 'complete', groupIds: ['a'] }, [second]: { status: 'complete', groupIds: ['b'] }, [unknown]: { status: 'complete', groupIds: ['unknown'] },
    [reddit]: { status: 'complete', groupIds: ['a'] },
  } }));
  const { server } = await startAssetBrowser({ host: '127.0.0.1', port: 0, token: 'test-access', roots: [] });
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  let cookie = '';
  const post = (route: string, value: unknown, headers = {}) => fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie, ...headers }, body: JSON.stringify(value) });
  const assets = async (): Promise<MediaAsset[]> => (await (await fetch(base + '/api/assets', { headers: { Cookie: cookie } })).json()).assets;
  try {
    assert.equal((await post('/api/people/aliases', { name: 'Mio Imada', aliases: [] })).status, 401);
    const login = await fetch(base + '/api/session', { method: 'POST', headers: { Authorization: 'Bearer test-access' } });
    cookie = login.headers.get('set-cookie')!.split(';')[0];
    assert.equal((await post('/api/people/aliases', { name: 'Mio Imada', aliases: [] }, { Origin: 'https://another.example' })).status, 400);
    assert.equal((await post('/api/people/aliases', { name: 'Mio Imada', aliases: ['imada mio', '今田美桜'] })).status, 200);
    let all = await assets();
    const one = all.find(asset => asset.name === 'one.png')!, two = all.find(asset => asset.name === 'two.png')!, third = all.find(asset => asset.name === 'three.png')!;
    const person = one.people[0]; assert.equal(person.id, two.people[0].id); assert.equal(person.name, 'Mio Imada');
    const redditAsset = all.find(asset => asset.name === 'reddit.png')!;
    assert.deepEqual(redditAsset.people, []);
    assert.equal(redditAsset.recognition, 'excluded');
    assert.equal((await post('/api/people/review', { assetId: redditAsset.id, personName: 'Mio Imada', action: 'approve' })).status, 400);
    let response = await post('/api/people/review', { assetId: one.id, personName: '今田美桜', action: 'approve', caption: 'a portrait outdoors' });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).asset.people[0].name, 'Mio Imada');
    response = await post('/api/people/review', { assetId: two.id, personName: 'Another Subject', person: person.id, replacePerson: person.id, action: 'approve', caption: '' });
    assert.equal(response.status, 200);
    const corrected = (await response.json()).asset;
    assert.ok(!corrected.people.some((item: any) => item.id === person.id));
    assert.ok(corrected.people.some((item: any) => item.name === 'Another Subject'));
    response = await post('/api/people/review', { assetId: third.id, person: 'unknown', personName: third.people[0].name, action: 'exclude' });
    assert.equal((await response.json()).asset.people.length, 0);
    response = await post('/api/people/review', { assetId: third.id, person: 'unknown', personName: third.people[0].name, action: 'reset' });
    assert.equal((await response.json()).asset.people[0].id, 'unknown');
    response = await post('/api/datasets/export', { person: person.id, trigger: 'mio_test', output: '/unrequested/external/application' });
    assert.equal(response.status, 200);
    const exported = await response.json(); assert.equal(exported.count, 1);
    assert.ok(exported.output.startsWith(path.join(dir, 'datasets') + path.sep), 'gallery exports remain archive-local');
    assert.equal(await readFile(path.join(exported.output, 'mio_test_00001.txt'), 'utf8'), 'mio_test, a portrait outdoors\n');
    assert.ok((await readFile(path.join(exported.output, 'mio_test_00001.png'))).equals(png));
    assert.equal((await post('/api/people/review', { assetId: 'not-in-catalog', personName: 'Mio Imada', action: 'approve' })).status, 400);
    assert.equal((await post('/api/datasets/export', { person: person.id, trigger: '../escape' })).status, 400);
    all = await assets(); assert.equal(all.length, 4);
    const curation = JSON.parse(await readFile(path.join(dir, 'people-curation.json'), 'utf8'));
    assert.equal(curation.identities.length, 2, 'excluding an unnamed group does not invent a named identity');
    const fourth = path.join(dir, 'media/four.png'); await writeFile(fourth, png);
    const index = JSON.parse(await readFile(path.join(dir, 'people-catalog.json'), 'utf8'));
    index.assets[fourth] = { status: 'complete', groupIds: ['a'] };
    await writeFile(path.join(dir, 'people-catalog.json'), JSON.stringify(index));
    assert.equal((await assets()).length, 5, 'new face checkpoints refresh the catalog without a server restart');
  } finally {
    server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
    if (previous === undefined) delete process.env.FT_DATA_DIR; else process.env.FT_DATA_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  }
});
