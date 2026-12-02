import test from 'node:test';
import assert from 'node:assert/strict';
import {gzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {Worker} from 'node:worker_threads';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {Changes,comparisonPlan,recordFields,reverseRecord,matchesField} from '../frontend/changes-data.mjs';
import {EndpointSource,orderedLoads,selectedRecords} from '../frontend/changes-worker.mjs';
import {renderChanges} from '../frontend/changes.mjs';
import {sha256} from '../frontend/runtime-sources.mjs';

const require=createRequire(import.meta.url);
const {JSDOM}=require('../.cache/runtime-check/node_modules/jsdom');
const a='a'.repeat(40),b='b'.repeat(40),c='c'.repeat(40);
const snapshot=(sha,title)=>({sha,title,date:title.slice(0,10),revision:'951'});
const field={field:'param[levelrequire]',identity:{field:'param',entry:{type:'param',id:23}},before_field:'param[param_23]',after_field:'param[levelrequire]',before:['80'],after:['34'],before_parsed:[{text:'80'}],after_parsed:[{text:'34'}]};
const record={id:231,kind:'modified',before_name:'snape_grass',after_name:'snape_grass',fields:[field]};
const empty={added:0,removed:0,modified:0};
function catalogue(){return{version:1,snapshots:{[a]:snapshot(a,'2026-11-17a-rev951'),[b]:snapshot(b,'2026-11-17b-rev951'),[c]:snapshot(c,'2026-11-23-rev951')},reports:[{before:a,after:b,types:{items:{summary:{...empty,modified:1},objects:[]},npcs:{summary:empty,objects:[]}}},{before:b,after:c,types:{items:{summary:empty,objects:[]}}}],candidates:{}};}
async function object(value){const raw=Buffer.from(JSON.stringify(value)),bytes=gzipSync(raw);return{bytes,ref:{sha256:await sha256(bytes),bytes:bytes.length,rawBytes:raw.length}};}
async function settle(predicate){for(let i=0;i<200;i++){if(predicate())return;await new Promise(resolve=>setTimeout(resolve,10));}throw Error('Timed out waiting for Changes');}
function sourceTrees(texts) {
  const trees={};
  for(const [sha,files]of Object.entries(texts)) {
    trees[sha]=[];
    for(const directory of ['config','symbols']) {
      const entries=Object.entries(files).filter(([name])=>name.startsWith(directory+'/'));
      if(!entries.length)continue;
      const hash=createHash('sha1').update(sha+directory).digest('hex');trees[sha].push({path:directory,type:'tree',sha:hash});
      trees[hash]=entries.map(([name,text])=>({path:name.slice(directory.length+1),type:'blob',size:Buffer.byteLength(text),sha:createHash('sha1').update(`blob ${Buffer.byteLength(text)}\0`).update(text).digest('hex')}));
    }
  }
  return trees;
}

test('plans retain exact same-day identities, reverse pairs, equal endpoints and continuous coverage',()=>{
  const data=catalogue();
  assert.equal(comparisonPlan(data,a,b).reverse,false);
  assert.equal(comparisonPlan(data,b,a).reverse,true);
  assert.deepEqual(comparisonPlan(data,a,c).path,[0,1]);
  assert.deepEqual(comparisonPlan(data,c,a).path,[0,1]);
  assert.equal(comparisonPlan(data,a,a).same,true);
  assert.throws(()=>comparisonPlan(data,'d'.repeat(40),a),/supported/);
  data.reports.pop();assert.throws(()=>comparisonPlan(data,a,c),/continuous/);
});

test('field filtering and reversed definitions preserve missing, empty, literal null and repeated values',()=>{
  assert.equal(matchesField(field,'param'),true);assert.equal(matchesField(field,'param#23'),true);assert.equal(matchesField(field,'param[param_23]'),true);assert.equal(matchesField(field,'cost'),false);
  const reversed=reverseRecord(record).fields[0];assert.deepEqual(reversed.before,['34']);assert.equal(reversed.field,'param[param_23]');
  const added={kind:'added',fields:{param:['reward,one','reward,two'],empty:[''],literal:['null']},parsed_fields:{}};
  const fields=recordFields(added);assert.equal(fields[0].field,'param[reward]');assert.deepEqual(fields[0].after,['one','two']);assert.equal(fields[1].before,null);assert.deepEqual(fields[1].after,['']);assert.deepEqual(fields[2].after,['null']);
  assert.equal(reverseRecord(added).kind,'removed');
});

test('retained comparisons verify content, bind endpoints, preserve zero types and never create a worker',async()=>{
  const data=catalogue(),part=await object({version:1,before:a,after:b,page:'items',records:[record]});data.reports[0].types.items.objects=[part.ref];
  let workers=0,reads=0;
  const client=new Changes('https://viewer.example/',async url=>{reads++;return String(url).endsWith('index.json')?Response.json(data):new Response(part.bytes);},()=>{workers++;throw Error('Unneeded worker');});
  const plan=comparisonPlan(await client.catalogue(),a,b);
  assert.deepEqual(await client.records(plan,'items'),[record]);assert.deepEqual(await client.records(plan,'npcs'),[]);
  assert.deepEqual((await client.records(comparisonPlan(data,b,a),'items'))[0].fields[0].before,['34']);
  assert.equal(workers,0);assert.equal(reads,2);
  await assert.rejects(()=>client.records(plan,'structs'),/not covered/);
});

test('corrupted bytes and wrong endpoint bindings fail without returning partial records',async()=>{
  const data=catalogue(),part=await object({version:1,before:c,after:b,page:'items',records:[record]});data.reports[0].types.items.objects=[part.ref];
  const client=new Changes('https://viewer.example/',async url=>String(url).endsWith('index.json')?Response.json(data):new Response(part.bytes));
  const plan=comparisonPlan(await client.catalogue(),a,b);await assert.rejects(()=>client.records(plan,'items'),/endpoint mismatch/);
  const bad=new Changes('https://viewer.example/',async url=>String(url).endsWith('index.json')?Response.json(data):new Response(new Uint8Array(part.bytes.length)));
  await assert.rejects(()=>bad.records(plan,'items'),/checksum/);
});

class FakeWorker extends EventTarget {
  postMessage(input){this.input=input;queueMicrotask(()=>this.dispatchEvent(new MessageEvent('message',{data:{id:input.id,records:[]}})));}
  terminate(){this.terminated=true;}
}

test('endpoint candidates include lifecycle IDs and gaps remain unavailable rather than zero',async()=>{
  const data=catalogue(),part=await object({version:1,page:'items',edges:{0:[2,3],1:[3,4]}});data.candidates.items=part.ref;
  data.reports[0].types.items.summary={added:0,removed:1,modified:1};data.reports[1].types.items.summary={added:1,removed:0,modified:1};
  const worker=new FakeWorker();let workers=0;
  const client=new Changes('https://viewer.example/',async url=>String(url).endsWith('index.json')?Response.json(data):new Response(part.bytes),()=>{workers++;return worker;});
  const plan=comparisonPlan(await client.catalogue(),a,c);
  assert.deepEqual(await client.records(plan,'items'),[]);assert.deepEqual(worker.input.ids,[2,3,4]);assert.equal(worker.input.before.sha,a);assert.equal(worker.input.after.sha,c);
  assert.deepEqual(await client.records(plan,'items'),[]);assert.equal(workers,1);
  await assert.rejects(()=>client.records(plan,'npcs'),/coverage gap/);
  client.dispose();assert.equal(worker.terminated,true);
});

test('missing candidate publications and incomplete candidate lists cannot masquerade as zero changes',async()=>{
  const data=catalogue();
  const client=new Changes('https://viewer.example/',async()=>Response.json(data));
  await assert.rejects(()=>client.records(comparisonPlan(data,a,c),'items'),/candidate index is unavailable/);
  const part=await object({version:1,page:'items',edges:{}});data.candidates.items=part.ref;
  const incomplete=new Changes('https://viewer.example/',async url=>String(url).endsWith('index.json')?Response.json(data):new Response(part.bytes));
  await assert.rejects(()=>incomplete.records(comparisonPlan(data,a,c),'items'),/candidate index is incomplete/);
});

test('cancellation terminates an active endpoint worker and rejects the pending comparison',async()=>{
  const worker=new FakeWorker();worker.postMessage=()=>{};
  const client=new Changes('https://viewer.example/',()=>{},()=>worker),controller=new AbortController();
  const result=client.compare({},controller.signal,()=>{});controller.abort();await assert.rejects(result,{name:'AbortError'});assert.equal(worker.terminated,true);
});

test('endpoint sources verify Git blobs and refuse truncated catalogues and unexpected bytes',async()=>{
  const bytes=Buffer.from('// 231\n[snape_grass]\ncost=1\n'),sha=createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'),entry={path:'config/dump.obj',type:'blob',sha,size:bytes.length};
  let truncated=false,corrupt=false;const requests=[],trees=sourceTrees({[a]:{'config/dump.obj':bytes.toString()}});
  const fetcher=async url=>{requests.push(String(url));return String(url).includes('/git/trees/')?Response.json({tree:trees[String(url).split('/').pop()],truncated}):new Response(corrupt?Buffer.alloc(bytes.length):bytes);};
  const source=new EndpointSource(fetcher);
  assert.deepEqual(await source.catalogue(a),[entry]);assert.deepEqual(Buffer.from(await source.file(a,entry)),bytes);
  await source.catalogue(a);await source.file(c,entry);
  assert.equal(requests.filter(url=>url.includes('raw.githubusercontent.com')).length,1);
  assert.ok(requests.every(url=>!url.includes('recursive=')));
  truncated=true;await assert.rejects(()=>new EndpointSource(fetcher).catalogue(a),/incomplete/);
  corrupt=true;await assert.rejects(()=>new EndpointSource(fetcher).file(a,entry),/checksum/);
});

test('parallel source loads stay bounded and preserve symbol ordering despite out-of-order responses',async()=>{
  let active=0,maximum=0;const consumed=[];
  await orderedLoads([0,1,2,3,4,5],async value=>{active++;maximum=Math.max(maximum,active);await new Promise(resolve=>setTimeout(resolve,value===0?25:1));active--;return value;},(_,value)=>consumed.push(value),3);
  assert.equal(maximum,3);assert.deepEqual(consumed,[0,1,2,3,4,5]);assert.equal(active,0);
  await assert.rejects(()=>orderedLoads([0,1,2],async value=>{active++;await new Promise(resolve=>setTimeout(resolve,5));active--;if(value===0)throw Error('Failed source');return value;},()=>{}),/Failed source/);
  assert.equal(active,0);
});

test('simultaneous identical source blobs are fetched and verified only once',async()=>{
  const bytes=Buffer.from('same symbols'),sha=createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'),entry={path:'symbols/obj.sym',sha,size:bytes.length};
  let requests=0;
  const source=new EndpointSource(async()=>{requests++;await new Promise(resolve=>setTimeout(resolve,10));return new Response(bytes);});
  const [before,after]=await Promise.all([source.file(a,entry),source.file(c,entry)]);
  assert.deepEqual(before,after);assert.equal(requests,1);
});

test('candidate extraction keeps complete sparse and cleared records, repeated fields and Unicode',()=>{
  const text='\ufeff// 0\r\n[unselected]\r\ncost=99\r\n  // 231\r\n[snape_grass]\r\nname="Café, 草"\r\nparam=level,34\r\nparam=level,80\r\n// 500\r\n[cleared]\r\n// 501\r\n[unselected]\r\ncost=1\r\n';
  const selected=new TextDecoder().decode(selectedRecords(new TextEncoder().encode(text),[231,500,999]));
  assert.equal(selected,'  // 231\r\n[snape_grass]\r\nname="Café, 草"\r\nparam=level,34\r\nparam=level,80\r\n// 500\r\n[cleared]\r\n');
  assert.equal(selectedRecords(new TextEncoder().encode(text),[999]).length,0);
});

test('Changes renders paged filters, exact snapshot URLs, lazy fields and cancellation on navigation',async()=>{
  const dom=new JSDOM('<body><main></main></body>',{url:`https://viewer.example/index.html?type=changes&from=${a}&to=${b}`,pretendToBeVisual:true}),d=dom.window.document;
  const data=catalogue(),rows=[record,...Array.from({length:104},(_,n)=>({id:1000+n,name:'new_'+n,kind:'added',fields:{cost:[String(n)]}}))];data.reports[0].types.items.summary={added:104,removed:0,modified:1};
  let disposed=false;const requests=[];
  const client={catalogue:async()=>data,records:async(plan,page)=>{requests.push(page);return page==='items'?rows:[];},dispose(){disposed=true;}};
  const main=d.querySelector('main');
  const link=(page,id,text)=>{const n=d.createElement('a');n.href=`index.html?type=${page}&id=${id}`;n.textContent=text;return n;};
  try{
    await renderChanges({main,query:new URLSearchParams(dom.window.location.search),labels:{items:'Items',npcs:'NPCs'},navigate:()=>{},link,data:client,fieldLabel:field=>{const n=d.createElement('span');n.textContent=field.field;return n;},fieldCells:field=>['before','after'].map(side=>{const n=d.createElement('td');n.textContent=field[side]?.join('\n')??'Not present';return n;})});
    await settle(()=>d.querySelector('[role=status]').textContent==='Comparison complete.');
    assert.equal(d.getElementById('changes-retained'),null);
    assert.equal([...d.querySelectorAll('button')].some(n=>n.textContent==='Previous update'),false);
    assert.equal(d.getElementById('changes-from').selectedOptions[0].textContent,'2026-11-17a-rev951');
    assert.equal(d.getElementById('changes-to').selectedOptions[0].textContent,'2026-11-17b-rev951');
    assert.equal(d.querySelectorAll('.changes-record').length,100);assert.match(d.querySelector('.changes-summary').textContent,/104 added/);
    const changed=d.getElementById('changes-field');changed.value='param#23';changed.dispatchEvent(new dom.window.Event('change'));
    assert.equal(d.querySelectorAll('.changes-record').length,1);assert.equal(new URL(dom.window.location).searchParams.get('field'),'param#23');
    assert.equal(d.querySelectorAll('.history-table').length,0);const details=d.querySelector('.changes-record');details.open=true;details.dispatchEvent(new dom.window.Event('toggle'));
    assert.match(details.textContent,/80/);assert.match(details.textContent,/34/);assert.match(details.querySelector('a[href$="#history"]').textContent,/Full history/);
    const search=d.getElementById('changes-query');search.value='<script>';search.dispatchEvent(new dom.window.Event('input'));assert.equal(d.querySelectorAll('.changes-record').length,0);assert.equal(d.querySelectorAll('script').length,0);
    assert.deepEqual(requests,['items','npcs']);
    main.remove();await settle(()=>disposed);
  }finally{dom.window.close();}
});

test('real WebAssembly engine compares endpoint states rather than intermediate event counts',async()=>{
  const base=new URL('../dist-runtime/changes-worker.mjs',import.meta.url),pyodide=new URL('../.cache/runtime-check/node_modules/pyodide/pyodide.mjs',import.meta.url);
  const texts={
    [a]:{'config/dump.obj':'// 1\n[renamed_old]\ncost=10\n// 2\n[pet]\nparam=pet,familiar\n// 3\n[old]\nname=Old\n', 'symbols/param.sym':'2\tpet\tnpc\n','symbols/npc.sym':'3\tfamiliar\n'},
    [c]:{'config/dump.obj':'// 1\n[renamed_new]\ncost=10\n// 2\n[pet]\nparam=pet,familiar\n// 4\n[new]\nname=New\n', 'symbols/param.sym':'2\tpet\tnpc\n','symbols/npc.sym':'4\tfamiliar\n'},
  };
  const trees=sourceTrees(texts);
  let source=await readFile(new URL('../frontend/changes-worker.mjs',import.meta.url),'utf8');
  source=source.replace("'./runtime-sources.mjs'",JSON.stringify(new URL('../frontend/runtime-sources.mjs',import.meta.url).href)).replace("'./runtime-cache.mjs'",JSON.stringify(new URL('../frontend/runtime-cache.mjs',import.meta.url).href)).replaceAll('import.meta.url',JSON.stringify(base.href)).replace("'https://cdn.jsdelivr.net/pyodide/v0.27.7/full/pyodide.mjs'",JSON.stringify(pyodide.href)).replace("'https://cdn.jsdelivr.net/pyodide/v0.27.7/full/'",JSON.stringify(path.dirname(fileURLToPath(pyodide))+path.sep));
  const shim=`const {parentPort,workerData}=require('node:worker_threads');const fs=require('node:fs/promises');const {fileURLToPath}=require('node:url');globalThis.self=globalThis;globalThis.postMessage=m=>parentPort.postMessage(m);globalThis.fetch=async url=>{url=new URL(url);if(url.protocol==='file:')return new Response(await fs.readFile(fileURLToPath(url)));if(url.hostname==='api.github.com')return Response.json({tree:workerData.trees[url.pathname.split('/').pop()],truncated:false});if(url.hostname==='raw.githubusercontent.com'){const parts=url.pathname.split('/');const text=workerData.texts[parts[3]]?.[parts.slice(4).join('/')];return new Response(text??'',{status:text===undefined?404:200});}throw Error('Unexpected network request: '+url);};const ready=import('data:text/javascript,'+encodeURIComponent(workerData.source));parentPort.on('message',m=>ready.then(()=>self.onmessage({data:m})));`;
  const worker=new Worker(shim,{eval:true,workerData:{source,texts,trees}});
  try{
    const result=new Promise((resolve,reject)=>{worker.on('error',reject);worker.on('message',message=>{if(message.progress)return;message.error?reject(Error(message.error)):resolve(message.records);});});
    worker.postMessage({id:1,before:snapshot(a,'2026-11-17-rev951'),after:snapshot(c,'2026-11-23-rev951'),page:'items',suffix:'obj',ids:[1,2,3,4]});
    const records=await result;assert.deepEqual(records.map(r=>[r.id,r.kind]),[[4,'added'],[3,'removed'],[2,'modified']]);
    assert.deepEqual(records[2].fields[0].before,['familiar']);assert.deepEqual(records[2].fields[0].after,['familiar']);assert.equal(records[2].fields[0].before_references[0].id,3);assert.equal(records[2].fields[0].after_references[0].id,4);
    const reused=[];
    const reverse=new Promise((resolve,reject)=>worker.on('message',message=>{if(message.id!==2)return;if(message.progress){if(message.progress.startsWith('Reusing '))reused.push(message.progress);return;}message.error?reject(Error(message.error)):resolve(message.records);}));
    worker.postMessage({id:2,before:snapshot(c,'2026-11-23-rev951'),after:snapshot(a,'2026-11-17-rev951'),page:'items',suffix:'obj',ids:[1,2,3,4]});
    const reversed=await reverse;
    assert.equal(reused.length,2);
    assert.deepEqual(reversed.map(r=>[r.id,r.kind]),[[3,'added'],[4,'removed'],[2,'modified']]);
    assert.equal(reversed[2].fields[0].before_references[0].id,4);assert.equal(reversed[2].fields[0].after_references[0].id,3);
  }finally{await worker.terminate();}
});
