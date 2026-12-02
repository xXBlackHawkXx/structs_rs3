import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {gzipSync} from 'node:zlib';
import {validateConditions,parameterAliases,matchConditions,parseDump} from '../frontend/search-query.mjs';
import {searchType,renderSearch} from '../frontend/search.mjs';
import {ConfigIndex} from '../frontend/runtime-configs.mjs';
import {sha256} from '../frontend/runtime-sources.mjs';
const require=createRequire(import.meta.url);
let JSDOM;
try{({JSDOM}=require('../.cache/runtime-check/node_modules/jsdom'));}catch{({JSDOM}=require('../.cache/frontend-check/node_modules/jsdom'));}
const field=(name,op='exists',value='',max='')=>({target:'field',field:name,op,value,max});
const parameter=(name,op='exists',value='',max='')=>({...field(name,op,value,max),target:'parameter'});
const record={id:3,name:'sword',fields:[['name','"Bronze sword"'],['cost','0'],['weight','-2.5'],['model','10'],['model','20'],['param','reward,"coins, 50"'],['param','level,5']]};
const aliases=parameterAliases([{id:42,name:'reward'},{id:43,name:'level'}]);

test('queries combine exact fields, inclusive ranges and parameter IDs with field evidence',()=>{
  const conditions=validateConditions([parameter('42'),field('cost','between','0','0'),field('name','equals','Bronze sword')]);
  assert.deepEqual(matchConditions(record,conditions,'all',aliases),[
    {field:'param:reward',value:'"coins, 50"',condition:1},
    {field:'cost',value:'0',condition:2},
    {field:'name',value:'"Bronze sword"',condition:3},
  ]);
  assert.equal(matchConditions(record,[field('cost','gt','0')]),null);
  assert.ok(matchConditions(record,[field('weight','between','-3','-2.5')]));
  assert.ok(matchConditions(record,[parameter('level','gte','5')],'all',aliases));
  assert.ok(matchConditions({...record,fields:[['param','42,0']]},[parameter('reward')],'all',aliases));
  assert.equal(matchConditions(record,[parameter('missing')],'all',aliases),null);
});

test('repeated values, any/all, empty values and nonnumeric inputs retain their semantics',()=>{
  const conditions=[field('model','equals','10'),field('model','equals','20')];
  assert.equal(matchConditions(record,conditions).length,2);
  assert.equal(matchConditions(record,[field('absent'),...conditions]),null);
  assert.equal(matchConditions(record,[field('absent'),...conditions],'any').length,2);
  assert.ok(matchConditions(record,[field('name','contains','BRONZE')]));
  assert.equal(matchConditions(record,[field('name','equals','bronze sword')]),null);
  const strings={id:0,name:'empty',fields:[['empty',''],['invalid','0x10'],['null','null'],['infinity','Infinity'],['number','1e2']]};
  for(const key of ['empty','invalid','null','infinity'])assert.equal(matchConditions(strings,[field(key,'gte','0')]),null);
  assert.ok(matchConditions(strings,[field('empty','equals','')]));
  assert.ok(matchConditions(strings,[field('number','equals','100')]));
  assert.ok(matchConditions(strings,[field('id','equals','0')]));
  assert.ok(matchConditions(strings,[field('dump_name','equals','empty')]));
  const long={id:0,name:'long',fields:[['value','9007199254740993']]};
  assert.equal(matchConditions(long,[field('value','equals','9007199254740992')]),null);
  assert.ok(matchConditions(long,[field('value','gt','9007199254740992')]));
  assert.ok(matchConditions(long,[field('value','equals','9.007199254740993e15')]));
  assert.throws(()=>validateConditions([field('value','between','9007199254740993','9007199254740992')]));
});

test('invalid ranges and malformed shared queries fail before data loads',()=>{
  for(const conditions of [[field('x','between','2','1')],[field('x','gt','Infinity')],[field('x','gte','')],[field('')],[field('x','eval')],null])assert.throws(()=>validateConditions(conditions));
  assert.throws(()=>validateConditions([], 'unknown'));
  assert.throws(()=>validateConditions(Array(31).fill(field('name'))));
});

