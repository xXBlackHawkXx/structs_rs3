import {bounded, gunzip, jsonBytes, verified} from './runtime-sources.mjs';
import {ResultCache} from './runtime-cache.mjs';
const SHA = /^[a-f0-9]{40}$/, HASH = /^[a-f0-9]{64}$/;
export const suffixes = {params:'param',achievements:'achievement',dbtables:'dbtable',dbrows:'dbrow',idkits:'idk',invs:'inv',items:'obj',npcs:'npc',structs:'struct',enums:'enum',quests:'quest',varplayerbits:'varbit',scenery:'loc',cursors:'cursor',quickchatcategories:'quickchatcat',quickchatphrases:'quickchatphrase',varplayers:'varp',mapelements:'mel',mapsceneicons:'msi',animationsets:'bas',sequences:'seq',spoteffects:'spot',hitsplats:'hitmark',healthbars:'headbar',models:'model',categories:'category',stats:'stat'};

export function recordFields(record) {
  if (record.kind === 'modified') return record.fields;
  const fields = new Map(), side = record.kind === 'added' ? 'after' : 'before';
  for (const [base, values] of Object.entries(record.fields)) for (const [index, raw] of values.entries()) {
    let field = base, value = raw;
    if (base === 'param' || base === 'val') {
      const comma = raw.indexOf(',');
      if (comma >= 0) { field += '[' + raw.slice(0,comma) + ']'; value = raw.slice(comma + 1); }
    }
    if (!fields.has(field)) fields.set(field, {field,identity:{field:base},before:null,after:null,before_parsed:null,after_parsed:null});
    const entry = fields.get(field);
    (entry[side] ??= []).push(value);
    (entry[side + '_parsed'] ??= []).push(record.parsed_fields?.[base]?.[index] ?? {text:value});
  }
  return [...fields.values()];
}

export function reverseRecord(record) {
  if (record.kind !== 'modified') return {...record,kind:record.kind === 'added' ? 'removed' : 'added'};
  return {...record,before_name:record.after_name,after_name:record.before_name,fields:record.fields.map(field => {
    const next = {...field};
    for (const suffix of ['', '_field', '_references', '_parsed']) {
      next['before' + suffix] = field['after' + suffix]; next['after' + suffix] = field['before' + suffix];
    }
    next.field = next.after_field ?? next.before_field ?? field.field;
    return next;
  })};
}

export function fieldOptions(field) {
  const base = field.identity?.field ?? field.field.split('[',1)[0];
  const options = [{key:base,label:base}];
  const entry = field.identity?.entry;
  if (field.field !== base) options.push({key:field.field,label:field.field});
  if (entry?.type === 'param' && Number.isSafeInteger(entry.id)) options.push({key:'param#' + entry.id,label:`${field.field} (#${entry.id})`});
  return options;
}
export function matchesField(field, key) {
  return !key || fieldOptions(field).some(option => option.key === key) || [field.field,field.before_field,field.after_field].includes(key);
}

export function comparisonPlan(catalogue, before, after) {
  if (!catalogue.snapshots[before] || !catalogue.snapshots[after]) throw Error('Choose two supported snapshots.');
  if (before === after) {
    const pages = new Set(catalogue.reports.filter(r => r.before === before || r.after === before).flatMap(r => Object.keys(r.types)));
    return {before,after,pages:[...pages],path:[],same:true};
  }
  const direct = catalogue.reports.findIndex(r => r.before === before && r.after === after || r.before === after && r.after === before);
  if (direct >= 0) return {before,after,report:catalogue.reports[direct],path:[direct],reverse:catalogue.reports[direct].before !== before,pages:Object.keys(catalogue.reports[direct].types)};
  function path(from, to) {
    const queue = [[from,[]]], seen = new Set([from]);
    for (let at = 0; at < queue.length; at++) {
      const [sha, steps] = queue[at];
      for (const [i, report] of catalogue.reports.entries()) if (report.before === sha && !seen.has(report.after)) {
        const next = [...steps,i];
        if (report.after === to) return next;
        seen.add(report.after); queue.push([report.after,next]);
      }
    }
    return null;
  }
  const steps = path(before,after) ?? path(after,before);
  if (!steps) throw Error('No continuous comparison coverage connects these snapshots.');
  const pages = new Set(steps.flatMap(i => Object.keys(catalogue.reports[i].types)));
  return {before,after,path:steps,pages:[...pages]};
}

