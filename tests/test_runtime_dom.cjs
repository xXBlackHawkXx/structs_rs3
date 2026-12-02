const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const root=path.resolve(__dirname,'..');
const frontend=path.resolve(process.env.RS3_TEST_SITE??path.join(root,'frontend'));
let JSDOM;
try{({JSDOM}=require(path.join(root,'.cache/runtime-check/node_modules/jsdom')));}catch{({JSDOM}=require(path.join(root,'.cache/frontend-check/node_modules/jsdom')));}

test('published references and database grids bypass every worker and config collection scan',async()=>{
  const {gzipSync}=require('node:zlib');
  const {sha256,bounded,jsonBytes}=await import(pathToFileURL(path.join(frontend,'runtime-sources.mjs')).href);
  const {ReferenceIndex,publishedReferences}=await import(pathToFileURL(path.join(frontend,'runtime-references.mjs')).href);
  const {ResultCache}=await import(pathToFileURL(path.join(frontend,'runtime-cache.mjs')).href);
  const {ConfigIndex}=await import(pathToFileURL(path.join(frontend,'runtime-configs.mjs')).href);
  const {PreparedViews}=await import(pathToFileURL(path.join(frontend,'runtime-views.mjs')).href);
  const revision='a'.repeat(40),relation={references:Array.from({length:159},(_,id)=>({type:'dbrows',id,text:'row_'+id})),uses:[],complete:true};
  const raw=Buffer.from(JSON.stringify({version:1,revision,page:'structs',entries:{623:relation}})),compressed=gzipSync(raw),hash=await sha256(compressed);
  const catalogue={version:1,snapshots:{[revision]:{structs:{blocks:[{first:623,last:623,data:{sha256:hash,bytes:compressed.length,rawBytes:raw.length}}]}}}};
  const gridRecords={0:{id:0,name:'first',rows:[]}},gridRaw=Buffer.from(JSON.stringify({version:1,revision,page:'dbrows',chunk:0,records:gridRecords})),gridCompressed=gzipSync(gridRaw),gridHash=await sha256(gridCompressed);
  const gridCatalogue={version:1,snapshots:{[revision]:{dbrows:{gridChunks:{0:{sha256:gridHash,bytes:gridCompressed.length,rawBytes:gridRaw.length}}}}}};
  const preparedObjects=new Map(),preparedPages={};
  const object=async value=>{const raw=Buffer.from(JSON.stringify(value)),compressed=gzipSync(raw),hash=await sha256(compressed);preparedObjects.set(hash+'.json.gz',compressed);return{sha256:hash,bytes:compressed.length,rawBytes:raw.length};};
  for(const [page,id] of [['item_params','2dxan'],['items',3],['models',1],['dbtables',88]]){
    const ref=await object({version:1,revision,page,entries:{[id]:{detail:{id,name:String(id),rows:[]}}}});
    preparedPages[page]=await object({version:1,revision,page,blocks:[{first:id,last:id,data:ref}]});
  }
  const preparedCatalogue={version:1,snapshots:{[revision]:preparedPages}};
  const requests=[];let workers=0,countLoads=0;
  const fetcher=async url=>{url=String(url);requests.push(url);if(url.includes('/prepared-views/'))return url.endsWith('index.json')?Response.json(preparedCatalogue):new Response(preparedObjects.get(url.split('/').pop()));const grid=url.includes('/config-index/');assert.ok(grid||url.includes('/reference-index/'));return url.endsWith('index.json')?Response.json(grid?gridCatalogue:catalogue):new Response(grid?gridCompressed:compressed);};
  const dom=new JSDOM('<html><head></head><body><main></main></body></html>',{url:'https://viewer.example/?type=structs&id=623',runScripts:'outside-only'}),w=dom.window;
  try {
    const script=w.document.createElement('script');script.src='https://viewer.example/runtime.js';
    Object.defineProperty(w.document,'currentScript',{value:script});
    w.RS3_RUNTIME=true;w.Worker=class{constructor(){workers++;throw Error('Reference index must not start Python');}};
    w.fetch=async url=>{assert.ok(String(url).endsWith('runtime-counts.json'));return Response.json({version:1,revision,counts:{}});};
    w.importModule=async url=>{
      switch(new URL(url).pathname.split('/').pop()){
        case 'runtime-sources.mjs':return{bounded,jsonBytes,Sources:class{async latest(){const built={commitSha:revision,openRs2:{id:2773},date:'2026-11-23'},newer={commitSha:'b'.repeat(40),openRs2:{id:3000},date:'2026-11-30'};return{latest:newer,snapshots:[newer,built]};}},HistoryPacks:class{}};
        case 'runtime-assets.mjs':return{Sprites:class{},Recordings:class{}};
        case 'runtime-cache.mjs':return{ResultCache:class extends ResultCache{constructor(){super(null);}}};
        case 'runtime-configs.mjs':return{ConfigIndex:class extends ConfigIndex{constructor(base){super(base,fetcher);}}};
        case 'runtime-views.mjs':return{PreparedViews:class extends PreparedViews{constructor(base){super(base,fetcher);}}};
        case 'runtime-references.mjs':return{ReferenceIndex:class extends ReferenceIndex{constructor(base){super(base,fetcher);}},publishedReferences,ReferenceCounts:class{async load(){countLoads++;throw Error('No table scan expected');}}};
        default:throw Error('Unexpected module: '+url);
      }
    };
    w.eval(fs.readFileSync(path.join(frontend,'runtime.js'),'utf8').replace(/\bimport\(/g,'window.importModule('));
    assert.equal((await w.Rs3Runtime.ready).manifest.revision,revision);assert.equal((await w.Rs3Runtime.ready).manifest.cache,2773);
    const container=w.document.querySelector('main'),results=[];
    await w.Rs3Runtime.references('structs',623,container,value=>results.push(value));
    await w.Rs3Runtime.references('structs',623,container,value=>results.push(value));
    assert.equal(results.length,2);assert.deepEqual(JSON.parse(JSON.stringify(results[0])),relation);
    assert.equal(workers,0);assert.equal(countLoads,0);assert.equal(requests.length,2);
    assert.ok([...container.querySelectorAll('[role=status]')].every(node=>node.hidden));
    w.history.replaceState(null,'','?type=dbtables&id=88');
    assert.deepEqual(JSON.parse(JSON.stringify(await w.Rs3Runtime.json('data/dbrows/0.json'))),gridRecords);
    assert.deepEqual(JSON.parse(JSON.stringify(await w.Rs3Runtime.json('data/dbrows/0.json'))),gridRecords);
    assert.equal(workers,0);assert.equal(countLoads,0);assert.equal(requests.length,4);
    for(const [page,id] of [['item_params','2dxan'],['items',3],['models',1],['dbtables',88]]){
      w.history.replaceState(null,'',`?type=${page}&id=${id}`);
      const file=page.endsWith('_params')?'field-'+id:Math.floor(id/128);
      const detail=await w.Rs3Runtime.json(`data/${page}/${file}.json`);assert.equal(detail[id].id,id);
    }
    assert.equal(workers,0);assert.equal(countLoads,0);
    await assert.rejects(()=>w.Rs3Runtime.json('data/npc_params/field_quest.json'),/not built/);
    assert.equal(workers,0);
  } finally { dom.window.close(); }
});

async function open(query,options={}){
  const {rendererHistory}=await import(pathToFileURL(path.join(frontend,'runtime-history.mjs')).href);
  const assets=new Map();
  const dom=new JSDOM(fs.readFileSync(path.join(frontend,'index.html'),'utf8'),{url:'http://localhost/'+query,runScripts:'outside-only',pretendToBeVisual:!!options.AudioContext}),w=dom.window,requests=[];
  if(options.AudioContext)w.AudioContext=options.AudioContext;
  const node=(tag,text,className)=>{const n=w.document.createElement(tag);if(text!==undefined)n.textContent=text;if(className)n.className=className;return n;};
  const manifest={runtime:true,repository:'Joshua-F/rs3-dumps',revision:'a'.repeat(40),date:'2026-11-23',cache:2773,counts:{},chunkSize:128};
  w.fetch=async url=>{requests.push(url);return Response.json(JSON.parse(fs.readFileSync(path.join(frontend,'key_labels.json'),'utf8')));};
  const data={id:623,name:'altar_unlock',display:'',size:1,rows:[{key:'cost',key_name:'cost',raw:'500',type:'int',parsed:[{text:'500'}]}],references:[],referencesPending:true,source:'// 623\n[altar_unlock]\ncost=500'};
  const parameter={id:0,name:'stabattack',display:'',rows:[{key:'type',raw:'int',parsed:[{text:'int'}]},{key:'default',raw:'0',parsed:[{text:'0'}]}],references:[],referencesPending:true,source:'// 0\n[stabattack]\ntype=int\ndefault=0'};
  const canvasRenders=[],downloads=[],revoked=[],spriteRequests=[],historyRequests=[],spriteReferenceRequests=[],assetReferenceRequests=[];let spriteLoads=0;
  if(options.observers)w.IntersectionObserver=class{
    constructor(callback,settings){this.callback=callback;this.settings=settings;this.targets=new Set();options.observers.push(this);}
    observe(target){this.targets.add(target);}unobserve(target){this.targets.delete(target);}disconnect(){this.targets.clear();}
  };
  w.importSpriteAssets=()=>import(pathToFileURL(path.join(frontend,'runtime-assets.mjs')).href);
  w.importReferences=()=>import(pathToFileURL(path.join(frontend,'runtime-references.mjs')).href);
  if(options.spriteBytes){
    w.ImageData=class{constructor(data,width,height){this.data=data;this.width=width;this.height=height;}};
    w.HTMLCanvasElement.prototype.getContext=function(){return{putImageData:(data,x,y)=>canvasRenders.push({width:this.width,height:this.height,data,x,y})};};
    w.HTMLCanvasElement.prototype.toBlob=function(callback){callback(new w.Blob(['sprite']));};
    w.HTMLAnchorElement.prototype.click=function(){downloads.push({url:this.href,filename:this.download});};
    let serial=0;w.URL.createObjectURL=()=>`blob:sprite-${++serial}`;w.URL.revokeObjectURL=url=>revoked.push(url);
  }
  let updateReferences;
  w.Rs3Runtime={node,status(){},asset(key,produce){if(!assets.has(key))assets.set(key,Promise.resolve().then(produce));return assets.get(key);},errorBox(container,error){container.append(node('p',error.message));},configTypes:{structs:'struct'},
    async searchIndex(page){return options.searchIndexes?.[page]??[];},
    async *searchRecords(page){yield options.searchRecords?.[page]??[];},
    async count(type){return type==='items'?64254:1;},
    async assetIndex(page){const r=await w.Rs3Runtime.ready;return page==='sprites'?r.sprites.list(manifest.cache):r.recordings.list(manifest.cache);},
    go(value){w.Rs3Media?.dispose();w.history.pushState(null,'',value);return w.Rs3Render();},
    ready:Promise.resolve({manifest,referenceCounts:{async load(revision,page){assert.equal(revision,manifest.revision);assert.equal(page,'sprites');return options.spriteCounts??null;}},sprites:{async list(cache){assert.equal(cache,2773);return options.spriteRows??[{id:'0/0',name:'sprite_zero',width:48,height:48,frames:1}];},async atlas(cache,id){const{groupSpriteAtlases}=await w.importSpriteAssets();return groupSpriteAtlases(options.spriteRows??[]).find(row=>row.members?.some(member=>member.id===id))??null;},async source(cache,identity){spriteLoads++;spriteRequests.push({cache,identity});const bytes=options.spriteSources?.[cache+'/'+identity]??options.spriteBytes;assert.ok(bytes);return{bytes};},async history(cache,identity){historyRequests.push({cache,identity});return options.spriteHistoryLoader?options.spriteHistoryLoader(cache,identity):options.spriteHistories?.[identity]??options.spriteHistory??{through:'2026-11-23',events:[]};}},recordings:{async list(cache){assert.equal(cache,2773);return[{id:1,name:'sound_1',available:true}];},async manifest(){if(options.audioUnavailable)throw Error('Playback unavailable.');return{name:'recording_1',frames:48000,sampleRate:48000,chunks:[{frames:48000}]};},async history(){return options.audioHistory??{records:[],policy:'Published recording history',gaps:[]};},...options.recordings}}),
    async json(url){requests.push(url);if(url==='data/manifest.json')return manifest;if(options.nativeFieldData&&url===`data/item_params/field-${options.nativeFieldData.id}.json`)return{[options.nativeFieldData.id]:options.nativeFieldData};if(url==='data/structs/index.json')return options.referenceRows??[{id:623,name:'altar_unlock',size:1,refs:2}];if(url==='data/structs/4.json')return{'623':data};if(url==='data/params/0.json')return{'0':parameter};throw Error('Unexpected data request: '+url);},
    async rowPage(paging,number){requests.push('row-page/'+number);return options.rowPages[number];},
    async historyInto(page,id,container,render){const revision={sha:'a'.repeat(40),date:'2026-11-23',revision:951};const result=rendererHistory({events:[{revision,first:!!options.firstObserved,before:options.firstObserved?null:'// 623\n[altar_unlock]\nname=\"Old shared name\"\ncost=0\n',after:'// 623\n[altar_unlock]\nname=\"New shared name\"\ncost=500\n'}],revisions:[revision],from:'2026-11-17',through:'2026-11-23'},page,'Published history');await render(result.entry,result.info,container);},
    references(page,id,container,render){const target=node('div');container.append(target);updateReferences=result=>render(result,target);updateReferences({references:options.nativeFieldReferences??[{type:'structs',id:12,text:'example'},{type:'params',id:23,text:'levelrequire'}],uses:[],complete:true});},
    async historicalIds(){return[623,624];},
    async spriteReferenceCounts(){if(!options.spriteCounts)throw Error('Sprite references are unavailable for this snapshot.');return options.spriteCounts;},
    async assetReferenceCounts(page){const result=page==='sprites'?options.spriteCounts:options.assetCounts?.[page];if(!result)throw Error('Asset references are unavailable for this snapshot.');return result;},
    async assetReferences(page,identities,container,render){assetReferenceRequests.push({page,identities});const target=node('div');container.append(target);render({references:options.audioReferences??[],complete:true},target);},
    async spriteReferences(identities,container,render){spriteReferenceRequests.push(identities);const target=node('div');container.append(target);render({references:options.spriteReferences??[],complete:true},target);},
  };
  let media=fs.readFileSync(path.join(frontend,'runtime-media.js'),'utf8');
  media=media.replace("import('./runtime-assets.mjs')",'window.importSpriteAssets()');
  media=media.replace("import('./runtime-references.mjs')",'window.importReferences()');
  w.eval(media);
  w.importSearch=()=>import(pathToFileURL(path.join(frontend,'search.mjs')).href);
  w.importChanges=async()=>{const {renderChanges}=await import(pathToFileURL(path.join(frontend,'changes.mjs')).href);return{renderChanges:context=>renderChanges({...context,data:options.changes})};};
  await w.eval(fs.readFileSync(path.join(frontend,'structs.js'),'utf8').replace("import('./search.mjs')",'window.importSearch()').replace("import('./changes.mjs')",'window.importChanges()'));
  return{dom,requests,updateReferences,canvasRenders,downloads,revoked,spriteRequests,historyRequests,spriteReferenceRequests,assetReferenceRequests,spriteLoads:()=>spriteLoads};
}

test('Changes route uses retained snapshots without loading the live manifest or current definitions',async()=>{
  const before='b'.repeat(40),after='c'.repeat(40);
  const snapshots={[before]:{sha:before,title:'2026-11-17-rev951'},[after]:{sha:after,title:'2026-11-23-rev951'}};
  const catalogue={version:1,snapshots,reports:[{before,after,types:{items:{summary:{added:0,removed:0,modified:1}}}}],candidates:{}};
  const record={id:231,kind:'modified',before_name:'snape_grass',after_name:'snape_grass',fields:[{field:'param[levelrequire]',identity:{field:'param',entry:{type:'param',id:23}},before:['80'],after:['34'],before_parsed:[{text:'80'}],after_parsed:[{text:'34'}]}]};
  const changes={catalogue:async()=>catalogue,records:async()=>[record],dispose(){}};
  const {dom,requests}=await open('?type=changes',{changes});
  try{
    const d=dom.window.document;
    for(let i=0;i<100&&!d.querySelector('.changes-record');i++)await new Promise(r=>setTimeout(r,10));
    assert.equal(d.querySelector('h1').textContent,'Changes');assert.equal(d.querySelector('nav a[aria-current=page]').textContent,'Changes');
    assert.equal(requests.includes('data/manifest.json'),false);
    assert.equal(d.getElementById('changes-from').value,before);assert.equal(d.getElementById('changes-to').value,after);
    assert.equal(d.getElementById('changes-retained'),null);
    assert.equal(d.getElementById('changes-from').selectedOptions[0].textContent,'2026-11-17-rev951');
    assert.equal(d.getElementById('changes-to').selectedOptions[0].textContent,'2026-11-23-rev951');
    const detail=d.querySelector('.changes-record');detail.open=true;detail.dispatchEvent(new dom.window.Event('toggle'));
    assert.equal(detail.querySelector('del').textContent,'80');assert.equal(detail.querySelector('ins').textContent,'34');
    const parsed=d.querySelector('input[name=changes-format][value=parsed]');parsed.checked=true;parsed.dispatchEvent(new dom.window.Event('change'));
    assert.match(detail.querySelector('.history-table').textContent,/Required level/);
    assert.match(detail.querySelector('a[href$="#history"]').href,/type=items&id=231#history/);
  }finally{dom.window.close();}
});

test('global search route uses all current config and asset types and keeps record navigation',async()=>{
  const searchIndexes=Object.fromEntries(['items','npcs','structs','enums','params','sprites','sounds','music','jingles'].map(type=>[type,[{id:623,name:'sword_'+type}]]));
  const {dom}=await open('?type=search&q=sword',{searchIndexes});
  try{
    const d=dom.window.document;
    assert.equal(d.querySelector('h1').textContent,'Global search');
    for(const type of Object.keys(searchIndexes)){
      const section=d.querySelector(`[data-search-type="${type}"]`);
      assert.match(section.querySelector('h2').textContent,/\(1\)/);
      assert.equal(new URL(section.querySelector('a').href).searchParams.get('type'),type);
    }
    assert.match(d.querySelector('[role=status]').textContent,/9 results/);
    assert.ok(d.querySelector('nav form[role=search]'));
    await dom.window.Rs3Runtime.go('index.html?type=structs&id=623');
    assert.match(d.querySelector('h1').textContent,/altar_unlock/);
    await dom.window.Rs3Runtime.go('index.html?type=search&q=sword');
    assert.equal(d.querySelector('h1').textContent,'Global search');
    assert.equal(d.querySelectorAll('nav form[role=search]').length,1);
  }finally{dom.window.close();}
});

for(const [query,expected,options] of [
  ['?type=sprites&id=0/0','SPRITES #0/0: sprite_zero',{spriteBytes:spriteBytes([[1,2,3]])}],
  ['?type=sprites&id=0','SPRITES #0: sprite_zero',{spriteBytes:spriteBytes([[1,2,3]])}],
  ...['sounds','music','jingles'].flatMap(type=>[
    [`?type=${type}&id=1`,`${type.toUpperCase()} #1: sound_1`,{}],
    [`?type=${type}&id=1`,`${type.toUpperCase()} #1: sound_1`,{audioUnavailable:true}],
  ]),
])test('asset detail heading includes type, ID and name: '+query+(options.audioUnavailable?' (playback unavailable)':''),async()=>{
  const {dom}=await open(query,options);
  try{
    const d=dom.window.document;
    assert.equal(d.querySelector('h1').textContent,expected);
    assert.equal(d.title,`${expected} · RS3 cache configs`);
    assert.equal(d.querySelectorAll('h1').length,1);
  }finally{dom.window.Rs3Media.dispose();dom.window.close();}
});

function audioFixture(){
  const contexts=[],loads=[],manifest={name:'Test recording',frames:24000,sampleRate:1000,chunks:[{frames:8000},{frames:8000},{frames:8000}]};
  class AudioContext{
    constructor(){this.currentTime=0;this.sources=[];this.destination={};contexts.push(this);}
    async resume(){}async close(){this.closed=true;}
    createGain(){return this.gain={gain:{value:1},connect(){}};}
    async decodeAudioData(){return{duration:8};}
    createBufferSource(){
      const source={connect(target){this.target=target;},disconnect(){},start(...args){this.started=args;},stop(){this.stopped=true;}};
      this.sources.push(source);return source;
    }
  }
  return{contexts,loads,manifest,AudioContext,recordings:{async manifest(){return manifest;},async chunk(manifest,index,signal){loads.push({index,signal});return new Uint8Array([index]);}}};
}

for(const type of ['sounds','music','jingles'])test(type+' player pauses, skips across chunks, seeks and adjusts volume',async()=>{
  const fixture=audioFixture(),{dom}=await open('?type='+type+'&id=1',fixture);
  try{
    const w=dom.window,player=w.document.querySelector('.audio-player'),[play,back,forward]=player.querySelectorAll('button'),seek=player.querySelector('[aria-label="Playback position"]'),volume=player.querySelector('[aria-label="Volume"]');
    assert.equal(fixture.contexts.length,0,'Opening a page must not start audio');
    assert.equal(seek.max,'24');assert.equal(back.disabled,true);
    volume.value='0.35';volume.oninput();await play.onclick();
    const context=fixture.contexts[0];assert.equal(context.gain.gain.value,0.35);
    assert.equal(play.textContent,'Pause');assert.deepEqual(fixture.loads.map(load=>load.index),[0,1]);
    assert.equal(context.sources[0].target,context.gain);
    context.currentTime=6.03;await play.onclick();
    assert.equal(play.textContent,'Play');assert.equal(Number(seek.value),6);
    assert.ok(context.sources.every(source=>source.stopped));context.currentTime=100;
    await forward.onclick();assert.equal(Number(seek.value),11);assert.equal(play.textContent,'Play');
    await back.onclick();assert.equal(Number(seek.value),6);
    await play.onclick();assert.equal(context.sources[2].started[1],6,'Resume uses the paused offset');
    const sourceCount=context.sources.length;await forward.onclick();assert.equal(context.sources[sourceCount].started[1],3,'Five-second skip crosses into the second chunk');
    seek.value='20';await seek.oninput();assert.equal(context.sources.at(-1).started[1],4);
    volume.value='0';volume.oninput();assert.equal(context.gain.gain.value,0);assert.equal(volume.getAttribute('aria-valuetext'),'0%');
    await forward.onclick();assert.equal(Number(seek.value),24);assert.equal(play.textContent,'Play');assert.equal(forward.disabled,true);
    await play.onclick();assert.equal(context.sources.at(-2).started[1],0,'Play at the end replays from the beginning');
    await play.onclick();seek.value='1';await seek.oninput();await back.onclick();assert.equal(Number(seek.value),0);
    dom.window.Rs3Media.dispose();assert.equal(context.closed,true);assert.ok(fixture.loads.every(load=>load.signal.aborted));
  }finally{dom.window.Rs3Media.dispose();dom.window.close();}
});

test('audio progress follows each display frame and stops animating when paused, ended or disposed',async()=>{
  const fixture=audioFixture(),{dom}=await open('?type=music&id=1',fixture);
  try{
    const w=dom.window,frames=new Map();let nextFrame=0;
    w.requestAnimationFrame=callback=>{const id=++nextFrame;frames.set(id,callback);return id;};
    w.cancelAnimationFrame=id=>frames.delete(id);
    const player=w.document.querySelector('.audio-player'),play=player.querySelector('button'),seek=player.querySelector('[aria-label="Playback position"]');
    await play.onclick();const context=fixture.contexts[0],start=context.sources[0].started[0];
    for(let frame=1;frame<=6;frame++){
      context.currentTime=start+frame/60;
      const callbacks=[...frames.values()];frames.clear();assert.equal(callbacks.length,1);
      callbacks[0]();assert.ok(Math.abs(Number(seek.value)-frame/60)<1e-9);
    }
    await play.onclick();assert.equal(frames.size,0);
    const paused=seek.value;context.currentTime+=5;assert.equal(seek.value,paused);
    await play.onclick();assert.equal(frames.size,1);
    seek.value=seek.max-1;await seek.oninput();assert.equal(frames.size,1);
    context.currentTime+=2;context.sources.at(-1).onended();
    assert.equal(frames.size,0);assert.equal(seek.value,seek.max);
    await play.onclick();assert.equal(frames.size,1);
    w.Rs3Media.dispose();assert.equal(frames.size,0);
  }finally{dom.window.Rs3Media.dispose();dom.window.close();}
});

test('audio ignores a pending chunk after pause and recovers from load failures',async()=>{
  const fixture=audioFixture();let resolveChunk;
  fixture.recordings.chunk=()=>new Promise(resolve=>{resolveChunk=resolve;});
  const {dom}=await open('?type=music&id=1',{...fixture,recordings:{...fixture.recordings,chunk:(...args)=>fixture.recordings.chunk(...args)}});
  try{
    const player=dom.window.document.querySelector('.audio-player'),play=player.querySelector('button');
    const pending=play.onclick();await new Promise(resolve=>setTimeout(resolve,0));
    assert.equal(player.querySelector('[role=status]'),null);
    await play.onclick();resolveChunk(new Uint8Array([0]));await pending;
    assert.equal(fixture.contexts[0].sources.length,0);assert.equal(play.textContent,'Play');
    fixture.recordings.chunk=async()=>{throw Error('Chunk unavailable');};
    await play.onclick();assert.equal(play.textContent,'Play');assert.match(player.textContent,/Chunk unavailable/);
    fixture.recordings.chunk=async()=>new Uint8Array([0]);await play.onclick();
    assert.equal(play.textContent,'Pause');assert.ok(!player.textContent.includes('Chunk unavailable'));
    const context=fixture.contexts[0];context.currentTime=20;
    // The clock stops at the buffered boundary while the next chunk is loading.
    fixture.recordings.chunk=()=>new Promise(()=>{});
    await new Promise(resolve=>setTimeout(resolve,120));await play.onclick();
    assert.equal(Number(player.querySelector('[aria-label="Playback position"]').value),16);
  }finally{dom.window.Rs3Media.dispose();dom.window.close();}
});

test('audio seek bar reaches fractional durations exactly when playback ends',async()=>{
  const fixture=audioFixture();
  fixture.manifest.frames=2345;fixture.manifest.chunks=[{frames:2345}];
  const {dom}=await open('?type=sounds&id=1',fixture);
  try{
    const player=dom.window.document.querySelector('.audio-player'),play=player.querySelector('button'),seek=player.querySelector('[aria-label="Playback position"]');
    await play.onclick();const context=fixture.contexts[0];
    context.currentTime=2.375;context.sources[0].onended();
    assert.equal(play.textContent,'Play');assert.equal(seek.value,seek.max);
    assert.equal(Number(seek.value),2.345);
    assert.equal(seek.validity.stepMismatch,false,'The duration must be an attainable slider value');
    assert.equal(player.querySelector('[role=status]'),null);
    assert.ok(!player.textContent.includes('Finished.'));
  }finally{dom.window.Rs3Media.dispose();dom.window.close();}
});

test('historical audio has the same player and pauses the current recording',async()=>{
  const fixture=audioFixture(),calls=[];
  fixture.recordings.manifest=async(cache,kind,id)=>{calls.push({cache,kind,id});return fixture.manifest;};
  const event={cacheId:999,date:'2026-01-01',revision:940,path:'music/7.ogg',status:'available',fingerprint:'a',duration:24,name:'Tune',format:'streamed',kind:'first'};
  const {dom}=await open('?type=music&id=1',{...fixture,audioHistory:{gaps:[],records:[{name:'Tune',events:[event]}]}});
  try{
    const w=dom.window,current=w.document.querySelector('.audio-player'),entry=w.document.querySelector('.history-entry');
    await current.querySelector('button').onclick();
    entry.open=true;entry.dispatchEvent(new w.Event('toggle'));
    const historical=entry.querySelector('.audio-player');assert.equal(historical.getAttribute('aria-label'),'Historical recording');
    assert.equal(historical.querySelectorAll('input[type=range]').length,2);
    await historical.querySelector('button').onclick();
    assert.equal(current.querySelector('button').textContent,'Play');assert.ok(fixture.contexts[0].sources.every(source=>source.stopped));
    assert.deepEqual(calls,[{cache:2773,kind:'music',id:1},{cache:999,kind:'music',id:7}]);
    const context=fixture.contexts[1],last=context.sources.at(-1);
    // Finish after the final chunk has been scheduled, then replay.
    context.currentTime=15;await new Promise(resolve=>setTimeout(resolve,120));
    context.currentTime=24.03;context.sources.at(-1).onended();
    assert.equal(historical.querySelector('button').textContent,'Play');assert.equal(historical.querySelector('[aria-label="Playback position"]').value,'24');
    assert.ok(last);await historical.querySelector('button').onclick();assert.equal(historical.querySelector('button').textContent,'Pause');
    w.Rs3Media.dispose();assert.ok(fixture.contexts.every(context=>context.closed));
  }finally{dom.window.Rs3Media.dispose();dom.window.close();}
});

test('native field pages render incoming references instead of an empty reference list',async()=>{
  const {dom}=await open('?type=item_params&id=cost',{nativeFieldData:{id:'cost',name:'cost',rows:[{key:2,key_name:'cost',raw:'5',type:'int',parsed:[{text:'5'}]}],references:[],referencesPending:false},nativeFieldReferences:[{type:'items',id:2,text:'mcannonball'},{type:'items',id:4,text:'ammo_mould'}]});
  try{
    const d=dom.window.document;
    assert.ok([...d.querySelectorAll('h2')].some(heading=>heading.textContent==='References (2)'));
    assert.equal(d.querySelectorAll('.reference-list li').length,2);
    assert.ok(!d.querySelector('main').textContent.includes('No references found'));
    assert.equal(new URL(d.querySelector('.reference-list a').href).searchParams.get('type'),'items');
  }finally{dom.window.close();}
});

test('native field pages fetch only the visible page of uses and reuse already visited pages',async()=>{
  const rows=Array.from({length:501},(_,key)=>({key,key_name:'2dxan',raw:String(key),type:'int',parsed:[{text:String(key)}]}));
  const {dom,requests}=await open('?type=item_params&id=2dxan',{nativeFieldData:{id:'2dxan',name:'2dxan',rows:rows.slice(0,250),references:[],rowPaging:{total:501,size:250,types:['int'],pages:[null,{},{}]}},rowPages:{1:rows.slice(250,500),2:rows.slice(500)}});
  try{
    const d=dom.window.document,table=d.querySelector('main table'),controls=d.querySelector('main .pagination'),[previous,next]=controls.querySelectorAll('button');
    assert.equal(table.tBodies[0].rows.length,250);assert.equal(requests.filter(r=>r.startsWith('row-page')).length,0);
    await next.onclick();assert.match(controls.textContent,/251–500 of 501/);assert.equal(table.tBodies[0].rows[0].cells[0].textContent,'250');
    await previous.onclick();await next.onclick();assert.equal(requests.filter(r=>r==='row-page/1').length,1);
    await next.onclick();assert.equal(table.tBodies[0].rows.length,1);assert.equal(next.disabled,true);assert.match(controls.textContent,/501–501 of 501/);
  }finally{dom.window.close();}
});

test('table headers follow page scrolling, stack nested headings and stop at the end of their table',async()=>{
  const {dom}=await open('?type=structs');
  try{
    const w=dom.window,d=w.document,outer=d.querySelector('main table'),head=outer.tHead;
    let outerTop=-200,innerTop=-15;
    outer.getBoundingClientRect=()=>({top:outerTop,height:800});head.getBoundingClientRect=()=>({height:30});
    const inner=d.createElement('table');inner.createTHead().innerHTML='<tr><th>First</th></tr><tr><th>Second</th></tr>';
    inner.createTBody().insertRow().insertCell().textContent='Value';outer.tBodies[0].rows[0].cells[0].append(inner);
    inner.getBoundingClientRect=()=>({top:innerTop,height:200});inner.tHead.getBoundingClientRect=()=>({height:40});
    const scroll=async()=>{w.dispatchEvent(new w.Event('scroll'));await new Promise(resolve=>setTimeout(resolve,30));};
    await scroll();assert.equal(head.style.transform,'translateY(200px)');assert.equal(inner.tHead.style.transform,'translateY(45px)');
    outerTop=-790;innerTop=-190;await scroll();
    assert.equal(head.style.transform,'translateY(770px)');assert.equal(inner.tHead.style.transform,'translateY(160px)');
    outerTop=100;innerTop=150;await scroll();assert.equal(head.style.transform,'');assert.equal(inner.tHead.style.transform,'');
    assert.equal(outer.querySelectorAll('thead').length,2);assert.equal(inner.tHead.rows.length,2);
  }finally{dom.window.close();}
});

test('sprite pages use sprite terminology in text and accessible labels',async()=>{
  const spriteRows=[{id:'0/0',name:'icons,0',frames:2},{id:'1/0',name:'icons,1',frames:2}];
  for(const query of ['?type=sprites','?type=sprites&id=0/0','?type=sprites&id=0/0&merge=1']){
    const {dom}=await open(query,{spriteRows,spriteBytes:spriteBytes([[1,2,3],[4,5,6]]),
      spriteHistory:{through:'2026-11-23',events:[{revision:{date:'2026-11-01',cache:100},identity:'0/0',flags:16}]}});
    try{
      await spritePreviewsReady(dom);
      const d=dom.window.document;
      const check=()=>{
        assert.doesNotMatch(d.body.textContent,/\b(?:index|indices)\b/i);
        for(const element of d.querySelectorAll('[alt],[title],[aria-label]'))
          for(const attribute of ['alt','title','aria-label'])assert.doesNotMatch(element.getAttribute(attribute)??'',/\b(?:index|indices)\b/i);
      };
      check();
      const view=d.querySelector('[aria-label="Sprite view"],[aria-label="Atlas view"]');
      if(view)for(const option of view.options){view.value=option.value;await view.onchange();await spritePreviewsReady(dom);check();}
    }finally{dom.window.close();}
  }
});

test('sprite pages switch between sprites and a cached sheet without refetching',async()=>{
  const bytes=new Uint8Array([0,0,0,1,0,1,255,0,0,0,255,0,128,2]);
  const {dom,canvasRenders,revoked,spriteLoads}=await open('?type=sprites&id=0/0',{spriteBytes:bytes});
  try{
    const d=dom.window.document,select=d.querySelector('[aria-label="Sprite view"]'),image=d.querySelector('.asset-sprite');
    assert.equal(select.value,'sheet');assert.equal(select.options.length,3);assert.equal(canvasRenders.length,1);
    assert.deepEqual([...select.options].map(option=>option.textContent),['Sheet','Sprite 0','Sprite 1']);
    assert.ok(image.classList.contains('asset-sprite-sheet'));assert.match(image.alt,/all 2 sprites/);
    assert.equal(canvasRenders[0].width,2);assert.equal(canvasRenders[0].height,1);
    select.value='0';await select.onchange();assert.equal(canvasRenders[1].width,1);
    select.value='1';await select.onchange();
    assert.ok(!image.classList.contains('asset-sprite-sheet'));assert.match(image.alt,/sprite 1$/);
    assert.equal(canvasRenders[2].width,1);
    select.value='sheet';await select.onchange();
    assert.equal(canvasRenders.length,3);assert.equal(spriteLoads(),1);
    dom.window.Rs3Media.dispose();assert.equal(revoked.length,4);
  }finally{dom.window.close();}
});

test('sprite pages use the shared references section with icons, links and pagination',async()=>{
  const spriteReferences=Array.from({length:251},(_,id)=>({type:'structs',id,text:`icon_${id}`}));
  const {dom,spriteReferenceRequests}=await open('?type=sprites&id=0/0',{spriteBytes:spriteBytes([[1,2,3]]),spriteReferences});
  try{
    const d=dom.window.document;
    assert.ok([...d.querySelectorAll('h2')].some(heading=>heading.textContent==='References (251)'));
    assert.equal(d.querySelector('.reference-list').children.length,250);
    const ref=d.querySelector('.reference-list a');assert.equal(new URL(ref.href).searchParams.get('type'),'structs');assert.ok(ref.querySelector('.struct-icon'));
    const more=d.querySelector('button[aria-label^="Show more structs references"]');more.click();
    assert.equal(d.querySelector('.reference-list').children.length,251);assert.equal(more.hidden,true);
    assert.deepEqual(spriteReferenceRequests.map(ids=>[...ids]),[['0/0']]);
  }finally{dom.window.Rs3Media.dispose();dom.window.close();}
});

test('individual sprite dimensions describe the image and its offset separately from the canvas',async()=>{
  const spriteBytes=new Uint8Array([2,1,255,10,20,30,0,2,0,2,1,0,1,0,1,0,1,0,1,0,1]);
  const {dom,canvasRenders}=await open('?type=sprites&id=0/0',{spriteBytes});
  try{
    const status=dom.window.document.querySelector('.asset-preview [role=status]');
    assert.match(status.textContent,/1 × 1 · offset 1, 1 · canvas 2 × 2/);
    assert.equal(canvasRenders[0].width,1);assert.equal(canvasRenders[0].height,1);
    assert.equal(canvasRenders[0].x,0);assert.equal(canvasRenders[0].y,0);
    assert.doesNotMatch(status.textContent,/\d+ sprites?\b/);
  }finally{dom.window.Rs3Media.dispose();dom.window.close();}
});

test('sprite listings can merge numbered names into atlases and remember the choice',async()=>{
  const row=(id,name,frames=1)=>({id,name,frames,width:16,height:16});
  const spriteRows=[row('90/0','icons,0',2),row('12/0','icons,2'),row('30/0','icons,10'),row('5/0','plain')];
  const spriteCounts={counts:{90:2,12:1,30:1,5:0},sources:{90:[['cursors',1],['mapelements',2]],12:[['mapelements',2]],30:[['enums',3]]}};
  const {dom,spriteLoads}=await open('?type=sprites',{spriteRows,spriteCounts});
  try{
    let d=dom.window.document,merge=d.querySelector('[aria-label="Merge sprites into atlases"]'),table=d.querySelector('main table');
    assert.equal(merge.checked,false);assert.equal(table.tBodies[0].rows.length,4);
    assert.deepEqual([...table.tHead.rows[0].cells].map(cell=>cell.textContent),['id','name','refs']);
    assert.deepEqual([...table.tBodies[0].rows].map(row=>row.cells[2].textContent),['2','1','1','0']);
    merge.checked=true;await merge.onchange();
    assert.equal(table.tBodies[0].rows.length,2);
    const group=[...table.tBodies[0].rows].find(row=>row.cells[1].textContent==='icons');
    assert.equal(group.cells.length,3);assert.equal(group.cells[2].textContent,'3');
    assert.equal(new URL(group.querySelector('a').href).searchParams.get('merge'),'1');
    const search=d.querySelector('main input[type=search]');search.value='12/0';search.dispatchEvent(new dom.window.Event('input'));
    assert.equal(table.tBodies[0].rows.length,1);assert.equal(table.tBodies[0].rows[0].cells[1].textContent,'icons');
    assert.equal(spriteLoads(),0);
    await dom.window.Rs3Runtime.go('index.html?type=sprites');
    d=dom.window.document;merge=d.querySelector('[aria-label="Merge sprites into atlases"]');table=d.querySelector('main table');
    assert.equal(merge.checked,true);assert.equal(table.tBodies[0].rows.length,2);
    merge.checked=false;await merge.onchange();assert.equal(table.tBodies[0].rows.length,4);
    assert.equal(dom.window.localStorage.getItem('rs3.merge-sprite-atlases'),'0');
  }finally{dom.window.Rs3Media.dispose();dom.window.close();}
});

test('pixel tools inspect source alpha and offsets at every zoom and keep backgrounds out of exports',async()=>{
  const bytes=new Uint8Array([2,1,80,0,1,10,20,30,0,3,0,2,1,0,0,0,2,0,1,0,0,0,1,0,1,0,1,0,1,0,2]);
  const {dom,canvasRenders,downloads,revoked}=await open('?type=sprites&id=0/0',{spriteBytes:bytes});
  try{
    const w=dom.window,d=w.document,preview=d.querySelector('.asset-preview'),image=preview.querySelector('img'),output=preview.querySelector('output');
    const zoom=d.querySelector('[aria-label="Pixel zoom"]'),background=d.querySelector('[aria-label="Background"]'),colour=d.querySelector('[aria-label="Custom sprite background"]');
    const view=d.querySelector('[aria-label="Sprite view"]');
    assert.equal(preview.querySelector('.sprite-pixel-inspector input'),null);
    assert.equal(view.closest('.sprite-tools'),zoom.closest('.sprite-tools'));
    image.getBoundingClientRect=()=>({left:10,top:20,width:60,height:20});
    image.onpointermove({clientX:15,clientY:35});
    assert.match(output.textContent,/Pixel \(0, 1\).*#0A141E50.*RGBA \(10, 20, 30, 80\).*alpha 80\/255/);
    image.onpointermove({clientX:15,clientY:25});assert.match(output.textContent,/alpha 0\/255/);
    zoom.value='8';zoom.onchange();assert.equal(image.style.width,'48px');assert.equal(image.style.maxWidth,'none');
    background.value='light';background.onchange();assert.equal(image.parentElement.dataset.background,'light');
    background.value='custom';background.onchange();colour.value='#123456';colour.oninput();assert.equal(colour.hidden,false);assert.equal(image.parentElement.style.backgroundColor,'rgb(18, 52, 86)');
    const renders=canvasRenders.length;
    await [...preview.querySelectorAll('button')].find(button=>button.textContent==='Export PNG').onclick();
    assert.equal(canvasRenders.length,renders);assert.match(downloads[0].filename,/sprite-0-0-cache-2773-sheet\.png/);
    view.value='0';await view.onchange();
    assert.match(output.textContent,/Pixel \(0, 1\).*alpha 80\/255/);assert.equal(image.style.width,'8px');
    await [...preview.querySelectorAll('button')].find(button=>button.textContent==='Export PNG').onclick();
    const exported=canvasRenders.at(-1);assert.deepEqual([exported.width,exported.height],[3,2]);
    assert.deepEqual(Array.from(exported.data.data.slice(12,16)),[10,20,30,80]);
    assert.deepEqual(Array.from(exported.data.data.slice(0,4)),[0,0,0,0]);assert.match(downloads[1].filename,/frame-0\.png/);
    view.value='sheet';await view.onchange();image.onpointermove({clientX:55,clientY:25});assert.match(output.textContent,/Pixel \(4, 0\)/);
    image.dispatchEvent(new w.KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true,cancelable:true}));assert.match(output.textContent,/Pixel \(5, 0\).*alpha 255\/255/);
    image.onpointermove({clientX:70,clientY:25});assert.match(output.textContent,/outside the preview/);
    zoom.value='fit';zoom.onchange();assert.equal(image.style.width,'');assert.equal(image.style.maxWidth,'100%');
    w.Rs3Media.dispose();assert.ok(downloads.every(download=>revoked.includes(download.url)));
  }finally{dom.window.Rs3Media.dispose();dom.window.close();}
});

test('scaled sheets and merged atlases export native dimensions while preserving the preview',async()=>{
  const width=9000,bytes=new Uint8Array(8+width*3*2);bytes.set([0,0,width>>8,width&255,0,1]);
  for(let x=0;x<width*2;x++)bytes.set([x%256,20,30],6+x*3);
  new DataView(bytes.buffer).setUint16(bytes.length-2,0x8002);
  for(const merge of [false,true]){
    const {dom,canvasRenders,downloads}=await open('?type=sprites&id=0/0&merge='+(merge?'1':'0'),{spriteBytes:bytes,spriteRows:[{id:'0/0',name:'wide,0',frames:2},{id:'1/0',name:'wide,1',frames:2}]});
    try{
      const d=dom.window.document,preview=d.querySelector('.asset-preview'),image=preview.querySelector('img');
      if(!merge){const view=d.querySelector('[aria-label="Sprite view"]');view.value='sheet';await view.onchange();}
      const original=image.src,buttons=[...preview.querySelectorAll('button')];
      assert.equal(buttons.length,1);assert.equal(buttons[0].textContent,'Export PNG');assert.match(preview.querySelector('output').textContent,/Preview pixel/);
      await buttons[0].onclick();const png=canvasRenders.at(-1);
      assert.deepEqual([png.width,png.height],[width,merge?4:2]);assert.equal(image.src,original);assert.match(downloads.at(-1).filename,merge?/-atlas\.png$/:/-sheet\.png$/);
      assert.deepEqual(Array.from(png.data.data.slice(8999*4,9000*4)),[8999%256,20,30,255]);
    }finally{dom.window.Rs3Media.dispose();dom.window.close();}
  }
});

test('empty frames export transparent native canvases and stale exports do not download',async()=>{
  const {dom,canvasRenders,downloads}=await open('?type=sprites&id=0/0',{spriteBytes:spriteBytes([[255,0,255],[10,20,30]])});
  try{
    const w=dom.window,d=w.document,view=d.querySelector('[aria-label="Sprite view"]'),preview=d.querySelector('.asset-preview');
    view.value='0';await view.onchange();const button=[...preview.querySelectorAll('button')].find(button=>button.textContent==='Export PNG');
    assert.equal(preview.querySelector('img').hidden,true);assert.equal(button.disabled,false);await button.onclick();
    assert.deepEqual([canvasRenders.at(-1).width,canvasRenders.at(-1).height],[1,1]);assert.deepEqual(Array.from(canvasRenders.at(-1).data.data),[0,0,0,0]);
    const toBlob=w.HTMLCanvasElement.prototype.toBlob;let finish;
    w.HTMLCanvasElement.prototype.toBlob=callback=>{finish=callback;};
    const pending=button.onclick();w.HTMLCanvasElement.prototype.toBlob=toBlob;
    view.value='1';await view.onchange();finish(new w.Blob(['old export']));await pending;
    assert.equal(downloads.length,1);assert.equal(button.disabled,false);
    w.HTMLCanvasElement.prototype.toBlob=callback=>callback(null);await button.onclick();
    assert.match(preview.textContent,/Could not render sprite PNG/);assert.equal(downloads.length,1);assert.equal(button.disabled,false);
  }finally{dom.window.Rs3Media.dispose();dom.window.close();}
});

test('native export failures never download the reduced preview',async()=>{
  const width=32768,bytes=new Uint8Array(8+width*3*2);bytes.set([0,0,width>>8,width&255,0,1]);
  new DataView(bytes.buffer).setUint16(bytes.length-2,0x8002);
  const {dom,downloads}=await open('?type=sprites&id=0/0',{spriteBytes:bytes});
  try{
    const preview=dom.window.document.querySelector('.asset-preview'),button=preview.querySelector('button');await button.onclick();
    assert.equal(downloads.length,0);assert.match(preview.textContent,/Native sheet 32768 × 2 exceeds the PNG export limit/);assert.equal(button.disabled,false);
  }finally{dom.window.Rs3Media.dispose();dom.window.close();}
});

test('individual sheet and atlas sprites use visible bounds from each historical revision',async()=>{
  const palette=frames=>{
    const u16=value=>[value>>8,value&255];
    return new Uint8Array([...frames.flatMap(frame=>[0,...frame[4]]),255,120,0,...u16(5),...u16(5),1,
      ...[0,1,2,3].flatMap(field=>frames.flatMap(frame=>u16(frame[field]))),...u16(frames.length)]);
  };
  const current=palette([[1,0,3,3,[0,0,0,0,1,0,0,0,0]],[0,2,2,2,[1,1,0,0]],[0,0,1,1,[0]]]);
  const old=palette([[0,1,3,3,[0,0,0,0,1,0,0,0,0]],[2,0,2,2,[0,1,0,1]],[0,0,1,1,[0]]]);
  for(const merge of [false,true]){
    const {dom}=await open('?type=sprites&id=0/0&merge='+(merge?'1':'0'),{
      spriteRows:[{id:'0/0',name:'icons,0',frames:3},{id:'1/0',name:'icons,1',frames:3}],spriteBytes:current,spriteSources:{'100/0/0':old},
      spriteHistory:{through:'2026-11-23',events:[{revision:{date:'2026-11-01',cache:100},identity:'0/0',flags:2}]},
    });
    try{
      await spritePreviewsReady(dom);
      const d=dom.window.document,view=d.querySelector(merge?'[aria-label="Atlas view"]':'[aria-label="Sprite view"]');
      const status=d.querySelector('.asset-preview [role=status]'),history=d.querySelector('.sprite-history-card [role=status]');
      assert.match(status.textContent,merge?/6 sprites/:/3 sprites/);
      for(const [value,currentBounds,oldBounds] of [['0','1 × 1 · offset 2, 1','1 × 1 · offset 1, 2'],['1','2 × 1 · offset 0, 2','1 × 2 · offset 3, 0']]){
        view.value=merge?'0:'+value:value;await view.onchange();await spritePreviewsReady(dom);
        assert.ok(status.textContent.includes(currentBounds));assert.ok(history.textContent.includes(oldBounds));
        assert.doesNotMatch(status.textContent,/\d+ sprites?\b/);assert.doesNotMatch(history.textContent,/\d+ sprites?\b/);
        assert.equal(d.querySelector('.asset-preview img').hidden,false);
      }
      view.value=merge?'0:2':'2';await view.onchange();await spritePreviewsReady(dom);
      assert.match(status.textContent,/Fully transparent/);assert.match(history.textContent,/Fully transparent/);
      assert.equal(d.querySelector('.asset-preview img').hidden,true);assert.equal(d.querySelector('.sprite-history-card img').hidden,true);
      view.value=merge?'atlas':'sheet';await view.onchange();await spritePreviewsReady(dom);
      assert.match(status.textContent,merge?/6 sprites/:/3 sprites/);assert.match(history.textContent,/3 sprites/);
      assert.equal(d.querySelector('.asset-preview img').hidden,false);
    }finally{dom.window.Rs3Media.dispose();dom.window.close();}
  }
});

test('merged atlases show one combined image and provide an on-page history sprite selector',async()=>{
  const spriteRows=[{id:'90/0',name:'icons,0',width:1,height:1,frames:2},{id:'12/0',name:'icons,2',width:1,height:1,frames:1},{id:'30/0',name:'icons,10',width:1,height:1,frames:3}];
  const {dom,spriteRequests,canvasRenders,spriteReferenceRequests}=await open('?type=sprites&id=90/0&merge=1',{
    spriteRows,spriteBytes:spriteBytes([[255,0,0],[0,255,0]]),spriteSources:{'2773/12/0':spriteBytes([[1,2,3]]),'2773/30/0':spriteBytes([[4,5,6],[7,8,9],[10,11,12]])},
  });
  try{
    await spritePreviewsReady(dom);
    let d=dom.window.document;
    assert.equal(d.querySelector('h1').textContent,'SPRITES #90/0: icons');
    assert.equal(d.title,'SPRITES #90/0: icons · RS3 cache configs');
    const view=d.querySelector('[aria-label="Atlas view"]'),preview=d.querySelector('.asset-preview'),image=preview.querySelector('img');
    assert.equal(d.querySelectorAll('.asset-preview').length,1);assert.equal(d.querySelector('.sprite-atlas-card'),null);
    assert.deepEqual(spriteReferenceRequests.map(ids=>[...ids]),[['90/0','12/0','30/0']]);
    assert.ok([...d.querySelectorAll('h2')].some(heading=>heading.textContent==='References (0)'));
    assert.equal(view.value,'atlas');assert.equal(view.options[0].textContent,'Atlas');assert.equal(view.options.length,7);
    assert.ok(image.classList.contains('asset-sprite-atlas'));assert.match(image.alt,/6 sprites/);
    assert.equal(canvasRenders.length,1);assert.equal(canvasRenders[0].width,3);assert.equal(canvasRenders[0].height,2);
    assert.equal(spriteRequests.length,3);
    view.value='1:0';await view.onchange();
    assert.match(image.alt,/Sprite 12\/0, sprite 0/);assert.equal(canvasRenders.length,2);
    assert.deepEqual(Array.from(canvasRenders[1].data.data),[1,2,3,255]);
    view.value='atlas';await view.onchange();assert.equal(canvasRenders.length,2);assert.equal(spriteRequests.length,3);
    const history=d.querySelector('[aria-label="Atlas history sprite"]');assert.equal(history.options.length,3);
    assert.equal(history.value,'12/0'); // Selecting a member in View also selects its history.
    history.value='90/0';await history.onchange();
    const separate=d.querySelector('.sprite-history-controls a');assert.equal(new URL(separate.href).searchParams.get('id'),'90/0');
    assert.equal(d.querySelector('[aria-label="Merge sprites into atlases"]'),null);
    await dom.window.Rs3Runtime.go(separate.href);
    d=dom.window.document;
    assert.equal(d.querySelector('.sprite-atlas'),null);assert.equal(d.querySelector('[aria-label="Sprite view"]').value,'sheet');
    assert.equal(d.querySelector('[aria-label="Merge sprites into atlases"]'),null);
    assert.ok(d.querySelector('main').textContent.includes('Sprite history'));
  }finally{dom.window.Rs3Media.dispose();dom.window.close();}
});

function spriteBytes(pixels){
  const bytes=new Uint8Array(8+pixels.length*3);bytes.set([0,0,0,1,0,1]);
  pixels.forEach((pixel,index)=>bytes.set(pixel,6+index*3));
  new DataView(bytes.buffer).setUint16(bytes.length-2,0x8000|pixels.length);return bytes;
}
async function spritePreviewsReady(dom){
  const deadline=Date.now()+3000;
  while([...dom.window.document.querySelectorAll('[role=status]')].some(node=>/^(Loading sprite|Drawing sheet)/.test(node.textContent))){
    assert.ok(Date.now()<deadline,'Sprite previews did not finish');await new Promise(resolve=>setTimeout(resolve,1));
  }
}

test('atlas history switches member timelines on the same page and reuses historical sprite sources',async()=>{
  const spriteRows=[{id:'90/0',name:'icons,0',width:1,height:1,frames:2},{id:'12/0',name:'icons,1',width:1,height:1,frames:1}];
  const spriteHistories={
    '90/0':{through:'2026-11-23',events:[{revision:{date:'2026-11-01',cache:100},identity:'9/0',flags:2}]},
    '12/0':{through:'2026-11-23',events:[{revision:{date:'2026-11-02',cache:200},identity:'8/0',flags:16}]},
  };
  const {dom,spriteLoads,historyRequests}=await open('?type=sprites&id=90/0&merge=1',{
    spriteRows,spriteHistories,spriteBytes:spriteBytes([[255,0,0],[0,255,0]]),
    spriteSources:{'2773/12/0':spriteBytes([[1,2,3]]),'100/9/0':spriteBytes([[4,5,6],[7,8,9]]),'200/8/0':spriteBytes([[10,11,12]])},
  });
  try{
    const d=dom.window.document,choose=d.querySelector('[aria-label="Atlas history sprite"]'),view=d.querySelector('[aria-label="Atlas view"]');
    await spritePreviewsReady(dom);assert.equal(choose.value,'90/0');assert.equal(spriteLoads(),3);assert.equal(d.querySelectorAll('.sprite-history-card').length,1);
    let entry=d.querySelector('.sprite-history-card');assert.equal(entry.tagName,'ARTICLE');
    assert.match(entry.querySelector('img').alt,/all 2 sprites/);
    view.value='0:1';await view.onchange();await spritePreviewsReady(dom);assert.match(entry.querySelector('img').alt,/sprite 1$/);
    choose.value='12/0';await choose.onchange();
    entry=d.querySelector('.sprite-history-card');assert.match(entry.textContent,/2026-11-02/);await spritePreviewsReady(dom);
    assert.match(entry.textContent,/Sprite 1 is not available/);
    view.value='atlas';await view.onchange();await spritePreviewsReady(dom);
    assert.equal(choose.value,'12/0');assert.match(entry.querySelector('img').alt,/all 1 sprite$/);
    choose.value='90/0';await choose.onchange();entry=d.querySelector('.sprite-history-card');
    await spritePreviewsReady(dom);
    assert.match(entry.querySelector('img').alt,/all 2 sprites/);assert.equal(spriteLoads(),4);
    assert.deepEqual(historyRequests.map(request=>request.identity),['90/0','12/0','90/0']);
    assert.equal(d.querySelectorAll('.sprite-history-card select').length,0);
    assert.equal([...d.querySelectorAll('h2')].filter(node=>node.textContent==='Sprite history').length,1);
    assert.equal(d.querySelector('h1').textContent,'SPRITES #90/0: icons');
  }finally{dom.window.Rs3Media.dispose();dom.window.close();}
});

test('a late atlas history response cannot replace the newly selected sprite timeline',async()=>{
  const spriteRows=[{id:'90/0',name:'icons,0',width:1,height:1,frames:1},{id:'12/0',name:'icons,1',width:1,height:1,frames:1}];
  const timeline=date=>({through:'2026-11-23',events:[{revision:{date,cache:100},identity:'9/0',flags:2}]});
  let release;
  const {dom}=await open('?type=sprites&id=90/0&merge=1',{spriteRows,spriteBytes:spriteBytes([[1,2,3]]),
    spriteHistoryLoader:async(cache,id)=>id==='12/0'?new Promise(resolve=>{release=()=>resolve(timeline('2026-11-02'));}):timeline('2026-11-01'),
  });
  try{
    const d=dom.window.document,choose=d.querySelector('[aria-label="Atlas history sprite"]');choose.value='12/0';const pending=choose.onchange();
    const deadline=Date.now()+3000;while(!release){assert.ok(Date.now()<deadline);await new Promise(resolve=>setTimeout(resolve,1));}
    choose.value='90/0';await choose.onchange();release();await pending;
    assert.equal(choose.value,'90/0');assert.equal(d.querySelectorAll('.sprite-history-card').length,1);
    assert.match(d.querySelector('.sprite-history-card').textContent,/2026-11-01/);assert.ok(!d.querySelector('main').textContent.includes('2026-11-02'));
  }finally{dom.window.Rs3Media.dispose();dom.window.close();}
});

test('sprite history grids show standard badges and omit nonvisual events and source identifiers',async()=>{
  const spriteHistory={through:'2026-11-23',events:[16,1,32,64,3,33,8,4,65].map((flags,i)=>({revision:{date:`2026-01-${String(i+1).padStart(2,'0')}`,cache:100+i},identity:'999/0',flags}))};
  const {dom,spriteRequests}=await open('?type=sprites&id=0/0',{spriteHistory,spriteBytes:spriteBytes([[1,2,3]])});
  try{
    await spritePreviewsReady(dom);
    const cards=[...dom.window.document.querySelectorAll('.sprite-history-card')];
    assert.deepEqual(cards.map(card=>card.querySelector('.history-kind').textContent),['Added','Removed','Modified','Added']);
    assert.deepEqual(cards.map(card=>card.querySelector('time').textContent),['2026-01-08','2026-01-07','2026-01-05','2026-01-01']);
    assert.ok(cards.every(card=>!/Cache #|999\/0|Source changed|Appearance changed|Coverage boundary/.test(card.textContent)));
    assert.deepEqual(spriteRequests.filter(request=>request.cache!==2773).map(request=>request.cache).sort(),[100,104,107]);
    assert.ok(cards.filter(card=>card.querySelector('img')).every(card=>!card.querySelector('img').alt.includes('999/0')));
  }finally{dom.window.Rs3Media.dispose();dom.window.close();}
});

test('sprite history uses only the top-level sprite or sheet selector',async()=>{
  const current=spriteBytes([[255,0,0],[0,255,0]]),old=spriteBytes([[10,20,30],[40,50,60],[70,80,90]]);
  const spriteHistory={through:'2026-11-23',events:[
    {revision:{date:'2026-11-01',cache:100},identity:'9/0',flags:2},
    {revision:{date:'2026-11-10',cache:200},identity:'0/0',flags:8},
    {revision:{date:'2026-11-23',cache:2773},identity:'0/0',flags:2},
  ]};
  const {dom,canvasRenders,spriteLoads,spriteRequests}=await open('?type=sprites&id=0/0',{spriteBytes:current,spriteSources:{'100/9/0':old},spriteHistory});
  try{
    const d=dom.window.document,main=d.querySelector('[aria-label="Sprite view"]'),entries=[...d.querySelectorAll('.sprite-history-card')],older=entries[2];
    await spritePreviewsReady(dom);
    assert.ok(entries.every(entry=>entry.tagName==='ARTICLE'));assert.equal(d.querySelector('.sprite-history-grid').children.length,3);
    assert.equal(spriteLoads(),2);assert.equal(d.querySelectorAll('.sprite-history-grid details').length,0);
    assert.deepEqual(entries.map(entry=>entry.querySelector('time').dateTime),['2026-11-23','2026-11-10','2026-11-01']);
    main.value='1';await main.onchange();await spritePreviewsReady(dom);
    assert.equal(older.querySelector('select'),null);assert.match(older.querySelector('img').alt,/sprite 1$/);
    assert.ok(canvasRenders.some(render=>Array.from(render.data.data).join(',')==='40,50,60,255'));
    assert.deepEqual(spriteRequests,[{cache:2773,identity:'0/0'},{cache:100,identity:'9/0'}]);
    main.value='0';await main.onchange();await spritePreviewsReady(dom);
    assert.match(older.querySelector('img').alt,/sprite 0$/);
    main.value='sheet';await main.onchange();await spritePreviewsReady(dom);
    assert.match(entries[0].querySelector('img').alt,/all 2 sprites/);
    assert.match(older.querySelector('img').alt,/all 3 sprites/);
    assert.equal(d.querySelectorAll('.sprite-history-card select').length,0);
    assert.match(entries[1].textContent,/absent in this revision/);assert.equal(entries[1].querySelector('img'),null);
    assert.equal(spriteLoads(),2);
  }finally{dom.window.Rs3Media.dispose();dom.window.close();}
});

test('sprite history defers offscreen previews and uses the current view when they enter the viewport',async()=>{
  const observers=[],spriteHistory={through:'2026-11-23',events:[{revision:{date:'2026-11-01',cache:100},identity:'8/0',flags:2}]};
  const {dom,spriteLoads}=await open('?type=sprites&id=0/0',{observers,spriteHistory,spriteBytes:spriteBytes([[255,0,0],[0,255,0]])});
  try{
    const d=dom.window.document,main=d.querySelector('[aria-label="Sprite view"]'),card=d.querySelector('.sprite-history-card');
    assert.equal(spriteLoads(),1);assert.equal(card.querySelector('img'),null);assert.equal(observers.length,1);
    main.value='1';await main.onchange();
    observers[0].callback([{target:card,isIntersecting:true}]);
    await new Promise(resolve=>setTimeout(resolve,0));await spritePreviewsReady(dom);
    assert.equal(spriteLoads(),2);assert.match(card.querySelector('img').alt,/sprite 1$/);assert.equal(observers[0].targets.size,0);
    dom.window.Rs3Media.dispose();assert.equal(d.querySelectorAll('.sprite-history-card select').length,0);
  }finally{dom.window.Rs3Media.dispose();dom.window.close();}
});

test('historical exports follow the selected view and preserve that revision’s pixels, offsets and identity',async()=>{
  const old=new Uint8Array([2,1,80,0,1,10,20,30,0,3,0,2,1,0,0,0,2,0,1,0,0,0,1,0,1,0,1,0,1,0,2]);
  const spriteHistory={through:'2026-11-23',events:[{revision:{date:'2026-11-01',cache:100},identity:'8/0',flags:2},{revision:{date:'2026-11-10',cache:200},identity:'0/0',flags:8}]};
  const {dom,downloads,canvasRenders,revoked,spriteLoads}=await open('?type=sprites&id=0/0',{spriteBytes:spriteBytes([[255,0,0],[0,255,0],[0,0,255]]),spriteSources:{'100/8/0':old},spriteHistory});
  try{
    await spritePreviewsReady(dom);
    const w=dom.window,d=w.document,cards=[...d.querySelectorAll('.sprite-history-card')],card=cards[1],view=d.querySelector('[aria-label="Sprite view"]');
    const button=card.querySelector('.sprite-history-exports button');assert.ok(button);assert.equal(cards[0].querySelector('button'),null);
    assert.equal(button.closest('.sprite-history-footer').querySelector('[role=status]'),card.querySelector('[role=status]'));
    assert.equal(card.querySelector('select'),null);await button.onclick();
    assert.equal(downloads.at(-1).filename,'sprite-8-0-cache-100-sheet.png');
    const sheet=canvasRenders.find(render=>render.width===6&&render.height===2);assert.ok(sheet);
    assert.deepEqual(Array.from(sheet.data.data.slice(24,28)),[10,20,30,80]);
    view.value='0';await view.onchange();await spritePreviewsReady(dom);await button.onclick();
    assert.equal(downloads.at(-1).filename,'sprite-8-0-cache-100-frame-0.png');
    const frame=canvasRenders.at(-1);assert.deepEqual([frame.width,frame.height],[3,2]);assert.deepEqual(Array.from(frame.data.data.slice(12,16)),[10,20,30,80]);
    view.value='2';await view.onchange();await spritePreviewsReady(dom);assert.equal(button.disabled,true);assert.match(card.textContent,/Sprite 2 is not available/);
    const count=downloads.length;await button.onclick();assert.equal(downloads.length,count);
    view.value='sheet';await view.onchange();await spritePreviewsReady(dom);assert.equal(button.disabled,false);await button.onclick();
    assert.equal(downloads.at(-1).filename,'sprite-8-0-cache-100-sheet.png');assert.equal(spriteLoads(),2);
    w.Rs3Media.dispose();assert.ok(downloads.every(download=>revoked.includes(download.url)));
  }finally{dom.window.Rs3Media.dispose();dom.window.close();}
});

test('scaled historical sheets offer native PNGs independently of their thumbnail size',async()=>{
  const width=9000,old=new Uint8Array(8+width*3*2);old.set([0,0,width>>8,width&255,0,1]);
  for(let x=0;x<width*2;x++)old.set([10,20,x%256],6+x*3);
  new DataView(old.buffer).setUint16(old.length-2,0x8002);
  const spriteHistory={through:'2026-11-23',events:[{revision:{date:'2026-11-01',cache:100},identity:'9/0',flags:2}]};
  const {dom,canvasRenders,downloads}=await open('?type=sprites&id=0/0',{spriteBytes:spriteBytes([[255,0,0],[0,255,0]]),spriteSources:{'100/9/0':old},spriteHistory});
  try{
    await spritePreviewsReady(dom);const card=dom.window.document.querySelector('.sprite-history-card'),image=card.querySelector('img'),src=image.src;
    const buttons=[...card.querySelectorAll('button')];assert.equal(buttons.length,1);assert.equal(buttons[0].textContent,'Export PNG');
    await buttons[0].onclick();assert.equal(downloads.at(-1).filename,'sprite-9-0-cache-100-sheet.png');
    const png=canvasRenders.at(-1);assert.deepEqual([png.width,png.height],[9000,2]);assert.deepEqual(Array.from(png.data.data.slice(8999*4,9000*4)),[10,20,8999%256,255]);
    assert.equal(image.src,src);
  }finally{dom.window.Rs3Media.dispose();dom.window.close();}
});

test('sprite history reports missing sprites and can still show the older sheet',async()=>{
  const spriteHistory={through:'2026-11-23',events:[{revision:{date:'2026-11-01',cache:100},identity:'8/0',flags:16}]};
  const {dom,spriteLoads}=await open('?type=sprites&id=0/0',{
    spriteBytes:spriteBytes([[255,0,0],[0,255,0],[0,0,255]]),spriteSources:{'100/8/0':spriteBytes([[1,2,3]])},spriteHistory,
  });
  try{
    const d=dom.window.document,main=d.querySelector('[aria-label="Sprite view"]');main.value='2';await main.onchange();
    const entry=d.querySelector('.sprite-history-card');await spritePreviewsReady(dom);
    const image=entry.querySelector('img');
    assert.equal(entry.querySelector('select'),null);assert.equal(image.hidden,true);
    assert.match(entry.textContent,/Sprite 2 is not available in this revision\./);
    main.value='0';await main.onchange();await spritePreviewsReady(dom);assert.equal(image.hidden,false);assert.match(image.alt,/sprite 0$/);
    main.value='sheet';await main.onchange();await spritePreviewsReady(dom);
    assert.equal(image.hidden,false);assert.match(image.alt,/all 1 sprite$/);assert.equal(spriteLoads(),2);
  }finally{dom.window.Rs3Media.dispose();dom.window.close();}
});

test('progressive parameter uses preserve section order and do not duplicate page metadata',async()=>{
  const {dom,updateReferences}=await open('?type=params&id=0');try{
    const d=dom.window.document;
    const uses=[{key:14295,key_name:'stabattack',raw:'52',type:'int',parsedKey:{type:'npcs',id:14295,text:'mah5_wave_barrows_akrisae'},parsed:[{text:'52'}]}];
    for(let i=0;i<24;i++){
      updateReferences({references:[{type:'npcs',id:14295,text:'mah5_wave_barrows_akrisae'}],uses,complete:i===23});
      const metadata=d.querySelector('main > .table-metadata');
      assert.equal(metadata.querySelectorAll('[data-column=key_name]').length,1);
      assert.equal(metadata.querySelectorAll('[data-column=type]').length,1);
      assert.equal(metadata.querySelectorAll('[data-column=default]').length,1);
      assert.equal(metadata.children.length,3);
      assert.deepEqual([...d.querySelectorAll('main h2')].map(n=>n.textContent),['Parameter uses (1)','History (1)','References (1)']);
      assert.equal(d.querySelector('main').lastElementChild.querySelector('summary').textContent,'Source config');
      assert.equal(d.querySelectorAll('main table').length,1);
    }
  }finally{dom.window.close();}
});

test('streaming detail uses the original styled references and history without a cache selector',async()=>{
  const{dom,requests}=await open('?type=structs&id=623');try{const d=dom.window.document;assert.match(d.querySelector('h1').textContent,/623/);assert.ok(d.querySelector('main').textContent.includes('500'));assert.ok(d.querySelector('.reference-list .struct-icon'));assert.ok(d.querySelector('.history-format'));assert.ok(d.querySelector('.history-legend'));assert.ok(d.querySelector('main').textContent.includes('Published history'));assert.equal(d.querySelectorAll('select').length,1);assert.ok(!requests.includes('data/cursors/index.json'));assert.ok(d.querySelector('footer').textContent.includes('Latest published cache #2773'));}finally{dom.window.close();}
});

test('historical IDs can be discovered without changing the current cache',async()=>{
  const{dom}=await open('?type=structs');try{const d=dom.window.document,checkbox=d.querySelector('input[type=checkbox]');assert.ok(checkbox);checkbox.checked=true;checkbox.dispatchEvent(new dom.window.Event('change'));await new Promise(resolve=>setTimeout(resolve,0));const removed=[...d.querySelectorAll('main a')].find(a=>a.getAttribute('href')==='index.html?type=structs&id=624');assert.ok(removed);assert.ok(d.querySelector('main').textContent.includes('Absent from latest cache'));checkbox.checked=false;checkbox.dispatchEvent(new dom.window.Event('change'));assert.equal([...d.querySelectorAll('main a')].find(a=>a.getAttribute('href')==='index.html?type=structs&id=624'),undefined);}finally{dom.window.close();}
});

for(const type of ['sprites','sounds','music','jingles'])test('runtime routes '+type+' into its streamed asset list',async()=>{
  const{dom}=await open('?type='+type);try{const d=dom.window.document;assert.notEqual(d.querySelector('h1').textContent,'Could not load cache data');assert.ok(d.querySelector('main table tbody a'));assert.equal(d.querySelector('#config-type').value,type);assert.deepEqual([...d.querySelectorAll('#nav > a')].map(a=>a.textContent),['Changes']);}finally{dom.window.close();}
});

for(const type of ['sounds','music','jingles'])test(type+' history uses config-style badges and differences without cache numbers',async()=>{
  const event={cacheId:999,date:'2026-01-01',revision:940,path:`${type}/1.ogg`,status:'available',fingerprint:'a',duration:2,name:'Tune',format:'streamed'};
  const audioHistory={policy:'History coverage',gaps:[],records:[{name:'Tune',events:[
    {...event,kind:'first'}, {...event,date:'2026-01-02',kind:'observed'},
    {...event,date:'2026-01-03',kind:'changed',fingerprint:'b',duration:3},
    {...event,date:'2026-01-04',kind:'availability',status:'missing'},
    {...event,date:'2026-01-05',kind:'removed'},
  ]}]};
  const {dom}=await open('?type='+type+'&id=1',{audioHistory});
  try{
    const d=dom.window.document,entries=[...d.querySelectorAll('.history-entry')];
    assert.deepEqual(entries.map(entry=>entry.querySelector('.history-kind').textContent),['Removed','Modified','Modified','Added']);
    assert.ok([...d.querySelectorAll('h2')].some(heading=>heading.textContent==='History (4)'));
    assert.ok(entries.every(entry=>!entry.open));assert.ok(entries.every(entry=>!entry.textContent.includes('Cache #')));
    const changed=entries[2];changed.open=true;changed.dispatchEvent(new dom.window.Event('toggle'));
    assert.deepEqual([...changed.querySelectorAll('th')].map(cell=>cell.textContent),['Field','Before','After']);
    assert.match(changed.querySelector('.history-diff-removed').textContent,/2 s/);
    assert.match(changed.querySelector('.history-diff-added').textContent,/3 s/);
    assert.ok(changed.textContent.includes('Audio content changed.'));assert.ok(changed.querySelector('button'));
    assert.ok(!changed.textContent.includes('999'));assert.ok(changed.querySelector('summary time'));
    entries[0].open=true;entries[0].dispatchEvent(new dom.window.Event('toggle'));assert.equal(entries[0].querySelector('button'),null);
  }finally{dom.window.Rs3Media.dispose();dom.window.close();}
});

for(const type of ['sounds','music','jingles'])test(type+' pages show grouped reference links and icons even without playback',async()=>{
  const audioReferences=[{type:'structs',id:42,text:'audio_reward'},{type:'enums',id:7,text:'audio_choices'}];
  const {dom,assetReferenceRequests}=await open('?type='+type+'&id=1',{audioReferences,audioUnavailable:true});
  try{
    const d=dom.window.document;
    assert.deepEqual(assetReferenceRequests.map(r=>({page:r.page,identities:[...r.identities]})),[{page:type,identities:[1]}]);
    assert.ok([...d.querySelectorAll('h2')].some(heading=>heading.textContent==='References (2)'));
    const refs=[...d.querySelectorAll('.reference-list a')];assert.equal(refs.length,2);
    assert.ok(refs.every(ref=>ref.querySelector('.struct-icon')));
    assert.equal(new URL(refs[0].href).searchParams.get('id'),'42');assert.match(refs[0].textContent,/audio_reward/);
    assert.ok(d.querySelector('main').textContent.includes('Playback unavailable.'));
  }finally{dom.window.Rs3Media.dispose();dom.window.close();}
});

for(const type of ['sounds','music','jingles'])test(type+' tables display built reference counts instead of playback availability',async()=>{
  const {dom}=await open('?type='+type,{assetCounts:{[type]:{counts:[0,7]}}});
  try{
    const table=dom.window.document.querySelector('main table');
    assert.deepEqual([...table.tHead.rows[0].cells].map(cell=>cell.textContent),['id','name','refs']);
    assert.equal(table.tBodies[0].rows[0].cells[2].textContent,'7');
    assert.ok(!table.textContent.includes('Available'));
  }finally{dom.window.close();}
});


test('streamed history restores word-level highlighting and Raw/Parsed controls',async()=>{
  const {dom}=await open('?type=structs&id=623');try{
    const d=dom.window.document,entry=d.querySelector('.history-entry');entry.open=true;entry.dispatchEvent(new dom.window.Event('toggle'));
    const removed=[...entry.querySelectorAll('.history-diff-removed')].map(n=>n.textContent).join(' ');
    assert.ok(removed.includes('Old'));assert.ok(!removed.includes('shared'));
    const parsed=d.querySelector('input[name=history-format][value=parsed]');parsed.checked=true;parsed.dispatchEvent(new dom.window.Event('change'));
    assert.ok(entry.querySelector('.history-parsed-value'));assert.ok(entry.querySelector('.history-field-label'));
  }finally{dom.window.close();}
});

test('rerendering a page keeps the application and avoids duplicate navigation or label downloads',async()=>{
  const {dom,requests}=await open('?type=structs&id=623');try{
    const w=dom.window,oldMain=w.document.getElementById('main'),api=w.Rs3Runtime;
    w.history.pushState(null,'','?type=sounds');await w.Rs3Render();
    assert.equal(w.Rs3Runtime,api);assert.equal(oldMain.isConnected,false);
    assert.equal(w.document.querySelectorAll('#config-type').length,1);
    assert.equal(w.document.querySelectorAll('#config-type option[value=sounds]').length,1);
    assert.equal(w.document.querySelectorAll('#nav .asset-navigation').length,0);
    assert.equal(requests.filter(url=>url==='key_labels.json').length,1);
    assert.ok(w.document.querySelector('main table'));
  }finally{dom.window.close();}
});

test('first history appearance uses the Added badge',async()=>{
  const {dom}=await open('?type=structs&id=623',{firstObserved:true});try{
    assert.equal(dom.window.document.querySelector('.history-kind').textContent,'Added');
    assert.ok(!dom.window.document.querySelector('main').textContent.includes('First observed'));
  }finally{dom.window.close();}
});

test('index includes counted assets in the same bullet list and dropdown',async()=>{
  const {dom}=await open('');try{
    await new Promise(resolve=>setTimeout(resolve,0));
    const d=dom.window.document,rows=[...d.querySelectorAll('.categories > li')];
    assert.equal(rows.length,40);
    for(const type of ['sprites','sounds','music','jingles']){
      const link=d.querySelector(`.categories li > a[href="index.html?type=${type}"]`);
      assert.ok(link);assert.match(link.nextElementSibling.textContent,/^[\d,]+$/);
      assert.equal(link.textContent,link.textContent.toLowerCase());
      assert.ok(d.querySelector(`#config-type optgroup[label="Cache assets"] option[value=${type}]`));
    }
    assert.ok(!d.querySelector('main').textContent.includes('Loaded on demand'));
    assert.equal(d.querySelector('.categories a[href="index.html?type=items"]').nextElementSibling.textContent,'64,254');
    assert.deepEqual([...d.querySelectorAll('#nav > a')].map(a=>a.textContent),['Changes']);
    const dropdown=d.querySelector('#config-type');dropdown.value='sounds';dropdown.dispatchEvent(new dom.window.Event('change'));
    await new Promise(resolve=>setTimeout(resolve,0));
    assert.equal(dom.window.location.search,'?type=sounds');
    assert.equal(d.querySelector('#config-type').value,'sounds');
    assert.ok(d.querySelector('main table'));
  }finally{dom.window.close();}
});

test('config tables show reference counts immediately and restore numeric sorting and filtering',async()=>{
  const referenceRows=[{id:1,name:'unused',size:1,refs:0},{id:2,name:'popular',size:1,refs:12},{id:3,name:'used',size:1,refs:2}];
  const {dom}=await open('?type=structs',{referenceRows});try{
    const d=dom.window.document,values=()=>[...d.querySelectorAll('main tbody tr')].map(row=>row.cells[3].textContent);
    assert.deepEqual(values(),['0','12','2']);
    d.querySelector('button[aria-label="Sort by refs"]').click();assert.deepEqual(values(),['0','2','12']);
    const filter=d.querySelector('select[aria-label="Filter records"]');
    assert.equal(filter.querySelector('option[value=referenced]').disabled,false);
    filter.value='referenced';filter.dispatchEvent(new dom.window.Event('change'));
    assert.deepEqual(values(),['2','12']);
  }finally{dom.window.close();}
});

test('missing reference counts remain unavailable rather than becoming zero',async()=>{
  const {dom}=await open('?type=structs',{referenceRows:[{id:1,name:'unknown',size:1,refs:null,refsError:'Summary unavailable'}]});try{
    const d=dom.window.document,cell=d.querySelector('main tbody tr').cells[3];
    assert.equal(cell.textContent,'Unavailable');assert.equal(cell.title,'Summary unavailable');
    assert.equal(d.querySelector('option[value=referenced]').disabled,true);
  }finally{dom.window.close();}
});
