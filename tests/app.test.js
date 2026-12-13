// Tagbook end-to-end tests. Run with: npm test
// Each test opens the app in a fresh, empty browser profile at iPhone size.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const { start } = require('./server');

let server, browser;
before(async () => { server = await start(); browser = await chromium.launch(); });
after(async () => { await browser?.close(); await server?.close(); });

async function openApp() {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('dialog', d => d.accept());           // confirm() prompts answer "OK"
  await page.goto(server.url);
  await page.waitForSelector('#view');
  return { context, page, errors };
}
async function startReal(page) {
  await page.click('.tabs button[data-tab=settings]');
  await page.click('#view >> text=Start with my data');
  await page.click('.tabs button[data-tab=items]');
}
async function addItem(page, { name, cost = '', buyShip = '', status, soldPrice, shipFree = true }) {
  await page.click('#headerAction >> text=Add item');
  await page.fill('#f_name', name);
  if (cost !== '') await page.fill('#f_cost', String(cost));
  if (buyShip !== '') await page.fill('#f_buyShip', String(buyShip));
  if (status === 'sold') {
    await page.click('#itemForm label:has-text("Sold")');
    await page.fill('#f_soldPrice', String(soldPrice));
    if (!shipFree) await page.uncheck('#f_shipFree');
  }
  await page.click('#sheetSave');
  await page.waitForSelector('#sheetWrap', { state: 'hidden' });
}
const items = page => page.evaluate(() => db.items.map(i => ({ ...i })));

test('opens in sample mode with items and matching sets, without errors', async () => {
  const { context, page, errors } = await openApp();
  const s = await page.evaluate(() => ({ demo: db.demo, items: db.items.length, sets: db.sets.length }));
  assert.equal(s.demo, true);
  assert.ok(s.items > 40);
  assert.equal(s.sets, 4);
  for (const t of ['insights', 'money', 'guide', 'settings', 'items']) await page.click(`.tabs button[data-tab=${t}]`);
  assert.deepEqual(errors, []);
  await context.close();
});

test('security headers from vercel.json are sent and nothing on the page breaks them', async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const violations = [];
  page.on('console', m => { if (/Content Security Policy|Refused to/.test(m.text())) violations.push(m.text()); });
  const res = await page.goto(server.url);
  assert.match(res.headers()['content-security-policy'] || '', /script-src 'self'/);
  for (const t of ['insights', 'money', 'guide', 'settings', 'items']) await page.click(`.tabs button[data-tab=${t}]`);
  await page.click('.tag >> nth=0');                       // open an item editor (forms, photo box)
  assert.deepEqual(violations, []);
  await context.close();
});

test('every tab fits an iPhone screen without sideways scrolling', async () => {
  const { context, page } = await openApp();
  for (const t of ['items', 'insights', 'money', 'guide', 'settings']) {
    await page.click(`.tabs button[data-tab=${t}]`);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 0, `${t} tab overflows by ${overflow}px`);
  }
  await context.close();
});

test('starting with real data clears the samples and survives a reload', async () => {
  const { context, page } = await openApp();
  await startReal(page);
  assert.equal(await page.evaluate(() => db.demo), false);
  await addItem(page, { name: 'Club Fleece hoodie, gray', cost: 6, buyShip: 2 });
  await page.reload();
  const list = await items(page);
  assert.equal(list.length, 1);
  assert.equal(list[0].name, 'Club Fleece hoodie, gray');
  await context.close();
});

test('a sale with free shipping counts purchase price and buying shipping as cost', async () => {
  const { context, page } = await openApp();
  await startReal(page);
  await addItem(page, { name: 'Tech Fleece joggers', cost: 6, buyShip: 2, status: 'sold', soldPrice: 28 });
  const [i] = await items(page);
  assert.equal(i.shipping, 0);
  assert.equal(await page.evaluate(id => profit(db.items.find(x => x.id === id)), i.id), 20);
  await context.close();
});

test('adding a photo shrinks it and saves it with the item', async () => {
  const { context, page, errors } = await openApp();
  await startReal(page);
  await page.click('#headerAction >> text=Add item');
  await page.fill('#f_name', 'Hoodie');
  await page.setInputFiles('#photoInput', path.join(__dirname, '..', 'public', 'icons', 'icon-512.png'));
  await page.waitForSelector('#photoBox img');
  await page.click('#sheetSave');
  await page.waitForFunction(async () => db.items[0]?.photo && !!(await photoStore.get(db.items[0].id)));
  await page.waitForSelector('.tag img.thumb[src^="data:image/jpeg"]');
  assert.deepEqual(errors, []);
  await context.close();
});

