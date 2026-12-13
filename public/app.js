"use strict";
const KEY = 'tagbook-data-v1';
const SAMPLE_VERSION = 4;   // bump whenever the sample data changes so older copies refresh
const CATEGORIES = ['Sweatshirts & hoodies','Sweatpants & joggers','Tops','Bottoms','Dresses','Outerwear','Shoes','Bags','Accessories','Activewear','Kids','Other'];
const EXP_CATS = ['Postage','Packaging','Supplies','Mileage','Platform fees','Other'];
const COND = {nwt:'New with tags', nwot:'New without tags', used:'Used'};
const TYPES = {payout:'Sale payout', purchase:'Inventory purchase', expense:'Business expense'};

let db, canPersist = true, unreadableData = null;
let tab = 'items', itemFilter = 'unsold', itemQuery = '', guideBy = 'brand';
let insightYear = new Date().getFullYear(), chartMode = 'combo';
let sheetSave = null, pendingImport = null, gateNext = null, photoTarget = null;

/* ---------- helpers ---------- */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt = new Intl.NumberFormat('en-US', {style:'currency', currency:'USD'});
const money = n => fmt.format(n || 0);
const sum = (arr, f) => arr.reduce((s, x) => s + (f(x) || 0), 0);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const pad = n => String(n).padStart(2, '0');
const iso = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const today = () => iso(new Date());
const yearOf = d => d ? parseInt(String(d).slice(0, 4), 10) : null;
const byDateDesc = (a, b) => (b.date || '').localeCompare(a.date || '');
function num(v){
  if (v === null || v === undefined) return null;
  let s = String(v).replace(/[$,\s]/g, '');
  if (s === '') return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  const n = parseFloat(s);
  return isNaN(n) ? null : (neg ? -n : n);
}
function days(a, b){
  if (!a || !b) return null;
  const d = (new Date(b + 'T00:00:00') - new Date(a + 'T00:00:00')) / 86400000;
  return isNaN(d) ? null : Math.round(d);
}
function fmtDate(d){
  if (!d) return '';
  const x = new Date(d + 'T00:00:00');
  if (isNaN(x)) return d;
  const opts = {month:'short', day:'numeric'};
  if (x.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
  return x.toLocaleDateString('en-US', opts);
}
function hash(s){ let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); }
function normDate(s){
  s = String(s || '').trim();
  let m;
  if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) return m[1] + '-' + pad(m[2]) + '-' + pad(m[3]);
  if ((m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/))) { let y = +m[3]; if (y < 100) y += 2000; return y + '-' + pad(m[1]) + '-' + pad(m[2]); }
  const d = new Date(s);
  return isNaN(d) ? null : iso(d);
}
function toast(msg){
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), 2600);
}

/* ---------- storage ---------- */
function freshDb(){
  return {
    v:1, demo:false, items:[], sets:[], expenses:[], txns:[], dismissed:[],
    rules:[
      {match:'usps', type:'expense'}, {match:'pirate ship', type:'expense'}, {match:'ups store', type:'expense'},
      {match:'fedex', type:'expense'}, {match:'goodwill', type:'purchase'}, {match:'salvation army', type:'purchase'},
      {match:'savers', type:'purchase'}, {match:'thrift', type:'purchase'}
    ],
    settings:{fedRate:12, cityRate:0, cityName:'', schoolRate:0, slowDays:60, shipFree:true, lastBackup:null}
  };
}
function load(){
  try {
    localStorage.setItem('__tb', '1'); localStorage.removeItem('__tb');
    const raw = localStorage.getItem(KEY);
    if (raw) {
      let parsed;
      try { parsed = JSON.parse(raw); }
      catch (e) { unreadableData = raw; throw e; }   // keep the original text so it can be saved for recovery
      db = Object.assign(freshDb(), parsed);
      db.settings = Object.assign(freshDb().settings, db.settings || {});
      // Still in sample mode but saved by an older version: load the latest samples (real data is never touched).
      if (db.demo && db.sampleVersion !== SAMPLE_VERSION) { db = sampleDb(); localStorage.setItem(KEY, JSON.stringify(db)); clearPhotos(); }
    } else { db = sampleDb(); localStorage.setItem(KEY, JSON.stringify(db)); }
  } catch (e) { canPersist = false; db = sampleDb(); }
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
}
function save(){
  if (!canPersist) return;
  try { localStorage.setItem(KEY, JSON.stringify(db)); }
  catch (e) { toast('Couldn’t save. This phone’s browser storage is full or blocked.'); }
}

/* ---------- photos (kept in IndexedDB, which holds far more than localStorage) ---------- */
const photoStore = (() => {
  let p;
  const open = () => p || (p = new Promise((res, rej) => {
    const r = indexedDB.open('tagbook-photos', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('photos');
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
  const run = (mode, fn) => open().then(idb => new Promise((res, rej) => {
    const t = idb.transaction('photos', mode); const req = fn(t.objectStore('photos'));
    t.oncomplete = () => res(req && req.result); t.onerror = () => rej(t.error);
  }));
  return {
    get: id => run('readonly', st => st.get(id)),
    put: (id, v) => run('readwrite', st => st.put(v, id)),
    del: id => run('readwrite', st => st.delete(id)),
    clear: () => run('readwrite', st => st.clear())
  };
})();
const photoCache = new Map();
// Skipped when saving is off (private mode, or saved data couldn't be read) so real photos are never wiped.
function clearPhotos(){ photoCache.clear(); if (canPersist) photoStore.clear().catch(() => {}); }
function loadImage(file){
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file); const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); res(img); };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('bad image')); };
    img.src = url;
  });
}
function shrink(img, max, q){
  const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas');
  c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', q);
}
async function makePhoto(file){ const img = await loadImage(file); return {full: shrink(img, 1200, .8), thumb: shrink(img, 240, .72)}; }
function hydratePhotos(){
  document.querySelectorAll('img[data-photo]').forEach(img => {
    const id = img.dataset.photo;
    if (photoCache.has(id)) { img.src = photoCache.get(id); return; }
    photoStore.get(id).then(ph => { if (ph) { photoCache.set(id, ph.thumb); img.src = ph.thumb; } }).catch(() => {});
  });
}

/* ---------- sample data (tutorial mode) ---------- */
function sampleDb(){
  const ago = n => { const d = new Date(); d.setDate(d.getDate() - n); return iso(d); };
  const SH = 'Sweatshirts & hoodies', SP = 'Sweatpants & joggers';
  const G = 'Depop', SA = 'eBay', SV = 'Mercari', GS = 'Goodwill', FB = 'Depop bundle';
  // name, brand, size, category, where found, cost, bought (days ago), listed, sold, list price, sold price
  const rows = [
    ['Club Fleece hoodie, gray','Nike','M',SH,G,4,150,148,140,28,26],
    ['Club joggers, black','Nike','L',SP,G,3,150,148,135,24,22],
    ['Crewneck sweatshirt, navy','Nike','L',SH,SA,5,140,139,131,25,24],
    ['Tech Fleece joggers, black','Nike','M',SP,SV,9.99,138,137,128,45,42],
    ['Sportswear sweatpants, gray','Nike','S',SP,GS,2,132,131,120,22,20],
    ['Vintage center swoosh crewneck','Nike','XL',SH,G,7,128,127,112,45,40],
    ['Therma-FIT hoodie, black','Nike','M',SH,SV,6,120,119,113,28,26],
    ['Track pants, black','Adidas','M',SP,G,4,118,117,100,24,20],
    ['Dri-FIT tee, white','Nike','L','Tops',G,3.5,115,114,85,14,10],
    ['Club Fleece hoodie, black','Nike','L',SH,SA,4,110,109,104,30,28],
    ['Joggers, heather gray','Nike','XL',SP,G,3,105,104,96,24,22],
    ['Reverse Weave crewneck','Champion','M',SH,SV,6.99,100,99,90,32,30],
    ['Quarter-zip pullover','Nike','M',SH,GS,2,98,97,80,25,22],
    ['Tech Fleece hoodie, olive','Nike','L',SH,SV,10,95,94,88,50,46],
    ['Club Fleece hoodie, heather','Nike','L',SH,G,4,90,89,84,28,27],
    ['Rival hoodie, gray','Under Armour','M',SH,G,4,88,87,55,22,16],
    ['Sweatpants, navy','Nike','M',SP,SA,3,85,84,78,22,21],
    ['Crewneck sweatshirt, red','Nike','L',SH,G,4,80,79,72,26,25],
    ['Dri-FIT tee, black','Nike','S','Tops',G,3,78,77,50,14,9],
    ['Club joggers, black','Nike','M',SP,FB,2.5,70,69,63,24,23],
    ['Vintage spellout crewneck','Nike','L',SH,GS,5,65,64,55,42,38],
    ['Pullover hoodie, gray','Nike','XL',SH,SV,5.99,60,59,52,28,26],
    ['Sweatpants, black','Nike','L',SP,G,3,55,54,47,22,22],
    ['Trefoil hoodie, navy','Adidas','M',SH,G,5,50,49,40,26,24],
    ['Tech Fleece joggers, gray','Nike','L',SP,SV,9,45,44,36,45,40],
    ['Club Fleece hoodie, navy','Nike','M',SH,G,4,40,39,30,28,28],
    ['Joggers, charcoal','Nike','S',SP,SA,3,35,34,25,22,20],
    ['Phoenix Fleece crewneck','Nike','M',SH,G,6,30,29,20,32,30],
    ['Crewneck sweatshirt, black','Nike','M',SH,FB,2.5,25,24,14,26,25],
    ['Sweatpants, gray','Nike','M',SP,G,3,18,17,8,22,20],
    ['Dri-FIT tee, blue','Nike','XL','Tops',G,3,100,99,null,15,null],
    ['Joggers, black','Under Armour','M',SP,G,4,90,88,null,20,null],
    ['Windrunner jacket','Nike','L','Outerwear',SV,8,75,72,null,35,null],
    ['Club Fleece hoodie, gray','Nike','S',SH,G,4,20,19,null,28,null],
    ['Tech Fleece hoodie, black','Nike','M',SH,SV,10,15,14,null,48,null],
    ['Club joggers, black','Nike','XL',SP,SA,3,12,11,null,24,null],
    ['Crewneck sweatshirt, white','Nike','L',SH,G,4,8,7,null,26,null],
    ['Sweatpants, navy','Nike','L',SP,GS,2,6,5,null,22,null],
    ['Pullover hoodie, black','Nike','M',SH,G,4,3,null,null,null,null],
    ['Joggers, gray','Nike','L',SP,G,3,3,null,null,null,null],
    ['Quarter-zip pullover, navy','Nike','S',SH,SA,5,2,null,null,null,null]
  ];
  const d = freshDb(); d.demo = true; d.sampleVersion = SAMPLE_VERSION;
  d.items = rows.map(([name, brand, size, category, source, cost, b, l, s, lp, sp], k) => {
    const status = s != null ? 'sold' : l != null ? 'listed' : 'stock';
    const buyShip = source === GS ? 0 : source === FB ? 1.5 : (k % 3 === 0 ? 3 : 2);
    return {id: uid(), created: ago(b), name, brand, size, category, source, cost, buyShip, boughtDate: ago(b), status,
      listPrice: status === 'stock' ? null : lp, listedDate: l != null ? ago(l) : null,
      soldPrice: status === 'sold' ? sp : null, soldDate: status === 'sold' ? ago(s) : null,
      shipping: status === 'sold' ? 0 : null, fees: status === 'sold' ? 0 : null, notes: ''};
  });
  const NWT = [3, 13, 24, 27, 34], NWOT = [9, 25];
  d.items.forEach((it, k) => { it.condition = NWT.includes(k) ? 'nwt' : NWOT.includes(k) ? 'nwot' : 'used'; });
  d.items[38].lookingFor = 'Black Club Fleece joggers, size M';
  d.items[40].lookingFor = 'Navy joggers, size S';
  const mk = (name, size, source, cost, buyShip, b, condition, category) => {
    const it = {id: uid(), created: ago(b), name, brand: 'Nike', size, category, source, cost, buyShip, boughtDate: ago(b),
      status: 'stock', listPrice: null, listedDate: null, soldPrice: null, soldDate: null, shipping: null, fees: null, notes: '', condition};
    d.items.push(it); return it;
  };
  const addSet = (name, its, status, l, sd, lp, sp) => {
    const st = {id: uid(), name, status, listPrice: lp, listedDate: l != null ? ago(l) : null, soldPrice: sp, soldDate: sd != null ? ago(sd) : null,
      shipping: status === 'sold' ? 0 : null, fees: status === 'sold' ? 0 : null};
    its.forEach(i => { i.setId = st.id; }); d.sets.push(st); applySet(st, d);
  };
  addSet('Club Fleece set, gray', [mk('Club Fleece hoodie, gray', 'M', 'Depop', 5, 2, 70, 'used', SH), mk('Club Fleece joggers, gray', 'M', 'Depop', 4, 2, 62, 'used', SP)], 'sold', 60, 52, 60, 56);
  addSet('Tech Fleece set, black', [mk('Tech Fleece hoodie, black', 'L', 'eBay', 10, 3, 48, 'nwt', SH), mk('Tech Fleece joggers, black', 'L', 'Mercari', 9, 3, 44, 'nwt', SP)], 'sold', 42, 33, 100, 92);
  addSet('Club Fleece set, navy', [mk('Club crewneck, navy', 'M', 'Depop', 4, 2, 34, 'used', SH), mk('Club sweatpants, navy', 'M', 'Depop', 3, 2, 30, 'used', SP)], 'sold', 28, 21, 52, 50);
  addSet('Phoenix Fleece set, pink', [mk('Phoenix Fleece crewneck, pink', 'S', 'Depop', 6, 2.5, 14, 'nwot', SH), mk('Phoenix Fleece sweatpants, pink', 'S', 'Mercari', 5, 3, 11, 'nwot', SP)], 'listed', 9, null, 62, null);
  d.expenses = [
    ['Poly mailers, 100 pack', 12.99, 140, 'Packaging'], ['Packing tape', 6.49, 120, 'Packaging'],
    ['Lint roller and fabric shaver', 14.99, 95, 'Supplies'], ['Poly mailers, 100 pack', 12.99, 60, 'Packaging']
  ].map(([desc, amount, a, category]) => ({id: uid(), desc, amount, date: ago(a), category, txnId: null}));
  d.txns = [
    ['DEPOP *ORDER 88213', -18.50, 40, 'purchase'], ['VINTED PAYOUT', 28, 27, 'payout'], ['VENMO PAYMENT', -15.00, 25, 'unreviewed'],
    ['VINTED PAYOUT', 20, 22, 'payout'], ['USPS PO 2231', -8.40, 22, 'expense'], ['VINTED PAYOUT', 30, 17, 'payout'],
    ['EBAY O*14-09876-55321', -15.98, 15, 'purchase'], ['STARBUCKS STORE 0451', -6.45, 13, 'unreviewed'], ['MERCARI*ORDER', -8.00, 12, 'purchase'],
    ['VINTED PAYOUT', 25, 11, 'payout'], ['TARGET 0012', -42.17, 9, 'unreviewed'], ['VINTED PAYOUT', 20, 5, 'payout'],
    ['DEPOP *ORDER 90155', -11.00, 3, 'purchase']
  ].map(([desc, amount, a, type], k) => ({id: uid(), key: hash('sample|' + k), date: ago(a), desc, amount, type}));
  d.txns.filter(t => t.type === 'expense').forEach(t =>
    d.expenses.push({id: uid(), desc: t.desc, amount: -t.amount, date: t.date, category: 'Postage', txnId: t.id}));
  return d;
}
const TIPS = {
  items: 'Each tag is an item. Tap one to see what was paid, where it came from and what it sold for, or add a photo. Try marking a listed item as sold and watch the profit appear. Open Sets to see matching sweatshirt and sweatpant sets, plus pieces still waiting for their other half.',
  insights: 'Profit, taxes and pricing are all calculated from the items. In this sample, Nike Tech Fleece and vintage crewnecks earn the most per item, while plain tees barely cover their cost. Matching sets earn far more than selling the pieces separately, and items with tags on sell for more. Switch the pricing guide to compare by source or condition.',
  money: 'This is what a bank import looks like. Vinted payouts, Depop, eBay and Mercari purchases, and USPS were sorted automatically. Try sorting the three under Needs review: the Venmo payment was a bundle bought directly from a seller, and Starbucks and Target are personal.'
};
function startReal(){
  clearPhotos(); db = freshDb(); save(); tab = 'guide'; window.scrollTo(0, 0); render(); toast('Sample data cleared. Follow the steps to get started.');
}
function demoGate(next){
  gateNext = next;
  openSheet('Start your inventory?', `<p style="margin-top:0">Tagbook is showing sample data. To log real items, clear the samples first so they don’t mix with your real numbers.</p>
    <div style="display:grid;gap:10px;margin-top:18px">
      <button class="btn block" data-action="gate-real">Clear samples and start</button>
      <button class="btn secondary block" data-action="gate-try">Just practice with the samples</button>
    </div>`, null, null, false);
}

