import {Worker} from 'node:worker_threads';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';
import path from 'node:path';

export async function workerHarness(fixtures,assets) {
  const root=fileURLToPath(new URL('../dist-runtime/',import.meta.url));
  const server=createServer(async(req,res)=>{try{const target=path.resolve(root,'.'+decodeURIComponent(req.url));if(!target.startsWith(root)){res.writeHead(403).end();return;}res.end(await readFile(target));}catch{res.writeHead(404).end();}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}/runtime-worker.mjs`;
  const python=pathToFileURL(fileURLToPath(new URL('../.cache/runtime-check/node_modules/pyodide/pyodide.mjs',import.meta.url))).href;
  const source=(await readFile(new URL('../frontend/runtime-worker.mjs',import.meta.url),'utf8')).replace("import('https://cdn.jsdelivr.net/pyodide/v0.27.7/full/pyodide.mjs')",`import(${JSON.stringify(python)})`).replace("'https://cdn.jsdelivr.net/pyodide/v0.27.7/full/'",JSON.stringify(path.dirname(fileURLToPath(python))+path.sep)).replace("import(new URL('runtime-configs.mjs',location.href))",`import(${JSON.stringify(new URL('../frontend/runtime-configs.mjs',import.meta.url).href)})`);
  const shim=`const {parentPort,workerData}=require('node:worker_threads');
    globalThis.self=globalThis;globalThis.location={href:workerData.base};globalThis.postMessage=(m,t)=>parentPort.postMessage(m,t);
    const network=globalThis.fetch;globalThis.fetch=async(url,options)=>{url=String(url);parentPort.postMessage({fetch:url,range:options?.headers?.Range});const asset=workerData.assets?.[new URL(url).pathname];if(asset!==undefined)return new Response(asset);if(workerData.fixtures&&url.startsWith('https://raw.githubusercontent.com/')){const name=url.split('/').pop();if(!(name in workerData.fixtures))return new Response('',{status:404});const fixture=workerData.fixtures[name];if(fixture.delay&&!options?.headers?.Range)await new Promise(r=>setTimeout(r,fixture.delay));const bytes=new TextEncoder().encode(typeof fixture==='string'?fixture:fixture.text);const range=/bytes=(\\d+)-(\\d+)/.exec(options?.headers?.Range??'');if(range&&fixture.ranges){const start=Number(range[1]),end=Number(range[2]);return new Response(bytes.slice(start,end+1),{status:206,headers:{'Content-Range':'bytes '+start+'-'+end+'/'+bytes.length}});}let at=0;return new Response(new ReadableStream({pull(c){if(at>=bytes.length){c.close();return;}c.enqueue(bytes.slice(at,at+1023));at+=1023;}}));}return network(url,options);};
    const ready=import('data:text/javascript,'+encodeURIComponent(workerData.source));parentPort.on('message',m=>ready.then(()=>self.onmessage({data:m})));`;
  const worker=new Worker(shim,{eval:true,workerData:{source,base,fixtures,assets}}),pending=new Map(),requests=[],requestDetails=[];
  let seq=0;
  worker.on('message',message=>{if(message.fetch){requests.push(message.fetch);requestDetails.push({url:message.fetch,range:message.range});return;}if(message.progress)return;const p=pending.get(message.id);if(!p)return;pending.delete(message.id);message.error?p.reject(Error(message.error)):p.resolve(message.data);});
  worker.on('error',error=>{for(const p of pending.values())p.reject(error);pending.clear();});
  return {
    requests,requestDetails,
    call(operation,page,identifier,sha='a'.repeat(40)){return new Promise((resolve,reject)=>{const id=++seq;pending.set(id,{resolve,reject});worker.postMessage({id,operation,page,identifier,sha});});},
    async close(){await worker.terminate();await new Promise(resolve=>server.close(resolve));},
  };
}