test('negative prices are rejected', async () => {
  const { context, page } = await openApp();
  await startReal(page);
  await page.click('#headerAction >> text=Add item');
  await page.fill('#f_name', 'Hoodie');
  await page.fill('#f_cost', '-5');
  await page.click('#sheetSave');
  assert.match(await page.textContent('#formErr'), /can’t be negative/);
  assert.equal((await items(page)).length, 0);
  await context.close();
});

test('pressing Enter in a form does not reload the page', async () => {
  const { context, page } = await openApp();
  await startReal(page);
  await page.click('#headerAction >> text=Add item');
  await page.evaluate(() => { window.__marker = 1; });
  await page.fill('#f_name', 'Hoodie');
  await page.press('#f_name', 'Enter');
  assert.equal(await page.evaluate(() => window.__marker), 1);
  await context.close();
});

test('sets split their price by cost, re-split after edits, and dissolve cleanly', async () => {
  const { context, page } = await openApp();
  await startReal(page);
  await addItem(page, { name: 'Club hoodie', cost: 6 });
  await addItem(page, { name: 'Club joggers', cost: 4 });
  await page.click('button[data-f=sets]');
  await page.click('text=Make a set from two items');
  for (const c of await page.$$('input[name=s_pick]')) await c.check();
  await page.click('#setForm label:has-text("Sold")');
  await page.fill('#s_soldPrice', '55');
  await page.click('#sheetSave');
  await page.waitForSelector('#sheetWrap', { state: 'hidden' });

  let list = await items(page);
  const hoodie = list.find(i => i.name === 'Club hoodie');
  assert.equal(hoodie.soldPrice, 33);                              // 55 split 6:4
  assert.equal(list.reduce((a, i) => a + i.soldPrice, 0), 55);

  // Change the hoodie's cost to match the joggers: the split should become even.
  await page.evaluate(() => { tab = 'items'; itemFilter = 'all'; render(); });
  await page.click('.tag:has-text("Club hoodie")');
  await page.fill('#f_cost', '4');
  await page.click('#sheetSave');
  list = await items(page);
  assert.deepEqual(list.map(i => i.soldPrice).sort(), [27.5, 27.5]);

  // Deleting one piece dissolves the set; the sold piece keeps its share of the sale.
  await page.click('.tag:has-text("Club joggers")');
  await page.click('#itemForm >> text=Delete item');
  const left = await page.evaluate(() => ({ sets: db.sets.length, item: db.items[0] }));
  assert.equal(left.sets, 0);
  assert.equal(left.item.setId, null);
  assert.equal(left.item.status, 'sold');
  await context.close();
});

test('an unsold set left with one piece puts that piece back in stock', async () => {
  const { context, page } = await openApp();
  await startReal(page);
  await addItem(page, { name: 'Crewneck', cost: 5 });
  await addItem(page, { name: 'Sweatpants', cost: 3 });
  await page.evaluate(() => { const st = { id: 's1', name: 'Set', status: 'listed', listPrice: 50, listedDate: today() };
    db.items.forEach(i => { i.setId = 's1'; }); db.sets.push(st); applySet(st); save(); });
  await page.evaluate(() => { db.items = db.items.slice(1); cleanupSets(); });
  const i = await page.evaluate(() => db.items[0]);
  assert.equal(i.status, 'stock');
  assert.equal(i.listPrice, null);
  await context.close();
});

test('bank CSV import sorts transactions and skips duplicates on re-import', async () => {
  const { context, page } = await openApp();
  await startReal(page);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tagbook-'));
  const csv = path.join(dir, 'bank.csv');
  fs.writeFileSync(csv, 'Date,Description,Amount\n12/01/2026,DEPOP *ORDER 1234,-14.00\n12/02/2026,VINTED PAYOUT,30.00\n12/03/2026,USPS PO 2231,-6.20\n12/04/2026,STARBUCKS,-5.10\n');
  for (let round = 0; round < 2; round++) {
    await page.click('.tabs button[data-tab=money]');
    await page.setInputFiles('#csvInput', csv);
    await page.click('#sheetSave');
    await page.waitForSelector('#sheetWrap', { state: 'hidden' });
  }
  const r = await page.evaluate(() => ({ types: db.txns.map(t => t.type), expenses: db.expenses.map(e => e.amount) }));
  assert.deepEqual(r.types, ['purchase', 'payout', 'expense', 'unreviewed']);
  assert.deepEqual(r.expenses, [6.2]);
  await context.close();
});