export class Changes {
  constructor(base, fetcher = globalThis.fetch.bind(globalThis), workerFactory = () => new Worker(new URL('changes-worker.mjs',import.meta.url),{type:'module'})) {
    this.base = new URL('changes/',base); this.fetcher = fetcher; this.workerFactory = workerFactory;
    this.cache = new ResultCache(); this.serial = 0;
  }
  async catalogue(signal) {
    if (!this.index) this.index = (async () => {
      const response = await this.fetcher(new URL('index.json',this.base), {cache:'no-cache',signal});
      if (response.status === 404) throw Error('Comparison data is not packaged. Run python -m tools.change_index and package the site.');
      const value = jsonBytes(await bounded(response, 16 * 1024 * 1024));
      if (value.version !== 1 || !value.snapshots || !Array.isArray(value.reports) || !value.candidates) throw Error('Invalid comparison catalogue.');
      for (const [sha,snapshot] of Object.entries(value.snapshots)) if (!SHA.test(sha) || snapshot.sha !== sha) throw Error('Invalid comparison snapshot.');
      for (const report of value.reports) {
        if (!value.snapshots[report.before] || !value.snapshots[report.after] || !report.types) throw Error('Invalid comparison endpoints.');
        for (const entry of Object.values(report.types)) if (!Array.isArray(entry.objects) || ['added','removed','modified'].some(kind => !Number.isSafeInteger(entry.summary?.[kind]) || entry.summary[kind] < 0)) throw Error('Invalid comparison summary.');
      }
      return value;
    })().catch(error => { this.index = null; throw error; });
    return this.index;
  }
  async object(ref, signal) {
    if (!ref || !HASH.test(ref.sha256) || ![ref.bytes,ref.rawBytes].every(Number.isSafeInteger) || ref.bytes < 1 || ref.bytes > 16 * 1024 * 1024 || ref.rawBytes < 1 || ref.rawBytes > 128 * 1024 * 1024) throw Error('Comparison object exceeds the supported size or has invalid metadata.');
    signal?.throwIfAborted();
    // ResultCache persists verified content across visits; HTTP cache serves immutable bytes.
    return this.cache.load('changes:object:v1:' + ref.sha256, async () => {
      const compressed = await bounded(await this.fetcher(new URL(ref.sha256 + '.json.gz',this.base),{cache:'force-cache',signal}),ref.bytes);
      if (compressed.length !== ref.bytes) throw Error('Truncated comparison object.');
      await verified(compressed,ref.sha256);
      const raw = await gunzip(compressed,ref.rawBytes);
      if (raw.length !== ref.rawBytes) throw Error('Comparison object size mismatch.');
      return jsonBytes(raw);
    });
  }
  async records(plan, page, signal, progress = () => {}) {
    const catalogue = await this.catalogue(signal);
    signal?.throwIfAborted();
    if (plan.same) return [];
    if (plan.report) {
      const entry = plan.report.types[page];
      if (!entry) throw Error('This config type was not covered by this comparison.');
      const result = [];
      for (const ref of entry.objects) {
        signal?.throwIfAborted();
        const value = await this.object(ref,signal);
        if (value.version !== 1 || value.before !== plan.report.before || value.after !== plan.report.after || value.page !== page || !Array.isArray(value.records)) throw Error('Comparison object endpoint mismatch.');
        result.push(...value.records.map(record => plan.reverse ? reverseRecord(record) : record));
      }
      const counts = {added:0,removed:0,modified:0}, ids = new Set();
      for (const record of result) {
        if (!Number.isSafeInteger(record.id) || record.id < 0 || ids.has(record.id) || !Object.hasOwn(counts,record.kind)) throw Error('Invalid comparison record.');
        ids.add(record.id); counts[record.kind]++;
      }
      for (const kind of Object.keys(counts)) if (counts[kind] !== entry.summary[plan.reverse ? {added:'removed',removed:'added',modified:'modified'}[kind] : kind]) throw Error('Comparison record count mismatch.');
      return result;
    }
    if (plan.path.some(i => !catalogue.reports[i].types[page])) throw Error('This type has a coverage gap between the selected endpoints.');
    const ref = catalogue.candidates[page];
    const expected = i => ['added','removed','modified'].reduce((total,kind)=>total+catalogue.reports[i].types[page].summary[kind],0);
    if (!ref) {
      if (plan.path.some(i => expected(i))) throw Error('The revision-wide candidate index is unavailable for this type.');
      return [];
    }
    const candidates = await this.object(ref,signal);
    if (candidates.version !== 1 || candidates.page !== page || !candidates.edges) throw Error('Candidate index type mismatch.');
    const ids = new Set();
    for (const i of plan.path) {
      const records = candidates.edges[i] ?? [];
      if (!Array.isArray(records) || records.length !== expected(i) || new Set(records).size !== records.length) throw Error('The revision-wide candidate index is incomplete.');
      for (const id of records) {
        if (!Number.isSafeInteger(id) || id < 0) throw Error('Invalid comparison candidate.');
        ids.add(id);
      }
    }
    if (!ids.size) return [];
    if (!suffixes[page]) throw Error('Endpoint comparison is unavailable for this type.');
    return this.cache.load(`changes:endpoints:v1:${plan.before}:${plan.after}:${page}:${ref.sha256}`, () => this.compare({before:catalogue.snapshots[plan.before],after:catalogue.snapshots[plan.after],page,suffix:suffixes[page],ids:[...ids].sort((a,b)=>a-b)},signal,progress));
  }
  compare(input, signal, progress) {
    signal?.throwIfAborted();
    this.worker ??= this.workerFactory();
    const worker = this.worker, id = ++this.serial;
    return new Promise((resolve,reject) => {
      const clean = () => { worker.removeEventListener('message',message);worker.removeEventListener('error',error);signal?.removeEventListener('abort',abort); };
      const message = ({data}) => { if (data.id !== id) return; if (data.progress) { progress(data.progress);return; } clean();data.error ? reject(Error(data.error)) : resolve(data.records); };
      const error = () => { clean();this.dispose();reject(Error('The endpoint comparison worker stopped. Retry the comparison.')); };
      const abort = () => { clean();this.dispose();reject(signal.reason ?? new DOMException('Comparison cancelled','AbortError')); };
      worker.addEventListener('message',message);worker.addEventListener('error',error);signal?.addEventListener('abort',abort,{once:true});
      worker.postMessage({...input,id});
    });
  }
  dispose() { this.worker?.terminate(); this.worker = null; }
}
