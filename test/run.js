const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const page_src = fs.readFileSync(process.argv[2] || path.join(__dirname, '..', 'index.html'), 'utf8');
const seed = JSON.parse(fs.readFileSync(path.join(__dirname, 'seed.json'), 'utf8'));
const shell = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><style>:root{color-scheme:light}body{margin:0;font:14px system-ui}img{max-width:100%}[hidden]{display:none!important}</style></head><body>${page_src}</body></html>`;
fs.writeFileSync(path.join(__dirname, 'page.html'), shell);
const url = 'file://' + path.join(__dirname, 'page.html');
const out = path.join(__dirname, 'shots'); fs.mkdirSync(out, { recursive: true });
(async () => {
  const browser = await chromium.launch();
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
    await page.waitForFunction(() => !document.querySelector('#view').textContent.includes('Opening your loans'), null, { timeout: 5000 });
    await page.waitForTimeout(150);
    return { ctx, page };
  }
  const text = async (page, sel) => (await page.locator(sel).allInnerTexts()).join(' | ');

  // 1. Home with examples
  let { ctx, page } = await open();
  console.log('KPIs:', await text(page, '.kpi'));
  console.log('Attention:', await text(page, 'section:nth-of-type(2) .row'));
  console.log('Upcoming:', await text(page, 'section:nth-of-type(3) .row'));
  await page.screenshot({ path: out + '/home-desktop.png', fullPage: true });
  for (const h of ['loans', 'loan-lex4', 'loan-lex2', 'titles', 'borrowers', 'borrower-bexsophea', 'payments', 'more']) {
    await page.evaluate(h => { location.hash = h; }, h); await page.waitForTimeout(120);
    await page.screenshot({ path: `${out}/${h}.png`, fullPage: true });
  }
  await page.evaluate(() => { location.hash = 'loan-lex4'; }); await page.waitForTimeout(100);
  console.log('L-004 callout:', await text(page, '.callout'));
  console.log('L-004 schedule:', (await text(page, 'tbody tr')).replace(/\t/g, ' '));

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
  await page.waitForTimeout(200);
  console.log('After pay callout:', await text(page, '.callout'));
  // partial repayment of 1000 -> next interest 90
  await page.click('.head-actions [data-act=pay]');
  await page.fill('#p-int', '');
  await page.fill('#p-prin', '1000');
  console.log('Part repay summary:', await text(page, '#p-sum'));
  await page.click('#sheet button[type=submit]');
  await page.waitForTimeout(200);
  console.log('After part repay facts:', await text(page, '.facts'));
  // payoff
  await page.click('.head-actions [data-act=payoff]');
  await page.waitForTimeout(100);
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
  console.log('Over-repay error:', await text(page, '#sheet .form-error'));
  await page.click('#sheet [data-close]');
  // search and filters
  await page.evaluate(() => { location.hash = 'loans'; }); await page.waitForTimeout(100);
  await page.click('[data-act=loan-filter][data-v=behind]'); await page.waitForTimeout(50);
  console.log('Behind loans:', await text(page, '.list .row-title'));
  await page.fill('#loan-q', 'rithy'); await page.waitForTimeout(50);
  console.log('Search keeps focus:', await page.evaluate(() => document.activeElement.id), '| rows:', await page.locator('.list .row').count());
  // export
  await page.evaluate(() => { location.hash = 'more'; }); await page.waitForTimeout(100);
  await page.click('[data-act=export]'); await page.waitForTimeout(500);
  console.log('Export:', JSON.stringify(await page.evaluate(() => window.__saved || null)), '| toast:', await text(page, '#toast'));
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
  for (const h of ['loan-lex4', 'titles', 'borrower-bexsophea', 'payments', 'more']) { await page.evaluate(h => { location.hash = h; }, h); await page.waitForTimeout(100); console.log('Phone overflow', h, await overflow()); }
  await page.evaluate(() => { location.hash = 'loan-lex4'; }); await page.waitForTimeout(100);
  await page.screenshot({ path: out + '/loan-phone.png', fullPage: true });
  await page.click('.head-actions [data-act=pay]'); await page.waitForTimeout(100);
  await page.screenshot({ path: out + '/pay-phone.png' });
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

  // 5. Keyboard and sight. Each check prints PASS or FAIL; any FAIL makes the run exit with an error.
  const results = [];
  const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail ? ` (${detail})` : ''}`); };
  const attempt = async (name, fn) => { try { await fn(); } catch (e) { check(name, false, 'error: ' + String(e.message || e).split('\n')[0]); } };
  const settle = (p, ms = 150) => p.waitForTimeout(ms);
  const go = async (p, h) => { await p.evaluate(h => { location.hash = h; }, h); await settle(p, 120); };
  const press = async (p, sel, key = 'Enter') => { await p.focus(sel); await p.keyboard.press(key); await settle(p, 200); };
  const sync = (p, path) => p.evaluate(async path => { const db = await window.claude.use('db'); await db.doc(path).update({ notes: 'Changed on another device (test)' }); }, path);
  const focused = p => p.evaluate(() => {
    const a = document.activeElement;
    if (!a || a === document.body) return { body: true };
    return { tag: a.tagName, text: (a.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 50), act: a.dataset.act || '', key: a.dataset.v || a.dataset.id || a.dataset.loan || '', href: a.getAttribute('href') || '', stale: a.hasAttribute('data-stale'), inView: !!a.closest('#view') };
  });
  const said = f => (f.body ? 'focus fell to <body>' : `focus on <${f.tag.toLowerCase()}${f.act ? ` data-act=${f.act}` : ''}${f.key ? ` ${f.key}` : ''}${f.href ? ` href=${f.href}` : ''}> "${f.text}"`);

  // A-01: focus survives a render, a change of screen moves focus to the new screen's heading, and each screen names the tab.
  ({ ctx, page } = await open());
  await attempt('A-01 each screen sets its own tab title', async () => {
    const want = { home: 'Home', loans: 'Loans', 'loan-lex2': 'Loan L-002 · Malis Kim (example)', titles: 'Title papers', borrowers: 'Borrowers', 'borrower-bexrithy': 'Borrower · Rithy Sok (example)', payments: 'Payments', more: 'Rules and backup', 'loan-gone': 'Loan not found' };
    const bad = [];
    for (const [h, name] of Object.entries(want)) { await go(page, h); const t = await page.title(); if (t !== `${name} – KamChey Management`) bad.push(`#${h} → "${t}"`); }
    check('A-01 each screen sets its own tab title', !bad.length, bad.join('; '));
  });
  await attempt('A-01 a change of screen moves focus to the new screen’s heading', async () => {
    await go(page, 'loan-lex2');
    const bad = [];
    for (const [tab, name] of [['home', 'Home'], ['loans', 'Loans'], ['titles', 'Title papers'], ['borrowers', 'Borrowers'], ['payments', 'Payments'], ['more', 'Rules and backup']]) {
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
    const f = await focused(page);
    check('A-01 saving a payment puts focus back on the button that opened the form', f.act === 'pay' && f.key === 'lex4' && f.inView, said(f));
  });
  await attempt('A-01 closing a question after a data sync puts focus back on its button', async () => {
    await press(page, '[data-act=del-pay][data-id=pex24]');
    await sync(page, 'borrowers/bexrithy'); await settle(page);
    await page.keyboard.press('Escape'); await settle(page);
    const f = await focused(page);
    check('A-01 closing a question after a data sync puts focus back on its button', f.act === 'del-pay' && f.key === 'pex24', said(f));
  });
  await attempt('A-01 deleting a payment leaves focus on the screen’s heading, not the page start', async () => {
    await press(page, '[data-act=del-pay][data-id=pex23]');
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
  await ctx.close();

  // A-02: every field's border has at least 3:1 contrast with the field's fill and with what is around it.
  const fieldContrast = p => p.evaluate(() => {
    document.activeElement && document.activeElement.blur();
    const rgb = s => { const m = (s.match(/[\d.]+/g) || [0, 0, 0, 0]).map(Number); return { r: m[0], g: m[1], b: m[2], a: m.length > 3 ? m[3] : 1 }; };
    const over = (t, b) => ({ r: t.r * t.a + b.r * (1 - t.a), g: t.g * t.a + b.g * (1 - t.a), b: t.b * t.a + b.b * (1 - t.a), a: 1 });
    const lum = c => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
    const ratio = (x, y) => { const a = lum(x), b = lum(y); return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05); };
    const bg = el => { const layers = []; for (let n = el; n; n = n.parentElement) { const c = rgb(getComputedStyle(n).backgroundColor); if (c.a > 0) { layers.push(c); if (c.a >= 1) break; } } return layers.reverse().reduce((acc, c) => over(c, acc), { r: 255, g: 255, b: 255, a: 1 }); };
    return [...document.querySelectorAll('input, select, textarea')]
      .filter(el => !['checkbox', 'radio', 'file', 'hidden'].includes(el.type) && el.getClientRects().length)
      .map(el => { const outside = bg(el.parentElement), fill = bg(el), line = over(rgb(getComputedStyle(el).borderTopColor), outside); return { id: el.id || el.name, r: Math.min(ratio(line, fill), ratio(line, outside)) }; });
  });
  for (const dark of [false, true]) {
    const scheme = dark ? 'dark' : 'light';
    await attempt(`A-02 every field border is at least 3:1 (${scheme})`, async () => {
      ({ ctx, page } = await open({ dark }));
      const seen = [];
      for (const h of ['loans', 'titles', 'borrowers', 'payments', 'more']) { await go(page, h); seen.push(...await fieldContrast(page)); }
      await go(page, 'loan-lex4');
      for (const [sel, prep] of [['#hdr-loan', p => p.selectOption('#l-borrower', '__new')], ['#hdr-pay'], ['[data-act=add-title]'], ['[data-act=return-title]']]) {
        await page.click(sel); await settle(page); if (prep) { await prep(page); await settle(page, 50); }
        seen.push(...await fieldContrast(page)); await page.click('#sheet [data-close]'); await settle(page, 50);
      }
      await go(page, 'borrowers'); await page.click('[data-act=new-borrower]'); await settle(page);
      seen.push(...await fieldContrast(page)); await page.click('#sheet [data-close]');
      const low = seen.filter(x => x.r < 3);
      const worst = seen.reduce((a, b) => (b.r < a.r ? b : a), { r: Infinity });
      check(`A-02 every field border is at least 3:1 (${scheme})`, seen.length > 40 && !low.length, `${low.length} of ${seen.length} fields below 3:1, lowest ${worst.r.toFixed(2)}:1 on ${worst.id}`);
      await ctx.close();
    });
  }

  // A-03: walk every screen with Tab; no focus ring may be cut off by a box that clips its content.
  const ringCut = p => p.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return null;
    const ringEl = el.type === 'file' && el.closest('label') ? el.closest('label') : el;
    const name = `<${el.localName}${el.id ? '#' + el.id : ''}${el.dataset.act ? ' ' + el.dataset.act : ''}> "${(ringEl.textContent || el.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 30)}"`;
    const cs = getComputedStyle(ringEl);
    const w = cs.outlineStyle === 'none' ? 0 : parseFloat(cs.outlineWidth) || 0;
    if (!w) return `${name}: no focus ring`;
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
      const where = `<${a.localName}${a.className ? '.' + String(a.className).split(' ')[0] : ''}>`;
      if (ring.l < x0 - 0.5 || ring.r > x1 + 0.5 || ring.t < y0 - 0.5 || ring.b > y1 + 0.5) return `${name}: ring cut off by ${where}`;
      if (scrolls(s.overflowX) || scrolls(s.overflowY)) continue;
      const corners = [[s.borderTopLeftRadius, ring.l, ring.t, pad.l, pad.t, 1, 1], [s.borderTopRightRadius, ring.r, ring.t, pad.r, pad.t, -1, 1], [s.borderBottomLeftRadius, ring.l, ring.b, pad.l, pad.b, 1, -1], [s.borderBottomRightRadius, ring.r, ring.b, pad.r, pad.b, -1, -1]];
      for (const [rad, x, y, cx, cy, sx, sy] of corners) {
        const rr = Math.max(0, parseFloat(rad) - Math.max(bl, bt));
        const dx = (cx + sx * rr - x) * sx, dy = (cy + sy * rr - y) * sy;
        if (rr && dx > 0 && dy > 0 && dx * dx + dy * dy > rr * rr + 1) return `${name}: ring corner cut off by the rounded ${where}`;
      }
    }
    return '';
  });
  // Tab through the page from its first stop (or Shift+Tab from its last) and call fn at every stop.
  const walk = async (p, fn, back = false, root = 'body') => {
    await p.evaluate(([back, root]) => {
      window.__seen = new WeakSet();
      const stops = [...document.querySelector(root).querySelectorAll('a[href], button:not([disabled]), input:not([type=hidden]), select, textarea, [tabindex]:not([tabindex="-1"])')]
        .filter(el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden' && !el.closest('[inert], dialog:not([open])'));
      const start = back ? stops[stops.length - 1] : stops[0];
      start.focus();
      window.__seen.add(start);
    }, [back, root]);
    await fn();
    for (let i = 1; i < 200; i++) {
      await p.keyboard.press(back ? 'Shift+Tab' : 'Tab');
      const again = await p.evaluate(() => { const a = document.activeElement; if (!a || a === document.body || window.__seen.has(a)) return true; window.__seen.add(a); return false; });
      if (again) return i;
      await fn();
    }
    return 200;
  };
  for (const vw of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
    await attempt(`A-03 no focus ring is cut off at ${vw.width}px`, async () => {
      ({ ctx, page } = await open({ viewport: vw }));
      const cut = new Set(); let stops = 0;
      for (const h of ['home', 'loans', 'titles', 'borrowers', 'payments', 'loan-lex2', 'borrower-bexsophea', 'more']) {
        await go(page, h);
        stops += await walk(page, async () => { const c = await ringCut(page); if (c) cut.add(`#${h} ${c}`); });
      }
      await page.click('#hdr-loan'); await settle(page);
      stops += await walk(page, async () => { const c = await ringCut(page); if (c) cut.add(`new loan form ${c}`); }, false, '#sheet');
      check(`A-03 no focus ring is cut off at ${vw.width}px`, stops > 100 && !cut.size, `${cut.size} cut off, e.g. ${[...cut].slice(0, 4).join('; ')}`);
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
    const live = s => s.same && s.inTree && s.role === 'status' && s.live === 'polite';
    const ok = live(before) && before.text === '' && !before.box && live(during) && during.text === 'Rules saved' && during.box > 0 && live(after) && after.text === '' && !after.box;
    check('A-04 the toast live region stays in the page and only its text changes', ok, `before ${JSON.stringify(before)}, during ${JSON.stringify(during)}, after ${JSON.stringify(after)}`);
    await ctx.close();
  });

  // A-09: Tab and Shift+Tab through long screens; the focused element and its ring stay clear of the sticky header.
  const hiddenByHeader = p => p.evaluate(() => {
    const a = document.activeElement;
    if (!a || a === document.body || a.closest('.top') || a.closest('dialog')) return '';
    const cs = getComputedStyle(a), e = Math.max(0, (parseFloat(cs.outlineOffset) || 0) + (cs.outlineStyle === 'none' ? 0 : parseFloat(cs.outlineWidth) || 0));
    const under = document.querySelector('.top').getBoundingClientRect().bottom - (a.getBoundingClientRect().top - e);
    return under > 0.5 ? `<${a.localName}${a.dataset.act ? ' ' + a.dataset.act : ''}> "${(a.textContent || '').trim().slice(0, 24)}" ${Math.round(under)}px under the header` : '';
  });
  for (const vw of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
    await attempt(`A-09 the sticky header never covers the focused element at ${vw.width}px`, async () => {
      ({ ctx, page } = await open({ viewport: vw }));
      const hid = new Set();
      for (const h of ['loan-lex2', 'payments', 'titles']) {
        await go(page, h);
        for (const back of [false, true]) await walk(page, async () => { const c = await hiddenByHeader(page); if (c) hid.add(`#${h} ${c}`); }, back);
      }
      check(`A-09 the sticky header never covers the focused element at ${vw.width}px`, !hid.size, `${hid.size} covered, e.g. ${[...hid].slice(0, 3).join('; ')}`);
      await ctx.close();
    });
  }

  await browser.close();
  const failed = results.filter(r => !r.ok);
  console.log(`Checks: ${results.length - failed.length} passed, ${failed.length} failed${failed.length ? ': ' + failed.map(r => r.name).join('; ') : ''}`);
  console.log('Console errors:', errors.length ? errors : 'none');
  if (failed.length) process.exitCode = 1;
})().catch(e => { console.error(e); process.exit(1); });
