// Arbitrary endpoint comparisons are isolated from the current-record worker.
import {bounded, jsonBytes, sha256} from './runtime-sources.mjs';
import {ResultCache} from './runtime-cache.mjs';

const SHA = /^[a-f0-9]{40}$/;
const API = 'https://api.github.com/repos/Joshua-F/rs3-dumps/git/trees/';
const RAW = 'https://raw.githubusercontent.com/Joshua-F/rs3-dumps/';
const hex = bytes => Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, '0')).join('');

export class EndpointSource {
  constructor(fetcher = globalThis.fetch.bind(globalThis), cache = new ResultCache()) {
    this.fetcher = fetcher; this.cache = cache; this.blobs = new Map(); this.pending = new Map(); this.retained = 0;
  }
  async tree(sha) {
    const response = await this.fetcher(API + sha, {cache:'force-cache', signal:AbortSignal.timeout(30000)});
    if (response.status === 403 || response.status === 429) throw Error('GitHub’s public request limit was reached. Retry later or choose another comparison.');
    const tree = jsonBytes(await bounded(response, 16 * 1024 * 1024));
    if (tree.truncated || !Array.isArray(tree.tree)) throw Error('The endpoint file catalogue is incomplete.');
    return tree.tree;
  }
  async catalogue(sha) {
    if (!SHA.test(sha)) throw Error('An exact endpoint commit is required.');
    const files = await this.cache.load('changes:source-catalogue:v2:' + sha, async () => {
      // The recursive repository tree includes tens of thousands of unrelated
      // interface files. Read only the two small directories the engine uses.
      const root = await this.tree(sha);
      const directories = await Promise.all(['config','symbols'].map(async name => {
        const directory = root.find(e => e.type === 'tree' && e.path === name);
        if (!directory) return [];
        if (!SHA.test(directory.sha)) throw Error('Invalid endpoint directory.');
        return (await this.tree(directory.sha)).filter(e => e.type === 'blob' && (name === 'config' ? /^dump\.[a-z0-9]+$/ : /^[a-z0-9_]+\.sym$/).test(e.path)).map(e => ({...e,path:name + '/' + e.path}));
      }));
      return directories.flat().sort((a,b) => a.path.localeCompare(b.path));
    });
    if (!files.some(e => e.path.startsWith('config/'))) throw Error('This endpoint has no published config dumps.');
    if (files.some(e => !SHA.test(e.sha) || !Number.isSafeInteger(e.size) || e.size < 0 || e.size > 256 * 1024 * 1024)) throw Error('Invalid endpoint file metadata.');
    return files;
  }
  async file(sha, entry) {
    if (this.blobs.has(entry.sha)) {
      const bytes = this.blobs.get(entry.sha);
      if (bytes.length !== entry.size) throw Error('Endpoint file size mismatch.');
      this.blobs.delete(entry.sha); this.blobs.set(entry.sha,bytes); return bytes;
    }
    if (!this.pending.has(entry.sha)) this.pending.set(entry.sha,(async () => {
      const key = 'changes:source-blob:v1:' + entry.sha;
      const bytes = entry.size <= 8 * 1024 * 1024 ? await this.cache.load(key,() => this.download(sha,entry)) : await this.download(sha,entry);
      // Keep binary working memory bounded independently of the result cache.
      this.cache.memory.delete(key);
      if (!(bytes instanceof Uint8Array) || bytes.length !== entry.size) throw Error('Endpoint file size mismatch.');
      if (bytes.length <= 8 * 1024 * 1024) {
        while (this.retained + bytes.length > 32 * 1024 * 1024 && this.blobs.size) {
          const oldest = this.blobs.keys().next().value; this.retained -= this.blobs.get(oldest).length; this.blobs.delete(oldest);
        }
        this.blobs.set(entry.sha,bytes); this.retained += bytes.length;
      }
      return bytes;
    })().finally(() => this.pending.delete(entry.sha)));
    return this.pending.get(entry.sha);
  }
  async download(sha, entry) {
    const bytes = await bounded(await this.fetcher(RAW + sha + '/' + entry.path, {cache:'force-cache', signal:AbortSignal.timeout(120000)}), Math.max(1, entry.size));
    if (bytes.length !== entry.size) throw Error(`Truncated endpoint file: ${entry.path}`);
    const prefix = new TextEncoder().encode(`blob ${bytes.length}\0`), blob = new Uint8Array(prefix.length + bytes.length);
    blob.set(prefix); blob.set(bytes, prefix.length);
    if (hex(await crypto.subtle.digest('SHA-1', blob)) !== entry.sha) throw Error(`Endpoint file failed its Git checksum: ${entry.path}`);
    return bytes;
  }
}

