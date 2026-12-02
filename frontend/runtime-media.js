(() => {
  if(!window.Rs3Runtime)return;
  const api=window.Rs3Runtime,{node,errorBox}=api;
  const TYPES={sprites:'Sprites',sounds:'Sounds',music:'Music',jingles:'Jingles'};
  const KINDS={sounds:'effect',music:'music',jingles:'jingle'};
  function heading(type,id,container,name){
    const text=id===null?TYPES[type]:`${type.toUpperCase()} #${id}${name?': '+name:''}`;
    const title=container.querySelector('h1')??container.appendChild(node('h1'));
    title.textContent=text;document.title=`${text} · RS3 cache configs`;
  }
  const link=(type,id,text)=>{const a=node('a',text);a.href='index.html?'+new URLSearchParams(id===undefined?{type}:{type,id});return a;};
  let assetModule;
  const spriteAssets=()=>assetModule??=import('./runtime-assets.mjs');
  function mergeSprites(){
    const value=new URLSearchParams(location.search).get('merge');if(value==='1'||value==='0')return value==='1';
    try{return localStorage.getItem('rs3.merge-sprite-atlases')==='1';}catch{return false;}
  }
  function rememberMerge(value){
    try{localStorage.setItem('rs3.merge-sprite-atlases',value?'1':'0');}catch{}
    const url=new URL(location.href);url.searchParams.set('merge',value?'1':'0');history.replaceState(null,'',url);
  }
  function spriteLink(id,text,merge){const target=link('sprites',id,text),url=new URL(target.href);url.searchParams.set('merge',merge?'1':'0');target.href=url.href;return target;}
  function mergeControl(container,change){
    const label=node('label',undefined,'sprite-merge-control'),input=node('input');input.type='checkbox';input.checked=mergeSprites();input.setAttribute('aria-label','Merge sprites into atlases');
    label.append(input,document.createTextNode('Merge sprites into atlases'));container.append(label);
    input.onchange=async()=>{rememberMerge(input.checked);await change(input.checked);};return input;
  }
  let controller=new AbortController();
  const viewCleanup=[];
  let activeAudio;
  window.addEventListener('pagehide',()=>{controller.abort();activeAudio?.();for(const cleanup of viewCleanup.splice(0))cleanup();});
  function spriteDimensions(frame){
    if(!frame.width||!frame.height)return `Fully transparent · canvas ${frame.canvasWidth} × ${frame.canvasHeight}`;
    return `${frame.width} × ${frame.height} · offset ${frame.x}, ${frame.y}${frame.width!==frame.canvasWidth||frame.height!==frame.canvasHeight?` · canvas ${frame.canvasWidth} × ${frame.canvasHeight}`:''}`;
  }
  async function spriteBlob(frame){
    const canvas=document.createElement('canvas');canvas.width=Math.max(1,frame.width);canvas.height=Math.max(1,frame.height);
    try{
      if(frame.width&&frame.height)canvas.getContext('2d').putImageData(new ImageData(frame.rgba,frame.width,frame.height),0,0);
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      if(!blob)throw Error('Could not render sprite PNG.');return blob;
    }finally{canvas.width=canvas.height=0;}
  }
  async function spriteFrameBlob(frame){
    // Individual downloads retain the original canvas and offsets, including empty frames.
    const rgba=new Uint8ClampedArray(frame.canvasWidth*frame.canvasHeight*4);
    for(let y=0;y<frame.height;y++)rgba.set(frame.rgba.subarray(y*frame.width*4,(y+1)*frame.width*4),((frame.y+y)*frame.canvasWidth+frame.x)*4);
    return spriteBlob({width:frame.canvasWidth,height:frame.canvasHeight,rgba});
  }
  function spriteExports(preview,controls,cleanups){
    const download=node('button','Export PNG'),errors=node('div',undefined,'sprite-export-errors');
    download.type='button';download.disabled=true;
    controls.append(download);controls.after(errors);
    let state,version=0,disposed=false,busy=false;
    const downloads=new Map();
    cleanups.push(()=>{disposed=true;version++;state=null;for(const [url,timer] of downloads){clearTimeout(timer);URL.revokeObjectURL(url);}downloads.clear();});
    async function save(){
      if(!state||busy||disposed)return;const selected=state,token=version;busy=true;download.disabled=true;errors.replaceChildren();
      const progress=node('p','Exporting PNG…','muted');progress.setAttribute('role','status');errors.append(progress);
      try{
        const blob=selected.native?await selected.native():selected.exportFrame?await selected.exportFrame():selected.blob;
        if(!blob||disposed||token!==version||!preview.isConnected)return;
        const url=URL.createObjectURL(blob),a=node('a');a.href=url;a.download=selected.filename+'.png';preview.append(a);a.click();a.remove();
        const timer=setTimeout(()=>{URL.revokeObjectURL(url);downloads.delete(url);},1000);downloads.set(url,timer);
      }catch(error){if(!disposed&&token===version)errorBox(errors,error);}
      finally{progress.remove();busy=false;download.disabled=!state||disposed;}
    }
    download.onclick=save;
    return{
      clear(){version++;state=null;download.disabled=true;errors.replaceChildren();},
      set(_frame,options){
        version++;state=options;errors.replaceChildren();
        download.disabled=busy;
      },
    };
  }
  function spriteTools(preview,image,cleanups,viewLabel){
    const controls=node('div',undefined,'toolbar sprite-tools'),stage=node('div',undefined,'sprite-inspection-stage');
    const zoom=node('select'),background=node('select'),colour=node('input');
    const field=(text,input)=>{const label=node('label',text+' ');input.setAttribute('aria-label',text);label.append(input);return label;};
    for(const [value,text] of [['fit','Fit'],['1','1×'],['2','2×'],['4','4×'],['8','8×'],['16','16×']]){const option=node('option',text);option.value=value;zoom.append(option);}
    for(const [value,text] of [['checker','Checkerboard'],['dark','Dark'],['light','Light'],['black','Black'],['custom','Custom']]){const option=node('option',text);option.value=value;background.append(option);}
    colour.type='color';colour.value='#808080';colour.hidden=true;colour.setAttribute('aria-label','Custom sprite background');
    if(viewLabel)controls.append(viewLabel);
    controls.append(field('Pixel zoom',zoom),field('Background',background),colour);
    const inspector=node('div',undefined,'sprite-pixel-inspector'),swatch=node('span',undefined,'sprite-pixel-swatch'),readout=node('output','Move over the image to inspect a pixel.');
    readout.setAttribute('aria-live','off');swatch.setAttribute('aria-hidden','true');
    inspector.append(swatch,readout);
    image.before(controls,stage);stage.append(image);stage.after(inspector);stage.dataset.background='checker';
    const exports=spriteExports(preview,controls,cleanups);
    image.tabIndex=0;image.setAttribute('aria-label','Sprite pixels; use arrow keys to inspect');image.draggable=false;
    let state,x=0,y=0;
    cleanups.push(()=>{state=null;});
    function sizing(){
      image.style.width=state&&zoom.value!=='fit'?`${state.frame.width*Number(zoom.value)}px`:'';
      image.style.maxWidth=zoom.value==='fit'?'100%':'none';
    }
    function inspect(){
      if(!state||!state.frame.width||!state.frame.height)return;
      const {frame}=state;
      if(x<0||y<0||x>=frame.width||y>=frame.height){readout.textContent='Coordinates are outside the preview.';swatch.style.backgroundColor='transparent';return;}
      const [r,g,b,a]=frame.rgba.subarray((y*frame.width+x)*4,(y*frame.width+x+1)*4);
      const hex='#'+[r,g,b,a].map(value=>value.toString(16).padStart(2,'0')).join('').toUpperCase();
      readout.textContent=`${frame.scale<1?'Preview pixel':'Pixel'} (${x+(frame.x??0)}, ${y+(frame.y??0)}) · ${hex} · RGBA (${r}, ${g}, ${b}, ${a}) · alpha ${a}/255 (${Math.round(a/255*10000)/100}%)`;
      swatch.style.backgroundColor=`rgba(${r},${g},${b},${a/255})`;
    }
    zoom.onchange=sizing;
    background.onchange=()=>{stage.dataset.background=background.value;colour.hidden=background.value!=='custom';stage.style.backgroundColor=background.value==='custom'?colour.value:'';};
    colour.oninput=()=>{stage.style.backgroundColor=colour.value;};
    image.onpointermove=event=>{
      if(!state||image.hidden)return;const rect=image.getBoundingClientRect();if(!rect.width||!rect.height)return;
      x=Math.floor((event.clientX-rect.left)*state.frame.width/rect.width);
      y=Math.floor((event.clientY-rect.top)*state.frame.height/rect.height);inspect();
    };
    image.onkeydown=event=>{
      const delta={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[event.key];
      if(!delta||!state||image.hidden)return;event.preventDefault();
      x=Math.max(0,Math.min(state.frame.width-1,x+delta[0]));
      y=Math.max(0,Math.min(state.frame.height-1,y+delta[1]));inspect();
    };
    return{
      clear(){state=null;exports.clear();readout.textContent='No pixel selected.';swatch.style.backgroundColor='transparent';},
      set(frame,options){
        state={frame};exports.set(frame,options);sizing();
        x=y=0;
        if(frame.width&&frame.height)inspect();else readout.textContent='Fully transparent frame; no visible pixels. The PNG retains the original canvas.';
      },
    };
  }
  function spritePreview(id,cache,container,{value=null,historical=false,onSelect=()=>{},loadSource,cleanups=viewCleanup}={}){
    const image=node('img');image.className=historical?'historical-sprite':'asset-sprite';
    const preview=node('div',undefined,historical?'sprite-history-preview':'asset-preview'),status=node('p','Loading sprite…','muted'),errors=node('div');
    const select=historical?null:node('select'),viewLabel=select?node('label','View '):null;status.setAttribute('role','status');
    if(select){select.setAttribute('aria-label','Sprite view');select.disabled=true;viewLabel.hidden=true;viewLabel.append(select);}
    if(historical){const stage=node('div',undefined,'sprite-history-stage');stage.append(image);preview.append(stage);}
    else preview.append(image);
    preview.append(status,errors);container.append(preview);
    let tools;
    if(historical){
      const footer=node('div',undefined,'sprite-history-footer'),controls=node('div',undefined,'toolbar sprite-history-exports');
      status.replaceWith(footer);footer.append(status,controls);tools=spriteExports(preview,controls,cleanups);
    }
    else tools=spriteTools(preview,image,cleanups,viewLabel);
    let source,imageUrl,sheetCache,serial=0,disposed=false,first,decodeSprite,spriteSheet,trimSprite,desired=value;
    cleanups.push(()=>{disposed=true;serial++;sheetCache=null;if(imageUrl)URL.revokeObjectURL(imageUrl);});
    async function show(){
      const token=++serial,sheet=desired==='sheet',current=()=>!disposed&&token===serial&&container.isConnected;
      errors.replaceChildren();tools?.clear();
      if(!sheet&&Number(desired)>=first.frames){
        image.hidden=true;status.textContent=`Sprite ${desired} is not available in this revision.`;return;
      }
      status.textContent=sheet?'Drawing sheet…':'Loading sprite…';
      try{
        let blob,description,width,height,frame;
        if(sheet&&sheetCache){({blob,description,width,height,frame}=sheetCache);}
        else{
          frame=sheet?await spriteSheet(source.bytes,{isCurrent:current,onProgress:(done,total)=>{if(current())status.textContent=`Drawing sheet… ${done}/${total}`;}}):trimSprite(Number(desired)===0?first:decodeSprite(source.bytes,Number(desired)));
          if(!frame||!current())return;
          blob=await spriteBlob(frame);
          width=frame.width;height=frame.height;
          description=sheet?`${frame.width} × ${frame.height} · ${frame.frames} ${frame.frames===1?'sprite':'sprites'} · ${frame.columns} columns${frame.scale<1?' · scaled to fit':''}`:spriteDimensions(frame);
          if(sheet&&current())sheetCache={blob,description,width,height,frame:historical?{width,height,scale:frame.scale}:frame};
        }
        if(!current())return;
        const next=URL.createObjectURL(blob),previous=imageUrl;imageUrl=next;image.src=next;image.hidden=!width||!height;
        if(historical)image.style.width=`min(100%, ${Math.min(width*2,height?144*width/height:0)}px)`;
        if(previous)URL.revokeObjectURL(previous);
        image.classList.toggle('asset-sprite-sheet',sheet);const name=historical?'Historical sprite':`Sprite ${id}`;image.alt=sheet?`${historical?'Historical sprite sheet':`Sprite sheet ${id}`}, all ${first.frames} ${first.frames===1?'sprite':'sprites'}`:`${name}, sprite ${desired}`;
        image.title=sheet?'Sprites run left to right, then top to bottom':'';status.textContent=description;
        const frameIndex=Number(desired);
        tools?.set(frame,{blob,filename:`sprite-${id.replaceAll('/','-')}-cache-${cache}-${sheet?'sheet':'frame-'+desired}`,
          exportFrame:sheet?null:()=>spriteFrameBlob(decodeSprite(source.bytes,frameIndex)),
          native:sheet&&frame.scale<1?async()=>{const native=await spriteSheet(source.bytes,{native:true,isCurrent:current});return native? spriteBlob(native):null;}:null});
      }catch(error){if(current()){status.textContent='Sprite preview unavailable.';errorBox(errors,error);}}
    }
    async function setSelection(next){
      desired=String(next);if(!first||disposed)return;
      if(select)select.value=desired;await show();
    }
    if(select)select.onchange=async()=>{desired=select.value;onSelect(desired);await show();};
    async function load(){
      status.textContent='Loading sprite…';errors.replaceChildren();if(select)select.disabled=true;
      try{
        source=await loadSource(cache,id);({decodeSprite,spriteSheet,trimSprite}=await spriteAssets());first=decodeSprite(source.bytes);
        if(disposed)return;
        if(desired===null){desired=first.frames>1?'sheet':'0';onSelect(desired);}
        if(select){
          viewLabel.hidden=first.frames<=1;
          select.replaceChildren();const sheet=node('option','Sheet');sheet.value='sheet';select.append(sheet);
          for(let i=0;i<first.frames;i++){const option=node('option',`Sprite ${i}`);option.value=String(i);select.append(option);}
          select.disabled=false;
        }
        await setSelection(desired);
      }catch(error){if(!disposed){status.textContent='Sprite preview unavailable.';errorBox(errors,error,load);}}
    }
    return{ready:load(),setSelection};
  }
  async function spriteHistory(id,container,{selection,loadSource,heading=true,note='History previews follow the sprite view selected above.',cleanups=viewCleanup,signal=controller.signal}){
    if(!container.isConnected)return;
    const{sprites,manifest}=await api.ready;
    if(heading)container.append(node('h2','Sprite history'));if(note)container.append(node('p',note,'muted'));
    const output=node('div');container.append(output);
    async function load(){
      if(!container.isConnected||signal.aborted)return;
      output.replaceChildren(node('p','Loading sprite history…','muted'));
      try{
        const history=await sprites.history(manifest.cache,id,signal),{spriteHistoryChanges}=await spriteAssets();if(!container.isConnected||signal.aborted)return;
        const events=spriteHistoryChanges(history.events);
        output.replaceChildren();output.append(node('p',`Published history through ${history.through}.${history.unavailable?` ${history.unavailable} snapshots have unavailable sprite coverage.`:''}`,'muted'));
        if(!events.length){output.append(node('p',history.events.length?'No appearance changes are recorded in the published history.':'No identity-linked events are published for this sprite.','muted'));return;}
        const grid=node('div',undefined,'sprite-history-grid');output.append(grid);
        const pending=[],loads=new WeakMap();let running=0,disposed=false;
        const pump=()=>{
          while(!disposed&&!signal.aborted&&running<4&&pending.length){
            const start=pending.shift();running++;Promise.resolve().then(start).finally(()=>{running--;pump();});
          }
        };
        const observer=typeof IntersectionObserver==='function'?new IntersectionObserver(entries=>{
          for(const entry of entries)if(entry.isIntersecting){observer.unobserve(entry.target);pending.push(loads.get(entry.target));}
          pump();
        },{rootMargin:'200px'}):null;
        cleanups.push(()=>{disposed=true;observer?.disconnect();pending.length=0;});
        for(const event of [...events].reverse()){
          const card=node('article',undefined,'sprite-history-card');
          const thumbnail=node('div'),date=node('time',event.revision.date),title=node('h3');
          date.dateTime=String(event.revision.date).slice(0,10);
          title.append(date,node('span',{added:'Added',removed:'Removed',modified:'Modified'}[event.kind],`history-kind history-${event.kind}`),node('span',`Revision ${event.revision.revision??'?'}`,'sprite-history-revision'));
          card.append(title,thumbnail);
          grid.append(card);
          let preview;
          const follow=value=>{if(preview)void preview.setSelection(value);};
          selection.listeners.add(follow);cleanups.push(()=>selection.listeners.delete(follow));
          if(event.flags&8){thumbnail.append(node('p','This sprite is absent in this revision.','sprite-history-stage muted'));continue;}
          thumbnail.append(node('p','Preview loads when in view.','sprite-history-stage muted'));
          const start=async()=>{
            if(disposed||signal.aborted||!card.isConnected)return;
            thumbnail.replaceChildren();
            preview=spritePreview(event.identity,event.revision.cache,thumbnail,{value:selection.value,historical:true,loadSource,cleanups});await preview.ready;
          };
          if(observer){loads.set(card,start);observer.observe(card);}else pending.push(start);
        }
        pump();
      }catch(error){if(container.isConnected&&!signal.aborted){output.replaceChildren();errorBox(output,error,load);}}
    }
    await load();
  }
  function spriteReferenceSection(identities,container,renderReferences){
    const section=node('section');container.append(section);
    return api.spriteReferences(identities,section,(result,target)=>{
      target.replaceChildren();renderReferences(result.references,target,result.complete);
    });
  }
  async function sprite(id,container,renderReferences){
    if(!/^\d+(?:\/\d+)?$/.test(id))throw Error('Enter a sprite group ID or group/file ID.');
    const headingId=id;
    id=id.includes('/')?id:id+'/0';const{sprites,manifest}=await api.ready;
    const sources=new Map(),selection={value:'0',version:0,listeners:new Set()},signal=controller.signal;
    viewCleanup.push(()=>sources.clear());
    const loadSource=(cache,identity)=>{
      identity=String(identity);if(!identity.includes('/'))identity+='/0';const key=cache+'/'+identity;
      if(!sources.has(key))sources.set(key,Promise.resolve().then(()=>sprites.source(cache,identity,signal)).catch(error=>{sources.delete(key);throw error;}));
      return sources.get(key);
    };
    if(mergeSprites()){
      const status=node('p','Loading atlas…','muted');container.append(status);
      try{
        const group=await api.asset(`sprite-atlas/${manifest.cache}/${id}`,()=>sprites.atlas(manifest.cache,id,signal));
        if(!container.isConnected)return;status.remove();
        if(group){
          heading('sprites',headingId,container,group.name);
          await renderAtlas(group,manifest.cache,container,loadSource,id,renderReferences);return;
        }
      }catch(error){status.remove();errorBox(container,error);}
    }
    const preview=spritePreview(id,manifest.cache,container,{loadSource,onSelect:value=>{selection.value=value;selection.version++;for(const follow of selection.listeners)follow(value,selection.version);}});
    await preview.ready;await spriteHistory(id,container,{selection,loadSource,note:selection.value==='0'?'History of this sprite.':undefined});
    await spriteReferenceSection([id],container,renderReferences);
  }
  async function renderAtlas(group,cache,container,loadSource,initialId=group.id,renderReferences){
    const preview=node('div',undefined,'asset-preview'),label=node('label','View '),select=node('select'),image=node('img',undefined,'asset-sprite'),status=node('p','Loading atlas…','muted'),errors=node('div'),open=node('a','Open sprite and history');
    select.setAttribute('aria-label','Atlas view');select.disabled=true;status.setAttribute('role','status');open.hidden=true;
    label.append(select);preview.append(label,image,status,open,errors);container.append(preview);
    const tools=spriteTools(preview,image,viewCleanup,label);
    const history=node('section'),historyControls=node('div',undefined,'toolbar sprite-history-controls'),historyLabel=node('label','Sprite '),historySelect=node('select'),historyLink=spriteLink(initialId,'Open sprite separately',false);
    historySelect.setAttribute('aria-label','Atlas history sprite');
    for(const member of group.members){const option=node('option',`${member.name} · ${member.id}`);option.value=member.id;historySelect.append(option);}
    historySelect.value=group.members.some(member=>member.id===initialId)?initialId:group.id;
    historyLabel.append(historySelect);historyControls.append(historyLabel,historyLink);history.append(node('h2','Sprite history'),historyControls);container.append(history);
    const selection={value:'sheet',version:0,listeners:new Set()},historyCleanups=[];
    let historyBody,historyAbort;
    const clearHistory=()=>{historyAbort?.abort();for(const cleanup of historyCleanups.splice(0))cleanup();selection.listeners.clear();};
    viewCleanup.push(clearHistory);
    async function loadHistory(){
      clearHistory();historyBody?.remove();historyBody=node('div');history.append(historyBody);historyAbort=new AbortController();
      historyLink.href=spriteLink(historySelect.value,'',false).href;
      await spriteHistory(historySelect.value,historyBody,{selection,loadSource,heading:false,cleanups:historyCleanups,signal:historyAbort.signal,note:'Atlas view shows the selected sprite’s sheet; individual sprite views follow the selection above.'});
    }
    historySelect.onchange=loadHistory;
    let data=[],atlasCache,imageUrl,serial=0,disposed=false;
    const options=new Map();
    viewCleanup.push(()=>{disposed=true;serial++;data=[];atlasCache=null;if(imageUrl)URL.revokeObjectURL(imageUrl);});
    async function show(){
      const token=++serial,current=()=>!disposed&&token===serial&&container.isConnected,isAtlas=select.value==='atlas';
      errors.replaceChildren();tools.clear();
      try{
        let blob,description,alt,frame,exportFrame=null,target=null,empty=false;
        if(isAtlas){({blob,description,frame}=atlasCache);alt=`Sprite atlas ${group.name}, ${atlasCache.sprites} sprites`;}
        else{
          const selected=options.get(select.value);if(!selected)throw Error('Choose an atlas or sprite.');
          const member=data[selected.member],{decodeSprite,trimSprite}=await spriteAssets();frame=trimSprite(decodeSprite(member.bytes,selected.index));
          exportFrame=()=>spriteFrameBlob(decodeSprite(member.bytes,selected.index));
          blob=await spriteBlob(frame);empty=!frame.width||!frame.height;description=`${member.name} · Sprite ${selected.index} · ${spriteDimensions(frame)}`;
          alt=`Sprite ${member.id}, sprite ${selected.index}`;target=spriteLink(member.id,'',false).href;
        }
        if(!current())return;
        open.hidden=target===null;if(target)open.href=target;
        const next=URL.createObjectURL(blob),previous=imageUrl;imageUrl=next;image.src=next;image.alt=alt;
        if(previous)URL.revokeObjectURL(previous);
        image.hidden=empty;
        image.classList.toggle('asset-sprite-atlas',isAtlas);image.title=isAtlas?'Sprites follow their ,n order, with sprites from each sheet in order.':'';status.textContent=description;
        tools.set(frame,{blob,exportFrame,filename:`sprite-${group.id.replaceAll('/','-')}-cache-${cache}-${isAtlas?'atlas':'member-'+select.value.replace(':','-')}`,
          native:isAtlas&&frame.scale<1?async()=>{const {spriteAtlas}=await spriteAssets(),native=await spriteAtlas(data,{native:true,isCurrent:current});return native?spriteBlob(native):null;}:null});
      }catch(error){if(current())errorBox(errors,error,show);}
    }
    async function load(){
      const token=++serial,current=()=>!disposed&&token===serial&&container.isConnected;
      errors.replaceChildren();select.disabled=true;status.textContent='Loading atlas…';
      let next=0,done=0,failed=false;
      const loaded=new Array(group.members.length);
      try{
        await Promise.all(Array.from({length:Math.min(6,group.members.length)},async()=>{
          while(!failed&&current()&&next<group.members.length){
            const index=next++,member=group.members[index];
            try{loaded[index]={...member,bytes:(await loadSource(cache,member.id)).bytes};}
            catch(error){failed=true;throw Error(`${member.name}: ${error.message}`);}
            done++;if(current()&&!failed)status.textContent=`Loading atlas… ${done}/${group.members.length} sprites`;
          }
        }));
        if(!current())return;
        const {spriteAtlas}=await spriteAssets();
        const atlas=await spriteAtlas(loaded,{isCurrent:current,onProgress:(done,total)=>{if(current())status.textContent=`Drawing atlas… ${done}/${total} sprites`;}});
        if(!atlas||!current())return;
        const blob=await spriteBlob(atlas);if(!current())return;
        data=loaded;atlasCache={blob,frame:atlas,sprites:atlas.frames,description:`${atlas.width} × ${atlas.height} · ${atlas.frames} sprites · ${atlas.columns} columns${atlas.scale<1?' · scaled to fit':''}`};
        select.replaceChildren();options.clear();const whole=node('option','Atlas');whole.value='atlas';select.append(whole);
        atlas.members.forEach((member,index)=>{for(let i=0;i<member.frames;i++){
          const option=node('option',member.frames===1?member.name:`${member.name} · Sprite ${i}`);option.value=`${index}:${i}`;options.set(option.value,{member:index,index:i});select.append(option);
        }});
        select.value='atlas';select.disabled=false;await show();
      }catch(error){if(current()){status.textContent='Atlas preview unavailable.';errorBox(errors,error,load);}}
    }
    select.onchange=async()=>{
      const chosen=options.get(select.value);selection.value=chosen?String(chosen.index):'sheet';selection.version++;
      let update;
      if(chosen&&historySelect.value!==data[chosen.member].id){historySelect.value=data[chosen.member].id;update=loadHistory();}
      else for(const follow of selection.listeners)follow(selection.value,selection.version);
      await show();await update;
    };
    await Promise.all([load(),loadHistory(),spriteReferenceSection(group.members.map(member=>member.id),container,renderReferences)]);
  }
  async function recordingHistory(type,id,container){
    if(!container.isConnected)return;
    const heading=node('h2','History'),output=node('div');container.append(heading,output);
    const{recordings,manifest}=await api.ready,signal=controller.signal;
    async function load(){
      output.replaceChildren(node('p','Loading history…','muted'));
      try{
        const history=await recordings.history(manifest.cache,KINDS[type],id,signal);
        const {recordingHistoryChanges}=await spriteAssets();
        if(!container.isConnected||signal.aborted)return;
        const records=history.records.map(record=>({...record,changes:recordingHistoryChanges(record.events)}));
        const total=records.reduce((sum,record)=>sum+record.changes.length,0);
        heading.textContent=`History (${total.toLocaleString()})`;output.replaceChildren();
        if(history.policy)output.append(node('p',history.policy,'muted'));
        if(!total)output.append(node('p',history.missing?'This recording has no published identity-linked timeline.':'No changes recorded in the published history.','muted'));
        for(const record of records){
          if(records.length>1)output.append(node('h3',record.name));
          for(const event of [...record.changes].reverse()){
            const disclosure=node('details',undefined,'history-entry'),summary=node('summary'),date=node('time',event.date);
            date.dateTime=String(event.date).slice(0,10);
            summary.append(date,node('span',{added:'Added',removed:'Removed',modified:'Modified'}[event.kind],`history-kind history-${event.kind}`),document.createTextNode(`Revision ${event.revision??'?'}`));
            disclosure.append(summary);output.append(disclosure);
            let rendered=false;
            disclosure.addEventListener('toggle',()=>{
              if(!disclosure.open||rendered)return;rendered=true;
              if(event.before)disclosure.append(node('p',`${event.before.date} → ${event.date}`,'muted'));
              const before=event.kind==='added'?null:event.before,after=event.kind==='removed'?null:event;
              const fields=[['name','Name'],['format','Format'],['duration','Duration'],['status','Availability'],['path','File']];
              const changes=fields.filter(([key])=>(before?.[key]??null)!==(after?.[key]??null));
              if(changes.length){
                const wrap=node('div',undefined,'table-wrap'),table=node('table',undefined,'history-table'),head=table.createTHead().insertRow(),body=table.createTBody();
                for(const label of ['Field','Before','After'])head.append(node('th',label));
                const text=(event,key)=>{
                  const value=event?.[key];if(value===null||value===undefined)return'null';
                  if(key==='duration')return`${Number(value).toFixed(6).replace(/0+$/,'').replace(/\.$/,'')} s`;
                  if(key==='status')return{available:'Available',missing:'Unavailable',incomplete:'Incomplete',unconfirmed:'Unconfirmed'}[value]??value;
                  return String(value);
                };
                for(const [key,label] of changes){
                  const row=body.insertRow();row.append(node('td',label));
                  for(const [side,value] of [['removed',before],['added',after]]){
                    const cell=row.insertCell(),content=text(value,key);
                    cell.append(content==='null'?document.createTextNode(content):node(side==='removed'?'del':'ins',content,`history-diff-${side}`));
                  }
                }
                wrap.append(table);disclosure.append(wrap);
              }
              if(before?.status==='available'&&after?.status==='available'&&before.fingerprint&&after.fingerprint&&before.fingerprint!==after.fingerprint)disclosure.append(node('p','Audio content changed.','muted'));
              if(event.kind!=='removed'&&event.status==='available'){
                const match=/^(music|jingles|sounds)\/(\d+)\.ogg$/.exec(event.path);
                if(match){
                  recordingPlayer(event.cacheId,match[1]==='sounds'?'effect':match[1]==='jingles'?'jingle':'music',Number(match[2]),disclosure,{label:'Historical recording',duration:event.duration});
                }
              }
            });
          }
        }
        if(history.gaps.length)output.append(node('p',`${history.gaps.length} upstream coverage gaps are recorded; gaps do not establish removal.`,'muted'));
      }catch(error){if(container.isConnected&&!signal.aborted){output.replaceChildren();errorBox(output,error,load);}}
    }
    await load();
  }
  function recordingPlayer(cache,kind,id,container,{manifest=null,label='Recording',duration=0}={}){
    const player=node('div',undefined,'audio-player'),controls=node('div',undefined,'audio-controls');
    player.setAttribute('role','group');player.setAttribute('aria-label',label);
    const play=node('button','Play'),back=node('button','−5 s'),forward=node('button','+5 s');
    for(const button of [play,back,forward])button.type='button';
    back.setAttribute('aria-label','Skip back 5 seconds');forward.setAttribute('aria-label','Skip forwards 5 seconds');
    const seek=node('input'),time=node('span',undefined,'audio-time numeric'),volumeLabel=node('label','Volume '),volume=node('input'),level=node('span','100%','numeric');
    seek.type=volume.type='range';seek.min=volume.min='0';seek.step='any';volume.max='1';volume.step='0.01';volume.value='1';
    seek.setAttribute('aria-label','Playback position');volume.setAttribute('aria-label','Volume');
    volumeLabel.append(volume,level);controls.append(play,back,forward,volumeLabel);
    const timeline=node('div',undefined,'audio-timeline'),errors=node('div');
    timeline.setAttribute('aria-live','off');timeline.append(seek,time);player.append(controls,timeline,errors);container.append(player);
    let context,gain,run,timer,animationFrame=null,disposed=false,position=0,baseTime=null,scheduledEnd=0;
    const sources=new Set(),buffers=new Map();let starts=[],total=Number(duration)||0;
    const clock=value=>{const seconds=Math.floor(Math.max(0,value));return `${Math.floor(seconds/60)}:${String(seconds%60).padStart(2,'0')}`;};
    const current=()=>run&&baseTime!==null?Math.min(scheduledEnd,position+Math.max(0,context.currentTime-baseTime)):position;
    function metadata(value){
      manifest=value;total=manifest.frames/manifest.sampleRate;let start=0;
      starts=manifest.chunks.map(chunk=>{const value=start;start+=chunk.frames/manifest.sampleRate;return value;});
    }
    if(manifest)metadata(manifest);
    function update(){
      const at=current();seek.max=String(total);seek.value=String(at);seek.disabled=!manifest||!total;
      const description=`${clock(at)} of ${clock(total)}`,display=`${clock(at)} / ${clock(total)}`;
      if(seek.getAttribute('aria-valuetext')!==description)seek.setAttribute('aria-valuetext',description);
      if(time.textContent!==display)time.textContent=display;
      const action=run?'Pause':'Play';if(play.textContent!==action)play.textContent=action;play.setAttribute('aria-label',action);
      back.disabled=!manifest||at<=0;forward.disabled=!manifest||at>=total;
    }
    function animate(session){
      if(run!==session)return;
      update();animationFrame=requestAnimationFrame(()=>animate(session));
    }
    function pause(){
      position=current();const previous=run;run=null;previous?.abort.abort();clearInterval(timer);timer=null;
      if(animationFrame!==null)cancelAnimationFrame(animationFrame);animationFrame=null;
      for(const source of sources){source.onended=null;try{source.stop();}catch{}source.disconnect();}sources.clear();baseTime=null;
      if(activeAudio===pause)activeAudio=null;
      update();
    }
    async function pump(session,recordings){
      if(run!==session||session.loading)return;session.loading=true;
      try{
        // Keep only a short window scheduled; seeking loads the target chunk directly.
        while(run===session&&session.index<manifest.chunks.length&&(session.nextTime===null||session.nextTime-context.currentTime<12)){
          const index=session.index,offset=session.offset;let buffer=buffers.get(index);
          if(!buffer){
            const ogg=await recordings.chunk(manifest,index,session.abort.signal,bytes=>api.call('unpack','',bytes));
            if(run!==session)return;
            buffer=await context.decodeAudioData(ogg.buffer.slice(ogg.byteOffset,ogg.byteOffset+ogg.byteLength));
            if(run!==session)return;
          }
          buffers.delete(index);buffers.set(index,buffer);
          // Bound decoded memory even when a long recording is played or scrubbed.
          while(buffers.size>6)buffers.delete(buffers.keys().next().value);
          const length=Math.min(buffer.duration,manifest.chunks[index].frames/manifest.sampleRate,total-starts[index])-offset;
          if(length<=0)throw Error('The recording chunk does not contain the requested audio.');
          if(session.nextTime===null||session.nextTime<context.currentTime){
            position=starts[index]+offset;baseTime=context.currentTime+0.03;session.nextTime=baseTime;
          }
          const source=context.createBufferSource();source.buffer=buffer;source.connect(gain);sources.add(source);
          source.onended=()=>{
            sources.delete(source);source.disconnect();
            if(run===session&&index===manifest.chunks.length-1){pause();position=total;update();}
          };
          source.start(session.nextTime,offset,length);session.nextTime+=length;scheduledEnd=starts[index]+offset+length;
          session.index++;session.offset=0;update();
        }
      }catch(error){if(run===session){pause();errorBox(errors,error);}}
      finally{session.loading=false;}
    }
    async function start(){
      if(disposed||run)return;
      activeAudio?.();errors.replaceChildren();
      if(position>=total)position=0;
      const session={abort:new AbortController(),index:0,offset:0,nextTime:null,loading:false};run=session;activeAudio=pause;scheduledEnd=position;update();
      try{
        if(!context){context=new AudioContext();gain=context.createGain();gain.gain.value=Number(volume.value);gain.connect(context.destination);}
        // Resume inside the click handler so browser gesture requirements are met.
        await context.resume();if(run!==session)return;
        const{recordings}=await api.ready;
        if(!manifest){const value=await recordings.manifest(cache,kind,id,session.abort.signal);if(run!==session)return;metadata(value);}
        if(run!==session)return;
        session.index=starts.findIndex((start,index)=>position<start+manifest.chunks[index].frames/manifest.sampleRate);
        if(session.index<0){pause();return;}session.offset=position-starts[session.index];
        timer=setInterval(()=>{void pump(session,recordings);},100);
        animationFrame=requestAnimationFrame(()=>animate(session));
        await pump(session,recordings);
      }catch(error){if(run===session){pause();errorBox(errors,error);}}
    }
    function move(value){
      const resume=!!run;pause();position=Math.max(0,Math.min(total,value));update();
      if(resume&&position<total)return start();
    }
    play.onclick=()=>run?pause():start();back.onclick=()=>move(current()-5);forward.onclick=()=>move(current()+5);
    seek.oninput=()=>move(Number(seek.value));
    volume.oninput=()=>{const value=Number(volume.value);if(gain)gain.gain.value=value;level.textContent=`${Math.round(value*100)}%`;volume.setAttribute('aria-valuetext',level.textContent);};
    viewCleanup.push(()=>{disposed=true;pause();buffers.clear();if(context)void context.close().catch(()=>{});});update();
  }
  async function audio(type,id,container,renderReferences){
    if(!/^\d+$/.test(id)||!Number.isSafeInteger(Number(id)))throw Error('Enter a valid recording ID.');
    const{recordings,manifest}=await api.ready,kind=KINDS[type];
    try{const recording=await recordings.manifest(manifest.cache,kind,Number(id),controller.signal);if(!container.isConnected)return;container.append(node('p',`${recording.name} · ${(recording.frames/recording.sampleRate).toFixed(1)} seconds · ${recording.sampleRate} Hz`));recordingPlayer(manifest.cache,kind,Number(id),container,{manifest:recording});}catch(e){errorBox(container,e);}
    const history=recordingHistory(type,Number(id),container),section=node('section');container.append(section);
    await Promise.all([history,api.assetReferences(type,[Number(id)],section,(result,target)=>{
      target.replaceChildren();renderReferences(result.references,target,result.complete);
    })]);
  }
  async function listing(type,container){
    const{sprites,recordings,manifest}=await api.ready,loading=node('p','Loading assets…','muted');container.append(loading);
    const report=(done,total)=>{loading.textContent=`Loading assets… ${done} / ${total}`;};
    const [rows,counts]=await Promise.all([
      api.assetIndex(type),
      api.assetReferenceCounts(type).catch(error=>({error:error.message})),
    ]);loading.remove();
    const referenceCount=type==='sprites'?(await import('./runtime-references.mjs')).spriteReferenceCount:null;
    const grouped=type==='sprites'?(await spriteAssets()).groupSpriteAtlases(rows):rows;
    const toolbar=node('form',undefined,'toolbar'),search=node('input'),jump=node('input'),go=node('button','Go to ID');
    search.type='search';search.placeholder='Search ID or name';search.setAttribute('aria-label','Search assets');jump.placeholder='ID';jump.setAttribute('aria-label','Asset ID');go.type='submit';toolbar.append(search,jump,go);container.append(toolbar);
    const merge=type==='sprites'?mergeControl(toolbar,()=>{offset=0;render();}):null;
    toolbar.onsubmit=event=>{event.preventDefault();if(jump.value)void api.go(type==='sprites'?spriteLink(jump.value,'',merge.checked).href:link(type,jump.value,'').href);};
    const table=node('table'),head=table.createTHead().insertRow(),body=table.createTBody(),controls=node('div',undefined,'pagination'),previous=node('button','Previous'),next=node('button','Next'),status=node('span');
    status.setAttribute('role','status');previous.type=next.type='button';controls.append(previous,status,next);const wrap=node('div',undefined,'table-wrap');wrap.append(table);container.append(controls,wrap);let offset=0;
    function render(){
      const merged=!!merge?.checked,needle=search.value.toLowerCase(),visible=merged?grouped:rows;
      const filtered=visible.filter(row=>!needle||[row,...(row.members??[])].some(member=>String(member.id).includes(needle)||member.name.toLowerCase().includes(needle)));
      offset=Math.min(offset,Math.max(0,Math.ceil(filtered.length/100)-1)*100);body.replaceChildren();head.replaceChildren();
      const headers=['id','name','refs'];
      for(const label of headers)head.append(node('th',label));
      for(const row of filtered.slice(offset,offset+100)){
        const tr=body.insertRow();tr.insertCell().append(type==='sprites'?spriteLink(row.id,row.id,merged):link(type,row.id,row.id));tr.append(node('td',row.name));
        const summary=counts?.error?null:counts,refs=type==='sprites'?referenceCount(row,summary):summary?summary.counts[row.id]??0:null;
        const cell=node('td',refs??'Unavailable','numeric');
        if(refs===null)cell.title=counts?.error??'Reference counts are unavailable for this snapshot.';tr.append(cell);
      }
      status.textContent=`${filtered.length?offset+1:0}–${Math.min(offset+100,filtered.length)} of ${filtered.length}${merged?' grouped entries':''}`;previous.disabled=!offset;next.disabled=offset+100>=filtered.length;
    }
    search.oninput=()=>{offset=0;render();};previous.onclick=()=>{offset-=100;render();};next.onclick=()=>{offset+=100;render();};render();
  }
  async function render(type,id,container,renderReferences){
    heading(type,id,container);
    if(id!==null){
      try{
        const rows=await api.assetIndex(type);
        if(!container.isConnected)return;
        const identity=type==='sprites'?(id.includes('/')?id:id+'/0').split('/').map(Number).join('/'):String(Number(id));
        const record=rows.find(row=>String(row.id)===identity);
        heading(type,id,container,record?.name);
      }catch(error){if(container.isConnected)errorBox(container,error);}
    }
    if(!container.isConnected)return;
    if(id===null)await listing(type,container);else if(type==='sprites')await sprite(id,container,renderReferences);else await audio(type,id,container,renderReferences);
  }
  window.Rs3Media={types:Object.keys(TYPES),render,dispose(){controller.abort();controller=new AbortController();activeAudio?.();for(const cleanup of viewCleanup.splice(0))cleanup();}};
})();
