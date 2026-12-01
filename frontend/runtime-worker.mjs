const FILES = {params:'param',achievements:'achievement',dbtables:'dbtable',dbrows:'dbrow',idkits:'idk',invs:'inv',items:'obj',npcs:'npc',structs:'struct',enums:'enum',quests:'quest',varplayerbits:'varbit',scenery:'loc',cursors:'cursor',quickchatcategories:'quickchatcat',quickchatphrases:'quickchatphrase',varplayers:'varp',mapelements:'mel',mapsceneicons:'msi',animationsets:'bas',sequences:'seq',spoteffects:'spot',hitsplats:'hitmark',healthbars:'headbar'};
const OWNERS = {achievement_params:'achievements',idkit_params:'idkits',inv_params:'invs',item_params:'items',npc_params:'npcs',quest_params:'quests',varplayerbit_params:'varplayerbits',scenery_params:'scenery',cursor_params:'cursors'};
const SYMBOLS = {models:'model',categories:'category',stats:'stat'};
let python, session, revision, boot;
let configs;
const namedPages=new Set(),recordLoads=new Map();
const loadingPages=new Map(),loadingSymbols=new Map();
const loaded = new Set();
let lastProgress = 0;
const reportFor = id => (message, extra = {}) => {
  const now = Date.now(); if(extra.received && now-lastProgress<120)return;
  lastProgress=now;postMessage({id, progress: {message, ...extra}});
};
async function initialize(progress) {
  return boot ??= (async () => {
    progress('Loading config parser…');
    const names=['builder/__init__','builder/build','builder/field_types','builder/achievement_values','builder/quickchat_values','builder/extra_configs','browser'];
    const sources=Promise.all(names.map(async name=>{
      const response=await fetch(new URL(`runtime/${name}.py`,location.href));
      if(!response.ok)throw Error('The runtime parser package is missing. Run tools/package_runtime.py.');
      return [name,await response.text()];
    }));
    sources.catch(()=>{});
    const {loadPyodide} = await import('https://cdn.jsdelivr.net/pyodide/v0.27.7/full/pyodide.mjs');
    python = await loadPyodide({indexURL: 'https://cdn.jsdelivr.net/pyodide/v0.27.7/full/'});
    python.FS.mkdirTree('/app/builder');
    for(const [name,source] of await sources)python.FS.writeFile('/app/'+name+'.py',source);
    python.runPython("import sys\nsys.path.insert(0, '/app')\nfrom browser import session");
    session = python.globals.get('session');
  })().catch(e => { boot = null; throw e; });
}
async function streamedText(path, consume, progress) {
  const response = await fetch(`https://raw.githubusercontent.com/Joshua-F/rs3-dumps/${revision}/${path}`, {cache:'force-cache'});
  if (!response.ok || !response.body) throw Error(`Could not load ${path} (HTTP ${response.status}).`);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let tail = '', received = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      tail += value; received += value.length;
      if (tail.length >= 128 * 1024) {
        // Split only immediately before a complete numeric record header.
        const matches = [...tail.matchAll(/^\/\/\s*\d+\r?$/gm)], at = matches.at(-1)?.index;
        if (at > 0) { consume(tail.slice(0, at), false); tail = tail.slice(at); }
      }
      progress(`Loading ${path}…`, {received});
    }
    consume(tail, true);
  } finally { await reader.cancel().catch(() => {}); }
}
async function loadPage(page, progress) {
  if(loaded.has(page))return;
  if(!FILES[page])throw Error(`Unknown config collection: ${page}`);
  if(!loadingPages.has(page))loadingPages.set(page,(async()=>{
    try {
      session.begin_stream(page);
      await streamedText('config/dump.'+FILES[page],(text,final)=>session.ingest(page,text,final),progress);
      loaded.add(page);
    }catch(error){session.discard(page);throw error;}
  })());
  try{return await loadingPages.get(page);}finally{loadingPages.delete(page);}
}
async function configIndex(){
  return configs??=(async()=>{const{ConfigIndex}=await import(new URL('runtime-configs.mjs',location.href));return new ConfigIndex(new URL('.',location.href));})();
}
async function loadNames(page){
  if(loaded.has(page)||namedPages.has(page))return true;
  const rows=await(await configIndex()).index(revision,page);
  if(rows===undefined)return false;
  session.catalogue(page,JSON.stringify(rows.map(({id,name,preview,table})=>({id,name,preview,...(table===undefined?{}:{table})}))));
  namedPages.add(page);return true;
}
async function loadRecord(page,id,progress){
  if(loaded.has(page)||session.has_record(page,Number(id)))return true;
  const key=page+'/'+id;
  if(!recordLoads.has(key))recordLoads.set(key,(async()=>{
    const index=await configIndex();
    const [source]=await Promise.all([index.record(revision,page,Number(id)),loadNames(page)]);
    if(source===undefined)return undefined;
    if(source===null)return false;
    session.ingest_record(page,Number(id),source);return true;
  })());
  try{return await recordLoads.get(key);}finally{recordLoads.delete(key);}
}
async function loadSymbol(kind, progress) {
  if(loaded.has('@'+kind))return;
  if(!loadingSymbols.has(kind))loadingSymbols.set(kind,(async()=>{
    let text='';await streamedText('symbols/'+kind+'.sym',batch=>{text+=batch;},progress);
    session.symbols_text(kind==='varp'?'varplayer':kind,text);loaded.add('@'+kind);
  })());
  try{return await loadingSymbols.get(kind);}finally{loadingSymbols.delete(kind);}
}
async function query(operation, page, identifier, progress) {
  await initialize(progress);
  if (SYMBOLS[page]) {if(!await loadNames(page))await loadSymbol(SYMBOLS[page],progress);}
  else if(operation==='detail'&&!OWNERS[page]){
    const found=await loadRecord(page,identifier,progress);
    if(found===false)return null;
    if(found===undefined)await loadPage(page,progress);
  }else if(operation==='reference-part'&&!OWNERS[page]){
    if(!await loadNames(page))await loadPage(page,progress);
  }else await loadPage(OWNERS[page] ?? page,progress);
  if (operation !== 'count' && (operation !== 'index' || OWNERS[page])) {
    await loadPage('params',progress);
    if (page === 'dbrows') await loadPage('dbtables',progress);
  }
  if (operation === 'reference-part') {
    if (!identifier || !FILES[identifier.source] || !Number.isSafeInteger(Number(identifier.id))) throw Error('Invalid reference request.');
    await loadPage(identifier.source,progress);
    if (identifier.source === 'dbrows') await loadPage('dbtables',progress);
    if (identifier.source === 'scenery' && ['varplayers','varplayerbits'].includes(page)) {
      await loadPage('varplayers',progress); await loadPage('varplayerbits',progress);
    }
  }
  if (operation === 'reference-counts' && !OWNERS[page]) {
    const pages=Object.keys(FILES);let next=0;
    await Promise.all(Array.from({length:4},async()=>{while(next<pages.length)await loadPage(pages[next++],progress);}));
    await loadSymbol('varp',progress);
  }
  for (let attempt = 0; attempt <= Object.keys(FILES).length + 5; attempt++) {
    const argument=operation==='reference-part'?JSON.stringify(identifier):identifier??'';
    const result = JSON.parse(session.query(operation, page, argument));
    if(result.record){await loadRecord(result.record.page,result.record.id,progress);continue;}
    if (result.symbol) {const page=Object.keys(SYMBOLS).find(page=>SYMBOLS[page]===result.symbol);if(!page||!await loadNames(page))await loadSymbol(result.symbol,progress);continue;}
    if (!result.need) return result.data;
    if (loaded.has(result.need)) throw Error('Config dependency did not resolve.');
    if(['params','dbtables'].includes(result.need)||!await loadNames(result.need))await loadPage(result.need,progress);
  }
  throw Error('Could not resolve config dependencies.');
}
async function handle({id, operation, page, identifier, sha}) {
  const progress=reportFor(id);
  try {
    if (operation === 'unpack') {
      await initialize(progress);
      const input = python.toPy(new Uint8Array(identifier));
      python.globals.set('_container', input); input.destroy();
      const result = python.runPython("import bz2\n_raw = bytes(_container)\n_size = int.from_bytes(_raw[5:9], 'big')\n_payload = bz2.decompress(b'BZh1' + _raw[9:])\nassert len(_payload) == _size\n_payload");
      const bytes = result.toJs(); result.destroy(); python.globals.delete('_container');
      postMessage({id, data: bytes}, [bytes.buffer]); return;
    }
    if (!/^[a-f0-9]{40}$/.test(sha)) throw Error('A full immutable cache revision is required.');
    if (revision && revision !== sha) throw Error('This worker is already bound to another cache.');
    revision = sha;
    if(operation==='prepare'){await initialize(progress);postMessage({id,data:true});return;}
    const data = await query(operation, page, identifier,progress);
    postMessage({id, data});
  } catch (error) { postMessage({id, error: error.message}); }
}
// Network reads may overlap; Python calls are synchronous on this worker, so
// foreground navigation can run between streamed batches of a reference scan.
self.onmessage = ({data}) => { void handle(data); };
