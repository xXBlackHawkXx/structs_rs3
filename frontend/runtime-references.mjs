import {bounded, gunzip, jsonBytes, verified} from './runtime-sources.mjs';
import {ConfigIndex} from './runtime-configs.mjs';

// Fetch only the bounded block containing this record's incoming references.
export class ReferenceIndex extends ConfigIndex {
  constructor(base, fetcher) {
    super(base, fetcher);
    this.base = new URL('reference-index/', base);
  }
  async load(revision, page, identifier) {
    const nativeField = page.endsWith('_params'),id = nativeField ? String(identifier) : Number(identifier);
    const valid = value => nativeField ? typeof value === 'string' && /^[a-zA-Z0-9_]+$/.test(value) : Number.isSafeInteger(value) && value >= 0;
    if (!valid(id)) throw Error('Invalid reference ID.');
    const directory = await this.page(revision, page);
    if (!directory) return null;
    if (!Array.isArray(directory.blocks)) throw Error('Invalid reference index directory.');
    let previous = nativeField ? '' : -1;
    for (const block of directory.blocks) {
      if (!valid(block.first) || !valid(block.last) || block.first <= previous || block.last < block.first) throw Error('Invalid reference block range.');
      previous = block.last;
    }
    let low = 0, high = directory.blocks.length - 1, selected;
    while (low <= high) {
      const middle = (low + high) >> 1, block = directory.blocks[middle];
      if (id < block.first) high = middle - 1;
      else if (id > block.last) low = middle + 1;
      else { selected = block; break; }
    }
    const empty = {references:[], uses:[], complete:true};
    if (!selected) return empty;
    const value = await this.object(selected.data);
    if (value.version !== 1 || value.revision !== revision || value.page !== page || !value.entries || typeof value.entries !== 'object') throw Error('Reference index snapshot mismatch.');
    const relation = value.entries[id];
    if (!relation) return empty;
    if (relation.complete !== true || !Array.isArray(relation.references) || !Array.isArray(relation.uses) || relation.references.some(ref => !/^[a-z_]+$/.test(ref.type) || !Number.isSafeInteger(ref.id) || ref.id < 0 || typeof ref.text !== 'string')) throw Error('Invalid reference results.');
    return relation;
  }
}

export async function publishedReferences(index, cache, revision, page, id) {
  return cache.load(`${revision}:published-references:${page}:${id}:v2`, async () => {
    const result = await index.load(revision, page, id);
    // A deployment can publish this snapshot later; never persist an absent index.
    if (!result) throw Error('This snapshot has no published reference index.');
    return result;
  });
}

// One small file contains the counts for a whole config table. No definition
// parsing or per-record requests are needed to sort/filter reference counts.
export class ReferenceCounts {
  constructor(base, fetcher = globalThis.fetch.bind(globalThis)) {
    this.base = new URL('reference-counts/', base);
    this.fetcher = fetcher;
    this.pending = new Map();
  }
  async load(revision, page) {
    const key = revision + '/' + page;
    if (!this.pending.has(key)) this.pending.set(key, this.read(revision, page).then(value => {
      if (!value) { this.pending.delete(key); this.catalogue = null; }
      return value;
    }).catch(error => {
      this.pending.delete(key); throw error;
    }));
    return this.pending.get(key);
  }
  async read(revision, page) {
    this.catalogue ??= this.fetcher(new URL('index.json', this.base), {cache:'no-cache'}).then(async response => {
      const value = jsonBytes(await bounded(response, 2 * 1024 * 1024));
      if (value.version !== 1 || !value.snapshots) throw Error('Invalid reference count catalogue.');
      return value;
    }).catch(error => { this.catalogue = null; throw error; });
    const ref = (await this.catalogue).snapshots[revision]?.[page];
    if (!ref) return null;
    if (!/^[a-f0-9]{64}$/.test(ref.sha256) || ![ref.bytes, ref.rawBytes, ref.records].every(Number.isSafeInteger) || ref.bytes < 1 || ref.bytes > 2 * 1024 * 1024 || ref.rawBytes < 1 || ref.rawBytes > 16 * 1024 * 1024 || ref.records < 0) throw Error('Invalid reference count descriptor.');
    const compressed = await bounded(await this.fetcher(new URL(ref.sha256 + '.json.gz', this.base)), ref.bytes);
    if (compressed.length !== ref.bytes) throw Error('Truncated reference counts.');
    await verified(compressed, ref.sha256);
    const raw = await gunzip(compressed, ref.rawBytes);
    if (raw.length !== ref.rawBytes) throw Error('Reference count size mismatch.');
    const value = jsonBytes(raw);
    if (value.version !== 1 || value.revision !== revision || value.page !== page || value.records !== ref.records || !value.counts || typeof value.counts !== 'object' || Object.values(value.counts).some(n => !Number.isSafeInteger(n) || n < 0)) throw Error('Reference count snapshot mismatch.');
    return value;
  }
}

export function applyReferenceCounts(rows, summary) {
  if (!summary || summary.records !== rows.length) throw Error('Reference counts do not match this config index.');
  const counts = rows.map(row => summary.counts[row.id]);
  if (counts.some(n => !Number.isSafeInteger(n) || n < 0)) throw Error('Reference counts omit records from this config index.');
  rows.forEach((row, index) => { row.refs = counts[index]; });
  return rows;
}

// Graphic config values address file 0 of a sprite group. An atlas counts the
// union of referring configs, since one config can use several atlas members.
export function spriteReferenceCount(row, summary) {
  if (!summary) return null;
  const groups = (row.members ?? [row]).map(member => /^(\d+)(?:\/0)?$/.exec(String(member.id))?.[1]).filter(id => id !== undefined);
  if (!row.members) return summary.counts[groups[0]] ?? 0;
  const sources = new Set();
  for (const id of groups) {
    if (!(summary.counts[id] ?? 0)) continue;
    if (!Array.isArray(summary.sources?.[id])) return null;
    for (const [page, identifier] of summary.sources[id]) sources.add(`${page}/${identifier}`);
  }
  return sources.size;
}

export function spriteReferences(identities, summary, loadIndex) {
  const ids = identities.map(identity => /^(\d+)(?:\/0)?$/.exec(String(identity))?.[1]).filter(id => id !== undefined);
  return assetReferences(ids, summary, loadIndex);
}

export async function assetReferences(identities, summary, loadIndex) {
  if (!summary) throw Error('Asset references are unavailable for this snapshot.');
  const groups = new Map();
  for (const identity of identities) {
    const id = /^(\d+)$/.exec(String(identity))?.[1];
    if (id === undefined || !(summary.counts[id] ?? 0)) continue;
    const sources = summary.sources?.[id];
    if (!Array.isArray(sources) || sources.length !== summary.counts[id]) throw Error('Asset reference sources are unavailable for this snapshot.');
    for (const [page, identifier] of sources) {
      if (!/^[a-z_]+$/.test(page) || !Number.isSafeInteger(identifier) || identifier < 0) throw Error('Invalid asset reference source.');
      if (!groups.has(page)) groups.set(page, new Set());
      groups.get(page).add(identifier);
    }
  }
  const results = await Promise.all([...groups].map(async ([page, ids]) => {
    const names = new Map((await loadIndex(page)).map(row => [row.id, row.name]));
    return [...ids].map(id => ({type:page, id, text:names.get(id) ?? `${page} #${id}`}));
  }));
  return results.flat().sort((a,b) => a.type.localeCompare(b.type) || a.id-b.id);
}
