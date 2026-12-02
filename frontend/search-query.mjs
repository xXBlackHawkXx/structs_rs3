// Raw config queries deliberately avoid typed dependency and reference parsing.
export const operators = {exists:'Exists',equals:'Equals',contains:'Contains',between:'Numeric range (inclusive)',gt:'Greater than',gte:'At least',lt:'Less than',lte:'At most'};
const numeric = value => {
  const text = String(value).trim();
  return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text) && Number.isFinite(Number(text)) ? Number(text) : null;
};
// Compare decimal strings without rounding 64-bit integer fields to doubles.
function compareNumbers(left, right) {
  const decimal = value => {
    let text=String(value).trim().toLowerCase(),sign=1;
    if(text[0]==='-'){sign=-1;text=text.slice(1);}else if(text[0]==='+')text=text.slice(1);
    const [mantissa,exponent='0']=text.split('e'),[whole,fraction='']=mantissa.split('.');
    let digits=(whole+fraction).replace(/^0+/,''),power=Number(exponent)-fraction.length;
    if(!digits)return{sign:0,digits:'0',power:0};
    const trailing=/0*$/.exec(digits)[0].length;digits=digits.slice(0,digits.length-trailing);power+=trailing;
    return{sign,digits,power};
  };
  const a=decimal(left),b=decimal(right);
  if(a.sign!==b.sign)return Math.sign(a.sign-b.sign);
  if(!a.sign)return 0;
  const length=a.digits.length+a.power-b.digits.length-b.power;
  if(length)return Math.sign(length)*a.sign;
  const width=Math.max(a.digits.length,b.digits.length),x=a.digits.padEnd(width,'0'),y=b.digits.padEnd(width,'0');
  return (x===y?0:x>y?1:-1)*a.sign;
}
export function unquote(value) {
  const text = String(value);
  return text.length >= 2 && ['"',"'"].includes(text[0]) && text.at(-1) === text[0] ? text.slice(1,-1) : text;
}
export function validateConditions(conditions, mode = 'all') {
  if (!['all','any'].includes(mode) || !Array.isArray(conditions) || conditions.length > 30) throw Error('Use up to 30 conditions and match all or any.');
  return conditions.map(condition => {
    if (!condition || !['field','parameter'].includes(condition.target) || !Object.hasOwn(operators,condition.op) || typeof condition.field !== 'string' || !condition.field.trim()) throw Error('Each condition needs a field or parameter and an operator.');
    const c = {...condition,field:condition.field.trim(),value:String(condition.value ?? ''),max:String(condition.max ?? '')};
    if (['between','gt','gte','lt','lte'].includes(c.op) && numeric(c.value) === null) throw Error(`Enter a finite number for ${c.field}.`);
    if (c.op === 'between' && (numeric(c.max) === null || compareNumbers(c.max,c.value) < 0)) throw Error(`Enter an upper bound at least as large as the lower bound for ${c.field}.`);
    return c;
  });
}
export function parameterAliases(rows) {
  const aliases = new Map();
  for (const row of rows) aliases.set(String(row.id),String(row.name));
  return aliases;
}
export function metadataFields(row) {
  return Object.entries(row).filter(([key,value]) => !['preview','refs','refsError','historicalOnly'].includes(key) && value !== null && ['string','number','boolean'].includes(typeof value)).map(([key,value]) => [key,String(value)]);
}
export function matchText(row, text) {
  const words = text.trim().toLowerCase().split(/\s+/).filter(Boolean), fields = metadataFields(row);
  if (!words.every(word => fields.some(([,value]) => value.toLowerCase().includes(word)))) return null;
  return fields.filter(([,value]) => words.some(word => value.toLowerCase().includes(word))).map(([field,value]) => ({field,value}));
}
export function matchConditions(record, conditions, mode = 'all', aliases = new Map()) {
  const fields = [['id',String(record.id)],['dump_name',record.name],...(record.fields ?? [])];
  const outcomes = conditions.map((c,index) => {
    const name = c.target === 'parameter' ? aliases.get(c.field) ?? c.field : c.field;
    const candidates = [];
    for (const [key,raw] of fields) {
      let value = String(raw), field = key;
      if (c.target === 'parameter') {
        if (key !== 'param') continue;
        const comma = value.indexOf(',');
        if (comma < 0) continue;
        const parameter = unquote(value.slice(0,comma).trim());
        if (parameter !== name && parameter !== c.field && aliases.get(parameter) !== name) continue;
        field = `param:${parameter}`; value = value.slice(comma+1);
      } else if (key !== name) continue;
      const actual = unquote(value), expected = unquote(c.value), n = numeric(actual), wanted = numeric(expected);
      const comparison=n!==null&&wanted!==null?compareNumbers(actual,expected):null;
      const matched = c.op === 'exists' ||
        (c.op === 'equals' && (actual === expected || comparison === 0)) ||
        (c.op === 'contains' && actual.toLowerCase().includes(expected.toLowerCase())) ||
        (comparison !== null && ((c.op === 'between' && comparison >= 0 && compareNumbers(actual,c.max) <= 0) ||
          (c.op === 'gt' && comparison > 0) || (c.op === 'gte' && comparison >= 0) ||
          (c.op === 'lt' && comparison < 0) || (c.op === 'lte' && comparison <= 0)));
      if (matched) candidates.push({field,value,condition:index+1});
    }
    return candidates;
  });
  if (conditions.length && !(mode === 'all' ? outcomes.every(rows=>rows.length) : outcomes.some(rows=>rows.length))) return null;
  return outcomes.flat();
}

// Incremental parser shared by the older-metadata fallback and offline builds.
export function dumpParser() {
  let record, pending;
  return {
    line(raw) {
      const line = raw.trim(), header = /^\/\/\s*(\d+)$/.exec(line);
      if (header) { const previous=record;record=undefined;pending=Number(header[1]);return previous; }
      if (line.startsWith('[') && line.endsWith(']')) {
        if (pending === undefined) throw Error('Missing numeric config ID.');
        record={id:pending,name:line.slice(1,-1),fields:[]};pending=undefined;
      } else if (line && !line.startsWith('//')) {
        const equals=line.indexOf('=');
        if (!record || equals<0) throw Error('Invalid config search source.');
        record.fields.push([line.slice(0,equals),line.slice(equals+1)]);
      }
    },
    finish(){const last=record;record=undefined;return last;},
  };
}
export function parseDump(text) {
  const parser=dumpParser(),records=[];
  for (const line of text.split(/\r?\n/)) { const record=parser.line(line);if(record)records.push(record); }
  const last=parser.finish();if(last)records.push(last);return records;
}
