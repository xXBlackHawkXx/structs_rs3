// Upstream metadata transport. All payloads remain bound to immutable snapshots.
export const ARCHIVE = 'https://archive.rsprox.net/';
export const OPENRS2 = 'https://archive.openrs2.org/caches/runescape/';
const HASH = /^[a-f0-9]{64}$/;
const SHA = /^[a-f0-9]{40}$/;
const decoder = new TextDecoder('utf-8', {fatal: true});
export const jsonBytes = bytes => JSON.parse(decoder.decode(bytes));
export async function sha256(bytes) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), n => n.toString(16).padStart(2, '0')).join('');
}
export async function verified(bytes, hash) {
  if (!HASH.test(hash) || await sha256(bytes) !== hash) throw Error('Upstream data failed its checksum check.');
  return bytes;
}
export async function bounded(response, limit = 64 * 1024 * 1024) {
  if (!response.ok || !response.body) throw Error(`Data unavailable (HTTP ${response.status}).`);
  const reader = response.body.getReader(), parts = [];
  let size = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) throw Error('Upstream data exceeds the supported size.');
      parts.push(value);
    }
  } catch (error) { await reader.cancel().catch(() => {}); throw error; }
  finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) { bytes.set(part, offset); offset += part.length; }
  return bytes;
}
export async function gunzip(bytes, limit = 64 * 1024 * 1024) {
  return bounded(new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))), limit);
}
export class Sources {
  constructor(fetcher = globalThis.fetch.bind(globalThis)) { this.fetcher = fetcher; this.publicationPromise = null; this.pending = new Map(); }
  publication() {
    return this.publicationPromise ??= this.fetcher(ARCHIVE + 'history-static/v1/viewer/current.json', {cache: 'no-cache', signal: AbortSignal.timeout(20000)})
      .then(async response => {
        const value = jsonBytes(await bounded(response, 2 * 1024 * 1024));
        if (value.version !== 1 || !value.sources || !SHA.test(value.heads?.rs3)) throw Error('Invalid publication manifest.');
        return value;
      }).catch(error => { this.publicationPromise = null; throw error; });
  }
  async request(path, {signal, mutable = false, limit} = {}) {
    if (!mutable) {
      const publication = await this.publication(), ref = publication.sources[path];
      if (ref) {
        if (!HASH.test(ref.sha256) || ref.key !== 'history-static/v1/viewer/objects/' + ref.sha256 || !Number.isSafeInteger(ref.bytes) || ref.bytes < 1 || ref.bytes > 32 * 1024 * 1024) throw Error('Invalid metadata reference.');
        const raw = await bounded(await this.fetcher(ARCHIVE + ref.key, {signal, cache: 'force-cache'}), ref.bytes);
        if (raw.length !== ref.bytes) throw Error('Truncated published metadata.');
        return verified(raw, ref.sha256);
      }
    }
    return bounded(await this.fetcher(new URL(path, ARCHIVE), {signal, cache: mutable ? 'no-cache' : 'default'}), limit);
  }
  async json(path, options) { return jsonBytes(await this.request(path, options)); }
  async latest(signal) {
    // The history viewer publication can lag behind newly published dumps.
    // Discover current snapshots from the live catalogue, then bind every
    // config and asset request to the selected immutable commit/cache identity.
    const catalogue = await this.json('dumps/rs3/index.json', {signal,mutable:true});
    if (![1, 2, 3].includes(catalogue.version) || catalogue.kind !== 'rs3-dump-index' || !Array.isArray(catalogue.dumps)) throw Error('Invalid revision catalogue.');
    const snapshots = catalogue.dumps.filter(d => (d.environment ?? d.openRs2?.environment ?? 'live') === 'live');
    if (snapshots.some(d => !SHA.test(d.commitSha))) throw Error('Invalid cache snapshot.');
    const latest = snapshots[0];
    if (!latest || !Number.isSafeInteger(latest.openRs2?.id)) throw Error('The latest published dump has no exact OpenRS2 cache identity.');
    return {latest, snapshots, catalogue};
  }
}