/* ---------- item math ---------- */
const buyCost = i => (i.cost || 0) + (i.buyShip || 0);
const itemCosts = i => buyCost(i) + (i.shipping || 0) + (i.fees || 0);
const profit = i => (i.status === 'sold' && i.soldPrice != null) ? i.soldPrice - itemCosts(i) : null;
function soldSingles(){ return db.items.filter(i => i.status === 'sold' && i.soldPrice != null && !i.setId); }
function statsOf(list){
  if (!list.length) return null;
  const g = {n:0, rev:0, prof:0, dsum:0, dn:0};
  list.forEach(i => {
    g.n++; g.rev += i.soldPrice; g.prof += profit(i);
    const d = days(i.listedDate || i.boughtDate, i.soldDate);
    if (d != null && d >= 0) { g.dsum += d; g.dn++; }
  });
  return g;
}
function groupStats(by){
  const m = new Map();
  soldSingles().forEach(i => {
    const raw = by === 'condition' ? (COND[i.condition] || '') : (i[by] || '').trim();
    const k = raw ? raw.toLowerCase() : '\u0000none';
    if (!m.has(k)) m.set(k, {name: raw || 'Not recorded', list: []});
    m.get(k).list.push(i);
  });
  return [...m.values()].map(x => Object.assign(statsOf(x.list), {name: x.name})).sort((a, b) => b.n - a.n || b.prof - a.prof);
}
/* sets: a set's prices are split across its pieces (by cost) so per-item profit and totals stay correct */
const setMembers = (sid, store) => (store || db).items.filter(i => i.setId === sid);
function alloc(total, members, even){
  const w = members.map(m => even ? 1 : buyCost(m));
  const W = w.reduce((a, b) => a + b, 0);
  let acc = 0;
  return members.map((m, k) => {
    if (k === members.length - 1) return Math.round((total - acc) * 100) / 100;
    const v = Math.round((W ? total * w[k] / W : total / members.length) * 100) / 100;
    acc += v; return v;
  });
}
function applySet(st, store){
  const m = setMembers(st.id, store);
  const sold = st.status === 'sold', off = st.status === 'stock';
  const lp = st.listPrice != null ? alloc(st.listPrice, m) : [];
  const sp = sold ? alloc(st.soldPrice, m) : [];
  const sh = sold ? alloc(st.shipping || 0, m, true) : [];
  const fe = sold ? alloc(st.fees || 0, m, true) : [];
  m.forEach((i, k) => {
    i.status = st.status; i.lookingFor = '';
    i.listedDate = off ? null : st.listedDate; i.listPrice = off ? null : (lp[k] ?? null);
    i.soldPrice = sold ? sp[k] : null; i.soldDate = sold ? st.soldDate : null;
    i.shipping = sold ? sh[k] : null; i.fees = sold ? fe[k] : null;
  });
}
// Run after items are deleted or edited. A set left with one piece is dissolved: an unsold piece goes back
// to unlisted stock, and a sold piece keeps its share of the sale. Remaining sets are re-split so each
// piece's share still follows its cost.
function cleanupSets(){
  db.sets = db.sets.filter(st => {
    const m = setMembers(st.id);
    if (m.length < 2) {
      m.forEach(i => {
        i.setId = null;
        if (st.status !== 'sold') Object.assign(i, {status: 'stock', listPrice: null, listedDate: null});
      });
      return false;
    }
    applySet(st);
    return true;
  });
}
function setStats(){
  const sold = db.sets.filter(st => st.status === 'sold' && st.soldPrice != null);
  if (!sold.length) return null;
  let sale = 0, prof = 0, pieces = 0;
  sold.forEach(st => { const m = setMembers(st.id); sale += st.soldPrice; prof += sum(m, profit); pieces += m.length; });
  return {n: sold.length, avgSale: sale / sold.length, avgProfit: prof / sold.length, avgPieces: pieces / sold.length};
}
function statLine(g, label){
  if (!g) return '';
  return `${esc(label)}: ${g.n} sold, average ${money(g.rev / g.n)}, ${money(g.prof / g.n)} profit each` +
    (g.dn ? `, about ${Math.round(g.dsum / g.dn)} days to sell.` : '.');
}

