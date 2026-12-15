// Minimal in-memory stand-in for the claude.ai runtime (db, user, assets, downloads).
window.__mockInit = function (seed) {
  const store = new Map(Object.entries(seed));
  const subs = new Set();
  const clone = v => JSON.parse(JSON.stringify(v));
  const snapDoc = (path) => { const data = store.get(path); return { id: path.split('/').pop(), exists: data !== undefined, data: () => (data === undefined ? undefined : Object.freeze(clone(data))), metadata: { fromCache: false, hasPendingWrites: false } }; };
  // Tests can hold back a collection so it never arrives: window.__hold = ['payments'].
  const deliver = s => setTimeout(() => {
    if (!subs.has(s) || (window.__hold || []).includes(s.path)) return;
    if (s.kind === 'coll') {
      const docs = [...store.keys()].filter(p => { const a = p.split('/'); return a.length === 2 && a[0] === s.path; }).sort().map(snapDoc);
      s.next({ docs, size: docs.length, empty: !docs.length, docChanges: () => [], metadata: {} });
    } else s.next(snapDoc(s.path));
  }, 10);
  const notify = () => subs.forEach(deliver);
  const check = path => { if (path.split('/').length % 2) throw new TypeError('bad doc path ' + path); };
  // Tests can make the next writes or uploads fail: window.__fail = { writes: 1, uploads: 1 }.
  // The message starts with ERR_ so run.js does not count the app's console.error of it as a page error.
  // window.__fail.code picks the error code, for example 'revoked' (the page lost access).
  const failNext = kind => { const f = window.__fail || {}; if (f[kind] > 0) { f[kind]--; throw Object.assign(new Error('ERR_TEST simulated ' + kind + ' failure'), { code: f.code || 'store_unavailable' }); } };
  // Tests can make writes or downloads take a while, to see what the page shows meanwhile: window.__slow = { writes: 400 }.
  const slow = async kind => { const ms = (window.__slow || {})[kind]; if (ms) await new Promise(r => setTimeout(r, ms)); };
  const doc = path => { check(path); return {
    id: path.split('/').pop(), path,
    get: async () => snapDoc(path),
    set: async data => { await slow('writes'); failNext('writes'); window.__writes.push(['set', path]); store.set(path, clone(data)); notify(); },
    update: async data => { await slow('writes'); failNext('writes'); window.__writes.push(['update', path]); if (!store.has(path)) throw { code: 'invalid_argument', message: 'no doc' }; store.set(path, { ...store.get(path), ...clone(data) }); notify(); },
    delete: async () => { await slow('writes'); failNext('writes'); window.__writes.push(['delete', path]); store.delete(path); notify(); },
    onSnapshot: (next, error) => { const s = { kind: 'doc', path, next, error }; subs.add(s); deliver(s); return () => subs.delete(s); },
  }; };
  const collection = path => ({ path, doc: id => doc(path + '/' + (id || Math.random().toString(36).slice(2))),
    onSnapshot: (next, error) => { const s = { kind: 'coll', path, next, error }; subs.add(s); deliver(s); return () => subs.delete(s); } });
  window.__store = store; window.__writes = [];
  // Tests can break the connection: every listener gets an error with this code ('revoked' means the page lost access).
  window.__breakDb = code => subs.forEach(s => s.error && s.error(Object.assign(new Error('ERR_TEST connection lost'), { code })));
  const caps = {
    db: Object.freeze({ doc, collection }),
    user: Object.freeze({ can: async () => true, isOwner: async () => true, canEdit: async () => true, id: async () => 'u_test' }),
    assets: Object.freeze({ upload: async (blob, o) => { failNext('uploads'); const id = 'a' + Math.random().toString(36).slice(2, 12).padEnd(31, '0'); window.__uploads = (window.__uploads || 0) + 1; return { id, url: '/_blob/' + id, sizeBytes: blob.size, contentType: o && o.type }; }, delete: async () => ({ deleted: true }), list: async () => ({ assets: [], usage: {} }) }),
    downloads: Object.freeze({ save: async ({ filename, data }) => { await slow('downloads'); window.__saved = { filename, size: data.size || data.byteLength }; window.__savedBlob = data; return { status: 'saved' }; } }),
  };
  // Tests can leave out a capability, as on a page opened outside Claude: window.__noCaps = ['downloads'].
  window.claude = { use: name => new Promise(r => setTimeout(() => r((window.__noCaps || []).includes(name) ? null : caps[name] || null), 30)) };
};
