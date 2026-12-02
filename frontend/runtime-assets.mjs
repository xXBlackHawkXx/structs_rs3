import {ARCHIVE, OPENRS2, AssetMetadata, bounded, gunzip, jsonBytes, verified} from './runtime-sources.mjs';
const HASH = /^[a-f0-9]{64}$/;
const SPRITES = 'sprites/rs3/v1/';

export function spriteHistoryChanges(events) {
  return events.filter(event=>event.flags&(2|4|8|16)).map(event=>({
    ...event,kind:event.flags&8?'removed':event.flags&(4|16)?'added':'modified',
  }));
}

export function recordingHistoryChanges(events) {
  const changes=[],fields=['fingerprint','path','name','format','status','duration'];
  let previous=null;
  for(const event of events){
    const explicitRemoval=['removed','deleted'].includes(event.kind);
    const unchanged=previous&&fields.every(field=>event[field]===previous[field]);
    const returned=previous&&['removed','deleted'].includes(previous.kind);
    if(event.kind!=='observed'||!unchanged||returned){
      const kind=explicitRemoval?'removed':!previous||returned||['first','added'].includes(event.kind)?'added':'modified';
      changes.push({...event,kind,before:previous});
    }
    previous=event;
  }
  return changes;
}

export function decodeSprite(bytes, frame = 0) {
  return spriteFrames(bytes, frame).next().value;
}

export function decodeSpriteFrames(bytes) { return spriteFrames(bytes); }

// Visible bounds can differ from the stored rectangle, which may include
// transparent padding. Retain the original canvas position when cropping.
export function trimSprite(frame) {
  let left=frame.width,top=frame.height,right=-1,bottom=-1;
  for(let y=0;y<frame.height;y++)for(let x=0;x<frame.width;x++)if(frame.rgba[(y*frame.width+x)*4+3]){
    left=Math.min(left,x);top=Math.min(top,y);right=Math.max(right,x);bottom=Math.max(bottom,y);
  }
  if(right<0)return {...frame,width:0,height:0,rgba:new Uint8ClampedArray(0)};
  if(left===0&&top===0&&right===frame.width-1&&bottom===frame.height-1)return frame;
  const width=right-left+1,height=bottom-top+1,rgba=new Uint8ClampedArray(width*height*4);
  for(let y=0;y<height;y++)rgba.set(frame.rgba.subarray(((top+y)*frame.width+left)*4,((top+y)*frame.width+left+width)*4),y*width*4);
  return {...frame,width,height,x:frame.x+left,y:frame.y+top,rgba};
}

