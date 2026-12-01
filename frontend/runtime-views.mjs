import {ConfigIndex} from './runtime-configs.mjs';

export class PreparedViews extends ConfigIndex {
  constructor(base, fetcher) {
    super(base, fetcher);
    this.base = new URL('prepared-views/', base);
    this.directories = new Map();
  }
  async entry(revision, page, id) {
    const ref = await this.page(revision, page);
    if (!ref) return undefined;
    const key = revision + '/' + page;
    if (!this.directories.has(key)) this.directories.set(key, this.object(ref).then(value => {
      if (value.version !== 1 || value.revision !== revision || value.page !== page || !Array.isArray(value.blocks)) throw Error('Prepared view directory mismatch.');
      return value.blocks;
    }).catch(error => { this.directories.delete(key); throw error; }));
    const identifier = page.endsWith('_params') ? String(id) : Number(id);
    const blocks = await this.directories.get(key);
    let low = 0, high = blocks.length - 1, selected;
    while (low <= high) {
      const middle = (low + high) >> 1, block = blocks[middle];
      if (identifier < block.first) high = middle - 1;
      else if (identifier > block.last) low = middle + 1;
      else { selected = block; break; }
    }
    if (!selected) return null;
    const value = await this.object(selected.data);
    if (value.version !== 1 || value.revision !== revision || value.page !== page || !value.entries) throw Error('Prepared record snapshot mismatch.');
    return value.entries[id] ?? null;
  }
  async detail(revision, page, id) { const entry = await this.entry(revision, page, id); return entry === undefined ? undefined : entry?.detail ?? null; }
  async related(revision, page, id) { const entry = await this.entry(revision, page, id); return entry === undefined ? undefined : entry?.related ?? {references:[],uses:[],complete:true}; }
  async rows(revision, paging, number) {
    const ref = paging.pages[number];
    if (!ref) throw Error('Missing prepared row page.');
    const value = await this.object(ref);
    if (value.version !== 1 || value.revision !== revision || !Array.isArray(value.rows)) throw Error('Prepared row snapshot mismatch.');
    return value.rows;
  }
  async chunk(revision, page, number) {
    const ref = await this.page(revision, page);
    if (!ref) return undefined;
    // Read only the bounded blocks intersecting this database grid page.
    const directory = await this.object(ref), first = number * 128, last = first + 127;
    const objects = await Promise.all(directory.blocks.filter(b => b.first <= last && b.last >= first).map(b => this.object(b.data)));
    const result = {};
    for (const object of objects) {
      if (object.revision !== revision || object.page !== page) throw Error('Prepared chunk snapshot mismatch.');
      for (const [id, entry] of Object.entries(object.entries)) if (Number(id) >= first && Number(id) <= last) result[id] = entry.detail;
    }
    return result;
  }
}
