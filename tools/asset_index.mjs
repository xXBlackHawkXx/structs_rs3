// Publish small, revision-bound asset listings so browsing does not fan out
// across hundreds of upstream sprite buckets or audio metadata packs.
import {readFile,writeFile,mkdir,access} from 'node:fs/promises';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {gzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {Sources} from '../frontend/runtime-sources.mjs';
import {Sprites,Recordings} from '../frontend/runtime-assets.mjs';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const metadata=resolve(root,'.cache/runtime-metadata');
const read=async(path,fallback)=>{try{return JSON.parse(await readFile(path,'utf8'));}catch(error){if(error.code==='ENOENT')return fallback;throw error;}};
const kinds={sprites:null,sounds:'effect',music:'music',jingles:'jingle'};
const publicationPath=page=>page==='sprites'?'sprites/rs3/v1/release.json.gz':'audio/rs3/v1/catalog.json';

export async function buildAssetIndexes({revision:requested,metadataDir=metadata,sources=new Sources(),sprites,recordings,log=console.log}={}){
  const {latest,snapshots}=await sources.latest(),publication=await sources.publication();
  const snapshot=requested?snapshots.find(s=>s.commitSha===requested):latest;
  if(!snapshot||!Number.isSafeInteger(snapshot.openRs2?.id))throw Error('The selected dump has no exact published asset cache identity.');
  const revision=snapshot.commitSha,cache=snapshot.openRs2.id,output=resolve(metadataDir,'config-index');
  await mkdir(output,{recursive:true});
  const catalogue=await read(resolve(output,'index.json'),{version:1,snapshots:{}});
  const pages=catalogue.snapshots[revision]??={};
  sprites??=new Sprites(sources);recordings??=new Recordings(sources);
  const summary=await read(resolve(metadataDir,'runtime-counts.json'),{version:1,revision,counts:{}});
  if(summary.revision!==revision)throw Error('Config and asset indexes must use the same dump revision.');
  summary.sources??={};
  let audioCatalogue;
  for(const [page,kind] of Object.entries(kinds)){
    const path=publicationPath(page),version=publication.sources[path]?.sha256;
    if(!version)throw Error('Missing immutable asset publication: '+page);
    let unavailable;
    if(page==='sprites'){
      if(!(await sprites.release()).snapshots[cache])unavailable=`Sprites have not been published for cache #${cache}.`;
    }else{
      audioCatalogue??=await sources.json('audio/rs3/v1/catalog.json');
      if(audioCatalogue.version!==1||!Array.isArray(audioCatalogue.caches))throw Error('Invalid audio catalogue.');
      const header=audioCatalogue.caches.find(c=>c.cacheId===cache);
      if(!header?.[kind==='effect'?'effectsRef':kind==='jingle'?'jinglesRef':'streamsRef'])unavailable=`This cache has no published recording index for this category (cache #${cache}).`;
    }
    if(unavailable){
      pages[page]={assetVersion:version,unavailable};
      delete summary.counts[page];summary.sources[path]=version;
      log(`${page}: ${unavailable} Current config deployment will continue.`);
      continue;
    }
    const existing=pages[page];
    if(existing?.assetVersion===version&&Number.isSafeInteger(existing.records)){
      try{await access(resolve(output,existing.index.sha256+'.json.gz'));summary.counts[page]=existing.records;summary.sources[path]=version;continue;}catch{}
    }
    const rows=page==='sprites'?await sprites.list(cache):await recordings.list(cache,kind);
    const raw=Buffer.from(JSON.stringify({version:1,revision,page,rows})),compressed=gzipSync(raw,{level:9});
    const hash=createHash('sha256').update(compressed).digest('hex');
    await writeFile(resolve(output,hash+'.json.gz'),compressed);
    pages[page]={assetVersion:version,records:rows.length,index:{sha256:hash,bytes:compressed.length,rawBytes:raw.length}};
    summary.counts[page]=rows.length;summary.sources[path]=version;
    log(`${page}: ${rows.length} entries, ${compressed.length} bytes`);
  }
  await writeFile(resolve(output,'index.json'),JSON.stringify(catalogue));
  await writeFile(resolve(metadataDir,'runtime-counts.json'),JSON.stringify(summary,null,2)+'\n');
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))await buildAssetIndexes({revision:process.env.RS3_REVISION});
