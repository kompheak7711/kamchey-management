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
  // NO_WEB_FONTS=1 blocks the Google web fonts, as on a phone or network that can't reach them: the page uses its fallback fonts.
  const noFonts = !!process.env.NO_WEB_FONTS;
  console.log('Web fonts:', noFonts ? 'blocked (NO_WEB_FONTS=1)' : 'loaded when the network allows');
  const newContext = async (o = {}) => { const c = await browser.newContext(o); if (noFonts) await c.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, r => r.abort()); return c; };
  const errors = [];
  async function open(opts = {}, s = seed) {
    const ctx = await newContext({ viewport: opts.viewport || { width: 1200, height: 900 }, colorScheme: opts.dark ? 'dark' : 'light', timezoneId: 'Asia/Phnom_Penh' });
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
  const asksFirst = await page.evaluate(() => document.querySelector('#ask').open);
  console.log('Rule change asks first:', asksFirst ? `${await text(page, '#ask-title')} | ${await text(page, '#ask-body')}` : 'no');
  if (asksFirst) { await page.click('#ask-yes'); await page.waitForTimeout(150); }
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
  // And at 320 px, every page: a small phone, or a 1280 px screen zoomed to 400 % (B-02).
  await page.setViewportSize({ width: 320, height: 640 });
  for (const h of ['home', 'loans', 'titles', 'borrowers', 'payments', 'reports', 'more', 'loan-lex1', 'loan-lex2', 'loan-lex4', 'borrower-bexsophea', 'borrower-bexrithy']) { await page.evaluate(h => { location.hash = h; }, h); await page.waitForTimeout(100); console.log('Phone overflow 320 px', h, await overflow()); }
  await page.setViewportSize({ width: 390, height: 844 });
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
  const ctx2 = await newContext(); const p2 = await ctx2.newPage(); await p2.goto(url); await p2.waitForTimeout(300);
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
  const closeSheet = async p => { await p.click((await p.locator('#sheet .sheet-foot [data-close]').count()) ? '#sheet .sheet-foot [data-close]' : '#sheet .sheet-head [data-close]'); /* the Reminder and Receipt dialogs have no Cancel (B-17) */ await settle(p, 80); if (await p.evaluate(() => document.querySelector('#ask').open)) { await p.click('#ask-yes'); await settle(p, 80); } };
  const focused = p => p.evaluate(() => {
    const a = document.activeElement;
    if (!a || a === document.body) return { body: true };
    const menu = a.localName === 'summary' && a.closest('details');
    const first = menu && menu.querySelector('.menu [data-act]');
    return { tag: a.tagName, text: (a.textContent || a.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 50), act: a.dataset.act || '', key: a.dataset.v || a.dataset.id || a.dataset.loan || '', href: a.getAttribute('href') || '', stale: a.hasAttribute('data-stale'), inView: !!a.closest('#view'), menuOf: first ? first.dataset.id || '' : '', open: !!(a.closest('details') && a.closest('details').open), form: a.form ? a.form.id : '', rowBtn: !!a.closest('.row-btns') };
  });
  const said = f => (f.body ? 'focus fell to <body>' : !f.tag ? 'focus not checked' : `focus on <${f.tag.toLowerCase()}${f.act ? ` data-act=${f.act}` : ''}${f.key ? ` ${f.key}` : ''}${f.href ? ` href=${f.href}` : ''}${f.menuOf ? ` menu of ${f.menuOf}` : ''}> "${f.text}"`);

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
    await page.focus('.list a.row[href="#loan-lex4"]'); // in arrears (L-002 is past maturity with its interest paid: not in arrears, B-05)
    await page.evaluate(() => document.activeElement.setAttribute('data-stale', ''));
    await sync(page, 'borrowers/bexrithy'); await settle(page);
    const f = await focused(page);
    check('A-01 focus stays on the same row when data syncs', f.href === '#loan-lex4' && !f.stale, said(f));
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
    const v = await page.evaluate(() => (document.querySelector('a.age') || { dataset: {} }).dataset.v); // the first tile with loans
    await press(page, 'a.age'); await settle(page);
    const f = await focused(page), filter = await page.evaluate(() => (document.querySelector('[data-act=loan-filter][aria-pressed=true]') || {}).dataset);
    check('A-01 Today view: an aging tile opens Loans with focus on its heading', f.tag === 'H1' && f.text === 'Loans' && filter && filter.v === v && /^late[123]$/.test(v), `${said(f)}, filter ${filter && filter.v}`); // B-26: the tile's own loans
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
  const ringOf = 'const ringOf = el => (el.type === "file" || el.matches(".seg input")) && el.closest("label") ? el.closest("label") : el.matches(".row-cover") ? el.closest(".row") : el;';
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
  // B-18: the ring must not cross a line of text above or below the focused control (text it surrounds, and text beside it
  // on its own line, are fine). Only text that can be seen there counts: in the same open dialog, not covered by something else.
  const ringOverText = p => p.evaluate(ringOf + `(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return '';
    const ringEl = ringOf(el), cs = getComputedStyle(ringEl);
    const w = cs.outlineStyle === 'none' ? 0 : parseFloat(cs.outlineWidth) || 0;
    if (!w) return '';
    const o = parseFloat(cs.outlineOffset) || 0, r = ringEl.getBoundingClientRect();
    const out = { l: r.left - o - w, t: r.top - o - w, r: r.right + o + w, b: r.bottom + o + w }, inn = { l: r.left - o, t: r.top - o, r: r.right + o, b: r.bottom + o };
    const T = 1; // touching by less than a pixel is not crossing
    const name = '<' + el.localName + (el.id ? '#' + el.id : '') + (el.dataset.act ? ' ' + el.dataset.act : '') + '> "' + (ringEl.textContent || el.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 30) + '"';
    const scope = el.closest('dialog[open]') || document.body, walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT), range = document.createRange();
    range.selectNodeContents(ringEl);
    const own = [...range.getClientRects()].filter(x => x.width && x.height);
    const sameLine = t => own.some(x => Math.min(t.bottom, x.bottom) - Math.max(t.top, x.top) > Math.min(t.height, x.height) / 2);
    for (let n; (n = walker.nextNode());) {
      const host = n.parentElement;
      if (!n.data.trim() || !host || ringEl.contains(n) || el.contains(n) || host.closest('dialog:not([open]), .sr-only, details:not([open]) > .menu') || (scope === document.body && host.closest('dialog'))) continue;
      range.selectNodeContents(n);
      for (const t of range.getClientRects()) {
        const ox = Math.min(t.right, out.r) - Math.max(t.left, out.l), oy = Math.min(t.bottom, out.b) - Math.max(t.top, out.t);
        if (ox <= T || oy <= 2 * T) continue; // up to 2 px into the space above or below letters is touching, not crossing
        if (sameLine(t) || (t.left >= inn.l - T && t.right <= inn.r + T && t.top >= inn.t - T && t.bottom <= inn.b + T)) continue;
        const hit = document.elementFromPoint(Math.max(t.left, out.l) + ox / 2, Math.max(t.top, out.t) + oy / 2);
        if (!hit || !(hit === host || host.contains(hit) || hit.contains(host))) continue; // covered there, for example by the sticky header
        return name + ': ring crosses "' + n.data.trim().replace(/\s+/g, ' ').slice(0, 30) + '" by ' + Math.round(Math.min(ox, oy)) + 'px';
      }
    }
    return '';
  })()`);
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
    const cross = new Set(); let walked = 0;
    await attempt(`A-03 no focus ring is cut off at ${vw.width}px`, async () => {
      ({ ctx, page } = await open({ viewport: vw }));
      const cut = new Set(); let stops = 0;
      const note = where => async () => { const c = await ringCut(page) || await ringHidden(page); if (c) cut.add(`${where} ${c}`); const x = await ringOverText(page); if (x) cross.add(`${where} ${x}`); };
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
      walked = stops;
      check(`A-03 no focus ring is cut off at ${vw.width}px`, stops > 200 && !cut.size, `${cut.size} cut off, e.g. ${[...cut].slice(0, 4).join('; ')}`);
      await ctx.close();
    });
    check(`B-18 no focus ring crosses a line of text beside it at ${vw.width}px`, walked > 200 && !cross.size, `${walked} stops walked, ${cross.size} crossing, e.g. ${[...cross].slice(0, 4).join('; ')}`);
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
    const ok = kpis.slice(0, 3).join(' | ') === 'Interest due today $0 Nothing due today | Due in the next 7 days $200 1 loan | Interest overdue $400 1 loan in arrears'
      && aging.join(' | ') === '1–30 days late $0 None | 31–60 days late $400 1 loan | 61+ days late $0 None' && rithy === 'tel:017888999 remind pay';
    check('v1.1 Today view: due today, next 7 days, overdue by days late, and Call, Remind and Record payment on each row', ok, `${kpis.slice(0, 3).join(' | ')} / ${aging.join(' | ')} / ${rithy}`);
  });
  await attempt('v1.1 Reports: 12 months of interest due and collected, chart and table', async () => {
    await go(page, 'reports');
    const r = await page.evaluate(() => ({ bars: document.querySelectorAll('.cols .col').length, rows: document.querySelectorAll('.report-table tbody tr').length, foot: document.querySelector('.report-table tfoot tr').firstElementChild.textContent, oct: document.querySelector('.report-table tbody tr').innerText.replace(/\s+/g, ' ').trim(), kpis: [...document.querySelectorAll('.kpi .kpi-label')].map(x => x.textContent).join(', ') }));
    check('v1.1 Reports: 12 months of interest due and collected, chart and table', r.bars === 12 && r.rows === 12 && r.foot === '12 months' && r.oct === 'October 2026 $390.00 $190.00 — — $18,000.00 1.06%' && r.kpis === 'Interest earned, 12 months, Interest earned, 2026, Collection rate, Average monthly yield', JSON.stringify(r));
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

  // 7. Forms and errors (audit rows A-06, A-07, A-08, A-05). Names, descriptions, roles and "required" are read from
  //    Chrome's own accessibility tree, as a screen reader gets them.
  const axOf = async (p, sel) => {
    const cdp = p.__cdp || (p.__cdp = await p.context().newCDPSession(p));
    const { root } = await cdp.send('DOM.getDocument', { depth: -1 });
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: sel });
    if (!nodeId) return null;
    const { nodes } = await cdp.send('Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false });
    const n = nodes[0], prop = k => { const x = (n.properties || []).find(y => y.name === k); return x ? x.value.value : undefined; };
    return { ignored: !!n.ignored, role: n.role && n.role.value, name: (n.name && n.name.value) || '', description: (n.description && n.description.value) || '', required: prop('required') === true, listsRequired: prop('required') !== undefined, invalid: String(prop('invalid')) };
  };
  const NET = 'Could not reach the server. Check your connection and try again.';
  const failNext = (p, kind) => p.evaluate(kind => { window.__fail = window.__fail || {}; window.__fail[kind] = 1; }, kind);
  // [form, screen, how to open it (none: a form on the page), fields that are required]
  const FORMS = [
    ['New loan', 'loans', async p => { await p.click('.page-head [data-act=new-loan]'); await settle(p); await p.selectOption('#l-borrower', '__new'); }, ['l-borrower', 'l-bname', 'l-start', 'l-amount', 'l-rate']],
    ['Edit loan', 'loan-lex4', async p => { await p.click('.head-actions summary'); await p.click('.head-actions [data-act=edit-loan]'); }, ['l-borrower', 'l-start', 'l-amount', 'l-rate']],
    ['Record payment', 'loan-lex4', p => p.click('.head-actions [data-act=pay]'), ['p-loan', 'p-date']],
    ['Settle loan', 'loan-lex4', p => p.click('.head-actions [data-act=payoff]'), ['p-loan', 'p-date']],
    ['Add collateral', 'loan-lex4', p => p.click('.sec-head [data-act=add-title]'), ['t-loan']],
    ['Edit collateral', 'loan-lex4', async p => { await p.click('details.menu-wrap:has([data-act=edit-title]) > summary'); await p.click('[data-act=edit-title]'); }, ['t-loan']],
    ['Return collateral', 'loan-lex4', p => p.click('[data-act=return-title]'), ['r-date']],
    ['Add borrower', 'borrowers', p => p.click('.page-head [data-act=new-borrower]'), ['b-name']],
    ['Edit borrower', 'borrower-bexsophea', async p => { await p.click('.head-actions summary'); await p.click('.head-actions [data-act=edit-borrower]'); }, ['b-name']], // in the More menu (B-28)
    ['Follow-up', 'loan-lex4', p => p.click('.sec-head [data-act=add-fu]'), ['f-date']],
    ['Reminder', 'loan-lex4', p => p.click('.sec-head [data-act=remind]'), []],
    ['Settings', 'more', null, ['s-rate']],
  ];
  const fieldsIn = (p, root) => p.evaluate(root => [...document.querySelectorAll(`${root} .field > label[for]`)].map(l => {
    const c = document.getElementById(l.htmlFor);
    if (!c || !c.getClientRects().length || c.closest('[hidden]')) return null;
    return { id: c.id, aria: c.getAttribute('aria-required') === 'true' || c.required, label: l.innerText.replace(/\s+/g, ' ').trim(), hint: [...c.closest('.field').querySelectorAll(':scope > .hint:not(.date-echo)')].map(h => h.innerText.trim()).join(' ') };
  }).filter(Boolean), root);
  // Extra notes that are not under a field but tell how to fill it in: [form, control, start of the note]
  const NOTES = [
    ['Settings', '#settings-form fieldset', 'Changes apply to every loan'], ['Settings', '#s-biz', 'Shown at the top of receipts'], ['Settings', '#s-bizphone', 'Shown at the top of receipts'],
    ['Settings', '#s-kmlate', 'Words in braces'], ['Settings', '#s-kmdue', 'Words in braces'], ['Settings', '#s-enlate', 'Words in braces'], ['Settings', '#s-endue', 'Words in braces'],
    ['Follow-up', '#f-pdate', 'Optional. The dashboard flags'], ['Follow-up', '#f-pamt', 'Optional. The dashboard flags'],
  ];
  const TITLE_RULE = { no: 'Enter this or the property location.', loc: 'Enter this or the title number.' };
  ({ ctx, page } = await open());
  const a06 = [], a07 = [];
  await attempt('A-06/A-07 forms', async () => {
    for (const [form, h, how, req] of FORMS) {
      await go(page, h); if (how) { await how(page); await settle(page); }
      const root = how ? '#sheet' : '#view';
      const fields = await fieldsIn(page, root);
      const marked = fields.filter(f => f.label.endsWith('(required)')).map(f => f.id);
      if (marked.join() !== req.join()) a06.push(`${form}: "(required)" on [${marked}] instead of [${req}]`);
      for (const f of fields) {
        const ax = await axOf(page, '#' + f.id);
        const want = req.includes(f.id);
        // Chrome's inspection API lists "required" only for text boxes; for lists and dates, aria-required is what it passes on.
        const heard = ax.listsRequired ? ax.required : f.aria;
        if (heard !== want) a06.push(`${form} ${f.id}: screen readers hear required=${heard}`);
        if (/required/i.test(ax.name)) a06.push(`${form} ${f.id}: name "${ax.name}" says required again`);
        if (f.hint && !ax.description.includes(f.hint)) a07.push(`${form} ${f.id}: hint "${f.hint.slice(0, 30)}" not tied (description "${ax.description.slice(0, 40)}")`);
      }
      for (const [, ctl, note] of NOTES.filter(n => n[0] === form)) { const ax = await axOf(page, ctl); if (!ax || !ax.description.startsWith(note)) a07.push(`${form} ${ctl}: note "${note}" not tied`); }
      const tags = await page.evaluate(() => [...document.querySelectorAll('.req')].map(x => x.textContent.trim()).filter(t => t !== '(required)'));
      if (tags.length) a06.push(`${form}: tag "${tags[0]}" still shown`);
      for (const pre of ['lt', 't']) {
        if (!(await page.locator(`${root} #${pre}-no`).count())) continue;
        for (const k of ['no', 'loc']) {
          const ax = await axOf(page, `#${pre}-${k}`), shown = (fields.find(f => f.id === `${pre}-${k}`) || {}).hint || '';
          if (!shown.includes(TITLE_RULE[k]) || !ax.description.includes(TITLE_RULE[k])) a06.push(`${form} ${pre}-${k}: no hint "${TITLE_RULE[k]}" before Save`);
        }
      }
      if (how) await closeSheet(page);
    }
    // errors stay tied to their field together with its hint
    await go(page, 'loan-lex4'); await page.click('.head-actions [data-act=pay]'); await settle(page);
    await page.fill('#p-prin', '999999'); await press(page, '#sheet button[type=submit]');
    let ax = await axOf(page, '#p-prin');
    if (!(ax.invalid === 'true' && ax.description.startsWith('Principal amount can’t exceed') && ax.description.includes('Repayment of principal only.'))) a07.push(`Record payment error: invalid=${ax.invalid} description "${ax.description}"`);
    await closeSheet(page);
    await go(page, 'more'); await page.fill('#s-rate', 'abc'); await press(page, '#settings-form button[type=submit]');
    ax = await axOf(page, '#s-rate');
    if (!(ax.invalid === 'true' && ax.description.startsWith('Enter the monthly rate') && ax.description.includes('Applies to new loans only'))) a07.push(`Settings rate error: invalid=${ax.invalid} description "${ax.description}"`);
  });
  check('A-06 required fields say “(required)” after the label, screen readers hear “required” once, and the title rule is a hint before Save', !a06.length, a06.slice(0, 6).join('; '));
  check('A-07 every hint and note is tied to its field in every form, Settings, business details, reminder wording and follow-ups included, and errors keep the hint', !a07.length, a07.slice(0, 6).join('; '));
  await attempt('A-08 Save moves focus to the first wrong field, in every form including Settings', async () => {
    const bad = [];
    for (const [form, h, how, prep, want] of [
      ['New loan', 'loans', '.page-head [data-act=new-loan]', null, 'l-borrower'],
      ['Record payment', 'loan-lex4', '.head-actions [data-act=pay]', async p => { await p.fill('#p-int', ''); await p.fill('#p-prin', ''); }, 'p-int'],
      ['Add collateral', 'loan-lex4', '.sec-head [data-act=add-title]', null, 't-no'],
      ['Return collateral', 'loan-lex4', '[data-act=return-title]', p => p.fill('#r-date', ''), 'r-date'],
      ['Follow-up', 'loan-lex4', '.sec-head [data-act=add-fu]', p => p.fill('#f-pamt', '50'), 'f-pdate'],
      ['Settings', 'more', null, p => p.fill('#s-rate', 'abc'), 's-rate'],
    ]) {
      await go(page, h); if (how) { await page.click(how); await settle(page); }
      if (prep) await prep(page);
      await press(page, how ? '#sheet button[type=submit]' : '#settings-form button[type=submit]');
      const f = await page.evaluate(want => { const a = document.activeElement, box = a && a.closest('.field'); return { id: a ? a.id : '', err: box ? (box.querySelector('.field-error') || {}).textContent || '' : '', invalid: a && a.getAttribute('aria-invalid') }; }, want);
      if (!(f.id === want && f.err && f.invalid === 'true')) bad.push(`${form}: focus on "${f.id}", error "${f.err}", invalid ${f.invalid}`);
      if (how) await closeSheet(page);
    }
    check('A-08 Save moves focus to the first wrong field, in every form including Settings', !bad.length, bad.join('; '));
  });
  await ctx.close();

  await attempt('A-08 a save error shows above the Save buttons, in view at 390 px, is read out at once and stays until the next try', async () => {
    ({ ctx, page } = await open({ viewport: { width: 390, height: 844 } }));
    const bad = [];
    const errBox = (p, form) => p.evaluate(form => {
      const f = document.querySelector(form), e = f.querySelector('.form-error'), save = f.querySelector('[type=submit]');
      const r = e.getBoundingClientRect(), b = save.getBoundingClientRect();
      return { text: e.textContent, inBody: !!e.closest('.sheet-body'), aboveSave: r.bottom <= b.top + 1 && b.top - r.bottom < 40, nextIsSave: !!(e.nextElementSibling && e.nextElementSibling.contains(save)), inView: r.top >= 0 && r.bottom <= innerHeight && r.height > 0 };
    }, form);
    // in a sheet
    await go(page, 'loan-lex4'); await page.click('.head-actions [data-act=pay]'); await settle(page); await page.uncheck('#p-receipt');
    const before = await axOf(page, '#sheet .form-error');
    if (!before || before.ignored || before.role !== 'alert') bad.push(`sheet: the empty error line is not in the page for screen readers (${JSON.stringify(before)})`);
    await failNext(page, 'writes'); await press(page, '#sheet button[type=submit]');
    const s1 = await errBox(page, '#sheet form'), a1 = await axOf(page, '#sheet .form-error');
    if (!(s1.text === NET && !s1.inBody && s1.aboveSave && s1.inView && a1.role === 'alert' && !a1.ignored)) bad.push(`sheet: ${JSON.stringify(s1)} ${JSON.stringify(a1)}`);
    // on the Settings page
    await page.keyboard.press('Escape'); await settle(page); if (await page.evaluate(() => document.querySelector('#ask').open)) { await page.click('#ask-yes'); await settle(page); }
    await go(page, 'more');
    const emptyOnes = await page.evaluate(() => document.querySelectorAll('#view .form-error').length);
    for (let i = 1; i <= emptyOnes; i++) { const ax = await axOf(page, `#view form:nth-of-type(${i}) .form-error`); if (!ax || ax.ignored) bad.push(`Settings form ${i}: the empty error line is not in the page for screen readers`); }
    await page.fill('#s-biz', 'Example Lending (test)'); await failNext(page, 'writes'); await press(page, '#biz-form button[type=submit]');
    const s2 = await errBox(page, '#biz-form'), a2 = await axOf(page, '#biz-form .form-error');
    if (!(s2.text === NET && s2.nextIsSave && s2.inView && a2.role === 'alert' && !a2.ignored)) bad.push(`Settings: ${JSON.stringify(s2)} ${JSON.stringify(a2)}`);
    await page.waitForTimeout(3600);
    const s3 = await errBox(page, '#biz-form');
    if (s3.text !== NET) bad.push(`Settings: the error went away by itself ("${s3.text}")`);
    await press(page, '#biz-form button[type=submit]');
    const s4 = await errBox(page, '#biz-form'), t4 = await page.locator('#toast').innerText();
    if (!(s4.text === '' && t4 === 'Details saved')) bad.push(`Settings: after the next try the error is "${s4.text}", toast "${t4}"`);
    check('A-08 a save error shows above the Save buttons, in view at 390 px, is read out at once and stays until the next try', !bad.length, bad.join('; '));
    await ctx.close();
  });

  // A-05: a failed delete, photo upload, Undo return (Mark as held) or Clear sample data.
  ({ ctx, page } = await open());
  const alertNow = async p => ({ ...(await p.evaluate(() => { const d = document.querySelector('#ask'); return { open: d.open, focusIn: d.contains(document.activeElement), title: d.open ? (d.querySelector('#ask-title') || {}).textContent || '' : '', toast: document.querySelector('#toast').textContent }; })), ax: await axOf(p, '#ask') });
  const alertOk = (s, title) => s.open && s.focusIn && s.title === title && s.ax.role === 'alertdialog' && s.ax.name === title && s.ax.description === NET && s.toast === '';
  const closeAlert = async p => { await p.keyboard.press('Enter'); await settle(p); return focused(p); };
  const PNG = { name: 'paper.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64') };
  await attempt('A-05 a failed delete stays until closed, is read out at once, and focus goes back; a delete that works still shows its toast', async () => {
    const bad = [];
    await go(page, 'loan-lex4');
    await menuPress(page, '[data-act=del-pay][data-id=pex23]'); await press(page, '#ask-yes');
    const ok = await page.evaluate(() => ({ open: document.querySelector('#ask').open, toast: document.querySelector('#toast').textContent }));
    if (ok.open || ok.toast !== 'Payment deleted') bad.push(`a delete that works: ${JSON.stringify(ok)}`);
    await page.evaluate(async () => { const db = await window.claude.use('db'); await db.doc('loans/ltest').set({ number: 9, borrowerId: 'bexmalis', startDate: '2026-10-01', principal: 100, rate: 0.02, termMonths: null, notes: '', createdAt: '2026-10-27T00:00:00.000Z', updatedAt: '2026-10-27T00:00:00.000Z' }); await db.doc('borrowers/btest').set({ name: 'Test Borrower (example)', phone: '', notes: '', createdAt: '2026-10-27T00:00:00.000Z', updatedAt: '2026-10-27T00:00:00.000Z' }); });
    await settle(page);
    await go(page, 'loan-lex4'); await page.focus('#ph-tex4'); await page.setInputFiles('#ph-tex4', PNG); await settle(page, 400);
    const cases = [
      ['payment', 'loan-lex4', p => menuPress(p, '[data-act=del-pay][data-id=pex24]'), 'The payment wasn’t deleted', f => f.tag === 'SUMMARY' && f.menuOf === 'pex24'],
      ['follow-up', 'loan-lex4', p => menuPress(p, '[data-act=del-fu][data-id=fex1]'), 'The follow-up wasn’t deleted', f => f.tag === 'SUMMARY' && f.menuOf === 'fex1'],
      ['collateral', 'loan-lex4', p => menuPress(p, '[data-act=del-title][data-id=tex4]'), 'The collateral record wasn’t deleted', f => f.tag === 'SUMMARY' && f.menuOf === 'tex4'],
      ['photo', 'loan-lex4', async p => { await press(p, '.thumb[data-id=tex4]'); await press(p, '#lb-del'); }, 'The photo wasn’t deleted', f => f.act === 'photo' && f.key === 'tex4'],
      ['loan', 'loan-ltest', p => menuPress(p, '[data-act=del-loan][data-id=ltest]'), 'The loan wasn’t deleted', f => f.tag === 'SUMMARY' && f.menuOf === 'ltest'],
      ['borrower', 'borrower-btest', p => menuPress(p, '[data-act=del-borrower][data-id=btest]'), 'The borrower wasn’t deleted', f => f.tag === 'SUMMARY' && f.menuOf === 'btest'],
    ];
    let waited = false;
    for (const [what, h, how, title, back] of cases) {
      await go(page, h); await how(page); await failNext(page, 'writes'); await press(page, '#ask-yes'); await settle(page);
      const s = await alertNow(page);
      if (!alertOk(s, title)) { bad.push(`${what}: ${JSON.stringify({ ...s, ax: s.ax && { role: s.ax.role, name: s.ax.name, description: s.ax.description } })}`); if (s.open) await page.keyboard.press('Escape'); await settle(page); continue; }
      if (!waited) { waited = true; await page.waitForTimeout(3600); if (!(await alertNow(page)).open) bad.push(`${what}: the message closed by itself`); }
      const f = await closeAlert(page);
      if (!back(f)) bad.push(`${what}: after closing, ${said(f)}`);
    }
    check('A-05 a failed delete stays until closed, is read out at once, and focus goes back; a delete that works still shows its toast', !bad.length, bad.join('; '));
  });
  await attempt('A-05 a failed photo upload stays until closed, is read out at once, and focus goes back', async () => {
    await go(page, 'loan-lex4'); await page.focus('#ph-tex4'); await failNext(page, 'uploads'); await page.setInputFiles('#ph-tex4', PNG); await settle(page, 400);
    const s = await alertNow(page), ok = alertOk(s, 'The photo wasn’t added');
    const f = ok ? await closeAlert(page) : {};
    check('A-05 a failed photo upload stays until closed, is read out at once, and focus goes back', ok && f.tag === 'INPUT' && (await page.evaluate(() => document.activeElement.id)) === 'ph-tex4', `${JSON.stringify({ ...s, ax: s.ax && s.ax.role })}, ${said(f)}`);
  });
  await attempt('A-05 a failed Undo return (Mark as held) stays until closed, is read out at once, and focus goes back', async () => {
    await go(page, 'loan-lex1'); await page.click('[data-act=return-title][data-id=tex1]'); await settle(page); await page.click('#sheet button[type=submit]'); await settle(page);
    await press(page, '[data-act=unreturn-title][data-id=tex1]'); await failNext(page, 'writes'); await press(page, '#ask-yes'); await settle(page);
    const s = await alertNow(page), ok = alertOk(s, 'The return wasn’t undone');
    const f = ok ? await closeAlert(page) : {};
    check('A-05 a failed Undo return (Mark as held) stays until closed, is read out at once, and focus goes back', ok && f.act === 'unreturn-title' && f.key === 'tex1', `${JSON.stringify({ ...s, ax: s.ax && s.ax.role })}, ${said(f)}`);
  });
  await attempt('A-05 a failed Clear sample data stays until closed, is read out at once, and focus goes back', async () => {
    await go(page, 'more'); await press(page, '[data-act=remove-examples]'); await failNext(page, 'writes'); await press(page, '#ask-yes'); await settle(page, 300);
    const s = await alertNow(page), ok = alertOk(s, 'The sample data wasn’t cleared');
    const f = ok ? await closeAlert(page) : {};
    check('A-05 a failed Clear sample data stays until closed, is read out at once, and focus goes back', ok && f.act === 'remove-examples', `${JSON.stringify({ ...s, ax: s.ax && s.ax.role })}, ${said(f)}`);
  });
  await ctx.close();

  // A data sync while someone types in a form on the page: what they changed and haven't saved survives the redraw,
  // with the cursor and focus; fields they haven't touched take the synced values.
  await attempt('Settings: text typed but not saved survives a data sync, with cursor and focus; untouched fields take the synced values', async () => {
    ({ ctx, page } = await open());
    await go(page, 'more');
    await page.check('#s-days');
    await page.fill('#s-enlate', 'Late note typed here (test)');
    await page.fill('#s-biz', 'Typed but not saved');
    await page.evaluate(() => { const b = document.getElementById('s-biz'); b.setSelectionRange(5, 5); b.setAttribute('data-old', ''); });
    await page.evaluate(async () => { const db = await window.claude.use('db'); await db.doc('settings/main').set({ defaultRate: 0.03, partialMonth: 'full', businessName: 'Synced name', businessPhone: '000 111 222', reminderLang: 'km', tplKmLate: '', tplKmDue: '', tplEnLate: '', tplEnDue: '', lastExportAt: '', updatedAt: '2026-10-27T13:00:00.000Z' }); });
    await settle(page, 250);
    const r = await page.evaluate(() => { const a = document.activeElement; return { biz: document.getElementById('s-biz').value, focus: a.id, caret: a.selectionStart, phone: document.getElementById('s-bizphone').value, rate: document.getElementById('s-rate').value, days: document.getElementById('s-days').checked, late: document.getElementById('s-enlate').value, redrawn: !document.getElementById('s-biz').hasAttribute('data-old') }; });
    const ok = r.redrawn && r.biz === 'Typed but not saved' && r.focus === 's-biz' && r.caret === 5 && r.days && r.late === 'Late note typed here (test)' && r.phone === '000 111 222' && r.rate === '3';
    check('Settings: text typed but not saved survives a data sync, with cursor and focus; untouched fields take the synced values', ok, JSON.stringify(r));
    await ctx.close();
  });

  // 8. Safety, phone use, one look (audit rows A-10, A-12, A-13, A-14, A-15, A-11, A-16).
  // A-10: a data list that never arrives ends in a clear message with Retry, after about 20 seconds.
  await attempt('A-10 if a data list never arrives, a clear message with Retry replaces “Loading your records…” after about 20 seconds', async () => {
    const c = await newContext({ viewport: { width: 390, height: 844 }, timezoneId: 'Asia/Phnom_Penh' });
    await c.addInitScript({ path: path.join(__dirname, 'mock.js') });
    await c.addInitScript(`window.__mockInit(${JSON.stringify(seed)}); window.__hold = ['payments'];`);
    const p = await c.newPage();
    p.on('console', m => { if (m.type() === 'error' && !/fonts\.g|ERR_|net::|Failed to load resource/.test(m.text())) errors.push(m.text()); });
    p.on('pageerror', e => errors.push('pageerror: ' + e.message));
    await p.goto(url); await p.waitForTimeout(3000);
    const state = () => p.evaluate(() => { const r = document.querySelector('#view [data-act=retry]'); return { text: document.querySelector('#view').innerText.replace(/\s+/g, ' ').trim(), retry: !!r, alert: !!(r && r.closest('[role=alert]')) }; });
    const early = await state();
    await p.waitForTimeout(18500);
    const late = await state();
    let after = null;
    if (late.retry) {
      await p.evaluate(() => { window.__hold = []; });
      await p.focus('#view [data-act=retry]'); await p.keyboard.press('Enter'); await p.waitForTimeout(500);
      after = await p.evaluate(() => ({ ready: !!document.querySelector('#view [aria-label=Today]'), title: document.title }));
    }
    const ok = early.text.includes('Loading your records') && !early.retry && late.retry && late.alert && !late.text.includes('Loading your records') && after && after.ready;
    check('A-10 if a data list never arrives, a clear message with Retry replaces “Loading your records…” after about 20 seconds', ok, JSON.stringify({ early: early.text.slice(0, 60), late, after }));
    await c.close();
  });

  ({ ctx, page } = await open());
  // A-12: changing the partial-month rule asks first, with the number of active and settled loans whose interest changes.
  await attempt('A-12 saving a new partial-month rule asks first, with how many active and settled loans change; Cancel changes nothing', async () => {
    await go(page, 'more');
    // The same counting the app should do, with the app's own engine: a loan changes if its months so far, its next
    // interest or its payoff today differ between the two rules.
    const want = await page.evaluate(() => {
      const st = [...window.__store.entries()], asOf = '2026-10-27';
      const loans = st.filter(([k]) => k.startsWith('loans/')).map(([k, v]) => ({ ...v, id: k.slice(6) }));
      const pays = st.filter(([k]) => k.startsWith('payments/')).map(([, v]) => v);
      const sig = (l, rule) => { const ps = pays.filter(x => x.loanId === l.id), c = Engine.computeLoan(l, ps, asOf, rule), q = c.closed ? null : Engine.payoffQuote(l, ps, asOf, rule); return JSON.stringify([c.periods.map(x => x.interest), c.next && c.next.interest, q && q.total]); };
      let open = 0, closed = 0;
      for (const l of loans) { const c = Engine.computeLoan(l, pays.filter(x => x.loanId === l.id), asOf, 'full'); if (!c.valid || sig(l, 'full') === sig(l, 'days')) continue; if (c.closed) closed++; else open++; }
      return { open, closed };
    });
    const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
    const writes = () => page.evaluate(() => window.__writes.filter(w => w[1] === 'settings/main').length);
    const w0 = await writes();
    await page.check('#s-days'); await press(page, '#settings-form button[type=submit]');
    const asked = await page.evaluate(() => ({ open: document.querySelector('#ask').open, title: (document.querySelector('#ask-title') || {}).textContent, body: (document.querySelector('#ask-body') || {}).textContent }));
    if (asked.open) { await press(page, '#ask-no'); }
    const w1 = await writes(), focusAfter = await page.evaluate(() => document.activeElement.closest('form') && document.activeElement.closest('form').id);
    await page.check('#s-days'); // after Cancel the form shows the rule in force again (B-15)
    await press(page, '#settings-form button[type=submit]');
    if (await page.evaluate(() => document.querySelector('#ask').open)) await press(page, '#ask-yes');
    const saved = await page.evaluate(() => (window.__store.get('settings/main') || {}).partialMonth);
    await page.fill('#s-rate', '3'); await press(page, '#settings-form button[type=submit]');
    const rateOnly = await page.evaluate(() => ({ asked: document.querySelector('#ask').open, rate: (window.__store.get('settings/main') || {}).defaultRate }));
    const wantBody = `${plural(want.open, 'active loan')} and ${plural(want.closed, 'settled loan')}`;
    const ok = asked.open && asked.title === 'Change the partial-month rule?' && (asked.body || '').includes(wantBody) && w1 === w0 && focusAfter === 'settings-form' && saved === 'days' && !rateOnly.asked && rateOnly.rate === 0.03;
    check('A-12 saving a new partial-month rule asks first, with how many active and settled loans change; Cancel changes nothing', ok, JSON.stringify({ want, asked, cancelWrites: w1 - w0, focusAfter, saved, rateOnly }));
    if (await page.evaluate(() => document.querySelector('#ask').open)) await page.keyboard.press('Escape');
  });
  await ctx.close();

  // A-13: every phone number on screen is a tel: link to that number (the SMS button already is an sms: link).
  ({ ctx, page } = await open());
  await attempt('A-13 every phone number shown is a tel: link, and the Call buttons stay', async () => {
    const loose = [];
    const scan = where => page.evaluate(where => {
      const out = [], tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT), re = /\b0\d{2} \d{3} \d{3}\b/;
      for (let n = tw.nextNode(); n; n = tw.nextNode()) {
        const m = n.textContent.match(re); if (!m) continue;
        const el = n.parentElement;
        if (!el.getClientRects().length || el.closest('option, select, textarea, script, style, dialog:not([open])') || (document.querySelector('dialog[open]') && !el.closest('dialog[open]'))) continue;
        const a = el.closest('a[href]'), href = a ? a.getAttribute('href') : '';
        const ok = href.startsWith('sms:') || (href.startsWith('tel:') && href.replace(/\D/g, '') === m[0].replace(/\D/g, ''));
        if (!ok) out.push(`${where}: "${m[0]}" in <${el.localName}.${el.className}>`);
      }
      return out;
    }, where);
    for (const h of ['home', 'loan-lex4', 'loan-lex2', 'borrowers', 'borrower-bexsophea', 'borrower-bexrithy']) { await go(page, h); loose.push(...await scan('#' + h)); }
    for (const [what, sel] of [['reminder', '.sec-head [data-act=remind]'], ['follow-up form', '.sec-head [data-act=add-fu]']]) { await go(page, 'loan-lex4'); await page.click(sel); await settle(page); loose.push(...await scan(what)); await closeSheet(page); }
    await go(page, 'home');
    const calls = await page.locator('.row-btns a[href^="tel:"]', { hasText: 'Call' }).count();
    await go(page, 'borrowers');
    const rowStill = await page.evaluate(() => { const row = [...document.querySelectorAll('#view .list .row')].find(r => r.textContent.includes('Rithy Sok')); const tel = row.querySelector('a[href^="tel:"]'); if (!tel) return { telOnTop: false, phoneLink: 'none' }; const b = tel.getBoundingClientRect(); const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return { telOnTop: hit === tel || tel.contains(hit) }; });
    const side = await page.locator('#view .list .row:has-text("Rithy Sok") .row-side').boundingBox();
    await page.mouse.click(side.x + side.width / 2, side.y + side.height / 2); await settle(page);
    const opened = await page.evaluate(() => location.hash);
    check('A-13 every phone number shown is a tel: link, and the Call buttons stay', !loose.length && calls >= 3 && rowStill.telOnTop && opened === '#borrower-bexrithy', `${loose.length} not links, e.g. ${loose.slice(0, 4).join('; ')}; Call buttons ${calls}; list ${JSON.stringify(rowStill)} → ${opened}`);
  });
  await ctx.close();

  // A-14: at phone width every control is at least 44 px high (links inside a sentence, and phone numbers in a line of text, may stay).
  ({ ctx, page } = await open({ viewport: { width: 390, height: 844 } }));
  await attempt('A-14 at 390 px every control is at least 44 px high', async () => {
    const small = new Set();
    const scan = where => page.evaluate(where => {
      const exempt = el => el.closest('.calm, .notice, .hint, .lede, .rules, .steps, .empty-hero p, .row.stubbed .row-sub, .row-linked .row-sub');
      const target = el => (/^(radio|checkbox|file)$/.test(el.type) || el.matches('.seg input')) ? el.closest('label') || el : el;
      // The height a finger can hit: the box, or an empty layer of the control that reaches beyond it (B-18 moved some there).
      const tapHeight = t => { const r = t.getBoundingClientRect(); let h = r.height; for (const pe of ['::before', '::after']) { const ps = getComputedStyle(t, pe); if (ps.content !== 'none' && ps.position === 'absolute' && getComputedStyle(t).position !== 'static') h = Math.max(h, r.height - (parseFloat(ps.top) || 0) - (parseFloat(ps.bottom) || 0)); } return h; };
      const root = document.querySelector('dialog[open]') || document;
      return [...root.querySelectorAll('a[href], button, summary, select, input, textarea')]
        .filter(el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden' && !el.closest('dialog:not([open]), details:not([open]) > .menu') && !(el.localName === 'a' && exempt(el)))
        .map(el => { const t = target(el); return { h: Math.round(tapHeight(t) * 10) / 10, k: `<${t.localName}${t.className ? '.' + String(t.className).split(' ')[0] : ''}> "${(t.textContent || t.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 24)}"` }; })
        .filter(x => x.h < 43.5).map(x => `${where} ${x.k} ${x.h}px`);
    }, where);
    for (const h of ['home', 'loans', 'loan-lex4', 'loan-lex2', 'titles', 'borrowers', 'borrower-bexsophea', 'payments', 'reports', 'more']) { await go(page, h); (await scan('#' + h)).forEach(x => small.add(x)); }
    await go(page, 'home'); await page.click('.top summary'); await settle(page, 80); (await scan('header menu')).forEach(x => small.add(x)); await page.keyboard.press('Escape');
    for (const [what, h, sel] of [['new loan', 'loans', '.page-head [data-act=new-loan]'], ['reminder', 'loan-lex4', '.sec-head [data-act=remind]'], ['follow-up', 'loan-lex4', '.sec-head [data-act=add-fu]'], ['record payment', 'loan-lex4', '.head-actions [data-act=pay]']]) { await go(page, h); await page.click(sel); await settle(page); (await scan(what)).forEach(x => small.add(x)); await closeSheet(page); }
    check('A-14 at 390 px every control is at least 44 px high', !small.size, `${small.size} smaller, e.g. ${[...small].slice(0, 6).join('; ')}`);
  });
  await ctx.close();

  // A-15: a table that scrolls sideways can be reached and scrolled with the keyboard, and is named; both tables have a caption.
  await attempt('A-15 the schedule and Reports tables have captions; a table box that scrolls sideways takes focus and has a name', async () => {
    const bad = [];
    for (const width of [390, 600, 1280]) {
      ({ ctx, page } = await open({ viewport: { width, height: 900 } }));
      for (const [h, sel] of [['loan-lex2', 'table.sched'], ['reports', 'table.report-table']]) {
        await go(page, h);
        const t = await page.evaluate(sel => { const tb = document.querySelector(sel), w = tb.closest('.table-wrap'); return { caption: (tb.querySelector('caption') || {}).textContent || '', scrolls: w.scrollWidth > w.clientWidth + 1, tab: w.getAttribute('tabindex') }; }, sel);
        if (!t.caption) bad.push(`${width}px ${h}: no caption`);
        const tax = await axOf(page, sel);
        if (!tax || !tax.name) bad.push(`${width}px ${h}: the table has no name`);
        if (t.scrolls) {
          const wax = await axOf(page, `.table-wrap:has(> ${sel})`);
          if (t.tab !== '0' || !wax || wax.role !== 'region' || !wax.name) { bad.push(`${width}px ${h}: scrolls sideways but tabindex=${t.tab}, role ${wax && wax.role}, name "${wax && wax.name}"`); continue; }
          await page.focus(`.table-wrap:has(> ${sel})`); await page.keyboard.press('ArrowRight'); await settle(page, 100);
          const moved = await page.evaluate(sel => document.querySelector(sel).closest('.table-wrap').scrollLeft > 0, sel);
          if (!moved) bad.push(`${width}px ${h}: arrow keys don't scroll it`);
        } else if (t.tab !== null) bad.push(`${width}px ${h}: doesn't scroll but is a tab stop`);
      }
      await ctx.close();
    }
    check('A-15 the schedule and Reports tables have captions; a table box that scrolls sideways takes focus and has a name', !bad.length, bad.join('; '));
  });

  // A-11: one main button per screen (header included) and per dialog; no button removed.
  await attempt('A-11 one main button per screen and per dialog, header buttons secondary, no button removed', async () => {
    const bad = [];
    const mains = (p, root) => p.evaluate(root => [...document.querySelectorAll(root)].flatMap(r => [...r.querySelectorAll('.btn.primary, .btn.danger-fill')]).filter(b => b.getClientRects().length && !b.closest('dialog:not([open]), details:not([open]) > .menu')).map(b => (b.textContent || b.getAttribute('aria-label') || '').trim()), root);
    for (const vw of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
      ({ ctx, page } = await open({ viewport: vw }));
      const hdr = await mains(page, '.top');
      if (hdr.length) bad.push(`${vw.width}px header main buttons: ${hdr.join(', ')}`);
      for (const h of ['home', 'loans', 'loan-lex4', 'loan-lex1', 'titles', 'borrowers', 'borrower-bexsophea', 'payments', 'reports', 'more']) {
        await go(page, h); const m = await mains(page, '.top, #view');
        if (m.length > 1) bad.push(`${vw.width}px #${h}: ${m.join(', ')}`);
      }
      for (const [what, h, sel, keep] of [['reminder', 'loan-lex4', '.sec-head [data-act=remind]', ['Copy message', 'Share to Telegram', 'Done']], ['receipt', 'payments', null, ['Save as image', 'Copy text', 'Share to Telegram', 'Done']] /* no Cancel in these two (B-17); add dialogs save under the opener's name (A-34) */, ['record payment', 'loan-lex4', '.head-actions [data-act=pay]', ['Cancel', 'Record payment']], ['follow-up', 'loan-lex4', '.sec-head [data-act=add-fu]', ['Cancel', 'Add follow-up']]]) {
        await go(page, h);
        if (sel) await page.click(sel); else { await page.click('.row:first-child summary'); await page.click('.row:first-child [data-act=receipt]'); }
        await settle(page);
        const m = await mains(page, '#sheet');
        const labels = await page.evaluate(() => [...document.querySelectorAll('#sheet .btn')].map(b => b.textContent.trim()));
        if (m.length !== 1) bad.push(`${vw.width}px ${what}: ${m.length} main buttons (${m.join(', ')})`);
        const missing = keep.filter(k => !labels.includes(k)); if (missing.length) bad.push(`${vw.width}px ${what}: missing ${missing.join(', ')}`);
        await closeSheet(page);
      }
      await ctx.close();
    }
    check('A-11 one main button per screen and per dialog, header buttons secondary, no button removed', !bad.length, bad.slice(0, 6).join('; '));
  });

  // A-16: Held is grey, Ready to return blue, and green is only for paid and up to date.
  await attempt('A-16 “Held” is grey, “Ready to return” blue, and green only means paid or up to date', async () => {
    ({ ctx, page } = await open());
    const seen = new Map();
    const collect = () => page.evaluate(() => [...document.querySelectorAll('#view .chip')].map(c => [c.textContent.trim().replace(/\d[\d,]*/g, 'N'), c.className.replace('chip', '').trim() || 'grey']));
    for (const h of ['home', 'loans', 'loan-lex1', 'loan-lex2', 'loan-lex3', 'loan-lex4', 'titles', 'borrowers', 'payments']) {
      await go(page, h);
      if (h === 'loans' || h === 'titles') { await page.click(`[data-act=${h === 'loans' ? 'loan' : 'title'}-filter][data-v=all]`); await settle(page, 80); }
      for (const [t, tone] of await collect()) (seen.get(t) || seen.set(t, new Set()).get(t)).add(tone);
    }
    const GREEN = /^(Paid|Prepaid|Current|Promise kept)$/;
    const bad = [];
    for (const [t, tones] of seen) {
      if (t === 'Held' && ![...tones].every(x => x === 'grey')) bad.push(`Held is ${[...tones]}`);
      if (t === 'Ready to return' && ![...tones].every(x => x === 'accent')) bad.push(`Ready to return is ${[...tones]}`);
      if (tones.has('good') && !GREEN.test(t)) bad.push(`"${t}" is green`);
    }
    if (!seen.has('Held') || !seen.has('Ready to return')) bad.push('Held or Ready to return not seen');
    check('A-16 “Held” is grey, “Ready to return” blue, and green only means paid or up to date', !bad.length, `${bad.join('; ')} | chips: ${[...seen].map(([t, v]) => `${t}=${[...v]}`).join(', ')}`);
    await ctx.close();
  });

  // 9. Messages that reach the user (audit 2 rows B-01, B-14, A-24, B-30, A-26, B-20, B-22, A-25, and the business name example).
  // B-18 (a focus ring crossing the line below) is checked in the A-03 walk above.
  // The clipboard as the page sees it: copying works, or it fails (then the page's fallback fails too).
  const clip = (p, ok) => p.evaluate(ok => {
    navigator.clipboard.writeText = () => (ok ? Promise.resolve() : Promise.reject(new Error('ERR_TEST no clipboard')));
    document.execCommand = () => ok;
  }, ok);
  // The toast as seen and heard: on screen it shows its own background colour (not dimmed by a backdrop, not under a
  // dialog), and screen readers can reach it as a status message (nothing outside an open dialog can be reached).
  const toastSeen = async p => {
    const g = await p.evaluate(() => {
      const t = document.getElementById('toast'), r = t.getBoundingClientRect(), cs = getComputedStyle(t);
      return { text: t.textContent, x: Math.floor(r.left + 4), y: Math.floor(r.top + r.height / 2), w: r.width, h: r.height, bg: (cs.backgroundColor.match(/[\d.]+/g) || []).slice(0, 3).map(Number), vw: innerWidth, vh: innerHeight, dialog: !!document.querySelector('dialog[open]') };
    });
    let pixel = null;
    if (g.w > 8 && g.h > 8 && g.x >= 0 && g.y >= 0 && g.x < g.vw && g.y < g.vh) pixel = readPng(await p.screenshot({ clip: { x: g.x, y: g.y, width: 1, height: 1 } })).px(0, 0);
    const ax = await axOf(p, '#toast');
    const onTop = !!pixel && Math.abs(pixel[0] - g.bg[0]) + Math.abs(pixel[1] - g.bg[1]) + Math.abs(pixel[2] - g.bg[2]) <= 24;
    return { text: g.text, dialog: g.dialog, onTop, heard: !!ax && !ax.ignored && ax.role === 'status', pixel: pixel && pixel.join(','), bg: g.bg.join(',') };
  };
  await attempt('B-01 a toast shows above an open dialog, not dimmed, and is read out (390 and 1280 px)', async () => {
    const bad = [];
    for (const vw of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
      ({ ctx, page } = await open({ viewport: vw }));
      const openReceipt = async () => { await go(page, 'payments'); await page.click('.row:first-child summary'); await page.click('.row:first-child [data-act=receipt]'); await settle(page); };
      const cases = [
        ['reminder, Copy message', async () => { await go(page, 'loan-lex4'); await page.click('.sec-head [data-act=remind][data-loan=lex4]'); await settle(page); await clip(page, true); await page.click('#m-copy'); }, /^Message copied/],
        ['reminder, copying fails', async () => { await clip(page, false); await page.click('#m-copy'); }, /^Couldn’t copy\. /],
        ['receipt, Copy text', async () => { await closeSheet(page); await openReceipt(); await clip(page, true); await page.click('#rc-copy'); }, /^Receipt copied/],
        ['receipt, copying fails', async () => { await clip(page, false); await page.click('#rc-copy'); }, /^Couldn’t copy the receipt/],
        ['a payment, then its receipt', async () => { await closeSheet(page); await go(page, 'loan-lex4'); await page.click('.head-actions [data-act=pay]'); await settle(page); await page.fill('#p-int', '10'); await page.fill('#p-prin', ''); await page.click('#sheet button[type=submit]'); }, /^(Payment recorded|Loan settled)/],
      ];
      for (const [what, run, want] of cases) {
        await run(); await settle(page, 300);
        const s = await toastSeen(page);
        if (!want.test(s.text) || !s.dialog || !s.onTop || !s.heard) bad.push(`${vw.width}px ${what}: ${JSON.stringify(s)}`);
      }
      await ctx.close();
    }
    check('B-01 a toast shows above an open dialog, not dimmed, and is read out (390 and 1280 px)', !bad.length, bad.join('; '));
  });

  await attempt('B-14 and A-24 every question’s text describes its dialog, so screen readers hear the facts with the title', async () => {
    ({ ctx, page } = await open());
    const bad = [], norm = s => String(s || '').replace(/\s+/g, ' ').trim();
    const cases = [
      ['delete a payment', async () => { await go(page, 'loan-lex4'); await menuPress(page, '[data-act=del-pay][data-id=pex24]'); }],
      ['delete a follow-up', async () => { await go(page, 'loan-lex4'); await menuPress(page, '[data-act=del-fu][data-id=fex1]'); }],
      ['delete collateral', async () => { await go(page, 'loan-lex4'); await menuPress(page, '[data-act=del-title][data-id=tex4]'); }],
      ['a loan that can’t be deleted', async () => { await go(page, 'loan-lex4'); await menuPress(page, '[data-act=del-loan][data-id=lex4]'); }],
      ['a borrower who can’t be deleted', async () => { await go(page, 'borrower-bexsophea'); await menuPress(page, '[data-act=del-borrower][data-id=bexsophea]'); }],
      ['clear sample data', async () => { await go(page, 'more'); await press(page, '[data-act=remove-examples]'); }],
      ['the partial-month rule', async () => { await go(page, 'more'); await page.check('#s-days'); await press(page, '#settings-form button[type=submit]'); }],
      ['discard changes', async () => { await go(page, 'borrowers'); await page.click('.page-head [data-act=new-borrower]'); await settle(page); await page.fill('#b-name', 'Typed (test)'); await page.click('#sheet .sheet-foot [data-close]'); await settle(page); }],
    ];
    for (const [what, how] of cases) {
      await how(page);
      const st = await page.evaluate(() => { const d = document.querySelector('#ask'); return { open: d.open, body: d.open ? (d.querySelector('#ask-body') || {}).textContent : '' }; });
      const ax = await axOf(page, '#ask');
      if (!st.open || !norm(st.body) || norm(ax && ax.description) !== norm(st.body)) bad.push(`${what}: ${JSON.stringify({ open: st.open, body: norm(st.body).slice(0, 50), heard: ax && norm(ax.description).slice(0, 50) })}`);
      else if (what === 'the partial-month rule' && !/\d+ active loans?.*\d+ settled loans?/.test(ax.description)) bad.push(`the partial-month rule: the number of loans that change isn’t heard: "${ax.description}"`);
      await page.keyboard.press('Escape'); await settle(page);
      if (what === 'discard changes') { await page.evaluate(() => { const s = document.querySelector('#sheet'); if (s.open) s.close(); }); await settle(page); }
    }
    check('B-14 and A-24 every question’s text describes its dialog, so screen readers hear the facts with the title', !bad.length, bad.join('; '));
    await ctx.close();
  });

  await attempt('B-30 “Loading your records…” is a status message, in the page as sent and while records load', async () => {
    const c = await newContext({ javaScriptEnabled: false }); const p = await c.newPage(); await p.goto(url);
    const sent = await axOf(p, '#view .calm'); await c.close();
    const c2 = await newContext({ timezoneId: 'Asia/Phnom_Penh' });
    await c2.addInitScript({ path: path.join(__dirname, 'mock.js') });
    await c2.addInitScript(`window.__mockInit(${JSON.stringify(seed)}); window.__hold = ['payments'];`);
    const p2 = await c2.newPage(); p2.on('pageerror', e => errors.push('pageerror: ' + e.message));
    await p2.goto(url); await p2.waitForTimeout(500);
    const loading = await axOf(p2, '#view .calm'), text = await p2.evaluate(() => (document.querySelector('#view .calm') || {}).textContent);
    await c2.close();
    check('B-30 “Loading your records…” is a status message, in the page as sent and while records load', sent && sent.role === 'status' && loading && loading.role === 'status' && text === 'Loading your records…', JSON.stringify({ sent: sent && sent.role, loading: loading && loading.role, text }));
  });

  await attempt('A-26 “Connection lost”, “This page lost access…” and “This page couldn’t be displayed” each have a Reload button that reloads the page', async () => {
    ({ ctx, page } = await open());
    const bad = [];
    const reloads = async (what, sel) => {
      await page.evaluate(() => { window.__before = 1; });
      await Promise.all([page.waitForEvent('load'), page.click(sel)]);
      await page.waitForFunction(() => !document.querySelector('#view').textContent.includes('Loading your records'), null, { timeout: 5000 }); await settle(page);
      if (await page.evaluate(() => window.__before === 1)) bad.push(`${what}: the page did not reload`);
    };
    const notice = () => page.evaluate(() => { const n = document.querySelector('#view .notice'); return n && { text: n.textContent.trim(), alert: n.getAttribute('role') === 'alert', reload: !!n.querySelector('button[data-act=reload]') }; });
    // Each case on its own: one that fails is noted, and the page is loaded again for the next.
    const step = async (what, fn) => {
      try { const why = await fn(); if (why) bad.push(`${what}: ${why}`); else return; } catch (e) { bad.push(`${what}: ${String(e.message).split('\n')[0]}`); }
      await page.reload(); await page.waitForFunction(() => !document.querySelector('#view').textContent.includes('Loading your records'), null, { timeout: 5000 }); await settle(page);
    };
    for (const [what, code, want] of [['connection lost', 'unavailable', /^Connection lost\. Reload/], ['lost access', 'revoked', /^This page lost access to the ledger\. Reload/]]) {
      await step(what, async () => {
        await page.evaluate(code => window.__breakDb(code), code); await settle(page);
        const n = await notice();
        if (!n || !want.test(n.text) || !n.reload || !n.alert) return JSON.stringify(n);
        await reloads(what, '#view .notice [data-act=reload]');
      });
    }
    await step('couldn’t be displayed', async () => {
      await page.evaluate(() => { String.prototype.localeCompare = () => { throw new Error('ERR_TEST a screen fails to draw'); }; });
      await go(page, 'borrowers');
      const n = await notice();
      if (!n || !/^This page couldn’t be displayed\. Reload/.test(n.text) || !n.reload || !n.alert) return JSON.stringify(n);
      await reloads('couldn’t be displayed', '#view .notice [data-act=reload]');
    });
    // A change that fails because the page lost access says the same words: a delete's message, a form on the page, a form in a dialog.
    const revoked = () => page.evaluate(() => { window.__fail = { writes: 1, code: 'revoked' }; });
    await step('a failed delete', async () => {
      await go(page, 'loan-lex4'); await menuPress(page, '[data-act=del-pay][data-id=pex24]'); await revoked(); await press(page, '#ask-yes'); await settle(page);
      const a = await page.evaluate(() => { const d = document.querySelector('#ask'); return { open: d.open, body: d.open ? d.querySelector('#ask-body').textContent : '', yes: d.open ? d.querySelector('#ask-yes').textContent : '' }; });
      if (!a.open || !/lost access/.test(a.body) || a.yes !== 'Reload') return JSON.stringify(a);
      await reloads('a failed delete', '#ask-yes');
    });
    await step('a failed Settings save', async () => {
      await go(page, 'more'); await page.fill('#s-biz', 'Example Lending (test)'); await revoked(); await press(page, '#biz-form button[type=submit]'); await settle(page);
      const line = await page.evaluate(() => { const l = document.querySelector('#biz-form .form-error'); return { text: l.textContent, reload: !!l.querySelector('[data-act=reload]') }; });
      if (!/lost access/.test(line.text) || !line.reload) return JSON.stringify(line);
      await reloads('a failed Settings save', '#biz-form .form-error [data-act=reload]');
    });
    await step('a failed save in a dialog', async () => {
      await go(page, 'loan-lex4'); await page.click('[data-act=add-fu][data-loan=lex4]'); await settle(page); await page.fill('#f-note', 'Visited, no one home (test)');
      await revoked(); await page.click('#sheet button[type=submit]'); await settle(page);
      const fl = await page.evaluate(() => { const l = document.querySelector('#sheet .form-error'); return { text: l.textContent, reload: !!l.querySelector('[data-act=reload]') }; });
      if (!/lost access/.test(fl.text) || !fl.reload) return JSON.stringify(fl);
      await reloads('a failed save in a dialog', '#sheet .form-error [data-act=reload]');
    });
    check('A-26 “Connection lost”, “This page lost access…” and “This page couldn’t be displayed” each have a Reload button that reloads the page', !bad.length, bad.join('; '));
    await ctx.close();
  });

  await attempt('B-20 if “Reminder sent” can’t be saved, the reminder says so above its buttons; Copy still copies, and the next try saves it', async () => {
    ({ ctx, page } = await open({ viewport: { width: 390, height: 844 } }));
    await go(page, 'loan-lex4'); await page.click('.sec-head [data-act=remind][data-loan=lex4]'); await settle(page);
    const count = () => page.evaluate(() => [...window.__store.values()].filter(v => v.kind === 'reminder' && v.loanId === 'lex4').length);
    const line = () => page.evaluate(() => { const l = document.querySelector('#sheet .form-error'), r = l.getBoundingClientRect(); return { text: l.textContent, alert: l.getAttribute('role') === 'alert', inView: r.height > 0 && r.top >= 0 && r.bottom <= innerHeight, toast: document.getElementById('toast').textContent }; });
    const n0 = await count();
    await clip(page, true); await failNext(page, 'writes'); await page.click('#m-copy'); await settle(page, 300);
    const first = await line(), n1 = await count();
    await page.click('#m-copy'); await settle(page, 300);
    const again = await line(), n2 = await count();
    const ok = /^“Reminder sent” wasn’t added to this loan’s follow-ups\. /.test(first.text) && first.alert && first.inView && /^Message copied/.test(first.toast) && n1 === n0 && again.text === '' && n2 === n0 + 1;
    check('B-20 if “Reminder sent” can’t be saved, the reminder says so above its buttons; Copy still copies, and the next try saves it', ok, JSON.stringify({ first, n0, n1, again: again.text, n2 }));
    await ctx.close();
  });

  await attempt('B-22 a greyed-out “Save as image” says why, as Settings does for Export', async () => {
    const c = await newContext({ viewport: { width: 390, height: 844 }, timezoneId: 'Asia/Phnom_Penh' });
    await c.addInitScript({ path: path.join(__dirname, 'mock.js') });
    await c.addInitScript(`window.__mockInit(${JSON.stringify(seed)}); window.__noCaps = ['downloads'];`);
    await c.addInitScript(() => { const fixed = new Date('2026-10-27T20:30:00+07:00').getTime(); const D = Date; class FD extends D { constructor(...a) { super(...(a.length ? a : [fixed])); } static now() { return fixed; } } window.Date = FD; });
    const p = await c.newPage(); p.on('pageerror', e => errors.push('pageerror: ' + e.message));
    await p.goto(url); await p.waitForFunction(() => !document.querySelector('#view').textContent.includes('Loading your records'), null, { timeout: 5000 }); await settle(p, 200);
    await go(p, 'more');
    const settings = await p.evaluate(() => [...document.querySelectorAll('#view .hint')].map(h => h.textContent).find(t => /^Export is available when this page is open in Claude\.$/.test(t)) || '');
    await go(p, 'payments'); await p.click('.row:first-child summary'); await p.click('.row:first-child [data-act=receipt]'); await settle(p);
    const r = await p.evaluate(() => ({ disabled: document.querySelector('#rc-img').disabled, hints: [...document.querySelectorAll('#sheet .hint')].filter(h => h.getClientRects().length).map(h => h.textContent) }));
    const ax = await axOf(p, '#rc-img');
    const why = r.hints.includes('Save as image is available when this page is open in Claude.');
    check('B-22 a greyed-out “Save as image” says why, as Settings does for Export', !!settings && r.disabled && why && /available when this page is open in Claude/.test(ax.description), JSON.stringify({ settings, ...r, heard: ax && ax.description }));
    await c.close();
  });

  await attempt('A-25 the Settings Save buttons, every delete, Export and Save as image say what they are doing while they work, and focus comes back', async () => {
    ({ ctx, page } = await open());
    const bad = [];
    const btn = sel => page.evaluate(sel => { const b = document.querySelector(sel); return b && { text: b.textContent.trim(), disabled: b.disabled }; }, sel);
    // A button on a page or in a dialog: press it, look at it while the work runs, then when it is done.
    const part = fn => async (what, ...a) => { try { await fn(what, ...a); } catch (e) { bad.push(`${what}: ${String(e.message).split('\n')[0]}`); await page.keyboard.press('Escape').catch(() => {}); await settle(page); } };
    const works = part(async (what, sel, busy, back) => {
      const idle = await btn(sel);
      await page.focus(sel); await page.keyboard.press('Enter'); await settle(page, 200);
      const mid = await btn(sel);
      await settle(page, 1200);
      const end = await btn(sel), f = await focused(page);
      if (!mid || mid.text !== busy || !mid.disabled || !end || end.text !== idle.text || end.disabled || !back(f)) bad.push(`${what}: ${JSON.stringify({ idle, mid, end })}, ${said(f)}`);
    });
    // A delete: the question stays open while it works, both its buttons off, then it closes and says it is done.
    const deletes = part(async (what, opener, busy, done, back) => {
      await opener();
      await page.focus('#ask-yes'); await page.keyboard.press('Enter'); await settle(page, 200);
      const mid = await page.evaluate(() => { const d = document.querySelector('#ask'); return d.open ? { text: d.querySelector('#ask-yes').textContent, disabled: d.querySelector('#ask-yes').disabled, cancelOff: d.querySelector('#ask-no').disabled } : { open: false }; });
      await page.waitForFunction(() => !document.querySelector('#ask').open, null, { timeout: 20000 });
      await page.waitForFunction(t => document.getElementById('toast').textContent === t, done, { timeout: 20000 }).catch(() => {}); await settle(page, 400);
      const f = await focused(page), t = await page.evaluate(() => document.getElementById('toast').textContent);
      if (mid.text !== busy || !mid.disabled || !mid.cancelOff || t !== done || !back(f)) bad.push(`${what}: ${JSON.stringify({ mid, toast: t })}, ${said(f)}`);
    });
    await page.evaluate(() => { window.__slow = { writes: 600, downloads: 600 }; });
    await go(page, 'more');
    await page.fill('#s-rate', '2.5'); await works('Save settings', '#settings-form button[type=submit]', 'Saving…', f => f.form === 'settings-form' && f.tag === 'BUTTON');
    await page.fill('#s-biz', 'Example Lending (test)'); await works('Save details', '#biz-form button[type=submit]', 'Saving…', f => f.form === 'biz-form' && f.tag === 'BUTTON');
    await page.fill('#s-enlate', 'Hello {name} (test)'); await works('Save messages', '#tpl-form button[type=submit]', 'Saving…', f => f.form === 'tpl-form' && f.tag === 'BUTTON');
    await works('Export to Excel', '#view [data-act=export]', 'Exporting…', f => f.act === 'export');
    await go(page, 'payments'); await page.click('.row:first-child summary'); await page.click('.row:first-child [data-act=receipt]'); await settle(page);
    await works('Save as image', '#rc-img', 'Saving…', f => f.tag === 'BUTTON' && /Save as image/.test(f.text));
    await closeSheet(page);
    const heading = f => f.tag === 'H1';
    await page.evaluate(() => { window.__slow = { writes: 0, downloads: 0 }; });
    await go(page, 'loan-lex4'); await page.focus('#ph-tex4'); await page.setInputFiles('#ph-tex4', PNG); await settle(page, 400);
    await page.evaluate(async () => { const db = await window.claude.use('db'); await db.doc('loans/ltest').set({ number: 9, borrowerId: 'btest', startDate: '2026-10-01', principal: 100, rate: 0.02, termMonths: null, notes: '', createdAt: '2026-10-27T00:00:00.000Z', updatedAt: '2026-10-27T00:00:00.000Z' }); await db.doc('borrowers/btest').set({ name: 'Test Borrower (example)', phone: '', notes: '', createdAt: '2026-10-27T00:00:00.000Z', updatedAt: '2026-10-27T00:00:00.000Z' }); });
    await page.evaluate(() => { window.__slow = { writes: 600 }; });
    await go(page, 'loan-lex4');
    await deletes('delete a payment', () => menuPress(page, '[data-act=del-pay][data-id=pex24]'), 'Deleting…', 'Payment deleted', heading);
    await deletes('delete a follow-up', () => menuPress(page, '[data-act=del-fu][data-id=fex1]'), 'Deleting…', 'Follow-up deleted', heading);
    await deletes('delete a photo', async () => { await press(page, '.thumb[data-id=tex4]'); await press(page, '#lb-del'); }, 'Deleting…', 'Photo deleted', f => !f.body && f.inView);
    await deletes('delete collateral', () => menuPress(page, '[data-act=del-title][data-id=tex4]'), 'Deleting…', 'Collateral record deleted', heading);
    await go(page, 'loan-ltest');
    await deletes('delete a loan', () => menuPress(page, '[data-act=del-loan][data-id=ltest]'), 'Deleting…', 'Loan deleted', f => heading(f) && f.text === 'Loans');
    await go(page, 'borrower-btest');
    await deletes('delete a borrower', () => menuPress(page, '[data-act=del-borrower][data-id=btest]'), 'Deleting…', 'Borrower deleted', f => heading(f) && f.text === 'Borrowers');
    await page.evaluate(() => { window.__slow = { writes: 60 }; });
    await go(page, 'more');
    await deletes('clear sample data', () => press(page, '[data-act=remove-examples]'), 'Clearing…', 'Sample data cleared', f => heading(f));
    check('A-25 the Settings Save buttons, every delete, Export and Save as image say what they are doing while they work, and focus comes back', !bad.length, bad.join('; '));
    await ctx.close();
  });

  await attempt('Privacy: the business name box suggests “Your business name”, not a lender’s name', async () => {
    ({ ctx, page } = await open()); await go(page, 'more');
    const ph = await page.getAttribute('#s-biz', 'placeholder');
    check('Privacy: the business name box suggests “Your business name”, not a lender’s name', ph === 'Your business name', `placeholder "${ph}"`);
    await ctx.close();
  });


  // 10. Today view tells one story (audit 2 rows B-04, B-05, B-06, B-26, B-25, B-07).
  // A made-up loan, past maturity with interest overdue (the seed has none): matured 10 Apr 2026, nothing ever paid.
  const addLatePast = p => p.evaluate(async () => {
    const db = await window.claude.use('db'), at = '2026-10-27T00:00:00.000Z';
    await db.doc('borrowers/btest').set({ name: 'Test Borrower (example)', phone: '', phone2: '', address: '', idNumber: '', guarantorName: '', guarantorPhone: '', notes: '', createdAt: at, updatedAt: at, example: true });
    await db.doc('loans/ltest').set({ number: 9, borrowerId: 'btest', startDate: '2026-01-10', principal: 1000, rate: 0.02, termMonths: 3, notes: '', createdAt: at, updatedAt: at, example: true });
  });
  // Today's numbers as shown: the cards, the tiles, the past-maturity line and the Action required list.
  const today = p => p.evaluate(() => {
    const t = s => (s || '').replace(/\s+/g, ' ').trim(), num = s => Number(String(s).replace(/[^\d.]/g, '')) || 0;
    const card = label => [...document.querySelectorAll('[aria-label=Today] .kpi')].find(k => k.querySelector('.kpi-label').textContent.startsWith(label));
    const tiles = [...document.querySelectorAll('.age')].map(a => ({ amt: num(a.querySelector('.age-num').textContent), n: num(a.querySelector('.age-sub').textContent), link: a.localName === 'a' && a.hasAttribute('href'), focusable: a.tabIndex >= 0, v: a.dataset.v || '' }));
    const sec = h => [...document.querySelectorAll('#view section')].find(x => x.querySelector('h2') && x.querySelector('h2').textContent.startsWith(h));
    const over = card('Interest overdue'), soon = card('Due in the next');
    const act = sec('Action required'), up = sec('Upcoming interest') || sec('Due in the next');
    return {
      overAmt: num(over.querySelector('.kpi-num').textContent), overSub: t(over.querySelector('.kpi-sub').textContent), tiles,
      pastLine: t([...document.querySelectorAll('#view p')].map(x => x.textContent).find(x => /past maturity$/.test(x.trim()))),
      soonLabel: t(soon.querySelector('.kpi-label').textContent), soonAmt: num(soon.querySelector('.kpi-num').textContent), soonSub: t(soon.querySelector('.kpi-sub').textContent),
      upHead: t(up.querySelector('h2').textContent), upSum: num((up.querySelector('.sec-head p') || {}).textContent), upRows: [...up.querySelectorAll('.list > .row')].map(r => t(r.querySelector('.row-sub').textContent)),
      actCount: t(act.querySelector('.sec-head p').textContent), actRows: [...act.querySelectorAll('.list > .row')].map(r => ({ loan: t(r.querySelector('.loan-no').textContent), chips: [...r.querySelectorAll('.chip')].map(c => t(c.textContent)), pay: r.querySelectorAll('[data-act=pay]').length, remind: r.querySelectorAll('[data-act=remind]').length })),
    };
  });
  // The rows the Loans screen lists, by loan number.
  const loanList = p => p.evaluate(() => [...document.querySelectorAll('#view .list .loan-no')].map(x => x.textContent.trim()).sort().join(' '));
  // Accessible names and roles of everything matching sel, as Chrome gives them to screen readers.
  const axAll = async (p, sel) => {
    const cdp = p.__cdp || (p.__cdp = await p.context().newCDPSession(p));
    const { root } = await cdp.send('DOM.getDocument', { depth: -1 });
    const { nodeIds } = await cdp.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: sel });
    const out = [];
    for (const nodeId of nodeIds) { const { nodes } = await cdp.send('Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false }); const n = nodes[0]; out.push({ role: n.role && n.role.value, name: (n.name && n.name.value) || '' }); }
    return out;
  };

  await attempt('B-04 on Today and Payments the borrower’s name looks like a link without hovering, and keeps its 44 px tap area', async () => {
    const bad = [];
    for (const width of [390, 1280]) {
      ({ ctx, page } = await open({ viewport: { width, height: 900 } }));
      for (const h of ['home', 'payments']) {
        await go(page, h); await page.mouse.move(0, 0);
        const r = await page.evaluate(() => {
          const ref = document.createElement('a'); ref.href = '#'; ref.textContent = 'x'; document.querySelector('#view').append(ref);
          const linkColor = getComputedStyle(ref).color; ref.remove(); // the page's own link colour
          return [...document.querySelectorAll('#view .row-title a:not(.row-cover)')].map(a => { const cs = getComputedStyle(a), row = getComputedStyle(a.closest('.row-title')); return { name: a.textContent.trim(), underline: cs.textDecorationLine.includes('underline'), color: cs.color, link: cs.color === linkColor, plain: cs.color === row.color, h: a.getBoundingClientRect().height }; });
        });
        if (!r.length) bad.push(`${width}px #${h}: no name links`);
        for (const x of r) if (!x.underline || !x.link || x.plain || (width === 390 && x.h < 43.5)) bad.push(`${width}px #${h} "${x.name}": ${JSON.stringify(x)}`);
      }
      await ctx.close();
    }
    check('B-04 on Today and Payments the borrower’s name looks like a link without hovering, and keeps its 44 px tap area', !bad.length, bad.slice(0, 4).join('; '));
  });

  await attempt('B-05 “In arrears” means late interest only: the card equals the sum of the tiles, the Loans filter lists the same loans, and a loan past maturity has its own line', async () => {
    ({ ctx, page } = await open());
    const bad = [];
    for (const [what, prep, past] of [['the example loans', null, 1], ['with a loan also past maturity and late', addLatePast, 2]]) {
      if (prep) { await prep(page); await settle(page); }
      await go(page, 'home');
      const d = await today(page);
      const tilesAmt = d.tiles.reduce((s, x) => s + x.amt, 0), tilesN = d.tiles.reduce((s, x) => s + x.n, 0);
      const cardN = Number((d.overSub.match(/^(\d+) loans? in arrears$/) || [])[1] || 0);
      await go(page, 'loans'); await page.click('[data-act=loan-filter][data-v=behind]'); await settle(page);
      const arrears = await loanList(page), count = await page.evaluate(() => Number(document.querySelector('[data-v=behind] .count').textContent));
      if (d.overAmt !== tilesAmt || cardN !== tilesN || count !== tilesN || arrears.includes('L-002') || d.pastLine !== `${past} loan${past > 1 ? 's' : ''} past maturity`) bad.push(`${what}: card $${d.overAmt} "${d.overSub}", tiles $${tilesAmt} ${tilesN} loans, In arrears ${count}: ${arrears}, line "${d.pastLine}"`);
    }
    check('B-05 “In arrears” means late interest only: the card equals the sum of the tiles, the Loans filter lists the same loans, and a loan past maturity has its own line', !bad.length, bad.join('; '));
    await ctx.close();
  });

  await attempt('B-06 Action required has one row per loan: a loan past maturity with late interest shows once, with both chips and one set of buttons; the count counts loans', async () => {
    ({ ctx, page } = await open());
    await addLatePast(page); await settle(page); await go(page, 'home');
    const d = await today(page), rows = d.actRows, mine = rows.filter(r => r.loan === 'L-009');
    const loans = new Set(rows.map(r => r.loan));
    const ok = mine.length === 1 && mine[0].chips.some(c => /past maturity$/.test(c)) && mine[0].chips.some(c => /days overdue$/.test(c)) && mine[0].pay === 1 && mine[0].remind === 1
      && loans.size === rows.length && d.actCount === `${loans.size} loans`;
    check('B-06 Action required has one row per loan: a loan past maturity with late interest shows once, with both chips and one set of buttons; the count counts loans', ok, JSON.stringify({ count: d.actCount, rows }));
    await ctx.close();
  });

  await attempt('B-26 each aging tile opens only its own loans, and a tile that shows “None” is plain text', async () => {
    ({ ctx, page } = await open());
    await addLatePast(page); await settle(page);
    const bad = [];
    await go(page, 'home');
    const tiles = (await today(page)).tiles;
    for (const [i, want] of [[1, 'L-004'], [2, 'L-009']]) {
      if (!tiles[i].link) { bad.push(`tile ${i + 1} is not a link`); continue; }
      await go(page, 'home'); await page.click(`.age.a${i + 1}`); await settle(page);
      const got = await loanList(page);
      if (got !== want) bad.push(`tile ${i + 1} opens ${got || 'nothing'}, not ${want}`);
    }
    if (tiles[0].n !== 0 || tiles[0].link || tiles[0].focusable) bad.push(`the “None” tile: ${JSON.stringify(tiles[0])}`);
    check('B-26 each aging tile opens only its own loans, and a tile that shows “None” is plain text', !bad.length, bad.join('; '));
    await ctx.close();
  });

  await attempt('B-25 “due soon” is 7 days on the card and the list, said in the same words, with the same loans and amount', async () => {
    ({ ctx, page } = await open());
    await go(page, 'home');
    const d = await today(page);
    const n = Number((d.soonSub.match(/^(\d+) loans?$/) || [])[1] || 0);
    const days = d.upRows.map(x => Number((x.match(/\(in (\d+) days?\)|\((tomorrow)\)/) || [])[1] || (/tomorrow/.test(x) ? 1 : 99)));
    const ok = d.soonLabel === 'Due in the next 7 days' && d.upHead === d.soonLabel && n === d.upRows.length && d.soonAmt === d.upSum && days.every(x => x <= 7);
    check('B-25 “due soon” is 7 days on the card and the list, said in the same words, with the same loans and amount', ok, JSON.stringify({ card: [d.soonLabel, d.soonAmt, d.soonSub], list: [d.upHead, d.upSum, d.upRows] }));
    await ctx.close();
  });

  await attempt('B-07 repeated buttons and row menus name their borrower or loan, and the rows are lists for screen readers', async () => {
    ({ ctx, page } = await open());
    const bad = [];
    const named = (what, xs, test) => {
      const names = xs.map(x => x.name);
      if (!names.length) bad.push(`${what}: none found`);
      names.filter(x => !test(x)).slice(0, 2).forEach(x => bad.push(`${what}: "${x}" names no borrower or loan`));
      const dup = names.filter((x, i) => names.indexOf(x) !== i);
      if (dup.length) bad.push(`${what}: "${dup[0]}" twice in one list`);
    };
    const whose = x => /\(example\)|L-\d{3}|EX-/.test(x);
    await go(page, 'home');
    for (const [h, i] of [['Action required', 1], ['Due in the next', 2]]) {
      const sec = `#view section:nth-of-type(${i + 1})`;
      for (const [what, sel] of [['Call', 'a[href^="tel:"].btn'], ['Remind', '[data-act=remind]'], ['Record payment', '[data-act=pay]'], ['Mark as returned', '[data-act=return-title]']]) {
        const xs = await axAll(page, `${sec} .row-btns ${sel}`);
        if (xs.length) named(`${h}: ${what}`, xs, whose);
      }
      const list = await axAll(page, `${sec} .list`), items = await axAll(page, `${sec} .list > .row`);
      if (list.length !== 1 || list[0].role !== 'list' || !items.length || items.some(x => x.role !== 'listitem')) bad.push(`${h}: not a list (${JSON.stringify(list)}, ${items.map(x => x.role).join(',')})`);
    }
    await go(page, 'payments');
    named('Payments: row menus', await axAll(page, '#view .list summary'), whose);
    const pl = await axAll(page, '#view .list'), pi = await axAll(page, '#view .list > .row');
    if (pl.some(x => x.role !== 'list') || pi.some(x => x.role !== 'listitem')) bad.push('Payments: rows are not lists');
    await go(page, 'loan-lex4');
    named('Loan page: payment menus', await axAll(page, '#view .list summary[aria-label^="Payment"]'), x => /\d{4}/.test(x));
    const fus = await axAll(page, '#view .list summary[aria-label^="Follow-up"]');
    named('Loan page: follow-up menus', fus, x => /\d{4}/.test(x));
    check('B-07 repeated buttons and row menus name their borrower or loan, and the rows are lists for screen readers', !bad.length, bad.slice(0, 6).join('; '));
    await ctx.close();
  });


  // 11. Narrow screens and phone navigation (audit 2 rows B-02, B-03, B-27, B-29, and two leftovers of PR 8).
  const PAGES = ['home', 'loans', 'titles', 'borrowers', 'payments', 'reports', 'more', 'loan-lex1', 'loan-lex2', 'loan-lex4', 'borrower-bexsophea', 'borrower-bexrithy'];
  await attempt('B-02 at 320 px every screen fits: no sideways scroll, and the header icons and every bottom tab label show in full', async () => {
    ({ ctx, page } = await open({ viewport: { width: 320, height: 640 } }));
    const bad = [];
    for (const h of PAGES) {
      await go(page, h);
      const r = await page.evaluate(() => {
        const vw = document.documentElement.clientWidth, name = e => '<' + e.localName + (typeof e.className === 'string' && e.className.trim() ? '.' + e.className.trim().split(/\s+/)[0] : '') + '>';
        const out = [...document.querySelectorAll('body *')].filter(e => e.getClientRects().length && !e.closest('.table-wrap, dialog:not([open]), .sr-only') && getComputedStyle(e).visibility !== 'hidden')
          .filter(e => { const r = e.getBoundingClientRect(); return r.width && (r.right > vw + 0.5 || r.left < -0.5); }).map(name);
        const cut = [...document.querySelectorAll('.tab span, .top-right > *')].filter(e => e.getClientRects().length).filter(e => {
          const r = e.getBoundingClientRect(), box = (e.closest('.tab') || e).getBoundingClientRect();
          return r.left < Math.max(0, box.left) - 0.5 || r.right > Math.min(vw, box.right) + 0.5;
        }).map(e => e.textContent.trim() || e.getAttribute('aria-label') || name(e));
        return { scroll: document.documentElement.scrollWidth - vw, out: [...new Set(out)].slice(0, 4), cut };
      });
      if (r.scroll > 0 || r.out.length || r.cut.length) bad.push(`#${h}: ${r.scroll} px sideways, sticking out ${r.out.join(' ') || 'none'}, cut ${r.cut.join(', ') || 'none'}`);
    }
    check('B-02 at 320 px every screen fits: no sideways scroll, and the header icons and every bottom tab label show in full', !bad.length, bad.slice(0, 5).join('; '));
    await ctx.close();
  });

  await attempt('B-03 on phones the header’s Reports and Settings links mark the open screen, visibly and with aria-current, and show their names when there is room', async () => {
    const bad = [];
    for (const width of [320, 390, 500, 560]) {
      ({ ctx, page } = await open({ viewport: { width, height: 800 } }));
      for (const h of ['reports', 'more', 'home']) {
        await go(page, h); await page.mouse.move(0, 0); await page.evaluate(() => document.activeElement && document.activeElement.blur());
        const icons = await page.evaluate(() => [...document.querySelectorAll('.top-right a.icon-btn')].filter(a => a.getClientRects().length).map(a => {
          const cs = getComputedStyle(a), l = a.querySelector('.icon-label'), r = a.getBoundingClientRect();
          return { to: a.getAttribute('href').slice(1), current: a.getAttribute('aria-current'), look: [cs.color, cs.backgroundColor, cs.boxShadow].join(' / '), label: l && l.getClientRects().length ? l.textContent : '', inView: r.left >= 0 && r.right <= innerWidth };
        }));
        if (icons.length !== 2) { bad.push(`${width}px #${h}: ${icons.length} header icons`); continue; }
        const [a, b] = icons;
        for (const x of icons) {
          if ((x.current === 'page') !== (x.to === h)) bad.push(`${width}px #${h}: ${x.to} aria-current="${x.current}"`);
          if (!x.inView) bad.push(`${width}px #${h}: ${x.to} is off screen`);
          if (width >= 500 && x.label !== { reports: 'Reports', more: 'Settings' }[x.to]) bad.push(`${width}px: no “${x.to}” label beside its icon`);
        }
        if (h !== 'home' && a.look === b.look) bad.push(`${width}px #${h}: the open screen's icon looks the same as the other (${a.look})`);
        if (h === 'home' && a.look !== b.look) bad.push(`${width}px #home: an icon is marked though neither screen is open`);
      }
      await ctx.close();
    }
    check('B-03 on phones the header’s Reports and Settings links mark the open screen, visibly and with aria-current, and show their names when there is room', !bad.length, bad.slice(0, 5).join('; '));
  });

  await attempt('B-27 a More menu with no room below opens upward, never under the tab bar, opens downward when there is room, and Tab out of it closes it', async () => {
    ({ ctx, page } = await open({ viewport: { width: 390, height: 844 } }));
    const bad = [];
    const openMenu = async which => { const s = page.locator('#view details.menu-wrap > summary')[which](); await s.scrollIntoViewIfNeeded(); await s.focus(); await page.keyboard.press('Enter'); await settle(page); };
    const where = () => page.evaluate(() => {
      const m = document.querySelector('#view details.menu-wrap[open]'); if (!m) return null;
      const r = m.querySelector('.menu').getBoundingClientRect(), s = m.querySelector('summary').getBoundingClientRect(), t = document.querySelector('.tabs').getBoundingClientRect(), hd = document.querySelector('.top').getBoundingClientRect();
      return { top: Math.round(r.top), bottom: Math.round(r.bottom), below: r.top >= s.bottom, tabTop: Math.round(t.top), headBottom: Math.round(hd.bottom) };
    });
    const isOpen = () => page.evaluate(() => !!document.querySelector('#view details.menu-wrap[open]'));
    for (const h of ['payments', 'loan-lex4']) {
      await go(page, h);
      await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight)); await settle(page);
      await openMenu('last');
      const g = await where();
      if (!g || g.bottom > g.tabTop || g.top < g.headBottom) bad.push(`#${h} last row: ${JSON.stringify(g)}`);
      const n = await page.evaluate(() => document.querySelectorAll('#view details.menu-wrap[open] .menu button').length);
      for (let i = 0; i <= n; i++) await page.keyboard.press('Tab');
      await settle(page, 60);
      if (await isOpen()) { bad.push(`#${h}: Tab out of the menu leaves it open`); await page.keyboard.press('Escape'); }
      await openMenu('last'); await page.keyboard.press('Shift+Tab'); await settle(page, 60);
      if (await isOpen()) { bad.push(`#${h}: Shift+Tab out of the menu leaves it open`); await page.keyboard.press('Escape'); }
    }
    await go(page, 'payments'); await openMenu('first');
    const g = await where();
    if (!g || !g.below || g.bottom > g.tabTop) bad.push(`#payments first row: ${JSON.stringify(g)}`);
    check('B-27 a More menu with no room below opens upward, never under the tab bar, opens downward when there is room, and Tab out of it closes it', !bad.length, bad.join('; '));
    await ctx.close();
  });

  await attempt('B-29 from 561 to 640 px all seven tabs are on screen, none cut off or scrolled away', async () => {
    ({ ctx, page } = await open({ viewport: { width: 561, height: 800 } }));
    const bad = [];
    for (let w = 561; w <= 640; w++) {
      await page.setViewportSize({ width: w, height: 800 });
      const r = await page.evaluate(() => {
        const t = document.querySelector('.tabs'), box = t.getBoundingClientRect(), right = Math.min(box.right, innerWidth);
        const tabs = [...t.querySelectorAll('.tab')].filter(x => x.getClientRects().length);
        return { n: tabs.length, cut: tabs.filter(x => { const r = x.getBoundingClientRect(); return r.right > right + 0.5 || r.left < box.left - 0.5; }).map(x => x.textContent.trim()), scroll: t.scrollWidth - t.clientWidth };
      });
      if (r.n !== 7 || r.cut.length || r.scroll > 0) bad.push(`${w}px: ${r.n} tabs, cut ${r.cut.join(', ') || 'none'}, ${r.scroll} px scrolled away`);
    }
    check('B-29 from 561 to 640 px all seven tabs are on screen, none cut off or scrolled away', !bad.length, `${bad.length} widths fail, e.g. ${bad.slice(0, 3).join('; ')}`);
    await ctx.close();
  });

  await attempt('PR 8 leftover: the Borrowers “In arrears” chip uses the Loans rule (late interest only)', async () => {
    ({ ctx, page } = await open());
    await go(page, 'loans'); await page.click('[data-act=loan-filter][data-v=behind]'); await settle(page);
    const late = await page.evaluate(() => [...new Set([...document.querySelectorAll('#view .list .row-title')].map(x => x.firstChild.textContent.trim()))].sort().join(', '));
    await go(page, 'borrowers');
    const chips = await page.evaluate(() => [...document.querySelectorAll('#view .list .row')].filter(r => [...r.querySelectorAll('.chip')].some(c => c.textContent.trim() === 'In arrears')).map(r => r.querySelector('.row-title').textContent.trim()).sort().join(', '));
    await go(page, 'borrower-bexmalis');
    const malis = await page.evaluate(() => [...document.querySelectorAll('.detail-id .chip')].map(c => c.textContent.trim()).join(', '));
    check('PR 8 leftover: the Borrowers “In arrears” chip uses the Loans rule (late interest only)', late && chips === late && !malis.includes('In arrears'), `Loans “In arrears”: ${late} | Borrowers with the chip: ${chips} | Malis Kim's page: ${malis || 'no chip'}`);
    await ctx.close();
  });

  await attempt('PR 8 leftover: on a borrower page, interest due today says “Due today”, not “In arrears”', async () => {
    ({ ctx, page } = await open());
    await page.evaluate(async () => {
      const db = await window.claude.use('db'), at = '2026-10-27T00:00:00.000Z';
      await db.doc('borrowers/btest').set({ name: 'Test Borrower (example)', phone: '', phone2: '', address: '', idNumber: '', guarantorName: '', guarantorPhone: '', notes: '', createdAt: at, updatedAt: at, example: true });
      await db.doc('loans/ltest').set({ number: 9, borrowerId: 'btest', startDate: '2026-09-27', principal: 1000, rate: 0.02, termMonths: 6, notes: '', createdAt: at, updatedAt: at, example: true }); // first interest due today
    });
    await settle(page);
    const look = async h => { await go(page, h); return page.evaluate(() => { const f = [...document.querySelectorAll('.facts .fact')].find(x => x.querySelector('dt').textContent === 'Interest overdue'); return { chips: [...document.querySelectorAll('.detail-id .chip')].map(c => c.textContent.trim()).join(', '), owed: f.querySelector('.fact-num').textContent, sub: f.querySelector('.fact-sub').textContent }; }); };
    const due = await look('borrower-btest'), late = await look('borrower-bexrithy');
    check('PR 8 leftover: on a borrower page, interest due today says “Due today”, not “In arrears”', due.owed !== '$0' && due.sub === 'Due today' && !due.chips.includes('In arrears') && late.sub === 'In arrears' && late.chips.includes('In arrears'), JSON.stringify({ dueToday: due, late }));
    await ctx.close();
  });


  // 12. Reports can be read (audit 2 rows B-08, B-09, B-32, B-33, B-34). No report number changes, only how it is shown.
  // The table's numbers as shown, row by row: the month, then each value without any label added to it.
  const tableNumbers = p => p.evaluate(() => [...document.querySelectorAll('.report-table tbody tr, .report-table tfoot tr')].map(tr => [...tr.children].map(c => (c.firstChild && c.firstChild.nodeType === 3 ? c.firstChild.textContent : c.textContent).trim())));
  await attempt('B-08 on a phone the Month column stays visible while the table scrolls sideways, and a visible line says there are more columns', async () => {
    const bad = [];
    for (const width of [320, 390]) {
      ({ ctx, page } = await open({ viewport: { width, height: 800 } }));
      await go(page, 'reports');
      const r = await page.evaluate(() => {
        const w = document.querySelector('.report-table').closest('.table-wrap'), more = document.querySelector('.table-more');
        const cue = more && more.getClientRects().length && getComputedStyle(more).visibility !== 'hidden' ? more.textContent.trim() : '';
        w.scrollLeft = w.scrollWidth;
        const box = w.getBoundingClientRect();
        const months = [...w.querySelectorAll('tbody tr, tfoot tr')].map(tr => tr.firstElementChild).filter(c => { const r = c.getBoundingClientRect(); return r.left >= box.left - 0.5 && r.right <= box.right + 0.5; }).length;
        return { scrolls: w.scrollWidth > w.clientWidth + 1, scrolled: w.scrollLeft > 0, months, cue };
      });
      if (!r.scrolls || !r.scrolled || r.months !== 13 || !/sideways/.test(r.cue)) bad.push(`${width}px: ${JSON.stringify(r)}`);
      await ctx.close();
    }
    check('B-08 on a phone the Month column stays visible while the table scrolls sideways, and a visible line says there are more columns', !bad.length, bad.join('; '));
  });

  await attempt('B-09 the chart has grid lines with amounts, shows a month’s exact values on keyboard focus and on tap, gives screen readers each month’s values, and its Due bar is 3:1 on the card', async () => {
    const bad = [];
    const lum = c => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
    const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
    for (const dark of [false, true]) {
      ({ ctx, page } = await open({ dark, viewport: { width: 390, height: 844 } }));
      await go(page, 'reports');
      const c = await page.evaluate(() => { const rgb = el => (getComputedStyle(el).backgroundColor.match(/[\d.]+/g) || []).slice(0, 3).map(Number); return { bar: rgb(document.querySelector('.cols .due')), card: rgb(document.querySelector('.chart')) }; });
      const cr = ratio(c.bar, c.card);
      if (cr < 3) bad.push(`${dark ? 'dark' : 'light'}: Due bar ${cr.toFixed(2)}:1 on the card`);
      if (dark) { await ctx.close(); continue; }
      const grid = await page.evaluate(() => [...document.querySelectorAll('.chart .gl span, .chart .grid span')].filter(x => x.getClientRects().length).map(x => x.textContent.trim()));
      if (grid.length < 2 || grid.length > 3 || !grid.every(x => /^\$[\d,]+$/.test(x))) bad.push(`grid lines: ${JSON.stringify(grid)}`);
      // The table's own values for each month, to compare with what the chart says.
      // The table always shows cents ($390.00); the chart keeps the app's money style ($390): the amounts must match.
      const asChart = v => v.replace(/\.00$/, '');
      const want = Object.fromEntries((await tableNumbers(page)).slice(0, 12).map(r => [r[0], `${r[0]}: interest due ${asChart(r[1])}, collected ${asChart(r[2])}`]));
      const ax = await axAll(page, '.chart .col');
      const said = ax.map(x => x.name);
      if (said.length !== 12 || !said.every(x => Object.values(want).includes(x))) bad.push(`screen readers hear: ${JSON.stringify(said.slice(0, 3))}`);
      const readout = () => page.evaluate(() => { const r = document.querySelector('.chart-read'); return r && r.getClientRects().length ? r.textContent.trim() : ''; });
      // Keyboard: one Tab from the Export button reaches the chart; arrows move between months.
      await page.focus('.page-head [data-act=export]'); await page.keyboard.press('Tab'); await settle(page, 60);
      const k1 = await page.evaluate(() => { const a = document.activeElement; return a.matches('.chart .col') ? a.getAttribute('aria-label') : a.outerHTML.slice(0, 60); }), r1 = await readout();
      await page.keyboard.press('ArrowLeft'); await settle(page, 60);
      const k2 = await page.evaluate(() => document.activeElement.getAttribute('aria-label')), r2 = await readout();
      if (!Object.values(want).includes(k1) || r1 !== k1 || !Object.values(want).includes(k2) || k2 === k1 || r2 !== k2) bad.push(`keyboard: focus "${k1}", shows "${r1}"; then "${k2}", shows "${r2}"`);
      await ctx.close();
      // Tap, on a touch screen.
      const c2 = await newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, timezoneId: 'Asia/Phnom_Penh' });
      await c2.addInitScript({ path: path.join(__dirname, 'mock.js') }); await c2.addInitScript(`window.__mockInit(${JSON.stringify(seed)})`);
      await c2.addInitScript(() => { const fixed = new Date('2026-10-27T20:30:00+07:00').getTime(); const D = Date; class FD extends D { constructor(...a) { super(...(a.length ? a : [fixed])); } static now() { return fixed; } } window.Date = FD; });
      const p2 = await c2.newPage(); p2.on('pageerror', e => errors.push('pageerror: ' + e.message));
      await p2.goto(url + '#reports'); await p2.waitForFunction(() => !document.querySelector('#view').textContent.includes('Loading your records'), null, { timeout: 5000 }); await settle(p2, 300);
      const col = p2.locator('.chart .col').nth(7); await col.scrollIntoViewIfNeeded(); await col.tap(); await settle(p2, 100);
      const t = await p2.evaluate(() => { const r = document.querySelector('.chart-read'), on = document.querySelectorAll('.chart .col')[7]; return { shown: r ? r.textContent.trim() : '', month: on ? on.getAttribute('aria-label') : '' }; });
      if (!t.month || t.shown !== t.month || !Object.values(want).includes(t.shown)) bad.push(`tap: ${JSON.stringify(t)}`);
      await c2.close();
    }
    check('B-09 the chart has grid lines with amounts, shows a month’s exact values on keyboard focus and on tap, gives screen readers each month’s values, and its Due bar is 3:1 on the card', !bad.length, bad.join('; '));
  });

  await attempt('B-32 each month in the table is a row header, so a screen reader hears it with every value', async () => {
    ({ ctx, page } = await open());
    await go(page, 'reports');
    const roles = await axAll(page, '.report-table tbody tr > :first-child, .report-table tfoot tr > :first-child');
    check('B-32 each month in the table is a row header, so a screen reader hears it with every value', roles.length === 13 && roles.every(x => x.role === 'rowheader'), JSON.stringify(roles.slice(0, 3)));
    await ctx.close();
  });

  await attempt('B-33 each value in the “12 months” row says whether it is a total, the last month’s value or an average', async () => {
    ({ ctx, page } = await open());
    await go(page, 'reports');
    const r = await page.evaluate(() => [...document.querySelectorAll('.report-table tfoot tr > *')].slice(1).map(c => c.textContent.trim()));
    const ok = r.length === 6 && r.slice(0, 4).every(x => /total$/.test(x)) && /end of Oct 2026$/.test(r[4]) && /average$/.test(r[5]);
    check('B-33 each value in the “12 months” row says whether it is a total, the last month’s value or an average', ok, JSON.stringify(r));
    await ctx.close();
  });

  await attempt('B-34 on a phone the chart’s month names are at least 12 px, every one in full and none on top of another', async () => {
    const bad = [];
    for (const width of [320, 390]) {
      ({ ctx, page } = await open({ viewport: { width, height: 844 } }));
      await go(page, 'reports');
      const r = await page.evaluate(() => {
        const spans = [...document.querySelectorAll('.chart .col-labels span')], box = document.querySelector('.chart').getBoundingClientRect();
        const rects = spans.map(s => { const g = document.createRange(); g.selectNodeContents(s); const r = g.getBoundingClientRect(), c = s.getBoundingClientRect(); return { t: s.textContent, l: r.left, r: r.right, top: r.top, b: r.bottom, clipped: getComputedStyle(s).overflowX !== 'visible' && (r.left < c.left - 0.5 || r.right > c.right + 0.5), fs: parseFloat(getComputedStyle(s).fontSize) }; });
        const overlap = [];
        rects.forEach((a, i) => rects.slice(i + 1).forEach(b => { if (Math.min(a.r, b.r) - Math.max(a.l, b.l) > 0.5 && Math.min(a.b, b.b) - Math.max(a.top, b.top) > 0.5) overlap.push(a.t + '/' + b.t); }));
        return { n: rects.length, small: rects.filter(x => x.fs < 12).length, fs: rects[0] && rects[0].fs, clipped: rects.filter(x => x.clipped).map(x => x.t), out: rects.filter(x => x.l < box.left || x.r > box.right).map(x => x.t), overlap };
      });
      if (r.n !== 12 || r.small || r.clipped.length || r.out.length || r.overlap.length) bad.push(`${width}px: ${JSON.stringify(r)}`);
      await ctx.close();
    }
    check('B-34 on a phone the chart’s month names are at least 12 px, every one in full and none on top of another', !bad.length, bad.join('; '));
  });


  // 13. Settings is safe to edit (audit 2 rows B-10, B-11, B-13 with A-22, B-15, B-16, B-31).
  const settingsDoc = p => p.evaluate(() => window.__store.get('settings/main') || {});
  await attempt('B-10 text typed in Settings and not saved is still there after leaving and coming back, and each form with changes says “Not saved”', async () => {
    ({ ctx, page } = await open());
    const bad = [];
    const marks = () => page.evaluate(() => Object.fromEntries(['settings-form', 'biz-form', 'tpl-form'].map(id => { const f = document.getElementById(id), m = [...f.querySelectorAll('*')].find(x => x.textContent.trim() === 'Not saved' && !x.children.length); return [id, !!(m && m.getClientRects().length)]; })));
    await go(page, 'more');
    const fresh = await marks();
    if (Object.values(fresh).some(Boolean)) bad.push(`marked before any change: ${JSON.stringify(fresh)}`);
    await page.fill('#s-rate', '2.5'); await page.fill('#s-biz', 'Typed, not saved (test)'); await page.fill('#s-enlate', 'Hello {name}, {amount} by {due}. (test)');
    await go(page, 'loans'); await go(page, 'more');
    const kept = await page.evaluate(() => ({ rate: document.getElementById('s-rate').value, biz: document.getElementById('s-biz').value, en: document.getElementById('s-enlate').value }));
    if (kept.rate !== '2.5' || kept.biz !== 'Typed, not saved (test)' || kept.en !== 'Hello {name}, {amount} by {due}. (test)') bad.push(`after coming back: ${JSON.stringify(kept)}`);
    const back = await marks();
    if (!back['settings-form'] || !back['biz-form'] || !back['tpl-form']) bad.push(`“Not saved” shown: ${JSON.stringify(back)}`);
    const ax = await axOf(page, '#biz-form button[type=submit]');
    if (!ax || !/Not saved/.test(ax.description)) bad.push(`Save details is not described as not saved: "${ax && ax.description}"`);
    await press(page, '#biz-form button[type=submit]'); await settle(page, 300);
    const after = await marks();
    if (after['biz-form'] || !after['settings-form'] || !after['tpl-form'] || (await settingsDoc(page)).businessName !== 'Typed, not saved (test)') bad.push(`after saving the business details: ${JSON.stringify(after)}`);
    check('B-10 text typed in Settings and not saved is still there after leaving and coming back, and each form with changes says “Not saved”', !bad.length, bad.join('; '));
    await ctx.close();
  });

  await attempt('B-11 a reminder message with an unknown word in braces is not saved; a missing {amount} or {due} only warns; both are tied to the box; each message has a preview with made-up values', async () => {
    ({ ctx, page } = await open());
    const bad = [];
    await go(page, 'more');
    const before = (await settingsDoc(page)).tplEnLate;
    await page.fill('#s-enlate', 'Hello {name}, please pay {amont} by {due}. (test)');
    await press(page, '#tpl-form button[type=submit]'); await settle(page, 300);
    const blocked = await page.evaluate(() => ({ focus: document.activeElement.id, error: [...document.querySelectorAll('#tpl-form .field-error')].map(x => x.textContent).join(' ') }));
    const ax1 = await axOf(page, '#s-enlate');
    if ((await settingsDoc(page)).tplEnLate !== before || !/\{amont\}/.test(blocked.error) || blocked.focus !== 's-enlate' || !/Unknown word/.test(ax1.description)) bad.push(`unknown word: ${JSON.stringify({ blocked, heard: ax1.description, saved: (await settingsDoc(page)).tplEnLate })}`);
    await page.fill('#s-enlate', 'Hello {name}, please pay {amount} soon. (test)');
    await press(page, '#tpl-form button[type=submit]'); await settle(page, 300);
    const warn = await page.evaluate(() => [...document.querySelectorAll('#tpl-form p, #tpl-form div')].filter(x => !x.children.length && x.getClientRects().length && /\{due\}/.test(x.textContent) && /no \{due\}/.test(x.textContent)).map(x => x.textContent).join(' '));
    const ax2 = await axOf(page, '#s-enlate');
    if ((await settingsDoc(page)).tplEnLate !== 'Hello {name}, please pay {amount} soon. (test)' || !warn || !/no \{due\}/.test(ax2.description)) bad.push(`missing {due}: ${JSON.stringify({ warn, heard: ax2.description, saved: (await settingsDoc(page)).tplEnLate })}`);
    const prev = await page.evaluate(() => ['s-kmlate', 's-kmdue', 's-enlate', 's-endue'].map(id => { const f = document.getElementById(id).closest('.field'); let n = f.nextElementSibling; return n && /preview/i.test(n.textContent) ? n.textContent : ''; }));
    if (prev.some(x => !/Sample Borrower \(example\)/.test(x) || !/\$120/.test(x)) || !/Hello Sample Borrower \(example\), please pay \$120 soon\./.test(prev[2])) bad.push(`previews: ${JSON.stringify(prev.map(x => x.slice(0, 60)))}`);
    check('B-11 a reminder message with an unknown word in braces is not saved; a missing {amount} or {due} only warns; both are tied to the box; each message has a preview with made-up values', !bad.length, bad.join('; '));
    await ctx.close();
  });

  await attempt('B-13 and A-22 the page is marked English, and every Khmer part of Settings, the Reminder dialog and the Receipt dialog is marked Khmer', async () => {
    ({ ctx, page } = await open());
    const bad = [];
    const notKm = root => page.evaluate(root => {
      const r = document.querySelector(root), out = [], KM = /[ក-៿]/;
      const w = document.createTreeWalker(r, NodeFilter.SHOW_TEXT);
      for (let n; (n = w.nextNode());) { if (!KM.test(n.data) || n.parentElement.closest('textarea')) continue; const l = n.parentElement.closest('[lang]'); if (!l || l.lang !== 'km') out.push(n.data.trim().slice(0, 12)); }
      r.querySelectorAll('textarea, input').forEach(t => { if (KM.test(t.value) && t.lang !== 'km') out.push('box ' + t.id); });
      return out;
    }, root);
    const lang = await page.evaluate(() => document.documentElement.lang);
    if (lang !== 'en') bad.push(`page lang "${lang}"`);
    await go(page, 'more');
    (await notKm('#view')).forEach(x => bad.push(`Settings: "${x}"`));
    await go(page, 'loan-lex4'); await page.click('.sec-head [data-act=remind][data-loan=lex4]'); await settle(page);
    (await notKm('#sheet')).forEach(x => bad.push(`Reminder: "${x}"`));
    await page.click('#sheet input[name=lang][value=en]'); await settle(page, 80);
    const enLang = await page.evaluate(() => document.getElementById('m-text').lang);
    if (enLang !== 'en') bad.push(`Reminder in English: box lang "${enLang}"`);
    await closeSheet(page);
    await go(page, 'payments'); await page.click('.row:first-child summary'); await page.click('.row:first-child [data-act=receipt]'); await settle(page);
    (await notKm('#sheet')).forEach(x => bad.push(`Receipt: "${x}"`));
    check('B-13 and A-22 the page is marked English, and every Khmer part of Settings, the Reminder dialog and the Receipt dialog is marked Khmer', !bad.length, bad.slice(0, 6).join('; '));
    await ctx.close();
  });

  await attempt('B-15 after Cancel on the partial-month question the form shows the rule in force again', async () => {
    ({ ctx, page } = await open());
    await go(page, 'more');
    await page.check('#s-days'); await press(page, '#settings-form button[type=submit]');
    const asked = await page.evaluate(() => document.querySelector('#ask').open);
    if (asked) await press(page, '#ask-no');
    await settle(page);
    const r = await page.evaluate(() => ({ shown: (document.querySelector('#settings-form input[name=partialMonth]:checked') || {}).value, saved: (window.__store.get('settings/main') || {}).partialMonth || 'full' }));
    check('B-15 after Cancel on the partial-month question the form shows the rule in force again', asked && r.shown === r.saved && r.saved === 'full', JSON.stringify({ asked, ...r }));
    await ctx.close();
  });

  await attempt('B-16 the partial-month question names the old and the new rule, and is not asked when no loan changes', async () => {
    const bad = [];
    ({ ctx, page } = await open());
    await go(page, 'more'); await page.check('#s-days'); await press(page, '#settings-form button[type=submit]');
    const q = await page.evaluate(() => ({ open: document.querySelector('#ask').open, body: (document.querySelector('#ask-body') || {}).textContent || '' }));
    if (!q.open || !/Full month/.test(q.body) || !/Pro rata by day/.test(q.body)) bad.push(`question: ${JSON.stringify(q)}`);
    await ctx.close();
    ({ ctx, page } = await open({}, {})); // an empty ledger: no loan changes
    await go(page, 'more'); await page.check('#s-days'); await press(page, '#settings-form button[type=submit]'); await settle(page, 300);
    const e = await page.evaluate(() => ({ asked: document.querySelector('#ask').open, saved: (window.__store.get('settings/main') || {}).partialMonth }));
    if (e.asked || e.saved !== 'days') bad.push(`no loan changes: ${JSON.stringify(e)}`);
    check('B-16 the partial-month question names the old and the new rule, and is not asked when no loan changes', !bad.length, bad.join('; '));
    await ctx.close();
  });

  await attempt('B-31 each reminder message box shows the standard message in full at 390 and 1280 px', async () => {
    const bad = [];
    for (const width of [390, 1280]) {
      ({ ctx, page } = await open({ viewport: { width, height: 900 } }));
      await go(page, 'more'); await settle(page, 200);
      const r = await page.evaluate(() => ['s-kmlate', 's-kmdue', 's-enlate', 's-endue'].map(id => { const t = document.getElementById(id); return { id, cut: t.scrollHeight - t.clientHeight }; }));
      r.filter(x => x.cut > 1).forEach(x => bad.push(`${width}px ${x.id}: ${x.cut} px of the message hidden`));
      await ctx.close();
    }
    check('B-31 each reminder message box shows the standard message in full at 390 and 1280 px', !bad.length, bad.join('; '));
  });


  // 14. Reminder and receipt dialogs (audit 2 rows B-12, B-17, B-19, B-21, B-23, B-24).
  // The number each old payment's receipt showed before numbers were stored: its place among all payments.
  const seedPays = Object.entries(seed).filter(([k]) => k.startsWith('payments/')).map(([k, v]) => ({ ...v, id: k.slice(9) }));
  const cmpS = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const shownBefore = Object.fromEntries(seedPays.slice().sort((a, b) => cmpS(a.createdAt || '', b.createdAt || '') || cmpS(a.date || '', b.date || '') || cmpS(a.id, b.id)).map((p, i) => [p.id, i + 1]));
  const storeOf = p => p.evaluate(() => Object.fromEntries(window.__store.entries()));
  const receiptTitle = (p, id) => p.evaluate(id => { const b = document.querySelector(`[data-act=receipt][data-id="${id}"]`); if (!b) return 'no receipt'; b.click(); const t = document.getElementById('sheet-title').textContent; document.getElementById('sheet').close(); return t; }, id);
  const payWrites = p => p.evaluate(() => window.__writes.filter(w => w[1].startsWith('payments/') || w[1] === 'settings/main').map(w => w.join(' ')));
  const recordPayment = async (p, loan, amount) => { await go(p, 'loan-' + loan); await p.click('.head-actions [data-act=pay]'); await settle(p); await p.fill('#p-int', String(amount)); await p.fill('#p-prin', ''); await p.click('#sheet button[type=submit]'); await settle(p, 400); const t = await p.evaluate(() => document.querySelector('#sheet').open ? document.getElementById('sheet-title').textContent : ''); await p.evaluate(() => { const d = document.querySelector('#sheet'); if (d.open) d.close(); }); await settle(p); return t; };

  await attempt('B-12 old payments get, once, exactly the receipt number they showed, only after all records have loaded, and nothing else in them changes', async () => {
    const bad = [];
    // Not before everything has loaded: with one collection held back, nothing is numbered.
    const c0 = await newContext({ timezoneId: 'Asia/Phnom_Penh' });
    await c0.addInitScript({ path: path.join(__dirname, 'mock.js') }); await c0.addInitScript(`window.__mockInit(${JSON.stringify(seed)}); window.__hold = ['loans'];`);
    const p0 = await c0.newPage(); await p0.goto(url); await p0.waitForTimeout(1200);
    const early = await payWrites(p0); if (early.length) bad.push(`written before all records loaded: ${early.slice(0, 3).join(', ')}`);
    await c0.close();
    ({ ctx, page } = await open()); await settle(page, 600);
    const st = await storeOf(page);
    for (const sp of seedPays) {
      const now = st['payments/' + sp.id] || {}, { receiptNo, ...rest } = now, { id, ...was } = sp;
      if (receiptNo !== shownBefore[sp.id]) bad.push(`${sp.id}: stored ${receiptNo}, showed R-${String(shownBefore[sp.id]).padStart(4, '0')}`);
      if (JSON.stringify(rest) !== JSON.stringify(was)) bad.push(`${sp.id}: other fields changed`);
    }
    if ((st['settings/main'] || {}).receiptSeq !== seedPays.length) bad.push(`highest number saved: ${(st['settings/main'] || {}).receiptSeq}`);
    await go(page, 'payments');
    const t = await receiptTitle(page, 'pex24');
    if (t !== `Receipt R-${String(shownBefore.pex24).padStart(4, '0')}`) bad.push(`pex24 receipt "${t}"`);
    check('B-12 old payments get, once, exactly the receipt number they showed, only after all records have loaded, and nothing else in them changes', !bad.length, bad.slice(0, 5).join('; '));
    await ctx.close();
  });

  await attempt('B-12 deleting an older payment changes no other receipt number, and editing a payment keeps its number', async () => {
    ({ ctx, page } = await open()); await settle(page, 600);
    const bad = [];
    await go(page, 'payments');
    const before = {}; for (const sp of seedPays) before[sp.id] = await receiptTitle(page, sp.id);
    await page.evaluate(async () => { const db = await window.claude.use('db'); await db.doc('payments/pex01').delete(); }); await settle(page, 400);
    for (const sp of seedPays.filter(x => x.id !== 'pex01')) { const t = await receiptTitle(page, sp.id); if (t !== before[sp.id]) bad.push(`${sp.id}: "${before[sp.id]}" became "${t}"`); }
    await go(page, 'loan-lex4'); await menuPress(page, '[data-act=edit-pay][data-id=pex24]'); await page.fill('#p-notes', 'Edited (test)'); await press(page, '#sheet button[type=submit]'); await settle(page, 400);
    await go(page, 'payments');
    const edited = await receiptTitle(page, 'pex24'), no = (await storeOf(page))['payments/pex24'].receiptNo;
    if (edited !== before.pex24 || no !== shownBefore.pex24) bad.push(`after editing pex24: "${edited}", stored ${no}`);
    check('B-12 deleting an older payment changes no other receipt number, and editing a payment keeps its number', !bad.length, bad.slice(0, 4).join('; '));
    await ctx.close();
  });

  await attempt('B-12 deleting the newest payment does not free its receipt number', async () => {
    ({ ctx, page } = await open()); await settle(page, 600);
    const first = await recordPayment(page, 'lex4', 15);
    const id = await page.evaluate(() => [...window.__store.entries()].filter(([k, v]) => k.startsWith('payments/') && v.interest === 15).map(([k]) => k.slice(9))[0]);
    await page.evaluate(async id => { const db = await window.claude.use('db'); await db.doc('payments/' + id).delete(); }, id); await settle(page, 300);
    const second = await recordPayment(page, 'lex4', 16);
    const n = t => Number((t.match(/R-(\d{4})$/) || [])[1]);
    check('B-12 deleting the newest payment does not free its receipt number', n(first) === seedPays.length + 1 && n(second) === seedPays.length + 2, `first "${first}", after deleting it the next is "${second}"`);
    await ctx.close();
  });

  await attempt('B-12 numbering cut short finishes on the next open with the same numbers, and a second open writes nothing', async () => {
    const bad = [];
    const order = Object.keys(shownBefore).sort((a, b) => shownBefore[a] - shownBefore[b]);
    const half = JSON.parse(JSON.stringify(seed));
    order.slice(0, 10).forEach(id => { half['payments/' + id].receiptNo = shownBefore[id]; }); // the first run stopped after 10
    ({ ctx, page } = await open({}, half)); await settle(page, 600);
    const st = await storeOf(page);
    order.forEach(id => { if (st['payments/' + id].receiptNo !== shownBefore[id]) bad.push(`${id}: ${st['payments/' + id].receiptNo}, not ${shownBefore[id]}`); });
    const w1 = await payWrites(page);
    if (w1.length !== 15 || w1.some(w => w.startsWith('set payments/'))) bad.push(`second run wrote ${w1.length}: ${w1.slice(0, 3).join(', ')}`);
    await ctx.close();
    ({ ctx, page } = await open({}, st)); await settle(page, 600);
    const w2 = await payWrites(page);
    if (w2.length) bad.push(`a further open wrote ${w2.join(', ')}`);
    check('B-12 numbering cut short finishes on the next open with the same numbers, and a second open writes nothing', !bad.length, bad.slice(0, 4).join('; '));
    await ctx.close();
  });

  await attempt('B-12 if writing the numbers fails the app still works, shows no number as final, and finishes later', async () => {
    const bad = [];
    const c = await newContext({ viewport: { width: 1280, height: 900 }, timezoneId: 'Asia/Phnom_Penh' });
    await c.addInitScript({ path: path.join(__dirname, 'mock.js') }); await c.addInitScript(`window.__mockInit(${JSON.stringify(seed)}); window.__fail = { writes: 3 };`);
    await c.addInitScript(() => { const fixed = new Date('2026-10-27T20:30:00+07:00').getTime(); const D = Date; class FD extends D { constructor(...a) { super(...(a.length ? a : [fixed])); } static now() { return fixed; } } window.Date = FD; });
    const p = await c.newPage(); const pe = []; p.on('pageerror', e => pe.push(e.message));
    await p.goto(url + '#payments'); await p.waitForFunction(() => !document.querySelector('#view').textContent.includes('Loading your records'), null, { timeout: 5000 }); await settle(p, 600);
    const st = await storeOf(p), unnumbered = seedPays.filter(sp => !st['payments/' + sp.id].receiptNo).map(sp => sp.id);
    if (!unnumbered.length) bad.push('the failed writes left nothing unnumbered (test setup)');
    const t = unnumbered.length ? await receiptTitle(p, unnumbered[0]) : '';
    const card = unnumbered.length ? await p.evaluate(id => { document.querySelector(`[data-act=receipt][data-id="${id}"]`).click(); const r = document.querySelector('.receipt-head').textContent; document.getElementById('sheet').close(); return r; }, unnumbered[0]) : '';
    if (/R-\d{4}/.test(t) || /R-\d{4}/.test(card) || !/not saved yet/.test(card)) bad.push(`an unnumbered payment's receipt: "${t}" / "${card}"`);
    if (pe.length || !(await p.evaluate(() => document.querySelectorAll('#view .row').length))) bad.push(`the app broke: ${pe.join(', ')}`);
    await p.evaluate(async () => { window.__fail = {}; const db = await window.claude.use('db'); await db.doc('borrowers/bexrithy').update({ notes: 'Synced (test)' }); }); await settle(p, 600); // the connection is back: any later update tries again
    const st2 = await storeOf(p);
    seedPays.forEach(sp => { if (st2['payments/' + sp.id].receiptNo !== shownBefore[sp.id]) bad.push(`${sp.id} later: ${st2['payments/' + sp.id].receiptNo}`); });
    check('B-12 if writing the numbers fails the app still works, shows no number as final, and finishes later', !bad.length, bad.slice(0, 4).join('; '));
    await c.close();
  });

  await attempt('B-17 the Reminder and Receipt dialogs close with Done or the X only; other dialogs keep Cancel', async () => {
    ({ ctx, page } = await open());
    const bad = [];
    const buttons = () => page.evaluate(() => [...document.querySelectorAll('#sheet button')].filter(b => b.getClientRects().length).map(b => b.textContent.trim() || b.getAttribute('aria-label')));
    await go(page, 'loan-lex4'); await page.click('.sec-head [data-act=remind][data-loan=lex4]'); await settle(page);
    let b = await buttons(); if (b.includes('Cancel') || !b.includes('Done') || !b.includes('Close')) bad.push(`Reminder: ${b.join(', ')}`);
    await page.click('#sheet .sheet-head [data-close]'); await settle(page);
    await go(page, 'payments'); await page.click('.row:first-child summary'); await page.click('.row:first-child [data-act=receipt]'); await settle(page);
    b = await buttons(); if (b.includes('Cancel') || !b.includes('Done') || !b.includes('Close')) bad.push(`Receipt: ${b.join(', ')}`);
    await page.click('#sheet button[type=submit]'); await settle(page);
    await go(page, 'loan-lex4'); await page.click('.head-actions [data-act=pay]'); await settle(page);
    b = await buttons(); if (!b.includes('Cancel')) bad.push(`Record payment lost Cancel: ${b.join(', ')}`);
    check('B-17 the Reminder and Receipt dialogs close with Done or the X only; other dialogs keep Cancel', !bad.length, bad.join('; '));
    await ctx.close();
  });

  await attempt('B-19 switching the reminder’s language keeps the text edited in each language, and switching back brings it back', async () => {
    ({ ctx, page } = await open());
    await go(page, 'loan-lex4'); await page.click('.sec-head [data-act=remind][data-loan=lex4]'); await settle(page);
    const text = () => page.evaluate(() => document.getElementById('m-text').value);
    await page.fill('#m-text', 'Edited in Khmer (test)');
    await page.click('#sheet input[name=lang][value=en]'); await settle(page, 60);
    const en0 = await text();
    await page.fill('#m-text', 'Edited in English (test)');
    await page.click('#sheet input[name=lang][value=km]'); await settle(page, 60); const km = await text();
    await page.click('#sheet input[name=lang][value=en]'); await settle(page, 60); const en = await text();
    check('B-19 switching the reminder’s language keeps the text edited in each language, and switching back brings it back', /^Hello /.test(en0) && km === 'Edited in Khmer (test)' && en === 'Edited in English (test)', JSON.stringify({ en0: en0.slice(0, 30), km, en }));
    await ctx.close();
  });

  await attempt('B-21 an English reminder one day late says “1 day ago”, with the standard message and with one saved in Settings', async () => {
    ({ ctx, page } = await open());
    const bad = [];
    await page.evaluate(async () => {
      const db = await window.claude.use('db'), at = '2026-10-27T00:00:00.000Z';
      await db.doc('borrowers/btest').set({ name: 'Test Borrower (example)', phone: '', phone2: '', address: '', idNumber: '', guarantorName: '', guarantorPhone: '', notes: '', createdAt: at, updatedAt: at, example: true });
      await db.doc('loans/ltest').set({ number: 9, borrowerId: 'btest', startDate: '2026-09-26', principal: 1000, rate: 0.02, termMonths: 6, notes: '', createdAt: at, updatedAt: at, example: true }); // first interest due 26 Oct: 1 day late
    });
    await settle(page);
    const english = async () => { await go(page, 'loan-ltest'); await page.click('.sec-head [data-act=remind]'); await settle(page); await page.click('#sheet input[name=lang][value=en]'); await settle(page, 60); const t = await page.evaluate(() => document.getElementById('m-text').value); await closeSheet(page); return t; };
    const std = await english();
    if (!/\(1 day ago\)/.test(std) || /1 days/.test(std)) bad.push(`standard: "${std}"`);
    await go(page, 'more'); await page.fill('#s-enlate', 'Hi {name}, {amount} on {loan} was due {due}, {days} days ago. (test)'); await press(page, '#tpl-form button[type=submit]'); await settle(page, 300);
    const saved = await english();
    if (!/, 1 day ago\./.test(saved) || /1 days/.test(saved)) bad.push(`saved in Settings: "${saved}"`);
    check('B-21 an English reminder one day late says “1 day ago”, with the standard message and with one saved in Settings', !bad.length, bad.join('; '));
    await ctx.close();
  });

  await attempt('B-23 the saved receipt image shows the whole of a long line, wrapped, as the screen does', async () => {
    ({ ctx, page } = await open());
    await page.evaluate(async () => {
      const db = await window.claude.use('db'), at = '2026-10-27T00:00:00.000Z';
      await db.doc('borrowers/btest').set({ name: 'Test Borrower (example)', phone: '', phone2: '', address: '', idNumber: '', guarantorName: '', guarantorPhone: '', notes: '', createdAt: at, updatedAt: at, example: true });
      await db.doc('loans/ltest').set({ number: 9, borrowerId: 'btest', startDate: '2026-06-01', principal: 1000, rate: 0.02, termMonths: 12, notes: '', createdAt: at, updatedAt: at, example: true });
      await db.doc('payments/ptest').set({ loanId: 'ltest', date: '2026-09-01', interest: 60, principal: 0, method: 'Cash', notes: '(test)', createdAt: at, updatedAt: at, example: true }); // three months of interest at once
    });
    await settle(page, 500);
    await go(page, 'loan-ltest'); await menuPress(page, '[data-act=receipt][data-id=ptest]');
    const shown = await page.evaluate(() => [...document.querySelectorAll('#sheet .receipt dd small')].map(x => x.textContent.trim()).sort((a, b) => b.length - a.length)[0] || '');
    await page.evaluate(() => { window.__drawn = []; const f = CanvasRenderingContext2D.prototype.fillText; CanvasRenderingContext2D.prototype.fillText = function (t, x, y) { window.__drawn.push({ t: String(t), x, w: this.measureText(String(t)).width, align: this.textAlign, cw: this.canvas.width / 2 }); return f.apply(this, arguments); }; });
    await page.click('#rc-img'); await settle(page, 800);
    const r = await page.evaluate(shown => { const d = window.__drawn || []; const starts = d.findIndex(x => shown.startsWith(x.t.replace(/…$/, '')) && x.t.length > 5); const lines = []; if (starts >= 0) for (const x of d.slice(starts)) { if (!shown.includes(x.t.replace(/…$/, ''))) break; lines.push(x); } return { lines: lines.map(x => x.t), cut: d.some(x => x.t.endsWith('…')), outside: lines.filter(x => (x.align === 'right' ? x.x - x.w : x.x) < 0 || (x.align === 'right' ? x.x : x.x + x.w) > x.cw).length }; }, shown);
    const joined = r.lines.join(' ');
    check('B-23 the saved receipt image shows the whole of a long line, wrapped, as the screen does', shown.length > 60 && joined === shown && !r.cut && !r.outside, JSON.stringify({ shown, drawn: r.lines, cut: r.cut, outside: r.outside }));
    await ctx.close();
  });

  await attempt('B-24 one action, one name: “Remind”, “Add follow-up” and “Show receipt” in buttons and menus', async () => {
    ({ ctx, page } = await open());
    const bad = [];
    const names = () => page.evaluate(() => [...document.querySelectorAll('#view button, #view a.btn, #view .menu button')].map(b => b.textContent.trim()));
    await go(page, 'loan-lex4');
    const onLoan = await names();
    for (const want of ['Remind', 'Add follow-up']) if (!onLoan.includes(want)) bad.push(`loan page has no “${want}”`);
    for (const old of ['Send reminder', 'Add follow-up note', 'Receipt']) if (onLoan.includes(old)) bad.push(`loan page still says “${old}”`);
    await go(page, 'payments');
    const onPays = await names();
    if (!onPays.includes('Show receipt') || onPays.includes('Receipt')) bad.push(`payments menu: ${[...new Set(onPays.filter(x => /receipt/i.test(x)))].join(', ')}`);
    check('B-24 one action, one name: “Remind”, “Add follow-up” and “Show receipt” in buttons and menus', !bad.length, bad.join('; '));
    await ctx.close();
  });

  // 15. Small leftovers (audit rows A-18, A-19, A-20, A-21, A-27, A-28, A-34, B-28, and four leftovers of earlier reports).
  const PHOTO = 'atest0000000000000000000000000001'; // a made-up photo: there is no such file, so here it fails to load
  const addPhoto = async p => { await p.evaluate(async id => { const db = await window.claude.use('db'); await db.doc('titles/tex4').update({ photos: [id] }); }, PHOTO); await settle(p, 200); };
  const TRANSPARENT = c => c === 'transparent' || /^rgba\(.*,\s*0\)$/.test(c);

  await attempt('A-18 in the photo viewer “Delete photo” is red, quieter than Close and kept apart from it; focus starts on Close', async () => {
    const bad = [];
    for (const width of [390, 1280]) for (const dark of [false, true]) {
      ({ ctx, page } = await open({ viewport: { width, height: 844 }, dark }));
      await addPhoto(page); await go(page, 'loan-lex4'); await press(page, '.thumb[data-id=tex4]');
      const r = await page.evaluate(() => {
        const del = document.querySelector('#lb-del'), close = document.querySelector('#lb-close');
        if (!del || !close) return null;
        const probe = document.createElement('span'); probe.style.color = 'var(--bad)'; document.body.append(probe); const red = getComputedStyle(probe).color; probe.remove();
        const a = del.getBoundingClientRect(), b = close.getBoundingClientRect(), cs = getComputedStyle(del), cc = getComputedStyle(close);
        return { red: cs.color === red, delBorder: cs.borderTopColor, delBg: cs.backgroundColor, closeBorder: cc.borderTopColor, gap: Math.abs(a.top - b.top) < 4 ? Math.round(b.left - a.right) : 'own line', focus: document.activeElement && document.activeElement.id };
      });
      const where = `${width} px${dark ? ' dark' : ''}`;
      if (!r) bad.push(`${where}: no Delete photo`);
      else if (!r.red || !TRANSPARENT(r.delBorder) || !TRANSPARENT(r.delBg) || TRANSPARENT(r.closeBorder) || (r.gap !== 'own line' && r.gap < 24) || r.focus !== 'lb-close') bad.push(`${where}: ${JSON.stringify(r)}`);
      await ctx.close();
    }
    check('A-18 in the photo viewer “Delete photo” is red, quieter than Close and kept apart from it; focus starts on Close', !bad.length, bad.join('; '));
  });

  await attempt('A-19 when typing stops in a search box, screen readers hear how many rows it shows; nothing changes on screen', async () => {
    ({ ctx, page } = await open());
    const bad = [];
    const heard = () => page.evaluate(() => [...document.querySelectorAll('[role=status], [role=alert], [aria-live]')].filter(e => !e.closest('#view') && e.id !== 'toast').map(e => e.textContent.trim()).filter(Boolean).join(' | '));
    for (const [h, sel, q, rows, noun] of [['loans', '#loan-q', 'L-00', '#view .list > .row', 'loan'], ['titles', '#title-q', 'EX-04', '#view .stack > .title-card', 'collateral record'], ['borrowers', '#borrower-q', 'zzz', '#view .list > .row', 'borrower'], ['payments', '#pay-q', 'cash', '#view [role=listitem]', 'payment']]) {
      await go(page, h); await page.focus(sel); await page.keyboard.type(q, { delay: 120 });
      const box = { mask: [page.locator(sel).locator('xpath=..')] }; // the box's row: its text cursor and focus ring change by a pixel, on main too
      const mid = await heard(), still = await page.screenshot(box);
      await settle(page, 1100);
      const end = await heard(), after = await page.screenshot(box), n = await page.locator(rows).count();
      const want = n ? `${n} ${noun}${n === 1 ? '' : 's'} found.` : `No ${noun}s found.`;
      if (mid || end !== want || !still.equals(after)) bad.push(`${h}: while typing "${mid}", then "${end}" (want "${want}")${still.equals(after) ? '' : ', the screen changed'}`);
    }
    check('A-19 when typing stops in a search box, screen readers hear how many rows it shows; nothing changes on screen', !bad.length, bad.join('; '));
    await ctx.close();
  });

  await attempt('A-20 placeholder text is at least 4.5:1 in light and dark, and still fainter than typed text', async () => {
    const bad = [];
    for (const dark of [false, true]) {
      ({ ctx, page } = await open({ dark }));
      for (const [h, sel] of [['loans', '#loan-q'], ['more', '#s-biz']]) {
        await go(page, h);
        const r = await page.evaluate(sel => {
          const rgb = c => c.match(/[\d.]+/g).slice(0, 3).map(Number);
          const lum = c => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; const [r, g, b] = rgb(c); return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
          const ratio = (a, b) => { const x = lum(a), y = lum(b); return Math.round((Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) * 100) / 100; };
          const i = document.querySelector(sel), ph = getComputedStyle(i, '::placeholder'), cs = getComputedStyle(i);
          return { placeholder: ratio(ph.color, cs.backgroundColor), opacity: ph.opacity, typed: ratio(cs.color, cs.backgroundColor) };
        }, sel);
        if (!(r.placeholder >= 4.5) || r.opacity !== '1' || !(r.placeholder < r.typed)) bad.push(`${dark ? 'dark' : 'light'} ${sel}: ${JSON.stringify(r)}`);
      }
      await ctx.close();
    }
    check('A-20 placeholder text is at least 4.5:1 in light and dark, and still fainter than typed text', !bad.length, bad.join('; '));
  });

  await attempt('A-21 choosing “+ Add new borrower” in New loan leaves focus on the list; the new fields come next in Tab order', async () => {
    ({ ctx, page } = await open({ hash: '#loans' }));
    await page.click('.page-head [data-act=new-loan]'); await settle(page);
    await page.focus('#l-borrower'); await page.selectOption('#l-borrower', '__new'); await settle(page);
    const after = await page.evaluate(() => ({ focus: document.activeElement.id, shown: !document.querySelector('#l-newb').hidden }));
    await page.keyboard.press('Tab');
    const next = await page.evaluate(() => document.activeElement.id);
    check('A-21 choosing “+ Add new borrower” in New loan leaves focus on the list; the new fields come next in Tab order', after.focus === 'l-borrower' && after.shown && next === 'l-bname', JSON.stringify({ ...after, next }));
    await ctx.close();
  });

  await attempt('A-27 a photo that can’t be loaded says so, on its square and in the photo viewer', async () => {
    ({ ctx, page } = await open({ viewport: { width: 390, height: 844 } }));
    await addPhoto(page); await go(page, 'loan-lex4'); await settle(page, 300);
    const sq = await page.evaluate(() => {
      const t = document.querySelector('.thumb[data-id=tex4]'), s = t && [...t.querySelectorAll('*')].find(e => e.children.length === 0 && e.textContent.trim() && e.getClientRects().length);
      if (!s) return { text: t ? t.innerText.trim() : 'no square' };
      const a = t.getBoundingClientRect(), b = s.getBoundingClientRect();
      return { text: t.innerText.trim(), fits: b.left >= a.left && b.right <= a.right && b.top >= a.top && b.bottom <= a.bottom && s.scrollWidth <= s.clientWidth + 1 && s.scrollHeight <= s.clientHeight + 1 };
    });
    const ax = await axOf(page, '.thumb[data-id=tex4]');
    await press(page, '.thumb[data-id=tex4]'); await settle(page, 300);
    const big = await page.evaluate(() => { const f = document.querySelector('#lightbox figure'); const e = [...f.querySelectorAll('*')].find(x => x.children.length === 0 && /couldn’t be loaded/.test(x.textContent)); return { text: e ? e.textContent.trim() : '', h: e ? Math.round(e.getBoundingClientRect().height) : 0 }; });
    const ok = sq.text === 'Photo couldn’t be loaded' && sq.fits && /couldn’t be loaded/.test(ax.description) && big.text === 'Photo couldn’t be loaded' && big.h >= 100;
    check('A-27 a photo that can’t be loaded says so, on its square and in the photo viewer', ok, JSON.stringify({ sq, heard: ax && `${ax.name} / ${ax.description}`, big }));
    await ctx.close();
  });

  await attempt('A-28 an empty Payments screen gives the next step: “Record payment”, or create a loan first', async () => {
    const noPays = Object.fromEntries(Object.entries(seed).filter(([k]) => !k.startsWith('payments/')));
    const noLoans = Object.fromEntries(Object.entries(noPays).filter(([k]) => !/^(loans|titles|followups)\//.test(k)));
    ({ ctx, page } = await open({ hash: '#payments' }, noPays));
    const a = await page.textContent('#view .calm'), btn = await page.textContent('#view .page-head [data-act=pay]');
    await ctx.close();
    ({ ctx, page } = await open({ hash: '#payments' }, noLoans));
    const b = await page.textContent('#view .calm');
    await ctx.close();
    check('A-28 an empty Payments screen gives the next step: “Record payment”, or create a loan first', btn.trim() === 'Record payment' && a.includes('“Record payment”') && !/loan first/i.test(a) && /create a loan first/i.test(b), `with loans: "${a}"; without: "${b}"`);
  });

  await attempt('A-34 an “add” dialog’s save button has the name of the button that opens it; New loan and edits keep theirs', async () => {
    ({ ctx, page } = await open());
    const bad = [];
    const submit = () => page.evaluate(() => document.querySelector('#sheet button[type=submit]').textContent.trim());
    for (const [want, h, opener, menu] of [['Record payment', 'loan-lex4', '.head-actions [data-act=pay]'], ['Add collateral', 'loan-lex4', '.sec-head [data-act=add-title]'], ['Add follow-up', 'loan-lex4', '.sec-head [data-act=add-fu]'], ['Create loan', 'loans', '.page-head [data-act=new-loan]'], ['Save changes', 'loan-lex4', '[data-act=edit-title][data-id=tex4]', true], ['Save changes', 'loan-lex4', '[data-act=edit-fu][data-id=fex1]', true]]) {
      await go(page, h);
      const name = (await page.textContent(opener)).trim();
      if (menu) await menuPress(page, opener); else { await page.click(opener); await settle(page); }
      const got = await submit();
      if (got !== want || (!menu && want !== 'Create loan' && name !== want)) bad.push(`“${name}” opens a dialog saved with “${got}” (want “${want}”)`);
      await closeSheet(page);
    }
    check('A-34 an “add” dialog’s save button has the name of the button that opens it; New loan and edits keep theirs', !bad.length, bad.join('; '));
    await ctx.close();
  });

  await attempt('B-28 the borrower record has “Edit borrower” in its More menu, above Delete, as the loan record does', async () => {
    ({ ctx, page } = await open({ hash: '#borrower-bexsophea' }));
    const r = await page.evaluate(() => { const head = document.querySelector('.head-actions'); return { buttons: [...head.querySelectorAll(':scope > .btn')].map(b => b.textContent.trim()), menu: [...head.querySelectorAll('.menu > *')].map(e => (e.localName === 'hr' ? '—' : e.textContent.trim())) }; });
    await go(page, 'loan-lex4');
    const loan = await page.evaluate(() => [...document.querySelectorAll('.head-actions .menu > *')].map(e => (e.localName === 'hr' ? '—' : e.textContent.trim())).slice(-3));
    await go(page, 'borrower-bexsophea'); await menuPress(page, '[data-act=edit-borrower]');
    const title = await page.textContent('#sheet-title');
    check('B-28 the borrower record has “Edit borrower” in its More menu, above Delete, as the loan record does', !r.buttons.includes('Edit borrower') && r.menu.join() === 'Edit borrower,—,Delete borrower' && loan.join() === 'Edit loan,—,Delete loan' && title === 'Edit borrower', JSON.stringify({ ...r, loan, title }));
    await ctx.close();
  });

  await attempt('Leftover: each collateral card’s “Mark as returned” and “More collateral actions” say which title they are for; the screen stays the same', async () => {
    ({ ctx, page } = await open({ hash: '#titles' }));
    const cards = await page.evaluate(() => [...document.querySelectorAll('#view .title-card')].map(c => ({ id: c.querySelector('[data-act=edit-title]').dataset.id, no: c.querySelector('.deed').textContent.trim(), text: c.querySelector('[data-act=return-title]') && c.querySelector('[data-act=return-title]').innerText.trim() })));
    const bad = [], names = [];
    for (const c of cards) {
      const ret = await axOf(page, `[data-act=return-title][data-id="${c.id}"]`), more = await axOf(page, `details.menu-wrap:has([data-id="${c.id}"]) > summary`);
      for (const [x, start] of [[ret, 'Mark as returned'], [more, 'More collateral actions']]) {
        if (!x) continue;
        names.push(x.name);
        if (!x.name.startsWith(start) || !x.name.includes(c.no)) bad.push(`${c.no}: "${x.name}"`);
      }
      if (c.text !== null && c.text !== 'Mark as returned') bad.push(`${c.no}: shows "${c.text}"`);
    }
    if (cards.length < 2 || new Set(names).size !== names.length) bad.push(`names repeat: ${names.join(' | ')}`);
    check('Leftover: each collateral card’s “Mark as returned” and “More collateral actions” say which title they are for; the screen stays the same', !bad.length, bad.join('; '));
    await ctx.close();
  });

  await attempt('Leftover: the Dashboard’s greyed-out “Export to Excel” says why, as “Save as image” does', async () => {
    const at = '2026-10-27T00:00:00.000Z';
    const s2 = { ...seed, 'settings/main': { ...(seed['settings/main'] || {}), lastExportAt: '' },
      'borrowers/btest': { name: 'Test Borrower (test)', phone: '', phone2: '', address: '', idNumber: '', guarantorName: '', guarantorPhone: '', notes: '', createdAt: at, updatedAt: at },
      'loans/ltest': { number: 9, borrowerId: 'btest', startDate: '2026-06-01', principal: 1000, rate: 0.02, termMonths: 12, notes: '(test)', createdAt: at, updatedAt: at } }; // not a sample: the backup banner shows
    const c = await newContext({ viewport: { width: 1280, height: 900 }, timezoneId: 'Asia/Phnom_Penh' });
    await c.addInitScript({ path: path.join(__dirname, 'mock.js') });
    await c.addInitScript(`window.__mockInit(${JSON.stringify(s2)}); window.__noCaps = ['downloads'];`);
    await c.addInitScript(() => { const fixed = new Date('2026-10-27T20:30:00+07:00').getTime(); const D = Date; class FD extends D { constructor(...a) { super(...(a.length ? a : [fixed])); } static now() { return fixed; } } window.Date = FD; });
    const p = await c.newPage(); p.on('pageerror', e => errors.push('pageerror: ' + e.message));
    await p.goto(url); await p.waitForFunction(() => !document.querySelector('#view').textContent.includes('Loading your records'), null, { timeout: 5000 }); await settle(p, 200);
    const r = await p.evaluate(() => { const b = document.querySelector('.banner [data-act=export]'); return b ? { disabled: b.disabled, hints: [...b.closest('.banner').querySelectorAll('.hint')].filter(h => h.getClientRects().length).map(h => h.textContent) } : null; });
    const ax = r && await axOf(p, '.banner [data-act=export]');
    check('Leftover: the Dashboard’s greyed-out “Export to Excel” says why, as “Save as image” does', !!r && r.disabled && r.hints.includes('Export is available when this page is open in Claude.') && /available when this page is open in Claude/.test(ax.description), JSON.stringify({ ...r, heard: ax && ax.description }));
    await c.close();
  });

  await attempt('Leftover: “Undo return” says what it is doing while it works, as the deletes do', async () => {
    ({ ctx, page } = await open());
    await page.evaluate(async () => { const db = await window.claude.use('db'); await db.doc('titles/tex1').update({ status: 'Returned', returnedDate: '2026-10-20', returnedTo: 'Owner (test)', returnNote: '' }); });
    await go(page, 'loan-lex1'); await page.evaluate(() => { window.__slow = { writes: 600 }; });
    await press(page, '[data-act=unreturn-title][data-id=tex1]');
    await page.focus('#ask-yes'); await page.keyboard.press('Enter'); await settle(page, 200);
    const mid = await page.evaluate(() => { const d = document.querySelector('#ask'); return d.open ? { text: d.querySelector('#ask-yes').textContent, disabled: d.querySelector('#ask-yes').disabled, cancelOff: d.querySelector('#ask-no').disabled } : { open: false }; });
    await page.waitForFunction(() => !document.querySelector('#ask').open, null, { timeout: 20000 });
    await page.waitForFunction(() => document.getElementById('toast').textContent === 'Return undone', null, { timeout: 20000 }).catch(() => {});
    const end = await page.evaluate(() => ({ toast: document.getElementById('toast').textContent, status: window.__store.get('titles/tex1').status }));
    check('Leftover: “Undo return” says what it is doing while it works, as the deletes do', mid.text === 'Undoing…' && mid.disabled && mid.cancelOff && end.toast === 'Return undone' && end.status === 'Held', JSON.stringify({ mid, ...end }));
    await ctx.close();
  });

  await attempt('Leftover: on a very short screen (a window at 400 %) the header scrolls away with the page; phones and computers keep it in place', async () => {
    const bad = [];
    for (const [w, h, stays] of [[320, 180, false], [480, 240, false], [320, 568, true], [390, 844, true], [667, 320, true], [844, 390, true], [1280, 800, true]]) {
      ({ ctx, page } = await open({ viewport: { width: w, height: h } }));
      await page.evaluate(() => window.scrollTo(0, 300)); await settle(page, 200);
      const r = await page.evaluate(() => { const t = document.querySelector('.top').getBoundingClientRect(), tabs = document.querySelector('.tabs'); return { top: Math.round(t.top), bottom: Math.round(t.bottom), scrolled: Math.round(scrollY), pad: getComputedStyle(document.documentElement).getPropertyValue('--top-h').trim(), tabsFixed: getComputedStyle(tabs).position === 'fixed', tabsBottom: Math.round(tabs.getBoundingClientRect().bottom) }; });
      const phone = w <= 560;
      if (r.scrolled < 100) bad.push(`${w}×${h}: the page did not scroll`);
      else if ((stays ? r.top !== 0 || r.pad === '0px' : r.bottom > 0 || r.pad !== '0px') || (phone && (!r.tabsFixed || r.tabsBottom !== h))) bad.push(`${w}×${h}: ${JSON.stringify(r)}`);
      await ctx.close();
    }
    check('Leftover: on a very short screen (a window at 400 %) the header scrolls away with the page; phones and computers keep it in place', !bad.length, bad.join('; '));
  });

  // 16. Numbers and money (rows 1 to 4). Made-up records are marked "(test)".
  const AT = '2026-10-27T00:00:00.000Z';
  const fmtMoney = n => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(n).replace('$', '').replace(/\.00$/, ''); // the app's money style without "$"
  const madeUp = p => p.evaluate(async at => {
    const db = await window.claude.use('db');
    await db.doc('loans/ltest').set({ number: 9, borrowerId: 'bexmalis', startDate: '2026-06-01', principal: 12345.67, rate: 0.0275, termMonths: 12, notes: 'Made-up loan (test)', createdAt: at, updatedAt: at });
    await db.doc('payments/ptest').set({ loanId: 'ltest', date: '2026-08-01', interest: 240.5, principal: 1000, method: 'Cash', notes: 'Made-up payment (test)', createdAt: at, updatedAt: at });
  }, AT);
  const storeDoc = (p, path) => p.evaluate(path => window.__store.get(path), path);
  const valueOf = (p, sel) => p.inputValue(sel);
  const askOpen = p => p.evaluate(() => document.querySelector('#ask').open);
  const leave = async (p, sel, typed) => { await p.click(sel); await p.keyboard.press('Control+A'); await p.keyboard.press('Delete'); if (typed) await p.keyboard.type(typed); const mid = await p.inputValue(sel); await p.keyboard.press('Tab'); await settle(p, 60); return { mid, after: await p.inputValue(sel) }; };

  await attempt('Numbers row 1: typed numbers are read as decided, in the forms and their previews; Khmer digits count; any other comma is refused', async () => {
    ({ ctx, page } = await open());
    const bad = [];
    await go(page, 'loan-lex4'); await page.click('.head-actions [data-act=pay]'); await settle(page);
    const cases = [['2,50', '$2.50'], ['150,75', '$150.75'], ['2,5', '$2.50'], ['1,500', '$1,500'], ['1,500.50', '$1,500.50'], ['1,234,567', '$1,234,567'], ['0,125', null], ['1,50,000', null], ['1.500,50', null], ['1,500,50', null],
      ['១២៥០', '$1,250'], ['១,២៥០.៥០', '$1,250.50'], ['1500.', '$1,500'], ['1500,', '$1,500'], ['$1,500', '$1,500'], [' 1 500 ', '$1,500'], ['1500', '$1,500'], ['.5', '$0.50']];
    for (const [typed, want] of cases) {
      await page.fill('#p-prin', ''); await page.fill('#p-int', typed);
      const t = await page.textContent('#p-sum');
      const got = /must be numbers/.test(t) ? null : (t.match(/Total amount: (\$[\d,]+(?:\.\d+)?)/) || [])[1] || '?';
      if (got !== want) bad.push(`payment preview "${typed}" → ${got} (want ${want})`);
    }
    await closeSheet(page);
    await go(page, 'loans'); await page.click('.page-head [data-act=new-loan]'); await settle(page);
    for (const [amount, rate, term, want] of [['1,000', '2,5', '១២', /Monthly interest: \$25 on the full principal\..*matures 1 Nov 2027/], ['1,000', '0,125', '', /^Enter the date, principal and rate/], ['២,៥០០', '២', '', /Monthly interest: \$50 on/]]) {
      await page.fill('#l-start', '2026-11-01'); await page.fill('#l-amount', amount); await page.fill('#l-rate', rate); await page.fill('#l-term', term);
      const t = (await page.textContent('#l-preview')).replace(/\s+/g, ' ').trim();
      if (!want.test(t)) bad.push(`loan preview ${amount} at ${rate}% for ${term || 'no'} months: "${t}"`);
    }
    check('Numbers row 1: typed numbers are read as decided, in the forms and their previews; Khmer digits count; any other comma is refused', !bad.length, bad.join('; '));
    await ctx.close();
  });

  await attempt('Numbers row 1: a made-up payment typed “2,50” and a made-up loan at “2,5” % are stored as 2.5 and 0.025; a refused number saves nothing', async () => {
    ({ ctx, page } = await open());
    const bad = [];
    await go(page, 'loan-lex4'); await page.click('.head-actions [data-act=pay]'); await settle(page);
    await page.fill('#p-prin', ''); await page.fill('#p-int', '2,50'); await page.fill('#p-notes', 'Decimal comma (test)'); await page.uncheck('#p-receipt'); await page.click('#sheet button[type=submit]'); await settle(page, 500);
    const pay = await page.evaluate(() => [...window.__store.values()].filter(v => v.notes === 'Decimal comma (test)').map(v => [v.interest, v.principal]));
    if (JSON.stringify(pay) !== '[[2.5,0]]') bad.push(`payment stored ${JSON.stringify(pay)}`);
    await go(page, 'loans'); await page.click('.page-head [data-act=new-loan]'); await settle(page);
    await page.selectOption('#l-borrower', 'bexmalis'); await page.fill('#l-amount', '1,000'); await page.fill('#l-rate', '2,5'); await page.fill('#l-term', '១២'); await page.fill('#l-notes', 'Decimal comma rate (test)'); await page.uncheck('#l-hastitle');
    await page.click('#sheet button[type=submit]'); await settle(page, 500);
    const loanErr = await page.evaluate(() => { const d = document.querySelector('#sheet'); const e = d.open && d.querySelector('.field-error:not(:empty), .form-error:not(:empty)'); return e ? e.textContent.trim() : ''; });
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach(d => d.close())); await settle(page, 80); // a form that refused stays open
    const loan = await page.evaluate(() => [...window.__store.values()].filter(v => v.notes === 'Decimal comma rate (test)').map(v => [v.principal, v.rate, v.termMonths]));
    if (loanErr) bad.push(`the loan was refused: "${loanErr}"`);
    if (JSON.stringify(loan) !== '[[1000,0.025,12]]') bad.push(`loan stored ${JSON.stringify(loan)}`);
    // Refused: the form shows its usual error and nothing is written.
    const writes = () => page.evaluate(() => window.__writes.length);
    for (const [what, h, opener, fill, field] of [
      ['payment “1,500,50”', 'loan-lex4', '.head-actions [data-act=pay]', async () => { await page.fill('#p-prin', ''); await page.fill('#p-int', '1,500,50'); }, '#p-int'],
      ['loan rate “0,125”', 'loans', '.page-head [data-act=new-loan]', async () => { await page.selectOption('#l-borrower', 'bexmalis'); await page.fill('#l-amount', '1000'); await page.fill('#l-rate', '0,125'); await page.uncheck('#l-hastitle'); }, '#l-rate'],
      ['collateral value “1.500,50”', 'loan-lex4', '.sec-head [data-act=add-title]', async () => { await page.fill('#t-no', 'EX-TEST-1 (test)'); await page.fill('#t-value', '1.500,50'); }, '#t-value']]) {
      await go(page, h); await page.click(opener); await settle(page); await fill();
      const n0 = await writes(); await page.click('#sheet button[type=submit]'); await settle(page, 300);
      const r = await page.evaluate(sel => { const f = document.querySelector('#sheet').open && document.querySelector(sel); return { open: document.querySelector('#sheet').open, invalid: f ? f.getAttribute('aria-invalid') : 'form closed' }; }, field);
      if (!r.open || r.invalid !== 'true' || (await writes()) !== n0) bad.push(`${what}: ${JSON.stringify({ ...r, writes: (await writes()) - n0 })}`);
      await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach(d => d.close())); await settle(page, 80); // the form, or a receipt if it saved
    }
    await go(page, 'more'); await page.fill('#s-rate', '1,50,000'); const n0 = await writes(); await page.click('#settings-form button[type=submit]'); await settle(page, 300);
    const st = await page.evaluate(() => document.querySelector('#s-rate').getAttribute('aria-invalid'));
    if (st !== 'true' || (await writes()) !== n0) bad.push(`Settings rate “1,50,000”: invalid=${st}, writes ${(await writes()) - n0}`);
    check('Numbers row 1: a made-up payment typed “2,50” and a made-up loan at “2,5” % are stored as 2.5 and 0.025; a refused number saves nothing', !bad.length, bad.join('; '));
    await ctx.close();
  });

  await attempt('Numbers row 2: money, rate, term and land area boxes are right-aligned in even-width digits, “$” at the left; phone, ID and title number boxes unchanged', async () => {
    ({ ctx, page } = await open());
    const bad = [];
    const look = sels => page.evaluate(sels => sels.map(sel => { const i = document.querySelector(sel), cs = getComputedStyle(i), d = i.parentElement.querySelector(':scope > span'); return { sel, align: cs.textAlign, nums: cs.fontVariantNumeric, dollarLeft: d ? d.getBoundingClientRect().left - i.getBoundingClientRect().left < 20 : null }; }), sels);
    const num = r => { if (r.align !== 'right' || !/tabular-nums/.test(r.nums) || r.dollarLeft === false) bad.push(JSON.stringify(r)); };
    const plain = r => { if (r.align === 'right' || /tabular-nums/.test(r.nums)) bad.push('changed: ' + JSON.stringify(r)); };
    await go(page, 'loans'); await page.click('.page-head [data-act=new-loan]'); await settle(page); await page.selectOption('#l-borrower', '__new');
    (await look(['#l-amount', '#l-rate', '#l-term', '#lt-size', '#lt-value'])).forEach(num);
    (await look(['#lb-phone', '#lb-phone2', '#lb-idn', '#lt-no'])).forEach(plain);
    await closeSheet(page);
    await go(page, 'loan-lex4'); await page.click('.head-actions [data-act=pay]'); await settle(page); (await look(['#p-int', '#p-prin'])).forEach(num); await closeSheet(page);
    await page.click('.sec-head [data-act=add-fu]'); await settle(page); (await look(['#f-pamt'])).forEach(num); await closeSheet(page);
    await go(page, 'more'); (await look(['#s-rate'])).forEach(num); (await look(['#s-bizphone'])).forEach(plain);
    check('Numbers row 2: money, rate, term and land area boxes are right-aligned in even-width digits, “$” at the left; phone, ID and title number boxes unchanged', !bad.length, bad.join('; '));
    await ctx.close();
  });

  await attempt('Numbers row 2: money boxes show thousands commas when a form opens, when a quick button fills them and when the person leaves, never while typing; rate and land area boxes get a decimal point', async () => {
    ({ ctx, page } = await open());
    await madeUp(page); await settle(page, 200);
    const bad = [];
    const want = (what, got, w) => { if (got !== w) bad.push(`${what}: "${got}" (want "${w}")`); };
    await go(page, 'loan-ltest'); await menuPress(page, '[data-act=edit-loan][data-id=ltest]');
    want('saved principal 12345.67', await valueOf(page, '#l-amount'), '12,345.67'); want('saved rate', await valueOf(page, '#l-rate'), '2.75');
    await closeSheet(page);
    await menuPress(page, '[data-act=edit-pay][data-id=ptest]');
    want('saved interest 240.5', await valueOf(page, '#p-int'), '240.50'); want('saved principal 1000', await valueOf(page, '#p-prin'), '1,000');
    await closeSheet(page);
    await go(page, 'loan-lex4'); await page.click('.head-actions [data-act=pay]'); await settle(page);
    await page.click('[data-fill=payoff]'); await settle(page, 60);
    const q = await page.evaluate(() => document.querySelector('[data-fill=payoff]').textContent);
    const prin = await valueOf(page, '#p-prin');
    if (!/^\d{1,3}(,\d{3})+(\.\d{2})?$/.test(prin)) bad.push(`Full payoff (${q}) fills principal "${prin}"`);
    await page.click('[data-fill=owed]').catch(() => {}); await settle(page, 60);
    for (const [typed, w] of [['5000', '5,000'], ['1234.5', '1,234.50'], ['2,50', '2.50'], ['១២៥០', '1,250'], ['', ''], ['abc', 'abc'], ['1,50,000', '1,50,000']]) {
      const r = await leave(page, '#p-int', typed);
      if (r.mid !== typed) bad.push(`“${typed}” changed while typing: "${r.mid}"`);
      want(`leaving “${typed}”`, r.after, w);
    }
    await closeSheet(page);
    await go(page, 'loans'); await page.click('.page-head [data-act=new-loan]'); await settle(page);
    want('leaving rate “2,5”', (await leave(page, '#l-rate', '2,5')).after, '2.5');
    want('leaving rate “3”', (await leave(page, '#l-rate', '3')).after, '3');
    want('leaving land area “96,5”', (await leave(page, '#lt-size', '96,5')).after, '96.5');
    want('leaving land area “1,500”', (await leave(page, '#lt-size', '1,500')).after, '1,500');
    want('leaving collateral value “25000”', (await leave(page, '#lt-value', '25000')).after, '25,000');
    await closeSheet(page);
    await go(page, 'more'); want('leaving Settings rate “2,5”', (await leave(page, '#s-rate', '2,5')).after, '2.5');
    check('Numbers row 2: money boxes show thousands commas when a form opens, when a quick button fills them and when the person leaves, never while typing; rate and land area boxes get a decimal point', !bad.length, bad.join('; '));
    await ctx.close();
  });

  await attempt('Numbers row 2: reformatting is not an edit: opening a form or going in and out of its boxes asks no “Discard changes?” and marks nothing “Not saved”; a real edit still does', async () => {
    ({ ctx, page } = await open());
    await madeUp(page); await settle(page, 200);
    const bad = [];
    const through = async sels => { for (const sel of sels) { await page.click(sel); await page.keyboard.press('Tab'); await settle(page, 40); } };
    const cancelled = async what => { await page.click('#sheet .sheet-foot [data-close]'); await settle(page, 120); const r = { ask: await askOpen(page), open: await page.evaluate(() => document.querySelector('#sheet').open) }; if (r.ask || r.open) { bad.push(`${what}: ${JSON.stringify(r)}`); if (r.ask) await page.click('#ask-yes'); await settle(page, 80); } };
    await go(page, 'loan-ltest'); await menuPress(page, '[data-act=edit-loan][data-id=ltest]');
    const shown = await valueOf(page, '#l-amount'); if (shown !== '12,345.67') bad.push(`Edit loan shows "${shown}"`);
    await through(['#l-amount', '#l-rate', '#l-term']); await cancelled('Edit loan, in and out of each box');
    await menuPress(page, '[data-act=edit-pay][data-id=ptest]'); await through(['#p-int', '#p-prin']); await cancelled('Edit payment, in and out of each box');
    await go(page, 'loan-lex4'); await page.click('.head-actions [data-act=pay]'); await settle(page); await through(['#p-int', '#p-prin']); await cancelled('Record payment, filled by a quick button');
    await page.click('.sec-head [data-act=add-title]'); await settle(page); await through(['#t-size', '#t-value']); await cancelled('Add collateral, empty boxes');
    await go(page, 'more'); await through(['#s-rate']);
    if (await page.evaluate(() => !document.querySelector('#settings-form-unsaved').hidden)) bad.push('Settings: “Not saved” after going in and out of the rate box');
    // A real edit still counts.
    await go(page, 'loan-ltest'); await menuPress(page, '[data-act=edit-loan][data-id=ltest]'); await page.click('#l-amount'); await page.keyboard.press('End'); await page.keyboard.type('1'); await page.keyboard.press('Tab');
    await page.click('#sheet .sheet-foot [data-close]'); await settle(page, 120);
    if (!(await askOpen(page))) bad.push('a real edit in Edit loan did not ask “Discard changes?”'); else { await page.click('#ask-yes'); await settle(page, 80); }
    await go(page, 'more'); await leave(page, '#s-rate', '2,5');
    if (await page.evaluate(() => document.querySelector('#settings-form-unsaved').hidden)) bad.push('Settings: a real edit of the rate is not marked “Not saved”');
    check('Numbers row 2: reformatting is not an edit: opening a form or going in and out of its boxes asks no “Discard changes?” and marks nothing “Not saved”; a real edit still does', !bad.length, bad.join('; '));
    await ctx.close();
  });

  await attempt('Numbers row 2: a saved loan and saved payments, opened and saved without changes, keep their amounts and rate; Enter in a box saves the number typed', async () => {
    ({ ctx, page } = await open());
    await madeUp(page); await settle(page, 200);
    const bad = [];
    const pick = (d, keys) => JSON.stringify(keys.map(k => d[k]));
    const L = ['principal', 'rate', 'termMonths', 'startDate'], P = ['interest', 'principal', 'date', 'loanId'];
    const shown = [];
    for (const [h, id] of [['loan-ltest', 'ltest'], ['loan-lex4', 'lex4']]) {
      const before = pick(await storeDoc(page, 'loans/' + id), L);
      await go(page, h); await menuPress(page, `[data-act=edit-loan][data-id=${id}]`); shown.push(await valueOf(page, '#l-amount')); await page.click('#sheet button[type=submit]'); await settle(page, 400);
      const after = pick(await storeDoc(page, 'loans/' + id), L);
      if (before !== after) bad.push(`loan ${id}: ${before} → ${after}`);
    }
    for (const [h, id] of [['loan-ltest', 'ptest'], ['loan-lex4', 'pex24']]) {
      const before = pick(await storeDoc(page, 'payments/' + id), P);
      await go(page, h); await menuPress(page, `[data-act=edit-pay][data-id=${id}]`); shown.push(await valueOf(page, '#p-int'), await valueOf(page, '#p-prin')); await page.click('#sheet button[type=submit]'); await settle(page, 400);
      const after = pick(await storeDoc(page, 'payments/' + id), P);
      if (before !== after) bad.push(`payment ${id}: ${before} → ${after}`);
    }
    if (shown.join(' | ') !== '12,345.67 | 12,000 | 240.50 | 1,000 | 240 | 2,000') bad.push(`boxes showed ${shown.join(' | ')}`);
    // Enter inside a box, without leaving it first.
    await go(page, 'loan-lex4'); await page.click('.head-actions [data-act=pay]'); await settle(page);
    await page.fill('#p-prin', ''); await page.fill('#p-notes', 'Enter in the box (test)'); await page.uncheck('#p-receipt');
    await page.click('#p-int'); await page.keyboard.press('Control+A'); await page.keyboard.type('2,50'); await page.keyboard.press('Enter'); await settle(page, 500);
    const pay = await page.evaluate(() => [...window.__store.values()].filter(v => v.notes === 'Enter in the box (test)').map(v => v.interest));
    if (JSON.stringify(pay) !== '[2.5]') bad.push(`Enter in Interest amount stored ${JSON.stringify(pay)}`);
    await go(page, 'loan-ltest'); await menuPress(page, '[data-act=edit-loan][data-id=ltest]');
    await page.click('#l-rate'); await page.keyboard.press('Control+A'); await page.keyboard.type('3,5'); await page.keyboard.press('Enter'); await settle(page, 500);
    const rate = (await storeDoc(page, 'loans/ltest')).rate; if (rate !== 0.035) bad.push(`Enter in the loan's rate stored ${rate}`);
    await go(page, 'more'); await page.click('#s-rate'); await page.keyboard.press('Control+A'); await page.keyboard.type('2,5'); await page.keyboard.press('Enter'); await settle(page, 500);
    const dr = (await storeDoc(page, 'settings/main') || {}).defaultRate; if (dr !== 0.025) bad.push(`Enter in Settings' rate stored ${dr}`);
    check('Numbers row 2: a saved loan and saved payments, opened and saved without changes, keep their amounts and rate; Enter in a box saves the number typed', !bad.length, bad.join('; '));
    await ctx.close();
  });

  // Row 3: the workbook is stored uncompressed, so its sheets can be read from the saved file as text.
  const sheetsOf = p => p.evaluate(async () => { const t = await window.__savedBlob.text(); return [...t.matchAll(/<worksheet[\s\S]*?<\/worksheet>/g)].map(m => [...m[0].matchAll(/<row r="\d+">([\s\S]*?)<\/row>/g)].map(r => { const out = []; for (const c of r[1].matchAll(/<c r="([A-Z]+)\d+"[^>]*>([\s\S]*?)<\/c>/g)) { let i = 0; for (const ch of c[1]) i = i * 26 + ch.charCodeAt(0) - 64; out[i - 1] = (c[2].match(/<(?:v|t)[^>]*>([^<]*)</) || [])[1] || ''; } return out; })); });
  const HEADS = [['Loan', 'Borrower', 'Phone', 'Disbursement date', 'Principal', 'Monthly rate', 'Maturity date', 'Principal repaid', 'Outstanding principal', 'Interest charged to date', 'Interest received', 'Interest overdue', 'Next interest date', 'Next interest amount', 'Status', 'Notes'], ['Date', 'Loan', 'Borrower', 'Interest', 'Principal', 'Total', 'Payment method', 'Reference / note', 'Receipt number'], ['Name', 'Phone', 'Alternate phone / Telegram', 'Address', 'National ID', 'Guarantor', 'Guarantor phone', 'Notes'], ['Title number', 'Loan', 'Borrower', 'Property type', 'Document type', 'Registered owner', 'Location', 'Land area (m2)', 'Estimated value', 'Date received', 'Storage location', 'Status', 'Return date', 'Returned to', 'Notes'], ['Date', 'Loan', 'Borrower', 'Type', 'Note', 'Promised date', 'Promised amount', 'Promise status'], ['Month', 'Interest due', 'Interest collected', 'Principal lent', 'Principal repaid', 'Outstanding at month end', 'Yield']];
  await attempt('Numbers row 3: the Excel Payments sheet ends with a “Receipt number” column (R-0001), empty for a payment with none; other sheets and columns unchanged', async () => {
    const bad = [];
    for (const failing of [false, true]) {
      const c = await newContext({ viewport: { width: 1280, height: 900 }, timezoneId: 'Asia/Phnom_Penh' });
      await c.addInitScript({ path: path.join(__dirname, 'mock.js') });
      await c.addInitScript(`window.__mockInit(${JSON.stringify(seed)});${failing ? ' window.__fail = { writes: 1000 };' : ''}`); // failing: no receipt number can be saved
      const p = await c.newPage(); p.on('pageerror', e => errors.push('pageerror: ' + e.message));
      await p.goto(url); await p.waitForFunction(() => !document.querySelector('#view').textContent.includes('Loading your records'), null, { timeout: 5000 }); await settle(p, 800);
      await go(p, 'more'); await p.click('#view [data-act=export]'); await p.waitForFunction(() => window.__savedBlob, null, { timeout: 10000 }); await settle(p, 200);
      const sheets = await sheetsOf(p);
      const heads = sheets.map(s => s[0].join('|')), wantHeads = HEADS.map(h => h.join('|'));
      if (heads.join('\n') !== wantHeads.join('\n')) bad.push(`headers: ${JSON.stringify(sheets.map(s => s[0]))}`);
      const pays = sheets[1].slice(1);
      const want = await p.evaluate(failing => [...window.__store.entries()].filter(([k]) => k.startsWith('payments/')).sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([, v]) => v).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)).map(v => (Number(v.receiptNo) ? 'R-' + String(v.receiptNo).padStart(4, '0') : '')), failing);
      const got = pays.map(r => r[8] || '');
      if (got.join() !== want.join() || (failing ? got.some(Boolean) : !got.every(x => /^R-\d{4}$/.test(x)))) bad.push(`${failing ? 'no numbers saved' : 'numbered'}: column ${JSON.stringify(got.slice(0, 5))}… want ${JSON.stringify(want.slice(0, 5))}…`);
      await c.close();
    }
    check('Numbers row 3: the Excel Payments sheet ends with a “Receipt number” column (R-0001), empty for a payment with none; other sheets and columns unchanged', !bad.length, bad.join('; '));
  });

  await attempt('Numbers row 4: the Reports table and the interest schedule always show cents; dashes, percentages, cards, chart and lists unchanged; the cents widen nothing at 1280 px, and no figure is cut or wrapped at 320 and 390 px', async () => {
    const bad = [];
    const MONEY = /^\$[\d,]+\.\d{2}$/;
    const figures = p => p.evaluate(() => [...document.querySelectorAll('.report-table td.num, table.sched td.c-bal, table.sched td.c-int')].map(c => { const t = [...c.childNodes].find(n => n.nodeType === 3); const r = document.createRange(); if (t) r.selectNodeContents(t); const tops = t ? new Set([...r.getClientRects()].map(x => Math.round(x.top))).size : 0; return { col: c.cellIndex, sched: !!c.closest('.sched'), text: t ? t.textContent.trim() : '', lines: tops, fits: c.scrollWidth <= c.clientWidth + 1 }; }));
    for (const width of [1280, 390, 320]) {
      ({ ctx, page } = await open({ viewport: { width, height: 900 } }));
      for (const h of ['reports', 'loan-lex4', 'loan-lex2']) {
        await go(page, h);
        for (const f of await figures(page)) {
          const ok = f.sched ? MONEY.test(f.text) : f.col === 6 ? /^[\d.]+%$|^—$/.test(f.text) : MONEY.test(f.text) || f.text === '—';
          if (!ok) bad.push(`${width}px ${h}: "${f.text}"`);
          if (width < 1000 && (f.lines !== 1 || !f.fits)) bad.push(`${width}px ${h}: "${f.text}" ${f.lines !== 1 ? 'wraps' : 'is cut'}`);
        }
      }
      if (width === 1280) {
        await go(page, 'reports');
        // The same table with main's figures ($390 rather than $390.00): it must scroll sideways only if this one does.
        const r = await page.evaluate(() => { const w = document.querySelector('.report-table').closest('.table-wrap'), now = w.scrollWidth > w.clientWidth + 1; w.querySelectorAll('td.num').forEach(c => { const t = [...c.childNodes].find(n => n.nodeType === 3); if (t) t.textContent = t.textContent.replace(/\.00$/, ''); }); return { now, main: w.scrollWidth > w.clientWidth + 1 }; });
        if (r.now !== r.main) bad.push(`at 1280 px the table scrolls ${JSON.stringify(r)}`);
        await go(page, 'home');
        const other = await page.evaluate(() => [...document.querySelectorAll('.kpi-num, .amt')].map(x => x.textContent.trim()));
        await go(page, 'reports');
        const chart = await page.evaluate(() => [...document.querySelectorAll('.chart .col')].map(b => b.getAttribute('aria-label')).concat([...document.querySelectorAll('.kpi-num')].map(x => x.textContent.trim())));
        await go(page, 'payments');
        const list = await page.evaluate(() => [...document.querySelectorAll('.amt, .month-head span')].map(x => x.textContent.trim()));
        const cents = other.concat(chart, list).filter(x => /\.00\b/.test(x));
        if (cents.length) bad.push(`elsewhere now with .00: ${JSON.stringify(cents.slice(0, 4))}`);
      }
      await ctx.close();
    }
    check('Numbers row 4: the Reports table and the interest schedule always show cents; dashes, percentages, cards, chart and lists unchanged; the cents widen nothing at 1280 px, and no figure is cut or wrapped at 320 and 390 px', !bad.length, bad.slice(0, 8).join('; '));
  });

  await browser.close();
  const failed = results.filter(r => !r.ok);
  console.log(`Checks: ${results.length - failed.length} passed, ${failed.length} failed${failed.length ? ': ' + failed.map(r => r.name).join('; ') : ''}`);
  console.log('Console errors:', errors.length ? errors : 'none');
  if (failed.length) process.exitCode = 1;
})().catch(e => { console.error(e); process.exit(1); });
