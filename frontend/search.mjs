import {operators,validateConditions,parameterAliases,metadataFields,matchText,matchConditions} from './search-query.mjs';

export async function searchType({page,text,conditions,mode,aliases,loadIndex,records,asset=false,signal,onProgress=()=>{}}) {
  const index=(await loadIndex(page)).filter(row=>!row.historicalOnly),candidates=new Map(),results=[];
  signal?.throwIfAborted();
  for(const row of index){const matches=matchText(row,text);if(matches!==null)candidates.set(String(row.id),{row,matches});}
  const add=(record,entry)=>{
    const fields=matchConditions(record,conditions,mode,aliases);
    if(fields!==null)results.push({...entry.row,matches:[...entry.matches,...fields]});
  };
  if(!conditions.length)return [...candidates.values()].map(({row,matches})=>({...row,matches}));
  if(asset){for(const entry of candidates.values())add({id:entry.row.id,name:entry.row.name,fields:metadataFields(entry.row).filter(([key])=>key!=='id')},entry);}
  else if(candidates.size){
    let scanned=0;
    for await(const batch of records(page,signal)){
      signal?.throwIfAborted();
      for(const record of batch){const entry=candidates.get(String(record.id));if(entry)add(record,entry);}
      scanned+=batch.length;onProgress(scanned);
      // Let navigation, cancellation and progress paint between bounded objects.
      await new Promise(resolve=>setTimeout(resolve,0));
    }
  }
  signal?.throwIfAborted();
  return results;
}

