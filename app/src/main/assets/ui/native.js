/* Lớp nối với Android (window.Native). Mọi lời gọi bất đồng bộ trả về Promise. */
'use strict';
(function () {
  const N = window.Native || null;
  const cbs = Object.create(null);
  let seq = 0;
  const nid = p => `${p}${++seq}_${Date.now().toString(36)}`;

  window.__native = {
    chunk(id, t) { const c = cbs[id]; if (c && c.onChunk) c.onChunk(t); },
    end(id, status, text) { const c = cbs[id]; if (!c) return; delete cbs[id]; c.done({ status, text: text || '' }); },
    http(id, status, text, meta) { const c = cbs[id]; if (!c) return; delete cbs[id]; c.done({ status, text: text || '', meta: meta || {} }); },
    exec(id, res) { const c = cbs[id]; if (!c) return; delete cbs[id]; c.done(res || {}); },
    browser(id, res) { const c = cbs[id]; if (!c) return; delete cbs[id]; c.done(res || {}); },
    root(id, res) { const c = cbs[id]; if (!c) return; delete cbs[id]; c.done(res || {}); },
    cap(id, res) { const c = cbs[id]; if (!c) return; delete cbs[id]; c.done(res || {}); },
    media(id, res) { const c = cbs[id]; if (!c) return; delete cbs[id]; c.done(res || {}); },
    capPerm(id, res) { const c = cbs[id]; if (!c) return; delete cbs[id]; c.done(res || {}); },
    dl(d) { if (window.__dl) window.__dl(d); },
  };

  const mem = {};
  const Host = {
    native: !!N,
    http(method, url, headers, body) {
      if (!N) return fetch(url, { method, headers, body: body || undefined })
        .then(async r => ({ status: r.status, text: await r.text(), meta: { url: r.url, contentType: r.headers.get('content-type') || '' } }))
        .catch(e => ({ status: 0, text: String(e), meta: {} }));
      return new Promise(done => { const id = nid('h'); cbs[id] = { done }; N.http(id, method, url, JSON.stringify(headers || {}), body || ''); });
    },
    /** Stream SSE: onChunk(text) cho mỗi mảnh; trả Promise {status,text}; .cancel() để huỷ. */
    stream(method, url, headers, body, onChunk) {
      let cancel = () => {};
      const p = new Promise(done => {
        if (!N) {
          const ac = new AbortController(); cancel = () => ac.abort();
          fetch(url, { method, headers, body, signal: ac.signal }).then(async r => {
            if (r.status >= 400) return done({ status: r.status, text: await r.text() });
            const rd = r.body.getReader(), dec = new TextDecoder();
            for (;;) { const { value, done: d } = await rd.read(); if (d) break; onChunk(dec.decode(value, { stream: true })); }
            done({ status: r.status, text: '' });
          }).catch(e => done({ status: ac.signal.aborted ? -1 : 0, text: String(e) }));
          return;
        }
        const id = nid('s');
        cbs[id] = { done, onChunk };
        cancel = () => N.httpCancel(id);
        N.httpStream(id, method, url, JSON.stringify(headers || {}), body || '');
      });
      p.cancel = () => cancel();
      return p;
    },
    linux() {
      if (!N) return { installed: false, home: '/root', shell: '/bin/sh' };
      try { return JSON.parse(N.linuxStatus()); } catch (e) { return { installed: false, home: '/root' }; }
    },
    // ── Mã nguồn UI của chính app (bản sao ghi được trong filesDir/ui) — cho tính năng agent tự sửa app ──
    uiDir() { try { return N ? N.uiDir() : ''; } catch (e) { return ''; } },
    uiList() { try { return N ? JSON.parse(N.uiList()) : []; } catch (e) { return []; } },
    uiRead(p) { if (!N) throw new Error('Chỉ có trong app Android.'); return N.uiRead(p); },
    uiWrite(p, c) { if (!N) throw new Error('Chỉ có trong app Android.'); return N.uiWrite(p, c == null ? '' : c); },
    uiDelete(p) { if (!N) throw new Error('Chỉ có trong app Android.'); return N.uiDelete(p); },
    uiReload() { try { if (N) N.uiReload(); } catch (e) {} },
    uiReset() { try { if (N) N.uiReset(); } catch (e) {} },
    /** Chạy script trong Linux tích hợp (sh/bash -c, $1..$n = args). Trả Promise {stdout,stderr,exitCode,timedOut,truncated,cancelled}; .id để huỷ. */
    exec(script, args, opts) {
      opts = opts || {};
      const id = nid('x');
      const p = new Promise((done, fail) => {
        if (!N) return fail(new Error('Linux tích hợp chỉ có trong app Android.'));
        cbs[id] = { done };
        N.linuxExec(id, script, JSON.stringify((args || []).map(String)), opts.cwd || '/root', Math.max(1, Math.round(opts.timeoutSec || 120)), opts.stdin == null ? null : String(opts.stdin));
      });
      p.id = id;
      p.cancel = () => N && N.linuxCancel(id);
      return p;
    },
    /** Shell Android thật của máy (root=true → qua su). Cùng định dạng kết quả với exec(). */
    android(script, args, opts) {
      opts = opts || {};
      const id = nid('a');
      const p = new Promise((done, fail) => {
        if (!N) return fail(new Error('Shell Android chỉ có trong app.'));
        cbs[id] = { done };
        N.androidExec(id, script, JSON.stringify((args || []).map(String)), opts.cwd || '', Math.max(1, Math.round(opts.timeoutSec || 120)), opts.stdin == null ? null : String(opts.stdin), !!opts.root);
      });
      p.id = id;
      p.cancel = () => N && N.linuxCancel(id);
      return p;
    },
    rootStatus() { if (!N) return { rooted: false, granted: false }; try { return JSON.parse(N.rootStatus()); } catch (e) { return { rooted: false, granted: false }; } },
    rootRequest() { return new Promise(done => { if (!N) return done({ ok: false, error: 'Chỉ có trong app' }); const id = nid('r'); cbs[id] = { done }; N.rootRequest(id); }); },
    browserCmd(cmd, args) {
      return new Promise(done => {
        if (!N) return done({ ok: false, error: 'Trình duyệt tích hợp chỉ có trong app Android.' });
        const id = nid('b'); cbs[id] = { done }; N.browserCmd(id, cmd, JSON.stringify(args || {}));
      });
    },
    read(name) { if (N) return N.storeRead(name); const v = localStorage.getItem('octo:' + name); return v == null ? (mem[name] == null ? null : mem[name]) : v; },
    write(name, text) { if (N) return N.storeWrite(name, text); try { localStorage.setItem('octo:' + name, text); } catch (e) { mem[name] = text; } return true; },
    del(name) { if (N) return N.storeDelete(name); localStorage.removeItem('octo:' + name); delete mem[name]; return true; },
    append(name, text) { if (N) return N.storeAppend(name, text); try { const p = 'octo:' + name, v = (localStorage.getItem(p) || '') + text; localStorage.setItem(p, v.length > 2e6 ? v.slice(-1e6) : v); } catch (e) { mem[name] = (mem[name] || '') + text; } return true; },
    tail(name, maxBytes) { if (N) return N.storeTail(name, maxBytes); const v = localStorage.getItem('octo:' + name) || mem[name] || ''; return v.slice(-(maxBytes || 1e6)); },
    info() { if (!N) return { device: navigator.userAgent.slice(0, 60), android: '?', sdk: 0, version: 'dev' }; try { return JSON.parse(N.info()); } catch (e) { return {}; } },
    // ── Điều khiển điện thoại không cần root ──
    a11y: {
      on() { try { return !!(N && N.a11yOn()); } catch (e) { return false; } },
      open() { try { if (N) N.a11yOpen(); } catch (e) {} },
      dump(max) { try { return N ? JSON.parse(N.a11yDump(max || 120)) : { nodes: [], error: 'Chỉ có trong app.' }; } catch (e) { return { nodes: [], error: String(e) }; } },
      tap(x, y) { try { return !!(N && N.a11yTap(Math.round(x), Math.round(y))); } catch (e) { return false; } },
      swipe(x1, y1, x2, y2, dur) { try { return !!(N && N.a11ySwipe(Math.round(x1), Math.round(y1), Math.round(x2), Math.round(y2), Math.round(dur || 300))); } catch (e) { return false; } },
      text(s, append) { try { return !!(N && N.a11yText(String(s == null ? '' : s), !!append)); } catch (e) { return false; } },
      global(action) { try { return !!(N && N.a11yGlobal(String(action || 'back'))); } catch (e) { return false; } },
    },
    capStatus() { try { return !!(N && N.capStatus()); } catch (e) { return false; } },
    capRequest() { return new Promise(done => { if (!N) return done({ ok: false }); const id = nid('cp'); const to = setTimeout(() => { if (cbs[id]) { delete cbs[id]; done({ ok: false, error: 'timeout' }); } }, 120000); cbs[id] = { done: r => { clearTimeout(to); done(r); } }; N.capRequest(id); }); },
    capRevoke() { try { if (N) N.capRevoke(); } catch (e) {} },
    capShot(scalePct) { return new Promise(done => { if (!N) return done({ ok: false, error: 'Chỉ có trong app.' }); const id = nid('cs'); const to = setTimeout(() => { if (cbs[id]) { delete cbs[id]; done({ ok: false, error: 'Chụp quá lâu (timeout) — thử lại.' }); } }, 25000); cbs[id] = { done: r => { clearTimeout(to); done(r); } }; N.capShot(id, Math.round(scalePct || 60)); }); },
    // ── Ảnh/video trong chat ──
    mediaInfo(path) { if (!N || typeof N.mediaInfo !== 'function') { const m = (window.__media || {})[path]; return m ? Object.assign({ size: 1 }, m) : null; } try { const s = N.mediaInfo(String(path || '')); return s ? JSON.parse(s) : null; } catch (e) { return null; } },
    saveMedia(name, mime, b64) { if (!N || typeof N.saveMedia !== 'function') { (window.__saved = window.__saved || []).push({ name, mime, len: String(b64 || '').length, head: String(b64 || '').slice(0, 12) }); return 'Pictures/Octopus/' + name; } try { return N.saveMedia(String(name), String(mime), String(b64)); } catch (e) { return 'err:' + e; } },
    saveMediaUrl(url, name, mime) { return new Promise(done => {
      if (!N || typeof N.saveMediaUrl !== 'function') { (window.__saved = window.__saved || []).push({ url, name, mime }); return done(/^https?:\/\//i.test(url) ? (/^video\//.test(mime || '') ? 'Movies/Octopus/' : 'Pictures/Octopus/') + (name || String(url).split(/[?#]/)[0].split('/').pop()) : 'err:Link không hợp lệ'); }
      const id = nid('ms'); cbs[id] = { done: r => done(r && r.ok ? r.where : 'err:' + ((r && r.error) || 'không rõ lỗi')) };
      try { N.saveMediaUrl(id, String(url), String(name || ''), String(mime || '')); } catch (e) { delete cbs[id]; done('err:' + e); } }); },
    saveMediaFile(path, mime) { if (!N || typeof N.saveMediaFile !== 'function') { (window.__saved = window.__saved || []).push({ path, mime }); return 'Pictures/Octopus/' + String(path).split('/').pop(); } try { return N.saveMediaFile(String(path), String(mime || '')); } catch (e) { return 'err:' + e; } },
    call(name, ...a) { if (N && typeof N[name] === 'function') return N[name](...a); },
  };
  window.Host = Host;
})();