function* spriteFrames(bytes, frame) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = offset => { if (offset < 0 || offset + 2 > bytes.length) throw Error('Truncated sprite.'); return view.getUint16(offset); };
  const tag = u16(bytes.length - 2);
  if (tag & 0x8000) {
    const frames = tag === 65535 ? 1 : tag & 32767, width = u16(2), height = u16(4), pixels = width * height;
    if (!frames || bytes[0] !== 0 || bytes[1] > 1 || frame !== undefined && (!Number.isInteger(frame) || frame < 0 || frame >= frames) || pixels * frames > 32000000 || bytes.length !== 8 + frames * pixels * (bytes[1] ? 4 : 3)) throw Error('Invalid truecolour sprite.');
    for (let n = frame ?? 0; n < (frame === undefined ? frames : frame + 1); n++) {
      const start = 6 + n * pixels * (bytes[1] ? 4 : 3), rgba = new Uint8ClampedArray(pixels * 4);
      for (let i = 0; i < pixels; i++) {
        const rgb = bytes.subarray(start + i * 3, start + i * 3 + 3), transparent = rgb[0] === 255 && rgb[1] === 0 && rgb[2] === 255;
        if (!transparent) rgba.set(rgb, i * 4);
        rgba[i * 4 + 3] = bytes[1] ? bytes[start + pixels * 3 + i] : transparent ? 0 : 255;
      }
      yield {width, height, canvasWidth: width, canvasHeight: height, x: 0, y: 0, frames, rgba};
    }
    return;
  }
  const frames = tag, footer = bytes.length - 7 - frames * 8;
  if (!frames || frame !== undefined && (!Number.isInteger(frame) || frame < 0 || frame >= frames) || footer < 0) throw Error('Invalid sprite selection.');
  const canvasWidth = u16(footer), canvasHeight = u16(footer + 2), colours = bytes[footer + 4] + 1;
  if (canvasWidth * canvasHeight > 16777216) throw Error('Sprite dimensions are too large.');
  const paletteAt = footer - (colours - 1) * 3;
  if (paletteAt < 0) throw Error('Truncated sprite palette.');
  const palette = new Uint8Array(colours * 3);
  palette.set(bytes.subarray(paletteAt, footer), 3);
  for (let i = 1; i < colours; i++) if (!(palette[i*3] || palette[i*3+1] || palette[i*3+2])) palette[i*3+2] = 1;
  let cursor = 0;
  for (let n = 0; n < frames; n++) {
    const x = u16(footer + 5 + n * 2), y = u16(footer + 5 + (frames + n) * 2);
    const width = u16(footer + 5 + (frames * 2 + n) * 2), height = u16(footer + 5 + (frames * 3 + n) * 2), pixels = width * height;
    const flags = bytes[cursor++], length = pixels * (flags & 2 ? 2 : 1);
    if (flags & ~3 || cursor + length > paletteAt || x + width > canvasWidth || y + height > canvasHeight || pixels > 16777216) throw Error('Invalid sprite pixel data.');
    if (frame !== undefined && n !== frame) { cursor += length; continue; }
    const rgba = new Uint8ClampedArray(pixels * 4);
    for (let row = 0; row < height; row++) for (let col = 0; col < width; col++) {
      const at = flags & 1 ? col * height + row : row * width + col, index = bytes[cursor + at];
      if (index >= colours) throw Error('Invalid sprite colour.');
      const out = (row * width + col) * 4;
      rgba.set(palette.subarray(index * 3, index * 3 + 3), out);
      rgba[out + 3] = flags & 2 ? bytes[cursor + pixels + at] : index ? 255 : 0;
    }
    yield {width, height, canvasWidth, canvasHeight, x, y, frames, rgba};
    cursor += length;
    if (frame !== undefined) return;
  }
}

export function spriteSheetLayout(width, height, frames, {native=false}={}) {
  if (![width,height,frames].every(n => Number.isSafeInteger(n) && n > 0)) throw Error('Invalid sprite sheet dimensions.');
  const cellWidth=width, cellHeight=height;
  const columns=Math.min(frames,Math.max(1,Math.ceil(Math.sqrt(frames*cellHeight/cellWidth)))), rows=Math.ceil(frames/columns);
  const naturalWidth=columns*cellWidth, naturalHeight=rows*cellHeight;
  // Check before allocating pixels. Native exports must never silently downsample.
  if(native&&(naturalWidth>32767||naturalHeight>32767||naturalWidth*naturalHeight>67108864))throw Error(`Native sheet ${naturalWidth} × ${naturalHeight} exceeds the PNG export limit (32,767 per side, 67,108,864 pixels). Export individual frames instead.`);
  const scale=native?1:Math.min(1,8192/naturalWidth,8192/naturalHeight,Math.sqrt(16777216/(naturalWidth*naturalHeight)));
  return {width:Math.max(1,Math.floor(naturalWidth*scale)),height:Math.max(1,Math.floor(naturalHeight*scale)),columns,rows,cellWidth,cellHeight,scale};
}

export async function spriteSheet(bytes, {onProgress=()=>{},isCurrent=()=>true,native=false}={}) {
  const iterator=decodeSpriteFrames(bytes), first=iterator.next().value;
  const layout=spriteSheetLayout(first.canvasWidth,first.canvasHeight,first.frames,{native});
  function* frames(){yield first;yield* iterator;}
  return spriteGrid(frames(),layout,first.frames,{onProgress,isCurrent});
}