// Content-addressed HTTP range transport used by the public history packs.
export class HistoryPacks {
  constructor(sources, base = 'timelines/v1/rs3/') { this.sources = sources; this.base = base; this.bytes = new Map(); this.retained = 0; }
  async block(input, archive, signal) {
    const b = {...archive, ...input};
    if (!HASH.test(b.pack) || !HASH.test(b.sha256) || ![b.offset,b.bytes,b.rawBytes,b.packBytes].every(Number.isSafeInteger) || b.offset < 8 || b.bytes < 1 || b.rawBytes < 1 || b.rawBytes > 8 * 1024 * 1024 || b.bytes > 8 * 1024 * 1024 || b.offset + b.bytes > b.packBytes) throw Error('Invalid history block.');
    if (this.bytes.has(b.sha256)) return jsonBytes(this.bytes.get(b.sha256));
    const end = b.offset + b.bytes - 1;
    const response = await this.sources.fetcher(ARCHIVE + this.base + 'packs/' + b.pack + '.pack', {signal, headers: {Range: `bytes=${b.offset}-${end}`}});
    if (response.status !== 206 || response.headers.get('Content-Range') !== `bytes ${b.offset}-${end}/${b.packBytes}`) throw Error('History server returned an invalid byte range.');
    const compressed = await bounded(response, b.bytes);
    if (compressed.length !== b.bytes) throw Error('Truncated history block.');
    await verified(compressed, b.sha256);
    const raw = await gunzip(compressed, b.rawBytes);
    if (raw.length !== b.rawBytes) throw Error('History block size mismatch.');
    while (this.retained + raw.length > 16 * 1024 * 1024 && this.bytes.size) {
      const key = this.bytes.keys().next().value; this.retained -= this.bytes.get(key).length; this.bytes.delete(key);
    }
    this.bytes.set(b.sha256, raw); this.retained += raw.length;
    return jsonBytes(raw);
  }
  async manifest(signal) {
    const pointer = await this.sources.json(this.base + 'current.json', {signal});
    if (pointer.version !== 1 || !HASH.test(pointer.generation)) throw Error('Invalid history release.');
    const raw = await this.sources.request(this.base + 'generations/' + pointer.generation + '.json', {signal, limit: 1024 * 1024});
    await verified(raw, pointer.generation);
    const manifest = jsonBytes(raw);
    if (manifest.version !== 1 || manifest.game !== 'rs3') throw Error('History game mismatch.');
    return manifest;
  }
  async lookup(key, signal) {
    const manifest = await this.manifest(signal);
    let descriptor = manifest.root;
    for (let depth = 0; depth < 8; depth++) {
      const page = await this.block(descriptor, manifest.archive, signal);
      if (!Array.isArray(page.entries) || page.entries.length > 128) throw Error('Invalid history directory.');
      if (page.type === 'leaf') {
        const entry = page.entries.find(e => e[0] === key);
        if (!entry) return null;
        const archive = {...manifest.archive, ...descriptor};
        const value = await this.block(entry[1], archive, signal);
        return {value, archive, manifest};
      }
      if (page.type !== 'branch') throw Error('Invalid history directory type.');
      const entry = page.entries.find(e => e[0] <= key && key <= e[1]);
      if (!entry) return null;
      descriptor = {...manifest.archive, ...descriptor, ...entry[2]};
    }
    throw Error('History directory is too deep.');
  }
  async keys(prefix, signal, progress = () => {}) {
    const manifest = await this.manifest(signal), upper = prefix + '\uffff', result = [];
    let completed = 0, active = 0;
    const waiters = [];
    const acquire = () => active < 4 ? (active++, Promise.resolve()) : new Promise(resolve => waiters.push(resolve));
    const release = () => { const next = waiters.shift(); if (next) next(); else active--; };
    const visit = async (descriptor, depth) => {
      if (depth >= 8) throw Error('History directory is too deep.');
      await acquire();
      let page;
      try { page = await this.block(descriptor, manifest.archive, signal); }
      finally { release(); }
      progress(++completed);
      if (!Array.isArray(page.entries) || page.entries.length > 128) throw Error('Invalid historical record directory.');
      if (page.type === 'leaf') {
        for (const row of page.entries) if (typeof row[0] === 'string' && row[0].startsWith(prefix)) result.push(row[0]);
        if (result.length > 2000000) throw Error('Historical ID index exceeds the supported size.');
        return;
      }
      if (page.type !== 'branch') throw Error('Invalid history directory type.');
      const children = page.entries.filter(row => row[1] >= prefix && row[0] <= upper);
      // Only four reads run concurrently, even across nested directory pages.
      await Promise.all(children.map(row => visit({...manifest.archive, ...descriptor, ...row[2]}, depth + 1)));
    };
    await visit(manifest.root, 0);
    return result;
  }
  async timeline(suffix, id, signal) {
    if (!/^[a-z0-9]+$/.test(suffix) || !/^\d+$/.test(String(id))) throw Error('Invalid history record.');
    const path = 'config/dump.' + suffix, found = await this.lookup(`${path}/${id}`, signal);
    if (!found) return {events: [], missing: true};
    const {value: record, archive, manifest} = found;
    if (record.type === 'timeline-unavailable') throw Error('Upstream history marks this record as too large to display.');
    if (record.version !== 1 || record.type !== 'config-record-timeline' || record.path !== path || record.identity !== String(id) || !Array.isArray(record.pages) || record.pages.length !== record.packed?.chunks?.length) throw Error('History record binding mismatch.');
    const history = await this.block(record.packed.history ?? manifest.history, archive, signal);
    if (history.type !== 'config-timeline-history' || history.game !== 'rs3' || !Array.isArray(history.revisions) || history.head !== history.revisions.at(-1)?.sha || history.revisions.some(r => !SHA.test(r.sha))) throw Error('Invalid history revision list.');
    const events = [];
    let count = 0, budget = 0, last = -1;
    for (let i = 0; i < record.pages.length; i++) {
      const descriptor = {...archive, ...record.packed.chunks[i]}; budget += descriptor.rawBytes;
      if (budget > 32 * 1024 * 1024) throw Error('This record exceeds the history display budget; no events have been omitted.');
      const page = await this.block(descriptor, archive, signal);
      if (!Array.isArray(page.texts) || !Array.isArray(page.events) || page.events.length !== record.pages[i][2]) throw Error('Invalid history events.');
      for (const event of page.events) {
        const [seq, before, after] = event, revision = history.revisions[seq];
        if (!revision || seq <= last || [before, after].some(n => n !== null && (!Number.isInteger(n) || typeof page.texts[n] !== 'string'))) throw Error('Invalid historical record text.');
        last = seq; count++;
        events.push({revision, before: before === null ? null : page.texts[before], after: after === null ? null : page.texts[after], first: seq === record.first});
      }
    }
    if (count !== record.count) throw Error('History event count mismatch.');
    return {events, revisions: history.revisions, head: history.head, from: history.revisions[record.first]?.date, through: history.revisions.at(-1)?.date, excluded: record.excluded?.length ?? 0};
  }
}