test('name/ID search searches listing metadata only, and assets query metadata without media loads',async()=>{
  const loadIndex=async()=>[{id:'4/0',name:'sword_sprite',width:32,frames:1},{id:'5/0',name:'other',width:16,frames:2},{id:99,name:'removed',historicalOnly:true}];
  const records=()=>{throw Error('Definitions must not load');};
  const results=await searchType({page:'sprites',text:'sword 4/0',conditions:[],loadIndex,records});
  assert.deepEqual(results.map(r=>r.id),['4/0']);assert.deepEqual(results[0].matches.map(m=>m.field),['id','name']);
  const fields=await searchType({page:'sprites',text:'',conditions:[field('width','between','32','64')],mode:'all',loadIndex,records,asset:true});
  assert.deepEqual(fields.map(r=>r.id),['4/0']);assert.equal(fields[0].matches[0].field,'width');
  assert.equal((await searchType({page:'sprites',text:'',conditions:[parameter('reward')],mode:'all',loadIndex,records,asset:true})).length,0);
});

test('source parsing preserves UTF-8, sparse IDs, repeated keys, quoted commas and equals',()=>{
  const records=parseDump('\ufeff// 0\r\n[zero]\r\nname="Café, = test"\r\nvalue=0\r\nvalue=-1\r\n// comment\r\n// 1025\n[last]\nparam=reward,"coins, 50"');
  assert.deepEqual(records,[{id:0,name:'zero',fields:[['name','"Café, = test"'],['value','0'],['value','-1']]},{id:1025,name:'last',fields:[['param','reward,"coins, 50"']]}]);
});

test('search index verifies snapshot/checksum, streams legacy sources, and rejects truncation',async()=>{
  const revision='a'.repeat(40),value={version:1,revision,page:'items',records:[record]},raw=Buffer.from(JSON.stringify(value)),compressed=gzipSync(raw),hash=await sha256(compressed),ref={sha256:hash,bytes:compressed.length,rawBytes:raw.length};
  let wrong=false,corrupt=false,fallback=false,truncated=false,rawLoads=0;
  const source=Buffer.from('// 3\n[sword]\nname="Café"\nvalue=0\n');
  const index=new ConfigIndex('https://viewer.example/',async url=>{
    if(String(url).endsWith('index.json'))return Response.json({version:1,snapshots:{[revision]:{items:fallback?{source:{path:'config/dump.obj',bytes:source.length}}:{search:[ref]}}}});
    if(String(url).includes('raw.githubusercontent')){rawLoads++;return new Response(new ReadableStream({start(c){const bytes=truncated?source.subarray(0,-2):source;for(let i=0;i<bytes.length;i+=2)c.enqueue(bytes.subarray(i,i+2));c.close();}}));}
    return new Response(corrupt?new Uint8Array(compressed.length):compressed);
  });
  const collect=async iterator=>{const result=[];for await(const batch of iterator)result.push(...batch);return result;};
  assert.deepEqual(await collect(index.searchRecords(revision,'items')),[record]);assert.equal(rawLoads,0);
  index.objects.clear();corrupt=true;await assert.rejects(()=>collect(index.searchRecords(revision,'items')),/checksum/);corrupt=false;
  const original=index.object.bind(index);index.object=async ref=>({...await original(ref),revision:wrong?'b'.repeat(40):revision});wrong=true;
  await assert.rejects(()=>collect(index.searchRecords(revision,'items')),/snapshot/);wrong=false;
  fallback=true;index.catalogue=null;assert.deepEqual((await collect(index.searchRecords(revision,'items')))[0].fields,[['name','"Café"'],['value','0']]);
  truncated=true;await assert.rejects(()=>collect(index.searchRecords(revision,'items')),/Truncated/);
  const controller=new AbortController();controller.abort();await assert.rejects(()=>collect(index.searchRecords(revision,'items',controller.signal)),{name:'AbortError'});
});

const waitFor=async predicate=>{for(let i=0;i<100;i++){if(predicate())return;await new Promise(r=>setTimeout(r,5));}throw Error('UI did not finish');};
function ui(options={}){
  const dom=new JSDOM('<main id="main"></main>',{url:'https://viewer.example/index.html?type=search'}),main=dom.window.document.querySelector('main');
  const config={main,query:new URLSearchParams('type=search'),types:['items','npcs','structs','enums','params','sprites'],labels:{items:'Items',npcs:'NPCs',structs:'Structs',enums:'Enums',params:'Parameters',sprites:'Sprites'},assetTypes:['sprites'],loadIndex:async page=>[{id:3,name:page==='params'?'reward':'sword'}],async *records(){yield[record];},link:(type,id,text)=>{const a=dom.window.document.createElement('a');a.href=`index.html?type=${type}&id=${id}`;a.textContent=text;return a;},...options};
  return{dom,main,config};
}