// Fetch ahead in a bounded window, then apply inputs in their original order.
// Symbol aliases/ambiguities must resolve identically to the offline CLI.
export async function orderedLoads(items, load, consume, concurrency = 3) {
  const pending = new Map();
  const launch = i => pending.set(i,Promise.resolve().then(() => load(items[i])).then(value => ({value}),error => ({error})));
  for (let i=0; i<Math.min(concurrency,items.length); i++) launch(i);
  try {
    for (let i=0; i<items.length; i++) {
      const result = await pending.get(i); pending.delete(i);
      if (result.error) throw result.error;
      consume(items[i],result.value);
      if (i+concurrency<items.length) launch(i+concurrency);
    }
  } finally { await Promise.all(pending.values()); }
}

export function selectedRecords(bytes, ids) {
  const wanted = new Set(ids.map(String)), text = new TextDecoder('utf-8',{fatal:true}).decode(bytes), chunks = [];
  const headers = /^[^\S\r\n]*\/\/[^\S\r\n]*(\d+(?::\d+)?)[^\S\r\n]*\r?$/gm;
  let previous, match;
  while ((match = headers.exec(text))) {
    if (previous && wanted.has(previous.id)) chunks.push(text.slice(previous.offset,match.index));
    previous = {id:match[1],offset:match.index};
  }
  if (previous && wanted.has(previous.id)) chunks.push(text.slice(previous.offset));
  // Hash verification applies to the complete input before selecting records.
  // Keeping unselected definitions outside Python saves Wasm memory and scans.
  return new TextEncoder().encode(chunks.join(''));
}

const endpointCache = new ResultCache(), source = new EndpointSource(undefined,endpointCache);
let python, comparison, boot, endpoints, prepared, engineVersion;
async function initialize(progress) {
  return boot ??= (async () => {
    progress('Loading endpoint comparison engine…');
    const names = ['history/__init__', 'history/engine', 'history/normalization', 'history/normalization_fields',
      'history/normalization_extra_fields', 'history/asset_names', 'builder/__init__', 'builder/build',
      'builder/field_types', 'builder/achievement_values', 'builder/quickchat_values', 'builder/extra_configs',
      'builder/history', 'builder/history_values', 'changes'];
    const sources = Promise.all(names.map(async name => {
      const response = await fetch(new URL('runtime/' + name + '.py', import.meta.url));
      if (!response.ok) throw Error('The endpoint comparison package is missing. Repackage the site.');
      return [name, await response.text()];
    }));
    sources.catch(() => {});
    const {loadPyodide} = await import('https://cdn.jsdelivr.net/pyodide/v0.27.7/full/pyodide.mjs');
    python = await loadPyodide({indexURL:'https://cdn.jsdelivr.net/pyodide/v0.27.7/full/'});
    python.FS.mkdirTree('/app/history'); python.FS.mkdirTree('/app/builder');
    const texts = await sources;
    engineVersion = await sha256(new TextEncoder().encode(JSON.stringify(texts)));
    for (const [name, text] of texts) python.FS.writeFile('/app/' + name + '.py', text);
    python.runPython("import sys\nsys.path.insert(0, '/app')\nfrom changes import Comparison");
  })().catch(error => { boot = null; throw error; });
}

