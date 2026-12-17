/* Octopus — ngôn ngữ giao diện (i18n).
 * Lớp dịch ở mức DOM: chữ gốc trong mã là tiếng Việt; khi ngôn ngữ ≠ vi, mỗi đoạn chữ hiện trên màn hình
 * (text node + placeholder/title/aria-label) được tra trong bảng dịch và thay tại chỗ. Nội dung chat, câu trả lời
 * của model, lệnh và kết quả lệnh KHÔNG bị dịch (bỏ qua theo SKIP). Đổi ngôn ngữ là áp dụng ngay, không cần mở lại app.
 * Bảng dịch (DICT) do tools/i18n/gen.py sinh ra — đừng sửa tay phần DICT, sửa các tệp *.txt rồi chạy lại gen.py.
 */
(function () {
  'use strict';
  var LANGS = [
    ['vi', 'Tiếng Việt'], ['en', 'English'], ['zh', '简体中文'], ['ja', '日本語'], ['ko', '한국어'], ['es', 'Español'],
  ];
  var DICT = /*DICT*/{}/*END*/;
  var SKIP = '.u .b, .u-imgs, .a, .term, pre, code, textarea, input, .treason, .pt, .fi-n, .insp-pr, .cmd, script, style, [data-noi18n]';
  var ATTRS = ['placeholder', 'title', 'aria-label'];
  var SKIP_ATTR = '.u .b, .a, .term, pre, .insp-pr, [data-noi18n]';   // ô nhập vẫn dịch placeholder

  var lang = 'vi', table = null, fb = null, pats = [], cache = new Map();
  var attrSrc = new WeakMap();   // el -> {attr: {src, out}}
  var busy = false, obs = null, applied = false;

  function sysLang() {
    var l = '';
    try { l = (navigator.languages && navigator.languages[0]) || navigator.language || ''; } catch (e) {}
    l = String(l).toLowerCase();
    for (var i = 0; i < LANGS.length; i++) if (l === LANGS[i][0] || l.indexOf(LANGS[i][0] + '-') === 0 || l.indexOf(LANGS[i][0] + '_') === 0) return LANGS[i][0];
    return 'en';   // ngôn ngữ hệ thống chưa hỗ trợ → tiếng Anh
  }
  function resolve(pref) { pref = pref || 'auto'; if (pref === 'auto') return sysLang(); for (var i = 0; i < LANGS.length; i++) if (LANGS[i][0] === pref) return pref; return 'en'; }
  function nameOf(code) { for (var i = 0; i < LANGS.length; i++) if (LANGS[i][0] === code) return LANGS[i][1]; return code; }

  function escRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
  function build() {
    cache = new Map(); pats = []; lower = null;
    table = lang === 'vi' ? null : (DICT[lang] || DICT.en || {});
    fb = lang === 'vi' || lang === 'en' ? null : (DICT.en || null);
    if (!table) return;
    var keys = Object.keys(table);
    if (fb) for (var k in fb) if (!(k in table)) keys.push(k);
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i];
      if (key.indexOf('{}') < 0) continue;
      var parts = key.split('{}');
      var re = '^' + parts.map(escRe).join('([\\s\\S]*?)') + '$';
      pats.push({ key: key, pre: parts[0], suf: parts[parts.length - 1], re: new RegExp(re), n: parts.length - 1 });
    }
    pats.sort(function (a, b) { return (b.pre.length + b.suf.length) - (a.pre.length + a.suf.length); });   // khớp cụ thể nhất trước
  }
  var lower = null;
  function exact(s) {
    if (!table) return null;
    if (Object.prototype.hasOwnProperty.call(table, s)) return table[s];
    if (fb && Object.prototype.hasOwnProperty.call(fb, s)) return fb[s];
    return null;
  }
  function exactCI(s) {   // cho giá trị nằm giữa câu: bỏ qua hoa/thường
    var e = exact(s); if (e != null) return e;
    if (!lower) { lower = new Map(); var add = function (d) { for (var k in d) if (!lower.has(k.toLowerCase())) lower.set(k.toLowerCase(), d[k]); }; add(table); if (fb) add(fb); }
    var x = lower.get(s.toLowerCase()); return x == null ? null : x;
  }
  function fill(tpl, vals) {
    var i = 0;
    return tpl.replace(/\{(\d*)\}/g, function (_, d) { var v = d !== '' ? vals[+d] : vals[i]; i++; return v == null ? '' : v; });
  }
  function core(s, depth) {
    depth = depth || 0;
    var e = exact(s); if (e != null) return e;
    for (var i = 0; i < pats.length; i++) {
      var p = pats[i];
      if (s.length < p.pre.length + p.suf.length) continue;
      if (p.pre && s.indexOf(p.pre) !== 0) continue;
      if (p.suf && s.slice(s.length - p.suf.length) !== p.suf) continue;
      var m = p.re.exec(s); if (!m) continue;
      var vals = [];
      for (var j = 1; j <= p.n; j++) { var c = m[j], ct = c.trim(), x = ct && /[A-Za-zÀ-ỹ]/.test(ct) ? exactCI(ct) : null; vals.push(x != null ? c.replace(ct, x) : c); }
      return fill(exact(p.key), vals);
    }
    // Câu ghép bằng " · " (nhiều mảnh nối nhau trong mã): dịch từng mảnh
    if (depth < 2 && s.indexOf(' · ') > 0) {
      var segs = s.split(' · '), changed = false;
      for (var q = 0; q < segs.length; q++) {
        var sg = segs[q], r = core(sg, depth + 1);
        if (r == null && q > 0) { r = core('· ' + sg, depth + 1); if (r != null) r = r.replace(/^·\s*/, ''); }
        if (r != null) { segs[q] = r; changed = true; }
      }
      if (changed) return segs.join(' · ');
    }
    // "Nhãn: giá trị"
    var ci = s.indexOf(': ');
    if (ci > 2 && ci < 60) { var hd = exact(s.slice(0, ci + 1)); if (hd != null) return hd + (/[：:]$/.test(hd) && /[：]$/.test(hd) ? '' : ' ') + s.slice(ci + 2); }
    return null;
  }
  function tr(s) {
    if (!table || s == null) return s;
    s = String(s);
    var t = s.trim(); if (!t || !/[A-Za-zÀ-ỹ]/.test(t)) return s;
    var hit = cache.get(t);
    if (hit === undefined) { hit = core(t, 0); if (cache.size > 6000) cache.clear(); cache.set(t, hit); }
    if (hit == null) return s;
    var lead = s.slice(0, s.indexOf(t.charAt(0))), tail = s.slice(s.lastIndexOf(t.charAt(t.length - 1)) + 1);
    return lead + hit + tail;
  }

  function skipped(el) { try { return !!(el && el.closest && el.closest(SKIP)); } catch (e) { return false; } }
  function skippedA(el) { try { return !!(el && el.closest && el.closest(SKIP_ATTR)); } catch (e) { return false; } }
  function doText(n) {
    var src = n.__i18nSrc;
    if (src != null && n.data !== n.__i18nOut) { src = null; n.__i18nSrc = null; }   // app đã ghi chữ mới
    if (src == null) src = n.data;
    var out = table ? tr(src) : src;
    if (out !== n.data) { busy = true; n.data = out; busy = false; }
    if (out !== src) { n.__i18nSrc = src; n.__i18nOut = out; } else { n.__i18nSrc = null; n.__i18nOut = null; }
  }
  function doAttrs(el) {
    if (!el.getAttribute) return;
    var rec = attrSrc.get(el);
    for (var i = 0; i < ATTRS.length; i++) {
      var a = ATTRS[i], cur = el.getAttribute(a);
      if (cur == null) continue;
      var r = rec && rec[a], src = (r && cur === r.out) ? r.src : cur;
      var out = table ? tr(src) : src;
      if (out !== cur) { busy = true; el.setAttribute(a, out); busy = false; }
      if (out !== src) { if (!rec) { rec = {}; attrSrc.set(el, rec); } rec[a] = { src: src, out: out }; } else if (rec) delete rec[a];
    }
  }
  function walk(root) {
    if (!root) return;
    if (root.nodeType === 3) { if (!skipped(root.parentElement)) doText(root); return; }
    if (root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11) return;
    if (root.nodeType === 1 && !skippedA(root)) doAttrs(root);
    if (root.nodeType === 1 && skipped(root)) return;
    var w = document.createTreeWalker(root, 5 /* ELEMENT | TEXT */, {
      acceptNode: function (n) {
        if (n.nodeType === 1) { try { if (n.matches(SKIP)) return 2; } catch (e) {} return 3; }   // REJECT con của vùng bỏ qua; SKIP chính phần tử (vẫn đi tiếp con)
        return 1;
      },
    });
    var n, texts = [], els = [];
    // acceptNode trả 3 (SKIP) cho phần tử nên chỉ nhận text; xử lý thuộc tính riêng
    while ((n = w.nextNode())) texts.push(n);
    for (var i = 0; i < texts.length; i++) doText(texts[i]);
    if (root.querySelectorAll) {
      els = root.querySelectorAll('[placeholder],[title],[aria-label]');
      for (var j = 0; j < els.length; j++) if (!skippedA(els[j])) doAttrs(els[j]);
    }
  }
  function onMut(list) {
    if (busy) return;
    for (var i = 0; i < list.length; i++) {
      var m = list[i];
      if (m.type === 'characterData') { var t = m.target; if (t.__i18nOut != null && t.data === t.__i18nOut) continue; if (!skipped(t.parentElement)) doText(t); }
      else if (m.type === 'attributes') { if (!skippedA(m.target)) doAttrs(m.target); }
      else for (var j = 0; j < m.addedNodes.length; j++) walk(m.addedNodes[j]);
    }
  }
  function observe() {
    if (obs || typeof MutationObserver === 'undefined' || !document.body) return;
    obs = new MutationObserver(onMut);
    obs.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  }

  // Bảng chữ cho phần Android (thông báo, bong bóng nổi, trình duyệt) — gửi sang native, native tự lưu lại.
  function pushNative() {
    try {
      var map = {};
      if (table) { if (fb) for (var k in fb) map[k] = fb[k]; for (var k2 in table) map[k2] = table[k2]; }
      if (window.Host && window.Host.call) window.Host.__rawCall('setI18n', lang, JSON.stringify(map));
    } catch (e) {}
  }

  function readPref() { try { var v = window.Host && window.Host.read ? window.Host.read('settings.json') : null; return v ? (JSON.parse(v).uiLang || 'auto') : 'auto'; } catch (e) { return 'auto'; } }
  var pref = 'auto';
  function apply(p) {
    if (p != null) pref = p;
    var next = resolve(pref);
    lang = next; build();
    try { document.documentElement.lang = next === 'zh' ? 'zh-Hans' : next; } catch (e) {}
    var was = applied;
    if (table) { observe(); if (document.body) walk(document.body); applied = true; }
    else {   // tiếng Việt = chữ gốc: trả lại chữ gốc một lần rồi thôi theo dõi (không tốn gì khi dùng tiếng Việt)
      if (obs) { obs.disconnect(); obs = null; }
      if (was && document.body) walk(document.body);
      applied = false;
    }
    pushNative();
    return next;
  }

  // Bọc Host.call: dịch chữ gửi ra thông báo / thanh tiến độ / cửa sổ nổi của Android
  function wrapHost() {
    var H = window.Host; if (!H || !H.call || H.__rawCall) return;
    var raw = H.call.bind(H); H.__rawCall = raw;
    H.call = function (name) {
      var a = Array.prototype.slice.call(arguments, 1);
      if (table) {
        try {
          if (name === 'notify') { a[0] = tr(a[0]); if (a.length > 1) a[1] = tr(a[1]); }
          else if (name === 'progress') a[0] = tr(a[0]);
          else if (name === 'overlay' && typeof a[1] === 'string') {
            if (a[1].charAt(0) === '{') {
              var o = JSON.parse(a[1]); o.status = trLine(o.status);
              if (Array.isArray(o.msgs)) o.msgs = o.msgs.map(function (m) { if (/^🧑 /.test(m)) return m; var ls = String(m).split('\n'); ls[ls.length - 1] = trLine(ls[ls.length - 1]); return ls.join('\n'); });
              a[1] = JSON.stringify(o);
            } else a[1] = tr(a[1]);
          }
        } catch (e) {}
      }
      return raw.apply(null, [name].concat(a));
    };
  }
  // Dòng kiểu "⌨ Chạy lệnh ls -la (2/5)": dịch phần việc (verb) đứng đầu, giữ nguyên phần tham số.
  function trLine(s) {
    if (!table || !s) return s;
    var whole = tr(s); if (whole !== s) return whole;
    var m = /^(\S+ )?([\s\S]*)$/.exec(s), icon = m[1] || '', rest = m[2], best = null;
    if (icon && /[A-Za-zÀ-ỹ]/.test(icon)) { icon = ''; rest = s; }
    var words = rest.split(' ');
    for (var n = Math.min(5, words.length); n >= 1; n--) { var head = words.slice(0, n).join(' '), x = exact(head); if (x != null) { best = x + (n < words.length ? ' ' + words.slice(n).join(' ') : ''); break; } }
    return best != null ? icon + best : s;
  }

  window.I18N = {
    LANGS: LANGS, resolve: resolve, nameOf: nameOf, sysLang: sysLang, t: function (s) { return table ? tr(s) : s; },
    apply: apply, get lang() { return lang; }, get pref() { return pref; },
  };
  wrapHost();
  pref = readPref();
  lang = resolve(pref); build();
  try { document.documentElement.lang = lang === 'zh' ? 'zh-Hans' : lang; } catch (e) {}
  var boot = function () { apply(null); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else setTimeout(boot, 0);
  window.addEventListener('languagechange', function () { if (pref === 'auto') apply(null); });
})();