test('UI groups all requested types, shows matched fields and preserves record links and query URL',async()=>{
  const {dom,main,config}=ui({query:new URLSearchParams('type=search&q=sword')});
  try{
    await renderSearch(config);
    assert.equal(main.querySelectorAll('[data-search-type]').length,6);
    for(const type of ['items','npcs','structs','enums','sprites'])assert.equal(main.querySelector(`[data-search-type="${type}"] a`).getAttribute('href'),`index.html?type=${type}&id=3`);
    assert.match(main.querySelector('.search-matches').textContent,/name = sword/);
    assert.match(main.querySelector('[role=status]').textContent,/5 results.*6\/6 types/);
    assert.equal(new URL(dom.window.location.href).searchParams.get('q'),'sword');
  }finally{dom.window.close();}
});

test('UI executes a parameter/range query, handles failures and safely renders matched values',async()=>{
  const conditions=[parameter('42'),field('cost','between','0','0')],{dom,main,config}=ui({query:new URLSearchParams({type:'search',conditions:JSON.stringify(conditions)}),
    loadIndex:async page=>{if(page==='params')return[{id:42,name:'reward'}];if(page==='npcs')throw Error('Offline');return[{id:3,name:'<script>bad</script>'}];}});
  try{
    await renderSearch(config);
    assert.match(main.querySelector('[data-search-type=items]').textContent,/param:reward = "coins, 50" \(condition 1\)/);
    assert.match(main.querySelector('[data-search-type=items]').textContent,/cost = 0 \(condition 2\)/);
    assert.match(main.querySelector('[data-search-type=npcs]').textContent,/Search unavailable: Offline/);
    assert.match(main.querySelector('[role=status]').textContent,/1 unavailable/);
    assert.equal(main.querySelectorAll('script').length,0);
    assert.deepEqual(JSON.parse(new URL(dom.window.location.href).searchParams.get('conditions')),conditions);
  }finally{dom.window.close();}
});

test('malformed shared conditions do not silently become a text-only search',async()=>{
  let loads=0;
  const {dom,main,config}=ui({query:new URLSearchParams({q:'sword',conditions:'broken JSON'}),loadIndex:async()=>{loads++;return[];}});
  try{await renderSearch(config);assert.equal(loads,0);assert.ok(main.querySelector('[role=alert]').textContent);assert.equal(main.querySelectorAll('[data-search-type]').length,0);}finally{dom.window.close();}
});

test('UI builds/removes conditions, rejects invalid ranges, paginates and stops a pending search',async()=>{
  let release;
  const {dom,main,config}=ui({types:['items'],loadIndex:()=>new Promise(r=>{release=r;})});
  try{
    await renderSearch(config);
    main.querySelector('#global-query').value='sword';
    main.querySelector('form').dispatchEvent(new dom.window.Event('submit',{cancelable:true}));
    await waitFor(()=>release);
    [...main.querySelectorAll('button')].find(b=>b.textContent==='Stop').click();
    release(Array.from({length:101},(_,id)=>({id,name:'sword'})));
    await waitFor(()=>main.querySelector('[role=status]').textContent.startsWith('Search stopped'));
    config.loadIndex=async()=>[];
    // A fresh render restores independently editable controls.
    main.replaceChildren();await renderSearch({...config,loadIndex:async()=>Array.from({length:101},(_,id)=>({id,name:'sword'}))});
    main.querySelector('#global-query').value='sword';main.querySelector('form').dispatchEvent(new dom.window.Event('submit',{cancelable:true}));
    await waitFor(()=>main.querySelector('.search-result-list'));
    assert.equal(main.querySelectorAll('.search-result-list > li').length,100);
    [...main.querySelectorAll('button')].find(b=>b.textContent.startsWith('Show more')).click();assert.equal(main.querySelectorAll('.search-result-list > li').length,101);
    const row=main.querySelector('.search-condition'),selects=row.querySelectorAll('select'),inputs=row.querySelectorAll('input');
    inputs[0].value='cost';selects[1].value='between';selects[1].onchange();inputs[1].value='5';inputs[2].value='2';
    main.querySelector('form').dispatchEvent(new dom.window.Event('submit',{cancelable:true}));assert.match(main.querySelector('[role=alert]').textContent,/upper bound/);
    [...main.querySelectorAll('button')].find(b=>b.textContent==='Add condition').click();assert.equal(main.querySelectorAll('.search-condition').length,2);
    row.querySelector('button').click();assert.equal(main.querySelectorAll('.search-condition').length,1);
  }finally{dom.window.close();}
});