async function prepare(before, after, catalogues, progress) {
  const key = JSON.stringify([before.sha,before.archive,after.sha,after.archive]);
  if (endpoints === key) return;
  comparison?.destroy(); endpoints = null;
  comparison = python.runPython('Comparison()');
  prepared = {before:catalogues[0],after:catalogues[1]};
  // Keep only symbol/type indexes for the two endpoints. Dump bodies are temporary.
  const results = await Promise.allSettled([['before',before], ['after',after]].map(async ([side,snapshot]) => {
    const files = prepared[side], path = '/app/input-' + side;
    const cacheKey = `changes:reference-index:${engineVersion}:${snapshot.sha}:${snapshot.archive??''}`;
    const cached = await endpointCache.get(cacheKey);
    if (cached.found) {
      try { comparison.restore_index(side,cached.value); progress(`Reusing ${snapshot.title} reference index…`); return; }
      catch { /* A stale or damaged cached index can be rebuilt from verified sources. */ }
    }
    await orderedLoads(files.filter(e => e.path.startsWith('symbols/')), entry => {
      progress(`Loading ${snapshot.title}: ${entry.path}…`); return source.file(snapshot.sha,entry);
    }, (entry,bytes) => {
      python.FS.writeFile(path,bytes);
      try { comparison.symbols(side,entry.path.slice(8,-4),path); }
      finally { python.FS.unlink(path); }
    });
    const cache = /\/caches\/runescape\/(\d+)$/.exec(snapshot.archive ?? '')?.[1];
    if (cache) await orderedLoads([[32,'material'],[90,'fontmetrics']], async ([group,kind]) => {
      progress(`Loading ${snapshot.title}: historical ${kind} names…`);
      const response = await fetch(`https://archive.openrs2.org/caches/runescape/${cache}/archives/67/groups/${group}.dat`, {cache:'force-cache',signal:AbortSignal.timeout(60000)});
      if (response.status === 404) { await response.body?.cancel(); return null; }
      return bounded(response,32 * 1024 * 1024);
    }, ([,kind],bytes) => {
      if (bytes === null) return;
      python.FS.writeFile(path,bytes);
      try { comparison.assets(side, kind, path); }
      finally { python.FS.unlink(path); }
    },2);
    // Match prepare_reference_index in history/generator.py, including types
    // without symbol tables. These headers/types can resolve cross-type fields.
    const missing = files.filter(e => e.path.startsWith('config/') && !comparison.has_names(side,e.path.slice('config/dump.'.length)));
    await orderedLoads(missing, entry => {
      progress(`Indexing ${snapshot.title}: ${entry.path}…`); return source.file(snapshot.sha,entry);
    }, (entry,bytes) => {
      const kind = entry.path.slice('config/dump.'.length);
      if (comparison.has_names(side,kind)) return;
      python.FS.writeFile(path,bytes);
      try { comparison.config(side, kind, path); }
      finally { python.FS.unlink(path); }
    });
    await endpointCache.put(cacheKey,comparison.dump_index(side));
  }));
  const failure = results.find(result => result.status === 'rejected');
  if (failure) throw failure.reason;
  endpoints = key;
}

export async function compareEndpoints({before, after, page, suffix, ids}, progress = () => {}) {
  if (![before?.sha, after?.sha].every(sha => SHA.test(sha)) || !/^[a-z0-9]+$/.test(suffix) || !/^[a-z_]+$/.test(page) || !Array.isArray(ids) || ids.some(id => !Number.isSafeInteger(id) || id < 0)) throw Error('Invalid endpoint comparison.');
  if (!ids.length) return [];
  progress('Reading snapshot catalogues…');
  const [,catalogues] = await Promise.all([initialize(progress),Promise.all([source.catalogue(before.sha),source.catalogue(after.sha)])]);
  await prepare(before, after, catalogues, progress);
  const paths = {};
  try {
    const results = await Promise.allSettled([['before',before],['after',after]].map(async ([side,snapshot]) => {
      const entry = prepared[side].find(e => e.path === 'config/dump.' + suffix);
      paths[side] = '';
      if (!entry) return; // Absence is established by the complete Git tree.
      progress(`Loading ${snapshot.title}: ${entry.path} for ${ids.length.toLocaleString()} candidate records…`);
      paths[side] = '/app/' + side;
      python.FS.writeFile(paths[side], selectedRecords(await source.file(snapshot.sha, entry),ids));
    }));
    const failure = results.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
    progress(`Comparing ${page} endpoint values…`);
    return JSON.parse(comparison.compare(page, suffix, paths.before, paths.after, JSON.stringify(ids)));
  } finally {
    for (const path of Object.values(paths)) if (path && python.FS.analyzePath(path).exists) python.FS.unlink(path);
  }
}

// Requests are serialized: Python and the temporary endpoint files are shared.
if (typeof self !== 'undefined' && typeof self.postMessage === 'function' && !self.document) {
  let queue = Promise.resolve();
  self.onmessage = ({data}) => {
    queue = queue.then(async () => {
      try { const records = await compareEndpoints(data, message => self.postMessage({id:data.id,progress:message})); self.postMessage({id:data.id,records}); }
      catch (error) { self.postMessage({id:data.id,error:error.message}); }
    });
  };
}