export async function renderSearch({main,query,types,labels,assetTypes,loadIndex,records,link}) {
  const doc=main.ownerDocument;
  const el=(tag,text,attrs={})=>{const node=doc.createElement(tag);if(text!==undefined)node.textContent=text;for(const[key,value]of Object.entries(attrs))node.setAttribute(key,value);return node;};
  const heading=el('h1','Global search'),form=el('form',undefined,{class:'global-search'});
  doc.title='Global search · RS3 cache configs';
  const text=el('input',undefined,{type:'search',id:'global-query',placeholder:'Name, display text or ID',value:query.get('q')??''});
  const scope=el('select',undefined,{id:'search-scope'});scope.append(el('option','All config types and assets',{value:''}));
  for(const type of types)scope.append(el('option',labels[type],{value:type}));
  scope.value=types.includes(query.get('scope'))?query.get('scope'):'';
  const top=el('div',undefined,{class:'toolbar'});top.append(el('label','Search',{for:text.id}),text,el('label','Within',{for:scope.id}),scope);
  const advanced=el('fieldset',undefined,{class:'advanced-search'});advanced.append(el('legend','Field conditions'));
  const mode=el('select',undefined,{id:'search-mode'});mode.append(el('option','All conditions',{value:'all'}),el('option','Any condition',{value:'any'}));mode.value=query.get('mode')==='any'?'any':'all';
  const modeLine=el('div',undefined,{class:'toolbar'});modeLine.append(el('label','Match',{for:mode.id}),mode);
  const conditionList=el('div'),add=el('button','Add condition',{type:'button'}),controls=[];
  let conditionId=0;
  function addCondition(initial={target:'field',field:'',op:'exists',value:'',max:''}){
    if(controls.length>=30)return;
    const id=++conditionId,row=el('div',undefined,{class:'search-condition'}),target=el('select',undefined,{'aria-label':`Condition ${id} target`});
    target.append(el('option','Field',{value:'field'}),el('option','Parameter (ID or name)',{value:'parameter'}));target.value=initial.target;
    const field=el('input',undefined,{type:'text','aria-label':`Condition ${id} field or parameter`,placeholder:'e.g. cost or 123',value:initial.field});
    const op=el('select',undefined,{'aria-label':`Condition ${id} operator`});for(const[value,label]of Object.entries(operators))op.append(el('option',label,{value}));op.value=initial.op;
    const value=el('input',undefined,{type:'text','aria-label':`Condition ${id} value`,placeholder:'Value / minimum',value:initial.value??''});
    const max=el('input',undefined,{type:'text','aria-label':`Condition ${id} maximum`,placeholder:'Maximum',value:initial.max??''});
    const remove=el('button','Remove',{type:'button','aria-label':`Remove condition ${id}`});
    const sync=()=>{value.hidden=op.value==='exists';max.hidden=op.value!=='between';value.disabled=value.hidden;max.disabled=max.hidden;};op.onchange=sync;sync();
    const control={read:()=>({target:target.value,field:field.value,op:op.value,value:value.value,max:max.value})};controls.push(control);
    remove.onclick=()=>{controls.splice(controls.indexOf(control),1);row.remove();add.disabled=false;};
    row.append(target,field,op,value,max,remove);conditionList.append(row);add.disabled=controls.length>=30;
  }
  add.onclick=()=>addCondition();
  const help=el('p','Use dump field names such as cost, name or model. Parameter conditions search attached CS2 params by ID or name. Equals is case sensitive; Contains ignores case. Ranges include both bounds. Repeated fields match if any value satisfies a condition. Assets use listing metadata such as width, frames or available.',{class:'muted'});
  advanced.append(modeLine,conditionList,add,help);
  const submit=el('button','Search',{type:'submit'}),stop=el('button','Stop',{type:'button',hidden:''}),actions=el('div',undefined,{class:'toolbar'});actions.append(submit,stop);
  const status=el('p','Enter search text or add a field condition.',{role:'status'}),error=el('p',undefined,{class:'error',role:'alert'}),results=el('div',undefined,{class:'search-results'});
  form.append(top,advanced,actions);main.append(heading,el('p','Search across config types and assets. Results are grouped by type; each result shows its matching fields.'),form,error,status,results);
  let initial=[],invalidInitial=false;
  try{initial=validateConditions(JSON.parse(query.get('conditions')??'[]'),mode.value);for(const c of initial)addCondition(c);}catch(e){invalidInitial=true;error.textContent=e.message;}
  if(!controls.length)addCondition();
  let active;
  stop.onclick=()=>active?.abort();
  const current=()=>main.isConnected;
  async function run(){
    let conditions;
    try{
      conditions=validateConditions(controls.map(c=>c.read()).filter(c=>c.field.trim()||c.value||c.max||c.op!=='exists'||c.target!=='field'),mode.value);
      if(!text.value.trim()&&!conditions.length)throw Error('Enter search text or at least one field condition.');
    }catch(e){error.textContent=e.message;return;}
    active?.abort();const controller=new AbortController();active=controller;const {signal}=controller;
    const valid=()=>current()&&active===controller&&!signal.aborted;
    error.textContent='';results.replaceChildren();stop.hidden=false;
    const selected=scope.value?[scope.value]:types,searchText=text.value,matchMode=mode.value;
    const saved=new URLSearchParams({type:'search'});if(searchText)saved.set('q',searchText);if(scope.value)saved.set('scope',scope.value);if(conditions.length)saved.set('conditions',JSON.stringify(conditions));if(matchMode==='any')saved.set('mode','any');
    // Keep a shareable query without rerendering or restarting the request.
    doc.defaultView.history.replaceState(null,'',`index.html?${saved}`);
    let completed=0,total=0,failed=0,next=0;const finished=new Set();
    const update=()=>{if(valid())status.textContent=`${total.toLocaleString()} results · ${completed}/${selected.length} types searched${failed?` · ${failed} unavailable`:''}`;};update();
    const groups=new Map();
    for(const page of selected){const section=el('section',undefined,{'data-search-type':page});section.append(el('h2',labels[page]),el('p','Waiting…',{class:'muted'}));results.append(section);groups.set(page,section);}
    try{
      const aliases=conditions.some(c=>c.target==='parameter')?parameterAliases(await loadIndex('params')):new Map();
      await Promise.all(Array.from({length:3},async()=>{
        while(next<selected.length&&valid()){
          const page=selected[next++],section=groups.get(page),progress=section.lastChild;progress.textContent='Searching…';
          try{
            const found=await searchType({page,text:searchText,conditions,mode:matchMode,aliases,loadIndex,records,asset:assetTypes.includes(page),signal,onProgress:count=>{if(valid())progress.textContent=`Checking fields… ${count.toLocaleString()} records`;if(!current())controller.abort();}});
            if(!valid())return;
            total+=found.length;section.replaceChildren(el('h2',`${labels[page]} (${found.length.toLocaleString()})`));
            if(!found.length)section.append(el('p','No matches.',{class:'muted'}));
            else{
              const list=el('ul',undefined,{class:'search-result-list'}),more=el('button','Show more',{type:'button'});let shown=0;
              const show=()=>{
                for(const row of found.slice(shown,shown+100)){
                  const item=el('li');item.append(link(page,row.id,`${row.id}: ${row.display||row.name}`));
                  const fields=el('ul',undefined,{class:'search-matches'}),unique=new Map();
                  for(const match of row.matches)unique.set(JSON.stringify([match.field,match.value,match.condition]),match);
                  const evidence=[...unique.values()],moreFields=el('button','Show more matching fields',{type:'button'});let fieldOffset=0;
                  const showFields=()=>{for(const match of evidence.slice(fieldOffset,fieldOffset+20))fields.append(el('li',`${match.field} = ${match.value}${match.condition?` (condition ${match.condition})`:''}`));fieldOffset+=20;moreFields.hidden=fieldOffset>=evidence.length;};
                  moreFields.onclick=showFields;showFields();
                  if(fields.childNodes.length)item.append(fields);list.append(item);
                  if(evidence.length>20)item.append(moreFields);
                }
                shown=Math.min(shown+100,found.length);more.hidden=shown>=found.length;more.textContent=`Show more (${shown.toLocaleString()} of ${found.length.toLocaleString()})`;
              };
              more.onclick=show;show();section.append(list,more);
            }
          }catch(e){if(!valid())return;failed++;section.replaceChildren(el('h2',labels[page]),el('p',`Search unavailable: ${e.message}`,{class:'error'}));}
          finished.add(page);completed++;update();
        }
      }));
    }catch(e){if(valid())error.textContent=e.message;}
    finally{
      if(active===controller&&current()){
        stop.hidden=true;
        if(signal.aborted){status.textContent=`Search stopped. ${total.toLocaleString()} results · ${completed}/${selected.length} types searched.`;for(const page of selected){if(finished.has(page))continue;const p=groups.get(page).querySelector('p.muted');if(p)p.textContent='Search stopped before this type completed.';}}
      }
    }
  }
  form.onsubmit=event=>{event.preventDefault();void run();};
  if(!invalidInitial&&(query.has('q')||initial.length))await run();
}