async function spriteGrid(frames,layout,total,{onProgress=()=>{},isCurrent=()=>true}={}) {
  const rgba=new Uint8ClampedArray(layout.width*layout.height*4);
  let index=0;
  for(const frame of frames){
    if (!isCurrent()) return null;
    const column=index%layout.columns,rowIndex=Math.floor(index/layout.columns);
    const x=Math.floor((column*layout.cellWidth+frame.x)*layout.scale);
    const y=Math.floor((rowIndex*layout.cellHeight+frame.y)*layout.scale);
    const right=Math.floor((column+1)*layout.cellWidth*layout.scale),bottom=Math.floor((rowIndex+1)*layout.cellHeight*layout.scale);
    const width=Math.min(Math.ceil(frame.width*layout.scale),layout.width-x,right-x),height=Math.min(Math.ceil(frame.height*layout.scale),layout.height-y,bottom-y);
    for (let row=0;row<height;row++) {
      const sourceRow=Math.min(frame.height-1,Math.floor(row/layout.scale));
      const out=((y+row)*layout.width+x)*4;
      if (layout.scale===1) rgba.set(frame.rgba.subarray(sourceRow*frame.width*4,(sourceRow+1)*frame.width*4),out);
      else for (let col=0;col<width;col++) {
        const source=(sourceRow*frame.width+Math.min(frame.width-1,Math.floor(col/layout.scale)))*4;
        rgba.set(frame.rgba.subarray(source,source+4),out+col*4);
      }
    }
    index++;
    if (index%64===0) { onProgress(index,total); await new Promise(resolve=>setTimeout(resolve,0)); }
  }
  return {...layout,frames:total,rgba};
}

export async function spriteAtlas(sources,options={}){
  if(!sources.length)throw Error('The atlas has no sprites.');
  let width=0,height=0,total=0;
  const members=[];
  for(const source of sources){
    const first=decodeSprite(source.bytes);
    width=Math.max(width,first.canvasWidth);height=Math.max(height,first.canvasHeight);total+=first.frames;
    members.push({id:source.id,name:source.name,frames:first.frames});
  }
  function* frames(){for(const source of sources)yield* decodeSpriteFrames(source.bytes);}
  const result=await spriteGrid(frames(),spriteSheetLayout(width,height,total,options),total,options);
  return result?{...result,members}:null;
}

export function spriteAtlasName(name) {
  const match=String(name).match(/^(.*),\s*(\d+)$/);
  return match&&Number.isSafeInteger(Number(match[2]))?{name:match[1],number:Number(match[2])}:{name:String(name),number:null};
}

export function groupSpriteAtlases(rows) {
  const groups=new Map(),result=[];
  const compare=(a,b)=>String(a.id).localeCompare(String(b.id),undefined,{numeric:true});
  for(const row of rows){const key=spriteAtlasName(row.name).name;if(!groups.has(key))groups.set(key,[]);groups.get(key).push(row);}
  for(const [name,members] of groups){
    if(members.length<2||!members.some(row=>spriteAtlasName(row.name).number!==null)){result.push(...members);continue;}
    members.sort((a,b)=>(spriteAtlasName(a.name).number??-1)-(spriteAtlasName(b.name).number??-1)||compare(a,b));
    const first=members[0],sameSize=members.every(row=>row.width===first.width&&row.height===first.height);
    result.push({id:first.id,name,width:sameSize?first.width:null,height:sameSize?first.height:null,frames:members.reduce((total,row)=>total+row.frames,0),members});
  }
  return result.sort(compare);
}