// Static asset metadata is a two-level directory into shared compressed packs.
export class AssetMetadata {
  constructor(sources, base = 'audio/rs3/v1/static/') { this.sources = sources; this.base = base; this.members = new Map(); }
  async catalogue(signal) {
    return this.cataloguePromise ??= this.sources.json(this.base + 'catalog.json', {signal}).then(c => {
      if (c.version !== 1 || c.format !== 'preview-static-v1' || !c.scopes || !c.packs) throw Error('Invalid asset catalogue.'); return c;
    }).catch(e => { this.cataloguePromise = null; throw e; });
  }
  async member(hash, signal, locator) {
    if (!HASH.test(hash)) throw Error('Invalid asset metadata hash.');
    if (this.members.has(hash)) return this.members.get(hash);
    const catalogue = await this.catalogue(signal);
    if (!locator) {
      const ref = catalogue.shards[hash.slice(0, 2)];
      if (!ref || !HASH.test(ref.sha256)) throw Error('Asset index is unavailable.');
      const compressed = await this.sources.request(this.base + `indexes/${ref.sha256}.json.gz`, {signal, limit: 8 * 1024 * 1024});
      await verified(compressed, ref.sha256);
      locator = jsonBytes(await gunzip(compressed)).objects[hash];
    }
    if (!Array.isArray(locator) || locator.length !== 4) throw Error('Asset is absent from its index.');
    const [pack, offset, length, rawLength] = locator;
    if (!HASH.test(pack) || ![offset,length,rawLength].every(Number.isSafeInteger) || offset < 0 || length < 1 || rawLength < 0 || rawLength > 64 * 1024 * 1024 || offset + length > catalogue.packs[pack]) throw Error('Invalid asset range.');
    const end = offset + length - 1;
    const response = await this.sources.fetcher(ARCHIVE + this.base + `packs/${pack}.bin`, {signal, headers: {Range: `bytes=${offset}-${end}`}});
    if (response.status !== 206 || response.headers.get('Content-Range') !== `bytes ${offset}-${end}/${catalogue.packs[pack]}`) throw Error('Invalid asset metadata range.');
    const compressed = await bounded(response, length); await verified(compressed, hash);
    const raw = await gunzip(compressed, rawLength);
    if (raw.length !== rawLength) throw Error('Invalid asset metadata length.');
    const value = jsonBytes(raw);
    if (this.members.size >= 96) this.members.delete(this.members.keys().next().value);
    this.members.set(hash, value); return value;
  }
  async direct(locator, signal, packs) {
    const [hash, pack, ...rest] = locator;
    return this.member(hash, signal, [packs ? packs[pack] : pack, ...rest]);
  }
  async read(route, signal) {
    const catalogue = await this.catalogue(signal), match = /^(rs3|osrs)\/(\d+)\/(.+)$/.exec(route);
    const scope = match ? match[1] + '/' + match[2] : '@', path = match ? match[3] : route;
    const at = path.lastIndexOf('/'), directory = at < 0 ? '' : path.slice(0, at), name = path.slice(at + 1);
    let crc = 0xffffffff;
    for (const byte of new TextEncoder().encode(name)) { crc ^= byte; for (let j = 0; j < 8; j++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1; }
    const slot = String((crc ^ 0xffffffff) & 31), direct = catalogue.directScopes?.[scope];
    if (direct) {
      const root = await this.direct(direct, signal), next = root.directories?.[directory + '/' + slot];
      if (!next) throw Error('This cache has no prepared asset metadata.');
      const bucket = await this.direct(next, signal, root.packs), entry = bucket.entries?.[name];
      if (!entry) throw Error('This asset metadata has not been published.');
      return this.direct(entry, signal, bucket.packs);
    }
    if (!catalogue.scopes[scope]) throw Error('This cache has no prepared asset metadata.');
    const root = await this.member(catalogue.scopes[scope], signal), ref = root.directories?.[directory]?.[slot];
    if (!ref) throw Error('This asset metadata has not been published.');
    const bucket = await this.member(ref, signal);
    if (!bucket[name]) throw Error('This asset metadata has not been published.');
    return this.member(bucket[name], signal);
  }
}
