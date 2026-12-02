import {Changes, comparisonPlan, recordFields, fieldOptions, matchesField} from './changes-data.mjs';

export async function renderChanges({main,query,labels,navigate,link,fieldLabel,fieldCells,data = new Changes(new URL('.',import.meta.url))}) {
  const doc = main.ownerDocument, win = doc.defaultView;
  const el = (tag,text,attrs = {}) => { const n=doc.createElement(tag);if(text!==undefined)n.textContent=text;for(const[k,v]of Object.entries(attrs))n.setAttribute(k,v);return n; };
  const number = n => n.toLocaleString(), label = kind => ({added:'Added',removed:'Removed',modified:'Modified'}[kind]);
  const controller = new AbortController(), signal = controller.signal;
  let disposed = false;
  const dispose = () => { if(disposed)return;disposed=true;controller.abort();data.dispose();observer.disconnect();win.removeEventListener('pagehide',dispose); };
  const observer = new win.MutationObserver(() => { if(!main.isConnected)dispose(); });
  observer.observe(doc.body,{childList:true,subtree:true});win.addEventListener('pagehide',dispose,{once:true});
  main.append(el('h1','Changes'),el('p','Explore added, removed and modified configs between supported snapshots. Comparisons cover decoded config definitions; assets have their own record histories.',{class:'muted'}));
  doc.title = 'Changes · RS3 cache configs';
  const status = el('p','Loading supported snapshots…',{role:'status'});main.append(status);
  let catalogue;
  try { catalogue = await data.catalogue(signal); }
  catch(error) { if(!signal.aborted){status.textContent=error.message;status.className='error';}return; }
  if(signal.aborted)return;
  const snapshots = Object.values(catalogue.snapshots).sort((a,b) => b.title.localeCompare(a.title));
  if (!catalogue.reports.length) { status.textContent='No comparison data has been published.';return; }
  const latest = catalogue.reports.at(-1), form = el('form',undefined,{class:'changes-endpoints'});
  function select(id,title,options) {
    const node=el('select',undefined,{id});for(const[value,text]of options)node.append(el('option',text,{value}));
    const wrapper=el('label',title+' ',{for:id});wrapper.append(node);return {node,wrapper};
  }
  const endpointOptions=snapshots.map(s=>[s.sha,s.title]);
  const from=select('changes-from','From',endpointOptions),to=select('changes-to','To',endpointOptions);
  from.node.value=query.get('from')??latest.before;to.node.value=query.get('to')??latest.after;
  const compare=el('button','Compare',{type:'submit'}),swap=el('button','Swap',{type:'button'});
  swap.onclick=()=>{const value=from.node.value;from.node.value=to.node.value;to.node.value=value;};
  form.append(from.wrapper,to.wrapper,compare,swap);main.insertBefore(form,status);
  form.onsubmit=event=>{
    event.preventDefault();const next=new URLSearchParams(win.location.search);next.set('type','changes');next.set('from',from.node.value);next.set('to',to.node.value);next.delete('p');
    dispose();navigate('index.html?'+next);
  };
  let plan;
  try { plan=comparisonPlan(catalogue,from.node.value,to.node.value); }
  catch(error) { status.textContent=error.message;status.className='error';return; }
  const sortedPages=plan.pages.sort((a,b)=>(labels[a]??a).localeCompare(labels[b]??b));
  const coverage=el('p',`${catalogue.snapshots[plan.before].title} → ${catalogue.snapshots[plan.after].title}.${plan.same?' The selected endpoints are identical.':plan.report?'':` Comparison across ${number(plan.path.length)} recorded updates. Intermediate changes that were reverted are excluded.`}`,{class:'muted'});
  main.insertBefore(coverage,status);
  if(!plan.report&&!plan.same)main.insertBefore(el('p','The first endpoint comparison loads historical source files and symbol tables. Large comparisons can take time; completed results are cached.',{class:'muted'}),status);
  const summary=el('div',undefined,{class:'changes-summary'}),filters=el('div',undefined,{class:'toolbar changes-filters'});
  const scope=select('changes-scope','Config type',[['','All config types'],...sortedPages.map(page=>[page,labels[page]??page])]);
  scope.node.value=sortedPages.includes(query.get('scope'))?query.get('scope'):'';
  const kind=select('changes-kind','Change',[['','All changes'],['added','Added'],['removed','Removed'],['modified','Modified']]);kind.node.value=['added','removed','modified'].includes(query.get('change'))?query.get('change'):'';
  const field=select('changes-field','Changed field',[['','Any field']]);let selectedField=query.get('field')??'';
  const search=el('input',undefined,{id:'changes-query',type:'search',placeholder:'Name or ID…',value:query.get('q')??''});
  const searchLabel=el('label','Search ',{for:search.id});searchLabel.append(search);
  filters.append(scope.wrapper,kind.wrapper,field.wrapper,searchLabel);main.append(summary,filters);
  const formats=el('fieldset',undefined,{class:'history-format'});formats.append(el('legend','Comparison values'));
  let mode='raw';const refresh=new Set();
  for(const value of ['raw','parsed']){
    const input=el('input',undefined,{type:'radio',name:'changes-format',value});input.checked=value===mode;
    const wrapper=el('label');wrapper.append(input,doc.createTextNode(value==='raw'?' Raw':' Parsed'));formats.append(wrapper);
    input.onchange=()=>{if(input.checked){mode=value;for(const update of refresh)update();}};
  }
  main.append(formats,el('p','Record links open the current definition and its full history. Added and removed records show all explicit fields; modified records show changed fields.',{class:'muted'}));
  const errors=el('div',undefined,{class:'changes-errors'}),resultStatus=el('p','',{role:'status'}),results=el('div'),paging=el('div',undefined,{class:'toolbar changes-pagination'});
  const back=el('button','Previous',{type:'button'}),forward=el('button','Next',{type:'button'}),pageStatus=el('span');paging.append(back,pageStatus,forward);
  main.append(errors,resultStatus,results,paging);
  const loaded=new Map(),failed=new Map(),pending=new Set(),fieldsByRecord=new WeakMap();
  const fieldsFor=record=>{if(!fieldsByRecord.has(record))fieldsByRecord.set(record,recordFields(record));return fieldsByRecord.get(record);};
  const requestedPage=Number(query.get('p')??0);
  let queue=Promise.resolve(),offset=Number.isSafeInteger(requestedPage)&&requestedPage>=0?requestedPage*100:0;
  function save() {
    const next=new URLSearchParams({type:'changes',from:plan.before,to:plan.after});
    for(const[k,v]of [['scope',scope.node.value],['change',kind.node.value],['field',selectedField],['q',search.value],['p',offset?String(offset/100):'']])if(v)next.set(k,v);
    win.history.replaceState(null,'','index.html?'+next);
  }
  function entries() {return [...loaded].filter(([page])=>!scope.node.value||scope.node.value===page).flatMap(([page,records])=>records.map(record=>({page,record})));}
  function updateFields(rows) {
    const options=new Map();
    for(const{record}of rows) {
      const found=new Map();for(const field of fieldsFor(record))for(const option of fieldOptions(field))found.set(option.key,option.label);
      for(const[key,label]of found){const current=options.get(key);options.set(key,{label,count:(current?.count??0)+1});}
    }
    field.node.replaceChildren(el('option','Any field',{value:''}));
    for(const[key,{label,count}]of [...options].sort((a,b)=>a[1].label.localeCompare(b[1].label)))field.node.append(el('option',`${label} (${number(count)})`,{value:key}));
    if(selectedField&&!options.has(selectedField))field.node.append(el('option',`${selectedField} (0)`,{value:selectedField}));
    field.node.value=selectedField;
  }
  function disclosure(page,record) {
    const fields=fieldsFor(record),matching=fields.filter(f=>matchesField(f,selectedField));
    const details=el('details',undefined,{class:'history-entry changes-record','data-change-type':page,'data-change-id':record.id});
    const title=el('summary');title.append(el('span',labels[page]??page),el('span',label(record.kind),{class:'history-kind history-'+record.kind}),doc.createTextNode(`#${record.id} · ${record.after_name??record.name??record.before_name??'Unnamed record'} · ${number(fields.length)} ${fields.length===1?'field':'fields'}`));details.append(title);
    let rendered=false;
    details.addEventListener('toggle',()=>{
      if(!details.open||rendered)return;rendered=true;
      const links=el('p'),recordLink=link(page,record.id,'Open record',true),historyLink=link(page,record.id,'Full history');historyLink.href+='#history';links.append(recordLink,doc.createTextNode(' · '),historyLink);details.append(links);
      if(!matching.length){details.append(el('p','This record has no explicit fields.',{class:'muted'}));return;}
      const table=el('table',undefined,{class:'history-table'}),thead=el('thead'),head=el('tr'),body=el('tbody'),wrap=el('div',undefined,{class:'table-wrap'});
      for(const text of ['Field','Before','After'])head.append(el('th',text,{scope:'col'}));thead.append(head);table.append(thead,body);wrap.append(table);
      let shown=0;const more=el('button','Show more fields',{type:'button'});
      function showMore(){
        for(const value of matching.slice(shown,shown+100)){
          const row=el('tr'),key=el('td');key.append(fieldLabel(value,page),el('code',value.field));row.append(key);body.append(row);
          const update=()=>{while(row.cells.length>1)row.deleteCell(1);row.append(...fieldCells(value,mode));};refresh.add(update);update();
        }
        shown=Math.min(shown+100,matching.length);more.hidden=shown===matching.length;more.textContent=`Show more fields (${number(matching.length-shown)} remaining)`;
      }
      more.onclick=showMore;showMore();details.append(wrap,more);
    });return details;
  }
  function draw() {
    if(signal.aborted)return;
    const rows=entries();updateFields(rows);
    const counts={added:0,removed:0,modified:0};
    // Retained summary counts are available before the definition objects arrive.
    const wanted=scope.node.value?[scope.node.value]:sortedPages;
    for(const page of wanted){
      if(plan.report){for(const key of Object.keys(counts))counts[key]+=plan.report.types[page].summary[plan.reverse?{added:'removed',removed:'added',modified:'modified'}[key]:key];}
      else for(const record of loaded.get(page)??[])counts[record.kind]++;
    }
    summary.replaceChildren(...Object.entries(counts).map(([key,count])=>el('span',`${number(count)} ${key}`,{class:'history-kind history-'+key})));
    const terms=search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const filtered=rows.filter(({record})=>(!kind.node.value||record.kind===kind.node.value)&&(!selectedField||fieldsFor(record).some(f=>matchesField(f,selectedField)))&&terms.every(term=>[record.id,record.name,record.before_name,record.after_name].filter(v=>v!==undefined&&v!==null).join(' ').toLowerCase().includes(term)));
    filtered.sort((a,b)=>(labels[a.page]??a.page).localeCompare(labels[b.page]??b.page)||a.record.id-b.record.id);
    if(offset>=filtered.length&&wanted.every(page=>loaded.has(page)||failed.has(page)))offset=Math.max(0,Math.floor((filtered.length-1)/100)*100);
    const opened=new Set([...results.querySelectorAll('details[open][data-change-id]')].map(n=>n.dataset.changeType+':'+n.dataset.changeId));
    refresh.clear();results.replaceChildren(...filtered.slice(offset,offset+100).map(({page,record})=>{const node=disclosure(page,record);node.open=opened.has(page+':'+record.id);return node;}));
    const completed=wanted.filter(page=>loaded.has(page)).length,failures=wanted.filter(page=>failed.has(page));
    resultStatus.textContent=`${number(filtered.length)} matching ${filtered.length===1?'record':'records'} · ${completed}/${wanted.length} config types loaded${failures.length?` · ${failures.length} unavailable`:''}.`;
    if(completed===wanted.length&&!filtered.length)results.append(el('p',rows.length?'No records match these filters.':'No endpoint differences in the covered config types.',{class:'muted'}));
    pageStatus.textContent=filtered.length?`${number(offset+1)}–${number(Math.min(offset+100,filtered.length))} of ${number(filtered.length)}`:'0 records';back.disabled=offset===0;forward.disabled=offset+100>=filtered.length;paging.hidden=filtered.length<=100;
    errors.replaceChildren();
    for(const page of failures){const box=el('p',`${labels[page]??page}: ${failed.get(page)} `,{class:'error',role:'alert'}),retry=el('button','Retry',{type:'button'});retry.onclick=()=>{failed.delete(page);ensureScope();};box.append(retry);errors.append(box);}
  }
  function ensureScope() {
    const wanted=scope.node.value?[scope.node.value]:sortedPages;
    for(const page of wanted)if(!loaded.has(page)&&!pending.has(page)&&!failed.has(page)){
      pending.add(page);
      queue=queue.then(async()=>{
        if(signal.aborted)return;
        status.textContent=`Loading ${labels[page]??page} changes…`;
        try{loaded.set(page,await data.records(plan,page,signal,message=>{if(!signal.aborted)status.textContent=message;}));}
        catch(error){if(!signal.aborted)failed.set(page,error.message);}
        finally{pending.delete(page);draw();}
      });
    }
    queue.then(()=>{if(!signal.aborted){status.textContent=failed.size?`Comparison finished with unavailable config types. ${plan.report?'Retained totals are known; results are incomplete.':'Counts cover the loaded types.'}`:'Comparison complete.';draw();save();}});
    draw();
  }
  scope.node.onchange=()=>{offset=0;ensureScope();save();};
  kind.node.onchange=()=>{offset=0;draw();save();};field.node.onchange=()=>{selectedField=field.node.value;offset=0;draw();save();};search.oninput=()=>{offset=0;draw();save();};
  back.onclick=()=>{offset=Math.max(0,offset-100);draw();save();};forward.onclick=()=>{offset+=100;draw();save();};
  ensureScope();
}
