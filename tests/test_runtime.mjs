import test from 'node:test';
import assert from 'node:assert/strict';
import {gzipSync} from 'node:zlib';
import {readFile,writeFile,mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {createRequire} from 'node:module';
import {Sources,HistoryPacks,ARCHIVE,sha256,jsonBytes} from '../frontend/runtime-sources.mjs';
import {Sprites,Recordings,decodeSprite,decodeSpriteFrames,trimSprite,spriteSheet,spriteAtlas,spriteSheetLayout,groupSpriteAtlases,unpackContainer,recordingHistoryChanges,spriteHistoryChanges} from '../frontend/runtime-assets.mjs';
import {workerHarness} from './runtime-worker-harness.mjs';
import {ResultCache} from '../frontend/runtime-cache.mjs';
import {rendererHistory} from '../frontend/runtime-history.mjs';
import {snapshotCount} from '../frontend/runtime-counts.mjs';
import {ReferenceCounts,ReferenceIndex,publishedReferences,applyReferenceCounts,spriteReferences,assetReferences} from '../frontend/runtime-references.mjs';
import {ConfigIndex} from '../frontend/runtime-configs.mjs';
import {buildAssetIndexes} from '../tools/asset_index.mjs';

const json = value => new TextEncoder().encode(JSON.stringify(value));

test('asset publication lag does not roll back or block current config deployment',async()=>{
  const directory=await mkdtemp(new URL('../.cache/asset-publication-',import.meta.url));
  const revision='b'.repeat(40),old='a'.repeat(40),snapshot={commitSha:revision,openRs2:{id:8}};
  const sources={async latest(){return{latest:snapshot,snapshots:[snapshot]};},async publication(){return{sources:{'sprites/rs3/v1/release.json.gz':{sha256:'a'.repeat(64)},'audio/rs3/v1/catalog.json':{sha256:'b'.repeat(64)}}};},async json(){return{version:1,caches:[{cacheId:7,effectsRef:'old',streamsRef:'old',jinglesRef:'old'}]};}};
  const sprites={async release(){return{snapshots:{7:'old'}};},async list(){throw Error('An unavailable sprite cache must not be substituted.');}};
  const recordings={async list(){throw Error('An unavailable audio cache must not be substituted.');}};
  try{
    await writeFile(join(directory,'runtime-counts.json'),JSON.stringify({version:1,revision,counts:{items:42,sprites:1,sounds:2,music:3,jingles:4}}));
    await buildAssetIndexes({revision,metadataDir:directory,sources,sprites,recordings,log:()=>{}});
    const catalogue=JSON.parse(await readFile(join(directory,'config-index/index.json'),'utf8'));
    for(const page of ['sprites','sounds','music','jingles'])assert.match(catalogue.snapshots[revision][page].unavailable,/cache #8/);
    assert.equal(catalogue.snapshots[old],undefined);
    const summary=JSON.parse(await readFile(join(directory,'runtime-counts.json'),'utf8'));
    assert.equal(summary.revision,revision);assert.deepEqual(summary.counts,{items:42});
    const index=new ConfigIndex('https://viewer.example/',async()=>Response.json(catalogue));
    await assert.rejects(()=>index.index(revision,'sprites'),/Sprites have not been published for cache #8/);
  }finally{await rm(directory,{recursive:true,force:true});}
});

test('asset indexes honour the workflow snapshot even when the live catalogue advances mid-build',async()=>{
  const directory=await mkdtemp(new URL('../.cache/asset-publication-',import.meta.url));
  const revision='a'.repeat(40),snapshot={commitSha:revision,openRs2:{id:7}},newer={commitSha:'b'.repeat(40),openRs2:{id:8}},loads=[];
  const sources={async latest(){return{latest:newer,snapshots:[newer,snapshot]};},async publication(){return{sources:{'sprites/rs3/v1/release.json.gz':{sha256:'a'.repeat(64)},'audio/rs3/v1/catalog.json':{sha256:'b'.repeat(64)}}};},async json(){return{version:1,caches:[{cacheId:7,effectsRef:'old',streamsRef:'old',jinglesRef:'old'}]};}};
  const sprites={async release(){return{snapshots:{7:'old'}};},async list(cache){loads.push(cache);return[];}};
  const recordings={async list(cache){loads.push(cache);return[];}};
  try{
    await writeFile(join(directory,'runtime-counts.json'),JSON.stringify({version:1,revision,counts:{items:42}}));
    await buildAssetIndexes({revision,metadataDir:directory,sources,sprites,recordings,log:()=>{}});
    assert.deepEqual(loads,[7,7,7,7]);
    const catalogue=JSON.parse(await readFile(join(directory,'config-index/index.json'),'utf8'));
    assert.deepEqual(Object.keys(catalogue.snapshots),[revision]);
    for(const page of ['sprites','sounds','music','jingles'])assert.equal(catalogue.snapshots[revision][page].records,0);
  }finally{await rm(directory,{recursive:true,force:true});}
});

async function configFixture(revision, text) {
  const assets={},source=new TextEncoder().encode(text),headers=[...text.matchAll(/^\/\/ *(\d+)\r?$/gm)],records={},rows=[];
  for(let i=0;i<headers.length;i++){
    const start=headers[i].index,end=headers[i+1]?.index??text.length,bytes=new TextEncoder().encode(text.slice(start,end)),id=Number(headers[i][1]);
    records[id]=[new TextEncoder().encode(text.slice(0,start)).length,bytes.length,await sha256(bytes)];
    rows.push({id,name:/\[([^\]]+)\]/.exec(text.slice(start,end))[1],size:1,refs:null});
  }
  async function object(value){const raw=json(value),bytes=gzipSync(raw),hash=await sha256(bytes);assets['/config-index/'+hash+'.json.gz']=bytes;return{sha256:hash,bytes:bytes.length,rawBytes:raw.length};}
  const index=await object({version:1,revision,page:'sequences',rows}),blocks={};
  for(const id of Object.keys(records)){const group=Math.floor(Number(id)/1024);blocks[group]??={};blocks[group][id]=records[id];}
  for(const group of Object.keys(blocks))blocks[group]=await object({version:1,revision,page:'sequences',records:blocks[group]});
  const effect=await object({version:1,revision,page:'spoteffects',rows:[{id:9,name:'fire',size:1,refs:null}]});
  assets['/config-index/index.json']=json({version:1,snapshots:{[revision]:{sequences:{index,source:{path:'config/dump.seq',bytes:source.length},blocks},spoteffects:{index:effect}}}});
  return{assets,source,rows,records};
}

test('listing metadata and record ranges avoid full dumps and reject unverified responses',async()=>{
  const revision='a'.repeat(40),text='// 0\n[zero]\ncaption=Café\n// 1025\n[last]\nvalue=7\n',fixture=await configFixture(revision,text),requests=[];
  let ignoreRange=false,corrupt=false;
  const fetcher=async(url,options={})=>{
    url=new URL(url);requests.push({url:String(url),range:options.headers?.Range});
    if(fixture.assets[url.pathname])return new Response(fixture.assets[url.pathname]);
    const [,a,b]=/bytes=(\d+)-(\d+)/.exec(options.headers.Range);const bytes=fixture.source.slice(Number(a),Number(b)+1);
    // GitHub's Content-Range header is not exposed to cross-origin JS.
    return new Response(corrupt?new Uint8Array(bytes.length):bytes,{status:ignoreRange?200:206});
  };
  const config=new ConfigIndex('https://viewer.example/',fetcher);
  assert.deepEqual(await config.index(revision,'sequences'),fixture.rows);
  assert.equal(requests.some(r=>r.url.includes('raw.githubusercontent')),false);
  assert.equal(await config.record(revision,'sequences',0),'// 0\n[zero]\ncaption=Café\n');
  assert.equal(await config.record(revision,'sequences',999),null);
  assert.equal(await config.index('b'.repeat(40),'sequences'),undefined);
  const raw=requests.filter(r=>r.range);assert.equal(raw.length,1);
  assert.equal(raw[0].range,'bytes=0-'+(fixture.records[0][1]-1));
  ignoreRange=true;await assert.rejects(()=>config.record(revision,'sequences',1025),/byte range/);
  ignoreRange=false;corrupt=true;await assert.rejects(()=>config.record(revision,'sequences',1025),/checksum/);
});

test('listing metadata recovers from cached 404s and bounds retries for missing objects',async()=>{
  const revision='a'.repeat(40),fixture=await configFixture(revision,'// 0\n[zero]\nvalue=1\n'),requests=[];
  let missing=false,corrupt=false,cancelled=0;
  const fetcher=async(url,options)=>{
    const path=new URL(url).pathname;
    if(path.endsWith('index.json'))return new Response(fixture.assets[path]);
    requests.push(options.cache);
    if(missing||options.cache==='force-cache')return new Response(new ReadableStream({cancel(){cancelled++;}}),{status:404});
    const bytes=fixture.assets[path];return new Response(corrupt?new Uint8Array(bytes.length):bytes);
  };
  const config=new ConfigIndex('https://viewer.example/',fetcher);
  assert.deepEqual(await config.index(revision,'sequences'),fixture.rows);
  assert.deepEqual(requests,['force-cache','reload']);assert.equal(cancelled,1);
  await config.index(revision,'sequences');assert.equal(requests.length,2);
  missing=true;const unpublished=new ConfigIndex('https://viewer.example/',fetcher);
  await assert.rejects(()=>unpublished.index(revision,'sequences'),/HTTP 404/);
  assert.deepEqual(requests.slice(2),['force-cache','reload']);
  missing=false;assert.deepEqual(await unpublished.index(revision,'sequences'),fixture.rows);
  corrupt=true;await assert.rejects(()=>new ConfigIndex('https://viewer.example/',fetcher).index(revision,'sequences'),/checksum/);
});

test('database grid chunks load only the requested rows and reject mismatched snapshots',async()=>{
  const revision='a'.repeat(40),assets={},requests=[];
  const records={0:{id:0,name:'first',rows:[{key:'col0',raw:'sword,2',parsed:[{type:'items',id:0,text:'sword'},{text:'2'}]}]}};
  const last={256:{id:256,name:'last',rows:[]}};
  const chunks={};
  for(const [chunk,rows] of [[0,records],[2,last]]){
    const raw=json({version:1,revision,page:'dbrows',chunk,records:rows}),compressed=gzipSync(raw),hash=await sha256(compressed);
    assets[hash]=compressed;chunks[chunk]={sha256:hash,bytes:compressed.length,rawBytes:raw.length};
  }
  const catalogue={version:1,snapshots:{[revision]:{dbrows:{gridChunks:chunks}},['b'.repeat(40)]:{dbrows:{}}}};
  const fetcher=async url=>{requests.push(String(url));assert.ok(String(url).startsWith('https://viewer.example/config-index/'));return String(url).endsWith('index.json')?Response.json(catalogue):new Response(assets[new URL(url).pathname.split('/').pop().replace('.json.gz','')]);};
  const index=new ConfigIndex('https://viewer.example/',fetcher);
  assert.deepEqual(await index.databaseChunk(revision,0),records);
  assert.deepEqual(await index.databaseChunk(revision,0),records);
  assert.equal(requests.length,2);
  assert.deepEqual(await index.databaseChunk(revision,2),last);
  assert.equal(requests.length,3);
  assert.deepEqual(await index.databaseChunk(revision,1),{});
  assert.equal(await index.databaseChunk('b'.repeat(40),0),undefined);
  assert.equal(await index.databaseChunk('c'.repeat(40),0),undefined);
  assert.equal(requests.length,3);
  const bad=json({version:1,revision:'b'.repeat(40),page:'dbrows',chunk:0,records}),compressed=gzipSync(bad),hash=await sha256(compressed);
  assets[hash]=compressed;chunks[0]={sha256:hash,bytes:compressed.length,rawBytes:bad.length};
  await assert.rejects(()=>new ConfigIndex('https://viewer.example/',fetcher).databaseChunk(revision,0),/snapshot mismatch/);
});

test('foreground records use ranges and named links while their collection streams in the background',async t=>{
  const revision='a'.repeat(40),text='// 9999\n[padding]\nliteral='+('x'.repeat(2_000_000))+'\n// 1\n[first]\nparam=effect,fire\n// 2\n[second]\nparam=effect,fire\n';
  const {assets,records}=await configFixture(revision,text);
  const worker=await workerHarness({'dump.seq':{text,ranges:true,delay:500},'dump.param':'// 3\n[effect]\ntype=spot\n'},assets);t.after(()=>worker.close());
  await worker.call('prepare',undefined,undefined,revision);
  assert.equal(worker.requests.some(url=>url.includes('raw.githubusercontent.com')),false);
  const first=await worker.call('detail','sequences',1,revision);
  assert.deepEqual(first.rows[0].parsed,[{type:'spoteffects',id:9,text:'fire'}]);
  const firstRead=worker.requestDetails.find(r=>r.url.endsWith('dump.seq'));
  assert.equal(firstRead.range,`bytes=${records[1][0]}-${records[1][0]+records[1][1]-1}`);
  assert.equal(worker.requests.some(url=>url.endsWith('dump.spot')),false);
  const background=worker.call('reference-part','params',{id:3,source:'sequences'},revision);
  while(!worker.requestDetails.some(r=>r.url.endsWith('dump.seq')&&!r.range))await new Promise(resolve=>setTimeout(resolve,1));
  const foreground=worker.call('detail','sequences',2,revision);
  assert.equal(await Promise.race([foreground.then(()=>true),background.then(()=>false)]),true);
  assert.equal((await foreground).name,'second');assert.equal((await background).references.length,2);
  assert.equal(worker.requestDetails.filter(r=>r.url.endsWith('dump.seq')&&r.range).length,2);
});

test('reference counts load one compact table and preserve zero values without per-row scans',async()=>{
  const value={version:1,revision:'a'.repeat(40),page:'items',records:2,counts:[0,0,0,0,0,7]},raw=json(value),compressed=gzipSync(raw),hash=await sha256(compressed),requests=[];
  const catalog={version:1,snapshots:{[value.revision]:{items:{sha256:hash,bytes:compressed.length,rawBytes:raw.length,records:2}}}};
  let corrupt=false;
  const fetcher=async url=>{requests.push(String(url));return String(url).endsWith('index.json')?Response.json(catalog):new Response(corrupt?new Uint8Array(compressed.length):compressed);};
  const counts=new ReferenceCounts('https://viewer.example/',fetcher),summary=await counts.load(value.revision,'items');
  const rows=applyReferenceCounts([{id:0,refs:null},{id:5,refs:null}],summary);
  assert.deepEqual(rows.map(r=>r.refs),[0,7]);
  assert.equal(await counts.load(value.revision,'items'),summary);assert.equal(requests.length,2);
  assert.equal(await counts.load('b'.repeat(40),'items'),null);assert.equal(requests.length,2);
  assert.throws(()=>applyReferenceCounts([{id:0}],summary),/do not match/);
  assert.throws(()=>applyReferenceCounts([{id:0},{id:99}],summary),/omit records/);
  corrupt=true;await assert.rejects(()=>new ReferenceCounts('https://viewer.example/',fetcher).load(value.revision,'items'),/checksum/);
});

test('reference counts revalidate the catalogue and recover when a missing page is published',async()=>{
  const value={version:1,revision:'a'.repeat(40),page:'sprites',records:1,counts:[3],sources:{0:[['cursors',1],['cursors',2],['enums',3]]}};
  const raw=json(value),compressed=gzipSync(raw),hash=await sha256(compressed),catalogueRequests=[];
  let published=false;
  const counts=new ReferenceCounts('https://viewer.example/',async(url,options)=>{
    if(String(url).endsWith('index.json')){
      catalogueRequests.push(options);
      return Response.json({version:1,snapshots:{[value.revision]:published?{sprites:{sha256:hash,bytes:compressed.length,rawBytes:raw.length,records:1}}:{}}});
    }
    return new Response(compressed);
  });
  assert.equal(await counts.load(value.revision,'sprites'),null);
  published=true;
  assert.deepEqual(await counts.load(value.revision,'sprites'),value);
  assert.equal(catalogueRequests.length,2);assert.ok(catalogueRequests.every(options=>options.cache==='no-cache'));
});

test('sprite history keeps visual changes and presence events, excluding source-only changes and moves',()=>{
  const events=[16,1,32,64,3,33,8,4,65,35].map(flags=>({flags}));
  const changes=spriteHistoryChanges(events);
  assert.deepEqual(changes.map(event=>event.flags),[16,3,8,4,35]);
  assert.deepEqual(changes.map(event=>event.kind),['added','modified','removed','added','modified']);
  assert.ok(events.every(event=>event.kind===undefined));
});

test('audio history omits unchanged observations and distinguishes explicit removals from coverage gaps',()=>{
  const event={status:'available',fingerprint:'a',path:'music/1.ogg',name:'Tune',duration:2,format:'streamed'};
  const events=[{...event,kind:'first'},{...event,kind:'observed'},{...event,kind:'unconfirmed',status:'unconfirmed'},
    {...event,kind:'returned'},{...event,kind:'removed'},{...event,kind:'observed'}];
  const changes=recordingHistoryChanges(events);
  assert.deepEqual(changes.map(event=>event.kind),['added','modified','modified','removed','added']);
  assert.equal(changes[1].before,events[1]);assert.equal(events[2].kind,'unconfirmed');
});

test('sprite references resolve names from compact indexes and deduplicate atlas member sources',async()=>{
  const summary={counts:{700:2,701:2,702:0},sources:{700:[['cursors',3],['enums',2]],701:[['cursors',3],['cursors',4]]}},requests=[];
  const index={cursors:[{id:3,name:'use'},{id:4,name:'examine'}],enums:[{id:2,name:'icons'}]};
  const load=async page=>{requests.push(page);return index[page];};
  assert.deepEqual(await spriteReferences(['700/0','701/0','702/0','700/1'],summary,load),[
    {type:'cursors',id:3,text:'use'},{type:'cursors',id:4,text:'examine'},{type:'enums',id:2,text:'icons'},
  ]);
  assert.deepEqual(requests.sort(),['cursors','enums']);requests.length=0;
  assert.deepEqual(await spriteReferences(['702/0','700/1'],summary,load),[]);assert.equal(requests.length,0);
  await assert.rejects(()=>spriteReferences(['700/0'],null,load),/unavailable/);
  await assert.rejects(()=>spriteReferences(['700/0'],{counts:{700:1}},load),/sources are unavailable/);
});

test('audio reference lists resolve their published sources and leave zero-reference recordings empty',async()=>{
  const summary={counts:{6:3,940:0},sources:{6:[['enums',1],['structs',2],['enums',3]]}},requests=[];
  const indexes={enums:[{id:1,name:'music_list'},{id:3,name:'jingle_list'}],structs:[{id:2,name:'reward'}]};
  assert.deepEqual(await assetReferences([6],summary,async page=>{requests.push(page);return indexes[page];}),[
    {type:'enums',id:1,text:'music_list'},{type:'enums',id:3,text:'jingle_list'},{type:'structs',id:2,text:'reward'},
  ]);
  assert.equal(requests.length,2);
  assert.deepEqual(await assetReferences([940],summary,()=>{throw Error('No index needed for zero references');}),[]);
});

test('published references fetch one bounded block and preserve parameter uses without a config scan',async()=>{
  const revision='a'.repeat(40),requests=[],relation={references:[{type:'structs',id:1,text:'reward'}],uses:[{key:1,raw:'sword',parsed:[{type:'items',id:0,text:'sword'}]}],complete:true};
  const value={version:1,revision,page:'params',entries:{'4':relation}},raw=json(value),compressed=gzipSync(raw),hash=await sha256(compressed);
  const catalogue={version:1,snapshots:{[revision]:{params:{blocks:[{first:4,last:4,data:{sha256:hash,bytes:compressed.length,rawBytes:raw.length}}]}}}};
  let corrupt=false;
  const fetcher=async url=>{
    url=String(url);requests.push(url);assert.ok(url.startsWith('https://viewer.example/reference-index/'));
    return url.endsWith('index.json')?Response.json(catalogue):new Response(corrupt?new Uint8Array(compressed.length):compressed);
  };
  const index=new ReferenceIndex('https://viewer.example/',fetcher),cache=new ResultCache(null);
  assert.deepEqual(await publishedReferences(index,cache,revision,'params',4),relation);
  assert.deepEqual(await publishedReferences(index,cache,revision,'params',4),relation);
  assert.equal(requests.length,2);
  assert.deepEqual(await index.load(revision,'params',0),{references:[],uses:[],complete:true});
  assert.equal(requests.length,2);
  assert.equal(await index.load('b'.repeat(40),'params',4),null);
  await assert.rejects(()=>index.load(revision,'params',-1),/reference ID/);
  corrupt=true;await assert.rejects(()=>new ReferenceIndex('https://viewer.example/',fetcher).load(revision,'params',4),/checksum/);
  catalogue.snapshots[revision].params.blocks[0].data={sha256:hash,bytes:compressed.length,rawBytes:raw.length};
  corrupt=false;
  const wrong=json({...value,revision:'b'.repeat(40)}),wrongCompressed=gzipSync(wrong),wrongHash=await sha256(wrongCompressed);
  catalogue.snapshots[revision].params.blocks[0].data={sha256:wrongHash,bytes:wrongCompressed.length,rawBytes:wrong.length};
  const mismatch=new ReferenceIndex('https://viewer.example/',async url=>String(url).endsWith('index.json')?Response.json(catalogue):new Response(wrongCompressed));
  await assert.rejects(()=>mismatch.load(revision,'params',4),/snapshot mismatch/);
});

test('native field reference indexes look up string keys and reject invalid field IDs',async()=>{
  const revision='a'.repeat(40),relation={references:[{type:'items',id:2,text:'mcannonball'}],uses:[],complete:true};
  const raw=json({version:1,revision,page:'item_params',entries:{cost:relation}}),compressed=gzipSync(raw),hash=await sha256(compressed);
  const catalogue={version:1,snapshots:{[revision]:{item_params:{blocks:[{first:'cost',last:'cost',data:{sha256:hash,bytes:compressed.length,rawBytes:raw.length}}]}}}};
  const index=new ReferenceIndex('https://viewer.example/',async url=>String(url).endsWith('index.json')?Response.json(catalogue):new Response(compressed));
  assert.deepEqual(await index.load(revision,'item_params','cost'),relation);
  assert.deepEqual(await index.load(revision,'item_params','2dxan'),{references:[],uses:[],complete:true});
  await assert.rejects(()=>index.load(revision,'item_params','../cost'),/Invalid reference ID/);
});

test('an unpublished reference index can be retried after deployment',async()=>{
  const cache=new ResultCache(null);let available=false,loads=0;
  const relation={references:[],uses:[],complete:true};
  const index={async load(){loads++;return available?relation:null;}};
  await assert.rejects(()=>publishedReferences(index,cache,'a'.repeat(40),'items',0),/no published reference index/);
  available=true;
  assert.deepEqual(await publishedReferences(index,cache,'a'.repeat(40),'items',0),relation);
  assert.equal(loads,2);
});

test('counts use only an exact snapshot summary and validate live fallback results',async()=>{
  const summary={version:1,revision:'a'.repeat(40),counts:{items:64254}};
  assert.equal(await snapshotCount(summary,summary.revision,'items',()=>{throw Error('Should not load a dump');}),64254);
  assert.equal(await snapshotCount(summary,'b'.repeat(40),'items',async()=>64255),64255);
  assert.equal(await snapshotCount(summary,summary.revision,'sprites',async()=>0),0);
  await assert.rejects(()=>snapshotCount(null,summary.revision,'items',async()=>-1),/Invalid collection count/);
});

test('worker counts sparse records and native fields without loading typed dependencies',async t=>{
  const worker=await workerHarness({'dump.obj':'// 3\n[first]\nname=First\nmodel=unloaded_model\nparam=unloaded_param,99\n// 10\n[second]\nname=Second\n'});t.after(()=>worker.close());
  assert.equal(await worker.call('count','items'),2);
  assert.equal(await worker.call('count','item_params'),2);
  assert.deepEqual(worker.requests.filter(url=>url.includes('raw.githubusercontent.com')).map(url=>url.split('/').pop()),['dump.obj']);
});
const sha = 'a'.repeat(40), beforeSha = 'b'.repeat(40);

test('result cache deduplicates requests, persists across reloads and isolates snapshots',async()=>{
  const require=createRequire(import.meta.url),{indexedDB}=require('../.cache/runtime-check/node_modules/fake-indexeddb');
  const first=new ResultCache(indexedDB);let calls=0;
  const produce=async()=>{calls++;await new Promise(r=>setTimeout(r,5));return{references:[{id:623}]};};
  const key=sha+':reference-part:structs:test';
  const [a,b]=await Promise.all([first.load(key,produce),first.load(key,produce)]);
  assert.deepEqual(a,b);assert.equal(calls,1);await first.put(key,a);
  const reopened=new ResultCache(indexedDB);
  assert.deepEqual(await reopened.load(key,()=>{throw Error('A cached reference must not start a worker.');}),a);
  assert.equal((await reopened.get(beforeSha+':reference-part:structs:test')).found,false);
  await assert.rejects(()=>first.load('failed',()=>Promise.reject(Error('retry me'))),/retry me/);
  assert.equal(await first.load('failed',()=>42),42);
  (await first.open()).close();(await reopened.open()).close();
});

test('streamed history adapts to the original renderer without losing repeated or missing fields',()=>{
  const revision={sha,date:'2026-11-23',revision:951};
  const result=rendererHistory({events:[{revision,before:'// 1\n[x]\nparam=cost,0\nrepeat=a\nrepeat=b\nempty=\n',after:'// 1\n[x]\nparam=cost,500\nrepeat=b\n'}],revisions:[{sha:beforeSha,date:'2026-11-17'},revision],from:'2026-11-17',through:'2026-11-23'},'structs','Published history');
  const fields=result.entry.events[0].fields;
  assert.deepEqual(fields.find(f=>f.field==='repeat').before,['a','b']);
  assert.equal(fields.find(f=>f.field==='empty').after,null);
  assert.deepEqual(fields.find(f=>f.field==='empty').before,['']);
  assert.equal(result.info.reports[0].before.sha,beforeSha);
});

test('published metadata is pinned and rejects corrupt objects',async()=>{
  const bytes=json({version:3,kind:'rs3-dump-index',dumps:[{commitSha:sha,environment:'live',openRs2:{id:7}}]}),hash=await sha256(bytes);
  let corrupt=false;const requests=[];
  const fetcher=async url=>{requests.push(url);if(url.endsWith('current.json'))return Response.json({version:1,heads:{rs3:sha},sources:{'dumps/rs3/index.json':{sha256:hash,key:'history-static/v1/viewer/objects/'+hash,bytes:bytes.length}}});return new Response(corrupt?new Uint8Array(bytes.length):bytes);};
  const sources=new Sources(fetcher);
  assert.equal((await sources.json('dumps/rs3/index.json')).dumps[0].openRs2.id,7);
  assert.ok(requests.some(url=>url.endsWith(hash)));
  corrupt=true;await assert.rejects(()=>sources.json('dumps/rs3/index.json'),/checksum/);
});

test('current dump discovery bypasses a stale historical publication and revalidates the live catalogue',async()=>{
  const requests=[];
  const sources=new Sources(async(url,options)=>{
    requests.push({url,cache:options.cache});
    assert.ok(String(url).endsWith('/dumps/rs3/index.json'));
    return Response.json({version:3,kind:'rs3-dump-index',dumps:[
      {commitSha:sha,environment:'beta',openRs2:{id:8}},
      {commitSha:sha,environment:'live',openRs2:{id:7}},
      {commitSha:beforeSha,environment:'live',openRs2:{id:6}},
    ]});
  });
  sources.publicationPromise=Promise.resolve({version:1,heads:{rs3:beforeSha},sources:{'dumps/rs3/index.json':{sha256:'a'.repeat(64),key:'history-static/v1/viewer/objects/'+'a'.repeat(64),bytes:1}}});
  const {latest,snapshots}=await sources.latest();
  assert.equal(latest.commitSha,sha);assert.equal(latest.openRs2.id,7);assert.equal(snapshots.length,2);
  assert.equal(requests.length,1);assert.equal(requests[0].cache,'no-cache');
});

test('record timeline includes both same-day snapshots and removals',async()=>{
  const history={version:1,type:'config-timeline-history',game:'rs3',head:sha,revisions:[{sha:beforeSha,date:'2026-11-23',revision:951},{sha,date:'2026-11-23',revision:951}]};
  const events={texts:['// 1\n[test]\nparam=cost,0','// 1\n[test]\nparam=cost,500'],events:[[0,null,0],[1,0,null]]};
  const chunks=[],packBytes=[];let offset=8;
  async function block(value){const raw=json(value),compressed=gzipSync(raw),ref={offset,bytes:compressed.length,rawBytes:raw.length,sha256:await sha256(compressed)};offset+=compressed.length;packBytes.push(compressed);return ref;}
  const historyBlock=await block(history),eventBlock=await block(events);
  const record={version:1,type:'config-record-timeline',path:'config/dump.struct',identity:'1',first:0,count:2,excluded:[],pages:[[0,1,2]],packed:{history:historyBlock,chunks:[eventBlock]}};
  const recordBlock=await block(record),root=await block({type:'leaf',entries:[['config/dump.struct/1',recordBlock]]});
  const pack=new Uint8Array(offset);let at=8;for(const part of packBytes){pack.set(part,at);at+=part.length;}const packHash=await sha256(pack);
  const manifest={version:1,game:'rs3',archive:{pack:packHash,packBytes:pack.length},root},manifestBytes=json(manifest),generation=await sha256(manifestBytes);
  const fetcher=async(url,options={})=>{url=String(url);if(url.endsWith('current.json'))return Response.json({version:1,generation});if(url.endsWith(generation+'.json'))return new Response(manifestBytes);const match=/bytes=(\d+)-(\d+)/.exec(options.headers.Range);const start=Number(match[1]),end=Number(match[2]);return new Response(pack.slice(start,end+1),{status:206,headers:{'Content-Range':`bytes ${start}-${end}/${pack.length}`}});};
  const sources=new Sources(fetcher);sources.publicationPromise=Promise.resolve({sources:{}});
  const result=await new HistoryPacks(sources).timeline('struct',1);
  assert.equal(result.events.length,2);assert.equal(result.events[1].after,null);assert.equal(result.head,sha);
  assert.equal((await new HistoryPacks(sources).timeline('struct',2)).missing,true);
  assert.deepEqual(await new HistoryPacks(sources).keys('config/dump.struct/'),['config/dump.struct/1']);
});

test('palette sprites preserve alpha and frame offsets',()=>{
  const bytes=new Uint8Array([2,1,255, 10,20,30, 0,2,0,2,1, 0,1,0,1,0,1,0,1, 0,1]);
  // A one-pixel frame at (1,1) in a 2x2 canvas, palette entry 1, explicit alpha.
  const frame=decodeSprite(bytes);
  assert.equal(frame.x,1);assert.equal(frame.y,1);assert.equal(frame.canvasWidth,2);
  assert.deepEqual(Array.from(frame.rgba),[10,20,30,255]);
  assert.throws(()=>decodeSprite(bytes,1),/sprite selection/);
});

test('truecolour sprites support magenta transparency',()=>{
  const bytes=new Uint8Array([0,0,0,1,0,1,255,0,255,255,255]);
  const frame=decodeSprite(bytes);assert.equal(frame.rgba[3],0);
});

test('cropped sprite bounds retain partial alpha and the original canvas position',()=>{
  const frame={width:4,height:3,canvasWidth:9,canvasHeight:8,x:2,y:3,frames:1,rgba:new Uint8ClampedArray(48)};
  frame.rgba.set([10,20,30,1],20);frame.rgba.set([40,50,60,128],24);
  const cropped=trimSprite(frame);
  assert.deepEqual([cropped.width,cropped.height,cropped.x,cropped.y],[2,1,3,4]);
  assert.deepEqual(Array.from(cropped.rgba),[10,20,30,1,40,50,60,128]);
  const canvas=value=>{const out=new Uint8ClampedArray(value.canvasWidth*value.canvasHeight*4);for(let y=0;y<value.height;y++)out.set(value.rgba.subarray(y*value.width*4,(y+1)*value.width*4),((value.y+y)*value.canvasWidth+value.x)*4);return out;};
  assert.deepEqual(canvas(cropped),canvas(frame));
  assert.equal(frame.width,4);assert.equal(frame.x,2);
  assert.deepEqual([trimSprite({...frame,rgba:new Uint8ClampedArray(48)}).width,trimSprite({...frame,rgba:new Uint8ClampedArray(48)}).height],[0,0]);
});

test('sprite sheets include every sprite without adding padding to native dimensions',async()=>{
  const bytes=new Uint8Array([0,0,0,1,0,1,255,0,0,0,255,0,0,0,255,128,3]);
  const frames=[...decodeSpriteFrames(bytes)];
  assert.equal(frames.length,3);
  for(let i=0;i<frames.length;i++)assert.deepEqual(frames[i],decodeSprite(bytes,i));
  const sheet=await spriteSheet(bytes),pixel=(x,y)=>Array.from(sheet.rgba.slice((y*sheet.width+x)*4,(y*sheet.width+x+1)*4));
  assert.deepEqual([sheet.width,sheet.height,sheet.columns,sheet.rows],[2,2,2,2]);
  assert.deepEqual(pixel(0,0),[255,0,0,255]);assert.deepEqual(pixel(1,0),[0,255,0,255]);assert.deepEqual(pixel(0,1),[0,0,255,255]);
  assert.deepEqual(pixel(1,1),[0,0,0,0]);
  const emotes=spriteSheetLayout(48,48,103);assert.deepEqual([emotes.columns,emotes.width,emotes.height],[11,528,480]);
  assert.equal(await spriteSheet(bytes,{isCurrent:()=>false}),null);
  const large=spriteSheetLayout(4096,4096,100);
  assert.ok(large.scale<1&&large.width<=8192&&large.height<=8192&&large.width*large.height<=16777216);
});

test('atlases group only matching numbered sprite names and retain sheets and identities',()=>{
  const row=(id,name,frames=1,width=16)=>({id,name,frames,width,height:16});
  const rows=[row('30/0','icons,10',2),row('12/0','icons,2'),row('90/0','icons,0',3,32),row('2/0','icons_extra,1'),row('4/0','icons,other'),row('5/0','plain'),row('6/0','plain')];
  const grouped=groupSpriteAtlases(rows),atlas=grouped.find(row=>row.members);
  assert.equal(grouped.length,5);assert.equal(atlas.name,'icons');
  assert.deepEqual(atlas.members.map(row=>row.id),['90/0','12/0','30/0']);
  assert.equal(atlas.frames,6);assert.equal(atlas.width,null);
  assert.equal(grouped.filter(row=>row.name==='plain').length,2);
  assert.deepEqual(rows.map(row=>row.id),['30/0','12/0','90/0','2/0','4/0','5/0','6/0']);
});

test('native sheet and atlas exports regenerate original pixels instead of enlarging previews',async()=>{
  // A wide, inexpensive fixture crosses the preview's dimension limit.
  const width=9000,bytes=new Uint8Array(8+width*3);bytes.set([0,0,width>>8,width&255,0,1]);
  for(let x=0;x<width;x++)bytes.set([x%256,20,30],6+x*3);
  new DataView(bytes.buffer).setUint16(bytes.length-2,0x8001);
  const preview=await spriteSheet(bytes),native=await spriteSheet(bytes,{native:true});
  assert.equal(preview.width,8192);assert.ok(preview.scale<1);
  assert.deepEqual([native.width,native.height,native.scale],[width,1,1]);
  assert.deepEqual(native.rgba,decodeSprite(bytes).rgba);
  const sources=[{id:'1/0',name:'wide,0',bytes},{id:'2/0',name:'wide,1',bytes}];
  const atlas=await spriteAtlas(sources,{native:true});
  assert.deepEqual([atlas.width,atlas.height,atlas.scale],[width,2,1]);
  assert.deepEqual(atlas.rgba.subarray(width*4),native.rgba);
  const palette=new Uint8Array([2,1,80,0,1,10,20,30,0,3,0,2,1,0,0,0,2,0,1,0,0,0,1,0,1,0,1,0,1,0,2]);
  assert.deepEqual(await spriteSheet(palette,{native:true}),await spriteSheet(palette));
  assert.equal(await spriteSheet(bytes,{native:true,isCurrent:()=>false}),null);
  assert.throws(()=>spriteSheetLayout(4096,4096,100,{native:true}),/Native sheet.*exceeds.*Export individual frames/);
  assert.throws(()=>spriteSheetLayout(32768,1,1,{native:true}),/Native sheet.*exceeds/);
});

test('atlas discovery uses exact snapshot names and ignores sprites missing from that cache',async()=>{
  const sprites=new Sprites({}),buckets=[];
  sprites.snapshot=async cache=>{assert.equal(cache,2773);return{release:{bucketSize:256},snapshot:{namesHash:'names'}};};
  sprites.meta=async()=>({names:{'300/0':'icons,10','2/0':'icons,2','3/0':'icons,0','4/0':'icons,99','5/0':'icons_extra,1','6/0':'solo'}});
  sprites.bucket=async(cache,group)=>{buckets.push(Math.floor(group/256));return group<256?{'2/0':[0,0,16,16,2],'3/0':[0,0,16,16,1]}:{'300/0':[0,0,32,32,1]};};
  const atlas=await sprites.atlas(2773,'300/0');
  assert.deepEqual(atlas.members.map(row=>row.id),['3/0','2/0','300/0']);assert.equal(atlas.frames,4);
  assert.deepEqual(buckets.sort(),[0,1]);
  assert.equal(await sprites.atlas(2773,'6/0'),null);
  assert.equal(await sprites.atlas(2773,'4/0'),null);
});

test('sprite sheet frames retain palette alpha and their individual offsets',async()=>{
  const bytes=new Uint8Array([2,1,80,0,1,10,20,30,0,3,0,2,1,0,0,0,2,0,1,0,0,0,1,0,1,0,1,0,1,0,2]);
  const frames=[...decodeSpriteFrames(bytes)];
  assert.equal(frames.length,2);assert.deepEqual(frames[1],decodeSprite(bytes,1));
  const sheet=await spriteSheet(bytes),pixel=(x,y)=>Array.from(sheet.rgba.slice((y*sheet.width+x)*4,(y*sheet.width+x+1)*4));
  assert.deepEqual(pixel(0,1),[10,20,30,80]);assert.deepEqual(pixel(5,0),[10,20,30,255]);assert.deepEqual(pixel(0,0),[0,0,0,0]);
});

test('combined atlases pack all member sprites in order with transparency and offsets',async()=>{
  const palette=new Uint8Array([2,1,80,0,1,10,20,30,0,3,0,2,1,0,0,0,2,0,1,0,0,0,1,0,1,0,1,0,1,0,2]);
  const green=new Uint8Array([0,0,0,1,0,1,0,255,0,128,1]);
  const atlas=await spriteAtlas([{id:'1/0',name:'icons,0',bytes:palette},{id:'2/0',name:'icons,1',bytes:green}]);
  const pixel=(x,y)=>Array.from(atlas.rgba.slice((y*atlas.width+x)*4,(y*atlas.width+x+1)*4));
  assert.deepEqual([atlas.width,atlas.height,atlas.frames,atlas.columns],[6,4,3,2]);
  assert.deepEqual(atlas.members.map(member=>[member.id,member.frames]),[['1/0',2],['2/0',1]]);
  assert.deepEqual(pixel(0,1),[10,20,30,80]);assert.deepEqual(pixel(5,0),[10,20,30,255]);
  assert.deepEqual(pixel(0,2),[0,255,0,255]);assert.deepEqual(pixel(3,2),[0,0,0,0]);
});

test('JS5 containers verify compressed and decoded lengths',async()=>{
  const payload=new TextEncoder().encode('OggS payload'),compressed=gzipSync(payload),bytes=new Uint8Array(9+compressed.length),view=new DataView(bytes.buffer);
  bytes[0]=2;view.setUint32(1,compressed.length);view.setUint32(5,payload.length);bytes.set(compressed,9);
  assert.deepEqual(await unpackContainer(bytes),payload);
  view.setUint32(5,payload.length-1);await assert.rejects(()=>unpackContainer(bytes),/size/);
});

test('existing config parsers execute inside the pinned browser Python runtime',async()=>{
  const require=createRequire(import.meta.url),{loadPyodide}=require('../.cache/runtime-check/node_modules/pyodide');
  const python=await loadPyodide();python.FS.mkdirTree('/app/builder');
  for(const name of ['__init__','build','field_types','achievement_values','quickchat_values','extra_configs'])python.FS.writeFile('/app/builder/'+name+'.py',await readFile(new URL('../dist-runtime/runtime/builder/'+name+'.py',import.meta.url),'utf8'));
  python.FS.writeFile('/app/browser.py',await readFile(new URL('../runtime/browser.py',import.meta.url),'utf8'));
  python.runPython("import sys\nsys.path.insert(0,'/app')\nfrom browser import session");
  const session=python.globals.get('session');
  session.ingest('params','// 23\n[levelrequire]\ntype=int\n',true);
  session.ingest('items','// 231\n[snape_grass]\nname=Snape grass\nparam=levelrequire,34\n',true);
  const data=JSON.parse(session.query('detail','items',231)).data;
  assert.equal(data.rows[1].param,23);assert.equal(data.rows[1].parsed[0].text,'34');session.destroy();
});

test('real worker streams complete UTF-8 records and loads only required dependencies',async t=>{
  const fixtures={'dump.struct':Array.from({length:4000},(_,id)=>`// ${id}\n[struct_${id}]\nparam=levelrequire,${id}\nparam=caption,Café ${id}\n`).join('\n'),'dump.param':'// 23\n[levelrequire]\ntype=int\n// 24\n[caption]\ntype=string\n','graphic.sym':'0\tgraphic_zero\n'};
  const worker=await workerHarness(fixtures);t.after(()=>worker.close());
  const rows=await worker.call('index','structs');assert.equal(rows.length,4000);
  assert.equal(worker.requests.filter(url=>url.includes('raw.githubusercontent.com')).length,1);
  const record=await worker.call('detail','structs',3999);assert.equal(record.rows[1].parsed[0].text,'Café 3999');
  assert.deepEqual(worker.requests.filter(url=>url.includes('raw.githubusercontent.com')).map(url=>url.split('/').pop()).sort(),['dump.param','dump.struct']);
  await assert.rejects(()=>worker.call('detail','structs',1,beforeSha),/another cache/);
});

test('foreground navigation does not wait for a cold reference download',async t=>{
  const fixtures={'dump.struct':'// 1\n[first]\n// 2\n[second]\n','dump.param':'// 3\n[target]\ntype=struct\n','graphic.sym':'0\tzero\n','dump.seq':{delay:500,text:'// 9\n[sequence]\nparam=target,first\n'}};
  const worker=await workerHarness(fixtures);t.after(()=>worker.close());
  await worker.call('detail','structs',1);
  const background=worker.call('reference-part','structs',{id:1,source:'sequences'});
  while(!worker.requests.some(url=>url.endsWith('dump.seq')))await new Promise(r=>setTimeout(r,1));
  const foreground=worker.call('detail','structs',2);
  assert.equal(await Promise.race([foreground.then(()=>true),background.then(()=>false)]),true);
  const result=await background;assert.equal(result.references[0].id,9);
  assert.deepEqual(await worker.call('reference-part','structs',{id:1,source:'sequences'}),result);
  assert.equal(worker.requests.filter(url=>url.endsWith('dump.seq')).length,1);
});

test('published metadata, sprite pixels, config history and OpenRS2 audio agree on the historical publication cache',{skip:!process.env.RS3_LIVE_TEST},async()=>{
  const sources=new Sources(),published=await sources.json('dumps/rs3/index.json'),latest=published.dumps.find(d=>(d.environment??d.openRs2?.environment??'live')==='live'),cache=latest.openRs2.id;
  const sprites=new Sprites(sources),{bytes}=await sprites.source(cache,'0/0');assert.ok(decodeSprite(bytes).rgba.length);
  const history=await new HistoryPacks(sources).timeline('struct',623);assert.ok(history.events.length);assert.equal(history.head,latest.commitSha);
  const recordings=new Recordings(sources),summary=await recordings.summary(cache),bucket=await recordings.bucket(summary,'effect/0'),id=Number(Object.keys(bucket).find(id=>bucket[id].manifest));
  const manifest=await recordings.manifest(cache,'effect',id),ogg=await recordings.chunk(manifest,0);assert.equal(new TextDecoder().decode(ogg.slice(0,4)),'OggS');
  const past=await recordings.history(cache,'effect',id);assert.ok(past.records.length);
  const music=await recordings.history(cache,'music',31149);assert.ok(music.records[0].events.some(e=>e.format==='midi'));
  assert.ok((await sprites.history(cache,'0/0')).events.length);
  const worker=await workerHarness();try{const record=await worker.call('detail','structs',623,latest.commitSha);assert.ok(record.rows.some(row=>row.key==='rewardshop_cost'&&row.raw==='500'));}finally{await worker.close();}
});
