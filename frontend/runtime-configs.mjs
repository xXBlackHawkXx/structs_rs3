import {bounded, gunzip, jsonBytes, verified} from './runtime-sources.mjs';
import {dumpParser} from './search-query.mjs';
const HASH = /^[a-f0-9]{64}$/;
const SHA = /^[a-f0-9]{40}$/;

export class ConfigIndex {
  constructor(base, fetcher = globalThis.fetch.bind(globalThis)) {
    this.base = new URL('config-index/', base);
    this.fetcher = fetcher;
    this.objects = new Map();
  }
  async page(revision, page) {
    if (!SHA.test(revision) || !/^[a-z_]+$/.test(page)) throw Error('Invalid config index request.');
    this.catalogue ??= this.fetcher(new URL('index.json', this.base), {cache:'no-cache'}).then(async response => {
      if (response.status === 404) return {version:1,snapshots:{}};
      const value = jsonBytes(await bounded(response, 4 * 1024 * 1024));
      if (value.version !== 1 || !value.snapshots) throw Error('Invalid config index catalogue.');
      return value;
    }).catch(error => { this.catalogue = null; throw error; });
    return (await this.catalogue).snapshots[revision]?.[page];
  }
  async object(ref) {
    if (!ref || !HASH.test(ref.sha256) || ![ref.bytes, ref.rawBytes].every(Number.isSafeInteger) || ref.bytes < 1 || ref.bytes > 8 * 1024 * 1024 || ref.rawBytes < 1 || ref.rawBytes > 48 * 1024 * 1024) throw Error('Invalid config index descriptor.');
    if (!this.objects.has(ref.sha256)) this.objects.set(ref.sha256, (async()=>{
      const url = new URL(ref.sha256 + '.json.gz', this.base);
      let response = await this.fetcher(url, {cache:'force-cache'});
      // A file requested during packaging may have left a 404 in the HTTP
      // cache. Recheck the server once before treating the object as missing.
      if (response.status === 404) {
        await response.body?.cancel().catch(()=>{});
        response = await this.fetcher(url, {cache:'reload'});
      }
      const compressed = await bounded(response, ref.bytes);
      if (compressed.length !== ref.bytes) throw Error('Truncated config index.');
      await verified(compressed, ref.sha256);
      const raw = await gunzip(compressed, ref.rawBytes);
      if (raw.length !== ref.rawBytes) throw Error('Config index size mismatch.');
      return jsonBytes(raw);
    })().catch(error=>{this.objects.delete(ref.sha256);throw error;}));
    const value = await this.objects.get(ref.sha256);
    while (this.objects.size > 32) this.objects.delete(this.objects.keys().next().value);
    return value;
  }
  async index(revision, page) {
    const entry = await this.page(revision, page);
    if (!entry) return undefined;
    if (entry.unavailable) throw Error(entry.unavailable);
    const value = await this.object(entry.index);
    if (value.version !== 1 || value.revision !== revision || value.page !== page || !Array.isArray(value.rows) || value.rows.length > 2_000_000 || value.rows.some(row=>typeof row.name !== 'string' || !(typeof row.id === 'string' || Number.isSafeInteger(row.id)))) throw Error('Config index snapshot mismatch.');
    return value.rows;
  }
  async *searchRecords(revision, page, signal) {
    const entry = await this.page(revision, page);
    if (!entry) throw Error('Search data is not published for this type.');
    if (Array.isArray(entry.search)) {
      for (const ref of entry.search) {
        signal?.throwIfAborted();
        const value = await this.object(ref);
        if (value.version !== 1 || value.revision !== revision || value.page !== page || !Array.isArray(value.records) || value.records.some(r=>!Number.isSafeInteger(r.id) || typeof r.name !== 'string' || !Array.isArray(r.fields) || r.fields.some(f=>!Array.isArray(f) || f.length!==2 || f.some(v=>typeof v!=='string')))) throw Error('Search index snapshot mismatch.');
        yield value.records;
      }
      return;
    }
    // Old deployments can search the immutable source until metadata is refreshed.
    if (!entry.source || !Number.isSafeInteger(entry.source.bytes) || entry.source.bytes < 1 || !/^config\/dump\.[a-z]+$/.test(entry.source.path)) throw Error('Field search is unavailable for this type.');
    const response = await this.fetcher(`https://raw.githubusercontent.com/Joshua-F/rs3-dumps/${revision}/${entry.source.path}`, {cache:'force-cache',signal});
    if (!response.ok || !response.body) throw Error(`Could not load search source (HTTP ${response.status}).`);
    const reader=response.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true}),parser=dumpParser();
    let tail='',batch=[],received=0;
    try {
      for (;;) {
        signal?.throwIfAborted();
        const {done,value}=await reader.read();if(done)break;
        received+=value.length;
        if(received>entry.source.bytes)throw Error('Search source size mismatch.');
        const lines=(tail+decoder.decode(value,{stream:true})).split('\n');tail=lines.pop();
        for (const line of lines) {
          const record=parser.line(line);if(record)batch.push(record);
          if(batch.length>=512){yield batch;batch=[];signal?.throwIfAborted();}
        }
      }
      if(received!==entry.source.bytes)throw Error('Truncated search source.');
      tail+=decoder.decode();
      const previous=parser.line(tail);if(previous)batch.push(previous);
      const last=parser.finish();if(last)batch.push(last);
      if(batch.length)yield batch;
    } finally { await reader.cancel().catch(()=>{}); }
  }
  async databaseChunk(revision, number) {
    if (!Number.isSafeInteger(number) || number < 0) throw Error('Invalid database row chunk.');
    const page = await this.page(revision, 'dbrows');
    if (!page?.gridChunks) return undefined;
    const ref = page.gridChunks[number];
    if (!ref) return {};
    const value = await this.object(ref);
    if (value.version !== 1 || value.revision !== revision || value.page !== 'dbrows' || value.chunk !== number || !value.records || typeof value.records !== 'object' || Array.isArray(value.records)) throw Error('Database row snapshot mismatch.');
    for (const [key, record] of Object.entries(value.records)) {
      if (!/^\d+$/.test(key) || !Number.isSafeInteger(record.id) || String(record.id) !== key || Math.floor(record.id / 128) !== number || typeof record.name !== 'string' || !Array.isArray(record.rows)) throw Error('Invalid database row records.');
    }
    return value.records;
  }
  async record(revision, page, id) {
    const entry = await this.page(revision, page);
    if (!entry?.source) return undefined;
    if (!Number.isSafeInteger(id) || id < 0) throw Error('Invalid config ID.');
    const ref = entry.blocks?.[Math.floor(id / 1024)];
    if (!ref) return null;
    const directory = await this.object(ref);
    if (directory.version !== 1 || directory.revision !== revision || directory.page !== page || !directory.records) throw Error('Record directory snapshot mismatch.');
    const record = directory.records[id];
    if (!record) return null;
    const [offset, length, hash] = record, source = entry.source;
    if (!Number.isSafeInteger(source.bytes) || source.bytes < 1 || !/^config\/dump\.[a-z]+$/.test(source.path) || ![offset,length].every(Number.isSafeInteger) || offset < 0 || length < 1 || length > 8 * 1024 * 1024 || offset + length > source.bytes || !HASH.test(hash)) throw Error('Invalid config byte range.');
    const end = offset + length - 1;
    const response = await this.fetcher(`https://raw.githubusercontent.com/Joshua-F/rs3-dumps/${revision}/${source.path}`, {headers:{Range:`bytes=${offset}-${end}`},cache:'no-store'});
    // GitHub does not expose Content-Range to cross-origin browser scripts.
    // The exact byte length and per-record SHA-256 still verify the response.
    const range = response.headers.get('Content-Range');
    if (response.status !== 206 || range && range !== `bytes ${offset}-${end}/${source.bytes}`) {
      await response.body?.cancel().catch(()=>{});
      throw Error('The config source did not return the requested byte range.');
    }
    const bytes = await bounded(response, length);
    if (bytes.length !== length) throw Error('Truncated config record.');
    await verified(bytes, hash);
    return new TextDecoder('utf-8', {fatal:true}).decode(bytes);
  }
}