export class Sprites {
  constructor(sources) { this.sources = sources; this.metadata = new Map(); }
  async meta(hash, signal) {
    if (!HASH.test(hash)) throw Error('Invalid sprite metadata hash.');
    if (!this.metadata.has(hash)) {
      const raw = await gunzip(await this.sources.request(SPRITES + `meta/${hash}.json.gz`, {signal}));
      await verified(raw, hash);
      if (this.metadata.size >= 80) this.metadata.delete(this.metadata.keys().next().value);
      this.metadata.set(hash, jsonBytes(raw));
    }
    return this.metadata.get(hash);
  }
  async release(signal) {
    return this.releasePromise ??= this.sources.request(SPRITES + 'release.json.gz', {signal}).then(gunzip).then(jsonBytes).then(r => {
      if (r.version !== 2 || r.game !== 'rs3' || r.archive !== 8 || r.sourceEncoding !== 'gzip-range-v1' || !r.snapshots || !Number.isSafeInteger(r.bucketSize) || r.bucketSize < 1 || r.bucketSize > 4096) throw Error('Unsupported sprite publication.'); return r;
    }).catch(e => { this.releasePromise = null; throw e; });
  }
  async snapshot(cache, signal) {
    const release = await this.release(signal), ref = release.snapshots[cache];
    if (!ref) throw Error(release.unavailableCaches?.[cache] ?? `Sprites have not been published for cache #${cache}.`);
    const snapshot = await this.meta(ref, signal);
    if (snapshot.version !== 2 || snapshot.cache !== Number(cache) || snapshot.environment !== 'live' || !snapshot.buckets) throw Error('Sprite cache identity mismatch.');
    return {release, snapshot};
  }
  async bucket(cache, group, signal) {
    const {release, snapshot} = await this.snapshot(cache, signal), hash = snapshot.buckets[Math.floor(group / release.bucketSize)];
    if (!hash) return {};
    const value = await this.meta(hash, signal);
    if (value.version !== 2 || !value.records) throw Error('Invalid sprite bucket.');
    return value.records;
  }
  async list(cache, signal, progress = () => {}) {
    const {release, snapshot} = await this.snapshot(cache, signal), records = [];
    const names = snapshot.namesHash ? (await this.meta(snapshot.namesHash, signal)).names : {};
    const hashes = Object.values(snapshot.buckets); let next = 0, done = 0;
    await Promise.all(Array.from({length: Math.min(4, hashes.length)}, async () => {
      while (next < hashes.length) {
        const value = await this.meta(hashes[next++], signal);
        for (const [id, row] of Object.entries(value.records ?? {})) records.push({id, name: names?.[id] ?? `graphic_${id.split('/')[0]}`, width: row[2], height: row[3], frames: row[4]});
        progress(++done, hashes.length);
      }
    }));
    return records.sort((a,b) => a.id.localeCompare(b.id, undefined, {numeric:true}));
  }
  async atlas(cache, identity, signal) {
    const {release,snapshot}=await this.snapshot(cache,signal);
    if(!snapshot.namesHash)return null;
    const names=(await this.meta(snapshot.namesHash,signal)).names??{},label=names[identity];
    if(label===undefined)return null;
    const family=spriteAtlasName(label).name;
    const candidates=Object.entries(names).filter(([id,name])=>/^\d+\/\d+$/.test(id)&&(name===family||name.startsWith(family+','))&&spriteAtlasName(name).name===family);
    if(candidates.length<2)return null;
    const buckets=new Map();
    const rows=await Promise.all(candidates.map(async([id,name])=>{
      const group=Number(id.split('/')[0]),bucket=Math.floor(group/release.bucketSize);
      if(!buckets.has(bucket))buckets.set(bucket,this.bucket(cache,group,signal));
      const entry=(await buckets.get(bucket))[id];
      return entry?{id,name,width:entry[2],height:entry[3],frames:entry[4]}:null;
    }));
    if(!rows.some(row=>row?.id===identity))return null;
    return groupSpriteAtlases(rows.filter(Boolean)).find(row=>row.members)??null;
  }
  async source(cache, identity, signal) {
    if (!/^\d+\/\d+$/.test(identity)) throw Error('Invalid sprite identity.');
    const group = Number(identity.split('/')[0]), {release} = await this.snapshot(cache, signal);
    const entry = (await this.bucket(cache, group, signal))[identity];
    if (!entry) throw Error('This sprite is not present in the latest cache.');
    const index = await this.meta(release.sourceIndexes[entry[0].slice(0,2)], signal), locator = index.sources?.[entry[0]];
    if (!Array.isArray(locator) || locator.length !== 4) throw Error('Missing sprite source metadata.');
    const [pack, offset, length, rawLength] = locator;
    if (!HASH.test(pack) || ![offset,length,rawLength].every(Number.isSafeInteger) || offset < 0 || length < 1 || rawLength !== entry[5] || rawLength > 64 * 1024 * 1024 || length > 64 * 1024 * 1024) throw Error('Invalid sprite source range.');
    const end = offset + length - 1, response = await this.sources.fetcher(ARCHIVE + SPRITES + `packs/${pack}.bin`, {signal, headers:{Range:`bytes=${offset}-${end}`}});
    if (response.status !== 206 || !response.headers.get('Content-Range')?.startsWith(`bytes ${offset}-${end}/`)) throw Error('Invalid sprite source range response.');
    const bytes = await gunzip(await bounded(response, length), rawLength);
    if (bytes.length !== rawLength) throw Error('Truncated sprite source.');
    await verified(bytes, entry[0]); return {bytes, entry};
  }
  async frame(cache, identity, frame = 0, signal) { const {bytes} = await this.source(cache, identity, signal); return decodeSprite(bytes, frame); }
  async history(cache, identity, signal) {
    const release = await this.release(signal), history = await this.meta(release.identityHistory ?? release.history, signal);
    const selected = history.revisions.findIndex(r => r.cache === cache && r.environment === 'live');
    if (selected < 0) throw Error('Sprite history has not reached the latest cache.');
    const bucket = Math.floor(Number(identity.split('/')[0]) / release.bucketSize), shardHash = history.shards[bucket];
    if (!shardHash) return {events: [], through: history.revisions[selected].date};
    const shard = await this.meta(shardHash, signal), events = [];
    if (release.identityHistory) {
      const bindings = shard.bindings?.[identity]?.['live:master'] ?? [];
      const track = bindings.filter(([at]) => at <= selected).at(-1)?.[1];
      if (track !== null && track !== undefined) {
        const tracks = await this.meta(history.tracks[Math.floor(track / release.bucketSize)], signal);
        for (const row of tracks.entries?.[track]?.sheet?.['live:master'] ?? []) if (row[0] <= selected) events.push({revision: history.revisions[row[0]], flags: row[2], identity: row[3] ?? row[4] ?? identity});
      }
    } else for (const row of shard.entries?.[identity]?.sheet?.['live:master'] ?? []) if (row[0] <= selected) events.push({revision: history.revisions[row[0]], flags:row[2], identity});
    return {events, through:history.revisions[selected].date, unavailable:history.revisions.filter(r=>r.environment==='live'&&!r.available).length};
  }
}