test('backup and restore bring back items, sets and photos', async () => {
  const { context, page } = await openApp();
  await startReal(page);
  await addItem(page, { name: 'Hoodie', cost: 5 });
  await addItem(page, { name: 'Joggers', cost: 4 });
  await page.evaluate(async () => {
    const st = { id: 's1', name: 'Set', status: 'stock' }; db.items.forEach(i => { i.setId = 's1'; }); db.sets.push(st);
    db.items[0].photo = true; await photoStore.put(db.items[0].id, { full: 'data:image/jpeg;base64,AAAA', thumb: 'data:image/jpeg;base64,AAAA' }); save();
  });
  await page.click('.tabs button[data-tab=settings]');
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('text=Back up now')]);
  const file = await download.path();
  const backup = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(Object.keys(backup.photos).length, 1);

  await page.evaluate(async () => { db = freshDb(); save(); await photoStore.clear(); render(); });
  await page.setInputFiles('#backupInput', file);
  await page.waitForFunction(() => db.items.length === 2);
  const r = await page.evaluate(async () => ({ sets: db.sets.length, photo: !!(await photoStore.get(db.items[0].id)) }));
  assert.deepEqual(r, { sets: 1, photo: true });
  await context.close();
});

test('tax estimate follows the Ohio rules', async () => {
  const { context, page } = await openApp();
  const t = await page.evaluate(() => {
    db.settings.fedRate = 12; db.settings.cityRate = 0; db.settings.schoolRate = 0;
    const a = taxEstimate(1000);
    db.settings.cityRate = 1.25;
    const b = taxEstimate(1000);
    return { a, b, small: taxEstimate(300).se };
  });
  assert.ok(Math.abs(t.a.se - 141.30) < 0.01, 'self-employment tax');
  assert.ok(Math.abs(t.a.fed - 89.22) < 0.01, 'federal income tax');
  assert.equal(t.a.ohio, 0);
  assert.ok(Math.abs(t.b.city - 12.5) < 0.001, 'city tax');
  assert.equal(t.small, 0, 'no self-employment tax under $400 of earnings');
  await context.close();
});

test('text typed by the user is shown as text, never run as code', async () => {
  const { context, page } = await openApp();
  await startReal(page);
  await addItem(page, { name: '<img src=x onerror="window.__xss=1">' });
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => window.__xss), undefined);
  assert.equal(await page.locator('.tag .name').first().textContent(), '<img src=x onerror="window.__xss=1">');
  await context.close();
});

test('CSV exports cannot be turned into spreadsheet formulas', async () => {
  const { context, page } = await openApp();
  const r = await page.evaluate(() => [csvCell('=HYPERLINK("x")'), csvCell('@cmd'), csvCell(-5), csvCell('Hoodie, gray')]);
  assert.deepEqual(r, ['"\'=HYPERLINK(""x"")"', "'@cmd", '-5', '"Hoodie, gray"']);
  await context.close();
});

test('unreadable saved data is never overwritten', async () => {
  const { context, page } = await openApp();
  await page.evaluate(() => localStorage.setItem(KEY, '{not valid json'));
  await page.reload();
  assert.match(await page.textContent('#banner'), /couldn’t read its saved data/);
  await page.click('.tabs button[data-tab=settings]');
  await page.click('#view >> text=Start with my data');
  await page.click('.tabs button[data-tab=items]');
  await addItem(page, { name: 'Hoodie' });
  assert.equal(await page.evaluate(() => localStorage.getItem(KEY)), '{not valid json');
  await context.close();
});

test('insights chart has labeled axes and a written summary', async () => {
  const { context, page } = await openApp();
  await page.click('.tabs button[data-tab=insights]');
  const svg = await page.locator('.chart').first().innerHTML();
  for (const label of ['Month', 'Revenue and expenses', 'Profit', '$0']) assert.ok(svg.includes(label), `chart is missing "${label}"`);
  assert.match(await page.textContent('.interp'), /revenue was \$/);
  await context.close();
});

test('the app still opens with no internet connection after the first visit', async () => {
  const { context, page } = await openApp();
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();                                   // let the service worker take control and save files
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await page.waitForTimeout(300);
  await context.setOffline(true);
  await page.reload();
  await page.waitForSelector('.tabs');
  assert.equal(await page.textContent('#title'), 'Items');
  await context.close();
});
