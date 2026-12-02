"use strict";
(() => {
  // Horizontal overflow creates a scroll container that blocks viewport-sticky
  // CSS. Move each real header inside its own table, preserving column widths,
  // horizontal scrolling and a single accessible set of column headings.
  let headerUpdateQueued = false;
  function updateTableHeaders() {
    headerUpdateQueued = false;
    const tables = [...document.querySelectorAll('table')].filter(table => table.tHead);
    const geometry = tables.map(table => ({table, head:table.tHead, box:table.getBoundingClientRect(), height:table.tHead.getBoundingClientRect().height}));
    const positions = new Map();
    for (const {table, head, box, height} of geometry) {
      const parent = positions.get(table.parentElement?.closest('table'));
      const top = parent ? Math.max(0, parent.bottom) : 0;
      const offset = Math.max(0, Math.min(top-box.top, box.height-height));
      positions.set(table, {bottom:box.top+offset+height});
      const transform = offset ? `translateY(${offset}px)` : '';
      if (head.style.transform !== transform) head.style.transform = transform;
    }
  }
  function scheduleTableHeaders() {
    if (headerUpdateQueued) return;
    headerUpdateQueued = true;
    if (window.requestAnimationFrame) window.requestAnimationFrame(updateTableHeaders);
    else window.setTimeout(updateTableHeaders, 16);
  }
  window.addEventListener('scroll', scheduleTableHeaders, {capture:true, passive:true});
  window.addEventListener('resize', scheduleTableHeaders);
  document.addEventListener('toggle', scheduleTableHeaders, true);
  new MutationObserver(scheduleTableHeaders).observe(document.body, {childList:true, subtree:true});
  if (typeof ResizeObserver === 'function') new ResizeObserver(scheduleTableHeaders).observe(document.body);
  function renderPage() {
  const types = ['params', 'achievement_params', 'achievements', 'cursor_params', 'cursors', 'dbtables', 'dbrows', 'idkit_params', 'idkits', 'inv_params', 'invs', 'item_params', 'items', 'npc_params', 'npcs', 'scenery_params', 'scenery', 'structs', 'enums', 'quest_params', 'quests', 'quickchatcategories', 'quickchatphrases', 'varplayerbit_params', 'varplayerbits', 'varplayers', 'mapelements', 'mapsceneicons', 'animationsets', 'sequences', 'spoteffects', 'hitsplats', 'healthbars', 'models', 'categories', 'stats'];
  const lookupTypes = {models:'model',categories:'category',stats:'stat'};
  const extraConfigTypes = {varplayers:'varp',mapelements:'mel',mapsceneicons:'msi',animationsets:'bas',sequences:'seq',spoteffects:'spot',hitsplats:'hitmark',healthbars:'headbar'};
  const fieldPages = {achievements:'achievement_params',idkits:'idkit_params',invs:'inv_params',items:'item_params',npcs:'npc_params',quests:'quest_params',varplayerbits:'varplayerbit_params',scenery:'scenery_params',cursors:'cursor_params'};
  const configTypes = {params:'param',achievements:'achievement',dbtables:'dbtable',dbrows:'dbrow',idkits:'idkit',invs:'inv',items:'item',npcs:'npc',structs:'struct',enums:'enum',quests:'quest',varplayerbits:'varbit',scenery:'object',cursors:'cursor',quickchatcategories:'quickchatcat',quickchatphrases:'quickchatphrase'};
  const typeLabels = {params:'CS2 parameters',achievement_params:'Achievement fields',achievements:'Achievements',dbtables:'Database tables',dbrows:'Database rows',idkit_params:'Identity kit fields',idkits:'Identity kits',inv_params:'Inventory fields',invs:'Inventories',item_params:'Item fields',items:'Items',npc_params:'NPC fields',npcs:'NPCs',structs:'Structs',enums:'Enums',quest_params:'Quest fields',quests:'Quests',varplayerbit_params:'Varbit fields',varplayerbits:'Varbits',scenery:'Scenery',scenery_params:'Scenery fields',cursors:'Cursors',cursor_params:'Cursor fields',quickchatcategories:'Quick Chat categories',quickchatphrases:'Quick Chat phrases'};
  Object.assign(configTypes, extraConfigTypes, lookupTypes);
  Object.assign(typeLabels, {varplayers:'Player variables',mapelements:'Map elements',mapsceneicons:'Map scene icons',animationsets:'Animation sets',sequences:'Animation sequences',spoteffects:'Spot effects',hitsplats:'Hitsplats',healthbars:'Health bars'});
  Object.assign(typeLabels, {models:'Models',categories:'Categories',stats:'Stats'});
  const assetTypes = window.Rs3Runtime ? (window.Rs3Media?.types ?? []) : [];
  const browseTypes = [...types, ...assetTypes];
  Object.assign(typeLabels, {sprites:'Sprites',sounds:'Sounds',music:'Music',jingles:'Jingles'});
  const isCs2Param = row => row.kind === 'param' || row.param !== undefined;
  const previousMain = document.getElementById('main');
  const main = previousMain.cloneNode(false); previousMain.replaceWith(main);
  main.textContent = 'Loading cache data…';
  const viewToken = window.Rs3Runtime?.beginView?.();
  const navigate = value => window.Rs3Runtime?.go ? window.Rs3Runtime.go(value) : (location.href = value);
  const query = new URLSearchParams(location.search);
  const page = query.get('type');
  const id = query.get('id');
  const collator = new Intl.Collator(undefined, {numeric: true, sensitivity: 'base'});
  const number = n => Number(n).toLocaleString();
  let manifest;
  let keyLabels;
  let cursorPreviews;
  let parameterNames;
  function loadItemImage(image, identifier, onFailure, eager = false) {
    const source = `https://chisel.weirdgloop.org/gazproj/icons/png/${identifier}.png`;
    let retries = 0, retryTimer, complete = false;
    // Keep the sprite's space while loading, including between retries.
    image.loading = eager ? 'eager' : 'lazy';
    image.decoding = 'async';
    image.style.visibility = 'hidden';
    image.onload = () => {
      complete = true;
      clearTimeout(retryTimer);
      image.hidden = false; image.style.visibility = '';
    };
    image.onerror = () => {
      if (complete || retryTimer) return;
      if (retries === 2) { complete = true; onFailure(); return; }
      retries++;
      retryTimer = setTimeout(() => {
        retryTimer = null;
        if (!image.isConnected) return;
        image.loading = 'eager';
        image.src = `${source}?retry=${retries}`;
      },retries === 1 ? 500 : 1500);
    };
    image.src = source;
  }
  function readableWords(value) {
    const words = String(value).replace(/([a-z])([A-Z])/g, '$1 $2').split(/[_\s]+/).filter(Boolean).map(word => {
      if (keyLabels.words[word.toLowerCase()]) return keyLabels.words[word.toLowerCase()];
      const numbered = word.match(/^([a-z]+)(\d+)$/i);
      return numbered ? (keyLabels.words[numbered[1].toLowerCase()] || numbered[1]) + ' ' + numbered[2] : word;
    }).join(' ');
    return words.charAt(0).toUpperCase() + words.slice(1);
  }
  function readableKey(row, ownerPage = page) {
    const key = String(row.key_name ?? row.key);
    const owner = ownerPage.endsWith('_params') ? Object.keys(fieldPages).find(type => fieldPages[type] === ownerPage) : ownerPage;
    const shared = isCs2Param(row) || ownerPage === 'params';
    const exact = (!shared && keyLabels.pages[owner]?.[key]) || keyLabels.common[key];
    if (exact) return exact;
    if (/^param_\d+$/.test(key) && keyLabels.parameters[key]) return readableWords(keyLabels.parameters[key]);
    let match;
    if (owner === 'sequences' && (match = key.match(/^(frame|iframe|delay|sound)(\d+)$/))) return `${{frame:'Animation frame',iframe:'Secondary animation frame',delay:'Frame delay',sound:'Frame sound'}[match[1]]} ${match[2]}`;
    if (owner === 'mapelements' && (match = key.match(/^(polygonpoint|polygonoutline)(\d+)$/))) return `${match[1] === 'polygonpoint' ? 'Polygon point' : 'Polygon outline'} ${match[2]}`;
    if (owner === 'animationsets' && (match = key.match(/^(readyanim|walkanim|runanim|crawlanim|walkturn|runturn|crawlturn)(?:_([blr]))?$/))) return `${{readyanim:'Idle animation',walkanim:'Walk animation',runanim:'Run animation',crawlanim:'Crawl animation',walkturn:'Walk turn animation',runturn:'Run turn animation',crawlturn:'Crawl turn animation'}[match[1]]}${match[2] ? ' (' + {b:'backwards',l:'left',r:'right'}[match[2]] + ')' : ''}`;
    if ((match = key.match(/^recol(hsl)?(\d+)([sd])$/))) return `${match[3] === 's' ? 'Original' : 'Replacement'} ${match[1] ? 'HSL ' : ''}colour ${match[2]}`;
    if ((match = key.match(/^retex(\d+)([sd])$/))) return `${match[2] === 's' ? 'Original' : 'Replacement'} texture ${match[1]}`;
    if ((match = key.match(/^(man|woman)(wear|head)(\d*)$/))) return `${match[1] === 'man' ? 'Male' : 'Female'} ${match[2] === 'wear' ? 'worn' : 'head'} model ID${match[3] ? ' ' + match[3] : ''}`;
    if ((match = key.match(/^(model|head|modeloffset|headicon)(\d+)$/))) return `${{model:'Model ID',head:'Head model ID',modeloffset:'Model offset',headicon:'Head icon'}[match[1]]} ${match[2]}`;
    if ((match = key.match(/^(op|iop|membersop|cursor|icursor|stock|count|wearpos|col|objvar)(\d+)$/))) {
      const labels = {op:owner === 'items' ? 'Ground action' : 'Action',iop:'Inventory action',membersop:'Members action',cursor:'Ground action cursor',icursor:'Inventory action cursor',stock:'Base stock',count:'Stack variant',wearpos:'Equipment slot',col:'Column',objvar:'Item variable'};
      return `${labels[match[1]]} ${match[2]}`;
    }
    if (key === 'wearpos') return 'Equipment slot 1';
    if ((match = key.match(/^stat(attack|strength|defence|constitution|ranged|magic|prayer|summoning|herblore|slayer|necromancy)$/))) return `${readableWords(match[1])} skill`;
    return readableWords(key);
  }
  function el(tag, text, attrs = {}) {
    const node = document.createElement(tag);
    if (text !== undefined && text !== null) node.textContent = String(text);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    return node;
  }
  function url(type, id) {
    const q = new URLSearchParams({type});
    if (id !== undefined) q.set('id', id);
    return `index.html?${q}`;
  }
  function markerIcon(type) {
    const iconType = {
      structs:'struct', dbrows:'dbrow', achievements:'achievement', enums:'enum',
      quests:'quest', npcs:'npc', idkits:'idkit', invs:'inv', varplayerbits:'varplayerbit',
      params:'param', dbtables:'dbtable', items:'item', scenery:'scenery', cursors:'cursor',
      quickchatcategories:'quickchatcategory', quickchatphrases:'quickchatphrase', varplayers:'varplayer',
      mapelements:'mapelement', mapsceneicons:'mapsceneicon', animationsets:'animationset',
      sequences:'sequence', spoteffects:'spoteffect', hitsplats:'hitsplat', healthbars:'healthbar', models:'model', categories:'category', stats:'stat',
    }[type];
    if (!iconType) return null;
    const icon = el('img', null, {class:'struct-icon', src:`images/${iconType}-icon.png`, alt:'', width:'11', height:'11', loading:'lazy'});
    icon.onerror = () => { icon.hidden = true; };
    return icon;
  }
  function link(type, id, text, showIcon = false) {
    const target = el('a', text ?? id, {href: url(type, id)});
    const icon = showIcon && id !== undefined ? markerIcon(type) : null;
    if (icon) target.prepend(icon);
    return target;
  }
  function navigation() {
    const compareLabels = (a, b) => collator.compare(typeLabels[a], typeLabels[b]);
    const select = el('select', null, {id:'config-type', 'aria-label':'Browse config type'});
    select.append(el('option', 'Choose a config type', {value:''}));
    for (const [label, isField] of [['Game configs',false],['Parameters and fields',true]]) {
      const group = el('optgroup', null, {label});
      for (const type of types.filter(type => (type === 'params' || type.endsWith('_params')) === isField).sort(compareLabels)) group.append(el('option', typeLabels[type], {value:type}));
      select.append(group);
    }
    if (assetTypes.length) {
      const group = el('optgroup', null, {label:'Cache assets'});
      for (const type of [...assetTypes].sort(compareLabels)) group.append(el('option', typeLabels[type], {value:type}));
      select.append(group);
    }
    select.value = browseTypes.includes(page) ? page : '';
    select.onchange = () => navigate(select.value ? url(select.value) : 'index.html');
    const controls = document.getElementById('nav');
    controls.append(el('label', 'Browse', {for:'config-type'}), select);
    const globalSearch = el('form', null, {class:'header-search', role:'search', action:'index.html'});
    const searchType = el('input', null, {type:'hidden', name:'type', value:'search'});
    const searchText = el('input', null, {type:'search', name:'q', 'aria-label':'Search all config types and assets', placeholder:'Search all types…'});
    globalSearch.append(searchType, searchText, el('button', 'Search', {type:'submit'}), link('search', undefined, 'Advanced'));
    globalSearch.onsubmit = event => { event.preventDefault(); navigate(`index.html?${new URLSearchParams({type:'search',q:searchText.value})}`); };
    controls.append(globalSearch);
    const changes = link('changes', undefined, 'Changes');
    if (page === 'changes') changes.setAttribute('aria-current', 'page');
    controls.append(changes);
    if (browseTypes.includes(page) && id !== null) {
      const browse = link(page, undefined, 'Browse all');
      browse.className = 'browse-all';
      browse.setAttribute('aria-label', `Browse all ${typeLabels[page].toLowerCase()}`);
      controls.append(browse);
    }
    if (!browseTypes.includes(page)) return;
    const breadcrumbs = document.getElementById('breadcrumbs');
    const trail = el('ol');
    const home = el('li'); home.append(el('a', 'Browse configs', {href:'index.html'})); trail.append(home);
    const collection = el('li');
    if (id === null) collection.append(el('span', typeLabels[page], {'aria-current':'page'}));
    else collection.append(link(page, undefined, typeLabels[page]));
    trail.append(collection);
    if (id !== null) {
      const current = el('li');
      current.append(el('span', page.endsWith('_params') ? readableKey({key_name:id}) : `#${id}`, {'aria-current':'page', title:id}));
      trail.append(current);
    }
    breadcrumbs.replaceChildren(trail); breadcrumbs.hidden = false;
  }
  function configShortcuts(data) {
    const fieldPage = page.endsWith('_params');
    const owner = fieldPage ? Object.keys(fieldPages).find(type => fieldPages[type] === page) : page;
    const configType = configTypes[owner];
    const typeLabel = fieldPage ? `${configType} field` : configType;
    const name = data.display || data.rows.find(row => !row.parsedKey && row.key === 'name')?.raw || data.name || `${typeLabel} ${id}`;
    const showLinks = ['items','npcs','achievements','scenery','quests','structs'].includes(page);
    const shortcuts = el('div', null, {class: showLinks ? 'config-shortcuts' : 'config-graphic', role: 'group', 'aria-label': `${typeLabel} ${showLinks ? 'links' : 'preview'}`});
    if (page === 'items') {
      const icon = el('img', null, {alt: `${name} icon`,width:'32',height:'32'});
      loadItemImage(icon,id,() => { icon.style.visibility = 'hidden'; },true);
      shortcuts.append(icon);
    } else {
      const sprite = data.preview?.kind === 'image' ? data.preview : data.rows.find(row => ['sprite','icon','graphic'].includes(row.key))?.parsed.find(value => value.kind === 'image');
      if (sprite) {
        const icon = el('img', null, {src: sprite.src, alt: `${name} icon`});
        icon.onerror = () => { icon.hidden = true; };
        shortcuts.append(icon);
      }
    }
    if (!showLinks) return shortcuts.childNodes.length ? shortcuts : document.createDocumentFragment();
    const wiki = 'https://runescape.wiki/w/';
    const search = text => wiki + 'Special:Search?' + new URLSearchParams({search:text});
    const wikiName = page === 'varplayerbits' ? `RuneScape:Varbit/${id}` : fieldPage ? `${configType} ${name} field` : name;
    const tool = {items:'mrid',npcs:'mrnd',scenery:'mrod'}[page];
    const cursorGraphic = data.preview?.kind === 'image' ? data.preview : data.rows.find(row => row.key === 'graphic')?.parsed.find(value => value.kind === 'image');
    const cursorTarget = cursorGraphic?.src || `https://github.com/${manifest.repository}/blob/${manifest.revision}/config/dump.cursor`;
    const quickchat = ['quickchatcategories','quickchatphrases'].includes(owner);
    const sourceDump = quickchat || Object.hasOwn(extraConfigTypes, owner);
    const lookupQuery = new URLSearchParams({q:`${Math.max(0,Number(id) - 15)}-${Number(id) + 15}`,h:id});
    const chisel = sourceDump ? `https://github.com/${manifest.repository}/blob/${manifest.revision}/config/dump.${configType}` : tool ? `https://chisel.weirdgloop.org/gazproj/${tool}?${lookupQuery}` : owner === 'cursors' ? cursorTarget : owner === 'scenery' ? 'https://chisel.weirdgloop.org/gazproj/mrod' : `https://chisel.weirdgloop.org/structs_rs3/${fieldPage ? 'index.html?' + new URLSearchParams({type:page}) : url(page,id)}`;
    const bucket = {items:'item_id',npcs:'npc_id',achievements:'achievement_id',scenery:'object_id',quests:'quest_id',structs:'struct_id'}[page];
    const idSearch = bucket ? wiki + 'Special:Bucket?' + new URLSearchParams({bucket,select:'*',where:`{"id",${Number(id)}}`}) : search(`${typeLabel} "${id}"`);
    const targets = [
      ['m', chisel, sourceDump ? 'Open source config dump' : tool ? `Lookup this ID in ${tool.toUpperCase()}` : owner === 'cursors' ? cursorGraphic ? 'Open cursor graphic' : 'Open cursor config dump' : owner === 'scenery' ? 'Browse scenery in MROD' : fieldPage ? 'Browse this field type in Chisel' : 'Open this config in Chisel'],
      ['p', fieldPage ? search(wikiName) : wiki + encodeURIComponent(wikiName.replaceAll(' ', '_')), fieldPage ? 'Find wiki documentation for this field' : 'Go to this wiki page'],
      ['s', search(fieldPage ? wikiName : name), 'Search the wiki for this name'],
      ['l', fieldPage ? search(wikiName) : wiki + 'Special:Lookup?' + new URLSearchParams({type:configType,id,name:wikiName}), fieldPage ? 'Find wiki documentation for this field' : 'Wiki lookup by ID (falls back to name)'],
      [bucket ? 'b' : 'i', idSearch, bucket ? `Search Wiki Bucket for this ${typeLabel} ID` : `Search the wiki for this ${typeLabel} ${fieldPage ? 'name' : 'ID'}`],
    ];
    for (const [label, href, title] of targets) {
      if (label === 'm' && !tool) continue;
      shortcuts.append(el('a', label, {href, title, 'aria-label': title, target: '_blank', rel: 'noopener noreferrer'}));
    }
    return shortcuts;
  }
  async function json(path, allowMissing = false) {
    if (window.Rs3Runtime && path.startsWith('data/')) return window.Rs3Runtime.json(path);
    if (window.Rs3Runtime && path === 'key_labels.json') return window.Rs3Runtime.asset(path, async () => { const response = await fetch(path); if (!response.ok) throw Error('Could not load field labels.'); return response.json(); });
    const compressed = manifest?.compression === 'gzip' && path.startsWith('data/') && path !== 'data/manifest.json';
    const target = compressed ? path + '.gz' : path;
    const response = await fetch(target);
    if (allowMissing && response.status === 404) return null;
    if (!response.ok) throw new Error(`Could not load ${target} (HTTP ${response.status}).`);
    if (compressed) {
      if (typeof DecompressionStream !== 'function') throw new Error('Please use a current browser to read this compressed cache data.');
      return new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).json();
    }
    return response.json();
  }
  function parsed(value) {
    if (!value) return el('span', '');
    if (value.kind === 'inline') {
      const span = el('span');
      value.values.forEach(part => span.append(parsed(part)));
      return span;
    }
    if (value.kind === 'list') {
      const list = el('span');
      value.values.forEach((item, i) => { if (i) list.append(el('br')); list.append(parsed(item)); });
      return list;
    }
    if (value.kind === 'table') {
      const view = table(value.headers);
      view.table.classList.add('parsed-table');
      for (const cells of value.rows) {
        const row = view.body.insertRow();
        cells.forEach(cell => row.insertCell().append(parsed(cell)));
      }
      return view.wrapper;
    }
    if (value.kind === 'image') {
      const span = el('span', null, {class:'graphic-value'});
      const image = el('img', null, {src:value.src, alt:value.text, loading:'lazy'});
      image.onerror = () => { image.hidden = true; };
      if (manifest.runtime && value.src?.startsWith('runtime-sprite:')) {
        const target = link('sprites', value.src.slice(15), ''); target.append(image); span.append(target);
      } else span.append(image);
      span.append(el('span', value.text, {class:'muted'}));
      return span;
    }
    if (value.type) {
      const preview = value.type === 'items' ? `https://chisel.weirdgloop.org/gazproj/icons/png/${value.id}.png` : value.type === 'cursors' ? cursorPreviews.get(Number(value.id)) || value.preview?.src : value.preview?.kind === 'image' ? value.preview.src : null;
      const target = link(value.type, value.id, `${value.id}: ${value.text}`, !preview);
      if (preview) {
        const span = el('span',null,{class:value.type === 'items' ? 'stock-parsed-item' : value.type === 'cursors' ? 'cursor-reference' : 'config-reference'});
        const image = el('img',null,{alt:'',width:'32',height:'32',loading:'lazy'});
        const failed = () => {
          image.style.visibility = 'hidden';
          if (!span.querySelector('.preview-fallback')) {
            const fallback = markerIcon(value.type);
            if (fallback) {
              const placeholder = el('span',null,{class:'preview-fallback','aria-hidden':'true'});
              placeholder.append(fallback); span.append(placeholder);
            }
          }
        };
        image.addEventListener('load',() => {
          image.style.visibility = '';
          span.querySelector('.preview-fallback')?.remove();
        });
        if (value.type === 'items') loadItemImage(image,value.id,failed);
        else { image.onerror = failed; image.src = preview; }
        span.append(image,target);
        return span;
      }
      return target;
    }
    return el('span', value.text);
  }
  function achievementRows(rows) {
    const out = [], groups = new Map();
    for (const row of rows) {
      if (row.group !== 'achievement-requirements') { out.push(row); continue; }
      if (!groups.has(row.key)) {
        const grouped = {...row, raw:'', parsed:[{...row.parsed[0], rows:[]}]};
        groups.set(row.key, grouped); out.push(grouped);
      }
      const grouped = groups.get(row.key);
      grouped.raw += (grouped.raw ? '\n' : '') + row.raw;
      grouped.parsed[0].rows.push(...row.parsed[0].rows);
    }
    return out;
  }
  async function databaseRows(data) {
    const refs = data.dbrows || [];
    main.append(el('h2', `Database rows (${number(refs.length)})`));
    if (!refs.length) { main.append(el('p', 'This table has no database rows.', {class:'muted'})); return; }
    const columns = data.rows.filter(row => row.key === 'column').map(row => {
      const [key, ...types] = row.raw.split(',').map(part => part.trim());
      return {key, types, split:['obj,int','dbrow,int'].includes(types.join(','))};
    });
    const view = table(['Row', ...columns.map(column => readableKey(column))]);
    view.table.classList.add('database-rows');
    columns.forEach((column, i) => {
      const cell = view.head.cells[i + 1];
      cell.dataset.column = column.key;
      cell.title = column.key;
      cell.append(el('span', column.types.join(', '), {class:'db-column-type'}));
      if (column.split) { cell.colSpan = 2; cell.scope = 'colgroup'; }
    });
    if (columns.length) main.append(el('p', 'null = no explicit value; see the table defaults above.', {class:'muted'}));
    const controls = el('div', null, {class:'pagination'});
    const previous = el('button', 'Previous', {type:'button'});
    const next = el('button', 'Next', {type:'button'});
    const status = el('span', '', {role:'status'});
    const retry = el('button', 'Retry loading rows', {type:'button', hidden:''});
    controls.append(previous, status, next, retry);
    if (refs.length <= 100) { previous.hidden = true; next.hidden = true; }
    main.append(controls, view.wrapper);
    const chunks = new Map();
    let offset = 0;
    async function render() {
      previous.disabled = true; next.disabled = true; retry.hidden = true;
      status.classList.remove('error');
      status.textContent = 'Loading database rows…';
      view.body.replaceChildren();
      try {
        const batch = refs.slice(offset, offset + 100);
        const chunkIds = [...new Set(batch.map(ref => Math.floor(ref.id / manifest.chunkSize)))];
        await Promise.all(chunkIds.map(async chunkId => {
          if (!chunks.has(chunkId)) {
            const pending = json(`data/dbrows/${chunkId}.json`).catch(error => { chunks.delete(chunkId); throw error; });
            chunks.set(chunkId, pending);
          }
          await chunks.get(chunkId);
        }));
        const loaded = new Map(await Promise.all(chunkIds.map(async chunkId => [chunkId, await chunks.get(chunkId)])));
        for (const ref of batch) {
          const record = loaded.get(Math.floor(ref.id / manifest.chunkSize))[ref.id];
          if (!record) throw new Error(`Could not find database row #${ref.id}.`);
          const columnValues = columns.map(column => record.rows.filter(row => row.key === column.key));
          const height = Math.max(1, ...columnValues.map(values => values.length));
          const recordRows = Array.from({length:height}, () => {
            const row = view.body.insertRow(); row.dataset.dbrow = ref.id; return row;
          });
          const rowLink = recordRows[0].insertCell(); rowLink.rowSpan = height; rowLink.dataset.column = 'id';
          rowLink.append(link(ref.type,ref.id,`${ref.id}: ${ref.text}`));
          columns.forEach((column, columnIndex) => {
            const values = columnValues[columnIndex];
            if (!values.length) {
              const cell = recordRows[0].insertCell(); cell.dataset.column = column.key; cell.rowSpan = height;
              if (column.split) cell.colSpan = 2;
              cell.className = 'db-null';
              cell.append(el('span', 'null', {title:'No explicit value'}));
              return;
            }
            values.forEach((value, index) => {
              const span = index === values.length - 1 ? height - index : 1;
              const cell = recordRows[index].insertCell(); cell.dataset.column = column.key; cell.rowSpan = span;
              const entry = el('div', null, {class:column.split ? 'db-value db-item-value' : 'db-value', title:value.raw});
              cell.append(entry);
              if (column.split) {
                entry.append(parsed(value.parsed?.[0]));
                const quantity = recordRows[index].insertCell();
                quantity.dataset.column = `${column.key}-quantity`; quantity.className = 'stock-parsed-quantity'; quantity.rowSpan = span;
                const amount = el('div', null, {class:'db-value db-item-value'});
                amount.append(parsed(value.parsed?.[1])); quantity.append(amount);
              } else {
                (value.parsed || []).forEach((part, i) => { if (i) entry.append(document.createTextNode(', ')); entry.append(parsed(part)); });
              }
            });
          });
        }
        status.textContent = `${number(offset + 1)}–${number(Math.min(offset + 100, refs.length))} of ${number(refs.length)} rows`;
      } catch (error) {
        view.body.replaceChildren();
        status.textContent = error.message; status.classList.add('error'); retry.hidden = false;
      }
      previous.disabled = offset === 0; next.disabled = offset + 100 >= refs.length;
    }
    previous.onclick = () => { offset -= 100; render(); };
    next.onclick = () => { offset += 100; render(); };
    retry.onclick = render;
    await render();
  }
  function table(headers) {
    const wrapper = el('div', null, {class: 'table-wrap'});
    const table = el('table');
    const head = table.createTHead().insertRow();
    headers.forEach(title => head.append(el('th', title, {scope: 'col'})));
    const body = table.createTBody();
    wrapper.append(table);
    return {wrapper, table, head, body};
  }
  function heading(text) { main.append(el('h1', text)); document.title = `${text} · RS3 cache configs`; }
  function indexPage() {
    heading('RuneScape 3 cache configs');
    main.append(el('p', 'Browse config definitions, typed values, and references.'));
    const list = el('ul', null, {class: 'categories'});
    const counts = [];
    for (const type of [...browseTypes].sort(collator.compare)) {
      const item = el('li');
      const count = el('span', manifest.counts[type] === undefined && manifest.runtime ? 'Loading…' : number(manifest.counts[type] ?? 0));
      item.append(link(type, undefined, assetTypes.includes(type) ? typeLabels[type].toLowerCase() : type), count);
      list.append(item);
      if (manifest.runtime && manifest.counts[type] === undefined) counts.push({type, count});
    }
    main.append(list);
    // Keep the index usable while counts arrive; limit cold source reads.
    let next = 0;
    async function loadCounts() {
      while (main.isConnected && next < counts.length) {
        const {type, count} = counts[next++];
        try { const value = await window.Rs3Runtime.count(type); manifest.counts[type] = value; count.textContent = number(value); }
        catch (error) { count.textContent = 'Unavailable'; count.title = error.message; }
      }
    }
    if (counts.length) void Promise.all([loadCounts(), loadCounts()]);
  }
  async function listing() {
    heading(typeLabels[page]);
    const lookup = Object.hasOwn(lookupTypes, page);
    const rows = await json(`data/${page}/index.json`);
    if (!main.isConnected) return;
    const toolbar = el('form', null, {class: 'toolbar', role: 'search'});
    const search = el('input', null, {type: 'search', placeholder: 'Search ID, name or value', 'aria-label': 'Search configs', value: query.get('q') || ''});
    const filter = el('select', null, {'aria-label': 'Filter records'});
    for (const [value, text] of [['all', 'All records'], ['named', 'Named records'], ['empty', 'Empty records'], ['referenced', 'Referenced records']]) {
      if (!lookup || value !== 'empty') {
        const option = el('option', text, {value});
        if (value === 'referenced' && rows.some(row => row.refs == null)) option.disabled = true;
        filter.append(option);
      }
    }
    filter.value = query.get('filter') || 'all';
    if (!filter.value || filter.selectedOptions[0]?.disabled) filter.value = 'all';
    const jump = el('input', null, {type: page.endsWith('_params') ? 'text' : 'number', min: '0', placeholder: page.endsWith('_params') ? 'Field name' : 'ID', 'aria-label': 'Go to ID', style: 'width:140px'});
    const go = el('button', 'Go to ID', {type: 'submit'});
    toolbar.append(search, filter, jump, go);
    const historical = el('input', null, {type:'checkbox'});
    if (manifest.runtime && window.Rs3Runtime.configTypes[page]) {
      const label = el('label'); label.append(historical, document.createTextNode(' Include historical IDs')); toolbar.append(label);
      let loaded = false;
      historical.onchange = async () => {
        if (historical.checked && !loaded) {
          historical.disabled = true;
          try {
            const present = new Set(rows.map(row => Number(row.id)));
            for (const id of await window.Rs3Runtime.historicalIds(page)) if (!present.has(id)) rows.push({id, name:`${window.Rs3Runtime.configTypes[page]}_${id}`, size:null, refs:null, historicalOnly:true});
            loaded = true;
          } catch (error) { historical.checked = false; main.append(el('p',error.message,{class:'error',role:'alert'})); }
          finally { historical.disabled = false; }
        }
        offset = 0; render();
      };
    }
    toolbar.addEventListener('submit', e => { e.preventDefault(); if (jump.value !== '') navigate(url(page, jump.value)); });
    main.append(toolbar);
    const legend = el('p', null, {class: 'legend muted'});
    legend.append(el('span', 'Named', {class: 'named'}));
    if (!lookup) legend.append(el('span', 'Empty', {class: 'empty'}));
    main.append(legend);
    const headers = lookup ? ['id', 'name', 'refs'] : ['id', 'name', 'size', 'refs'];
    const quickchat = ['quickchatcategories','quickchatphrases'].includes(page);
    if (quickchat) headers.splice(2, 0, 'display');
    if (page === 'enums') headers.splice(3, 0, 'keyType', 'valType');
    if (page === 'params' || page.endsWith('_params')) headers.splice(1, 0, 'type');
    if (page.endsWith('_params')) headers.push('example');
    const view = table(headers);
    const pagination = el('div', null, {class: 'pagination'});
    const previous = el('button', 'Previous', {type: 'button'});
    const next = el('button', 'Next', {type: 'button'});
    const status = el('span', '', {role: 'status'});
    const count = el('select', null, {'aria-label': 'Rows per page'});
    for (const n of [100, 250, 500]) count.append(el('option', `${n} rows`, {value: n}));
    pagination.append(previous, status, next, count);
    main.append(pagination, view.wrapper);
    let offset = Math.max(0, Number(query.get('page') || 1) - 1) * 100;
    let sort = 'id', direction = 1;
    const isNamed = r => !/^(param|struct|enum|obj|npc|loc|cursor|inv|quest|idk|idkit|dbrow|dbtable|varbit|achievement|chatcat|chatphrase|varplayer|mel|msi|bas|seq|spotanim|hitmark|headbar|model|category|stat)_\d+$/.test(r.name);
    function render() {
      const needle = search.value.trim().toLowerCase();
      const filtered = rows.filter(r => (!r.historicalOnly || historical.checked) && (!needle || [r.id, r.name, r.display, r.type, r.example].some(v => String(v ?? '').toLowerCase().includes(needle))) && (filter.value === 'all' || filter.value === 'named' && isNamed(r) || filter.value === 'empty' && r.size === 0 || filter.value === 'referenced' && r.refs > 0));
      filtered.sort((a, b) => direction * (typeof a[sort] === 'number' ? a[sort] - b[sort] : collator.compare(String(a[sort] ?? ''), String(b[sort] ?? ''))));
      const limit = Number(count.value);
      offset = Math.min(offset, Math.max(0, Math.ceil(filtered.length / limit) - 1) * limit);
      const fragment = document.createDocumentFragment();
      for (const record of filtered.slice(offset, offset + limit)) {
        const row = el('tr', null, {class: isNamed(record) ? 'struct-named' : !lookup && record.size === 0 ? 'struct-empty' : ''});
        for (const key of headers) {
          const cell = el('td', null, {class: ['id','size','refs'].includes(key) ? 'numeric' : ''});
          if (key === 'id') cell.append(link(page, record.id));
          else if (key === 'refs' && record.refs == null) {
            cell.textContent = record.historicalOnly ? '—' : 'Unavailable';
            cell.title = record.historicalOnly ? 'This record is absent from the current cache.' : record.refsError || 'Reference counts are unavailable for this snapshot.';
          }
          else cell.textContent = record[key] ?? '';
          if (key === 'name' && !quickchat && record.display && record.display !== record.name) cell.append(el('br'), el('span', record.display, {class: 'muted'}));
          if (key === 'name' && record.historicalOnly) cell.append(el('br'), el('span', 'Absent from latest cache', {class:'muted'}));
          row.append(cell);
        }
        fragment.append(row);
      }
      view.body.replaceChildren(fragment);
      if (!filtered.length) { const row = view.body.insertRow(); const cell = row.insertCell(); cell.colSpan = headers.length; cell.textContent = 'No matching records.'; }
      status.textContent = filtered.length ? `${number(offset + 1)}–${number(Math.min(offset + limit, filtered.length))} of ${number(filtered.length)}` : '0 records';
      previous.disabled = offset === 0; next.disabled = offset + limit >= filtered.length;
      for (const [i, key] of headers.entries()) view.head.cells[i].setAttribute('aria-sort', key === sort ? direction === 1 ? 'ascending' : 'descending' : 'none');
      const q = new URLSearchParams({type: page});
      if (search.value) q.set('q', search.value);
      if (filter.value !== 'all') q.set('filter', filter.value);
      if (offset) q.set('page', Math.floor(offset / limit) + 1);
      history.replaceState(null, '', `?${q}`);
    }
    for (const [i, key] of headers.entries()) {
      const title = key === 'display' && quickchat ? page === 'quickchatphrases' ? 'Phrase' : 'Description' : key;
      const button = el('button', title, {type: 'button', 'aria-label': `Sort by ${title}`});
      button.onclick = () => { direction = sort === key ? -direction : 1; sort = key; render(); };
      view.head.cells[i].replaceChildren(button);
    }
    search.oninput = filter.onchange = count.onchange = () => { offset = 0; render(); };
    previous.onclick = () => { offset -= Number(count.value); render(); };
    next.onclick = () => { offset += Number(count.value); render(); };
    render();
  }
  async function configHistory() {
    if (manifest.runtime) return null;
    const info = manifest.history;
    if (!info || page.endsWith('_params') || Object.hasOwn(lookupTypes, page)) return null;
    const chunk = Math.floor(Number(id) / info.chunkSize);
    if (!info.chunks[page]?.includes(chunk)) return null;
    return (await json(`data/history/${page}/${chunk}.json`))[Number(id)] || null;
  }
  function historyParameter(field) {
    const base = field.identity?.field || field.field.split('[',1)[0];
    if (base !== 'param') return null;
    const entry = field.identity?.entry;
    let identifier = entry?.type === 'param' && Number.isSafeInteger(entry.id) && entry.id >= 0 ? entry.id : null;
    let name;
    for (const raw of [field.field,field.after_field,field.before_field]) {
      const match = raw?.match(/^param\[([^\]]+)\]$/);
      if (!match) continue;
      const numeric = match[1].match(/^(?:param_)?(\d+)$/);
      if (identifier === null && numeric && Number.isSafeInteger(Number(numeric[1]))) identifier = Number(numeric[1]);
      if (!numeric && !name) name = match[1];
    }
    return {id:identifier,name};
  }
  async function loadHistoryLabels(entry) {
    if (!entry?.events.some(event => event.fields.some(field => historyParameter(field)?.id != null))) return;
    if (!parameterNames) {
      const definitions = manifest.runtime ? await window.Rs3Runtime.asset('parameter-names', () => json('data/params/index.json')) : await json('data/params/index.json');
      parameterNames = new Map(definitions.map(param => [Number(param.id),param.name]));
    }
  }
  function historyFieldLabel(field, owner = page) {
    const param = historyParameter(field);
    if (!param) return el('span',readableKey({key_name:field.identity?.field || field.field}, owner),{class:'history-field-label'});
    const current = parameterNames?.get(param.id);
    const knownName = current && !/^param_\d+$/.test(current) ? current : param.name;
    const key = knownName || (param.id !== null ? `param_${param.id}` : 'param');
    const alias = !knownName && keyLabels.parameters[key];
    const label = knownName || alias ? readableKey({kind:'param',key_name:key}) : param.id !== null ? `Parameter ${param.id}` : 'Parameter';
    const title = current && knownName === current ? `Current parameter name: ${current} (ID ${param.id})` : alias ? `Parameter alias: ${alias}` : `Parameter: ${key}`;
    return el('span',label,{class:'history-field-label',title});
  }
  function diffSequence(before, after) {
    let start = 0, endBefore = before.length, endAfter = after.length;
    while (start < endBefore && start < endAfter && before[start] === after[start]) start++;
    while (endBefore > start && endAfter > start && before[endBefore - 1] === after[endAfter - 1]) { endBefore--; endAfter--; }
    const result = before.slice(0, start).map(value => ({kind:'equal',value}));
    const n = endBefore - start, m = endAfter - start;
    // Bound work for very large values. Common prefixes and suffixes still stay unchanged.
    if (n * m > 250000) {
      before.slice(start,endBefore).forEach(value => result.push({kind:'removed',value}));
      after.slice(start,endAfter).forEach(value => result.push({kind:'added',value}));
    } else {
      const width = m + 1, lengths = new Uint32Array((n + 1) * width);
      for (let i = n - 1; i >= 0; i--) {
        for (let j = m - 1; j >= 0; j--) {
          lengths[i * width + j] = before[start + i] === after[start + j] ? 1 + lengths[(i + 1) * width + j + 1] : Math.max(lengths[(i + 1) * width + j],lengths[i * width + j + 1]);
        }
      }
      let i = 0, j = 0;
      while (i < n || j < m) {
        if (i < n && j < m && before[start + i] === after[start + j]) { result.push({kind:'equal',value:before[start + i]}); i++; j++; }
        else if (i < n && (j === m || lengths[(i + 1) * width + j] >= lengths[i * width + j + 1])) result.push({kind:'removed',value:before[start + i++]});
        else result.push({kind:'added',value:after[start + j++]});
      }
    }
    before.slice(endBefore).forEach(value => result.push({kind:'equal',value}));
    return result;
  }
  function historyDiff(before, after) {
    const sides = {removed:[],added:[]};
    const tokens = value => value.match(/[\p{L}_][\p{L}\p{N}_]*|\p{N}+|\s+|[^\s]/gu) || [];
    let removed = [], added = [];
    function flush() {
      for (let i = 0; i < Math.max(removed.length,added.length); i++) {
        if (i < removed.length && i < added.length) {
          const parts = diffSequence(tokens(removed[i]),tokens(added[i]));
          for (const side of ['removed','added']) sides[side].push(parts.filter(part => part.kind === 'equal' || part.kind === side));
        } else {
          if (i < removed.length) sides.removed.push([{kind:'removed',value:removed[i]}]);
          if (i < added.length) sides.added.push([{kind:'added',value:added[i]}]);
        }
      }
      removed = []; added = [];
    }
    for (const part of diffSequence(before || [],after || [])) {
      if (part.kind === 'equal') {
        flush();
        sides.removed.push([part]); sides.added.push([part]);
      } else (part.kind === 'removed' ? removed : added).push(part.value);
    }
    flush();
    return sides;
  }
  function historyValue(values, highlights, side) {
    const cell = el('td');
    if (values === null || values === undefined) {
      cell.append(el('span', 'Not present', {class:'muted history-absent'}));
      return cell;
    }
    for (const [index,value] of values.entries()) {
      const line = el('div', null, {class:'history-value'});
      const parts = highlights[index];
      if (value === '') {
        const changed = parts.some(part => part.kind !== 'equal') || parts.length === 0;
        line.append(el(changed ? side === 'removed' ? 'del' : 'ins' : 'span', '"" (empty string)', changed ? {class:`history-diff-${side}`} : {}));
      } else {
        // Text nodes keep cache markup literal, including inside highlighted fragments.
        for (const part of parts) line.append(part.kind === 'equal' ? document.createTextNode(part.value) : el(side === 'removed' ? 'del' : 'ins', part.value, {class:`history-diff-${side}`}));
      }
      cell.append(line);
    }
    return cell;
  }
  function parsedHistoryValue(values, decoded) {
    const cell = el('td');
    if (values === null || values === undefined) {
      cell.append(el('span', 'Not present', {class:'muted history-absent'}));
      return cell;
    }
    for (const [index,value] of values.entries()) {
      const line = el('div', null, {class:'history-value history-parsed-value',title:`Raw value: ${value}`});
      if (value === '') line.textContent = '"" (empty string)';
      else if (decoded?.[index]) line.append(parsed(decoded[index]));
      else line.textContent = value;
      // Keep adjacent table cells separate when comparing their displayed text.
      line.querySelectorAll('.parsed-table th, .parsed-table td').forEach(cell => cell.append(document.createTextNode(' ')));
      cell.append(line);
    }
    return cell;
  }
  function highlightHistoryValue(line, parts, side) {
    const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    let offset = 0;
    const ranges = parts.map(part => {
      const range = {start:offset,end:offset + part.value.length,changed:part.kind !== 'equal'};
      offset = range.end;
      return range;
    });
    offset = 0;
    let index = 0;
    for (const node of nodes) {
      const end = offset + node.textContent.length;
      const fragment = document.createDocumentFragment();
      while (index < ranges.length && ranges[index].end <= offset) index++;
      for (let i = index; i < ranges.length && ranges[i].start < end; i++) {
        const range = ranges[i];
        const text = node.textContent.slice(Math.max(range.start,offset) - offset,Math.min(range.end,end) - offset);
        if (text) fragment.append(range.changed ? el(side === 'removed' ? 'del' : 'ins',text,{class:`history-diff-${side}`}) : document.createTextNode(text));
      }
      node.replaceWith(fragment);
      offset = end;
    }
  }
  function historyCells(field, mode) {
    if (mode === 'raw') {
      const changes = historyDiff(field.before,field.after);
      return [historyValue(field.before,changes.removed,'removed'),historyValue(field.after,changes.added,'added')];
    }
    const cells = [parsedHistoryValue(field.before,field.before_parsed),parsedHistoryValue(field.after,field.after_parsed)];
    const lines = cells.map(cell => [...cell.querySelectorAll(':scope > .history-value')]);
    const changes = historyDiff(...lines.map(values => values.map(value => value.textContent)));
    for (const [index,side] of ['removed','added'].entries()) lines[index].forEach((line,i) => highlightHistoryValue(line,changes[side][i],side));
    return cells;
  }
  function appendHistory(entry, info = manifest.history, target = main) {
    if (!info?.types.includes(page)) return;
    const events = entry?.events || [];
    target.append(el('h2', `History (${number(events.length)})`, {id:'history'}));
    target.append(el('p', info.coverageText || `Available comparisons: ${info.from} to ${info.through}. This is not a complete history of the cache.`, {class:'muted'}));
    if (!events.length) {
      target.append(el('p', info.emptyMessage || 'No changes recorded in the imported comparisons.', {class:'muted'}));
      return;
    }
    let mode = 'raw';
    const refresh = [];
    const format = el('fieldset',null,{class:'history-format'});
    format.append(el('legend','History values'));
    for (const value of ['raw','parsed']) {
      const label = el('label');
      const input = el('input',null,{type:'radio',name:'history-format',value});
      input.checked = value === mode;
      input.onchange = () => { if (input.checked) { mode = value; refresh.forEach(update => update()); } };
      label.append(input,document.createTextNode(value === 'raw' ? ' Raw' : ' Parsed'));
      format.append(label);
    }
    target.append(format);
    const legend = el('p', null, {class:'history-legend'});
    legend.append(el('span', 'Removed text', {class:'history-diff-removed'}), document.createTextNode(' · '), el('span', 'Added text', {class:'history-diff-added'}));
    target.append(legend);
    for (const event of [...events].reverse()) {
      const report = info.reports[event.report];
      const disclosure = el('details', null, {class:'history-entry'});
      const summary = el('summary');
      summary.append(el('time', report.after.date, {datetime:report.after.date}),
        el('span', {added:'Added',removed:'Removed',modified:'Modified'}[event.kind], {class:`history-kind history-${event.kind}`}),
        document.createTextNode(`Revision ${report.after.revision ?? '?'} · ${number(event.fields.length)} fields`));
      disclosure.append(summary);
      let rendered = false;
      function render() {
        if (rendered) return;
        rendered = true;
        const provenance = el('p', `${report.before.date} → ${report.after.date}`, {class:'muted'});
        disclosure.append(provenance);
        if (!event.fields.length) {
          disclosure.append(el('p', 'No explicit field changes in this event.', {class:'muted'}));
          return;
        }
        const view = table(['Field','Before','After']);
        view.table.classList.add('history-table');
        const more = el('button', 'Show more fields', {type:'button'});
        let shown = 0;
        function showMore() {
          for (const field of event.fields.slice(shown, shown + 100)) {
            const row = view.body.insertRow();
            const key = row.insertCell();
            key.append(historyFieldLabel(field), el('code', field.field));
            key.title = [field.before_field,field.after_field].filter(Boolean).join(' → ');
            function update() {
              while (row.cells.length > 1) row.deleteCell(1);
              row.append(...historyCells(field,mode));
            }
            refresh.push(update); update();
          }
          shown = Math.min(shown + 100, event.fields.length);
          more.hidden = shown === event.fields.length;
          more.textContent = `Show more fields (${number(event.fields.length - shown)} remaining)`;
        }
        more.onclick = showMore;
        showMore(); disclosure.append(view.wrapper, more);
      }
      disclosure.addEventListener('toggle', () => { if (disclosure.open) render(); });
      target.append(disclosure);
    }
  }
  async function streamedHistory(entry, info, target) {
    await loadHistoryLabels(entry);
    appendHistory(entry, info, target);
  }
  function appendReferences(references, target, complete = true) {
    target.append(el('h2', `References (${number(references.length)})`));
    if (references.length) {
      const groups = new Map();
      for (const ref of references) { if (!groups.has(ref.type)) groups.set(ref.type, []); groups.get(ref.type).push(ref); }
      for (const [type, refs] of groups) {
        const disclosure = el('details'); disclosure.open = groups.size === 1;
        disclosure.append(el('summary', `${type} (${number(refs.length)})`));
        const list = el('ul', null, {class: 'reference-list'});
        const more = el('button','Show more references',{type:'button'});
        let shown = 0;
        function showMoreReferences() {
          const fragment = document.createDocumentFragment();
          for (const ref of refs.slice(shown,shown+250)) { const li = el('li'); li.append(parsed(ref)); fragment.append(li); }
          shown = Math.min(shown+250,refs.length); list.append(fragment);
          more.hidden = shown === refs.length;
          more.textContent = `Show more (${number(refs.length-shown)} remaining)`;
          more.setAttribute('aria-label',`Show more ${type} references, ${number(refs.length-shown)} remaining`);
        }
        more.onclick = showMoreReferences;
        showMoreReferences();
        disclosure.append(list);
        if (refs.length > 250) disclosure.append(more);
        target.append(disclosure);
      }
    } else target.append(el('p', complete ? 'No references found in the imported config types.' : 'Checking incoming references…', {class: 'muted'}));
  }
  async function detail() {
    const nativeField = page.endsWith('_params');
    if (!(nativeField ? /^[a-zA-Z0-9_]+$/ : /^\d+$/).test(id)) throw new Error(nativeField ? 'Enter a valid config field name.' : 'The config ID must be a non-negative integer.');
    const [chunk, past] = await Promise.all([
      json(`data/${page}/${nativeField ? 'field-' + encodeURIComponent(id) : Math.floor(Number(id) / manifest.chunkSize)}.json`, !nativeField),
      configHistory(),
    ]);
    await loadHistoryLabels(past);
    if (!main.isConnected) return;
    const data = chunk?.[nativeField ? id : Number(id)];
    if (!data) {
      if (manifest.runtime && !nativeField) {
        heading(`${page.toUpperCase()} #${id}`);
        main.append(el('p', 'This config is not present in the latest published dump.'));
        await window.Rs3Runtime.historyInto(page, id, main, streamedHistory);
        return;
      }
      if (!past) throw new Error(`Could not find ${page} #${id}.`);
      heading(`${page.toUpperCase()} #${id}${past.name ? ': ' + past.name : ''}`);
      main.append(el('p', 'This config is not present in the current dump.'));
      appendHistory(past);
      return;
    }
    heading(`${page.toUpperCase()} #${id}${data.name ? ': ' + data.name : ''}`);
    const pageMetadata = el('dl', null, {class:'table-metadata', hidden:''});
    const isEnumDefinition = row => !row.parsedKey && ['inputtype','outputtype','default'].includes(row.key);
    const definitions = page === 'enums' ? data.rows.filter(isEnumDefinition) : page === 'params' ? data.rows : [];
    for (const row of definitions) {
      const pair = el('div', null, {'data-column':row.key});
      const value = el('dd', null, {title:`Raw value: ${row.raw}`});
      (row.parsed || []).forEach((part, i) => { if (i) value.append(document.createTextNode(', ')); value.append(parsed(part)); });
      pair.append(el('dt', readableKey(row)), value);
      pageMetadata.append(pair); pageMetadata.hidden = false;
    }
    if (data.param !== undefined) main.append(link('params', data.param, 'Parameter definition'));
    if (data.display && data.display !== data.name) main.append(el('p', data.display));
    main.append(configShortcuts(data), pageMetadata);
    function appendRows(rows, label, target = main, paging = nativeField ? data.rowPaging : null) {
      const total = paging?.total ?? rows.length, pages = new Map([[0, rows]]);
      let currentRows = rows, pageRequest = 0;
      const shared = [];
      if (page !== 'invs' && rows.length && !rows.every(isCs2Param)) {
        const firstName = String(rows[0].key_name ?? rows[0].key);
        const firstType = rows[0].type || 'unknown';
        if (rows.every(row => String(row.key_name ?? row.key) === firstName)) shared.push({key:'key_name', label:'Key name', value:readableKey(rows[0]), title:`Dump key: ${firstName}`});
        if ((!paging || paging.types.length <= 1) && rows.every(row => (row.type || 'unknown') === firstType)) shared.push({key:'type', label:'Type', value:firstType});
      }
      const headers = ['raw_key', 'key_name', 'raw_val', 'type', 'parsed_val'].filter(key => !shared.some(entry => entry.key === key));
      const view = table(headers);
      headers.forEach((key, i) => { view.head.cells[i].dataset.column = key; });
      const isQuantityRow = row => !isCs2Param(row) && (
        (['invs','inv_params'].includes(page) && /^stock\d+$/.test(String(row.key_name ?? row.key))) ||
        (['items','item_params'].includes(page) && /^count\d+$/.test(String(row.key_name ?? row.key))) ||
        (page === 'dbrows' && ['obj,int','dbrow,int'].includes(row.type?.replace(/\s/g, '')) && row.parsed?.length === 2)
      );
      const splitQuantity = rows.some(isQuantityRow);
      if (splitQuantity) {
        view.table.classList.add('stock-value-table');
        for (const cell of view.head.cells) {
          if (cell.dataset.column === 'parsed_val') { cell.colSpan = 2; cell.scope = 'colgroup'; }
        }
      }
      if (shared.length) {
        const summary = nativeField || page === 'enums' || (page === 'params' && label === 'uses') ? pageMetadata : el('dl', null, {class:'table-metadata'});
        summary.hidden = false;
        for (const entry of shared) {
          if (entry.key === 'type' && definitions.some(row => row.key === (page === 'enums' ? 'outputtype' : 'type') && row.raw === entry.value)) continue;
          const pair = el('div', null, {'data-column':entry.key});
          pair.append(el('dt', entry.label), el('dd', entry.value, entry.title ? {title:entry.title} : {}));
          const existing = [...summary.children].find(child => child.dataset.column === entry.key);
          if (existing) existing.replaceWith(pair);
          else if (entry.key === 'key_name') summary.prepend(pair);
          else summary.append(pair);
        }
        if (summary !== pageMetadata) target.append(summary);
      }
      let offset = 0;
      const controls = el('div', null, {class: 'pagination'});
      const previous = el('button', 'Previous', {type: 'button'});
      const next = el('button', 'Next', {type: 'button'});
      const status = el('span', '', {role: 'status'});
      function render() {
        view.body.replaceChildren();
        for (const row of paging ? currentRows : rows.slice(offset, offset + 250)) {
          const tr = view.body.insertRow();
          const keyCell = tr.insertCell();
          keyCell.dataset.column = 'raw_key';
          if (row.param !== undefined) keyCell.append(link('params', row.param));
          else if (row.parsedKey) keyCell.append(parsed(row.parsedKey));
          else {
            const nativePage = fieldPages[page];
            if (nativePage && !isCs2Param(row)) keyCell.append(link(nativePage, row.key, row.key));
            else keyCell.textContent = row.key;
          }
          if (headers.includes('key_name')) {
            const nameCell = tr.insertCell(); nameCell.dataset.column = 'key_name';
            nameCell.textContent = readableKey(row);
            nameCell.title = `Dump key: ${row.key_name ?? row.key}`;
          }
          const rawCell = tr.insertCell(); rawCell.dataset.column = 'raw_val'; rawCell.className = 'raw-value'; rawCell.textContent = row.raw;
          if (headers.includes('type')) {
            const typeCell = tr.insertCell(); typeCell.dataset.column = 'type'; typeCell.textContent = row.type || 'unknown';
          }
          const valueCell = tr.insertCell();
          valueCell.dataset.column = 'parsed_val';
          if (splitQuantity && isQuantityRow(row)) {
            valueCell.dataset.column = 'parsed_item';
            valueCell.append(parsed(row.parsed?.[0]));
            const quantityCell = tr.insertCell();
            quantityCell.dataset.column = 'parsed_quantity'; quantityCell.className = 'stock-parsed-quantity';
            quantityCell.append(parsed(row.parsed?.[1]));
          } else {
            if (splitQuantity) valueCell.colSpan = 2;
            (row.parsed || []).forEach((value, i) => { if (i) valueCell.append(document.createTextNode(', ')); valueCell.append(parsed(value)); });
          }
        }
        status.textContent = `${number(offset + 1)}–${number(Math.min(offset + 250, total))} of ${number(total)} ${label}`;
        previous.disabled = offset === 0; next.disabled = offset + 250 >= total;
      }
      const errors = el('div');
      async function showPage(at) {
        const token = ++pageRequest;
        errors.replaceChildren();previous.disabled = next.disabled = true;
        try {
          if (paging) {
            const number = Math.floor(at / 250);
            if (!pages.has(number)) pages.set(number, window.Rs3Runtime.rowPage(paging, number).catch(error => { pages.delete(number); throw error; }));
            const loaded = await pages.get(number);
            if (token !== pageRequest || !target.isConnected) return;
            currentRows = loaded;
          }
          offset = at;render();
        } catch (error) {
          if (token === pageRequest && target.isConnected) { render();window.Rs3Runtime.errorBox(errors,error,()=>showPage(at)); }
        }
      }
      previous.onclick = () => showPage(offset - 250);next.onclick = () => showPage(offset + 250);
      controls.append(previous, status, next);
      if (total > 250) target.append(controls);
      else target.append(el('p', `${number(total)} ${label}`, {class:'muted'}));
      target.append(view.wrapper, errors); render();
    }
    if (fieldPages[page] || ['mapelements','sequences'].includes(page)) {
      let fields = data.rows.filter(row => !isCs2Param(row));
      if (page === 'achievements') fields = achievementRows(fields);
      const params = data.rows.filter(isCs2Param);
      main.append(el('h2', 'Native fields'));
      if (fields.length) appendRows(fields, 'fields');
      else main.append(el('p', 'This config has no explicit native fields.'));
      if (params.length || ['items','npcs','quests','scenery'].includes(page)) {
        main.append(el('h2', 'cs2 params'));
        if (params.length) appendRows(params, 'parameters');
        else main.append(el('p', 'This file does not have cs2 params.'));
      }
    } else if (page === 'params') {
      if (!definitions.length) main.append(el('p', 'This parameter has no explicit definition fields.', {class:'muted'}));
    } else if (page === 'enums') {
      const entries = data.rows.filter(row => !isEnumDefinition(row));
      if (entries.length) appendRows(entries, 'entries');
      else main.append(el('p', 'This enum has no explicit entries.', {class:'muted'}));
    } else if (data.rows.length) appendRows(data.rows, nativeField ? 'uses' : 'fields');
    else if (!Object.hasOwn(lookupTypes, page)) main.append(el('p', 'This config has no explicit fields.'));
    if (data.uses?.length) { main.append(el('h2', `Parameter uses (${number(data.uses.length)})`)); appendRows(data.uses, 'uses'); }
    const usesSection = manifest.runtime && data.referencesPending && page === 'params' ? el('section') : null;
    if (usesSection) {
      usesSection.append(el('h2', 'Parameter uses'), el('p', 'Loading parameter uses…', {class:'muted', role:'status'}));
      main.append(usesSection);
    }
    if (page === 'dbtables') await databaseRows(data);
    appendHistory(past);
    if (manifest.runtime && !nativeField) {
      const history = el('section'); main.append(history);
      void window.Rs3Runtime.historyInto(page, id, history, streamedHistory);
    }
    if (manifest.runtime && (data.referencesPending || nativeField)) {
      const referenceSection = el('section'); main.append(referenceSection);
      void window.Rs3Runtime.references(page, id, referenceSection, (result, target) => {
        target.replaceChildren();
        appendReferences(result.references, target, result.complete);
        if (page === 'params' && (result.uses.length || result.complete)) {
          usesSection.replaceChildren(el('h2', `Parameter uses (${number(result.usesPaging?.total ?? result.uses.length)})`));
          if (result.uses.length) appendRows(result.uses, 'uses', usesSection, result.usesPaging);
        }
      });
    } else appendReferences(data.references, main);
    if (data.source) {
      const source = el('details'); source.append(el('summary', 'Source config'), el('pre', data.source)); main.append(source);
    }
  }
  async function start() {
    try {
      if (page === 'changes') {
        // Retained comparisons remain usable even if the live-cache catalogue
        // is temporarily unavailable. This route needs no current definitions.
        keyLabels = await json('key_labels.json');
        cursorPreviews = new Map();
        if (window.Rs3Runtime?.isCurrent && !window.Rs3Runtime.isCurrent(viewToken)) return;
        main.replaceChildren();
        document.getElementById('nav').replaceChildren();
        document.getElementById('breadcrumbs').hidden = true;
        document.getElementById('provenance').replaceChildren(document.createTextNode('Available comparisons follow the published snapshot history.'));
        navigation();
        const {renderChanges} = await import('./changes.mjs');
        await renderChanges({main,query,labels:typeLabels,navigate,link,fieldLabel:historyFieldLabel,fieldCells:historyCells});
        return;
      }
      let cursors;
      manifest = await json('data/manifest.json');
      [keyLabels, cursors] = await Promise.all([json('key_labels.json'), manifest.runtime ? Promise.resolve([]) : json('data/cursors/index.json')]);
      cursorPreviews = new Map(cursors.filter(cursor => cursor.preview?.kind === 'image').map(cursor => [Number(cursor.id),cursor.preview.src]));
      if (window.Rs3Runtime?.isCurrent && !window.Rs3Runtime.isCurrent(viewToken)) return;
      main.replaceChildren();
      document.getElementById('nav').replaceChildren();
      document.getElementById('breadcrumbs').hidden = true;
      document.getElementById('provenance').replaceChildren();
      navigation();
      const footer = document.getElementById('provenance');
      footer.append(document.createTextNode('Cache dumps: '), el('a', manifest.repository, {href: `https://github.com/${manifest.repository}/tree/${manifest.revision}/config`}), document.createTextNode(manifest.runtime ? ` · Latest published cache #${manifest.cache} · ${manifest.date} · ${manifest.revision.slice(0, 12)}` : ` · ${manifest.local ? 'Local input' : 'Commit ' + manifest.revision.slice(0, 12)} · Built ${new Date(manifest.built).toLocaleDateString('en-GB')}`));
      if (!page) indexPage();
      else if (page === 'search') {
        const {renderSearch} = await import('./search.mjs');
        const searchTypes = [...types.filter(type => !type.endsWith('_params')), ...assetTypes];
        await renderSearch({main,query,types:searchTypes,labels:typeLabels,assetTypes:[...assetTypes,...Object.keys(lookupTypes)],navigate,link,
          loadIndex:type => manifest.runtime ? window.Rs3Runtime.searchIndex(type) : json(`data/${type}/index.json`),
          async *records(type,signal) {
            if (manifest.runtime) { yield* window.Rs3Runtime.searchRecords(type,signal); return; }
            const {parseDump} = await import('./search-query.mjs');
            const index = await json(`data/${type}/index.json`);
            for (const chunk of new Set(index.map(row => Math.floor(Number(row.id)/manifest.chunkSize)))) {
              signal.throwIfAborted();
              const details = await json(`data/${type}/${chunk}.json`),batch=[];
              for (const detail of Object.values(details)) {
                if (typeof detail.source !== 'string') throw Error('Source fields are missing. Rebuild the config data.');
                batch.push(...parseDump(detail.source));
              }
              yield batch;
            }
          },
        });
      }
      else if (manifest.runtime && window.Rs3Media.types.includes(page)) await window.Rs3Media.render(page, id, main, appendReferences);
      else if (!types.includes(page)) throw new Error(`Unknown config type: ${page}`);
      else if (id === null) await listing();
      else await detail();
    } catch (error) {
      main.replaceChildren(el('h1', 'Could not load cache data'), el('p', error.message, {class: 'error'}));
      main.append(el('p', manifest?.runtime || window.Rs3Runtime ? 'Check the connection to the upstream cache services, then reload to retry.' : location.protocol === 'file:' ? 'Open the viewer over HTTP: run python tools/serve.py after python -m builder.build.' : 'Build or refresh the data with python -m builder.build, then run python tools/serve.py.'), el('a', 'Back to configs', {href: 'index.html'}));
    }
  }
  return start();
  }
  window.Rs3Render = renderPage;
  window.Rs3Runtime?.installNavigation?.(renderPage);
  return renderPage();
})();