/* ---------- rendering ---------- */
function render(){
  const titles = {items:'Items', insights:'Insights', money:'Money', guide:'Guide', settings:'Settings'};
  $('#title').textContent = titles[tab];
  $('#headerAction').innerHTML =
    tab === 'items' ? '<button class="btn small" data-action="add-item">Add item</button>' :
    tab === 'money' ? '<button class="btn small secondary" data-action="add-expense">Add expense</button>' : '';
  document.querySelectorAll('.tabs button').forEach(b => {
    if (b.dataset.tab === tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  renderBanner();
  const v = $('#view');
  if (tab === 'items') { v.innerHTML = renderItems(); renderItemList(); }
  else if (tab === 'insights') v.innerHTML = renderInsights();
  else if (tab === 'money') v.innerHTML = renderMoney();
  else if (tab === 'guide') v.innerHTML = renderGuide();
  else v.innerHTML = renderSettings();
  if (db.demo && TIPS[tab]) v.insertAdjacentHTML('afterbegin', `<div class="tip">${TIPS[tab]}</div>`);
}

function renderBanner(){
  const b = $('#banner');
  if (unreadableData) {
    b.innerHTML = `<div class="banner"><span>Tagbook couldn’t read its saved data, so it is showing samples and isn’t saving anything. Your original data is untouched. Download it and contact whoever set up the app.</span><button class="btn small" data-action="export-raw">Download</button></div>`;
    return;
  }
  if (db.demo) {
    b.innerHTML = `<div class="banner"><span>You’re exploring sample data.${canPersist ? '' : ' Saving is off in this preview.'}</span><button class="btn small" data-action="start-real">Start with my data</button></div>`;
    return;
  }
  if (!canPersist) {
    b.innerHTML = '<div class="banner"><span>Saving is off in this preview. Open the app from its own link to keep your data.</span></div>';
    return;
  }
  const lb = db.settings.lastBackup;
  const age = lb ? days(lb, today()) : null;
  if (db.items.length >= 5 && (age === null || age >= 14)) {
    b.innerHTML = `<div class="banner"><span>${lb ? `Last backup was ${age} days ago.` : 'No backup yet.'} Your data lives only on this phone.</span><button class="btn small" data-action="export-backup">Back up</button></div>`;
  } else b.innerHTML = '';
}

function renderItems(){
  const c = {
    unsold: db.items.filter(i => i.status !== 'sold').length,
    sold: db.items.filter(i => i.status === 'sold').length,
    sets: db.sets.length,
    all: db.items.length
  };
  if (!db.items.length) {
    return `<div class="empty"><p>Log your first item: what you paid, where you bought it and when you listed it. Profit and pricing guides build from there.</p>
      <button class="btn" data-action="add-item">Add item</button></div>`;
  }
  const seg = [['unsold', 'Unsold'], ['sold', 'Sold'], ['sets', 'Sets'], ['all', 'All']]
    .map(([k, l]) => `<button data-action="filter" data-f="${k}" aria-pressed="${itemFilter === k}">${l} (${c[k]})</button>`).join('');
  return `<div class="seg" role="group" aria-label="Show">${seg}</div>
    <label class="sr" for="itemSearch">Search items</label>
    <input class="search" id="itemSearch" type="search" placeholder="Search brand, size, store…" value="${esc(itemQuery)}" autocomplete="off">
    <div class="list" id="itemList"></div>`;
}

const matches = (i, q) => [i.name, i.brand, i.category, i.size, i.source, i.notes, i.lookingFor, COND[i.condition]].join(' ').toLowerCase().includes(q);
function renderItemList(){
  const el = $('#itemList'); if (!el) return;
  const q = itemQuery.trim().toLowerCase();
  if (itemFilter === 'sets') { el.innerHTML = renderSetsView(q); hydratePhotos(); return; }
  let list = db.items.slice();
  if (itemFilter === 'unsold') list = list.filter(i => i.status !== 'sold');
  else if (itemFilter === 'sold') list = list.filter(i => i.status === 'sold');
  if (q) list = list.filter(i => matches(i, q));
  list.sort((a, b) => (b.soldDate || b.listedDate || b.boughtDate || '').localeCompare(a.soldDate || a.listedDate || a.boughtDate || ''));
  el.innerHTML = list.length ? list.map(card).join('') : '<p class="empty">No items match.</p>';
  hydratePhotos();
}

function renderSetsView(q){
  const hunting = db.items.filter(i => i.lookingFor && !i.setId && i.status !== 'sold' && (!q || matches(i, q)));
  const sets = db.sets.filter(st => !q || st.name.toLowerCase().includes(q) || setMembers(st.id).some(i => matches(i, q)))
    .sort((a, b) => (a.status === 'sold') - (b.status === 'sold') || (b.soldDate || b.listedDate || '').localeCompare(a.soldDate || a.listedDate || ''));
  return `<button class="btn secondary block" data-action="new-set">Make a set from two items</button>
    <h2 class="subhead">Looking for a match (${hunting.length})</h2>
    ${hunting.length ? hunting.map(i => `<button class="tag${i.photo ? ' has-photo' : ''}" data-action="edit-item" data-id="${i.id}">
        ${i.photo ? `<img class="thumb" data-photo="${i.id}" alt="">` : ''}
        <span class="name">${esc(i.name)}</span>
        <span class="meta">${[i.brand, i.size && 'Size ' + i.size].filter(Boolean).map(esc).join(', ') || '&nbsp;'}</span>
        <span class="sub"><span class="warn">Looking for: ${esc(i.lookingFor)}</span></span></button>`).join('')
      : '<p class="note" style="margin:0">When you buy a sweatshirt or sweatpants, fill in “Looking for a matching piece?” and it shows up here as your hunt list.</p>'}
    <h2 class="subhead">Sets (${sets.length})</h2>
    ${sets.length ? sets.map(setCard).join('') : '<p class="note" style="margin:0">No sets yet. Pair two pieces with the button above.</p>'}`;
}
function setCard(st){
  const m = setMembers(st.id);
  const pics = m.filter(i => i.photo).slice(0, 2);
  let price = '', sub = '';
  if (st.status === 'sold') {
    const p = sum(m, profit);
    price = `<span class="price">${money(st.soldPrice)}</span>`;
    sub = `<span class="${p >= 0 ? 'gain' : 'loss'}">${p >= 0 ? '+' : ''}${money(p)} profit</span><span class="muted">Sold ${fmtDate(st.soldDate)}</span>`;
  } else {
    if (st.status === 'listed' && st.listPrice != null) price = `<span class="price">${money(st.listPrice)}</span>`;
    const age = st.status === 'listed' ? days(st.listedDate, today()) : null;
    sub = `<span class="muted">Cost ${money(sum(m, buyCost))}</span>` + (st.status === 'listed'
      ? (age != null ? `<span class="${age >= db.settings.slowDays ? 'warn' : 'muted'}">Listed ${age} day${age === 1 ? '' : 's'}</span>` : '')
      : '<span class="pill">Not listed yet</span>');
  }
  return `<button class="tag is-set${pics.length ? ' has-photo' : ''}" data-action="edit-set" data-id="${st.id}">
    ${pics.length ? `<span class="thumbs">${pics.map(i => `<img data-photo="${i.id}" alt="">`).join('')}</span>` : ''}
    <span class="name">${esc(st.name)}</span>${price}
    <span class="meta">${m.map(i => esc(i.name)).join(' + ')}</span>
    <span class="sub">${sub}<span class="pill accent">Set of ${m.length}</span></span></button>`;
}

function card(i){
  const meta = [i.brand, i.size && ('Size ' + i.size), i.category].filter(Boolean).map(esc).join(', ');
  const pills = (i.condition === 'nwt' ? '<span class="pill">Tags on</span>' : '') +
    (i.setId ? '<span class="pill accent">In a set</span>' : (i.lookingFor && i.status !== 'sold' ? '<span class="pill accent">Needs a match</span>' : ''));
  let price = '', sub = '';
  if (i.status === 'sold') {
    const p = profit(i);
    price = `<span class="price">${money(i.soldPrice)}</span>`;
    sub = `<span class="${p >= 0 ? 'gain' : 'loss'}">${p >= 0 ? '+' : ''}${money(p)} profit</span><span class="muted">Sold ${fmtDate(i.soldDate)}</span>`;
  } else if (i.status === 'listed') {
    const age = days(i.listedDate, today());
    const slow = age != null && age >= db.settings.slowDays;
    if (i.listPrice != null) price = `<span class="price">${money(i.listPrice)}</span>`;
    sub = `<span class="muted">Cost ${money(buyCost(i))}</span>` +
      (age != null ? `<span class="${slow ? 'warn' : 'muted'}">Listed ${age} day${age === 1 ? '' : 's'}</span>` : '');
  } else {
    sub = `<span class="muted">Cost ${money(buyCost(i))}</span><span class="pill">Not listed yet</span>`;
  }
  return `<button class="tag${i.photo ? ' has-photo' : ''}" data-action="edit-item" data-id="${i.id}">
    ${i.photo ? `<img class="thumb" data-photo="${i.id}" alt="">` : ''}
    <span class="name">${esc(i.name)}</span>${price}
    <span class="meta">${meta || '&nbsp;'}</span>
    <span class="sub">${sub}${pills}</span></button>`;
}

function yearsAvailable(){
  const ys = new Set([new Date().getFullYear(), insightYear]);
  db.items.forEach(i => { if (i.soldDate) ys.add(yearOf(i.soldDate)); if (i.boughtDate) ys.add(yearOf(i.boughtDate)); });
  db.expenses.forEach(e => e.date && ys.add(yearOf(e.date)));
  db.txns.forEach(t => t.date && ys.add(yearOf(t.date)));
  return [...ys].filter(Boolean).sort((a, b) => b - a);
}
function yearPicker(){
  return `<label class="sr" for="yearSel">Year</label><select class="inline" id="yearSel">${
    yearsAvailable().map(y => `<option ${y === insightYear ? 'selected' : ''}>${y}</option>`).join('')}</select>`;
}

/* Ohio-specific estimate. Rules as of 2026; approximations, not tax advice.
   - Federal self-employment tax: 15.3% of 92.35% of net profit, owed once that is $400 or more.
   - Federal income tax: her bracket x (profit - half of SE tax), less the 20% qualified business income deduction.
   - Ohio state: business income deduction covers the first $250,000 of business income, so $0.
   - Village/city and school district: flat rate on net profit. */
function taxEstimate(profitY){
  const st = db.settings, p = Math.max(0, profitY);
  const seBase = p * 0.9235;
  const se = seBase >= 400 ? seBase * 0.153 : 0;
  const fed = (st.fedRate / 100) * 0.8 * Math.max(0, p - se / 2);
  const ohio = 0;
  const city = p * (st.cityRate || 0) / 100;
  const school = p * (st.schoolRate || 0) / 100;
  const total = se + fed + ohio + city + school;
  return {p, se, fed, ohio, city, school, total, pct: p ? total / p * 100 : 0};
}
function taxPanel(net, Y){
  const st = db.settings, t = taxEstimate(net);
  if (t.p <= 0) return `<section class="section"><h2>Taxes for ${Y}</h2><div class="panel">
    <p class="note" style="margin:0">No tax estimated, since there’s no profit yet in ${Y}.</p></div></section>`;
  return `<section class="section"><h2>Taxes for ${Y}</h2><div class="panel">
    <div class="r" style="font-size:30px;font-weight:700">${money(t.total)}</div>
    <p class="note" style="margin:4px 0 10px">Estimated to set aside on ${money(t.p)} of profit, about ${Math.round(t.pct)}% of it.</p>
    <table class="ledger">
      <tr><td>Federal self-employment tax</td><td>${money(t.se)}</td></tr>
      <tr><td>Federal income tax (${st.fedRate}% bracket)</td><td>${money(t.fed)}</td></tr>
      <tr><td>Ohio income tax</td><td>${money(t.ohio)}</td></tr>
      <tr><td>${st.cityName ? `${esc(st.cityName)} income tax (${st.cityRate}%)` : 'Local income tax <span class="muted">(set your city in Settings)</span>'}</td><td>${money(t.city)}</td></tr>
      ${st.schoolRate ? `<tr><td>School district tax (${st.schoolRate}%)</td><td>${money(t.school)}</td></tr>` : ''}
      <tr class="total"><td>Total</td><td>${money(t.total)}</td></tr>
    </table>
    <p class="note">Ohio’s business income deduction covers the first $250,000 of business income, so the state line is $0, but it still needs to be reported on the Ohio return.</p>
    <p class="note">Since you have a paycheck, raising federal withholding with a new W-4 can cover this instead of quarterly payments. A tax preparer can confirm the amounts. Rates and brackets can be changed in Settings.</p>
  </div></section>`;
}

const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
function monthly(Y){
  const m = MONTHS.map(() => ({sales:0, cogs:0, fees:0, exp:0, bought:0, n:0}));
  const mo = d => parseInt(String(d).slice(5, 7), 10) - 1;
  db.items.forEach(i => {
    if (i.status === 'sold' && i.soldPrice != null && yearOf(i.soldDate) === Y) {
      const r = m[mo(i.soldDate)]; r.n++; r.sales += i.soldPrice; r.cogs += buyCost(i); r.fees += (i.shipping || 0) + (i.fees || 0);
    }
    if (yearOf(i.boughtDate) === Y) m[mo(i.boughtDate)].bought += buyCost(i);
  });
  db.expenses.forEach(e => { if (yearOf(e.date) === Y) m[mo(e.date)].exp += e.amount || 0; });
  m.forEach(r => { r.profit = r.sales - r.cogs - r.fees - r.exp; });
  const now = new Date();
  const last = Y === now.getFullYear() ? now.getMonth() : (Y > now.getFullYear() ? -1 : 11);
  return m.slice(0, last + 1).map((r, k) => Object.assign(r, {k}));
}
function niceScale(maxV, minV){
  const span = Math.max(1, maxV - Math.min(0, minV));
  const raw = span / 4, pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map(m => m * pow).find(v => v >= raw);
  const hi = Math.max(step, Math.ceil(maxV / step) * step);
  const lo = minV < 0 ? -Math.ceil(-minV / step) * step : 0;
  const ticks = []; for (let v = lo; v <= hi + 1e-9; v += step) ticks.push(Math.round(v * 100) / 100);
  return {lo, hi, ticks};
}
const shortMoney = v => (v < 0 ? '−' : '') + '$' + (Math.abs(v) >= 1000 ? (Math.abs(v) / 1000).toFixed(Math.abs(v) % 1000 ? 1 : 0) + 'k' : Math.round(Math.abs(v)));

function trendChart(rows, mode){
  const combo = mode === 'combo';
  const W = 340, H = 220, L = 42, R = combo ? 46 : 10, T = 10, B = 40;
  const pw = W - L - R, ph = H - T - B;
  const n = rows.length, slot = pw / n;
  const x = k => L + slot * (k + .5);
  const leftVals = combo ? rows.flatMap(r => [r.rev, r.costs]) : rows.flatMap(r => [r.rev, r.costs, r.profit]);
  const ls = niceScale(Math.max(...leftVals, 1), Math.min(...leftVals, 0));
  const yl = v => T + (ls.hi - v) / (ls.hi - ls.lo) * ph;
  const rs = combo ? niceScale(Math.max(...rows.map(r => r.profit), 1), Math.min(...rows.map(r => r.profit), 0)) : null;
  const yr = v => T + (rs.hi - v) / (rs.hi - rs.lo) * ph;
  let g = '';
  // gridlines and left axis labels
  ls.ticks.forEach(t => {
    g += `<line class="grid" x1="${L}" x2="${W - R}" y1="${yl(t)}" y2="${yl(t)}"/>`;
    g += `<text x="${L - 5}" y="${yl(t) + 3}" text-anchor="end">${shortMoney(t)}</text>`;
  });
  if (combo) rs.ticks.forEach(t => { g += `<text x="${W - R + 5}" y="${yr(t) + 3}" text-anchor="start">${shortMoney(t)}</text>`; });
  // profit bars (combo) behind lines
  if (combo) rows.forEach((r, k) => {
    const bw = Math.min(18, slot * .5), y0 = yr(0), yp = yr(r.profit);
    g += `<rect class="${r.profit >= 0 ? 'b-pro' : 'b-neg'}" x="${x(k) - bw / 2}" y="${Math.min(y0, yp)}" width="${bw}" height="${Math.max(.5, Math.abs(y0 - yp))}" rx="2"><title>${MONTHS[r.k]} profit ${money(r.profit)}</title></rect>`;
  });
  if (combo && rs.lo < 0) g += `<line class="zero" x1="${L}" x2="${W - R}" y1="${yr(0)}" y2="${yr(0)}"/>`;
  if (!combo && ls.lo < 0) g += `<line class="zero" x1="${L}" x2="${W - R}" y1="${yl(0)}" y2="${yl(0)}"/>`;
  // lines
  const line = (key, cls) => {
    const pts = rows.map((r, k) => `${x(k).toFixed(1)},${yl(r[key]).toFixed(1)}`);
    return (n > 1 ? `<polyline class="l-${cls}" points="${pts.join(' ')}"/>` : '') +
      rows.map((r, k) => `<circle class="d-${cls}" cx="${x(k)}" cy="${yl(r[key])}" r="2.8"><title>${MONTHS[r.k]} ${cls === 'rev' ? 'revenue' : cls === 'exp' ? 'expenses' : 'profit'} ${money(r[key])}</title></circle>`).join('');
  };
  g += line('rev', 'rev') + line('costs', 'exp') + (combo ? '' : line('profit', 'pro'));
  // axes
  g += `<line class="axis" x1="${L}" x2="${L}" y1="${T}" y2="${T + ph}"/>`;
  g += `<line class="axis" x1="${L}" x2="${W - R}" y1="${T + ph}" y2="${T + ph}"/>`;
  if (combo) g += `<line class="axis" x1="${W - R}" x2="${W - R}" y1="${T}" y2="${T + ph}"/>`;
  rows.forEach((r, k) => { g += `<text x="${x(k)}" y="${T + ph + 13}" text-anchor="middle">${MONTHS[r.k]}</text>`; });
  g += `<text class="ttl" x="${L + pw / 2}" y="${H - 6}" text-anchor="middle">Month</text>`;
  g += `<text class="ttl" transform="translate(9 ${T + ph / 2}) rotate(-90)" text-anchor="middle">${combo ? 'Revenue and expenses' : 'Dollars'}</text>`;
  if (combo) g += `<text class="ttl" transform="translate(${W - 6} ${T + ph / 2}) rotate(90)" text-anchor="middle">Profit</text>`;
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Monthly revenue, expenses and profit chart. Details are listed below.">${g}</svg>`;
}

function interpret(rows, Y){
  const now = new Date();
  const partial = Y === now.getFullYear() && rows.length && rows[rows.length - 1].k === now.getMonth();
  const done = partial ? rows.slice(0, -1) : rows;
  const tot = rows.reduce((a, r) => ({rev: a.rev + r.rev, costs: a.costs + r.costs, profit: a.profit + r.profit}), {rev: 0, costs: 0, profit: 0});
  const span = rows.length > 1 ? `${MONTHS[rows[0].k]} to ${MONTHS[rows[rows.length - 1].k]}` : MONTHS[rows[0].k];
  const out = [];
  out.push(`From ${span}, revenue was ${money(tot.rev)} and expenses were ${money(tot.costs)}, ` +
    (tot.profit >= 0 ? `leaving ${money(tot.profit)} in profit` + (tot.rev > 0 ? `. About ${Math.round(tot.profit / tot.rev * 100)} cents of every sales dollar was kept.` : '.')
      : `a loss of ${money(-tot.profit)} so far.`));
  if (done.length >= 3) {
    const half = Math.floor(done.length / 2);
    const avg = (arr, f) => arr.reduce((a, r) => a + f(r), 0) / arr.length;
    const early = avg(done.slice(0, half), r => r.profit), late = avg(done.slice(-half), r => r.profit);
    const lateRev = avg(done.slice(-half), r => r.rev), earlyRev = avg(done.slice(0, half), r => r.rev);
    const dir = (a, b) => b > a * 1.1 + 1 ? 'up' : b < a * 0.9 - 1 ? 'down' : 'flat';
    const pd = dir(early, late), rd = dir(earlyRev, lateRev);
    out.push(pd === 'up' ? `The trend is heading up: recent months averaged ${money(late)} profit, compared with ${money(early)} earlier on.`
      : pd === 'down' ? `Profit has slipped: recent months averaged ${money(late)}, down from ${money(early)} earlier.${rd === 'down' ? ' Sales have dropped too, so listing more items may help.' : ' Sales held up, so rising costs are the likely cause.'}`
      : `Profit has been fairly steady, averaging about ${money(late)} a month recently.`);
  }
  const best = done.length ? done.reduce((a, b) => (b.profit > a.profit ? b : a)) : null;
  if (best && best.profit > 0) out.push(`${MONTHS[best.k]} was the strongest month, with ${money(best.profit)} profit from ${best.n} sale${best.n === 1 ? '' : 's'}.`);
  const losses = done.filter(r => r.costs > r.rev && (r.rev || r.costs));
  if (losses.length) out.push(`In ${losses.map(r => MONTHS[r.k]).join(' and ')}, expenses were higher than revenue, so ${losses.length === 1 ? 'that month' : 'those months'} lost money.`);
  else if (done.length) out.push('Expenses stayed below revenue every month, so every month was profitable.');
  if (partial) out.push(`${MONTHS[rows[rows.length - 1].k]} is still in progress, so its numbers will keep growing.`);
  return out.map(t => `<p>${t}</p>`).join('');
}

function monthPanel(Y){
  const all = monthly(Y).map(r => Object.assign(r, {rev: r.sales, costs: r.cogs + r.fees + r.exp}));
  const first = all.findIndex(r => r.sales || r.exp || r.bought);
  if (first < 0) return '';
  const rows = all.slice(first);
  const list = rows.slice().reverse().filter(r => r.sales || r.exp || r.bought);
  return `<section class="section"><h2>Revenue, expenses and profit</h2><div class="panel">
    <div class="seg" role="group" aria-label="Chart style">${[['combo', 'Lines and bars'], ['lines', 'All lines']]
      .map(([k, l]) => `<button data-action="chartmode" data-m="${k}" aria-pressed="${chartMode === k}">${l}</button>`).join('')}</div>
    <div class="legend"><span><i style="background:var(--denim)"></i>Revenue</span><span><i style="background:var(--thread)"></i>Expenses</span>${chartMode === 'combo'
      ? '<span><i class="box" style="background:var(--gain)"></i>Profit (right axis)</span>' : '<span><i style="background:var(--gain)"></i>Profit</span>'}</div>
    ${trendChart(rows, chartMode)}
    <div class="interp">${interpret(rows, Y)}</div>
    <h3 class="small strong" style="margin:14px 0 0">By month</h3>
    <div class="rowlist">${list.map(r => `<div class="mrow">
      <span class="strong">${MONTHS[r.k]} ${Y}</span><span class="end r strong ${r.profit < 0 ? 'loss' : ''}">${money(r.profit)}</span>
      <span class="sub2">Revenue ${money(r.rev)} from ${r.n} sale${r.n === 1 ? '' : 's'}. Expenses ${money(r.costs)} (items sold ${money(r.cogs + r.fees)}, other ${money(r.exp)}). Spent on new stock ${money(r.bought)}.</span></div>`).join('')}</div>
    <p class="note">Expenses include what the sold items cost plus other business costs, so profit is revenue minus expenses. An item’s cost counts in the month it sells. “Spent on new stock” is money out for purchases that month, useful for budgeting.</p>
  </div></section>`;
}

function setsPanel(){
  const ss = setStats(), sg = statsOf(soldSingles());
  const hunting = db.items.filter(i => i.lookingFor && !i.setId && i.status !== 'sold').length;
  let body;
  if (ss) {
    const extra = sg ? ss.avgProfit - (sg.prof / sg.n) * ss.avgPieces : null;
    body = `<table class="ledger">
      <tr><td>Sets sold</td><td>${ss.n}</td></tr>
      <tr><td>Average set sale</td><td>${money(ss.avgSale)}</td></tr>
      <tr><td>Average profit per set</td><td>${money(ss.avgProfit)}</td></tr>
      ${sg ? `<tr><td>Average profit per single item</td><td>${money(sg.prof / sg.n)}</td></tr>` : ''}
    </table>
    ${extra != null && extra > 0 ? `<p class="note">Selling as a set has earned about <span class="gain">${money(extra)}</span> more than selling the same pieces one at a time.</p>` : ''}`;
  } else body = '<p class="note" style="margin:0">Sell a matching set to see how sets compare with single items.</p>';
  return `<section class="section"><h2>Matching sets</h2><div class="panel">${body}
    ${hunting ? `<p class="note">${hunting} piece${hunting === 1 ? ' is' : 's are'} waiting for a match. <button class="link strong" style="min-height:0;padding:0;font-size:14px" data-action="show-sets">See hunt list</button></p>` : ''}
    </div><p class="note">All-time figures.</p></section>`;
}

function renderInsights(){
  if (!db.items.length && !db.expenses.length) {
    return `<div class="empty"><p>Insights appear once items and sales are logged.</p><button class="btn" data-action="add-item">Add item</button></div>`;
  }
  const Y = insightYear;
  const sold = db.items.filter(i => i.status === 'sold' && yearOf(i.soldDate) === Y);
  const sales = sum(sold, i => i.soldPrice), cogs = sum(sold, buyCost), fees = sum(sold, i => (i.shipping || 0) + (i.fees || 0));
  const exp = sum(db.expenses.filter(e => yearOf(e.date) === Y), e => e.amount);
  const net = sales - cogs - fees - exp;
  const unsold = db.items.filter(i => i.status !== 'sold');
  const listed = unsold.filter(i => i.status === 'listed');
  const slow = listed.map(i => ({i, age: days(i.listedDate, today())}))
    .filter(x => x.age != null && x.age >= db.settings.slowDays).sort((a, b) => b.age - a.age);
  const groups = groupStats(guideBy);
  const totalSold = db.items.filter(i => i.status === 'sold').length;

  return `
  <div class="yearrow"><span class="muted">Year</span>${yearPicker()}</div>
  <div class="hero"><div class="big r ${net < 0 ? 'loss' : ''}">${money(net)}</div>
    <div class="lbl">Profit in ${Y} from ${sold.length} sale${sold.length === 1 ? '' : 's'}</div>
    ${(() => {
      const now = new Date(); if (Y !== now.getFullYear()) return '';
      const rows = monthly(Y), cur = rows[now.getMonth()];
      const prev = now.getMonth() > 0 ? rows[now.getMonth() - 1] : null;
      return `<div class="thismonth"><span>This month so far: <strong class="${cur.profit < 0 ? 'loss' : 'gain'}">${money(cur.profit)}</strong> from ${cur.n} sale${cur.n === 1 ? '' : 's'}</span>${prev ? `<span class="muted" style="white-space:nowrap">${MONTHS[prev.k]} ${money(prev.profit)}</span>` : ''}</div>`;
    })()}</div>
  <div class="section panel"><table class="ledger">
    <tr><td>Sales</td><td>${money(sales)}</td></tr>
    <tr><td>Cost of items sold</td><td>−${money(cogs)}</td></tr>
    <tr><td>Shipping and fees on sales</td><td>−${money(fees)}</td></tr>
    <tr><td>Other business expenses</td><td>−${money(exp)}</td></tr>
    <tr class="total"><td>Profit</td><td>${money(net)}</td></tr>
  </table></div>

  ${monthPanel(Y)}

  ${taxPanel(net, Y)}

  <section class="section"><h2>Stock on hand</h2><div class="panel"><table class="ledger">
    <tr><td>Items not sold yet</td><td>${unsold.length}</td></tr>
    <tr><td>Money tied up in them</td><td>${money(sum(unsold, buyCost))}</td></tr>
    <tr><td>Listed value</td><td>${money(sum(listed, i => i.listPrice))}</td></tr>
  </table></div></section>

  <section class="section"><h2>Listed over ${db.settings.slowDays} days</h2>
    ${slow.length ? `<div class="panel rowlist">${slow.slice(0, 10).map(x => `
      <button data-action="edit-item" data-id="${x.i.id}"><span class="strong">${esc(x.i.name)}</span>
        <span class="end">${x.i.listPrice != null ? money(x.i.listPrice) : ''}</span>
        <span class="warn small">${x.age} days listed</span><span></span></button>`).join('')}</div>
      <p class="note">Consider a price drop or a fresh relist for these.</p>`
      : '<p class="note">Nothing is lingering. Nice.</p>'}
  </section>

  ${setsPanel()}

  <section class="section"><h2>Pricing guide</h2>
    <div class="seg" role="group" aria-label="Group by">${[['brand','Brand'],['category','Category'],['source','Source'],['condition','Condition']]
      .map(([k, l]) => `<button data-action="guide" data-g="${k}" aria-pressed="${guideBy === k}">${l}</button>`).join('')}</div>
    ${groups.length ? `<div class="panel rowlist">${groups.slice(0, 25).map(g => `
      <div><span class="strong">${esc(g.name)}</span><span class="end r strong">${money(g.rev / g.n)} avg</span>
        <span class="muted small">${g.n} sold${g.dn ? `, about ${Math.round(g.dsum / g.dn)} days to sell` : ''}</span>
        <span class="end small ${g.prof >= 0 ? 'gain' : 'loss'}">${money(g.prof / g.n)} profit each</span></div>`).join('')}</div>
      <p class="note">Based on ${soldSingles().length} single-item sales. Sets are compared separately above. More sales make these averages more reliable.</p>`
      : '<p class="note">Mark items as sold to see average prices, profit and selling speed here.</p>'}
  </section>`;
}

function typeOptions(cur){
  let o = cur === 'unreviewed' ? '<option value="unreviewed" selected>Choose a type…</option>' : '';
  for (const [k, l] of Object.entries(TYPES)) o += `<option value="${k}" ${cur === k ? 'selected' : ''}>${l}</option>`;
  return o + '<option value="personal">Personal: remove from app</option>';
}
function txnRow(t){
  return `<div class="txn"><span class="strong">${esc(t.desc)}</span>
    <span class="end r strong ${t.amount >= 0 ? 'gain' : ''}">${t.amount >= 0 ? '+' : '−'}${money(Math.abs(t.amount))}</span>
    <span class="muted small">${fmtDate(t.date)}</span><span></span>
    <select class="inline" data-txn="${t.id}" aria-label="Type for ${esc(t.desc)}">${typeOptions(t.type)}</select></div>`;
}

function renderMoney(){
  const Y = insightYear;
  const review = db.txns.filter(t => t.type === 'unreviewed').sort(byDateDesc);
  const sorted = db.txns.filter(t => t.type !== 'unreviewed').sort(byDateDesc);
  const exps = db.expenses.filter(e => yearOf(e.date) === Y).sort(byDateDesc);
  const payouts = sum(db.txns.filter(t => t.type === 'payout' && yearOf(t.date) === Y), t => t.amount);
  const salesLogged = sum(db.items.filter(i => i.status === 'sold' && yearOf(i.soldDate) === Y), i => i.soldPrice);
  const buys = sum(db.txns.filter(t => t.type === 'purchase' && yearOf(t.date) === Y), t => -t.amount);
  const costsLogged = sum(db.items.filter(i => yearOf(i.boughtDate) === Y), buyCost);

  return `
  <div class="panel">
    <button class="btn block" data-action="import-csv">Import bank or card CSV</button>
    <p class="note">Download transactions as a CSV file from your bank or card website, then choose it here. Only the date, description and amount are kept, and nothing leaves this phone.</p>
  </div>

  ${review.length ? `<section class="section"><h2>Needs review (${review.length})</h2>
    <div class="panel rowlist">${review.slice(0, 100).map(txnRow).join('')}</div>
    <p class="note">Business expenses are added to your expense list automatically.</p></section>`
    : (db.txns.length ? '<p class="note" style="margin-top:14px">All imported transactions are sorted.</p>' : '')}

  <section class="section"><div class="yearrow"><h2 style="margin:0">Check your records</h2>${yearPicker()}</div>
    <div class="panel"><table class="ledger">
      <tr><td>Sale payouts received</td><td>${money(payouts)}</td></tr>
      <tr><td>Sales logged in items</td><td>${money(salesLogged)}</td></tr>
      <tr><td>Inventory purchases on statements</td><td>${money(buys)}</td></tr>
      <tr><td>Item costs logged</td><td>${money(costsLogged)}</td></tr>
    </table>
    <p class="note">A big gap usually means sales or purchases that haven’t been logged as items yet.</p></div>
  </section>

  <section class="section"><h2>Expenses in ${Y}: ${money(sum(exps, e => e.amount))}</h2>
    ${exps.length ? `<div class="panel rowlist">${exps.map(e => `
      <button data-action="edit-expense" data-id="${e.id}"><span class="strong">${esc(e.desc)}</span>
        <span class="end">${money(e.amount)}</span>
        <span class="muted small">${fmtDate(e.date)}, ${esc(e.category)}</span><span></span></button>`).join('')}</div>`
      : '<p class="note">Postage, mailers, tape and other supplies go here. Tap Add expense, or import a statement.</p>'}
  </section>

  ${sorted.length ? `<section class="section"><details><summary>Sorted transactions (${sorted.length})</summary>
    <div class="panel rowlist">${sorted.slice(0, 200).map(txnRow).join('')}</div></details></section>` : ''}`;
}

function renderSettings(){
  const s = db.settings;
  const blank = !db.items.length && !db.txns.length && !db.expenses.length;
  return `
  ${db.demo ? `<section class="section" style="margin-top:6px"><h2>Sample mode</h2><div class="panel">
    <p class="note" style="margin-top:0">Tagbook is showing sample data. Clearing it switches to your own records. Importing a bank CSV or restoring a backup also clears it.</p>
    <button class="btn block" style="margin-top:12px" data-action="start-real">Start with my data</button></div></section>`
  : blank ? `<section class="section" style="margin-top:6px"><h2>Tour</h2><div class="panel">
    <p class="note" style="margin-top:0">Want to see how Tagbook looks with a few months of sales? Load the sample data again. You can clear it at any time.</p>
    <button class="btn secondary block" style="margin-top:12px" data-action="load-sample">Show sample data</button></div></section>` : ''}
  <section class="section"><h2>Taxes</h2><div class="panel">
    <label class="field"><span>Federal tax bracket</span><select id="s_fed">${[10, 12, 22, 24, 32].map(r => `<option value="${r}" ${s.fedRate === r ? 'selected' : ''}>${r}%</option>`).join('')}</select></label>
    <p class="note" style="margin:-8px 0 14px">Based on total taxable income, including your paycheck. Single filers with taxable income under about $50,000 are usually in the 12% bracket.</p>
    <div class="row2">
      <label class="field"><span>Village or city</span><input id="s_cityName" value="${esc(s.cityName || '')}" autocomplete="off"></label>
      <label class="field"><span>Its income tax (%)</span><input id="s_cityRate" inputmode="decimal" value="${s.cityRate}"></label>
    </div>
    <p class="note" style="margin:-8px 0 14px">Many Ohio cities and villages tax self-employment profit. Your city or village website lists the rate. An address outside city or village limits (for example, in a township) may have no local income tax, so leave it at 0 if that applies.</p>
    <label class="field"><span>School district income tax (%)</span><input id="s_schoolRate" inputmode="decimal" value="${s.schoolRate}"></label>
    <p class="note" style="margin:-8px 0 0">Look up your address at thefinder.tax.ohio.gov. Leave at 0 if your district has none.</p>
  </div></section>

  <section class="section"><h2>Numbers</h2><div class="panel">
    <label class="field"><span>Flag listings older than (days)</span><input id="s_slow" inputmode="numeric" value="${s.slowDays}"></label>
    <label class="check" style="margin:0"><input type="checkbox" id="s_shipFree" ${s.shipFree ? 'checked' : ''}><span>I usually ship for free. New sales start with “Shipped free” ticked.</span></label>
  </div></section>

  <section class="section"><h2>Auto-sorting for imports</h2><div class="panel">
    <p class="note" style="margin-top:0">Transactions whose description contains a keyword are sorted automatically. Anything with “Vinted” is a sale payout when money comes in and an inventory purchase when it goes out. Charges from Depop, eBay, Mercari, Poshmark and Grailed are inventory purchases.</p>
    <div class="rowlist">${db.rules.map((r, n) => `<div><span><span class="strong">${esc(r.match)}</span> <span class="muted">→ ${TYPES[r.type]}</span></span>
      <span class="end"><button class="link" data-action="del-rule" data-n="${n}" aria-label="Remove ${esc(r.match)}">Remove</button></span></div>`).join('')}</div>
    <div class="row2" style="margin-top:10px">
      <label class="field"><span>Keyword</span><input id="r_kw" placeholder="e.g. plato" autocomplete="off"></label>
      <label class="field"><span>Sort as</span><select id="r_type">${Object.entries(TYPES).map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></label>
    </div>
    <div class="btnrow"><button class="btn secondary" data-action="add-rule">Add keyword</button><button class="btn secondary" data-action="resort">Re-sort unreviewed</button></div>
  </div></section>

  <section class="section"><h2>Backup and export</h2><div class="panel">
    <p class="note" style="margin-top:0">Everything, including photos, is stored only on this phone. ${s.lastBackup ? `Last backup: ${fmtDate(s.lastBackup)}.` : 'No backup yet.'} Save backups to Files or iCloud Drive.</p>
    <div class="btnrow" style="margin-top:12px">
      <button class="btn" data-action="export-backup">Back up now</button>
      <button class="btn secondary" data-action="restore-backup">Restore backup</button>
    </div>
    <div class="btnrow" style="margin-top:10px">
      <button class="btn secondary" data-action="export-items">Items as CSV</button>
      <button class="btn secondary" data-action="export-expenses">Expenses as CSV</button>
    </div>
    <p class="note">CSV files open in Numbers, Excel or Google Sheets, and are handy for a tax preparer.</p>
  </div></section>

  <section class="section"><h2>Install on iPhone</h2><div class="panel">
    <p class="note" style="margin-top:0">Open this page in Safari, tap the Share button, then Add to Home Screen. Running it from the Home Screen also keeps Safari from clearing saved data, and it opens even without an internet connection once it has been opened online.</p>
  </div></section>

  <section class="section"><button class="btn danger block" data-action="erase">Erase all data</button></section>`;
}

function renderGuide(){
  const real = !db.demo;
  const installed = navigator.standalone === true || (window.matchMedia && matchMedia('(display-mode: standalone)').matches);
  const steps = [
    {t:'Clear the sample data', d:'The samples are for practice. Clearing them switches Tagbook to your real records.', done: real, btn: ['start-real', 'Start']},
    {t:'Add Tagbook to your Home Screen', d:'In Safari, tap Share, then Add to Home Screen. This keeps your data from being cleared and makes it open like an app.', done: installed},
    {t:'Log the items you have now', d:'Start with what’s already in your closet or listed on Vinted. Brand, size, what you paid and where you found it are enough.', done: real && db.items.length > 0, btn: ['add-item', 'Add item']},
    {t:'Mark an item as listed', d:'When an item goes up on Vinted, open it, tap Listed and enter the price.', done: real && db.items.some(i => i.status !== 'stock'), btn: ['tab', 'Items', 'items']},
    {t:'Record your first sale', d:'When something sells, open it, tap Sold and enter the sale price. Profit is calculated for you.', done: real && db.items.some(i => i.status === 'sold'), btn: ['tab', 'Items', 'items']},
    {t:'Import a bank or card statement', d:'This catches Vinted payouts and Depop or eBay purchases you might have missed. See “Import a statement” below for how to download one.', done: real && db.txns.length > 0, btn: ['import-csv', 'Import']},
    {t:'Log a business expense', d:'Mailers, tape and other supplies lower your taxable profit, so they’re worth recording.', done: real && db.expenses.length > 0, btn: ['add-expense', 'Add']},
    {t:'Set your local tax rate', d:'Many Ohio cities and villages tax self-employment profit. Add yours in Settings so the tax estimate is accurate.', done: real && !!db.settings.cityName, btn: ['tab', 'Settings', 'settings']},
    {t:'Make your first backup', d:'Save a backup to Files or iCloud Drive so your records are safe if anything happens to your phone.', done: real && !!db.settings.lastBackup, btn: ['export-backup', 'Back up']}
  ];
  const n = steps.filter(x => x.done).length;
  const stepHtml = steps.map(x => `<div class="step${x.done ? ' done' : ''}">
      <span class="mark" aria-hidden="true">${x.done ? '✓' : ''}</span>
      <span class="stitle">${x.t}<span class="sr">${x.done ? ' (done)' : ''}</span></span>
      ${!x.done && x.btn ? `<button class="btn small secondary" data-action="${x.btn[0]}"${x.btn[2] ? ` data-tab="${x.btn[2]}"` : ''}>${x.btn[1]}</button>` : ''}
      <span class="sdesc">${x.d}</span></div>`).join('');

  return `
  <section class="section" style="margin-top:6px"><h2>Getting started</h2><div class="panel">
    <div class="small muted">${n} of ${steps.length} done</div>
    <div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="${steps.length}" aria-valuenow="${n}"><span style="width:${n / steps.length * 100}%"></span></div>
    <div class="steps">${stepHtml}</div>
  </div></section>

  <section class="section"><h2>Your routine</h2><div class="panel">
    <ol class="routine">
      <li><strong>When you buy:</strong> add each piece with the price, the shipping you paid and where you bought it (Depop, eBay and so on). Doing it right after checkout means the order details are still on screen.</li>
      <li><strong>When you buy one half of a set:</strong> fill in “Looking for a matching piece?” (for example, gray Club Fleece joggers, size M). The Sets view becomes your hunt list while browsing Depop.</li>
      <li><strong>When you list on Vinted:</strong> open the item, tap Listed and enter your price. Check the price hint for how that brand has sold before.</li>
      <li><strong>When something sells:</strong> open it, tap Sold and enter the sale price.</li>
      <li><strong>Once a month:</strong> import your bank and card statements, sort anything under Needs review, glance at Insights, then back up.</li>
    </ol>
  </div></section>

  <section class="section"><h2>How to</h2><div class="panel howto">
    <details><summary>Add items quickly</summary>
      <p>Only the description is required, but cost and where you found it make the profit and store comparisons work. Brands and stores you’ve typed before appear as suggestions, so after the first few items most entries take a few taps.</p>
      <p><strong>Buying online:</strong> put the item price in “Price you paid” and the shipping and any buyer fees in “Shipping and fees.” Both count as your cost, so profit reflects what the item really cost to get. For a bundle, split the shipping evenly between the items, and use Save and add another to log them back to back.</p>
      <p>Use the size field and a color in the description (for example “Club Fleece hoodie, gray”) so you can find items with search later.</p></details>
    <details><summary>Build matching sets</summary>
      <p>Open Items, tap Sets, then Make a set from two items, and tick the sweatshirt and sweatpants. You can also open an item and tap Make a set with this item.</p>
      <p>List and sell the set as one listing. The set’s price is split across the pieces by what each cost, so profit totals stay accurate, and Insights compares sets with single items.</p></details>
    <details><summary>Add photos</summary>
      <p>Open an item and tap Add photo to take one or choose from your library. Photos are shrunk to save space, kept only on this phone, and included in backups.</p></details>
    <details><summary>Record condition</summary>
      <p>Choose Tags on, New with no tags, or Used for each item. The price hint and the pricing guide’s Condition view show how much more tagged items sell for.</p></details>
    <details><summary>Free shipping</summary>
      <p>“Shipped free” is ticked by default when marking a sale, so postage counts as $0. Untick it if you ever pay to ship. You can change the default in Settings.</p></details>
    <details><summary>Price an item</summary>
      <p>When you type a brand or choose a category, Tagbook shows what similar items have sold for, the average profit and how long they took to sell. For a fuller picture, open Insights and use the pricing guide to compare by brand, category or store.</p>
      <p>If an item sells within a day or two, it may have been priced too low. If it sits for weeks, it may be priced too high.</p></details>
    <details><summary>Handle slow listings</summary>
      <p>Listings older than ${db.settings.slowDays} days are flagged in gold, and Insights lists them under “Listed over ${db.settings.slowDays} days.” Try a price drop or a fresh relist. You can change the number of days in Settings.</p></details>
    <details><summary>Import a statement</summary>
      <ul>
        <li>On your bank or card website, open the account’s activity or statements page.</li>
        <li>Look for Download or Export, pick a date range, and choose CSV (sometimes labeled “spreadsheet” or “Excel”).</li>
        <li>Save it to Files, then tap Import on the Money tab and choose it.</li>
      </ul>
      <p>Check the preview: purchases should show as money out and payouts as money in. If they’re reversed, tick the box about positive purchases. Importing the same file twice won’t create duplicates.</p></details>
    <details><summary>Sort transactions</summary>
      <p>Vinted payouts, purchases on Depop, eBay, Mercari, Poshmark and Grailed, and common postage are sorted automatically. A refund from one of those sites shows up under Needs review so you can decide what it was. For the rest, choose Sale payout, Inventory purchase, Business expense, or Personal. Personal transactions are deleted from the app entirely.</p>
      <p>If a store comes up often, add it as a keyword in Settings so it’s sorted automatically next time.</p></details>
    <details><summary>Track expenses</summary>
      <p>Log anything bought for the business that isn’t an item to resell, such as mailers, tape, a lint shaver or label paper. Expenses reduce profit, which reduces taxes owed.</p></details>
    <details><summary>Set aside money for taxes</summary>
      <p>Insights estimates what to set aside for the year: federal self-employment tax, federal income tax at your bracket, ${esc(db.settings.cityName || 'local')} income tax, and Ohio state tax, which is usually $0 for small businesses thanks to Ohio’s business income deduction.</p>
      <p>Moving that amount into a separate savings account each month, or raising your paycheck withholding, avoids a surprise bill. The estimate is a guide; a tax preparer can confirm what you owe.</p></details>
    <details><summary>Back up and move to a new phone</summary>
      <p>Tap Back up now in Settings and save the file to iCloud Drive. On a new phone, open Tagbook, go to Settings, tap Restore backup and choose that file.</p>
      <p>Data is stored only on this phone, so a backup is the only copy if the phone is lost.</p></details>
  </div></section>

  <section class="section"><h2>What the numbers mean</h2><div class="panel"><dl class="terms">
    <dt>Profit</dt><dd>Sales minus what you paid for the items sold, shipping and fees, and other business expenses.</dd>
    <dt>Cost of items sold</dt><dd>What you paid for the items that sold this year, including the shipping and fees to buy them. Unsold items aren’t counted until they sell.</dd>
    <dt>Money tied up</dt><dd>What you paid, including shipping, for items you haven’t sold yet.</dd>
    <dt>Check your records</dt><dd>Compares payouts and purchases on your statements with what’s logged in Tagbook. A big gap usually means missing items.</dd>
  </dl></div></section>
  `;
}

/* ---------- sheets ---------- */
function openSheet(title, html, onSave, onMount, saveLabel){
  $('#sheetTitle').textContent = title;
  $('#sheetBody').innerHTML = html;
  $('#sheetSave').textContent = saveLabel || 'Save';
  $('#sheetSave').style.visibility = saveLabel === false ? 'hidden' : '';
  sheetSave = onSave;
  const w = $('#sheetWrap'); w.hidden = false;
  document.body.style.overflow = 'hidden';
  requestAnimationFrame(() => requestAnimationFrame(() => w.classList.add('open')));
  $('#sheetBody').scrollTop = 0;
  if (onMount) onMount();
}
function closeSheet(){
  const w = $('#sheetWrap'); w.classList.remove('open');
  document.body.style.overflow = '';
  sheetSave = null; pendingImport = null;
  setTimeout(() => { if (!w.classList.contains('open')) w.hidden = true; }, 320);
}
const val = id => (document.getElementById(id)?.value || '').trim();

function openItem(id, preset){
  const it = id ? db.items.find(x => x.id === id) : null;
  const d = it || Object.assign({status:'stock', boughtDate: today()}, preset || {});
  const set = it && it.setId ? db.sets.find(x => x.id === it.setId) : null;
  const v = x => x == null ? '' : esc(x);
  const brands = [...new Set(db.items.map(i => i.brand).filter(Boolean))].sort();
  const sources = [...new Set([...db.items.map(i => i.source).filter(Boolean), 'Depop', 'eBay', 'Mercari', 'Poshmark', 'Facebook Marketplace', 'Goodwill'])];
  const shipFree = it && it.status === 'sold' ? !(it.shipping > 0) : db.settings.shipFree;
  let photoData;   // undefined = unchanged, null = removed, object = new photo
  const html = `<form class="form" id="itemForm" data-status="${d.status}" novalidate>
    <p class="err" id="formErr" role="alert"></p>
    <div class="photo-box" id="photoBox"></div>
    <label class="field"><span>What is it?</span><input id="f_name" value="${v(d.name)}" placeholder="Club Fleece hoodie, gray" autocomplete="off"></label>
    <div class="row2">
      <label class="field"><span>Brand</span><input id="f_brand" list="brandList" value="${v(d.brand)}" autocomplete="off"></label>
      <label class="field"><span>Size</span><input id="f_size" value="${v(d.size)}" autocomplete="off"></label>
    </div>
    <datalist id="brandList">${brands.map(b => `<option value="${esc(b)}">`).join('')}</datalist>
    <label class="field"><span>Category</span><select id="f_category"><option value="">Choose a category</option>${
      CATEGORIES.map(c => `<option ${d.category === c ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
    <div class="field"><span>Condition</span><div class="seg" role="radiogroup" aria-label="Condition">${
      [['nwt','Tags on'],['nwot','New, no tags'],['used','Used']].map(([k, l]) =>
        `<label><input type="radio" name="f_cond" value="${k}" ${d.condition === k ? 'checked' : ''}>${l}</label>`).join('')}</div></div>
    <div class="hint" id="priceHint" hidden></div>
    <div class="row2">
      <label class="field"><span>Price you paid</span><input id="f_cost" inputmode="decimal" value="${v(d.cost)}" placeholder="0.00"></label>
      <label class="field"><span>Shipping and fees</span><input id="f_buyShip" inputmode="decimal" value="${v(d.buyShip)}" placeholder="0.00"></label>
    </div>
    <div class="row2">
      <label class="field"><span>Where you bought it</span><input id="f_source" list="sourceList" value="${v(d.source)}" placeholder="Depop" autocomplete="off"></label>
      <label class="field"><span>Date bought</span><input id="f_bought" type="date" value="${v(d.boughtDate)}"></label>
    </div>
    <datalist id="sourceList">${sources.map(b => `<option value="${esc(b)}">`).join('')}</datalist>
    ${set ? `<div class="hint">Part of the set “${esc(set.name)}”. List and sell it from the set.
        <div style="margin-top:6px"><button type="button" class="btn small" data-action="edit-set" data-id="${set.id}">Open set</button></div></div>` : `
    <div class="field"><span>Status</span><div class="seg" role="radiogroup" aria-label="Status">${
      [['stock','In stock'],['listed','Listed'],['sold','Sold']].map(([k, l]) =>
        `<label><input type="radio" name="f_status" value="${k}" ${d.status === k ? 'checked' : ''}>${l}</label>`).join('')}</div></div>
    <div class="when-listed row2">
      <label class="field"><span>Listing price</span><input id="f_listPrice" inputmode="decimal" value="${v(d.listPrice)}" placeholder="0.00"></label>
      <label class="field"><span>Date listed</span><input id="f_listed" type="date" value="${v(d.listedDate)}"></label>
    </div>
    <div class="when-sold">
      <div class="row2">
        <label class="field"><span>Sold for</span><input id="f_soldPrice" inputmode="decimal" value="${v(d.soldPrice)}" placeholder="0.00"></label>
        <label class="field"><span>Date sold</span><input id="f_sold" type="date" value="${v(d.soldDate)}"></label>
      </div>
      <label class="check"><input type="checkbox" id="f_shipFree" ${shipFree ? 'checked' : ''}><span>Shipped free</span></label>
      <div class="row2">
        <label class="field" id="shipField" ${shipFree ? 'hidden' : ''}><span>Shipping you paid</span><input id="f_shipping" inputmode="decimal" value="${v(d.shipping)}" placeholder="0.00"></label>
        <label class="field"><span>Other fees</span><input id="f_fees" inputmode="decimal" value="${v(d.fees)}" placeholder="0.00"></label>
      </div>
      <div class="hint" id="profitPreview"></div>
    </div>
    ${d.status === 'sold' ? '' : `<label class="field"><span>Looking for a matching piece?</span><input id="f_lookingFor" value="${v(d.lookingFor)}" placeholder="Gray Club Fleece joggers, size M" autocomplete="off"></label>
      ${it ? `<button type="button" class="btn secondary block" data-action="new-set" data-id="${it.id}" style="margin:-4px 0 14px">Make a set with this item</button>` : ''}`}`}
    <label class="field"><span>Notes</span><textarea id="f_notes" rows="2">${v(d.notes)}</textarea></label>
    ${it ? '' : `<button type="button" class="btn secondary block" id="saveAnother" style="margin-bottom:10px">Save and add another from this order</button>
      <p class="note" style="margin:-2px 0 14px">Keeps the store, date and shipping filled in, which is handy for bundles.</p>`}
    ${it ? `<button type="button" class="btn danger block" data-action="delete-item" data-id="${it.id}">Delete item</button>` : ''}
  </form>`;

  const saveItem = again => {
    const status = set ? it.status : document.querySelector('input[name=f_status]:checked').value;
    const cond = document.querySelector('input[name=f_cond]:checked')?.value || null;
    const free = !set && $('#f_shipFree').checked;
    const name = val('f_name');
    const labels = {cost:'the item price', buyShip:'shipping and fees to buy it', listPrice:'the listing price', soldPrice:'the sale price', shipping:'shipping', fees:'fees'};
    const ids = set ? {cost:'f_cost', buyShip:'f_buyShip'} : {cost:'f_cost', buyShip:'f_buyShip', listPrice:'f_listPrice', soldPrice:'f_soldPrice', shipping:'f_shipping', fees:'f_fees'};
    const n = {};
    let err = name ? '' : 'Add a short description of the item.';
    for (const k in ids) {
      const raw = (k === 'shipping' && free) ? '' : val(ids[k]); n[k] = num(raw);
      if (!err && raw && n[k] == null) err = `Enter ${labels[k]} as a number, like 12.50.`;
      if (!err && n[k] != null && n[k] < 0) err = `${labels[k][0].toUpperCase() + labels[k].slice(1)} can’t be negative.`;
    }
    if (!err && !set && status === 'sold' && n.soldPrice == null) err = 'Enter what it sold for.';
    if (err) { $('#formErr').textContent = err; $('#sheetBody').scrollTop = 0; return; }
    const obj = {
      id: it ? it.id : uid(), created: it?.created || today(),
      name, brand: val('f_brand'), size: val('f_size'), category: val('f_category'), source: val('f_source'), condition: cond,
      cost: n.cost || 0, buyShip: n.buyShip || 0, boughtDate: val('f_bought') || null, notes: val('f_notes'),
      setId: it?.setId || null, photo: photoData === undefined ? !!it?.photo : !!photoData
    };
    if (set) Object.assign(obj, {status, listPrice: it.listPrice, listedDate: it.listedDate, soldPrice: it.soldPrice, soldDate: it.soldDate, shipping: it.shipping, fees: it.fees, lookingFor: ''});
    else Object.assign(obj, {
      status,
      listPrice: status === 'stock' ? null : n.listPrice,
      listedDate: status === 'stock' ? null : (val('f_listed') || null),
      soldPrice: status === 'sold' ? n.soldPrice : null,
      soldDate: status === 'sold' ? (val('f_sold') || today()) : null,
      shipping: status === 'sold' ? (free ? 0 : (n.shipping || 0)) : null,
      fees: status === 'sold' ? (n.fees || 0) : null,
      lookingFor: status === 'sold' ? '' : (document.getElementById('f_lookingFor') ? val('f_lookingFor') : (it?.lookingFor || ''))
    });
    if (it) db.items[db.items.findIndex(x => x.id === it.id)] = obj; else db.items.push(obj);
    if (set) cleanupSets();   // a cost change moves how the set's price is split between its pieces
    if (photoData === null) { photoCache.delete(obj.id); photoStore.del(obj.id).catch(() => {}); }
    else if (photoData) {
      photoCache.set(obj.id, photoData.thumb);
      photoStore.put(obj.id, photoData).catch(() => { obj.photo = false; photoCache.delete(obj.id); save(); render(); toast('The photo couldn’t be saved on this device.'); });
    }
    save(); render();
    if (again) { openItem(null, {source: obj.source, boughtDate: obj.boughtDate, buyShip: obj.buyShip || null, category: obj.category, brand: obj.brand, condition: obj.condition}); toast('Item added. Add the next one.'); }
    else { closeSheet(); toast(it ? 'Item updated' : 'Item added'); }
  };

  openSheet(it ? 'Edit item' : 'New item', html, () => saveItem(false), () => {
    $('#saveAnother')?.addEventListener('click', () => saveItem(true));
    const drawPhoto = src => {
      $('#photoBox').innerHTML = src
        ? `<img src="${src}" alt="Photo of the item"><div class="photo-actions"><button type="button" class="btn small secondary" id="photoChange">Change photo</button><button type="button" class="btn small danger" id="photoRemove">Remove photo</button></div>`
        : '<button type="button" class="photo-add" id="photoAdd">Add photo</button>';
      $('#photoAdd')?.addEventListener('click', () => $('#photoInput').click());
      $('#photoChange')?.addEventListener('click', () => $('#photoInput').click());
      $('#photoRemove')?.addEventListener('click', () => { photoData = null; drawPhoto(null); });
    };
    photoTarget = async file => {
      try { photoData = await makePhoto(file); drawPhoto(photoData.full); }
      catch (e) { toast('That photo couldn’t be read.'); }
    };
    drawPhoto(null);
    if (it?.photo) photoStore.get(it.id).then(ph => { if (ph && photoData === undefined) drawPhoto(ph.full); }).catch(() => {});

    const form = $('#itemForm');
    form.querySelectorAll('input[name=f_status]').forEach(r => r.addEventListener('change', () => {
      form.dataset.status = r.value;
      if (r.value !== 'stock' && !val('f_listed')) $('#f_listed').value = today();
      if (r.value === 'sold' && !val('f_sold')) $('#f_sold').value = today();
      updateProfit();
    }));
    $('#f_shipFree')?.addEventListener('change', e => { $('#shipField').hidden = e.target.checked; updateProfit(); });
    const updateHint = () => {
      const brandRaw = val('f_brand'), brand = brandRaw.toLowerCase(), cat = val('f_category');
      const cond = document.querySelector('input[name=f_cond]:checked')?.value;
      const singles = soldSingles(), lines = [];
      if (brand) {
        const L = singles.filter(i => (i.brand || '').toLowerCase() === brand), g = statsOf(L);
        lines.push(g ? statLine(g, 'Past ' + brandRaw + ' sales') : 'No past sales for this brand yet.');
        const g2 = cond && g ? statsOf(L.filter(i => i.condition === cond)) : null;
        if (g2) lines.push(statLine(g2, brandRaw + ', ' + COND[cond].toLowerCase()));
      }
      if (cat) { const g = statsOf(singles.filter(i => i.category === cat)); if (g) lines.push(statLine(g, 'Past ' + cat.toLowerCase() + ' sales')); }
      if (!set && /^Sweat/.test(cat)) {
        const ss = setStats();
        if (ss) lines.push(`Matching sets have averaged ${money(ss.avgSale)} with ${money(ss.avgProfit)} profit. Worth hunting for the other half.`);
      }
      const h = $('#priceHint'); h.hidden = !lines.length; h.innerHTML = lines.map(l => `<div>${l}</div>`).join('');
    };
    const updateProfit = () => {
      const el = $('#profitPreview'); if (!el) return;
      const sp = num(val('f_soldPrice'));
      if (sp == null) { el.textContent = 'Profit appears once you enter the sale price.'; return; }
      const ship = $('#f_shipFree').checked ? 0 : (num(val('f_shipping')) || 0);
      const p = sp - (num(val('f_cost')) || 0) - (num(val('f_buyShip')) || 0) - ship - (num(val('f_fees')) || 0);
      el.innerHTML = `Profit on this item: <span class="${p >= 0 ? 'gain' : 'loss'}">${money(p)}</span>`;
    };
    ['f_brand', 'f_category'].forEach(i => document.getElementById(i).addEventListener('input', updateHint));
    $('#f_category').addEventListener('change', updateHint);
    form.querySelectorAll('input[name=f_cond]').forEach(r => r.addEventListener('change', updateHint));
    ['f_soldPrice', 'f_cost', 'f_buyShip', 'f_shipping', 'f_fees'].forEach(i => document.getElementById(i)?.addEventListener('input', updateProfit));
    updateHint(); updateProfit();
  });
}

function openSet(id, preIds){
  const st = id ? db.sets.find(x => x.id === id) : null;
  const d = st || {status: 'stock', name: ''};
  const locked = st && st.status === 'sold';
  const members = st ? setMembers(st.id) : [];
  const eligible = [...members, ...db.items.filter(i => !i.setId && i.status !== 'sold')];
  const chosen = new Set(st ? members.map(i => i.id) : (preIds || []));
  const v = x => x == null ? '' : esc(x);
  const shipFree = st && st.status === 'sold' ? !(st.shipping > 0) : db.settings.shipFree;
  const html = `<form class="form" id="setForm" data-status="${d.status}" novalidate>
    <p class="err" id="formErr" role="alert"></p>
    <label class="field"><span>Set name</span><input id="s_name" value="${v(d.name)}" placeholder="Club Fleece set, gray, M" autocomplete="off"></label>
    <div class="field"><span>Pieces in this set${locked ? '' : ' (choose two or more)'}</span>
      ${eligible.length ? `<div class="panel rowlist">${eligible.map(i => `<label class="pick"><input type="checkbox" name="s_pick" value="${i.id}" ${chosen.has(i.id) ? 'checked' : ''} ${locked ? 'disabled' : ''}>
        <span><span class="strong">${esc(i.name)}</span><br><span class="muted small">${[i.brand, i.size && 'Size ' + i.size].filter(Boolean).map(esc).join(', ')}${i.brand || i.size ? ', ' : ''}cost ${money(buyCost(i))}${i.lookingFor ? ', needs a match' : ''}</span></span></label>`).join('')}</div>`
        : '<p class="note">Add the pieces as items first. Unsold items that aren’t already in a set appear here.</p>'}
    </div>
    <div class="hint" id="s_cost"></div>
    <div class="field"><span>Status</span><div class="seg" role="radiogroup" aria-label="Status">${
      [['stock','Not listed'],['listed','Listed'],['sold','Sold']].map(([k, l]) =>
        `<label><input type="radio" name="s_status" value="${k}" ${d.status === k ? 'checked' : ''}>${l}</label>`).join('')}</div></div>
    <div class="when-listed row2">
      <label class="field"><span>Set listing price</span><input id="s_listPrice" inputmode="decimal" value="${v(d.listPrice)}" placeholder="0.00"></label>
      <label class="field"><span>Date listed</span><input id="s_listed" type="date" value="${v(d.listedDate)}"></label>
    </div>
    <div class="when-sold">
      <div class="row2">
        <label class="field"><span>Set sold for</span><input id="s_soldPrice" inputmode="decimal" value="${v(d.soldPrice)}" placeholder="0.00"></label>
        <label class="field"><span>Date sold</span><input id="s_sold" type="date" value="${v(d.soldDate)}"></label>
      </div>
      <label class="check"><input type="checkbox" id="s_shipFree" ${shipFree ? 'checked' : ''}><span>Shipped free</span></label>
      <div class="row2">
        <label class="field" id="s_shipField" ${shipFree ? 'hidden' : ''}><span>Shipping you paid</span><input id="s_shipping" inputmode="decimal" value="${v(d.shipping)}" placeholder="0.00"></label>
        <label class="field"><span>Other fees</span><input id="s_fees" inputmode="decimal" value="${v(d.fees)}" placeholder="0.00"></label>
      </div>
    </div>
    <div class="hint" id="s_profit" hidden></div>
    <p class="note" style="margin:0 0 14px">Prices are split across the pieces by cost, so item profits and totals stay accurate.</p>
    ${st && !locked ? `<button type="button" class="btn danger block" data-action="split-set" data-id="${st.id}">Split up this set</button>` : ''}
  </form>`;
  openSheet(st ? 'Edit set' : 'New set', html, () => {
    const status = document.querySelector('input[name=s_status]:checked').value;
    const picks = locked ? members : [...document.querySelectorAll('input[name=s_pick]:checked')].map(c => db.items.find(i => i.id === c.value));
    const free = $('#s_shipFree').checked;
    const lp = num(val('s_listPrice')), sp = num(val('s_soldPrice')), sh = free ? 0 : num(val('s_shipping')), fe = num(val('s_fees'));
    let err = picks.length < 2 ? 'Choose at least two pieces for the set.' : '';
    if (!err && status === 'sold' && sp == null) err = 'Enter what the set sold for.';
    if (!err && ((val('s_listPrice') && lp == null) || (val('s_fees') && fe == null) || (!free && val('s_shipping') && sh == null))) err = 'Enter prices as numbers, like 55.00.';
    if (!err && [lp, sp, sh, fe].some(v => v != null && v < 0)) err = 'Prices can’t be negative.';
    if (err) { $('#formErr').textContent = err; $('#sheetBody').scrollTop = 0; return; }
    const obj = {
      id: st ? st.id : uid(), name: val('s_name') || picks.map(i => i.name).join(' + '), status,
      listPrice: status === 'stock' ? null : lp, listedDate: status === 'stock' ? null : (val('s_listed') || today()),
      soldPrice: status === 'sold' ? sp : null, soldDate: status === 'sold' ? (val('s_sold') || today()) : null,
      shipping: status === 'sold' ? (sh || 0) : null, fees: status === 'sold' ? (fe || 0) : null
    };
    members.filter(i => !picks.includes(i)).forEach(i => {
      Object.assign(i, {setId: null, status: 'stock', listPrice: null, listedDate: null, soldPrice: null, soldDate: null, shipping: null, fees: null});
    });
    picks.forEach(i => { i.setId = obj.id; });
    if (st) db.sets[db.sets.findIndex(x => x.id === st.id)] = obj; else db.sets.push(obj);
    applySet(obj); cleanupSets(); save(); closeSheet();
    tab = 'items'; itemFilter = 'sets'; render(); toast(st ? 'Set updated' : 'Set created');
  }, () => {
    const form = $('#setForm');
    const upd = () => {
      const picks = locked ? members : [...document.querySelectorAll('input[name=s_pick]:checked')].map(c => db.items.find(i => i.id === c.value));
      const cost = sum(picks, buyCost);
      $('#s_cost').textContent = picks.length ? `${picks.length} piece${picks.length === 1 ? '' : 's'}, total cost ${money(cost)}` : 'No pieces chosen yet.';
      const sp = num(val('s_soldPrice')), pe = $('#s_profit');
      if (form.dataset.status === 'sold' && sp != null) {
        const p = sp - cost - ($('#s_shipFree').checked ? 0 : (num(val('s_shipping')) || 0)) - (num(val('s_fees')) || 0);
        pe.hidden = false; pe.innerHTML = `Profit on this set: <span class="${p >= 0 ? 'gain' : 'loss'}">${money(p)}</span>`;
      } else pe.hidden = true;
    };
    form.querySelectorAll('input[name=s_status]').forEach(r => r.addEventListener('change', () => {
      form.dataset.status = r.value;
      if (r.value !== 'stock' && !val('s_listed')) $('#s_listed').value = today();
      if (r.value === 'sold' && !val('s_sold')) $('#s_sold').value = today();
      upd();
    }));
    $('#s_shipFree').addEventListener('change', e => { $('#s_shipField').hidden = e.target.checked; upd(); });
    form.addEventListener('input', upd); form.addEventListener('change', upd);
    upd();
  });
}

function openExpense(id){
  const e = id ? db.expenses.find(x => x.id === id) : null;
  const d = e || {date: today(), category: 'Postage'};
  const html = `<form id="expForm" novalidate>
    <p class="err" id="formErr" role="alert"></p>
    <label class="field"><span>What was it for?</span><input id="e_desc" value="${esc(d.desc || '')}" placeholder="Poly mailers, 100 pack" autocomplete="off"></label>
    <div class="row2">
      <label class="field"><span>Amount</span><input id="e_amount" inputmode="decimal" value="${d.amount ?? ''}" placeholder="0.00"></label>
      <label class="field"><span>Date</span><input id="e_date" type="date" value="${esc(d.date)}"></label>
    </div>
    <label class="field"><span>Category</span><select id="e_cat">${EXP_CATS.map(c => `<option ${d.category === c ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
    ${e ? `<button type="button" class="btn danger block" data-action="delete-expense" data-id="${e.id}">Delete expense</button>` : ''}
  </form>`;
  openSheet(e ? 'Edit expense' : 'New expense', html, () => {
    const desc = val('e_desc'), amount = num(val('e_amount'));
    const err = !desc ? 'Describe the expense.' : amount == null ? 'Enter the amount as a number, like 8.99.' : amount < 0 ? 'The amount can’t be negative.' : '';
    if (err) { $('#formErr').textContent = err; return; }
    const obj = {id: e ? e.id : uid(), desc, amount, date: val('e_date') || today(), category: val('e_cat'), txnId: e?.txnId || null};
    if (e) db.expenses[db.expenses.findIndex(x => x.id === e.id)] = obj; else db.expenses.push(obj);
    save(); closeSheet(); render(); toast(e ? 'Expense updated' : 'Expense added');
  });
}

/* ---------- transactions ---------- */
function classify(desc, amount){
  const d = desc.toLowerCase();
  if (d.includes('vinted')) return amount > 0 ? 'payout' : 'purchase';
  // Buying sites: charges are inventory purchases; money back (a refund) is left for review.
  if (/depop|ebay|poshmark|mercari|grailed/.test(d)) return amount < 0 ? 'purchase' : 'unreviewed';
  for (const r of db.rules) if (r.match && d.includes(r.match.toLowerCase())) return r.type;
  return 'unreviewed';
}
function guessExpCat(desc){
  if (/usps|ups|fedex|pirate|shippo|postage|stamps/i.test(desc)) return 'Postage';
  if (/mailer|uline|packag|box|tape/i.test(desc)) return 'Packaging';
  return 'Other';
}
function linkExpense(t){
  db.expenses = db.expenses.filter(e => e.txnId !== t.id);
  if (t.type === 'expense') db.expenses.push({id: uid(), desc: t.desc, amount: Math.round(-t.amount * 100) / 100, date: t.date, category: guessExpCat(t.desc), txnId: t.id});
}
function setType(id, type){
  const t = db.txns.find(x => x.id === id); if (!t) return;
  if (type === 'personal') {
    db.txns = db.txns.filter(x => x.id !== id);
    db.expenses = db.expenses.filter(e => e.txnId !== id);
    if (t.key) db.dismissed.push(t.key);
    toast('Removed from the app');
  } else { t.type = type; linkExpense(t); }
  save(); render();
}

function parseCSV(text){
  const rows = []; let row = [], f = '', q = false;
  text = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; }
      else f += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(f); rows.push(row); row = []; f = '';
    } else f += c;
  }
  if (f !== '' || row.length) { row.push(f); rows.push(row); }
  return rows.filter(r => r.some(x => x.trim() !== ''));
}
function rowTxn(r, m){
  const date = normDate(r[m.date]);
  const desc = String(r[m.desc] || '').trim().replace(/\s+/g, ' ');
  let amt = null;
  if (m.mode === 'single') { amt = num(r[m.amount]); if (amt != null && m.flip) amt = -amt; }
  else {
    const d = num(r[m.debit]), c = num(r[m.credit]);
    if (d != null || c != null) amt = Math.abs(c || 0) - Math.abs(d || 0);
  }
  if (!date || !desc || amt == null || amt === 0) return null;
  return {date, desc, amount: Math.round(amt * 100) / 100};
}

function startImport(text){
  const rows = parseCSV(text);
  if (rows.length < 2) { toast('That file has no rows to import.'); return; }
  let h = 0;
  for (let r = 0; r < Math.min(rows.length, 15); r++) {
    const cells = rows[r].map(c => c.toLowerCase());
    if (cells.some(c => /date/.test(c)) && cells.some(c => /amount|debit|credit|withdraw|deposit/.test(c))) { h = r; break; }
  }
  const header = rows[h].map((c, i) => c.trim() || ('Column ' + (i + 1)));
  const data = rows.slice(h + 1).filter(r => r.length >= 2);
  const find = (re, not) => header.findIndex(c => re.test(c) && !(not && not.test(c)));
  const m = {
    date: find(/date/i), desc: find(/desc|payee|merchant|name|memo|detail|transaction/i, /date|type|id|number/i),
    amount: find(/amount/i), debit: find(/debit|withdraw/i, /card/i), credit: find(/credit|deposit/i, /card/i),
    mode: 'single', flip: false
  };
  if (m.date < 0) m.date = 0;
  if (m.desc < 0) m.desc = header.findIndex((c, i) => i !== m.date && i !== m.amount);
  if (m.amount < 0 && (m.debit >= 0 || m.credit >= 0)) m.mode = 'split';
  if (m.amount < 0) m.amount = 0;
  if (m.debit < 0) m.debit = 0;
  if (m.credit < 0) m.credit = 0;
  if (m.mode === 'single') {
    const vals = data.map(r => num(r[m.amount])).filter(n => n != null && n !== 0);
    if (vals.length && vals.filter(n => n > 0).length / vals.length > 0.7) m.flip = true;
  }
  pendingImport = {header, data, m};
  const colSel = (id, sel) => `<select id="${id}">${header.map((c, i) => `<option value="${i}" ${i === sel ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>`;
  const html = `${db.demo ? '<p class="tip">Importing your statement clears the sample data and switches Tagbook to your real records.</p>' : ''}<p class="note" style="margin:0 0 14px">Check that the columns are matched correctly. Only these three things are kept.</p>
    <label class="field"><span>Date column</span>${colSel('m_date', m.date)}</label>
    <label class="field"><span>Description column</span>${colSel('m_desc', m.desc)}</label>
    <label class="field"><span>Amounts are in</span><select id="m_mode">
      <option value="single" ${m.mode === 'single' ? 'selected' : ''}>One amount column</option>
      <option value="split" ${m.mode === 'split' ? 'selected' : ''}>Separate debit and credit columns</option></select></label>
    <div id="m_single">
      <label class="field"><span>Amount column</span>${colSel('m_amount', m.amount)}</label>
      <label class="check"><input type="checkbox" id="m_flip" ${m.flip ? 'checked' : ''}><span>Purchases show as positive numbers in this file (common on credit card exports)</span></label>
    </div>
    <div id="m_split" class="row2">
      <label class="field"><span>Debit (money out)</span>${colSel('m_debit', m.debit)}</label>
      <label class="field"><span>Credit (money in)</span>${colSel('m_credit', m.credit)}</label>
    </div>
    <h3 class="small strong" style="margin:8px 0 4px">Preview</h3>
    <div class="panel rowlist" id="m_preview"></div>
    <p class="note" id="m_count"></p>
    <p class="note">Check the preview: purchases should show as money out (−), payouts and deposits as money in (+).</p>`;
  openSheet('Import transactions', html, doImport, () => {
    const upd = () => {
      const p = pendingImport.m;
      p.date = +val('m_date'); p.desc = +val('m_desc'); p.mode = val('m_mode');
      p.amount = +val('m_amount'); p.debit = +val('m_debit'); p.credit = +val('m_credit'); p.flip = $('#m_flip').checked;
      $('#m_single').hidden = p.mode !== 'single'; $('#m_split').hidden = p.mode !== 'split';
      const ok = pendingImport.data.map(r => rowTxn(r, p)).filter(Boolean);
      $('#m_preview').innerHTML = ok.slice(0, 4).map(t => `<div><span class="strong">${esc(t.desc)}</span>
        <span class="end r strong ${t.amount >= 0 ? 'gain' : ''}">${t.amount >= 0 ? '+' : '−'}${money(Math.abs(t.amount))}</span>
        <span class="muted small">${fmtDate(t.date)}</span><span class="end muted small">${t.amount >= 0 ? 'money in' : 'money out'}</span></div>`).join('')
        || '<div><span class="muted">No rows can be read with these columns.</span></div>';
      $('#m_count').textContent = `${ok.length} of ${pendingImport.data.length} rows ready to import.`;
    };
    ['m_date', 'm_desc', 'm_mode', 'm_amount', 'm_debit', 'm_credit', 'm_flip'].forEach(i => document.getElementById(i).addEventListener('change', upd));
    upd();
  }, 'Import');
}
function doImport(){
  const {data, m} = pendingImport;
  if (db.demo) db = freshDb();
  const seen = new Set([...db.txns.map(t => t.key), ...db.dismissed]);
  const occ = {};
  let added = 0, dup = 0, auto = 0;
  for (const r of data) {
    const t = rowTxn(r, m); if (!t) continue;
    const base = t.date + '|' + t.desc + '|' + t.amount;
    occ[base] = (occ[base] || 0) + 1;
    const key = hash(base + '|' + occ[base]);
    if (seen.has(key)) { dup++; continue; }
    seen.add(key);
    const txn = {id: uid(), key, date: t.date, desc: t.desc, amount: t.amount, type: classify(t.desc, t.amount)};
    db.txns.push(txn);
    if (txn.type !== 'unreviewed') auto++;
    linkExpense(txn);
    added++;
  }
  if (!added && !dup) { $('#m_count').textContent = 'No rows could be imported. Check the column choices.'; return; }
  save(); closeSheet(); tab = 'money'; render();
  toast(`Imported ${added}, auto-sorted ${auto}` + (dup ? `, skipped ${dup} already imported` : ''));
}

/* ---------- files ---------- */
async function shareFile(name, text, mime){
  const file = new File([text], name, {type: mime});
  if (navigator.canShare && navigator.canShare({files: [file]})) {
    try { await navigator.share({files: [file], title: name}); return true; }
    catch (e) { if (e.name === 'AbortError') return false; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  return true;
}
// Text starting with = + - or @ is prefixed with ' so Excel or Numbers shows it as text instead of running it as a formula.
const csvCell = v => {
  let s = String(v ?? '');
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
const toCSV = (head, rows) => [head, ...rows].map(r => r.map(csvCell).join(',')).join('\n');
const readFile = f => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsText(f); });

async function exportBackup(){
  const photos = {};
  try { for (const i of db.items.filter(x => x.photo)) { const ph = await photoStore.get(i.id); if (ph) photos[i.id] = ph; } } catch (e) {}
  const ok = await shareFile(`tagbook-backup-${today()}.json`, JSON.stringify({...db, photos, exportedAt: new Date().toISOString()}), 'application/json');
  if (ok) { db.settings.lastBackup = today(); save(); render(); toast('Backup saved'); }
}
async function restoreBackup(file){
  if (!canPersist) { toast('Restoring needs saving to work. Open Tagbook from its own link, not a preview or private window.'); return; }
  try {
    const data = JSON.parse(await readFile(file));
    if (!Array.isArray(data.items) || !Array.isArray(data.expenses)) throw new Error('bad');
    const when = data.exportedAt ? new Date(data.exportedAt).toLocaleDateString('en-US') : 'an unknown date';
    if (!confirm(`Replace everything in Tagbook with the backup from ${when}? It has ${data.items.length} items.`)) return;
    const photos = data.photos || {};
    delete data.exportedAt; delete data.photos;
    db = Object.assign(freshDb(), data);
    db.settings = Object.assign(freshDb().settings, data.settings || {});
    save();
    photoCache.clear();
    try { await photoStore.clear(); for (const k in photos) await photoStore.put(k, photos[k]); }
    catch (e) { toast('Items restored, but photos couldn’t be saved on this device.'); }
    render(); toast('Backup restored');
  } catch (e) { toast('That file isn’t a Tagbook backup.'); }
}

/* ---------- events ---------- */
document.addEventListener('click', e => {
  const b = e.target.closest('[data-action]'); if (!b) return;
  const a = b.dataset.action, id = b.dataset.id;
  switch (a) {
    case 'tab': tab = b.dataset.tab; window.scrollTo(0, 0); render(); break;
    case 'filter': itemFilter = b.dataset.f; render(); break;
    case 'guide': guideBy = b.dataset.g; render(); break;
    case 'chartmode': chartMode = b.dataset.m; { const y = window.scrollY; render(); window.scrollTo(0, y); } break;
    case 'add-item': db.demo ? demoGate(() => openItem()) : openItem(); break;
    case 'gate-real': { const n = gateNext; startReal(); n && n(); break; }
    case 'gate-try': gateNext && gateNext(); break;
    case 'start-real':
      if (confirm('Clear the sample data and start with your own? This can’t be undone.')) startReal();
      break;
    case 'load-sample': clearPhotos(); db = sampleDb(); save(); tab = 'items'; render(); toast('Sample data loaded'); break;
    case 'edit-item': openItem(id); break;
    case 'delete-item':
      if (confirm(db.items.find(i => i.id === id)?.setId
        ? 'Delete this item? It will also be removed from its set. This can’t be undone.'
        : 'Delete this item? This can’t be undone.')) {
        db.items = db.items.filter(i => i.id !== id); photoCache.delete(id); photoStore.del(id).catch(() => {});
        cleanupSets(); save(); closeSheet(); render(); toast('Item deleted');
      }
      break;
    case 'new-set': db.demo || db.items.length ? openSet(null, id ? [id] : []) : null; break;
    case 'edit-set': openSet(id); break;
    case 'show-sets': tab = 'items'; itemFilter = 'sets'; window.scrollTo(0, 0); render(); break;
    case 'split-set':
      if (confirm('Split up this set? The pieces go back to being separate, unlisted items.')) {
        setMembers(id).forEach(i => Object.assign(i, {setId: null, status: 'stock', listPrice: null, listedDate: null}));
        db.sets = db.sets.filter(x => x.id !== id); save(); closeSheet(); render(); toast('Set split up');
      }
      break;
    case 'add-expense': db.demo ? demoGate(() => openExpense()) : openExpense(); break;
    case 'edit-expense': openExpense(id); break;
    case 'delete-expense': {
      const ex = db.expenses.find(x => x.id === id);
      if (!confirm('Delete this expense?')) break;
      db.expenses = db.expenses.filter(x => x.id !== id);
      if (ex && ex.txnId) { const t = db.txns.find(x => x.id === ex.txnId); if (t) t.type = 'unreviewed'; }
      save(); closeSheet(); render(); toast('Expense deleted'); break;
    }
    case 'close-sheet': closeSheet(); break;
    case 'import-csv': $('#csvInput').click(); break;
    case 'export-backup': exportBackup(); break;
    case 'export-raw': if (unreadableData) shareFile(`tagbook-unreadable-data-${today()}.txt`, unreadableData, 'text/plain'); break;
    case 'restore-backup': $('#backupInput').click(); break;
    case 'export-items':
      shareFile(`tagbook-items-${today()}.csv`, toCSV(
        ['Item','Brand','Size','Category','Condition','Set','Looking for','Where bought','Item price','Shipping and fees to buy','Date bought','Status','List price','Date listed','Sold for','Date sold','Shipping','Fees','Profit','Notes'],
        db.items.map(i => [i.name, i.brand, i.size, i.category, COND[i.condition] || '', (db.sets.find(x => x.id === i.setId) || {}).name || '', i.lookingFor || '', i.source, i.cost, i.buyShip, i.boughtDate, i.status, i.listPrice, i.listedDate, i.soldPrice, i.soldDate, i.shipping, i.fees, profit(i) == null ? '' : Math.round(profit(i) * 100) / 100, i.notes])
      ), 'text/csv'); break;
    case 'export-expenses':
      shareFile(`tagbook-expenses-${today()}.csv`, toCSV(['Date','Description','Category','Amount'],
        db.expenses.slice().sort(byDateDesc).map(x => [x.date, x.desc, x.category, x.amount])), 'text/csv'); break;
    case 'add-rule': {
      const kw = val('r_kw').toLowerCase();
      if (!kw) { toast('Type a keyword first.'); break; }
      db.rules.unshift({match: kw, type: val('r_type')}); save(); render(); toast('Keyword added'); break;
    }
    case 'del-rule': db.rules.splice(+b.dataset.n, 1); save(); render(); break;
    case 'resort': {
      let n = 0;
      db.txns.filter(t => t.type === 'unreviewed').forEach(t => { const ty = classify(t.desc, t.amount); if (ty !== 'unreviewed') { t.type = ty; linkExpense(t); n++; } });
      save(); render(); toast(`Sorted ${n} transaction${n === 1 ? '' : 's'}`); break;
    }
    case 'erase':
      if (confirm('Erase all items, expenses and transactions from this phone? Back up first if you might need them.')) {
        clearPhotos(); db = freshDb(); save(); render(); toast('All data erased');
      }
      break;
  }
});
$('#sheetSave').addEventListener('click', () => sheetSave && sheetSave());
// Pressing Enter in a form field would otherwise submit the form and reload the page.
document.addEventListener('submit', e => e.preventDefault());
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#sheetWrap').hidden) closeSheet(); });
document.addEventListener('input', e => { if (e.target.id === 'itemSearch') { itemQuery = e.target.value; renderItemList(); } });
document.addEventListener('change', e => {
  const t = e.target;
  if (t.id === 'yearSel') { insightYear = +t.value; render(); }
  else if (t.dataset.txn) setType(t.dataset.txn, t.value);
  else if (t.id === 's_fed') { db.settings.fedRate = +t.value; save(); toast('Saved'); }
  else if (t.id === 's_cityName') { db.settings.cityName = t.value.trim(); save(); toast('Saved'); }
  else if (t.id === 's_cityRate' || t.id === 's_schoolRate') {
    const key = t.id === 's_cityRate' ? 'cityRate' : 'schoolRate', n = num(t.value);
    if (n != null && n >= 0 && n <= 5) { db.settings[key] = n; save(); toast('Saved'); } else { t.value = db.settings[key]; toast('Enter a percentage from 0 to 5.'); }
  }
  else if (t.id === 's_shipFree') { db.settings.shipFree = t.checked; save(); toast('Saved'); }
  else if (t.id === 's_slow') { const n = parseInt(t.value, 10); if (n > 0) { db.settings.slowDays = n; save(); toast('Saved'); } else t.value = db.settings.slowDays; }
});
$('#csvInput').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try { startImport(await readFile(f)); } catch (err) { toast('That file couldn’t be read.'); }
});
$('#photoInput').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f && photoTarget) photoTarget(f); });
$('#backupInput').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) restoreBackup(f); });


/* ---------- offline support ---------- */
// Only on a real web address: the service worker can't run from a local file or inside a preview frame.
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  window.addEventListener('load', () => { navigator.serviceWorker.register('sw.js').catch(() => {}); });
}

load();
render();