export async function unpackContainer(bytes, fallback) {
  if (bytes.length < 5) throw Error('Truncated JS5 container.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), kind = bytes[0], size = view.getUint32(1), header = kind ? 9 : 5;
  if (size + header !== bytes.length || size > 16 * 1024 * 1024) throw Error('Invalid JS5 container length.');
  if (!kind) return bytes.slice(5);
  const rawSize = view.getUint32(5);
  if (rawSize > 64 * 1024 * 1024) throw Error('JS5 payload is too large.');
  if (kind === 2) { const raw = await gunzip(bytes.slice(9), rawSize); if (raw.length !== rawSize) throw Error('Invalid JS5 payload size.'); return raw; }
  if (kind === 1 && fallback) return fallback(bytes);
  throw Error(`Unsupported JS5 compression ${kind}.`);
}
export class Recordings {
  constructor(sources) { this.sources = sources; this.metadata = new AssetMetadata(sources); }
  async summary(cache, signal) {
    const summary = await this.metadata.read(`rs3/${cache}/recordings.json`, signal);
    if (summary.version !== 1 || summary.cacheId !== cache || summary.blockSize !== 128 || !summary.blocks) throw Error('Audio cache identity mismatch.');
    return summary;
  }
  async bucket(summary, key, signal) {
    const ref = summary.blocks[key]; if (!ref) return {};
    const bucket = await this.metadata.member(ref, signal);
    if (bucket.version !== 1 || bucket.kind !== key.split('/')[0] || bucket.bucket !== Number(key.split('/')[1])) throw Error('Audio metadata binding mismatch.');
    return bucket.entries;
  }
  async list(cache, kind, signal, progress = () => {}) {
    // Listing names must not download every recording's playback/chunk manifest.
    const catalogue=await this.sources.json('audio/rs3/v1/catalog.json',{signal});
    if(catalogue.version!==1||!Array.isArray(catalogue.caches))throw Error('Invalid audio catalogue.');
    const header=catalogue.caches.find(c=>c.cacheId===cache),ref=header?.[kind==='effect'?'effectsRef':kind==='jingle'?'jinglesRef':'streamsRef'];
    if(!ref)throw Error('This cache has no published recording index for this category.');
    const records=await this.audioMeta(ref,catalogue.packedAssets,signal);
    if(!Array.isArray(records)||records.some(r=>!Number.isSafeInteger(r.group)||r.group<0||typeof r.name!=='string'))throw Error('Invalid recording name index.');
    progress(1,1);
    return records.map(r=>({id:r.group,name:r.name,available:!r.unavailableReason,error:r.unavailableReason})).sort((a,b)=>a.id-b.id);
  }
  async manifest(cache, kind, id, signal) {
    const summary = await this.summary(cache, signal), entry = (await this.bucket(summary,kind+'/'+Math.floor(id/128),signal))[id];
    if (!entry?.manifest) throw Error(entry?.error ?? 'This recording has no published playback metadata.');
    const m = entry.manifest;
    if (m.group !== id || m.archive !== (kind === 'effect' ? 14 : 40) || !Array.isArray(m.chunks) || !m.chunks.length || !Number.isInteger(m.sampleRate) || !Number.isSafeInteger(m.frames)) throw Error('Invalid recording manifest.');
    return {...m, name: entry.name};
  }
  async chunk(manifest, index, signal, fallback) {
    const c = manifest.chunks[index];
    if (!c || ![c.group,c.version,c.crc,c.containerBytes,c.offset,c.bytes].every(Number.isSafeInteger) || c.offset<0 || c.bytes<1 || c.containerBytes>16*1024*1024) throw Error('Invalid recording chunk.');
    const url = OPENRS2 + `archives/${manifest.archive}/groups/${c.group}/versions/${c.version}/checksums/${c.crc|0}.dat`;
    const container = await bounded(await this.sources.fetcher(url,{signal,cache:'force-cache'}),c.containerBytes);
    if (container.length !== c.containerBytes) throw Error('Truncated audio container.');
    await verified(container,c.containerSha256);
    const payload = await unpackContainer(container,fallback), ogg = payload.slice(c.offset,c.offset+c.bytes);
    if (ogg.length !== c.bytes || new TextDecoder().decode(ogg.slice(0,4)) !== 'OggS') throw Error('Invalid audio payload.');
    return verified(ogg,c.sha256);
  }
  async audioMeta(hash, packed, signal) {
    if (!HASH.test(hash) || !HASH.test(packed?.catalog)) throw Error('Invalid audio history metadata.');
    const base='audio/rs3/v1/browser/packs/';
    const index=async ref=>{const bytes=await gunzip(await this.sources.request(base+ref+'.json.gz',{signal,limit:4*1024*1024}),16*1024*1024);await verified(bytes,ref);return jsonBytes(bytes);};
    this.audioIndexes??=new Map();
    const cached=async ref=>{if(!this.audioIndexes.has(ref))this.audioIndexes.set(ref,await index(ref));return this.audioIndexes.get(ref);};
    const catalogue=await cached(packed.catalog),shard=await cached(catalogue.shards[hash.slice(0,2)]),locator=shard.entries?.['m:'+hash];
    if(!locator){const raw=await gunzip(await this.sources.request('audio/rs3/v1/browser/meta/'+hash+'.json.gz',{signal}));await verified(raw,hash);return jsonBytes(raw);}
    if(!Array.isArray(locator)||locator.length!==3)throw Error('Audio history object is not published.');
    const[pack,offset,length]=locator;
    if(!HASH.test(pack)||![offset,length].every(Number.isSafeInteger)||offset<0||length<1||offset+length>64*1024*1024)throw Error('Invalid audio history range.');
    const end=offset+length-1,response=await this.sources.fetcher(ARCHIVE+base+pack+'.bin',{signal,headers:{Range:`bytes=${offset}-${end}`}});
    if(response.status!==206||!response.headers.get('Content-Range')?.startsWith(`bytes ${offset}-${end}/`))throw Error('Invalid audio history response range.');
    const raw=await gunzip(await bounded(response,length));await verified(raw,hash);return jsonBytes(raw);
  }
  async history(cache, kind, id, signal) {
    const catalogue=await this.sources.json('audio/rs3/v1/'+(kind==='music'?'music-history':'recording-history')+'/catalog.json',{signal});
    const ref=catalogue.caches?.[cache];
    if(!ref)throw Error('Recording history is not prepared for the latest cache.');
    const lookup=await this.audioMeta(ref,catalogue.packedAssets,signal),path=`${kind==='effect'?'sounds':kind==='jingle'?'jingles':'music'}/${id}.ogg`;
    const refs=lookup[path]??[],records=[];
    for(const hash of refs){const record=await this.audioMeta(hash,catalogue.packedAssets,signal);if(record.version!==1||(kind==='music'?!Number.isSafeInteger(record.logicalId):record.identity!=='recording')||record.lane!=='live'||!Array.isArray(record.events))throw Error('Invalid recording history.');records.push(record);}
    const order=catalogue.orders?.[cache]??catalogue.observations?.[cache]?.order;
    return{records:records.map(r=>({...r,events:r.events.filter(e=>order===undefined||e.order<=order)})),policy:catalogue.identityPolicy,gaps:catalogue.gaps??[],missing:!refs.length};
  }
}
