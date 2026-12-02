/* The optional browser data layer preserves the existing renderer's data contract. */
(() => {
  if (!window.RS3_RUNTIME) return;
  const scriptBase = new URL('.', document.currentScript.src);
  let runtime;
  let resultCache;
  const ready = (async () => {
    const [{Sources, HistoryPacks, bounded, jsonBytes}, {Sprites, Recordings}, {ResultCache}, {ReferenceCounts,ReferenceIndex,publishedReferences}, {ConfigIndex}, {PreparedViews}] = await Promise.all([
      import(new URL('runtime-sources.mjs',scriptBase)), import(new URL('runtime-assets.mjs',scriptBase)), import(new URL('runtime-cache.mjs',scriptBase)),
      import(new URL('runtime-references.mjs',scriptBase)),
      import(new URL('runtime-configs.mjs',scriptBase)), import(new URL('runtime-views.mjs',scriptBase)),
    ]);
    resultCache = new ResultCache();
    const sources = new Sources(), {latest:upstreamLatest,snapshots} = await sources.latest();
    let countSummary=null,latest=upstreamLatest;
    try{
      const response=await fetch(new URL('runtime-counts.json',scriptBase),{cache:'no-cache'});
      if(response.ok){
        const summary=jsonBytes(await bounded(response,1024*1024));
        if(summary.version===1&&/^[a-f0-9]{40}$/.test(summary.revision)&&summary.counts){
          countSummary=summary;
          const built=snapshots.find(snapshot=>snapshot.commitSha===summary.revision);
          if(built&&Number.isSafeInteger(built.openRs2?.id))latest=built;
        }
      }
    }catch{/* Metadata errors are reported by the requested page. */}
    const manifest = {repository:'Joshua-F/rs3-dumps',revision:latest.commitSha,cache:latest.openRs2.id,built:latest.date,date:latest.date,chunkSize:128,counts:{},runtime:true};
    runtime = {sources, latest, snapshots, manifest, countSummary, histories:new HistoryPacks(sources), sprites:new Sprites(sources), recordings:new Recordings(sources), referenceCounts:new ReferenceCounts(scriptBase), referenceIndex:new ReferenceIndex(scriptBase), publishedReferences, configIndex:new ConfigIndex(scriptBase), preparedViews:new PreparedViews(scriptBase)};
    return runtime;
  })();
  // Attach a handler immediately; the UI reports failures when it awaits ready.
  ready.catch(()=>{});
  let worker, serial = 0;
  const pending = new Map(), indexCache = new Map(), imageCache = new Map();
  const status = message => {
    let target=document.getElementById('runtime-status');
    if(!message){target?.remove();return;}
    if(!target){target=document.createElement('p');target.id='runtime-status';target.className='muted';target.setAttribute('role','status');document.querySelector('.app-header').append(target);}
    target.textContent=message;
  };
  async function request(operation,page,identifier,onProgress) {
    const {manifest}=await ready;
    if(!worker){
      worker=new Worker(new URL('runtime-worker.mjs',scriptBase),{type:'module'});
      worker.onmessage=({data})=>{const request=pending.get(data.id);if(!request)return;if(data.progress){if(request.onProgress)request.onProgress(data.progress);else status(data.progress.message+(data.progress.received?` ${(data.progress.received/1048576).toFixed(1)} MiB`:''));return;}pending.delete(data.id);if(!request.onProgress)status('');data.error?request.reject(Error(data.error)):request.resolve(data.data);};
      worker.onerror=()=>{for(const p of pending.values())p.reject(Error('The config worker stopped. Reload to retry.'));pending.clear();worker.terminate();worker=null;};
    }
    return new Promise((resolve,reject)=>{const id=++serial;pending.set(id,{resolve,reject,onProgress});worker.postMessage({id,operation,page,identifier,sha:manifest.revision});});
  }
  async function call(operation,page,identifier,onProgress) {
    const {manifest}=await ready;
    if(operation==='unpack')return request(operation,page,identifier,onProgress);
    return resultCache.load(`${manifest.revision}:${operation}:${page}:${JSON.stringify(identifier??'')}`,()=>request(operation,page,identifier,onProgress));
  }
  async function listingIndex(page) {
    const {manifest,referenceCounts,configIndex}=await ready;
    const counts=resultCache.load(`${manifest.revision}:reference-counts:${page}:v1`,async()=>
      await referenceCounts.load(manifest.revision,page) ?? Promise.reject(Error('Reference counts are not built for this snapshot.')));
    const listing=resultCache.load(`${manifest.revision}:listing-index:${page}:v2`,async()=>{const rows=await configIndex.index(manifest.revision,page);if(rows===undefined)throw Error('The config index is not built for this snapshot.');return rows;});
    const [index,summary]=await Promise.all([listing,counts.catch(error=>({error:error.message}))]);
    const rows=index.filter(row=>!row.historicalOnly).map(row=>({...row}));
    try {
      if(summary.error)throw Error(summary.error);
      const {applyReferenceCounts}=await import(new URL('runtime-references.mjs',scriptBase));
      applyReferenceCounts(rows,summary);
    }catch(error){for(const row of rows){row.refs=null;row.refsError=error.message;}}
    return rows;
  }
  async function databaseChunk(number) {
    const {manifest,configIndex}=await ready;
    try {
      return await resultCache.load(`${manifest.revision}:database-grid:${number}:v1`,async()=>{
        const records=await configIndex.databaseChunk(manifest.revision,number);
        if(records===undefined)throw Error('This snapshot has no published database row chunks.');
        return records;
      });
    }catch{
      const {manifest,preparedViews}=await ready;const records=await preparedViews.chunk(manifest.revision,'dbrows',number);if(records===undefined)throw Error('Database rows are not built for this snapshot.');return records;
    }
  }
  async function preparedDetail(page,id){
    const {manifest,preparedViews}=await ready;
    return resultCache.load(`${manifest.revision}:prepared-detail:${page}:${id}:v1`,async()=>{
      const detail=await preparedViews.detail(manifest.revision,page,id);
      if(detail===undefined)throw Error('Config views are not built for this snapshot. Rebuild the site to publish them.');return detail;
    });
  }
  let renderPage, view = 0;
  const pageAssets = new Map();
  function installNavigation(render) {
    renderPage=render;
    if(installNavigation.installed)return;
    installNavigation.installed=true;
    document.addEventListener('click',event=>{
      if(event.defaultPrevented||event.button!==0||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
      const anchor=event.target.closest?.('a[href]');
      if(!anchor||anchor.target||anchor.hasAttribute('download'))return;
      const target=new URL(anchor.href,location.href);
      if(target.origin!==location.origin||!/(?:\/|\/index\.html)$/.test(target.pathname))return;
      if(target.pathname===location.pathname&&target.search===location.search&&target.hash)return;
      event.preventDefault();void go(target);
    });
    window.addEventListener('popstate',()=>{window.Rs3Media?.dispose?.();void renderPage();});
  }
  async function go(value) {
    const url=new URL(value,location.href);
    if(url.origin!==location.origin||!renderPage){location.href=url.href;return;}
    window.Rs3Media?.dispose?.();
    history.pushState(null,'',url);window.scrollTo(0,0);return renderPage();
  }
  const node=(tag,text,className)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(className)n.className=className;return n;};
  function errorBox(container,error,retry){const p=node('p',error.message,'error');p.setAttribute('role','alert');container.append(p);if(retry){const b=node('button','Retry');b.type='button';b.onclick=()=>{container.replaceChildren();retry();};container.append(b);}}
  async function historyInto(page,id,container,render) {
    const {histories,manifest,snapshots,sources}=await ready;
    const suffix=window.Rs3Runtime.configTypes[page];if(!suffix)return;
    const body=node('div');body.append(node('p','Loading record history…','muted'));container.append(body);
    async function load(){
      try {
        const publication=await sources.publication();
        const version=publication.sources['timelines/v1/rs3/current.json']?.sha256??manifest.revision;
        const result=await resultCache.load(`${manifest.revision}:history:${version}:${page}:${id}`,()=>histories.timeline(suffix,id));
        if(!container.isConnected)return;
        const published=new Set(result.revisions?.map(r=>r.sha)),missing=snapshots.filter(s=>!published.has(s.commitSha));
        const coverage=result.missing?'This record has no published timeline.':`Published history: ${result.from} to ${result.through}. ${result.excluded?`${result.excluded} upstream revisions excluded. `:''}${missing.length?`${missing.length} catalogue snapshots are outside this history index. `:''}${result.head!==manifest.revision?'History has not reached the latest cache.':''}`;
        const {rendererHistory}=await import(new URL('runtime-history.mjs',scriptBase));
        const {entry,info}=rendererHistory(result,page,coverage);
        body.replaceChildren();await render(entry,info,body);
      }catch(error){body.replaceChildren();errorBox(body,error,load);}
    }
    await load();
  }
  async function spriteUrl(id,frame=0,cache) {
    const r=await ready;cache??=r.manifest.cache;const key=`${cache}/${id}/${frame}`;
    if(!imageCache.has(key))imageCache.set(key,(async()=>{
      const result=await r.sprites.frame(cache,id.includes('/')?id:id+'/0',frame),canvas=document.createElement('canvas');canvas.width=result.canvasWidth;canvas.height=result.canvasHeight;
      canvas.getContext('2d').putImageData(new ImageData(result.rgba,result.width,result.height),result.x,result.y);
      return new Promise((resolve,reject)=>canvas.toBlob(b=>b?resolve(URL.createObjectURL(b)):reject(Error('Could not render sprite.')),'image/png'));
    })().catch(e=>{imageCache.delete(key);throw e;}));
    // Limit retained decoded images independently of the browser HTTP cache.
    while(imageCache.size>100){const oldest=imageCache.keys().next().value;imageCache.get(oldest).then(URL.revokeObjectURL).catch(()=>{});imageCache.delete(oldest);}
    return imageCache.get(key);
  }
  const imageObserver=typeof IntersectionObserver==='function'?new IntersectionObserver(entries=>{for(const e of entries)if(e.isIntersecting){imageObserver.unobserve(e.target);hydrateImage(e.target);}}):null;
  async function hydrateImage(image){const source=image.dataset.runtimeSprite;try{image.src=await spriteUrl(source);image.removeAttribute('data-runtime-sprite');}catch(error){image.removeAttribute('src');image.alt=`Sprite ${source} unavailable: ${error.message}`;image.title=image.alt;}}
  function watchImages(root){const images=[...(root.matches?.('img[src^="runtime-sprite:"]')?[root]:[]),...root.querySelectorAll?.('img[src^="runtime-sprite:"]')??[]];for(const image of images){image.dataset.runtimeSprite=image.getAttribute('src').slice(15);image.removeAttribute('src');image.onerror=null;if(imageObserver)imageObserver.observe(image);else hydrateImage(image);}}
  new MutationObserver(records=>{for(const record of records)for(const added of record.addedNodes)if(added.nodeType===1)watchImages(added);}).observe(document.documentElement,{subtree:true,childList:true});
  window.addEventListener('pagehide',()=>{worker?.terminate();for(const p of imageCache.values())p.then(URL.revokeObjectURL).catch(()=>{});});
  window.Rs3Runtime={
    ready,call,status,node,errorBox,spriteUrl,historyInto,go,installNavigation,
    async searchIndex(page){const {manifest,configIndex}=await ready;const rows=await configIndex.index(manifest.revision,page);if(rows===undefined)throw Error('Listing search is unavailable for this type.');return rows;},
    async *searchRecords(page,signal){const {manifest,configIndex}=await ready;yield* configIndex.searchRecords(manifest.revision,page,signal);},
    async count(page){
      const {manifest,sources,countSummary}=await ready;
      const publicationPath=page==='sprites'?'sprites/rs3/v1/release.json.gz':['sounds','music','jingles'].includes(page)?'audio/rs3/v1/catalog.json':null;
      const version=publicationPath?(await sources.publication()).sources[publicationPath]?.sha256??'unpublished':'';
      return resultCache.load(`${manifest.revision}:count:${page}:${version}`,async()=>{
        const [{snapshotCount},summary]=await Promise.all([
          import(new URL('runtime-counts.mjs',scriptBase)),
          this.asset('count-summary',async()=>countSummary),
        ]);
        const matchingSummary=publicationPath&&summary?.sources?.[publicationPath]!==version?null:summary;
        return snapshotCount(matchingSummary,manifest.revision,page,async()=>{
          const kinds={sounds:'effect',music:'music',jingles:'jingle'};
          if(page==='sprites'||kinds[page]){
            const rows=await this.assetIndex(page);
            return rows.length;
          }
          if(indexCache.has(page))return(await indexCache.get(page)).length;
          const rows=await (await ready).configIndex.index(manifest.revision,page);if(rows===undefined)throw Error('Counts are not built for this snapshot.');return rows.length;
        });
      });
    },
    beginView(){return ++view;},isCurrent(token){return token===view;},
    asset(key,producer){if(!pageAssets.has(key))pageAssets.set(key,Promise.resolve().then(producer).catch(error=>{pageAssets.delete(key);throw error;}));return pageAssets.get(key);},
    async assetIndex(page){
      const {manifest,configIndex}=await ready;
      return this.asset(`built-assets/${manifest.revision}/${page}`,async()=>{
        const rows=await configIndex.index(manifest.revision,page);
        if(rows===undefined)throw Error('Asset lists are not built for this snapshot. Rebuild the site to publish them.');return rows;
      });
    },
    async assetReferenceCounts(page){
      if(!['sprites','sounds','music','jingles'].includes(page))throw Error('Unsupported asset reference type.');
      const {manifest,referenceCounts}=await ready;
      return this.asset(`asset-reference-counts/${manifest.revision}/${page}`,async()=>{
        const result=await referenceCounts.load(manifest.revision,page);
        if(!result)throw Error('Asset references are unavailable for this snapshot.');return result;
      });
    },
    spriteReferenceCounts(){return this.assetReferenceCounts('sprites');},
    spriteReferences(identities,container,onResult){return this.assetReferences('sprites',identities,container,onResult);},
    async assetReferences(page,identities,container,onResult){
      const progress=node('p','Loading references…','muted'),results=node('div');
      progress.setAttribute('role','status');container.append(progress,results);
      const load=async()=>{
        try{
          const {manifest,configIndex}=await ready;
          const helpers=await import(new URL('runtime-references.mjs',scriptBase));
          const references=await helpers[page==='sprites'?'spriteReferences':'assetReferences'](identities,await this.assetReferenceCounts(page),async source=>{const rows=await configIndex.index(manifest.revision,source);if(rows===undefined)throw Error('Reference names are not built for this snapshot.');return rows;});
          if(!container.isConnected)return;progress.hidden=true;results.replaceChildren();onResult({references,complete:true},results);
        }catch(error){if(container.isConnected){progress.hidden=true;results.replaceChildren();errorBox(results,error,load);}}
      };
      await load();
    },
    async historicalIds(page){const r=await ready,suffix=this.configTypes[page];if(!suffix)return[];const prefix=`config/dump.${suffix}/`;const keys=await r.histories.keys(prefix,undefined,count=>status(`Loading historical IDs… ${count} index pages`));status('Historical IDs ready');return keys.map(key=>Number(key.slice(prefix.length))).filter(Number.isSafeInteger);},
    configTypes:{params:'param',achievements:'achievement',dbtables:'dbtable',dbrows:'dbrow',idkits:'idk',invs:'inv',items:'obj',npcs:'npc',structs:'struct',enums:'enum',quests:'quest',varplayerbits:'varbit',scenery:'loc',cursors:'cursor',quickchatcategories:'quickchatcat',quickchatphrases:'quickchatphrase',varplayers:'varp',mapelements:'mel',mapsceneicons:'msi',animationsets:'bas',sequences:'seq',spoteffects:'spot',hitsplats:'hitmark',healthbars:'headbar'},
    async json(path){
      if(path==='data/manifest.json')return(await ready).manifest;
      const match=/^data\/([^/]+)\/([^/]+)\.json$/.exec(path);
      if(!match)throw Error('Unsupported streamed data path: '+path);
      const[,page,file]=match;
      if(file==='index'){
        if(!indexCache.has(page))indexCache.set(page,listingIndex(page).catch(e=>{indexCache.delete(page);throw e;}));
        return indexCache.get(page);
      }
      const r=await ready;
      if(file.startsWith('field-')){
        const id=decodeURIComponent(file.slice(6));return{[id]:await preparedDetail(page,id)};
      }
      const query=new URLSearchParams(location.search),id=query.get('id');
      if(query.get('type')===page&&id!==null&&Math.floor(Number(id)/128)===Number(file))return{[id]:await preparedDetail(page,id)};
      if(page==='dbrows')return databaseChunk(Number(file));
      const records=await r.preparedViews.chunk(r.manifest.revision,page,Number(file));
      if(records===undefined)throw Error('Config details are not built for this snapshot.');return records;
    },
    async rowPage(paging,number){
      const {manifest,preparedViews,referenceIndex}=await ready;
      if(paging.storage!=='reference-index')return preparedViews.rows(manifest.revision,paging,number);
      const ref=paging.pages[number];if(!ref)throw Error('Missing row page.');
      const data=await referenceIndex.object(ref);if(data.revision!==manifest.revision||!Array.isArray(data.rows))throw Error('Row page snapshot mismatch.');return data.rows;
    },
    async references(page,id,container,onResult){
      const progress=node('p','Loading references…','muted'),results=node('div');
      progress.setAttribute('role','status');container.append(progress,results);
      try {
        const {manifest,referenceIndex,publishedReferences}=await ready;
        const result=await publishedReferences(referenceIndex,resultCache,manifest.revision,page,id);
        if(!container.isConnected)return;
        progress.hidden=true;onResult(result,results);return;
      }catch{/* Newer snapshots can still use the incremental scan below. */}
      // A verified zero count is complete: avoid downloading any source dumps.
      try {
        const {manifest,referenceCounts}=await ready,summary=await referenceCounts.load(manifest.revision,page);
        if(!container.isConnected)return;
        if(summary?.counts[id]===0){progress.hidden=true;onResult({references:[],uses:[],complete:true},results);return;}
      }catch{/* The normal reference loader reports source errors below. */}
      progress.hidden=true;
      errorBox(results,Error('References are not built for this snapshot. Rebuild the site to publish them.'));

    },
  };
})();
