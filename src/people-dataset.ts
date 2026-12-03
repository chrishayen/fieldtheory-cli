import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { dataDir } from './paths.js';
import { identityLookup, normalizedName, type PeopleCuration } from './people-curation.js';
import type { AssetCatalog } from './asset-browser-catalog.js';
import { supportsPeople } from './asset-people.js';

export async function imageDigest(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

export const datasetRoot = () => path.join(dataDir(), 'datasets');
export const datasetImage = (name: string) => /\.(jpe?g|png|webp)$/i.test(name);

export async function exportDataset(catalog: AssetCatalog, store: PeopleCuration, options: { person: string; trigger: string; output: string }) {
  if (!/^[\p{L}\p{N}_-]{1,64}$/u.test(options.trigger)) throw new Error('Use a trigger of 1–64 letters, numbers, underscores or hyphens');
  const person = store.identities.find(item => item.id === options.person) ?? identityLookup(store.identities).get(normalizedName(options.person));
  if (!person) throw new Error('Choose a reviewed person before exporting');
  const approved = catalog.assets.filter(asset => supportsPeople(asset.source) && store.reviews[asset.id]?.[person.id]?.state === 'approved');
  if (!approved.length) throw new Error('Approve images for this person before exporting');
  const output = path.resolve(options.output);
  await mkdir(path.dirname(output), { recursive: true });
  const stage = `${output}.building-${process.pid}-${Date.now()}`;
  await mkdir(stage);
  const records: object[] = [];
  const seen = new Set<string>();
  let duplicates = 0;
  try {
    for (const asset of approved) {
      if (asset.kind !== 'image' || !datasetImage(asset.name)) throw new Error(`Only JPG, PNG and WEBP images can be exported: ${asset.name}`);
      const source = catalog.files.get(asset.id);
      if (!source) throw new Error('An approved source image is unavailable; refresh the library');
      const review = store.reviews[asset.id][person.id];
      const digest = await imageDigest(source);
      if (digest !== review.sha256) throw new Error(`An image changed after approval; review it again: ${asset.name}`);
      if (seen.has(digest)) { duplicates++; continue; }
      seen.add(digest);
      const stem = `${options.trigger}_${String(records.length + 1).padStart(5, '0')}`;
      const filename = stem + path.extname(asset.name).toLowerCase();
      const caption = options.trigger + (review.caption.trim() ? `, ${review.caption.trim()}` : '');
      await copyFile(source, path.join(stage, filename));
      if (await imageDigest(path.join(stage, filename)) !== digest) throw new Error(`An image changed while copying: ${asset.name}`);
      await writeFile(path.join(stage, `${stem}.txt`), caption + '\n');
      records.push({ filename, caption, sha256: digest, person: person.name, source, sourceType: asset.source, collection: asset.collection });
    }
    await writeFile(path.join(stage, 'provenance.jsonl'), records.map(record => JSON.stringify(record)).join('\n') + '\n');
    // Claim the destination without ever replacing an existing dataset.
    await mkdir(output);
    try {
      for (const record of records as { filename: string }[]) {
        await rename(path.join(stage, record.filename), path.join(output, record.filename));
        const caption = record.filename.replace(/\.[^.]+$/, '.txt');
        await rename(path.join(stage, caption), path.join(output, caption));
      }
      await rename(path.join(stage, 'provenance.jsonl'), path.join(output, 'provenance.jsonl'));
    } catch (error) { await rm(output, { recursive: true, force: true }); throw error; }
    return { person: person.name, count: records.length, duplicates, output };
  } finally { await rm(stage, { recursive: true, force: true }); }
}
