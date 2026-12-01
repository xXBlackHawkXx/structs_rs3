// Snapshot-scoped result caching. Cached pages and reference lookups never need
// to start Python again; storage failure simply falls back to the live worker.
export class ResultCache {
  constructor(storage = globalThis.indexedDB) {
    this.storage = storage;
    this.memory = new Map();
    this.pending = new Map();
  }
  async open() {
    if (!this.storage) return null;
    return this.opening ??= new Promise(resolve => {
      try {
        const request = this.storage.open('rs3-runtime-results-v4', 1);
        request.onupgradeneeded = () => {
          const store = request.result.createObjectStore('results', {keyPath:'key'});
          store.createIndex('used', 'used');
        };
        request.onsuccess = () => { request.result.onversionchange=()=>request.result.close(); resolve(request.result); };
        request.onerror = request.onblocked = () => resolve(null);
      } catch { resolve(null); }
    });
  }
  remember(key, value) {
    this.memory.delete(key); this.memory.set(key, value);
    while (this.memory.size > 80) this.memory.delete(this.memory.keys().next().value);
    return value;
  }
  async get(key) {
    if (this.memory.has(key)) return {found:true, value:this.remember(key,this.memory.get(key))};
    const db = await this.open();
    if (!db) return {found:false};
    return new Promise(resolve => {
      try {
        const request=db.transaction('results').objectStore('results').get(key);
        request.onsuccess=()=>resolve(request.result?{found:true,value:this.remember(key,request.result.value)}:{found:false});
        request.onerror=()=>resolve({found:false});
      } catch { resolve({found:false}); }
    });
  }
  async put(key, value) {
    this.remember(key,value);
    const db=await this.open(); if(!db)return;
    try {
      const tx=db.transaction('results','readwrite'),store=tx.objectStore('results');
      store.put({key,value,used:Date.now()});
      const count=store.count();count.onsuccess=()=>{
        let excess=count.result-320;if(excess<=0)return;
        const cursor=store.index('used').openKeyCursor();cursor.onsuccess=()=>{const row=cursor.result;if(row&&excess-->0){store.delete(row.primaryKey);row.continue();}};
      };
    } catch { /* Browser storage is an optimization, not a prerequisite. */ }
  }
  async load(key, producer) {
    if(this.pending.has(key))return this.pending.get(key);
    const promise=(async()=>{const cached=await this.get(key);if(cached.found)return cached.value;const value=await producer();void this.put(key,value);return value;})();
    this.pending.set(key,promise);
    try{return await promise;}finally{this.pending.delete(key);}
  }
}
