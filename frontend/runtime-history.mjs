// Adapt streamed history to the original renderer, preserving its labels,
// Raw/Parsed controls, word-level highlights and field pagination.
function recordFields(source) {
  const fields=new Map();if(source===null)return fields;
  for(const line of source.split(/\r?\n/)){
    const split=line.indexOf('=');if(split<1)continue;
    const base=line.slice(0,split);let value=line.slice(split+1),key=base;
    if(base==='param'||base==='val'){const at=value.indexOf(',');if(at>=0){key+=`[${value.slice(0,at)}]`;value=value.slice(at+1);}}
    if(!fields.has(key))fields.set(key,{base,values:[]});fields.get(key).values.push(value);
  }return fields;
}
function decoded(values){
  return values?.map(value=>{
    let text=value;
    if(/^".*"$/.test(text)){try{text=JSON.parse(text);}catch{}}
    else if(/^'.*'$/.test(text))text=text.slice(1,-1).replace(/\\'/g,"'").replace(/\\\\/g,'\\');
    return {text};
  })??null;
}
export function rendererHistory(result,page,coverageText){
  const reports=[],events=[];
  for(const event of result.events){
    const before=recordFields(event.before),after=recordFields(event.after),fields=[];
    for(const key of new Set([...before.keys(),...after.keys()])){
      const a=before.get(key),b=after.get(key);if(JSON.stringify(a?.values)===JSON.stringify(b?.values))continue;
      const base=b?.base??a.base;
      fields.push({field:key,identity:{field:base},before_field:a?key:null,after_field:b?key:null,before:a?.values??null,after:b?.values??null,before_parsed:decoded(a?.values),after_parsed:decoded(b?.values)});
    }
    const at=result.revisions?.findIndex(r=>r.sha===event.revision.sha),previous=result.revisions?.[at-1];
    const report=reports.length;reports.push({before:previous??{date:'Not previously observed'},after:event.revision});
    events.push({report,fields,kind:event.after===null?'removed':event.before===null?'added':'modified',firstObserved:!!event.first});
  }
  return {entry:{events},info:{types:[page],reports,from:result.from,through:result.through,coverageText,emptyMessage:result.missing?'This record has no published timeline. This does not establish that it has never changed.':undefined}};
}
