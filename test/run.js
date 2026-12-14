const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), zlib = require('zlib');
// Decode a PNG screenshot (8-bit RGB or RGBA) into { w, h, px(x, y) -> [r, g, b] }.
function readPng(buf) {
  let p = 8, w = 0, h = 0, type = 0; const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p), kind = buf.toString('ascii', p + 4, p + 8), data = buf.subarray(p + 8, p + 8 + len);
    if (kind === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); type = data[9]; }
    if (kind === 'IDAT') idat.push(data);
    p += 12 + len;
  }
  const bpp = type === 6 ? 4 : 3, stride = w * bpp, raw = zlib.inflateSync(Buffer.concat(idat)), out = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[y * stride + x - bpp] : 0, b = y ? out[(y - 1) * stride + x] : 0, c = x >= bpp && y ? out[(y - 1) * stride + x - bpp] : 0;
      const pr = (() => { const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); return pa <= pb && pa <= pc ? a : pb <= pc ? b : c; })();
      out[y * stride + x] = (row[x] + [0, a, b, (a + b) >> 1, pr][f]) & 255;
    }
  }
  return { w, h, px: (x, y) => { const i = y * stride + x * bpp; return [out[i], out[i + 1], out[i + 2]]; } };
}
const page_src = fs.readFileSync(process.argv[2] || path.join(__dirname, '..', 'index.html'), 'utf8');
const seed = JSON.parse(fs.readFileSync(path.join(__dirname, 'seed.json'), 'utf8'));
const shell = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><style>:root{color-scheme:light}body{margin:0;font:14px system-ui}img{max-width:100%}[hidden]{display:none!important}</style></head><body>${page_src}</body></html>`;
fs.writeFileSync(path.join(__dirname, 'page.html'), shell);
const url = 'file://' + path.join(__dirname, 'page.html');
const out = path.join(__dirname, 'shots'); fs.mkdirSync(out, { recursive: true });
(async () => {
  const browser = await chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
  const errors = [];
  async function open(opts = {}, s = seed) {
    const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1200, height: 900 }, colorScheme: opts.dark ? 'dark' : 'light', timezoneId: 'Asia/Phnom_Penh' });
    await ctx.addInitScript({ path: path.join(__dirname, 'mock.js') });
    await ctx.addInitScript(`window.__mockInit(${JSON.stringify(s)})`);
    await ctx.addInitScript(() => { const fixed = new Date('2026-10-27T20:30:00+07:00').getTime(); const D = Date; class FD extends D { constructor(...a) { super(...(a.length ? a : [fixed])); } static now() { return fixed; } } window.Date = FD; });
    const page = await ctx.newPage();
    page.on('console', m => { if (m.type() === 'error' && !/fonts\.g|ERR_|net::|Failed to load resource/.test(m.text())) errors.push(m.text()); });
    page.on('pageerror', e => errors.push('pageerror: ' + e.message));
    await page.goto(url + (opts.hash || ''));
    await page.waitForFunction(() => !document.querySelector('#view').textContent.includes('Loading your records'), null, { timeout: 5000 });
    await page.waitForTimeout(150);
    return { ctx, page };
  }
  const text = async (page, sel) => (await page.locator(sel).allInnerTexts()).join(' | ');

  // 1. Home with examples
  let { ctx, page } = await open();
  console.log('KPIs:', await text(page, '.kpi'));
  console.log('Aging:', await text(page, '.age'));
  console.log('Attention:', await text(page, 'section:nth-of-type(2) .row'));
  console.log('Upcoming:', await text(page, 'section:nth-of-type(3) .row'));
  console.log('Backup banner with only examples:', await page.locator('.banner', { hasText: 'Back up' }).count());
  await page.screenshot({ path: out + '/home-desktop.png', fullPage: true });
  for (const h of ['loans', 'loan-lex4', 'loan-lex2', 'titles', 'borrowers', 'borrower-bexsophea', 'payments', 'reports', 'more']) {
    await page.evaluate(h => { location.hash = h; }, h); await page.waitForTimeout(120);
    await page.screenshot({ path: `${out}/${h}.png`, fullPage: true });
  }
  await page.evaluate(() => { location.hash = 'loan-lex4'; }); await page.waitForTimeout(100);
  console.log('L-004 callout:', await text(page, '.callout'));
  console.log('L-004 schedule:', (await text(page, 'tbody tr')).replace(/\t/g, ' '));
  console.log('L-004 follow-ups:', await text(page, 'section:has(h2:text("Follow-ups")) .row'));

  // v1.1: reminder sheet in both languages, copy logs a follow-up
  await page.click('section:has(h2:text("Follow-ups")) [data-act=remind]'); await page.waitForTimeout(100);
  console.log('Reminder (km):', await page.inputValue('#m-text'));
  await page.click('.seg label:has(input[value=en])'); await page.waitForTimeout(50);
  console.log('Reminder (en):', await page.inputValue('#m-text'));
  console.log('Telegram link ok:', (await page.getAttribute('#m-tg', 'href')).startsWith('https://t.me/share/url?url=Hello'), '| sms:', (await page.getAttribute('#m-sms', 'href')).slice(0, 20));
  await page.screenshot({ path: out + '/remind.png' });
  await page.click('#m-copy'); await page.waitForTimeout(150);
  console.log('Copy toast:', await text(page, '#toast'));
  await page.click('#sheet button[type=submit]'); await page.waitForTimeout(150);
  console.log('Sheet closed without discard prompt:', !(await page.evaluate(() => document.querySelector('#sheet').open || document.querySelector('#ask').open)));
  console.log('Logged reminder:', await page.evaluate(() => [...window.__store.entries()].filter(([k, v]) => k.startsWith('followups/') && v.kind === 'reminder').map(([, v]) => v.loanId + ' ' + v.note).join(', ')));
  // follow-up with a promise
  await page.click('section:has(h2:text("Follow-ups")) [data-act=add-fu]'); await page.waitForTimeout(80);
  await page.selectOption('#f-kind', 'visit');
  await page.fill('#f-note', 'Visited the house');
  await page.fill('#f-pamt', '400');
  await page.click('#sheet button[type=submit]'); await page.waitForTimeout(100);
  console.log('Promise without date error:', await text(page, '#sheet .field-error'));
  await page.fill('#f-pdate', '2026-11-05');
  await page.click('#sheet button[type=submit]'); await page.waitForTimeout(150);
  console.log('Follow-ups after add:', await text(page, 'section:has(h2:text("Follow-ups")) .row-chips'));
  // receipt from payment menu
  await page.click('section:has(h2:text("Payments")) .row:first-child summary'); 
  await page.click('section:has(h2:text("Payments")) .row:first-child [data-act=receipt]'); await page.waitForTimeout(100);
  console.log('Receipt:', (await text(page, '#rc-card')).replace(/\n/g, ' / '));
  await page.click('#rc-img'); await page.waitForTimeout(600);
  console.log('Receipt image:', JSON.stringify(await page.evaluate(() => window.__saved || null)));
  const png = await page.evaluate(async () => { const buf = new Uint8Array(await window.__savedBlob.arrayBuffer()); let s = ''; for (const x of buf) s += String.fromCharCode(x); return btoa(s); });
  fs.writeFileSync(path.join(out, 'receipt.png'), Buffer.from(png, 'base64'));
  await page.screenshot({ path: out + '/receipt-sheet.png' });
  await page.click('#sheet button[type=submit]'); await page.waitForTimeout(100);
  // reports
  await page.evaluate(() => { location.hash = 'reports'; }); await page.waitForTimeout(120);
  console.log('Report KPIs:', await text(page, '.kpi'));
  console.log('Report Oct row:', (await text(page, '.report-table tbody tr:first-child')).replace(/\t/g, ' '));
  // payments search
  await page.evaluate(() => { location.hash = 'payments'; }); await page.waitForTimeout(100);
  await page.fill('#pay-q', 'rithy'); await page.waitForTimeout(60);
  console.log('Payment search rows:', await page.locator('.list .row').count(), '| focus:', await page.evaluate(() => document.activeElement.id));
  await page.fill('#pay-q', '');

  // 2. Flow: new loan with new borrower and a title paper (3%)
  await page.click('#hdr-loan');
  await page.selectOption('#l-borrower', '__new');
  await page.fill('#l-bname', 'Vanna Test');
  await page.fill('#lb-phone', '099 000 111');
  await page.fill('#lb-addr', 'Kampong Cham');
  await page.fill('#lb-gname', 'Bopha (sister)');
  await page.fill('#l-start', '2026-08-20');
  await page.fill('#l-amount', '4000');
  await page.click('[data-rate="3"]');
  await page.fill('#l-term', '12');
  console.log('Loan preview:', await text(page, '#l-preview'));
  await page.fill('#lt-no', 'KC-55-0101');
  await page.fill('#lt-loc', 'Kampong Cham town');
  await page.fill('#lt-value', '15000');
  await page.screenshot({ path: out + '/form-loan.png' });
  await page.click('#sheet button[type=submit]');
  await page.waitForTimeout(200);
  console.log('After save hash:', await page.evaluate(() => location.hash), '| sheet open:', await page.evaluate(() => document.querySelector('#sheet').open));
  console.log('New loan head:', await text(page, '.detail-id'), '| callout:', await text(page, '.callout'));
  // record payment: should prefill interest owed (2 months x $120 since Sep 20, Oct 20)
  await page.click('.head-actions [data-act=pay]');
  await page.waitForTimeout(100);
  console.log('Pay info:', await text(page, '#p-info'), '| quick:', await text(page, '#p-quick'), '| prefilled int:', await page.inputValue('#p-int'));
  await page.screenshot({ path: out + '/form-pay.png' });
  await page.click('#sheet button[type=submit]');
  await page.waitForTimeout(250);
  console.log('Receipt after pay:', await text(page, '#sheet-title'), '|', (await text(page, '#rc-card dl')).replace(/\n/g, ' / '));
  await page.click('#sheet button[type=submit]'); await page.waitForTimeout(100);
  console.log('After pay callout:', await text(page, '.callout'));
  // partial repayment of 1000 -> next interest 90
  await page.click('.head-actions [data-act=pay]');
  await page.uncheck('#p-receipt');
  await page.fill('#p-int', '');
  await page.fill('#p-prin', '1000');
  console.log('Part repay summary:', await text(page, '#p-sum'));
  await page.click('#sheet button[type=submit]');
  await page.waitForTimeout(200);
  console.log('After part repay facts:', await text(page, '.facts'));
  // payoff
  await page.click('.head-actions [data-act=payoff]');
  await page.waitForTimeout(100);
  await page.uncheck('#p-receipt');
  console.log('Payoff fields:', await page.inputValue('#p-int'), await page.inputValue('#p-prin'), '|', await text(page, '#p-sum'));
  await page.click('#sheet button[type=submit]');
  await page.waitForTimeout(200);
  console.log('Toast:', await text(page, '#toast'), '| chips:', await text(page, '.detail-id .row-chips'), '| title state:', await text(page, '.title-card .title-top'));
  // return the title
  await page.click('[data-act=return-title]');
  await page.click('#sheet button[type=submit]');
  await page.waitForTimeout(200);
  console.log('Title after return:', await text(page, '.title-card .title-top'));
  // validation: over-repay
  await page.evaluate(() => { location.hash = 'loan-lex3'; }); await page.waitForTimeout(100);
  await page.click('.head-actions [data-act=pay]');
  await page.fill('#p-prin', '999999');
  await page.click('#sheet button[type=submit]'); await page.waitForTimeout(100);
  console.log('Over-repay error:', await text(page, '#sheet .field-error'), '| focus:', await page.evaluate(() => document.activeElement.id));
  await page.click('#sheet .sheet-foot [data-close]');
  console.log('Discard prompt:', await text(page, '#ask-title'));
  await page.click('#ask-yes'); await page.waitForTimeout(100);
  console.log('Sheet closed after discard:', !(await page.evaluate(() => document.querySelector('#sheet').open)));
  // search and filters
  await page.evaluate(() => { location.hash = 'loans'; }); await page.waitForTimeout(100);
  await page.click('[data-act=loan-filter][data-v=behind]'); await page.waitForTimeout(50);
  console.log('Behind loans:', await text(page, '.list .row-title'));
  await page.fill('#loan-q', 'rithy'); await page.waitForTimeout(50);
  console.log('Search keeps focus:', await page.evaluate(() => document.activeElement.id), '| rows:', await page.locator('.list .row').count());
  // backup reminder now that a real loan exists
  await page.evaluate(() => { location.hash = 'home'; }); await page.waitForTimeout(100);
  console.log('Backup banner with a real loan:', await text(page, '.banner:has-text("Back up")'));
  // export
  await page.evaluate(() => { location.hash = 'more'; }); await page.waitForTimeout(100);
  await page.click('[data-act=export]'); await page.waitForTimeout(500);
  console.log('Export:', JSON.stringify(await page.evaluate(() => window.__saved || null)), '| toast:', await text(page, '#toast'));
  await page.waitForTimeout(100);
  console.log('lastExportAt saved:', await page.evaluate(() => !!(window.__store.get('settings/main') || {}).lastExportAt));
  // reminder templates and business name
  await page.fill('#s-biz', 'Test Lending'); await page.click('#biz-form button[type=submit]'); await page.waitForTimeout(120);
  await page.fill('#s-endue', 'Hi {name}, {amount} due {due}. {lender}'); await page.click('#tpl-form button[type=submit]'); await page.waitForTimeout(120);
  const st = await page.evaluate(() => window.__store.get('settings/main'));
  console.log('Settings after saves:', st.businessName, '|', st.tplEnDue, '| km template stored blank:', st.tplKmLate === '', '| rate kept:', st.defaultRate);
  const b64 = await page.evaluate(async () => { const buf = new Uint8Array(await window.__savedBlob.arrayBuffer()); let s = ''; for (const x of buf) s += String.fromCharCode(x); return btoa(s); });
  fs.writeFileSync(path.join(out, 'export.xlsx'), Buffer.from(b64, 'base64'));
  // settings: switch rule to days
  await page.check('#s-days'); await page.click('#settings-form button[type=submit]'); await page.waitForTimeout(150);
  console.log('Settings doc:', JSON.stringify(await page.evaluate(() => window.__store.get('settings/main'))));
  // remove examples
  await page.click('[data-act=remove-examples]');
  await page.click('#ask-yes'); await page.waitForTimeout(800);
  const left = await page.evaluate(() => [...window.__store.keys()]);
  console.log('After removing examples:', left.length, 'docs:', left.filter(k => !k.startsWith('payments/')).join(', '), '+', left.filter(k => k.startsWith('payments/')).length, 'payments');
  await ctx.close();

  // 3. Phone width and dark mode
  ({ ctx, page } = await open({ viewport: { width: 390, height: 844 } }));
  await page.screenshot({ path: out + '/home-phone.png', fullPage: true });
  const overflow = async () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  console.log('Phone overflow home:', await overflow());
  for (const h of ['loan-lex4', 'titles', 'borrower-bexsophea', 'payments', 'reports', 'more']) { await page.evaluate(h => { location.hash = h; }, h); await page.waitForTimeout(100); console.log('Phone overflow', h, await overflow()); }
  await page.evaluate(() => { location.hash = 'loan-lex4'; }); await page.waitForTimeout(100);
  await page.screenshot({ path: out + '/loan-phone.png', fullPage: true });
  await page.click('.head-actions [data-act=pay]'); await page.waitForTimeout(100);
  await page.screenshot({ path: out + '/pay-phone.png' });
  await page.keyboard.press('Escape'); await page.waitForTimeout(100);
  await page.evaluate(() => { location.hash = 'reports'; }); await page.waitForTimeout(100);
  await page.screenshot({ path: out + '/reports-phone.png', fullPage: true });
  await page.evaluate(() => { location.hash = 'payments'; }); await page.waitForTimeout(100);
  await page.click('.row:first-child summary'); await page.click('.row:first-child [data-act=receipt]'); await page.waitForTimeout(100);
  await page.screenshot({ path: out + '/receipt-phone.png' });
  await ctx.close();
  ({ ctx, page } = await open({ dark: true }));
  await page.screenshot({ path: out + '/home-dark.png', fullPage: true });
  await page.evaluate(() => { location.hash = 'loan-lex4'; }); await page.waitForTimeout(100);
  await page.screenshot({ path: out + '/loan-dark.png', fullPage: true });
  await ctx.close();

  // 4. Empty ledger and no runtime
  ({ ctx, page } = await open({}, {}));
  await page.screenshot({ path: out + '/empty.png', fullPage: true });
  await ctx.close();
  const ctx2 = await browser.newContext(); const p2 = await ctx2.newPage(); await p2.goto(url); await p2.waitForTimeout(300);
  console.log('No runtime:', (await p2.locator('#view').innerText()).slice(0, 120));
  await ctx2.close();

  // 5. Keyboard and sight (audit rows A-01 to A-04 and A-09). Each check prints PASS or FAIL; any FAIL makes the run exit with an error.
  const results = [];
  const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail ? ` (${detail})` : ''}`); };
  const attempt = async (name, fn) => { try { await fn(); } catch (e) { check(name, false, 'error: ' + String(e.message || e).split('\n')[0]); } };
  const settle = (p, ms = 150) => p.waitForTimeout(ms);
  const go = async (p, h) => { await p.evaluate(h => { location.hash = h; }, h); await settle(p, 120); };
  const press = async (p, sel, key = 'Enter') => { await p.focus(sel); await p.keyboard.press(key); await settle(p, 200); };
  // Open the More menu that holds `item` with the keyboard, then press the item.
  const menuPress = async (p, item) => { await press(p, `details.menu-wrap:has(${item}) > summary`); await press(p, item); };
  const sync = (p, path) => p.evaluate(async path => { const db = await window.claude.use('db'); await db.doc(path).update({ notes: 'Changed on another device (test)' }); }, path);
  const closeSheet = async p => { await p.click('#sheet .sheet-foot [data-close]'); await settle(p, 80); if (await p.evaluate(() => document.querySelector('#ask').open)) { await p.click('#ask-yes'); await settle(p, 80); } };
  const focused = p => p.evaluate(() => {
    const a = document.activeElement;
    if (!a || a === document.body) return { body: true };
    const menu = a.localName === 'summary' && a.closest('details');
    const first = menu && menu.querySelector('.menu [data-act]');
    return { tag: a.tagName, text: (a.textContent || a.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 50), act: a.dataset.act || '', key: a.dataset.v || a.dataset.id || a.dataset.loan || '', href: a.getAttribute('href') || '', stale: a.hasAttribute('data-stale'), inView: !!a.closest('#view'), menuOf: first ? first.dataset.id || '' : '', open: !!(a.closest('details') && a.closest('details').open), form: a.form ? a.form.id : '', rowBtn: !!a.closest('.row-btns') };
  });
  const said = f => (f.body ? 'focus fell to <body>' : `focus on <${f.tag.toLowerCase()}${f.act ? ` data-act=${f.act}` : ''}${f.key ? ` ${f.key}` : ''}${f.href ? ` href=${f.href}` : ''}${f.menuOf ? ` menu of ${f.menuOf}` : ''}> "${f.text}"`);

  // A-01: focus survives a render, a change of screen moves focus to the new screen's heading, and each screen names the tab.
  ({ ctx, page } = await open());
  await attempt('A-01 each screen sets its own tab title', async () => {
    const want = { home: 'Dashboard', loans: 'Loans', 'loan-lex2': 'Loan L-002', titles: 'Collateral', borrowers: 'Borrowers', 'borrower-bexrithy': 'Borrower', payments: 'Payments', reports: 'Reports', more: 'Settings', 'loan-gone': 'Loan not found', 'borrower-gone': 'Borrower not found' };
    const bad = [];
    for (const [h, name] of Object.entries(want)) { await go(page, h); const t = await page.title(); if (t !== `${name} – KamChey Management`) bad.push(`#${h} → "${t}"`); }
    check('A-01 each screen sets its own tab title', !bad.length, bad.join('; '));
  });
  await attempt('A-01 a change of screen moves focus to the new screen’s heading', async () => {
    await go(page, 'loan-lex2');
    const bad = [];
    for (const [tab, name] of [['home', 'Dashboard'], ['loans', 'Loans'], ['titles', 'Collateral'], ['borrowers', 'Borrowers'], ['payments', 'Payments'], ['reports', 'Reports'], ['more', 'Settings']]) {
      await press(page, `.tab[data-tab=${tab}]`);
      const f = await focused(page);
      if (!(f.tag === 'H1' && f.text === name && f.inView)) bad.push(`${tab}: ${said(f)}`);
    }
    check('A-01 a change of screen moves focus to the new screen’s heading', !bad.length, bad.join('; '));
  });
  await attempt('A-01 opening a record moves focus to its heading', async () => {
    await go(page, 'loans');
    await press(page, '.list a.row[href="#loan-lex2"]');
    const f = await focused(page);
    check('A-01 opening a record moves focus to its heading', f.tag === 'H1' && f.text === 'Malis Kim (example)', said(f));
  });
  await attempt('A-01 a filter button keeps focus after the list redraws', async () => {
    await go(page, 'loans');
    await press(page, '[data-act=loan-filter][data-v=behind]');
    const f = await focused(page);
    check('A-01 a filter button keeps focus after the list redraws', f.act === 'loan-filter' && f.key === 'behind', said(f));
  });
  await attempt('A-01 focus stays on the same row when data syncs', async () => {
    await page.focus('.list a.row[href="#loan-lex2"]');
    await page.evaluate(() => document.activeElement.setAttribute('data-stale', ''));
    await sync(page, 'borrowers/bexmalis'); await settle(page);
    const f = await focused(page);
    check('A-01 focus stays on the same row when data syncs', f.href === '#loan-lex2' && !f.stale, said(f));
  });
  await attempt('A-01 saving a payment puts focus back on the button that opened the form', async () => {
    await go(page, 'loan-lex4');
    await press(page, '.head-actions [data-act=pay]');
    await page.fill('#p-int', '10'); await page.fill('#p-prin', '');
    await press(page, '#sheet button[type=submit]'); await settle(page);
    const receipt = await page.evaluate(() => document.querySelector('#sheet').open && document.querySelector('#sheet-title').textContent);
    await press(page, '#sheet button[type=submit]'); await settle(page); // Done on the receipt that v1.1 shows after saving
    const f = await focused(page);
    check('A-01 saving a payment puts focus back on the button that opened the form', /^Receipt R-/.test(receipt || '') && f.act === 'pay' && f.key === 'lex4' && f.inView && !f.rowBtn, `receipt "${receipt}", ${said(f)}`);
  });
  await attempt('A-01 closing a question after a data sync puts focus back on its button', async () => {
    await menuPress(page, '[data-act=del-pay][data-id=pex24]');
    await sync(page, 'borrowers/bexrithy'); await settle(page);
    await page.keyboard.press('Escape'); await settle(page);
    const f = await focused(page);
    check('A-01 closing a question after a data sync puts focus back on its button', f.tag === 'SUMMARY' && f.menuOf === 'pex24', said(f));
  });
  await attempt('A-01 deleting a payment leaves focus on the screen’s heading, not the page start', async () => {
    await menuPress(page, '[data-act=del-pay][data-id=pex23]');
    await press(page, '#ask-yes'); await settle(page);
    const gone = await page.locator('[data-act=del-pay][data-id=pex23]').count();
    const f = await focused(page);
    check('A-01 deleting a payment leaves focus on the screen’s heading, not the page start', !gone && f.tag === 'H1' && f.inView, said(f));
  });
  await attempt('A-01 saving a new loan opens it with focus on its heading', async () => {
    await press(page, '#hdr-loan');
    await page.selectOption('#l-borrower', 'bexmalis'); await page.fill('#l-amount', '700'); await page.uncheck('#l-hastitle');
    await press(page, '#sheet button[type=submit]'); await settle(page);
    const f = await focused(page), hash = await page.evaluate(() => location.hash);
    check('A-01 saving a new loan opens it with focus on its heading', /^#loan-l/.test(hash) && hash !== '#loan-lex4' && f.tag === 'H1' && f.text === 'Malis Kim (example)', `${hash}, ${said(f)}`);
  });
  // The same on the v1.1 parts: Today view, reminders, receipts, follow-ups and Settings.
  await attempt('A-01 Today view: an aging tile opens Loans with focus on its heading', async () => {
    await go(page, 'home');
    await press(page, 'a.age.a2'); await settle(page);
    const f = await focused(page), filter = await page.evaluate(() => (document.querySelector('[data-act=loan-filter][aria-pressed=true]') || {}).dataset);
    check('A-01 Today view: an aging tile opens Loans with focus on its heading', f.tag === 'H1' && f.text === 'Loans' && filter && filter.v === 'behind', said(f));
  });
  await attempt('A-01 Today view: Record payment on an action row puts focus back on that button', async () => {
    await go(page, 'home');
    await press(page, '.row-btns [data-act=pay][data-loan=lex4]');
    await page.fill('#p-int', '10'); await page.fill('#p-prin', '');
    await press(page, '#sheet button[type=submit]'); await settle(page);
    await press(page, '#sheet button[type=submit]'); await settle(page);
    const f = await focused(page);
    check('A-01 Today view: Record payment on an action row puts focus back on that button', f.act === 'pay' && f.key === 'lex4' && f.rowBtn, said(f));
  });
  await attempt('A-01 reminder: Copy saves a follow-up, then closing puts focus back on Remind', async () => {
    await press(page, '.row-btns [data-act=remind][data-loan=lex4]');
    await press(page, '#m-copy'); await settle(page);
    const logged = await page.evaluate(() => [...window.__store.entries()].filter(([k, v]) => k.startsWith('followups/') && v.kind === 'reminder' && v.loanId === 'lex4').length);
    await press(page, '#sheet button[type=submit]'); await settle(page);
    const f = await focused(page);
    check('A-01 reminder: Copy saves a follow-up, then closing puts focus back on Remind', logged > 0 && f.act === 'remind' && f.key === 'lex4' && f.rowBtn, `${logged} logged, ${said(f)}`);
  });
  await attempt('A-01 receipt from a payment’s menu: closing it puts focus back on that menu', async () => {
    await go(page, 'payments');
    await menuPress(page, '[data-act=receipt][data-id=pex24]');
    const title = await page.evaluate(() => document.querySelector('#sheet').open && document.querySelector('#sheet-title').textContent);
    await press(page, '#sheet button[type=submit]'); await settle(page);
    const f = await focused(page);
    check('A-01 receipt from a payment’s menu: closing it puts focus back on that menu', /^Receipt R-/.test(title || '') && f.tag === 'SUMMARY' && f.menuOf === 'pex24', `"${title}", ${said(f)}`);
  });
  await attempt('A-01 follow-up: saving one puts focus back on Add follow-up', async () => {
    await go(page, 'loan-lex4');
    await press(page, '[data-act=add-fu][data-loan=lex4]');
    await page.fill('#f-note', 'Called, no answer (test)');
    await press(page, '#sheet button[type=submit]'); await settle(page);
    const f = await focused(page);
    check('A-01 follow-up: saving one puts focus back on Add follow-up', f.act === 'add-fu' && f.key === 'lex4' && f.inView, said(f));
  });
  await attempt('A-01 follow-up: deleting one leaves focus on the screen’s heading', async () => {
    await menuPress(page, '[data-act=del-fu][data-id=fex1]');
    await press(page, '#ask-yes'); await settle(page);
    const gone = await page.locator('[data-act=del-fu][data-id=fex1]').count();
    const f = await focused(page);
    check('A-01 follow-up: deleting one leaves focus on the screen’s heading', !gone && f.tag === 'H1' && f.inView, said(f));
  });
  await attempt('A-01 a data sync while a More menu is open keeps it open, with focus on the same item', async () => {
    await press(page, 'details.menu-wrap:has([data-act=edit-pay][data-id=pex24]) > summary');
    await page.focus('[data-act=edit-pay][data-id=pex24]');
    await sync(page, 'borrowers/bexrithy'); await settle(page);
    const f = await focused(page);
    check('A-01 a data sync while a More menu is open keeps it open, with focus on the same item', f.act === 'edit-pay' && f.key === 'pex24' && f.open, said(f));
    await page.keyboard.press('Escape'); await settle(page, 50);
  });
  await attempt('A-01 Settings: a Save button keeps focus after its data sync', async () => {
    await go(page, 'more');
    await page.fill('#s-biz', 'Example Lending (test)');
    await press(page, '#biz-form button[type=submit]'); await settle(page);
    const f = await focused(page);
    check('A-01 Settings: a Save button keeps focus after its data sync', f.tag === 'BUTTON' && f.form === 'biz-form' && f.inView, said(f));
  });
  await ctx.close();

  // A-02: every field's border has at least 3:1 contrast with the field's fill and with what is around it.
  const fieldContrast = p => p.evaluate(() => {
    document.activeElement && document.activeElement.blur();
    const rgb = s => { const m = (s.match(/[\d.]+/g) || [0, 0, 0, 0]).map(Number); return { r: m[0], g: m[1], b: m[2], a: m.length > 3 ? m[3] : 1 }; };
    const over = (t, b) => ({ r: t.r * t.a + b.r * (1 - t.a), g: t.g * t.a + b.g * (1 - t.a), b: t.b * t.a + b.b * (1 - t.a), a: 1 });
    const lum = c => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
    const ratio = (x, y) => { const a = lum(x), b = lum(y); return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05); };
    const bg = el => { const layers = []; for (let n = el; n; n = n.parentElement) { const c = rgb(getComputedStyle(n).backgroundColor); if (c.a > 0) { layers.push(c); if (c.a >= 1) break; } } return layers.reverse().reduce((acc, c) => over(c, acc), { r: 255, g: 255, b: 255, a: 1 }); };
    return [...document.querySelectorAll('input, select, textarea, .seg')]
      .filter(el => !['checkbox', 'radio', 'file', 'hidden'].includes(el.type) && el.getClientRects().length)
      .map(el => { const outside = bg(el.parentElement), fill = bg(el), line = over(rgb(getComputedStyle(el).borderTopColor), outside); return { id: el.id || el.name || el.className, r: Math.min(ratio(line, fill), ratio(line, outside)) }; });
  });
  for (const dark of [false, true]) {
    const scheme = dark ? 'dark' : 'light';
    await attempt(`A-02 every field border is at least 3:1 (${scheme})`, async () => {
      ({ ctx, page } = await open({ dark }));
      const seen = [];
      for (const h of ['loans', 'titles', 'borrowers', 'payments', 'more']) { await go(page, h); seen.push(...await fieldContrast(page)); }
      await go(page, 'loan-lex4');
      for (const [sel, prep] of [['#hdr-loan', p => p.selectOption('#l-borrower', '__new')], ['#hdr-pay'], ['.sec-head [data-act=add-title]'], ['[data-act=return-title]'], ['[data-act=add-fu][data-loan=lex4]'], ['.sec-head [data-act=remind][data-loan=lex4]']]) {
        await page.click(sel); await settle(page); if (prep) { await prep(page); await settle(page, 50); }
        seen.push(...await fieldContrast(page)); await closeSheet(page);
      }
      await go(page, 'borrowers'); await page.click('.page-head [data-act=new-borrower]'); await settle(page);
      seen.push(...await fieldContrast(page)); await closeSheet(page);
      const low = seen.filter(x => x.r < 3);
      const worst = seen.reduce((a, b) => (b.r < a.r ? b : a), { r: Infinity });
      check(`A-02 every field border is at least 3:1 (${scheme})`, seen.length > 60 && !low.length, `${low.length} of ${seen.length} fields below 3:1, lowest ${worst.r.toFixed(2)}:1 on ${worst.id}`);
      await ctx.close();
    });
  }

  // A-03: walk every screen and dialog with Tab; no focus ring may be cut off by a box that clips its content.
  // A control that hides itself and shows its ring on its label (photo upload, language switch) is judged by the label.
  const ringOf = 'const ringOf = el => (el.type === "file" || el.matches(".seg input")) && el.closest("label") ? el.closest("label") : el;';
  const ringCut = p => p.evaluate(ringOf + `(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return null;
    const ringEl = ringOf(el);
    const name = '<' + el.localName + (el.id ? '#' + el.id : '') + (el.dataset.act ? ' ' + el.dataset.act : '') + '> "' + (ringEl.textContent || el.getAttribute('aria-label') || '').trim().replace(/\\s+/g, ' ').slice(0, 30) + '"';
    const cs = getComputedStyle(ringEl);
    const w = cs.outlineStyle === 'none' ? 0 : parseFloat(cs.outlineWidth) || 0;
    if (!w) return name + ': no focus ring';
    const e = (parseFloat(cs.outlineOffset) || 0) + w, r = ringEl.getBoundingClientRect();
    const ring = { l: r.left - e, t: r.top - e, r: r.right + e, b: r.bottom + e };
    for (let a = ringEl.parentElement; a && a !== document.body; a = a.parentElement) {
      const s = getComputedStyle(a);
      if (s.overflowX === 'visible' && s.overflowY === 'visible') continue;
      const box = a.getBoundingClientRect(), bl = parseFloat(s.borderLeftWidth), bt = parseFloat(s.borderTopWidth);
      const pad = { l: box.left + bl, t: box.top + bt, r: box.right - parseFloat(s.borderRightWidth), b: box.bottom - parseFloat(s.borderBottomWidth) };
      const scrolls = v => v === 'auto' || v === 'scroll';
      const x0 = scrolls(s.overflowX) ? pad.l - a.scrollLeft : pad.l, x1 = scrolls(s.overflowX) ? x0 + a.scrollWidth : pad.r;
      const y0 = scrolls(s.overflowY) ? pad.t - a.scrollTop : pad.t, y1 = scrolls(s.overflowY) ? y0 + a.scrollHeight : pad.b;
      const where = '<' + a.localName + (a.className ? '.' + String(a.className).split(' ')[0] : '') + '>';
      if (ring.l < x0 - 0.5 || ring.r > x1 + 0.5 || ring.t < y0 - 0.5 || ring.b > y1 + 0.5) return name + ': ring cut off by ' + where;
      if (scrolls(s.overflowX) || scrolls(s.overflowY)) continue;
      const corners = [[s.borderTopLeftRadius, ring.l, ring.t, pad.l, pad.t, 1, 1], [s.borderTopRightRadius, ring.r, ring.t, pad.r, pad.t, -1, 1], [s.borderBottomLeftRadius, ring.l, ring.b, pad.l, pad.b, 1, -1], [s.borderBottomRightRadius, ring.r, ring.b, pad.r, pad.b, -1, -1]];
      for (const [rad, x, y, cx, cy, sx, sy] of corners) {
        const rr = Math.max(0, parseFloat(rad) - Math.max(bl, bt));
        const dx = (cx + sx * rr - x) * sx, dy = (cy + sy * rr - y) * sy;
        if (rr && dx > 0 && dy > 0 && dx * dx + dy * dy > rr * rr + 1) return name + ': ring corner cut off by the rounded ' + where;
      }
    }
    return '';
  })()`);
  // Then look at the screen: sample the middle line of the ring on each side, focused and not; every side must show the
  // ring's colour where it wasn't before (a box painted on top, or a ring the colour of what is under it, fails).
  const ringHidden = async p => {
    const g = await p.evaluate(ringOf + `(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      const ringEl = ringOf(el), cs = getComputedStyle(ringEl), r = ringEl.getBoundingClientRect();
      const w = cs.outlineStyle === 'none' ? 0 : parseFloat(cs.outlineWidth) || 0, o = parseFloat(cs.outlineOffset) || 0;
      if (!w || !r.width || r.bottom < 0 || r.top > innerHeight) return null;
      const m = (cs.outlineColor.match(/[\\d.]+/g) || []).map(Number);
      const name = '<' + el.localName + (el.id ? '#' + el.id : '') + (el.dataset.act ? ' ' + el.dataset.act : '') + '> "' + (ringEl.textContent || el.getAttribute('aria-label') || '').trim().replace(/\\s+/g, ' ').slice(0, 30) + '"';
      return { l: r.left, t: r.top, r: r.right, b: r.bottom, d: o + w / 2, rad: Math.max(...['TopLeft', 'TopRight', 'BottomLeft', 'BottomRight'].map(k => parseFloat(cs['border' + k + 'Radius']) || 0)) + Math.max(0, o + w), color: m.slice(0, 3), name, vw: innerWidth, vh: innerHeight };
    })()`);
    if (!g) return '';
    const x0 = Math.max(0, Math.floor(g.l - g.d - 3)), y0 = Math.max(0, Math.floor(g.t - g.d - 3));
    const x1 = Math.min(g.vw, Math.ceil(g.r + g.d + 3)), y1 = Math.min(g.vh, Math.ceil(g.b + g.d + 3));
    if (x1 - x0 < 4 || y1 - y0 < 4) return '';
    const clip = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
    const img = readPng(await p.screenshot({ clip }));
    await p.evaluate(() => { const a = document.activeElement; window.__ringEl = a; a.blur(); });
    const bare = readPng(await p.screenshot({ clip }));
    await p.evaluate(() => window.__ringEl.focus({ preventScroll: true }));
    const dist = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
    const hit = (x, y) => { const cx = Math.round(x - x0 - 0.5), cy = Math.round(y - y0 - 0.5); if (cx < 0 || cy < 0 || cx >= img.w || cy >= img.h) return null; const px = img.px(cx, cy); return dist(px, g.color) <= 150 && dist(px, bare.px(cx, cy)) > 60; };
    const inset = g.rad + 3, sides = { top: [], bottom: [], left: [], right: [] };
    for (let x = g.l + inset; x <= g.r - inset; x += 3) { sides.top.push(hit(x, g.t - g.d)); sides.bottom.push(hit(x, g.b + g.d)); }
    for (let y = g.t + inset; y <= g.b - inset; y += 3) { sides.left.push(hit(g.l - g.d, y)); sides.right.push(hit(g.r + g.d, y)); }
    const bad = Object.entries(sides).filter(([, v]) => { const seen = v.filter(x => x !== null); return seen.length && seen.filter(Boolean).length / seen.length < 0.8; }).map(([k]) => k);
    return bad.length ? `${g.name}: ring hidden on the ${bad.join(', ')}` : '';
  };
  // Tab through the page from its first stop (or Shift+Tab from its last) and call fn at every stop.
  const walk = async (p, fn, back = false, root = 'body') => {
    await p.keyboard.press('Shift');
    await p.evaluate(([back, root]) => {
      window.__seen = new WeakSet();
      const stops = [...document.querySelector(root).querySelectorAll('a[href], button:not([disabled]), input:not([type=hidden]), select, textarea, summary, [tabindex]:not([tabindex="-1"])')]
        .filter(el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden' && !el.closest('[inert], dialog:not([open]), details:not([open]) > .menu') && !(el.type === 'radio' && !el.checked));
      const start = back ? stops[stops.length - 1] : stops[0];
      start.focus();
      window.__seen.add(start);
    }, [back, root]);
    await fn();
    for (let i = 1; i < 250; i++) {
      await p.keyboard.press(back ? 'Shift+Tab' : 'Tab');
      const again = await p.evaluate(() => { const a = document.activeElement; if (!a || a === document.body || window.__seen.has(a)) return true; window.__seen.add(a); return false; });
      if (again) return i;
      await fn();
    }
    return 250;
  };
  for (const vw of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
    await attempt(`A-03 no focus ring is cut off at ${vw.width}px`, async () => {
      ({ ctx, page } = await open({ viewport: vw }));
      const cut = new Set(); let stops = 0;
      const note = where => async () => { const c = await ringCut(page) || await ringHidden(page); if (c) cut.add(`${where} ${c}`); };
      for (const h of ['home', 'loans', 'titles', 'borrowers', 'payments', 'reports', 'loan-lex2', 'loan-lex4', 'borrower-bexsophea', 'more']) {
        await go(page, h);
        stops += await walk(page, note('#' + h));
      }
      await go(page, 'loan-lex4');
      await page.click('.head-actions summary'); await settle(page, 50); // walk with a More menu open
      stops += await walk(page, note('#loan-lex4 with its menu open'));
      await page.keyboard.press('Escape');
      for (const [what, h, sel] of [['new loan form', 'loans', '.page-head [data-act=new-loan]'], ['reminder', 'loan-lex4', '.sec-head [data-act=remind][data-loan=lex4]'], ['follow-up form', 'loan-lex4', '[data-act=add-fu][data-loan=lex4]']]) {
        await go(page, h); await page.click(sel); await settle(page);
        if (what === 'new loan form') { await page.selectOption('#l-borrower', '__new'); await settle(page, 50); }
        stops += await walk(page, note(what), false, '#sheet');
        await closeSheet(page);
      }
      await go(page, 'payments');
      await page.click('.row:first-child summary'); await page.click('.row:first-child [data-act=receipt]'); await settle(page);
      stops += await walk(page, note('receipt'), false, '#sheet');
      await closeSheet(page);
      check(`A-03 no focus ring is cut off at ${vw.width}px`, stops > 200 && !cut.size, `${cut.size} cut off, e.g. ${[...cut].slice(0, 4).join('; ')}`);
      await ctx.close();
    });
  }

  // A-04: the toast's live region is always in the page; a message changes only its text.
  await attempt('A-04 the toast live region stays in the page and only its text changes', async () => {
    ({ ctx, page } = await open());
    const state = () => page.evaluate(() => {
      const t = document.getElementById('toast'); if (!t) return { missing: true };
      const cs = getComputedStyle(t), r = t.getBoundingClientRect();
      return { same: t === window.__toastNode, inTree: !t.hidden && cs.display !== 'none' && cs.visibility === 'visible', role: t.getAttribute('role'), live: t.getAttribute('aria-live'), text: t.textContent, box: Math.round(r.width * r.height) };
    });
    await page.evaluate(() => { window.__toastNode = document.getElementById('toast'); });
    const before = await state();
    await go(page, 'more'); await page.click('#settings-form button[type=submit]'); await settle(page);
    const during = await state();
    await page.waitForTimeout(3600);
    const after = await state();
    await go(page, 'loan-lex4'); await page.click('.sec-head [data-act=remind][data-loan=lex4]'); await settle(page);
    await page.click('#m-copy'); await settle(page);
    const reminder = await state();
    const live = s => s.same && s.inTree && s.role === 'status' && s.live === 'polite';
    const ok = live(before) && before.text === '' && !before.box && live(during) && during.text === 'Settings saved' && during.box > 0 && live(after) && after.text === '' && !after.box && live(reminder) && /^Message copied/.test(reminder.text);
    check('A-04 the toast live region stays in the page and only its text changes', ok, `before ${JSON.stringify(before)}, during ${JSON.stringify(during)}, after ${JSON.stringify(after)}, reminder ${JSON.stringify(reminder)}`);
    await ctx.close();
  });

  // A-09: Tab and Shift+Tab through long screens; the sticky header and, on phones, the tab bar at the bottom never cover
  // the focused element or its ring.
  const covered = p => p.evaluate(ringOf + `(() => {
    const a = document.activeElement;
    if (!a || a === document.body || a.closest('.top') || a.closest('dialog')) return {};
    const el = ringOf(a), cs = getComputedStyle(el), e = Math.max(0, (parseFloat(cs.outlineOffset) || 0) + (cs.outlineStyle === 'none' ? 0 : parseFloat(cs.outlineWidth) || 0));
    const r = el.getBoundingClientRect(), bar = document.querySelector('.tabs');
    const name = '<' + a.localName + (a.dataset.act ? ' ' + a.dataset.act : '') + '> "' + (el.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 24) + '"';
    const top = document.querySelector('.top').getBoundingClientRect().bottom - (r.top - e);
    const bottom = getComputedStyle(bar).position === 'fixed' ? r.bottom + e - bar.getBoundingClientRect().top : 0;
    return { top: top > 0.5 ? name + ' ' + Math.round(top) + 'px under the header' : '', bottom: bottom > 0.5 ? name + ' ' + Math.round(bottom) + 'px under the tab bar' : '' };
  })()`);
  for (const vw of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
    const hid = { top: new Set(), bottom: new Set() };
    await attempt(`A-09 the sticky header never covers the focused element at ${vw.width}px`, async () => {
      ({ ctx, page } = await open({ viewport: vw }));
      for (const h of ['home', 'loan-lex2', 'loan-lex4', 'payments', 'titles', 'more']) {
        await go(page, h);
        for (const back of [false, true]) await walk(page, async () => { const c = await covered(page); for (const k of ['top', 'bottom']) if (c[k]) hid[k].add(`#${h} ${c[k]}`); }, back);
      }
      check(`A-09 the sticky header never covers the focused element at ${vw.width}px`, !hid.top.size, `${hid.top.size} covered, e.g. ${[...hid.top].slice(0, 3).join('; ')}`);
      await ctx.close();
    });
    if (vw.width === 390) check('A-09 the phone tab bar never covers the focused element at 390px', !hid.bottom.size, `${hid.bottom.size} covered, e.g. ${[...hid.bottom].slice(0, 3).join('; ')}`);
  }

  // 6. v1.1 features, checked on their own so the fixes above can't hide a broken feature.
  ({ ctx, page } = await open());
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
  const pageText = async sel => (await page.locator(sel).allInnerTexts()).map(x => x.replace(/\s+/g, ' ').trim());
  await attempt('v1.1 Today view: due today, next 7 days, overdue by days late, and Call, Remind and Record payment on each row', async () => {
    await go(page, 'home');
    const kpis = await pageText('[aria-label=Today] .kpi'), aging = await pageText('.age');
    const rithy = await page.evaluate(() => { const row = [...document.querySelectorAll('.row.stubbed')].find(r => r.textContent.includes('L-004') && r.textContent.includes('overdue since')); return row ? [...row.querySelectorAll('.row-btns a, .row-btns button')].map(b => b.getAttribute('href') || b.dataset.act).join(' ') : ''; });
    const ok = kpis.slice(0, 3).join(' | ') === 'Interest due today $0 Nothing due today | Due in the next 7 days $200 1 loan | Interest overdue $400 2 loans in arrears'
      && aging.join(' | ') === '1–30 days late $0 None | 31–60 days late $400 1 loan | 61+ days late $0 None' && rithy === 'tel:017888999 remind pay';
    check('v1.1 Today view: due today, next 7 days, overdue by days late, and Call, Remind and Record payment on each row', ok, `${kpis.slice(0, 3).join(' | ')} / ${aging.join(' | ')} / ${rithy}`);
  });
  await attempt('v1.1 Reports: 12 months of interest due and collected, chart and table', async () => {
    await go(page, 'reports');
    const r = await page.evaluate(() => ({ bars: document.querySelectorAll('.cols .col').length, rows: document.querySelectorAll('.report-table tbody tr').length, foot: document.querySelector('.report-table tfoot td').textContent, oct: document.querySelector('.report-table tbody tr').innerText.replace(/\s+/g, ' ').trim(), kpis: [...document.querySelectorAll('.kpi .kpi-label')].map(x => x.textContent).join(', ') }));
    check('v1.1 Reports: 12 months of interest due and collected, chart and table', r.bars === 12 && r.rows === 12 && r.foot === '12 months' && r.oct === 'October 2026 $390 $190 — — $18,000 1.06%' && r.kpis === 'Interest earned, 12 months, Interest earned, 2026, Collection rate, Average monthly yield', JSON.stringify(r));
  });
  await attempt('v1.1 Payments: search by borrower', async () => {
    await go(page, 'payments');
    await page.fill('#pay-q', 'rithy'); await settle(page, 60);
    const n = await page.locator('.list .row').count(), id = await page.evaluate(() => document.activeElement.id);
    await page.fill('#pay-q', ''); await settle(page, 60);
    check('v1.1 Payments: search by borrower', n === 2 && id === 'pay-q', `${n} rows, focus ${id}`);
  });
  await attempt('v1.1 loan picker: name and loan number only, so it fits on phones', async () => {
    await page.click('#hdr-pay'); await settle(page);
    const opts = await page.evaluate(() => [...document.querySelectorAll('#p-loan option')].filter(o => o.value).map(o => o.textContent));
    await closeSheet(page);
    check('v1.1 loan picker: name and loan number only, so it fits on phones', opts.length >= 3 && opts.every(o => /^.+ · L-\d{3}( · settled)?$/.test(o) && !o.includes('$')), opts.join(' | '));
  });
  await attempt('v1.1 follow-ups: calls and visits with promises, kept, pending or broken, on the loan and the dashboard', async () => {
    await go(page, 'loan-lex4'); const l4 = (await pageText('section:has(h2:text("Follow-ups")) .row')).join(' | ');
    await go(page, 'loan-lex2'); const l2 = (await pageText('section:has(h2:text("Follow-ups")) .row')).join(' | ');
    await go(page, 'home'); const dash = await page.evaluate(() => [...document.querySelectorAll('.row.stubbed')].some(r => r.textContent.includes('L-004') && r.textContent.includes('Promise broken')));
    await go(page, 'loan-lex4'); await page.click('[data-act=add-fu][data-loan=lex4]'); await settle(page);
    await page.selectOption('#f-kind', 'visit'); await page.fill('#f-note', 'Visited (test)'); await page.fill('#f-pamt', '400');
    await page.click('#sheet button[type=submit]'); await settle(page, 100);
    const err = (await pageText('#sheet .field-error')).join('');
    await page.fill('#f-pdate', '2026-11-05'); await page.click('#sheet button[type=submit]'); await settle(page);
    const after = (await pageText('section:has(h2:text("Follow-ups")) .row-chips')).join(' | ');
    const ok = l4.includes('Phone call') && l4.includes('Promise broken · $400 by 25 Oct 2026') && l2.includes('Visit') && l2.includes('Promised $3,000 by 15 Nov 2026') && dash
      && err === 'Enter the date they promised to pay by.' && after.includes('Promised $400 by 5 Nov 2026');
    check('v1.1 follow-ups: calls and visits with promises, kept, pending or broken, on the loan and the dashboard', ok, `${l4} / ${l2} / dashboard ${dash} / "${err}" / ${after}`);
  });
  await attempt('v1.1 reminders: Khmer and English, Telegram and SMS links, Copy logs “Reminder sent”', async () => {
    await page.click('.sec-head [data-act=remind][data-loan=lex4]'); await settle(page);
    const km = await page.inputValue('#m-text');
    await page.click('.seg label:has(input[value=en])'); await settle(page, 50);
    const en = await page.inputValue('#m-text'), tg = await page.getAttribute('#m-tg', 'href'), sms = await page.getAttribute('#m-sms', 'href');
    await page.click('#m-copy'); await settle(page);
    await page.click('#sheet button[type=submit]'); await settle(page);
    const fu = (await pageText('section:has(h2:text("Follow-ups")) .row')).join(' | ');
    const ok = km.startsWith('សួស្តី Rithy Sok។') && km.includes('$400') && km.includes('L-004') && km.includes('01/09/2026')
      && en === 'Hello Rithy Sok, this is a reminder from your lender. Interest of $400 on loan L-004 was due on 1 Sep 2026 (56 days ago). Please pay as soon as you can. Thank you.'
      && tg.startsWith('https://t.me/share/url?url=Hello') && sms.startsWith('sms:017888999?body=Hello') && fu.includes('Reminder sent') && fu.includes('Message copied to send');
    check('v1.1 reminders: Khmer and English, Telegram and SMS links, Copy logs “Reminder sent”', ok, `${km.slice(0, 40)}… / ${en.slice(0, 40)}… / ${tg.slice(0, 40)} / ${sms.slice(0, 30)} / ${fu.slice(0, 80)}`);
  });
  await attempt('v1.1 reminder wording comes from Settings', async () => {
    await go(page, 'more');
    await page.fill('#s-enlate', 'Late: {name} owes {amount} on {loan} since {due} ({days} days). {lender}');
    await page.click('#tpl-form button[type=submit]'); await settle(page);
    await go(page, 'loan-lex4'); await page.click('.sec-head [data-act=remind][data-loan=lex4]'); await settle(page);
    await page.click('.seg label:has(input[value=en])'); await settle(page, 50);
    const en = await page.inputValue('#m-text');
    await page.click('#sheet button[type=submit]'); await settle(page);
    check('v1.1 reminder wording comes from Settings', en === 'Late: Rithy Sok owes $400 on L-004 since 1 Sep 2026 (56 days). your lender', en);
  });
  await attempt('v1.1 receipts: from a payment’s menu, with the figures as they stood right after that payment', async () => {
    await page.click('details.menu-wrap:has([data-act=receipt][data-id=pex23]) > summary'); await page.click('[data-act=receipt][data-id=pex23]'); await settle(page);
    const card = (await pageText('#rc-card')).join(' ');
    await page.click('#sheet button[type=submit]'); await settle(page);
    const ok = card.includes('Payment receipt · បង្កាន់ដៃទទួលប្រាក់') && card.includes('1 Jul 2026') && card.includes('Principal still owed') && card.includes('$12,000') && card.includes('1 Jun 2026 – 1 Jul 2026');
    check('v1.1 receipts: from a payment’s menu, with the figures as they stood right after that payment', ok, card.slice(0, 200));
  });
  await attempt('v1.1 receipts: shown after saving a payment, bilingual, saved as an image, copied, shared to Telegram', async () => {
    await go(page, 'loan-lex3');
    await page.click('.head-actions [data-act=pay]'); await settle(page);
    await page.fill('#p-int', '100'); await page.fill('#p-prin', '');
    await page.click('#sheet button[type=submit]'); await settle(page, 250);
    const title = (await pageText('#sheet-title')).join(''), card = (await pageText('#rc-card')).join(' ');
    await page.click('#rc-img'); await settle(page, 600);
    const saved = await page.evaluate(() => (window.__saved || {}).filename || '');
    await page.click('#rc-copy'); await settle(page);
    const toastText = (await pageText('#toast')).join(''), tg = await page.getAttribute('#rc-tg', 'href');
    await page.click('#sheet button[type=submit]'); await settle(page);
    const ok = /^Receipt R-\d{4}$/.test(title) && card.includes('Total received') && card.includes('សរុបបានទទួល') && card.includes('$100') && /^receipt-R-\d{4}-2026-10-27\.png$/.test(saved) && toastText === 'Receipt copied' && tg.startsWith('https://t.me/share/url?url=');
    check('v1.1 receipts: shown after saving a payment, bilingual, saved as an image, copied, shared to Telegram', ok, `${title} / ${card.slice(0, 80)} / ${saved} / ${toastText} / ${tg.slice(0, 30)}`);
  });
  await attempt('v1.1 business name and phone in Settings; saving one form keeps the others', async () => {
    await go(page, 'more');
    await page.fill('#s-biz', 'Example Lending'); await page.fill('#s-bizphone', '000 000 000');
    await page.click('#biz-form button[type=submit]'); await settle(page);
    const st = await page.evaluate(() => window.__store.get('settings/main'));
    await go(page, 'payments'); await page.click('.row:first-child summary'); await page.click('.row:first-child [data-act=receipt]'); await settle(page);
    const card = (await pageText('#rc-card')).join(' ');
    await page.click('#sheet button[type=submit]'); await settle(page);
    const ok = st.businessName === 'Example Lending' && st.businessPhone === '000 000 000' && st.defaultRate === 0.02 && st.partialMonth === 'full' && /^Late: \{name\}/.test(st.tplEnLate) && card.includes('Example Lending · 000 000 000');
    check('v1.1 business name and phone in Settings; saving one form keeps the others', ok, `${JSON.stringify(st)} / ${card.slice(0, 120)}`);
  });
  await attempt('v1.1 monthly backup reminder, and the export carries follow-ups and the monthly report', async () => {
    await go(page, 'home');
    const before = await page.locator('.banner', { hasText: 'Back up' }).count();
    await page.evaluate(async () => { const db = await window.claude.use('db'); await db.doc('loans/ltest').set({ number: 9, borrowerId: 'bexmalis', startDate: '2026-10-01', principal: 100, rate: 0.02, termMonths: null, notes: '', createdAt: '2026-10-27T00:00:00.000Z', updatedAt: '2026-10-27T00:00:00.000Z' }); });
    await settle(page);
    const shown = (await pageText('.banner:has-text("Back up")')).join('');
    await go(page, 'more'); await page.click('.card [data-act=export]'); await settle(page, 600);
    const saved = await page.evaluate(() => (window.__saved || {}).filename || '');
    const sheets = await page.evaluate(async () => { const t = await window.__savedBlob.text(); return ['Loans', 'Payments', 'Borrowers', 'Collateral', 'Follow-ups', 'Monthly report'].filter(n => t.includes(`name="${n}"`)).join(', '); });
    await go(page, 'home');
    const after = await page.locator('.banner', { hasText: 'Back up' }).count();
    const ok = before === 0 && shown.startsWith('Back up your records. You have not exported a backup yet.') && saved === 'kamchey-2026-10-27.xlsx' && sheets === 'Loans, Payments, Borrowers, Collateral, Follow-ups, Monthly report' && after === 0;
    check('v1.1 monthly backup reminder, and the export carries follow-ups and the monthly report', ok, `before ${before}, "${shown}", ${saved}, sheets ${sheets}, after ${after}`);
  });
  await ctx.close();

  await browser.close();
  const failed = results.filter(r => !r.ok);
  console.log(`Checks: ${results.length - failed.length} passed, ${failed.length} failed${failed.length ? ': ' + failed.map(r => r.name).join('; ') : ''}`);
  console.log('Console errors:', errors.length ? errors : 'none');
  if (failed.length) process.exitCode = 1;
})().catch(e => { console.error(e); process.exit(1); });
