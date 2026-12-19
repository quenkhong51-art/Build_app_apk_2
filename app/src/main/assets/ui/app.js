/* Giao diện kiểu ứng dụng Claude: đoạn chat, công cụ, xin phép, trình duyệt tích hợp. */
'use strict';
const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Hiển thị đẹp phần ghi chú đính kèm trong bong bóng: biến "[Đã tải lên tệp: path]" / "[Ảnh đã lưu: path]" thành chip icon + tên file
function fmtUserText(t) {
  const chip = (ic, p) => `<span class="nchip">${ic}<span>${p.split('/').pop()}</span></span>`;
  return esc(t)
    .replace(/\[Đã tải lên tệp: ([^\]]+)\]/g, (m, p) => chip(MI.file, p))
    .replace(/\[Ảnh đã lưu: ([^\]]+)\]/g, (m, p) => chip(MI.img, p));
}
let CODES = [];
let _codesBase = 0;   // số mục CODES thuộc phần tin đã xong (patchLive cắt về mốc này)

/* ───── biểu tượng ───── */
const IC = {
  menu: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 7h16M4 12h11M4 17h16"/></svg>',
  newc: '<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6"/><path d="M17.5 3.5a2.1 2.1 0 0 1 3 3L12 15l-4 1 1-4z"/></svg>',
  globe: '<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z"/></svg>',
  bolt: '<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M13 2 4 14h7l-1 8 9-12h-7l1-8z"/></svg>',
  plus: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  mic: '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>',
  up: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M6 11l6-6 6 6"/></svg>',
  stop: '<svg width="14" height="14" viewBox="0 0 24 24"><rect x="5" y="5" width="14" height="14" rx="2.5" fill="currentColor"/></svg>',
  copy: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h8"/></svg>',
  retry: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M20 12a8 8 0 1 1-2.3-5.6M20 4v5h-5"/></svg>',
  cont: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M7 5.5v13l10-6.5z"/></svg>',
  back: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>',
  gear: '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
  dots: '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg>',
  vdots: '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="12" cy="19" r="1.8"/></svg>',
  chev: '<svg class="chev-s" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 9l6 6 6-6"/></svg>',
  octo: '<svg viewBox="0 0 48 48" width="100%" height="100%" fill="currentColor"><path d="M24 5c-8.6 0-14.2 6-14.2 13.7 0 4.6 1.8 7.9 4.4 10.1h19.6c2.6-2.2 4.4-5.5 4.4-10.1C38.2 11 32.6 5 24 5z"/><path d="M14.5 27.6c-1.8 4.3-4.6 6.8-7.8 7.5-1.1.3-.9 1.9.3 1.8 4.6-.3 8.2-3.3 10.3-8.1zM18.4 28.7c-.4 5.3-2.4 9.2-5.3 11.3-.9.7-.2 2 .9 1.5 4-1.9 6.6-6.4 7.1-12.5zM22.6 29c.1 5.2-.4 9.6-1.7 12.5-.4 1 .9 1.7 1.6.8 2-2.9 3-7.5 3-13.3zM26 29c.5 6.1 3.2 10.6 7.1 12.5 1.1.5 1.8-.8.9-1.5-2.9-2.1-4.9-6-5.3-11.3zM30.1 28.8c2.1 4.8 5.7 7.8 10.3 8.1 1.2.1 1.4-1.5.3-1.8-3.2-.7-6-3.2-7.8-7.5z"/><circle cx="19" cy="18" r="2.6" fill="var(--bg)"/><circle cx="29" cy="18" r="2.6" fill="var(--bg)"/></svg>',
  spark: '<svg class="spark" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2l1.6 6.4L20 7l-4.7 4.6L20 17l-6.4-1.4L12 22l-1.6-6.4L4 17l4.7-5.4L4 7l6.4 1.4z"/></svg>',
  inspect: '<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12h4l2 5 4-12 2 7h6"/></svg>',
};
$('#btn-menu').innerHTML = IC.menu; $('#btn-new').innerHTML = IC.newc; $('#btn-browser').innerHTML = IC.globe; $('#btn-auto').innerHTML = IC.bolt; $('#btn-inspect').innerHTML = IC.inspect; $('#btn-more').innerHTML = IC.dots;

/* Bộ icon đơn sắc (đen/trắng) cho các menu — thay emoji màu */
const _svg = d => `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const MI = {
  cam: _svg('<path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/>'),
  img: _svg('<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.6"/><path d="M21 15l-5-5L5 21"/>'),
  file: _svg('<path d="M21.44 11.05l-9.19 9.19a5 5 0 0 1-7.07-7.07l9.19-9.19a3.5 3.5 0 0 1 4.95 4.95L9.9 18.6a1.5 1.5 0 0 1-2.12-2.12l8.49-8.49"/>'),
  globe: _svg('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z"/>'),
  page: _svg('<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h8"/>'),
  cmd: _svg('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9l3 3-3 3M13 16h4"/>'),
  term: _svg('<path d="M7 5l11 7-11 7z"/>'),
  folder: _svg('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>'),
  chart: _svg('<path d="M3 3v18h18"/><path d="M7 15v3M12 10v8M17 6v12"/>'),
  bolt: _svg('<path d="M13 2 4 14h7l-1 8 9-12h-7l1-8z"/>'),
  eye: _svg('<path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z"/><circle cx="12" cy="12" r="3"/>'),
  edit: _svg('<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>'),
  copy: _svg('<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h8"/>'),
  select: _svg('<path d="M4 7V5a1 1 0 0 1 1-1h2M17 4h2a1 1 0 0 1 1 1v2M20 17v2a1 1 0 0 1-1 1h-2M7 20H5a1 1 0 0 1-1-1v-2"/><path d="M9 9h6M9 12h6M9 15h3"/>'),
  cut: _svg('<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M20 4L8.1 15.9M14.5 14.5 20 20M8.1 8.1 12 12"/>'),
  export: _svg('<path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/><path d="M12 3v13M7 8l5-5 5 5"/>'),
  trash: _svg('<path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m2 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M10 11v6M14 11v6"/>'),
  pin: _svg('<path d="M9 4h6l-1 7 3 3v1H7v-1l3-3z"/><path d="M12 15v5"/>'),
  box: _svg('<path d="M21 8V7l-9-4-9 4v10l9 4 9-4V8z"/><path d="M3 7l9 4 9-4M12 11v10"/>'),
  music: _svg('<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>'),
  video: _svg('<rect x="2" y="5" width="15" height="14" rx="2"/><path d="M17 9l5-3v12l-5-3z"/>'),
  gear: _svg('<circle cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-2.7 1.1V21a2 2 0 1 1-4 0v-.1A1.6 1.6 0 0 0 7 19.4a1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.6 1.6 0 0 0 2.6 15H2a2 2 0 1 1 0-4h.1A1.6 1.6 0 0 0 4 7a1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A1.6 1.6 0 0 0 9 2.6V2a2 2 0 1 1 4 0v.1A1.6 1.6 0 0 0 17 4a1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8v.1A1.6 1.6 0 0 0 22 11h.1a2 2 0 1 1 0 4H22a1.6 1.6 0 0 0-1.5 1z"/>'),
  doc: _svg('<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/>'),
};
$('#btn-plus').innerHTML = IC.plus; $('#btn-mic').innerHTML = IC.mic; $('#set-back').innerHTML = IC.back;
$('.logo-sm').innerHTML = IC.octo; $('.ic-new').outerHTML = IC.newc; $('.ic-gear').outerHTML = IC.gear;

/* ───── trạng thái ───── */
const DEFAULTS = { uiLang: 'auto', profiles: [], activeProfile: null, permission: 'ask', rootAuto: false, keepScreen: true, name: '', instructions: '', theme: 'auto', voice: false, maxSteps: 60, unlimitedSteps: false, maxTokens: 8192, customTools: [], patches: [], patchesOff: false, auditOff: false, memory: [], schedules: [], cmdTimeout: 120, noTimeLimit: false, verifyAlways: true, verifyRounds: 1, preTrim: false, summarize: true, offloadBig: true, promptLimit: 0, compactChunk: 10, compactKeep: 100, compactMode: 'claude', compactPct: 100, recallChars: 1600, autoRecall: true, sumTimeout: 10, antiStuck: true, antiStuckMode: 'llm', stuckCheckEvery: 20, ctxDropPct: 60, promptLang: 'vi', leanPrompt: false, memoryOff: false, skills: [], subAgentSteps: 50, subUnlimited: false, subParallel: 5, subModel: '', showReasoning: true, reasoningLevel: 'auto', selfEdit: false, a11yControl: false, screenCap: false, bubbleAlways: false };
const loadJSON = (n, d) => { try { const v = Host.read(n); return v ? JSON.parse(v) : d; } catch (e) { return d; } };
let settings = Object.assign({}, DEFAULTS, loadJSON('settings.json', {}));
let index = loadJSON('chats.json', []);          // [{id,title,updated}]
let chat = null;                                  // đoạn chat đang mở
const runs = {};                                  // chatId -> {run, live, toolsRunning:Set, approval}
const open = new Set();                           // tool row đang mở
const boxOpen = new Set();                         // nhánh (bước / mục nén) đang mở — giữ qua các lần render
const boxSeen = new Set();                         // nhánh đã gặp (để áp mặc định mở/đóng đúng 1 lần)
let boxChat = null;                                // nhánh thuộc đoạn chat nào (đổi chat thì xoá)
const inspAll = new Set();                         // mục Kiểm tra đang mở rộng (xem tất cả)
const saveSettings = () => { if (window.__bakLock) return; Host.write('settings.json', JSON.stringify(settings)); };   // __bakLock: vừa khôi phục, chờ mở lại app — không ghi đè
// Danh sách chọn ngôn ngữ giao diện: mỗi ngôn ngữ ghi bằng chính tiếng của nó; "Theo hệ thống" hiện ngôn ngữ đang được nhận ra từ Android.
function uiLangOptions() {
  const I = window.I18N; if (!I) return '<option value="auto">Tiếng Việt</option>';
  const cur = settings.uiLang || 'auto', sys = I.sysLang();
  const auto = (I.t('Theo hệ thống') || 'Theo hệ thống') + ' (' + I.nameOf(sys) + ')';
  return `<option value="auto"${cur === 'auto' ? ' selected' : ''}>${esc(auto)}</option>` + I.LANGS.map(([k, n]) => `<option value="${k}"${cur === k ? ' selected' : ''}>${esc(n)}</option>`).join('');
}

/* ───── Kiểm tra (inspector): prompt gần nhất + sự kiện nén/lưu file — RIÊNG từng đoạn chat ───── */
function inspOf(c) { return c._insp || (c._insp = { prompts: [], events: [] }); }
function flattenPrompt(sys, ctx) {
  const part = c => c.type === 'text' ? c.text
    : c.type === 'tool_use' ? `→ gọi ${c.name}(${JSON.stringify(c.input || {})})`
    : c.type === 'tool_result' ? '← kết quả: ' + (Array.isArray(c.content) ? c.content.map(x => x.type === 'image' ? '[ảnh]' : (x.text || '')).join(' ') : (c.content || ''))
    : c.type === 'image' ? '[ảnh]' : `[${c.type}]`;
  const msgs = (ctx || []).map(m => `[${m.role}]\n` + (m.content || []).map(part).join('\n')).join('\n\n');
  return 'SYSTEM:\n' + sys + '\n\n====== HỘI THOẠI GỬI MODEL ======\n' + msgs;
}
function pushPrompt(c, sys, ctx, cfg) {
  const d = inspOf(c);
  const mc = (window.Agent && Agent.msgChars) ? Agent.msgChars : c2 => JSON.stringify(c2 || '').length;   // ảnh không tính (bản 232)
  d.prompts.unshift({ t: Date.now(), model: cfg && cfg.model || '', chars: (sys || '').length + (ctx || []).reduce((a, m) => a + mc(m.content) + 20, 0), msgs: (ctx || []).length, text: flattenPrompt(sys, ctx) });
  if (d.prompts.length > 5) d.prompts.length = 5;
  if (c === chat && $('#inspectpage').classList.contains('on')) openInspect();
}
function pushEvent(c, kind, text, detail, body, quiet) {
  const d = inspOf(c);
  d.events.unshift({ t: Date.now(), kind, text, detail: detail || '', body: body || '' });
  // bản 232: giới hạn THEO TỪNG LOẠI (bản cũ giới hạn 60 tổng → mục nén/lưu file đẩy mất các lần kiểm tra kẹt)
  let same = 0;
  for (let i = 0; i < d.events.length; i++) if (d.events[i].kind === kind && ++same > 40) { d.events.splice(i, 1); i--; }
  if (d.events.length > 300) d.events.length = 300;
  if (!quiet && kind !== 'recall' && kind !== 'stuck-detect' && kind !== 'memory') toast(text);   // báo tiến trình ngay (nhớ lại / phát hiện lặp / ghi nhớ thì chỉ ghi vào Kiểm tra, không toast)
  if (c === chat && $('#inspectpage').classList.contains('on')) openInspect();
}

/* ───── nhật ký kiểm toán (ghi mọi hành động của agent, append-only) ───── */
const AUDIT_FILE = 'audit.jsonl';
function appendAudit(e) { if (settings.auditOff) return; try { Host.append(AUDIT_FILE, JSON.stringify(e) + '\n'); } catch (err) {} }
function readAudit(maxBytes) {
  const raw = (Host.tail ? Host.tail(AUDIT_FILE, maxBytes || 300000) : (Host.read(AUDIT_FILE) || '')) || '';
  const out = [];
  for (const ln of raw.split('\n')) { const s = ln.trim(); if (!s) continue; try { out.push(JSON.parse(s)); } catch (e) {} }
  return out;
}

/* ───── mô hình đã lưu (hồ sơ) ───── */
const newPid = () => 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
const profiles = () => settings.profiles || (settings.profiles = []);
const getActive = () => activeProfile(settings);
const maskKey = k => !k ? '' : k.length <= 8 ? '••••' : k.slice(0, 4) + '…' + k.slice(-4);
function autoName(p) {
  const cm = CLAUDE_MODELS.find(m => m.id === p.model);
  if (p.provider === 'anthropic') return 'Claude ' + (cm ? cm.name : (p.model || PROVIDERS.anthropic.model));
  const P = PROVIDERS[p.provider] || PROVIDERS.custom;
  return `${P.label.replace(/ \(.*\)$/, '')} · ${(p.model || P.model || '?').replace(/^.*\//, '')}`;
}
const profileName = p => (p.name || '').trim() || autoName(p);
/** Thêm/sửa hồ sơ (dùng cả trong test). */
function upsertProfile(p, activate) {
  const ps = profiles(); p = Object.fromEntries(Object.entries(p || {}).filter(([, v]) => v !== undefined));
  const i = p.id ? ps.findIndex(x => x.id === p.id) : -1;
  if (i >= 0) p = ps[i] = Object.assign(ps[i], p);
  else ps.push(p = Object.assign({ name: '', provider: 'anthropic', model: '', key: '', baseUrl: '', ctx: 0 }, p, { id: p.id || newPid() }));
  if (activate || !settings.activeProfile || !(ps.some(x => x.id === settings.activeProfile) || (settings.groups || []).some(g => g.id === settings.activeProfile))) { settings.activeProfile = p.id; if (activate && chat) chat.model = p.id; }
  saveSettings(); updateComposer();
  return p;
}
function deleteProfile(id) {
  settings.profiles = profiles().filter(p => p.id !== id);
  for (const g of settings.groups || []) { g.members = (g.members || []).filter(x => x !== id); if (g.disabled) delete g.disabled[id]; if (g.fails) delete g.fails[id]; }
  if (settings.activeProfile === id) settings.activeProfile = settings.profiles[0] ? settings.profiles[0].id : null;
  saveSettings(); updateComposer();
}
function setActive(id) {
  settings.activeProfile = id; saveSettings();
  if (typeof chat !== 'undefined' && chat) {   // lưu vào phiên đang mở (phiên khác giữ nguyên lựa chọn của nó)
    chat.model = id; const x = index.find(i => i.id === chat.id);
    if (x && x.model !== id) { x.model = id; Host.write('chats.json', JSON.stringify(index)); }
  }
  updateComposer();
}
/* ───── nhóm API ───── */
const groups = () => {
  const gs = settings.groups || (settings.groups = []);
  // bản cũ tắt hẳn API cả khi lỗi tạm (503 quá tải, 429…) → bật lại để chúng được nghỉ rồi tự dùng lại như luật mới
  if (!groups._mig) { groups._mig = true; for (const g of gs) for (const [id, o] of Object.entries(g.disabled || {})) if (o && !o.manual && !o.hard && /HTTP (0|408|429|5\d\d)\b|high demand|overloaded|quá tải|timeout|kết nối/i.test(o.reason || '')) delete g.disabled[id]; }
  return gs;
};
const groupModeName = m => m === 'roundrobin' ? 'Xoay vòng mỗi lần gọi' : 'Dự phòng khi lỗi';
function upsertGroup(g, activate) {
  const gs = groups(); const i = g.id ? gs.findIndex(x => x.id === g.id) : -1;
  if (i >= 0) g = gs[i] = Object.assign(gs[i], g);
  else gs.push(g = Object.assign({ name: 'Nhóm API', mode: 'failover', members: [], fails: {}, disabled: {}, rr: 0 }, g, { id: g.id || 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5) }));
  if (activate) { settings.activeProfile = g.id; if (chat) chat.model = g.id; }
  saveSettings(); updateComposer(); return g;
}
function deleteGroup(id) {
  settings.groups = groups().filter(g => g.id !== id);
  if (settings.activeProfile === id) settings.activeProfile = profiles()[0] ? profiles()[0].id : null;
  saveSettings(); updateComposer();
}
API_HOOK.onGroup = (kind, text, detail) => { if (chat) pushEvent(chat, kind, text, detail, '', true); try { updateComposer(); } catch (e) {} };   // chỉ ghi vào Kiểm tra, không hiện thông báo nổi
API_HOOK.save = () => saveSettings();
API_HOOK.onDisable = (name, gname, why) => { try { updateComposer(); } catch (e) {} toast('⛔ Đã đóng ' + name + ' trong nhóm ' + gname); try { if (!document.hasFocus()) Host.call('notify', 'Octopus', '⛔ Đã đóng ' + name + ' trong nhóm ' + gname + ': ' + why.slice(0, 120)); } catch (e) {} };
/** Vị trí (1, 2, 3…) trong nhóm của API vừa trả lời; chưa gọi lần nào (hoặc API đó đã tắt) thì là API sẽ được dùng tiếp. */
function groupCurIdx(g) {
  const mem = g.members || [], off = g.disabled || {}, ok = id => profiles().some(p => p.id === id) && !off[id] && !groupCool(g, id);
  if (g.lastId && ok(g.lastId)) return mem.indexOf(g.lastId) + 1;
  const k = mem.findIndex(ok); return k + 1;
}
/** Một API trong nhóm: số thứ tự, tên, trạng thái, công tắc bật/tắt nhanh. */
/** Lý do ngắn cho bản ghi cũ (chưa có .short): đoán từ chữ lỗi gốc. */
function gmShort(o) {
  if (o.short) return o.short;
  const r = String(o.reason || ''), st = +((r.match(/HTTP (\d{3})/) || [])[1] || o.status || 0);
  return apiShortWhy({ status: st, message: r, raw: r });
}
function gmOffWhy(o) { return o.manual ? 'Bạn đã tắt API này' : o.daily ? 'Tắt vì hết hạn mức ngày' : `Tắt vì lỗi cần bạn sửa: ${gmShort(o)}`; }
const hhmm = t => { const d = new Date(t); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
function gmRowHTML(g, p, i) {
  const o = (g.disabled || {})[p.id], c = !o && groupCool(g, p.id);
  const sub = o ? esc(gmOffWhy(o)) : c ? `<span>Tạm nghỉ, tự bật lại lúc ${hhmm(c.until)}</span> · <span>${esc(gmShort(c))}</span>` : pSub(p);
  const raw = (o && !o.manual && o.reason) || (c && c.reason) || '';
  return `<div class="gm${o ? ' off' : c ? ' cool' : ''}${!o && !c && groupCurIdx(g) === i + 1 ? ' cur' : ''}"><span class="gm-n">${i + 1}</span><span class="gm-t"${raw ? ` title="${esc(raw)}"` : ''}><b>${esc(profileName(p))}</b><small>${sub}</small></span><span class="sw${o ? '' : ' on'}" role="switch" aria-checked="${o ? 'false' : 'true'}" data-gtog="${esc(g.id)}|${esc(p.id)}"></span></div>`;
}
/** Bật / tắt nhanh một API trong nhóm (tắt tay → không tự bật lại). Trả về trạng thái mới (true = bật). */
function toggleGroupMember(gid, pid) {
  const g = groups().find(x => x.id === gid), p = profiles().find(x => x.id === pid);
  if (!g || !p) return null;
  g.disabled = g.disabled || {}; g.fails = g.fails || {};
  const turnOn = !!g.disabled[pid];
  if (turnOn) delete g.disabled[pid]; else g.disabled[pid] = { manual: true, reason: 'Tắt tay', t: Date.now() };
  g.fails[pid] = 0; if (g.cool) delete g.cool[pid];
  saveSettings(); updateComposer();
  toast(turnOn ? `Đã bật ${profileName(p)} trong nhóm ${g.name}` : `Đã tắt ${profileName(p)} trong nhóm ${g.name}`);
  return turnOn;
}
/** Nhóm đang thu gọn? Bạn chưa chọn thì: nhóm đang dùng mở, các nhóm khác thu gọn. */
function groupFolded(g) { return typeof g.fold === 'boolean' ? g.fold : settings.activeProfile !== g.id; }
function groupHTML(g) {
  const on = settings.activeProfile === g.id, off = g.disabled || {}, fold = groupFolded(g);
  const ms = (g.members || []).map(id => profiles().find(p => p.id === id)).filter(Boolean);
  const live = ms.filter(p => !off[p.id]).length;
  return `<div class="row prof grp-row${on ? ' on' : ''}${fold ? ' fold' : ''}${ms.length && !live ? ' gdead' : ''}" data-gid="${esc(g.id)}">
    <div class="grp-h"><span class="gav">⇄</span><div class="rl"><b>${esc(g.name || 'Nhóm API')}</b>${on ? ' <span class="pon">Đang dùng</span>' : ''}<small><span>${esc(groupModeName(g.mode))}</span> · <span class="gq-c ${live === ms.length ? 'ok' : live ? 'part' : 'none'}">${live}/${ms.length} API đang bật</span></small></div>
      <div class="gbtns"><button class="ib sm" data-gedit="${esc(g.id)}" aria-label="Sửa">✎</button><button class="ib sm" data-gdel="${esc(g.id)}" aria-label="Xoá">🗑</button><button class="ib sm gfold" data-gfold="${esc(g.id)}" aria-label="${fold ? 'Mở nhóm' : 'Thu gọn nhóm'}" aria-expanded="${fold ? 'false' : 'true'}"><i class="chev"></i></button></div></div>
    <div class="gmem">${ms.map((p, i) => gmRowHTML(g, p, i)).join('') || '<small>Chưa có API nào trong nhóm</small>'}</div></div>`;
}
/** Tạo / sửa nhóm API — bảng trượt từ dưới lên, mỗi API một hàng đầy đủ (chạm để chọn, ↑↓ đổi thứ tự). */
function editGroup(id) {
  const old = id ? groups().find(g => g.id === id) : null;
  const ps = profiles(), off = (old && old.disabled) || {};
  let pick = ((old && old.members) || []).filter(x => ps.some(p => p.id === x));
  let mode = (old && old.mode) || 'failover';
  const hint = () => mode === 'roundrobin' ? 'Mỗi lần gọi dùng API kế tiếp theo vòng. API lỗi được thử lại 1 lần: lỗi tạm (quá tải, giới hạn theo phút) thì tạm nghỉ rồi tự bật lại; hết hạn mức ngày, sai key hay sai model thì tắt hẳn.' : 'Dùng API số 1 tới khi nó lỗi, rồi dùng tiếp API kế theo thứ tự. Hết danh sách mới quay lại API số 1. API lỗi được thử lại 1 lần: lỗi tạm (quá tải, giới hạn theo phút) thì tạm nghỉ rồi tự bật lại; hết hạn mức ngày, sai key hay sai model thì tắt hẳn.';
  const rowHTML = p => {
    const k = pick.indexOf(p.id), on = k >= 0, dead = on && off[p.id];
    return `<div class="gfr${on ? ' on' : ''}${dead ? ' dead' : ''}" data-gp="${esc(p.id)}">
      <span class="gfr-ck">${on ? k + 1 : ''}</span>
      <span class="gfr-t"><b>${esc(profileName(p))}</b><small>${pSub(p)}</small>${dead ? `<small class="gfr-why">${esc(gmOffWhy(off[p.id]).slice(0, 140))}</small>` : ''}</span>
      ${dead ? `<button class="btn sm gfr-en" data-gen="${esc(p.id)}">Bật lại</button>` : ''}
      ${on ? `<span class="gfr-mv"><button class="ib sm" data-gup="${esc(p.id)}" aria-label="Lên"${k === 0 ? ' disabled' : ''}>↑</button><button class="ib sm" data-gdn="${esc(p.id)}" aria-label="Xuống"${k === pick.length - 1 ? ' disabled' : ''}>↓</button></span>` : ''}
    </div>`;
  };
  const list = () => [...pick.map(x => ps.find(p => p.id === x)).filter(Boolean), ...ps.filter(p => !pick.includes(p.id))].map(rowHTML).join('');
  sheet(`<h3>${old ? 'Sửa nhóm API' : 'Tạo nhóm API'}</h3>
    <div class="gfx">
      <label class="gfx-l">Tên nhóm<input id="gf-name" value="${esc((old && old.name) || '')}" placeholder="Vd: Gemini + OpenRouter" autocomplete="off"></label>
      <div class="gfx-l">Cách dùng</div>
      <div class="seg" id="gf-mode"><button type="button" data-gm="failover">Dự phòng khi lỗi</button><button type="button" data-gm="roundrobin">Xoay vòng</button></div>
      <small class="gfx-hint" id="gf-hint"></small>
      <label class="gfx-l">Thời gian tạm nghỉ khi lỗi tạm<span class="gf-cool"><input id="gf-cool" type="number" inputmode="numeric" min="5" max="3600" step="5" value="${esc(String(old ? groupCoolSec(old) : GROUP_COOL_SEC))}"><span>giây</span></span></label>
      <small class="gfx-hint">Quá tải hay giới hạn theo phút: API nghỉ chừng này rồi tự bật lại. Máy chủ yêu cầu chờ lâu hơn thì chờ theo máy chủ.</small>
      <div class="gfx-l gfx-sw"><span>Tự huỷ khi API không phản hồi</span><div class="sw ${old && old.stallOff ? '' : 'on'}" id="gf-stallon"></div></div>
      <label class="gfx-l" id="gf-stallrow" style="${old && old.stallOff ? 'display:none' : ''}">Thời gian chờ API phản hồi<span class="gf-cool"><input id="gf-stall" type="number" inputmode="numeric" min="30" max="3600" step="10" value="${esc(String(old && !old.stallOff ? groupStallSec(old) : STREAM_IDLE_SEC))}"><span>giây</span></span></label>
      <small class="gfx-hint">API im lặng quá thời gian này thì coi là treo: huỷ và chuyển ngay sang API kế. Mặc định 180 giây (3 phút). Tắt thì chờ đến khi API trả lời hoặc bạn bấm ■. API dùng riêng lẻ (không trong nhóm) không có thời gian chờ.</small>
      <div class="gfx-l gfx-row"><span>Chọn API</span><small id="gf-count"></small></div>
      <div id="gf-mem">${ps.length ? '' : '<small>Chưa có mô hình nào — thêm mô hình trước.</small>'}</div>
    </div>
    <div class="gfx-foot"><button class="btn" id="gf-cancel" type="button">Huỷ</button><button class="btn pri" id="gf-save" type="button">Lưu nhóm</button></div>`);
  const box = $('#gf-mem');
  const sync = () => {
    $$('#gf-mode [data-gm]').forEach(b => b.classList.toggle('on', b.dataset.gm === mode));
    $('#gf-hint').textContent = hint();
    $('#gf-count').textContent = pick.length ? `${pick.length} đã chọn` : '';
    if (ps.length) box.innerHTML = list();
  };
  sync();
  $('#gf-mode').onclick = e => { const b = e.target.closest('[data-gm]'); if (b) { mode = b.dataset.gm; sync(); } };
  box.onclick = e => {
    const up = e.target.closest('[data-gup]'), dn = e.target.closest('[data-gdn]'), en = e.target.closest('[data-gen]'), row = e.target.closest('[data-gp]');
    const mv = (id, d) => { const k = pick.indexOf(id), j = k + d; if (k < 0 || j < 0 || j >= pick.length) return; [pick[k], pick[j]] = [pick[j], pick[k]]; };
    if (up) { mv(up.dataset.gup, -1); return sync(); }
    if (dn) { mv(dn.dataset.gdn, 1); return sync(); }
    if (en) { delete off[en.dataset.gen]; if (old && old.fails) old.fails[en.dataset.gen] = 0; return sync(); }
    if (row) { const v = row.dataset.gp, k = pick.indexOf(v); if (k >= 0) pick.splice(k, 1); else pick.push(v); sync(); }
  };
  $('#gf-cancel').onclick = closeSheet;
  $('#gf-stallon').onclick = e => { const on = e.currentTarget.classList.toggle('on'); $('#gf-stallrow').style.display = on ? '' : 'none'; };
  $('#gf-save').onclick = () => {
    const name = $('#gf-name').value.trim() || 'Nhóm API';
    if (pick.length < 2) return toast('Chọn ít nhất 2 API cho nhóm');
    const coolSec = Math.min(3600, Math.max(5, Math.round(+$('#gf-cool').value || GROUP_COOL_SEC)));
    const stallOff = !$('#gf-stallon').classList.contains('on');
    const stallSec = Math.min(3600, Math.max(30, Math.round(+$('#gf-stall').value || STREAM_IDLE_SEC)));
    const g = upsertGroup({ id: old ? old.id : undefined, name, mode, coolSec, coolMin: undefined, stallOff, stallSec, members: pick.slice() }, !old);
    if (old) g.disabled = Object.fromEntries(Object.entries(off).filter(([k]) => pick.includes(k)));
    saveSettings(); closeSheet(); if ($('#settings').classList.contains('on')) renderSettings(); toast('Đã lưu nhóm ' + g.name);
  };
}
/** Chuyển cấu hình cũ (mỗi provider một key) sang danh sách hồ sơ. */
function migrateProfiles() {
  if (settings.profilesV1) return;
  const keys = settings.keys || {}, models = settings.models || {}, urls = settings.baseUrls || {}, ctx = settings.ctx || {};
  const provs = [...new Set([...Object.keys(keys).filter(k => keys[k]), ...Object.keys(urls).filter(k => urls[k])])].filter(k => PROVIDERS[k]);
  const moved = provs.map(pv => ({ id: newPid(), name: '', provider: pv, model: models[pv] || PROVIDERS[pv].model, key: keys[pv] || '', baseUrl: urls[pv] || '', ctx: +ctx[pv] || 0 }));
  settings.profiles = [...(settings.profiles || []), ...moved];
  if (!settings.activeProfile || !settings.profiles.some(p => p.id === settings.activeProfile)) {
    const act = moved.find(p => p.provider === settings.provider) || settings.profiles[0];
    settings.activeProfile = act ? act.id : null;
  }
  settings.profilesV1 = true;
  saveSettings();
}
migrateProfiles();

/* ───── Nhóm chat: mọi phiên chat thuộc đúng một nhóm (không có phiên ngoài nhóm) ───── */
let projects = loadJSON('projects.json', []);
function saveProjects() { Host.write('projects.json', JSON.stringify(projects)); }
const newProjId = () => 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
function ensureProjects() {
  if (!Array.isArray(projects)) projects = [];
  if (!projects.length) { projects.push({ id: 'p_chung', name: 'Chung', created: Date.now(), used: Date.now() }); saveProjects(); }
  const ids = new Set(projects.map(p => p.id));
  if (!settings.curProject || !ids.has(settings.curProject)) { settings.curProject = projects[0].id; saveSettings(); }
  let ch = false;
  for (const x of index) if (!x.proj || !ids.has(x.proj)) { x.proj = projects[0].id; ch = true; }   // phiên cũ (trước khi có nhóm) → nhóm đầu tiên ("Chung")
  if (ch) Host.write('chats.json', JSON.stringify(index));
}
ensureProjects();
const curProj = () => projects.find(p => p.id === settings.curProject) || projects[0];
/* ───── Mỗi phiên nhớ mô hình (hoặc nhóm API) riêng: index[].model là nơi lưu chính ───── */
const modelOk = id => !!id && ((settings.profiles || []).some(x => x.id === id) || (settings.groups || []).some(g => g.id === id));
(function migrateChatModels() {   // phiên có từ trước: gán mô hình đang dùng lúc cập nhật
  let ch = false; for (const x of index) if (!x.model && settings.activeProfile) { x.model = settings.activeProfile; ch = true; }
  if (ch) Host.write('chats.json', JSON.stringify(index));
})();
const modelOfId = id => (index.find(x => x.id === id) || {}).model;
/** settings riêng cho một phiên: mọi thứ như settings chung, trừ activeProfile = mô hình của phiên (phiên chạy nền không bị đổi theo phiên khác). */
function chatSettings(c) {
  return new Proxy(settings, {
    get: (t, k) => k === 'activeProfile' ? (modelOk(c.model) ? c.model : t.activeProfile) : t[k],
    set: (t, k, v) => { if (k === 'activeProfile') c.model = v; else t[k] = v; return true; },
  });
}
const projById = id => projects.find(p => p.id === id);
const projOfId = id => (index.find(x => x.id === id) || {}).proj;
function projectOf(c) { const id = (c && c.proj) || (c && projOfId(c.id)) || settings.curProject; return projById(id) || curProj(); }
const projCount = pid => index.filter(x => x.proj === pid).length;
function projSorted() { return projects.slice().sort((a, b) => (b.pin ? 1 : 0) - (a.pin ? 1 : 0) || (b.used || 0) - (a.used || 0)); }

function newChat() { return { id: 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), title: '', created: Date.now(), updated: Date.now(), messages: [], cwd: null, allow: {}, views: {}, proj: settings.curProject, model: settings.activeProfile || null, reasoning: settings.reasoningLevel || 'auto' }; }
const saveTimers = {};
function saveChatSoon(c) {   // đoạn chat DÀI: lưu trễ ~1,5 giây, gộp nhiều thay đổi liên tiếp làm một lần ghi; đoạn ngắn lưu ngay như cũ
  if (c.messages.length < 300) return saveChat(c);
  if (saveTimers[c.id]) return;
  saveTimers[c.id] = setTimeout(() => { delete saveTimers[c.id]; try { saveChat(c); } catch (e) {} }, 1500);
}
function saveChat(c) {
  if (!c.messages.length || window.__bakLock) return;
  c.updated = Date.now();
  // Giữ dữ liệu Kiểm tra theo chat (cắt bớt text prompt cho đỡ nặng file)
  const insp = c._insp ? { events: c._insp.events, prompts: (c._insp.prompts || []).map(p => p.text && p.text.length > 30000 ? Object.assign({}, p, { text: p.text.slice(0, 30000) + '\n…[đã cắt bớt khi lưu]' }) : p) } : undefined;
  const lite = Object.assign({}, c, { _error: c._error || null, _ledger: undefined, _ledgerBuilt: undefined, _recall: undefined, _insp: insp, messages: c.messages.map(m => m.role !== 'user' ? m : Object.assign({}, m, {
    content: m.content.map(b => b.type === 'tool_result' && Array.isArray(b.content) ? Object.assign({}, b, { content: b.content.map(x => x.type === 'image' ? { type: 'text', text: '[ảnh chụp màn hình]' } : x) }) : b) })) });
  Host.write(`chats/${c.id}.json`, JSON.stringify(lite));
  const prev = index.find(x => x.id === c.id) || {}, prevPin = prev.pin;   // giữ trạng thái ghim khi chat được cập nhật
  if (!c.proj || !projById(c.proj)) c.proj = (prev.proj && projById(prev.proj)) ? prev.proj : curProj().id;   // phiên luôn thuộc một nhóm chat
  if (prev.proj && projById(prev.proj)) c.proj = prev.proj;   // đã chuyển nhóm ở ngăn kéo → theo danh sách
  if (!c.model) c.model = prev.model || settings.activeProfile || null;
  index = [{ id: c.id, title: c.title || 'Đoạn chat mới', updated: c.updated, pin: prevPin, proj: c.proj, model: c.model }, ...index.filter(x => x.id !== c.id)];
  Host.write('chats.json', JSON.stringify(index));
}
function loadChat(id) { const c = loadJSON(`chats/${id}.json`, null); if (c) { c.allow = c.allow || {}; c.views = c.views || {}; c.proj = projOfId(id) || c.proj || curProj().id; c.model = modelOfId(id) || c.model || null; } return c; }
const R = () => chat && runs[chat.id];

/* ───── công thức toán (KaTeX đóng gói sẵn trong app, chạy cả khi không có mạng) ───── */
const MATH_CACHE = new Map();
function texHTML(tex, display) {
  const k = (display ? 'D' : 'I') + tex;
  if (MATH_CACHE.has(k)) return MATH_CACHE.get(k);
  let h;
  try {
    if (!window.katex) throw 0;
    h = katex.renderToString(tex, { displayMode: !!display, throwOnError: false, strict: 'ignore', trust: false, output: 'html' });
  } catch (e) { h = null; }
  h = h ? (display ? `<span class="mathd">${h}</span>` : `<span class="mathi">${h}</span>`)
        : `<code class="mathraw">${esc(display ? '$$' + tex + '$$' : '$' + tex + '$')}</code>`;
  if (MATH_CACHE.size > 500) MATH_CACHE.clear();
  MATH_CACHE.set(k, h);
  return h;
}
/** Tách mã inline và công thức ra chỗ giữ (\u0001n\u0001) trước khi xử lý markdown.
 *  $$…$$ và \[…\] là công thức khối; $…$ và \(…\) là công thức trong dòng.
 *  $ kiểu tiền tệ không bị bắt: sau $ mở phải là chữ khác khoảng trắng, trước $ đóng cũng vậy,
 *  và $ đóng không được nối liền chữ số (vd "$5 và $10", "$5-$10" giữ nguyên). */
function mdMath(src, keep) {
  const put = h => { keep.push(h); return `\u0001${keep.length - 1}\u0001`; };
  return src
    .replace(/(`+)([^`\n]|[^`\n][\s\S]*?[^`\n])\1(?!`)/g, (m, ticks, code) => ticks.length === 1 && !code.includes('\n') ? put(`<code>${esc(code)}</code>`) : m)
    .replace(/!\[([^\]\n]*)\]\(<?([^)\s>]+)>?\)/g, (m, alt, u) => /^(https?:|data:image\/|\/|~\/|file:)/i.test(u) ? put(mediaHTML({ src: u.replace(/^file:\/\//i, ''), caption: alt, save: /^(https?:|data:)/i.test(u) ? '' : u.replace(/^file:\/\//i, '') })) : m)
    .replace(/\$\$([\s\S]+?)\$\$/g, (m, t) => t.trim() ? put(texHTML(t.trim(), true)) : m)
    .replace(/\\\[([\s\S]+?)\\\]/g, (m, t) => t.trim() ? put(texHTML(t.trim(), true)) : m)
    .replace(/\\\(([^\n]+?)\\\)/g, (m, t) => t.trim() ? put(texHTML(t.trim(), false)) : m)
    .replace(/(^|[^\\$\w])\$(?=[^\s$])((?:\\\$|[^$\n])*?[^\s\\$])\$(?![\d$\w])/g, (m, pre, t) => pre + put(texHTML(t, false)))
    .replace(/(^|[^\\$\w])\$([^\s$\\])\$(?![\d$\w])/g, (m, pre, t) => pre + put(texHTML(t, false)));
}

/* ───── markdown ───── */
function md(src) {
  const blocks = [];
  src = String(src || '').replace(/```([\w+-]*)[^\n]*\n([\s\S]*?)(```|$)/g, (m, lang, code) => {
    CODES.push(code);
    blocks.push(`<div class="cb"><div class="cbh"><span class="grow">${esc(lang || 'code')}</span><button class="mini" data-copy="${CODES.length - 1}">Sao chép</button></div><pre><code>${esc(code.replace(/\n$/, ''))}</code></pre></div>`);
    return `\u0000${blocks.length - 1}\u0000`;
  });
  const keep = [];
  src = mdMath(src, keep);
  const inline = s => esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, '$1<i>$2</i>')
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2">$1</a>')
    .replace(/(^|[\s(])(https?:\/\/[^\s<)]+[^\s<).,;:!?])/g, '$1<a href="$2">$2</a>');
  const out = []; let list = null, table = null, quote = null;
  const flush = () => {
    if (list) { out.push(`<${list.t}>${list.items.map(i => `<li>${i}</li>`).join('')}</${list.t}>`); list = null; }
    if (table) { out.push('<table>' + table.map((r, i) => '<tr>' + r.map(c => i ? `<td>${inline(c)}</td>` : `<th>${inline(c)}</th>`).join('') + '</tr>').join('') + '</table>'); table = null; }
    if (quote) { out.push(`<blockquote>${quote.map(inline).join('<br>')}</blockquote>`); quote = null; }
  };
  for (const line of src.split('\n')) {
    let m;
    if (/^\u0000\d+\u0000$/.test(line.trim())) { flush(); out.push(line.trim()); continue; }
    if (/^\s*\|.*\|\s*$/.test(line)) { if (/^\s*\|[\s:|-]+\|\s*$/.test(line)) continue; if (list || quote) flush(); (table = table || []).push(line.trim().slice(1, -1).split('|').map(c => c.trim())); continue; }
    if ((m = line.match(/^\s*>\s?(.*)/))) { if (list || table) flush(); (quote = quote || []).push(m[1]); continue; }
    if ((m = line.match(/^\s*[-*•]\s+(.*)/))) { if (table || quote) flush(); if (!list || list.t !== 'ul') { flush(); list = { t: 'ul', items: [] }; } list.items.push(inline(m[1])); continue; }
    if ((m = line.match(/^\s*\d+[.)]\s+(.*)/))) { if (table || quote) flush(); if (!list || list.t !== 'ol') { flush(); list = { t: 'ol', items: [] }; } list.items.push(inline(m[1])); continue; }
    flush();
    if ((m = line.match(/^(#{1,4})\s+(.*)/))) { out.push(`<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`); continue; }
    if (/^\s*([-*_])\s*\1\s*\1[\s\1]*$/.test(line)) { out.push('<hr>'); continue; }
    if (!line.trim()) continue;
    out.push(`<p>${inline(line)}</p>`);
  }
  flush();
  return out.join('').replace(/\u0000(\d+)\u0000/g, (m, i) => blocks[+i]).replace(/\u0001(\d+)\u0001/g, (m, i) => keep[+i]);
}

/* ───── ảnh / video / âm thanh trong chat ───── */
const MEDIA_SRC = new Map();
/** src để hiện: link http(s)/data giữ nguyên; đường dẫn tệp → file:// của tệp thật (nhớ 15 giây). null nếu không thấy. */
function mediaSrcOf(src) {
  src = String(src || '');
  if (/^(https?:|data:)/i.test(src)) return src;
  const now = Date.now(), c = MEDIA_SRC.get(src);
  if (c && now - c.t < 15000) return c.v;
  let info = null; try { info = Host.mediaInfo(src); } catch (e) {}
  const v = info && info.path ? 'file://' + info.path.split('/').map(encodeURIComponent).join('/') : null;
  MEDIA_SRC.set(src, { v, t: now }); if (MEDIA_SRC.size > 300) MEDIA_SRC.clear();
  return v;
}
function mediaMime(src, kind) {
  const ext = (String(src || '').split(/[?#]/)[0].split('.').pop() || '').toLowerCase();
  const M = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml', heic: 'image/heic', avif: 'image/avif',
    mp4: 'video/mp4', webm: 'video/webm', mkv: 'video/x-matroska', mov: 'video/quicktime', '3gp': 'video/3gpp', m4v: 'video/mp4',
    mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', oga: 'audio/ogg', wav: 'audio/wav', flac: 'audio/flac', opus: 'audio/opus' };
  return M[ext] || (kind === 'video' ? 'video/mp4' : kind === 'audio' ? 'audio/mpeg' : 'image/jpeg');
}
/** Khối hiện ảnh/video/âm thanh (dùng span để nằm được cả trong đoạn văn). save: đường dẫn tệp để nút Lưu chép vào thư viện. */
function mediaHTML(o) {
  const kind = o.kind || mediaKindOf(o.src) || 'image';
  const shown = o.data || mediaSrcOf(o.src);
  const name = String(o.src || '').split(/[?#]/)[0].split('/').filter(Boolean).pop() || '';
  const cap = o.caption || '';
  if (!shown) return `<span class="mediabox miss"><span class="mb-miss">Không thấy tệp ${esc(name || o.src)}</span></span>`;
  let el;
  if (kind === 'video') el = `<video class="mb-v" src="${esc(shown)}" controls playsinline preload="metadata"></video>`;
  else if (kind === 'audio') el = `<audio class="mb-a" src="${esc(shown)}" controls preload="metadata"></audio>`;
  else el = `<img class="zoomable mb-i" src="${esc(shown)}" alt="${esc(cap || name || 'ảnh')}" loading="lazy">`;
  const local = o.save && !/^(https?:|data:)/i.test(o.save);
  const url = !local && /^https?:\/\//i.test(String(o.src || '')) ? String(o.src) : '';
  const btn = local ? `<button class="mb-save" data-msave="${esc(o.save)}" data-mime="${esc(mediaMime(o.save, kind))}">${MI_SAVE}<span>Lưu</span></button>`
    : url ? `<button class="mb-save" data-murl="${esc(url)}" data-mime="${esc(mediaKindOf(url) ? mediaMime(url, kind) : '')}">${MI_SAVE}<span>Lưu</span></button>` : '';
  const bar = (cap || btn) ? `<span class="mb-bar"><span class="mb-cap">${esc(cap || name)}</span>${btn}</span>` : '';
  return `<span class="mediabox mb-${kind}">${el}${bar}</span>`;
}
const MI_SAVE = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11"/><path d="m7 10 5 5 5-5"/><path d="M5 20h14"/></svg>';
function savedToast(r) {
  if (!r || /^err:/.test(r)) return toast('Không lưu được' + (r ? ': ' + r.slice(4) : ''));
  toast('Đã lưu vào ' + r);
}
/** Vẽ thẻ biểu đồ ra ảnh PNG (nền theo giao diện, có tiêu đề và chú giải) → base64. */
async function chartPNG(box) {
  const S2 = 2, pad = 16;
  const title = (box.querySelector('.ch-title') || {}).textContent || '';
  const cs = getComputedStyle(box), bg = cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)' ? cs.backgroundColor : '#ffffff';
  const fg = getComputedStyle(document.body).color || '#222';
  let img, w, h;
  const svgEl = box.querySelector('svg.chart'), imgEl = box.querySelector('img.ch-img');
  const load = src => new Promise((ok, no) => { const im = new Image(); im.onload = () => ok(im); im.onerror = no; im.src = src; });
  if (svgEl) {
    const vb = (svgEl.getAttribute('viewBox') || '').split(/\s+/).map(Number);
    w = vb[2] || svgEl.clientWidth || 600; h = vb[3] || svgEl.clientHeight || 300;
    const cl = svgEl.cloneNode(true), a = [svgEl, ...svgEl.querySelectorAll('*')], b = [cl, ...cl.querySelectorAll('*')];
    a.forEach((el, i) => { const st = getComputedStyle(el), t = b[i];
      ['fill', 'stroke', 'stroke-width', 'stroke-dasharray', 'opacity', 'font-size', 'font-weight', 'font-family'].forEach(k => { const v = st.getPropertyValue(k); if (v && !(k === 'stroke' && v === 'none' && !t.getAttribute('stroke'))) t.setAttribute(k, v); }); });
    cl.querySelectorAll('title').forEach(t => t.remove());
    cl.setAttribute('xmlns', 'http://www.w3.org/2000/svg'); cl.setAttribute('width', w); cl.setAttribute('height', h);
    img = await load('data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(new XMLSerializer().serializeToString(cl)))));
  } else if (imgEl) {
    img = await load(imgEl.src); w = img.naturalWidth || 600; h = img.naturalHeight || 400;
    if (w > 1600) { h = Math.round(h * 1600 / w); w = 1600; }
  } else throw new Error('no chart');
  const leg = [...box.querySelectorAll('.ch-leg > span, .ch-leg > div')].map(x => ({ c: (x.querySelector('i') || {}).style ? x.querySelector('i').style.background : '', t: x.textContent.trim() })).filter(x => x.t);
  const th = title ? 30 : 0, lh = leg.length ? 22 * Math.ceil(leg.length / 3) + 6 : 0;
  const W = w + pad * 2, H = h + pad * 2 + th + lh;
  const cv = document.createElement('canvas'); cv.width = W * S2; cv.height = H * S2;
  const g = cv.getContext('2d'); g.scale(S2, S2);
  g.fillStyle = bg; g.fillRect(0, 0, W, H);
  if (imgEl) { g.fillStyle = '#ffffff'; g.fillRect(pad, pad + th, w, h); }
  g.fillStyle = fg; g.textBaseline = 'middle';
  if (title) { g.font = '600 16px sans-serif'; g.fillText(title, pad, pad + 10, W - pad * 2); }
  g.drawImage(img, pad, pad + th, w, h);
  g.font = '12px sans-serif';
  leg.forEach((x, k) => { const col = k % 3, row = Math.floor(k / 3), lx = pad + col * ((W - pad * 2) / 3), ly = pad + th + h + 14 + row * 22;
    if (x.c) { g.fillStyle = x.c; g.fillRect(lx, ly - 5, 10, 10); } g.fillStyle = fg; g.fillText(x.t, lx + 15, ly, (W - pad * 2) / 3 - 20); });
  return cv.toDataURL('image/png').split(',')[1];
}
document.addEventListener('click', async e => {
  const cb = e.target.closest('[data-chsave]');
  if (cb) {
    e.stopPropagation(); const box = cb.closest('.chartbox'); if (!box || cb.disabled) return;
    cb.disabled = true;
    try {
      const b64 = await chartPNG(box);
      const t = ((box.querySelector('.ch-title') || {}).textContent || 'bieu-do').trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'bieu-do';
      savedToast(Host.saveMedia(`${t}-${new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '')}.png`, 'image/png', b64));
    } catch (err) { toast('Không lưu được biểu đồ'); }
    cb.disabled = false; return;
  }
  const mb = e.target.closest('[data-msave]');
  if (mb) { e.stopPropagation(); savedToast(Host.saveMediaFile(mb.dataset.msave, mb.dataset.mime)); return; }
  const mu = e.target.closest('[data-murl]');
  if (mu) {
    e.stopPropagation(); if (mu.disabled) return;
    mu.disabled = true; mu.classList.add('busy'); const lab = mu.querySelector('span'); if (lab) lab.textContent = 'Đang tải…';
    try { savedToast(await Host.saveMediaUrl(mu.dataset.murl, '', mu.dataset.mime)); } catch (err) { toast('Không lưu được'); }
    mu.disabled = false; mu.classList.remove('busy'); if (lab) lab.textContent = 'Lưu';
  }
}, true);

/* ───── hiển thị công cụ ───── */
function toolHead(name, input) {
  const ct = !TOOL[name] && (settings.customTools || []).find(x => x.name === name);
  const t = TOOL[name] || (ct ? { icon: '🧩', verb: name, label: i => { try { return (ct.params || []).map(p => i[p.name]).filter(v => v != null).join(' '); } catch (e) { return ''; } } } : { icon: '⚙️', verb: name, label: () => '' });
  let lab = ''; try { lab = t.label(input || {}) || ''; } catch (e) {}
  const verb = typeof t.verb === 'function' ? t.verb(input || {}) : t.verb;
  return { icon: name === 'android_shell' && input && input.root ? '🛡' : t.icon, verb, lab };
}
// Tìm base64 ảnh của một tool_result (vd browser_screenshot) trong lịch sử — ảnh không lưu ở chat.views cho nhẹ
function findToolImage(id) {
  for (const m of chat.messages) {
    if (!Array.isArray(m.content)) continue;
    for (const b of m.content) {
      if (b.type === 'tool_result' && b.tool_use_id === id && Array.isArray(b.content)) {
        const im = b.content.find(x => x.type === 'image');
        if (im && im.source) return im.source.data;
      }
    }
  }
  return null;
}
function toolBody(name, input, v, id) {
  if (!v) return `<pre class="pv">${esc(JSON.stringify(input || {}, null, 2))}</pre>`;
  if (v.denied) return `<div class="pv">Bạn đã từ chối.</div>`;
  const view = v.view || {};
  // Ảnh chụp màn hình: lấy base64 từ tool_result trong lịch sử → thumbnail nhỏ (bấm phóng to)
  if (v.image && id) { const data = findToolImage(id); if (data) return `<div class="pv-img"><img class="zoomable" src="data:image/jpeg;base64,${data}"></div>${v.text ? `<div class="pv-cap">${esc(v.text)}</div>` : ''}`; }
  if (view.kind === 'term') {
    return `<pre class="term"><span class="d">${esc((view.cwd || '').replace(/^\/root/, '~'))}</span> <span class="c">${view.root ? '#' : '$'} ${esc(view.cmd)}</span>\n${esc(view.out)}${view.err ? `\n<span class="e">${esc(view.err)}</span>` : ''}${view.code ? `\n<span class="d">[exit ${view.code}]</span>` : ''}</pre>`;
  }
  if (view.kind === 'diff') return `<pre class="pv diff"><span class="d">${esc(view.path)}</span>\n<span class="del">${esc(view.old).split('\n').map(l => '- ' + l).join('\n')}</span><span class="add">${esc(view.new).split('\n').map(l => '+ ' + l).join('\n')}</span></pre>`;
  if (view.kind === 'code') return `<pre class="pv">${esc(String(view.body || '').slice(0, 6000))}</pre>`;
  if (view.kind === 'links') return `<div class="links">${view.items.map(x => `<a href="${esc(x.url)}">${esc(x.title)}<small>${esc(x.url)}</small></a>`).join('')}</div>`;
  if (view.kind === 'page') return `<div class="links"><a href="${esc(view.url)}">${esc(view.title || view.url)}<small>${esc(view.url)}</small></a></div>`;
  if (view.kind === 'image' && view.data) return `<div class="pv-img"><img class="zoomable" src="data:image/jpeg;base64,${view.data}" alt="ảnh chụp màn hình"></div>`;
  return `<pre class="pv">${esc(v.text || '')}</pre>`;
}
/** Tên công cụ có thật không (theo danh sách công cụ agent đang có; nhớ 2 giây để không dựng lại mỗi lần vẽ). */
function knownTool(n) {
  const now = Date.now();
  if (!knownTool._s || now - knownTool._t > 2000) { try { knownTool._s = new Set(allTools(settings).map(t => t.name)); } catch (e) { knownTool._s = new Set(Object.keys(TOOL)); } knownTool._t = now; }
  return knownTool._s.has(n);
}
/* Bản 232: hoạt động của AGENT CON — thu nhỏ ngay dưới thẻ "Giao việc phụ" (chạy trực tiếp hay chạy nền), giống phần của agent chính. */
function saveSubLog(cid, tid, log) {
  const cc = (runs[cid] && runs[cid].run && runs[cid].run.chat) || (chat && chat.id === cid ? chat : null) || BG.chatOf(cid);
  if (!cc) return;
  (cc.subLogs = cc.subLogs || {})[tid] = log;
  if (cc === chat || runs[cc.id]) saveChatSoon(cc); else saveChat(cc);
  if (chat === cc) renderSoon();
}
function subSrc(id, logs) { const sv = SUBVIEW.get(id); if (sv && sv.sub) return { live: true, sv, msgs: sv.sub.messages.filter(m => m.role === 'assistant'), views: sv.sub.views || {}, plan: sv.sub.plan, logs: sv.sub.subLogs || {}, status: sv.status, t0: sv.t0, t1: 0 }; if (sv) return { live: true, sv, msgs: [], views: {}, plan: null, logs: {}, status: sv.status, t0: sv.t0, t1: 0 }; const l = logs && logs[id]; return l ? { live: false, sv: null, msgs: l.msgs || [], views: l.views || {}, plan: l.plan, logs: l.subLogs || {}, status: l.status, t0: l.t0, t1: l.t1, err: l.err } : null; }
function subRowHTML(b, src) {
  const h = toolHead(b.name, b.input), v = src.views[b.id], id = 'sv:' + b.id, isOpen = open.has(id);
  const running = src.live && (src.sv.running.has(b.id) || (!v && src.status === 'running'));
  const status = running ? '<div class="spin"></div>' : !v ? '' : v.denied ? '<span class="errc">✕</span>' : v.isError ? '<span class="errc">!</span>' : '<span class="okc">✓</span>';
  const inner = isOpen ? toolBody(b.name, b.input, v, null) + (b.name === 'spawn_agent' ? subPanelHTML(b.id, src.logs) : '') : '';
  return `<div class="tr${isOpen ? ' open' : ''}${v && v.isError ? ' tr-err' : ''}" data-tid="${esc(id)}"><button class="trh"><span class="ti">${h.icon}</span><span class="tl"><b>${esc(h.verb)}</b> <code>${esc(String(h.lab).slice(0, 100))}</code></span><span class="ts">${status}</span>${IC.chev}</button><div class="trb">${inner}</div></div>`;
}
function subPanelHTML(id, logs) {
  const src = subSrc(id, logs); if (!src) return '';
  const blocks = []; src.msgs.forEach((m, k) => { if (m.reasoning) blocks.push({ type: 'reasoning', text: m.reasoning, ms: m.reasoningMs || 0, _k: k }); (m.content || []).forEach(b => blocks.push(b)); });
  if (src.live && src.sv.live) src.sv.live.forEach(b => blocks.push(b));
  const tools = blocks.filter(b => b.type === 'tool_use');
  const last = [...tools].reverse()[0];
  let st, ic;
  if (src.status === 'queued') { ic = '<span class="sv-q">⏳</span>'; st = '<span>xếp hàng chờ</span>'; }
  else if (src.status === 'running') { ic = '<div class="spin"></div>'; st = `<span>đang chạy</span>${src.sv && src.sv.retry ? ' · ' + esc(String(src.sv.retry).slice(0, 60)) : last ? ` · ${esc(toolHead(last.name, last.input).verb)}` : ''}`; }
  else if (src.status === 'done') { ic = '<span class="okc">✓</span>'; st = `<span>xong</span> · ${esc(fmtDur((src.t1 || Date.now()) - src.t0))}`; }
  else if (src.status === 'stopped') { ic = '<span class="errc">■</span>'; st = '<span>đã dừng</span>'; }
  else { ic = '<span class="errc">!</span>'; st = '<span>bị lỗi</span>'; }
  const pid = 'svp:' + id, isOpen = open.has(pid);
  let inner = '';
  if (isOpen) {
    const parts = [];
    if (src.plan && src.plan.steps && src.plan.steps.length) { const d = src.plan.steps.filter(x => x.done).length; parts.push(`<div class="sv-plan"><b>🗂 ${esc(src.plan.title || 'Kế hoạch')}</b> <span class="pc">${d}/${src.plan.steps.length}</span>${src.plan.steps.map(x => `<div class="pstep ${x.done ? 'done' : ''}"><span class="pb">${x.done ? '✓' : '○'}</span><span class="pt">${esc(x.text)}</span></div>`).join('')}</div>`); }
    let grp = [];
    const flush = () => { if (grp.length) { parts.push(`<div class="tg">${grp.join('')}</div>`); grp = []; } };
        let pend = null;
    blocks.forEach((b, k) => {
      if (b.type === 'reasoning') { if (!b.text) return; const still = b._k == null && src.live && !blocks.slice(k + 1).some(y => (y.type === 'text' && y.text) || y.type === 'tool_use'); const rid = 'rz:sv:' + id + ':' + (b._k != null ? b._k : 'live'); if (still) { flush(); parts.push(`<div class="tg rzg">${rzSnipHTML(b.text, rid, true)}</div>`); } else pend = { text: b.text, id: rid }; return; }
      const rzh = pend ? rzSnipHTML(pend.text, pend.id, false) : ''; pend = null;
      if (b.type === 'text' && b.text) { flush(); if (rzh) parts.push(`<div class="rza">${rzh}</div>`); parts.push(`<div class="a sv-a">${md(b.text)}</div>`); }
      else if (b.type === 'tool_use') grp.push(rzh + subRowHTML(b, src));
    });
    flush();
    if (src.err) parts.push(`<div class="sv-err">${esc(src.err)}</div>`);
    if (!blocks.length) parts.push(`<div class="sv-empty">${src.status === 'queued' ? 'Đang chờ tới lượt chạy' : 'Agent con đang suy nghĩ…'}</div>`);
    inner = `<div class="sv">${parts.join('')}</div>`;
  }
  return `<div class="tr sv-wrap${isOpen ? ' open' : ''}" data-tid="${esc(pid)}"><button class="trh"><span class="ti">${ic}</span><span class="tl"><b>Agent con</b> <small class="sv-st">${st}${tools.length ? ` · <span>${tools.length} công cụ</span>` : ''}</small></span>${IC.chev}</button><div class="trb">${inner}</div></div>`;
}
function toolRow(b, st, mi, rep, rzh) {
  const h = toolHead(b.name, b.input), v = chat.views[b.id];
  const unk = !st.running && !st.partial && !st.waiting && (!v || v.isError) && !knownTool(b.name);   // model gọi tên công cụ không có (vd ghép nhầm "plan_stepbash") → hiện đỏ
  let status = '';
  if (st.running) status = '<div class="spin"></div>';
  else if (st.waiting) status = '<span class="errc">?</span>';
  else if (v && v.denied) status = '<span class="errc">✕</span>';
  else if (v) status = v.isError ? '<span class="errc">!</span>' : '<span class="okc">✓</span>';
  else if (st.partial) status = '<div class="spin"></div>';
  const isErr = unk || !!(v && !st.running && (v.isError || v.denied));
  const isOpen = open.has(b.id);
  const reason = b.input && typeof b.input.reason === 'string' ? b.input.reason.trim() : '';
  const miA = (mi != null && mi >= 0) ? ` data-mi="${mi}"` : '';
  const bgc = b.name === 'bg_run' && v && !v.isError ? bgChipHTML(bgJobOf(v.text)) : '';
  const svp = b.name === 'spawn_agent' ? subPanelHTML(b.id, chat.subLogs) : '';
  return `<span class="trw"${miA}>${rzh || ''}${reason ? `<div class="treason">${esc(reason)}</div>` : ''}<div class="tr${reason || rzh ? ' hasreason' : ''}${isOpen ? ' open' : ''}${unk ? ' tr-unk' : ''}${isErr ? ' tr-err' : ''}" data-tid="${esc(b.id)}"><button class="trh"><span class="ti">${unk ? '<i class="tx-ic">!</i>' : h.icon}</span><span class="tl"><b>${unk ? 'Công cụ không có' : esc(h.verb)}</b> ${unk ? `<code>${esc(String(b.name || '').slice(0, 80))}</code>` : `<code>${esc(String(h.lab).slice(0, 120))}</code>`}</span>${rep > 1 ? `<span class="trep">×${rep}</span>` : ''}${bgc}<span class="ts">${unk ? '<span class="errc">!</span>' : status}</span>${IC.chev}</button>
    <div class="trb">${isOpen ? toolBody(b.name, b.input, v, b.id) : ''}</div></div>${svp ? `<div class="tg sv-box">${svp}</div>` : ''}${v && v.view && v.view.kind === 'chart' ? `<div class="chartbox">${renderChart(v.view)}<button class="ch-save" data-chsave title="Lưu ảnh">${MI_SAVE}<span>Lưu ảnh</span></button></div>` : ''}${v && !v.isError && v.view && v.view.kind === 'media' ? mediaHTML({ src: v.view.src, kind: v.view.media, caption: v.view.caption, save: v.view.src }) : ''}${v && !v.isError && b.name === 'view_image' && v.view && v.view.kind === 'image' && v.view.data ? mediaHTML({ src: (b.input || {}).path, data: 'data:image/jpeg;base64,' + v.view.data, kind: 'image', save: (b.input || {}).path }) : ''}</span>`;
}

/* bản 232: THÔNG BÁO TỰ ĐỘNG (lệnh chạy nền xong/lỗi, việc hẹn giờ tới) hiện GỌN như dòng lệnh, bấm để mở 20 dòng cuối + đường dẫn log.
   Nội dung gửi cho agent KHÔNG đổi — chỉ đổi cách hiện. Trả về true nếu đã hiện (không còn phần nào khác cần bong bóng). */
function autoNoteHTML(mm, out) {
  const full = mm.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
  // mm.auto = tin do app tự chèn (không phải người dùng gõ) → luôn hiện thành dòng gọn, không bao giờ là bong bóng
  const mi = chat.messages.indexOf(mm), parts = full.split(/\n\n(?=🔔 \[|⏰ Việc hẹn giờ|🤖 \[)/), rows = [], rest = [];
  const tm = mm.ts ? new Date(mm.ts) : null, hm = tm ? `${String(tm.getHours()).padStart(2, '0')}:${String(tm.getMinutes()).padStart(2, '0')}` : '';
  parts.forEach((t, k) => {
    const id = `auto-${mm.ts || mi}-${k}`, isOpen = open.has(id);
    let icon, verb, lab, ok, body, warn = false;
    const bg = t.match(/^🔔 \[(?:Thông báo tự động|Automatic notice)\] (?:Lệnh chạy nền|Background command) #(\S+) «([^»]*)» ([^\n]*?)\.?\n[^\n]*:\n([\s\S]*?)\n\((?:Log đầy đủ|Full log): ([^)]*)\)/);
    const sc = !bg && t.match(/^⏰ Việc hẹn giờ «([^»]*)» \(([^)]*)\):\n([\s\S]*)$/);
    const sa = !bg && !sc && t.match(/^🤖 \[(?:Thông báo tự động|Automatic notice)\] Việc phụ #(\S+) «([^»]*)» ([^\n]*?)\. Kết quả:\n([\s\S]*?)(?:\nHãy xử lý tiếp theo kết quả này\.)?$/);
    if (sa) {
      ok = /^xong/.test(sa[3]); icon = '🤖'; verb = 'Việc phụ'; lab = `#${sa[1]} ${sa[2]} · ${sa[3]}`;
      body = `<div class="autotext" data-noi18n>${esc(sa[4])}</div>`;
    } else if (bg) {
      ok = !/lỗi|failed|exit [1-9]|dừng|killed|stopped/i.test(bg[3]);
      icon = '🔔'; verb = 'Lệnh nền'; lab = `#${bg[1]} ${bg[2]} · ${bg[3]}`;
      body = `<pre class="term">${esc(bg[4] || '')}</pre><div class="autolog">Log đầy đủ: <code>${esc(bg[5])}</code></div>`;
    } else if (sc) {
      ok = true; icon = '⏰'; verb = 'Việc hẹn giờ'; lab = `${sc[1]} · ${sc[2]}`;
      body = `<pre class="term">${esc(sc[3])}</pre>`;
    } else if (/^⚠ (Có vẻ bạn đang LẶP LẠI|It looks like you are REPEATING)/.test(t)) {
      warn = true; icon = '🧭'; verb = 'Chống kẹt'; lab = 'nhắc model đổi hướng' + (hm ? ' · ' + hm : '');
      body = `<div class="autotext" data-noi18n>${esc(t)}</div>`;
    } else if (mm.cont) {
      ok = true; icon = '▶'; verb = 'Chạy tiếp'; lab = 'bạn bấm Chạy tiếp' + (hm ? ' · ' + hm : '');
      body = `<div class="autotext" data-noi18n>${esc(t)}</div>`;
    } else if (mm.auto) {
      ok = true; icon = 'ℹ️'; verb = 'Tin tự động'; lab = t.split('\n')[0].replace(/\s+/g, ' ').slice(0, 80) + (hm ? ' · ' + hm : '');
      body = `<div class="autotext" data-noi18n>${esc(t)}</div>`;
    } else { rest.push(t); return; }
    const status = warn ? '<span class="warnc">⚠</span>' : ok ? '<span class="okc">✓</span>' : '<span class="errc">!</span>';
    rows.push(`<div class="tr autonote${isOpen ? ' open' : ''}" data-tid="${esc(id)}"><button class="trh"><span class="ti">${icon}</span><span class="tl"><b>${esc(verb)}</b> ${warn ? `<small class="alab"><span>nhắc model đổi hướng</span>${hm ? ' · ' + hm : ''}</small>` : `<code>${esc(lab.slice(0, 160))}</code>`}</span><span class="ts">${status}</span>${IC.chev}</button><div class="trb">${isOpen ? body : ''}</div></div>`);
  });
  if (!rows.length) return false;
  out.push(`<div class="tg autog" data-ui="${mi}">${rows.join('')}</div>`);
  if (rest.length) out.push(`<div class="u"><div class="b">${fmtUserText(rest.join('\n\n'))}</div></div>`);
  return true;
}

/* ───── vẽ đoạn chat ───── */
const greet = () => { const h = new Date().getHours(); return h < 11 ? 'Chào buổi sáng' : h < 14 ? 'Chào buổi trưa' : h < 18 ? 'Chào buổi chiều' : 'Chào buổi tối'; };
const SUGS = [
  ['🐍', 'Cài Python rồi viết script liệt kê 10 file lớn nhất trong /sdcard/Download'],
  ['📰', 'Tìm 5 tin công nghệ nổi bật hôm nay, kèm nguồn'],
  ['🌦', 'Mở trang thời tiết Hà Nội trong trình duyệt và tóm tắt dự báo'],
  ['📱', 'Kiểm tra thông tin máy: CPU, RAM, dung lượng trống'],
];
function helloHTML() {
  const cfg = apiCfg(settings), lx = Host.linux();
  const needKey = cfg.wire === 'none' || (cfg.wire === 'anthropic' ? !cfg.key : (!cfg.base || (!cfg.key && !['ollama', 'custom'].includes(cfg.provider))));
  const needLx = !lx.installed;
  return `<div class="hello"><div class="logo">${IC.octo}</div><h1>${greet()}${settings.name ? ', ' + esc(settings.name) : ''}</h1>
    ${needKey ? `<div class="card"><h4>Kết nối mô hình AI</h4><p>Thêm một mô hình (Claude, OpenAI, Gemini, DeepSeek, máy chủ riêng…) để Octopus suy nghĩ và hành động.</p><button class="btn pri" data-act="add-model">＋ Thêm mô hình</button></div>` : ''}
    ${needLx ? `<div class="card"><h4>Cài Linux tích hợp</h4><p>Terminal của agent chạy ngay trong app (Alpine Linux, ~10 MB tải về một lần). Không cần Termux.</p>${linuxInstallHTML()}</div>` : ''}
    <div class="sugs">${SUGS.map(([i, t]) => `<button class="sug" data-sug="${esc(t)}"><span>${i}</span>${esc(t)}</button>`).join('')}</div></div>`;
}

const RENDER_WIN = 150;   // số tin (không tính tin đã nén) dựng sẵn trong khung chat
let oldShown = 0, oldShownChat = null, viewTail = 0;   // viewTail > 0: đang xem một khúc tin CŨ (bỏ qua viewTail tin cuối) — nhảy tới tin rất cũ không phải dựng hết mọi tin tới cuối
function render() {
  const th = $('#thread');
  if (typeof FIND !== 'undefined' && FIND && (!chat || FIND.chatId !== chat.id)) { FIND = null; try { findBarSync(); } catch (e) {} }
  try { if (typeof draftSwitch === 'function') draftSwitch(); } catch (e) {}
  try { modelSwitch(); } catch (e) {}
  try {
  const r = R();
  $('#chat-title').textContent = chat && chat.title ? chat.title : 'Octopus';
  if (!chat || (!chat.messages.length && !r)) { th.innerHTML = helloHTML(); updateComposer(); return; }
  const stick = nearBottom() && !viewTail;
  CODES = [];
  if (boxChat !== chat.id) { boxChat = chat.id; boxOpen.clear(); boxSeen.clear(); }
  const parts = [];
  if (chat.plan && chat.plan.steps && chat.plan.steps.length) parts.push(planHTML(chat.plan));
  const msgsAll = chat.messages.filter(m => !m.hidden);   // tin tự-kiểm-tra: mô hình thấy, người dùng không
  const idxOf = new Map(); chat.messages.forEach((m, i) => idxOf.set(m, i));   // bản 232: tra chỉ số O(1) (bản cũ indexOf mỗi tin → rất chậm khi ~2000 tin)
  // bản 232: chỉ dựng ~WIN tin gần nhất; tin cũ hơn nằm sau nút "Hiện thêm tin cũ"
  if (oldShownChat !== chat.id) { oldShownChat = chat.id; oldShown = 0; viewTail = 0; }
  if (r) viewTail = 0;   // agent đang chạy → luôn xem phần mới nhất
  viewTail = Math.max(0, Math.min(viewTail, msgsAll.length - 1));
  const end = msgsAll.length - viewTail;
  const winN = RENDER_WIN + oldShown;
  let start = end, seen = 0;
  while (start > 0 && seen < winN) { start--; if (!msgsAll[start].folded) seen++; }
  while (start > 0 && start < end) {   // không cắt ngang một lượt: bắt đầu ở tin người dùng hoặc mục nén
    const m0 = msgsAll[start];
    if (m0.summary || (m0.role === 'user' && !m0.content.every(b => b.type === 'tool_result'))) break;
    start++;
  }
  const hiddenOld = start > 0 ? msgsAll.slice(0, start).filter(m => !m.folded).length : 0;
  if (hiddenOld) parts.push(`<div class="more-old" style="text-align:center;margin:8px 0"><button class="btn ghost" data-act="more-old">Hiện thêm tin cũ (còn ${hiddenOld})</button></div>`);
  const msgs = start > 0 || end < msgsAll.length ? msgsAll.slice(start, end) : msgsAll;
  const hiddenNew = end < msgsAll.length ? msgsAll.slice(end).filter(m => !m.folded).length : 0;
  const numbered = chat.messages.filter(m => !m.summary);   // để lấy lại tin gốc đã nén theo số #
  // render một dãy tin (user/assistant) — phẳng; dùng cho cả thread và phần tin gốc trong mục nén
  const renderSeq = (list, tail) => {
    const out = []; let j = 0;
    while (j < list.length) {
      const mm = list[j];
      if (mm.role === 'user') {
        const texts = mm.content.filter(b => b.type === 'text');
        if (mm.direct) out.push(directHTML(mm));
        else if (mm.auto && texts.length && autoNoteHTML(mm, out)) {}
        else if (texts.length) { const imgs = mm.content.filter(b => b.type === 'image'); if (imgs.length) out.push(`<div class="u-imgs">${imgs.map(b => `<img class="zoomable" src="data:${b.source.media_type};base64,${b.source.data}">`).join('')}</div>`); out.push(`<div class="u"><div class="b" data-ui="${chat.messages.indexOf(mm)}">${fmtUserText(texts.map(b => b.text).join('\n'))}</div></div>`); }
        j++; continue;
      }
      const turn = [];
      while (j < list.length && (list[j].role === 'assistant' || (list[j].role === 'user' && list[j].content.every(b => b.type === 'tool_result')))) {
        if (list[j].role === 'assistant') { const mi = idxOf.has(list[j]) ? idxOf.get(list[j]) : -1; if (list[j].reasoning) turn.push({ b: { type: 'reasoning', text: list[j].reasoning, ms: list[j].reasoningMs || 0 }, mi }); for (const b of list[j].content) turn.push({ b, mi }); }   // kèm chỉ số tin cho TỪNG block (để nhấn-giữ từng dòng)
        j++;
      }
      out.push(turnHTML(turn, tail && j >= list.length));
    }
    return out.join('');
  };
  let k = 0;
  while (k < msgs.length) {
    const m = msgs[k];
    if (m.superseded) { k++; continue; }   // kiểu nén mới: bản tóm tắt cũ đã gộp vào bản mới → không hiện riêng (tin gốc nằm trong bản mới)
    if (m.summary) {   // nhánh nén: tin gốc THU GỌN bên trong, bấm để mở lại
      if (!m.pin) {
        const sumText = m.content.map(b => b.text || '').join('\n').replace(/^\[TÓM TẮT[^\]]*\]\n?/, '');
        const head = m.from ? `Đã nén tin nhắn #${m.from}–#${m.to}${(m.level || 1) > 1 ? ` · gộp cấp ${m.level}` : ''} — bấm để mở lại tin gốc` : 'Tóm tắt các lượt cũ';
        const seg = m.from ? numbered.slice(m.from - 1, m.to).filter(x => !x.hidden) : [];
        const bid = 'note:' + (m.from || 0) + '-' + (m.to || 0) + '-' + (m.level || 1);
        const innerId = bid + ':orig';
        const segOpen = chat.messages.length < 300 || (boxOpen.has(bid) && boxOpen.has(innerId));   // bản 232: đoạn chat dài chỉ dựng tin gốc khi đang MỞ (bản cũ dựng hết dù đang đóng)
        const foldedHTML = seg.length ? `<details class="folded-orig"${boxState(innerId, false)}><summary data-box="${esc(innerId)}">📂 ${seg.length} tin gốc (bấm xem)</summary>${segOpen ? renderSeq(seg, false) : ''}</details>` : '';
        parts.push(`<details class="note compact"${boxState(bid, false)}><summary data-box="${esc(bid)}"><span>🗜</span> ${esc(head)}</summary><div class="note-sum">${esc(sumText)}</div>${foldedHTML}</details>`);
      }
      k++; continue;
    }
    if (m.folded) { k++; continue; }   // tin đã nén: hiện trong nhánh nén ở trên, không lặp lại
    const run = [];
    while (k < msgs.length && !msgs[k].summary && !msgs[k].folded) { run.push(msgs[k]); k++; }
    parts.push(renderSeq(run, k >= msgs.length));
  }
  if (hiddenNew) parts.push(`<div class="more-old" style="text-align:center;margin:10px 0;display:flex;gap:8px;justify-content:center"><button class="btn ghost" data-act="more-new">Hiện tin mới hơn (còn ${hiddenNew})</button><button class="btn ghost" data-act="to-latest">Về tin mới nhất</button></div>`);
  _codesBase = CODES.length;   // mốc CODES của phần tin ĐÃ XONG, để patchLive cắt về đúng mốc này mỗi nhịp stream
  if (r) parts.push(`<div id="live">${liveHTML(r)}</div>`);   // phần ĐANG VIẾT gói riêng → stream chỉ cập nhật khối này, không dựng lại cả thread
  if (chat._error && !r) parts.push(`<div class="card err"><h4>Có lỗi xảy ra</h4><p>${esc(chat._error)}</p><div class="btns"><button class="btn pri" data-act="resume">Thử lại</button><button class="btn ghost" data-act="settings">Cài đặt</button></div></div>`);
  th.innerHTML = parts.join('');
  const _jl = chat.id + ':' + chat.messages.length;
  if (stick) scrollBottom(); else { if (r || (jumpLen && jumpLen !== _jl && jumpLen.split(':')[0] === chat.id)) jumpNew = true; jumpSync(); }
  jumpLen = _jl;
  updateComposer();
  } catch (e) { if (th) th.innerHTML = '<div style="padding:18px;color:#b00020;font:13px/1.5 monospace;white-space:pre-wrap">Lỗi hiển thị (gửi ảnh này cho dev):\n' + esc(String((e && e.stack) || (e && e.message) || e)) + '</div>'; }
}
// Trạng thái mở/đóng của một nhánh (mục nén / tin gốc), giữ qua các lần render. defOpen = mặc định mở lần đầu gặp.
function boxState(id, defOpen) {
  if (!boxSeen.has(id)) { boxSeen.add(id); if (defOpen) boxOpen.add(id); }
  return boxOpen.has(id) ? ' open' : '';
}
/* Bản 232: PHẦN SUY LUẬN — đi theo TỪNG BƯỚC: một dòng nhỏ, mờ, nghiêng "💭 …" ngay trên lệnh (hoặc câu trả lời) mà nó dẫn tới.
   Một dòng, cắt bằng "…", bắt đầu từ đầu câu; chạm để mở cả đoạn tại chỗ. Đoạn quá ngắn (chưa thành câu) không hiện.
   Đang nghĩ: chỉ dòng của bước hiện tại, hiện đoạn cuối và chấm nhấp nháy. */
function rzTail(t) {
  const s = t.slice(-260), k = s.search(/(?:[.!?…:]\s+|\n)\S/);
  return (k >= 0 && k < 200 ? s.slice(k).replace(/^[.!?…:\s]+/, '') : s.replace(/^\S*\s/, '')).replace(/\s+/g, ' ').trim();
}
function rzSnipHTML(text, id, live) {
  const t = String(text || '').trim();
  if (!t || settings.showReasoning === false) return '';
  const isOpen = open.has(id);
  return `<div class="rzs${isOpen ? ' open' : ''}${live ? ' live' : ''}" data-rz="${esc(id)}" data-noi18n><span class="rz-ic">💭</span>${isOpen ? `<span class="rzs-full">${esc(t)}</span>` : `<span class="rzs-t">${esc(live ? rzTail(t) : t.replace(/\s+/g, ' '))}</span>`}${live ? '<span class="rz-dot"></span>' : ''}</div>`;
}
function turnHTML(items, isLast, live) {
  const r = R(); let html = '', group = [], lastFail = null;
  let rzPend = null;   // đoạn suy luận đang chờ gắn vào bước kế tiếp
  for (const it of items) {
    const b = it.b || it, mi = it.mi;   // it: {b,mi} (từ lịch sử) hoặc block thô (lượt đang chạy)
    const miA = (mi != null && mi >= 0) ? ` data-mi="${mi}"` : '';
    if (b.type === 'reasoning') {   // gắn vào bước kế tiếp (lệnh hoặc câu trả lời)
      if (!String(b.text || '').trim()) continue;
      const k = items.indexOf(it), still = live && !items.slice(k + 1).some(x => { const y = x.b || x; return (y.type === 'text' && y.text) || y.type === 'tool_use'; });
      rzPend = { text: b.text, id: live ? 'rz:live' : 'rz:' + (mi != null ? mi : 'x') };
      if (still) { flushG(); html += `<div class="tg rzg">${rzSnipHTML(b.text, 'rz:live', true)}</div>`; rzPend = null; }
      continue;
    }
    const rzh = rzPend ? rzSnipHTML(rzPend.text, rzPend.id, false) : ''; rzPend = null;
    if (b.type === 'text' && b.text) { flushG(); if (rzh) html += `<div class="rza">${rzh}</div>`; html += `<div class="a"${miA}>${md(b.text)}</div>`; }
    else if (b.type === 'tool_use') {
      const st = { running: r && r.toolsRunning.has(b.id), waiting: r && r.approval && r.approval.id === b.id, partial: live };
      // hai lần gọi HỎNG giống hệt nhau liền nhau (cùng tên, cùng tham số) → gộp thành một dòng "×2"
      const v = chat.views && chat.views[b.id], failed = !st.running && !st.waiting && !st.partial && (v ? v.isError : !knownTool(b.name));
      const key = failed ? b.name + '\u0000' + JSON.stringify(b.input || {}) : null;
      if (key && lastFail && lastFail.key === key && lastFail.gi === group.length - 1) { lastFail.n++; group[lastFail.gi] = toolRow(lastFail.b, lastFail.st, lastFail.mi, lastFail.n); }
      else { group.push(toolRow(b, st, mi, 1, rzh)); lastFail = key ? { key, gi: group.length - 1, n: 1, b, st, mi } : null; }
    }
  }
  flushG();
  if (rzPend) html += `<div class="rza">${rzSnipHTML(rzPend.text, rzPend.id, false)}</div>`;   // suy luận cuối lượt không có bước nào theo sau
  if (isLast && !live && !R()) {
    html += `<div class="acts"><button data-act="copy" aria-label="Sao chép">${IC.copy}</button><button data-act="retry" aria-label="Thử lại">${IC.retry}</button><button data-act="continue" aria-label="Chạy tiếp">${IC.cont}</button></div>`;
  }
  return html;
}
function directHTML(m) {
  const v = m.view || {};
  return `<div class="direct"><div class="u"><div class="b">${esc(m.content[0].text.split('\n')[0])}</div></div>
    <pre class="term"><span class="c">$ ${esc(v.cmd || '')}</span>\n${esc(v.out || '')}${v.err ? `\n<span class="e">${esc(v.err)}</span>` : ''}${v.code ? `\n<span class="d">[exit ${v.code}]</span>` : ''}${v.pending ? '\n<span class="d">đang chạy…</span>' : ''}</pre></div>`;
}
function approvalHTML(ap) {
  const t = TOOL[ap.tool.name], i = ap.input;
  if (t.name === 'android_shell' && i.root) {
    return `<div class="card ask root"><h4>⚠️ Cho phép Octopus chạy lệnh với QUYỀN ROOT?</h4><p>Lệnh root có toàn quyền với hệ thống và dữ liệu của mọi app trên máy.</p><div class="cmd"><pre class="term"><span class="c">#</span> ${esc(i.command)}</pre></div>
    <div class="btns"><button class="btn pri" data-ap="once">Cho phép lần này</button><button class="btn" data-ap="always">Luôn cho phép root trong đoạn chat</button><button class="btn ghost" data-ap="deny">Từ chối</button></div></div>`;
  }
  const q = { android_shell: 'chạy lệnh trong shell Android', bash: 'chạy lệnh này', write_file: `ghi file ${esc(i.path)}`, edit_file: `sửa file ${esc(i.path)}`, browser_eval: 'chạy JavaScript trong trang' }[t.name] || t.verb;
  const preview = t.name === 'bash' ? `<pre class="term"><span class="c">$</span> ${esc(i.command)}</pre>`
    : t.name === 'android_shell' ? `<pre class="term"><span class="c">$</span> ${esc(i.command)}</pre>`
    : t.name === 'write_file' ? `<pre class="pv">${esc(String(i.content || '').slice(0, 1500))}</pre>`
    : t.name === 'edit_file' ? `<pre class="pv diff"><span class="del">${esc(i.old_str).split('\n').map(l => '- ' + l).join('\n')}</span><span class="add">${esc(i.new_str).split('\n').map(l => '+ ' + l).join('\n')}</span></pre>`
    : `<pre class="pv">${esc(i.script || JSON.stringify(i, null, 2))}</pre>`;
  return `<div class="card ask"><h4>Cho phép Octopus ${q}?</h4><div class="cmd">${preview}</div>
    <div class="btns"><button class="btn pri" data-ap="once">Cho phép</button><button class="btn" data-ap="always">Luôn cho phép trong đoạn chat</button><button class="btn ghost" data-ap="deny">Từ chối</button></div></div>`;
}
function planHTML(p) {
  const done = p.steps.filter(s => s.done).length;
  const open = boxState('plan', true);   // mặc định mở; bấm tiêu đề để thu nhỏ (giữ qua render)
  const pct = p.steps.length ? Math.round(done / p.steps.length * 100) : 0;
  const steps = p.steps.map(s => `<div class="pstep ${s.done ? 'done' : ''}"><span class="pb">${s.done ? '✓' : '○'}</span><span class="pt">${esc(s.text)}${s.note ? ` <i>— ${esc(s.note)}</i>` : ''}</span></div>`).join('');
  return `<div class="plan${open ? '' : ' collapsed'}${done === p.steps.length ? ' alldone' : ''}"><div class="ph" data-box="plan"><span class="picon">🗂</span><b>${esc(p.title || 'Kế hoạch')}</b><span class="pc">${done}/${p.steps.length}</span><span class="pchev">${open ? '▾' : '▸'}</span></div><div class="pbar"><i style="width:${pct}%"></i></div><div class="psteps">${steps}</div></div>`;
}
function askHTML(a) {
  const s = a.spec;
  if (s.type === 'choice' && s.options && s.options.length) {
    return `<div class="card ask qa"><div class="ic">💬</div><h4>${esc(s.question)}</h4>
      <div class="btns col">${s.options.map((o, k) => `<button class="btn ${k === 0 ? 'pri' : ''}" data-ask-opt="${k}">${esc(o)}</button>`).join('')}</div></div>`;
  }
  const pw = s.type === 'password';
  return `<div class="card ask qa"><div class="ic">${pw ? '🔒' : '💬'}</div><h4>${esc(s.question)}</h4>
    ${pw ? '<p class="hint">Chỉ lưu trên máy bạn, Octopus điền thẳng vào trang — không gửi cho mô hình, không lưu lại.</p>' : ''}
    <div class="askrow"><input id="ask-in" type="${pw ? 'password' : 'text'}" autocomplete="off" autocapitalize="off" placeholder="${esc(s.placeholder || (pw ? 'Nhập…' : 'Trả lời…'))}">
      ${pw ? '<button class="ib" id="ask-eye" type="button">Hiện</button>' : ''}</div>
    <div class="btns"><button class="btn pri" data-ask-send>Gửi</button><button class="btn ghost" data-ask-skip>Bỏ qua</button></div></div>`;
}
const sc = $('#scroll');
const nearBottom = () => sc.scrollHeight - sc.scrollTop - sc.clientHeight < 140;
const scrollBottom = () => { sc.scrollTop = sc.scrollHeight; jumpSync(); };
// bản 232 · nâng cấp: nút ↓ khi đang cuộn lên xem tin cũ; có chấm "mới" nếu có nội dung mới trong lúc đó
let jumpNew = false, jumpLen = '';
function jumpSync() {
  const b = document.getElementById('btn-jump'); if (!b) return;
  const away = !!viewTail || (!nearBottom() && sc.scrollHeight > sc.clientHeight + 200);
  if (!away) jumpNew = false;
  b.style.display = away ? 'flex' : 'none';
  document.getElementById('jump-new').style.display = away && jumpNew ? '' : 'none';
}
sc.addEventListener('scroll', () => jumpSync(), { passive: true });
// về phần mới nhất: bỏ khúc đang xem (nếu có) rồi cuộn xuống cuối
function toLatest() { if (viewTail || oldShown > RENDER_WIN * 4) { viewTail = 0; oldShown = 0; render(); } scrollBottom(); setTimeout(jumpSync, 50); }
document.getElementById('btn-jump').onclick = () => {
  jumpNew = false;
  if (viewTail) return toLatest();
  // xa quá 2 màn hình thì nhảy thẳng (cuộn mượt quãng dài chậm và dễ bị tải thêm tin cũ chen vào)
  const far = sc.scrollHeight - sc.scrollTop - sc.clientHeight > sc.clientHeight * 2;
  if (far || !sc.scrollTo) scrollBottom(); else sc.scrollTo({ top: sc.scrollHeight, behavior: 'smooth' });
  setTimeout(jumpSync, 400); setTimeout(jumpSync, 900);
};
let rafPending = false;
function renderSoon() { if (rafPending) return; rafPending = true; requestAnimationFrame(() => { rafPending = false; render(); syncOverlay(); }); }

// HTML của phần ĐANG VIẾT (live): tách riêng để vừa dùng trong render() vừa dùng để cập nhật nhanh khi stream.
function liveHTML(r) {
  if (!r) return '';
  const out = [];
  if (r.live && r.live.length) out.push(turnHTML(r.live, false, true));
  if (r.ask) out.push(askHTML(r.ask));
  else if (r.approval) out.push(approvalHTML(r.approval));
  else if (!r.toolsRunning.size && !(r.live && r.live.some(b => b.type === 'text' && b.text))) out.push(`<div class="thinking">${IC.spark}<span>${r.retryMsg ? esc(r.retryMsg) : r.live ? 'Đang viết…' : 'Đang suy nghĩ…'}</span>${r.callT0 ? `<span class="tk-t" data-t0="${r.callT0}">${bgClock(Date.now() - r.callT0)}</span>` : ''}</div>`);
  return out.join('');
}
// Khi stream: CHỈ cập nhật khối #live, giữ nguyên DOM các tin đã xong → cuộn mượt + nhấn-giữ không bị nuốt.
function patchLive() {
  const r = R(), el = document.getElementById('live');
  if (!el || !r) { render(); return; }   // chưa có khối live (nhịp đầu) → dựng đầy đủ một lần
  const stick = nearBottom();
  CODES.length = _codesBase;   // cắt CODES về mốc tin đã xong, tránh phình và lệch chỉ số
  el.innerHTML = liveHTML(r);
  syncOverlay();
  if (stick) scrollBottom(); else { jumpNew = true; jumpSync(); }
}
let patchPending = false;
function patchLiveSoon() { if (patchPending || rafPending) return; patchPending = true; requestAnimationFrame(() => { patchPending = false; patchLive(); }); }

/* ───── cửa sổ nổi khi điều khiển máy (Octopus chạy nền) ───── */
window.__stopRun = () => { Object.values(runs).forEach(r => { try { r.run.stop(); } catch (e) {} }); };
// ── Điều khiển từ BONG BÓNG NỔI (chat/chọn/tạo phiên ngay trên bong bóng) ──
window.__ovSend = text => { try { send(String(text == null ? '' : text)); } catch (e) {} };
window.__ovNewSession = () => { try { if (R()) return false; chat = newChat(); render(); renderDrawer(); syncOverlay(); return true; } catch (e) { return false; } };
window.__ovSwitch = id => { try { if (R()) return false; const c = (chat && chat.id === id) ? chat : loadChat(id); if (!c) return false; chat = c; render(); renderDrawer(); syncOverlay(); return true; } catch (e) { return false; } };
window.__ovSessions = () => { try { const list = (index || []).slice().sort((a, b) => (b.updated || 0) - (a.updated || 0)).slice(0, 10); return JSON.stringify(list.map(x => ({ id: x.id, title: (x.title || '(không tên)').slice(0, 40), active: !!(chat && chat.id === x.id), running: !!runs[x.id] }))); } catch (e) { return '[]'; } };
function runStatus() {
  const r = R(); if (!r) return 'Đang làm việc…';
  let s = '';
  const live = r.live || [];
  const tu = [...live].reverse().find(b => b.type === 'tool_use');
  if (tu) { const t = TOOL[tu.name] || { verb: tu.name }; let lb = ''; try { lb = t.label ? t.label(tu.input || {}) : ''; } catch (e) {} s = (t.verb || tu.name) + (lb ? ' ' + lb : ''); }
  else { const tx = [...live].reverse().find(b => b.type === 'text' && b.text); if (tx) s = tx.text.replace(/[#*_`>|]/g, '').trim().slice(0, 60); }
  if (!s) s = r.toolsRunning.size ? 'Đang chạy…' : 'Đang suy nghĩ…';
  if (chat && chat.plan && chat.plan.steps && chat.plan.steps.length) s += ` (${chat.plan.steps.filter(x => x.done).length}/${chat.plan.steps.length})`;
  return s.slice(0, 120);
}
function overlayResText(c) {   // nội dung kết quả công cụ (chuỗi hoặc mảng khối)
  if (Array.isArray(c)) return c.map(x => x && (x.text || (x.type === 'image' ? '[ảnh]' : ''))).filter(Boolean).join(' ');
  return String(c || '');
}
function overlayPayload(active) {
  // Mỗi BƯỚC là MỘT khối: mô tả (lý do) + lệnh đi LIỀN NHAU, để không bao giờ thấy cái có mô tả mà thiếu lệnh (hay ngược lại)
  const out = [];
  const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s; };
  const emit = (blocks) => {
    for (const b of blocks) {
      if (b.type === 'text' && b.text && b.text.trim()) { const t = clip(b.text.replace(/[#*_`>|]/g, ''), 170); if (t) out.push(t); }   // mô tả/câu trả lời dạng text (chỉ chữ)
      else if (b.type === 'tool_use') {
        const reason = b.input && typeof b.input.reason === 'string' ? clip(b.input.reason, 110) : '';   // MÔ TẢ = lý do của lệnh (chỉ chữ, không icon)
        const h = toolHead(b.name, b.input);
        const cmd = (h.icon ? h.icon + ' ' : '') + (h.verb || b.name) + (h.lab ? ' ' + clip(h.lab, 80) : '');   // LỆNH = icon thật + việc + tham số
        out.push((reason ? reason + '\n' : '') + cmd);   // GỘP: mô tả (chữ) + lệnh trong cùng một khối
      }
    }
  };
  if (chat && chat.messages) for (const m of chat.messages.slice(-10)) {
    if (!m || m.hidden || m.summary || m.folded) continue;
    if (m.role === 'user') {
      const txt = (m.content || []).filter(b => b.type === 'text').map(b => b.text).join(' ').trim();
      if (txt) out.push('🧑 ' + clip(txt, 170));   // tin người dùng
    } else emit(m.content || []);
  }
  const r = R(); if (r && r.live && r.live.length) emit(r.live);   // lượt ĐANG chạy để hiện ngay
  return JSON.stringify({ status: active ? runStatus() : '', running: active, always: !!settings.bubbleAlways, msgs: out.slice(-8) });
}
function syncOverlay() {
  try { Host.call('bubbleAlways', !!settings.bubbleAlways); } catch (e) {}   // để native tự nhớ (hiện bong bóng rảnh kể cả khi JS bị treo lúc chạy nền)
  try {
    const active = Object.keys(runs).length > 0;
    const show = document.hidden && (active || !!settings.bubbleAlways);
    Host.call('overlay', show, overlayPayload(active));
    Host.call('progress', (document.hidden && active) ? runStatus() : '', document.hidden && active);   // thông báo tiến độ khi ở ngoài app
  } catch (e) {}
}
try { Host.call('bubbleAlways', !!settings.bubbleAlways); } catch (e) {}   // đẩy cờ ngay khi nạp app
// KHÔNG tự xin quyền chụp lúc mở app — chỉ xin khi người dùng tự bật công tắc.
// Native kéo trực tiếp qua đây (không phụ thuộc timer JS vốn bị bóp khi chạy nền) — luôn trả tin MỚI NHẤT
window.__ovPayload = () => { try { return overlayPayload(Object.keys(runs).length > 0); } catch (e) { return ''; } };

/* ───── chạy agent ───── */
// Thanh nhắc + bảng điều khiển điện thoại: bật/tắt tính năng, xem trạng thái, cấp lại quyền — một chỗ.
let _ctlBannerHidden = false;
function _ctlSvcOn() { try { return !!(Host.a11y && Host.a11y.on()); } catch (e) { return false; } }
function _ctlCapOk() { try { return !!(Host.capStatus && Host.capStatus()); } catch (e) { return false; } }
function updateCtlBanner() {
  const el = document.getElementById('ctl-banner'); if (!el) return;
  const anyFeature = !!settings.a11yControl || !!settings.screenCap;
  if (!anyFeature) { el.className = ''; el.style.display = 'none'; el.innerHTML = ''; return; }   // không bật tính năng nào → ẩn hẳn
  // LUÔN là dải nhỏ trung tính — không đỏ, không chữ "cần bật". Bấm vào mở bảng điều khiển.
  el.className = 'slim'; el.style.display = 'flex';
  el.innerHTML = '<button class="cb-strip" id="cb-open">📱 Điều khiển điện thoại ▸</button>';
  const o = document.getElementById('cb-open'); if (o) o.onclick = openCtlMenu;
}
// Bảng điều khiển điện thoại (kiểm tra trạng thái + bật/tắt + cấp lại quyền)
function openCtlMenu() {
  const svcOn = _ctlSvcOn(), capOk = _ctlCapOk();
  const row = (label, sub, on, key) => `<div class="ctl-row"><div class="ctl-l"><b>${label}</b><small>${sub}</small></div><div class="sw ${on ? 'on' : ''}" data-ctl="${key}"></div></div>`;
  sheet(`<h3>📱 Điều khiển điện thoại</h3>
    ${row('Điều khiển bằng Trợ năng', settings.a11yControl ? (svcOn ? '✓ Dịch vụ hệ thống đang BẬT' : '⚠ Chưa bật dịch vụ Octopus trong Cài đặt Trợ năng') : 'Đang tắt', settings.a11yControl, 'a11y')}
    ${settings.a11yControl && !svcOn ? '<button class="btn" data-ctl="a11yopen" style="width:100%;margin:2px 0 8px">⚙ Mở Cài đặt Trợ năng của hệ thống</button>' : ''}
    ${row('Chụp màn hình (phụ trợ)', settings.screenCap ? (capOk ? '✓ Đã cấp quyền' : '⚠ Chưa cấp (Android xoá mỗi lần đóng app)') : (settings.a11yControl ? 'Đang tắt' : 'Bật Trợ năng trước'), settings.a11yControl && settings.screenCap, 'cap')}
    ${settings.screenCap && !capOk ? '<button class="btn" data-ctl="capgrant" style="width:100%;margin:2px 0 8px">📸 Cấp quyền chụp ngay</button>' : ''}
    ${row('Luôn hiện bong bóng nổi', settings.bubbleAlways ? 'Đang bật' : 'Đang tắt', settings.bubbleAlways, 'bubble')}`);
  const sh = $('#sheet');
  sh.querySelectorAll('[data-ctl]').forEach(elm => elm.onclick = () => {
    const k = elm.getAttribute('data-ctl');
    if (k === 'a11y') { settings.a11yControl = !settings.a11yControl; if (!settings.a11yControl) { settings.screenCap = false; try { Host.capRevoke(); } catch (e) {} } saveSettings(); }   // chỉ bật cờ; bấm “Mở Cài đặt Trợ năng” khi cần
    else if (k === 'cap') { if (!settings.a11yControl) return toast('Bật “Điều khiển bằng Trợ năng” trước'); settings.screenCap = !settings.screenCap; saveSettings(); if (!settings.screenCap) { try { Host.capRevoke(); } catch (e) {} } }   // chỉ bật cờ; bấm “Cấp quyền chụp” khi cần
    else if (k === 'bubble') { if (!settings.bubbleAlways && !Host.call('canOverlay')) { Host.call('requestOverlay'); return toast('Bật “Hiển thị trên ứng dụng khác” trước'); } settings.bubbleAlways = !settings.bubbleAlways; saveSettings(); try { syncOverlay(); } catch (e) {} }
    else if (k === 'a11yopen') { try { Host.a11y.open(); } catch (e) {} return; }
    else if (k === 'capgrant') { try { Host.capRequest(); } catch (e) {} return; }
    setTimeout(openCtlMenu, 60); updateCtlBanner();   // vẽ lại bảng cho cập nhật trạng thái
  });
}
try { updateCtlBanner(); } catch (e) {}
// nhóm API có API đang tạm nghỉ → cập nhật số API dùng được khi hết giờ nghỉ
setInterval(() => { try { const g = activeGroup(settings); if (g && g.cool && Object.keys(g.cool).length && !document.hidden) updateComposer(); } catch (e) {} }, 10000);
setInterval(() => { try { if (!document.hidden) updateCtlBanner(); } catch (e) {} }, 2500);

let _ovTimer = null;
function startOverlayTimer() { if (_ovTimer) return; _ovTimer = setInterval(() => { try { syncOverlay(); } catch (e) {} }, 800); }   // cập nhật overlay cả khi app chạy nền (rAF bị dừng, nhưng setInterval vẫn chạy)
function stopOverlayTimer() { if (_ovTimer) { clearInterval(_ovTimer); _ovTimer = null; } }
API_HOOK.onDrop = (f, cfg, msg) => { if (chat) pushEvent(chat, 'api', '⚙ Máy chủ không nhận tham số ' + f + ' → đã tự bỏ và gửi lại', (cfg.base || '') + ' · ' + (cfg.model || ''), msg || ''); };
async function runAgent(c) {
  const st = runs[c.id] = { live: null, toolsRunning: new Set(), approval: null };
  startOverlayTimer();
  c._error = null;
  const refresh = () => { if (chat === c) renderSoon(); renderDrawer(); };
  if (!modelOk(c.model)) c.model = settings.activeProfile || null;
  st.run = new AgentRun(c, chatSettings(c), {
    onStream: b => { st.live = b ? b.map(x => Object.assign({}, x)) : null; if (chat === c) patchLiveSoon(); renderDrawer(); },   // stream: chỉ vá khối #live, không dựng lại cả thread
    onRetry: msg => { st.retryMsg = msg; refresh(); },
    onCallStart: t => { st.callT0 = t; },
    onPrompt: (sys, ctx, cfg) => pushPrompt(c, sys, ctx, cfg),
    onDebug: (kind, text, detail, body) => pushEvent(c, kind, text, detail, body),
    notify: (a, b) => { if (b === undefined) toast(a); else { try { Host.call('notify', a, b); } catch (e) {} } },   // 1 tham số = toast trong app; 2 tham số = thông báo hệ thống
    onChange: () => { saveChatSoon(c); refresh(); },   // bản 232: gom lưu (bản cũ ghi cả đoạn chat ~2000 tin ra đĩa ở MỖI thay đổi → giật)
    confirm: msg => uiConfirm(msg, { ok: 'Tiếp tục', cancel: 'Hủy' }),
    saveSettings: () => { saveSettings(); refresh(); },
    audit: appendAudit,
    chatList: () => index.slice(0, 60),                       // cho history_search scope="all"
    loadChat: id => (chat && chat.id === id) ? chat : loadChat(id),
    ledger: (chatId, n) => { try { return readAudit(120000).filter(e => e.chat === chatId).slice(-(n || 15)); } catch (e) { return []; } },
    onToolStart: id => { st.toolsRunning.add(id); refresh(); },
    onToolEnd: id => { st.toolsRunning.delete(id); saveChatSoon(c); refresh(); },
    onSub: () => refresh(),                                    // agent con vừa làm gì đó → vẽ lại phần thu nhỏ trong thẻ "Giao việc phụ"
    onSubLog: (cid, tid, log) => saveSubLog(cid, tid, log),
    approve: (tool, input, id) => new Promise(res => { st.approval = { tool, input, id, res }; refresh(); if (chat === c) setTimeout(scrollBottom, 30); }),
    ask: (spec, id) => new Promise(res => { st.ask = { spec, id, res }; refresh(); if (chat === c) setTimeout(() => { scrollBottom(); const el = document.getElementById('ask-in'); if (el) el.focus(); }, 40); }),
    cancelApproval: () => {
      if (st.approval) { const f = st.approval.res; st.approval = null; f('deny'); }
      if (st.ask) { const f = st.ask.res; st.ask = null; f(null); }
    },
  });
  refresh();
  Host.call('keepAwake', true);
  try { await st.run.start(); }
  catch (e) { if (!e.aborted) c._error = e.message || String(e); }
  finally {
    delete runs[c.id];
    if (!Object.keys(runs).length) { if (!BG.running()) Host.call('keepAwake', false); stopOverlayTimer(); }
    clearTimeout(saveTimers[c.id]); delete saveTimers[c.id];
    // bản 232: thông báo tới khi lượt vừa kết thúc (lệnh nền xong, việc hẹn giờ) → mở lượt mới để agent xử lý tiếp
    if (c._inbox && c._inbox.length) {
      const t = c._inbox.splice(0).join('\n\n');
      c.messages.push({ role: 'user', auto: true, ts: Date.now(), content: [{ type: 'text', text: t }] });
      if (!(st.run && st.run.stopped) && !c._error) setTimeout(() => { if (!runs[c.id]) runAgent(c); }, 60);
    }
    saveChat(c); refresh();
    syncOverlay();
    // app đang ẩn/màn hình tắt → báo cho người dùng biết lượt đã xong (nhiệm vụ dài)
    const last = c.messages[c.messages.length - 1];
    const doneTxt = c._error ? 'Gặp lỗi: ' + c._error : (last && last.role === 'assistant' ? last.content.filter(b => b.type === 'text').map(b => b.text).join(' ').replace(/[#*_`>|]/g, '').slice(0, 140) : 'Đã xong lượt làm việc.');
    if (document.hidden) { try { Host.call('notify', 'Octopus đã xong', doneTxt || 'Đã xong lượt làm việc.'); } catch (e) {} }
    // chạy NỀN (phiên khác đang xem, hoặc việc hẹn giờ) chạy xong → báo ngay trong app để biết
    else if (chat !== c) { toast((c._error ? '⚠ ' : '✓ ') + 'Xong: ' + (c.title || 'việc nền')); if (c.fromSchedule) { try { Host.call('notify', '✓ ' + (c.title || 'Việc hẹn giờ') + ' xong', doneTxt); } catch (e) {} } }
    if (settings.voice && chat === c && !c._error) {
      const last = c.messages[c.messages.length - 1];
      if (last && last.role === 'assistant') Host.call('speak', last.content.filter(b => b.type === 'text').map(b => b.text).join('\n').replace(/```[\s\S]*?```/g, ' ').replace(/[#*_`>|]/g, ''));
    }
  }
}
async function send(text) {
  text = (text || '').trim(); if (!text && !pendingAtt.length) return;
  if (!chat) chat = newChat();
  if (R()) return toast('Octopus đang làm việc — bấm ■ để dừng trước.');
  if (viewTail) { viewTail = 0; oldShown = 0; }   // đang xem khúc tin cũ → gửi tin mới thì về phần mới nhất
  const c = chat;
  // "Chỉnh sửa" một tin cũ: cắt bỏ tin đó và mọi tin sau, rồi gửi lại bản mới như một lượt mới
  if (editRef) { if (editRef.id === c.id && editRef.idx != null) { c.messages.length = Math.min(editRef.idx, c.messages.length); cleanTruncated(c); } editRef = null; }   // sửa tin: cắt rồi DỌN SẠCH mọi thứ phía sau (kế hoạch/tóm tắt/cache)
  if (!c.title) c.title = text.replace(/^!/, '$ ').replace(/\s+/g, ' ').slice(0, 48);
  if (text.startsWith('!')) {         // chạy lệnh trực tiếp trong Linux tích hợp, không qua mô hình
    const cmd = text.slice(1).trim();
    const m = { role: 'user', direct: true, content: [{ type: 'text', text: `[Người dùng tự chạy trong terminal] $ ${cmd}` }], view: { cmd, pending: true }, ts: Date.now() };
    c.messages.push(m); saveChat(c); render(); scrollBottom();
    try { const r = await directBash(c, cmd); m.view = r.view; m.content[0].text += '\n' + r.text; }
    catch (e) { m.view = { cmd, err: e.message, code: 1 }; m.content[0].text += '\nLỗi: ' + e.message; }
    saveChat(c); render(); scrollBottom(); return;
  }
  // người dùng gõ thẳng tên một công cụ tự tạo (vd "thoi_tiet Hanoi") → chạy công cụ đó, không qua mô hình
  const w0 = text.split(/\s+/)[0];
  const ct = (settings.customTools || []).find(t => t.name === w0);
  if (ct) {
    const rest = text.slice(w0.length).trim(), ps = ct.params || [], args = {};
    if (ps.length === 1) args[ps[0].name] = rest;
    else { const ws = text.split(/\s+/).slice(1); ps.forEach((p, i) => { args[p.name] = ws[i] || ''; }); }
    c.messages.push({ role: 'user', content: [{ type: 'text', text }], ts: Date.now() });
    const m = { role: 'assistant', content: [{ type: 'text', text: '' }], view: { cmd: '🧩 ' + text, pending: true }, ts: Date.now() };
    c.messages.push(m); saveChat(c); render(); scrollBottom();
    try { const def = Agent.customToolDefs(settings).find(x => x.name === ct.name); const r = await def.run(c, args); m.content[0].text = r.text || '(không có kết quả)'; m.view = { cmd: '🧩 ' + text, out: r.text || '', code: r.isError ? 1 : 0 }; }
    catch (e) { m.content[0].text = 'Lỗi: ' + e.message; m.view = { cmd: '🧩 ' + text, err: e.message, code: 1 }; }
    saveChat(c); render(); scrollBottom(); return;
  }
  const atts = pendingAtt; pendingAtt = []; renderAtt();
  const imgs = atts.filter(a => a.kind === 'image');
  // Người dùng CHỦ ĐỘNG úp ảnh mới → xoá cờ "không xem được ảnh" đã tự học (có thể do 1 lỗi screenshot cũ làm kẹt cả đoạn chat),
  // cho model (có thể có thị giác thật) thử lại. Nếu thật sự 500 thì nó tự học lại ngay. Công tắc noVision do người dùng bật thì vẫn giữ.
  // Bản 232: giữ cờ "không xem được ảnh" chỉ khi VẪN là model đã báo lỗi; đổi model thì cho thử lại thị giác.
  if (imgs.length && c._noImg && c._noImgModel !== ((Agent.apiCfg && Agent.apiCfg(settings)) || {}).model) c._noImg = false;
  const ocrText = [];   // OCR (nếu cần) giờ chạy TRONG lượt của agent, SAU khi tin này đã hiện lên — không còn cảnh báo OCR mà chưa thấy tin
  // Đường dẫn đính kèm (hiện thành chip trong bong bóng): TỆP và ẢNH đều ghi MỘT LẦN ngay trong tin của người dùng.
  // Nhờ vậy model luôn biết ảnh nằm ở đâu để gọi view_image lại khi cần, mà KHÔNG phải chèn ghi chú lặp ở mỗi lượt.
  const notes = [];
  for (const a of atts) {
    if (!a.path) continue;
    notes.push(a.kind === 'file' ? `[Đã tải lên tệp: ${a.path}]` : `[Ảnh đã lưu: ${a.path}]`);
  }
  const fullText = [text, ...notes, ...ocrText].filter(Boolean).join('\n') || (imgs.length ? 'Xem ảnh đính kèm.' : '(đính kèm)');
  const content = [{ type: 'text', text: fullText }];
  for (const a of imgs) content.push({ type: 'image', source: { type: 'base64', media_type: a.mime, data: a.data } });   // đường dẫn ảnh đã nằm trong text ([Ảnh đã lưu: …]); không nhét vào image block (Anthropic API từ chối trường lạ)
  c.messages.push({ role: 'user', content, ts: Date.now() });
  saveChat(c); render(); scrollBottom();
  runAgent(c);
}
// "Thử lại" sau khi GẶP LỖI: CHẠY TIẾP từ đúng chỗ đang dở — KHÔNG cắt bỏ kế hoạch & các bước đã chạy.
// buildContext tự vá tool_result còn thiếu, nên vòng lặp tiếp tục đúng từ bước lỗi (vd ảnh chụp màn hình bị 500).
function resume() {
  const c = chat; if (!c || R()) return;
  c._error = null; render(); runAgent(c);
}
// Nút "Chạy tiếp": làm tiếp việc đang dở mà người dùng không phải gõ gì
const CONTINUE_TEXT = 'Tiếp tục làm việc đang dở. Nếu có kế hoạch, làm tiếp bước chưa xong đầu tiên. Nếu mọi việc đã xong thì báo kết quả.';
function continueRun() {
  const c = chat; if (!c || R()) return;
  if (viewTail) { viewTail = 0; oldShown = 0; }
  const last = c.messages[c.messages.length - 1];
  // tin cuối là câu trả lời của Octopus → thêm một tin tự động ngắn (hiện thành dòng gọn) để model biết cần làm tiếp
  if (!last || last.role === 'assistant') c.messages.push({ role: 'user', auto: true, cont: true, content: [{ type: 'text', text: CONTINUE_TEXT }], ts: Date.now() });
  c._error = null; saveChat(c); render(); scrollBottom(); runAgent(c);
}
// Nút "tạo lại" trên tin nhắn cuối: bỏ câu trả lời cuối rồi sinh lại từ yêu cầu gần nhất (chỉ dùng khi lượt đã xong, không lỗi).
function retry() {
  const c = chat; if (!c || R()) return;
  let i = c.messages.length - 1;
  while (i >= 0 && !(c.messages[i].role === 'user' && !c.messages[i].direct && !c.messages[i].hidden && !c.messages[i].cont && c.messages[i].content.some(b => b.type === 'text'))) i--;
  if (i < 0) return;
  c.messages.length = i + 1; c._error = null; render(); runAgent(c);
}

/* ───── composer ───── */
const inp = $('#input');
let pendingAtt = [];   // ảnh/tệp người dùng đính vào tin nhắn kế tiếp
function autosize() { inp.style.height = 'auto'; inp.style.height = Math.min(inp.scrollHeight, 180) + 'px'; }
/* Bản 232: MỨC SUY LUẬN — nút 💭 cạnh nút mô hình trong khung nhắn tin; nhớ theo từng phiên (phiên mới dùng mức chọn gần nhất). */
const RZ_LEVELS = [
  ['auto', 'Tự động', 'Để mô hình tự quyết (mặc định)'],
  ['off', 'Tắt', 'Trả lời nhanh, không suy luận nếu mô hình cho tắt'],
  ['low', 'Thấp', 'Nghĩ nhanh, ít token'],
  ['medium', 'Vừa', 'Cân bằng giữa tốc độ và độ kỹ'],
  ['high', 'Cao', 'Nghĩ kỹ nhất, chậm và tốn token hơn'],
];
const curRz = () => (chat && chat.reasoning) || settings.reasoningLevel || 'auto';
function rzIcon(slash, fill) {
  return `<svg viewBox="0 0 24 24" width="18" height="18" fill="${fill ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.5 16.5C4.9 16.5 3 14.7 3 12.4c0-2.1 1.6-3.8 3.7-4.1C7.3 5.6 9.7 3.6 12.6 3.6c3.2 0 5.8 2.4 6 5.4 1.6.5 2.6 1.9 2.6 3.5 0 2.2-1.8 4-4.1 4z"/><circle cx="6.3" cy="19.4" r="1.3"/><circle cx="3.6" cy="21.6" r=".8"/>${slash ? '<path d="M3.5 3.5l17 17" fill="none"/>' : ''}</svg>`;
}
function rzChipSync() {
  const b = document.getElementById('btn-rz'); if (!b) return;
  const lv = curRz(), L = RZ_LEVELS.find(x => x[0] === lv) || RZ_LEVELS[0];
  const n = lv === 'low' ? 1 : lv === 'medium' ? 2 : lv === 'high' ? 3 : 0;
  b.classList.toggle('on', n > 0); b.classList.toggle('off', lv === 'off'); b.classList.toggle('auto', lv === 'auto'); b.dataset.lv = lv;
  // Tắt: bong bóng xám có gạch chéo · Tự động: bong bóng viền thường · Thấp/Vừa/Cao: bong bóng cam đặc + 1/2/3 vạch
  b.innerHTML = `<span class="rz-i">${rzIcon(lv === 'off', n > 0)}</span>${n ? `<span class="rzbars sm">${[1, 2, 3].map(k => `<i class="${k <= n ? 'on' : ''}"></i>`).join('')}</span>` : lv === 'off' ? '<span class="rz-l">Tắt</span>' : ''}`;
  b.setAttribute('aria-label', 'Mức suy luận: ' + L[1]);
}
function openRzMenu() {
  const lv = curRz();
  sheet(`<h3>Mức suy luận</h3>${RZ_LEVELS.map(([k, n, d]) => `<button class="opt" data-s="rz:${k}"><span class="oi">${k === 'off' ? '⏻' : k === 'auto' ? '✦' : `<span class="rzbars">${[1, 2, 3].map(n => `<i class="${n <= (k === 'low' ? 1 : k === 'medium' ? 2 : 3) ? 'on' : ''}"></i>`).join('')}</span>`}</span><span class="ot"><b>${esc(n)}</b><small>${esc(d)}</small></span>${k === lv ? '<span class="ck">✓</span>' : ''}</button>`).join('')}
    <p class="sheet-note">Áp dụng cho đoạn chat này. Mô hình không hỗ trợ chỉnh mức suy luận thì bỏ qua lựa chọn này.</p>`, s => {
    const v = String(s || '').replace(/^rz:/, ''); if (!RZ_LEVELS.some(x => x[0] === v)) return;
    settings.reasoningLevel = v; saveSettings();
    if (chat) { chat.reasoning = v; if (chat.messages.length) saveChatSoon(chat); }
    rzChipSync(); toast('Mức suy luận: ' + RZ_LEVELS.find(x => x[0] === v)[1]);
  });
}
function updateComposer() {
  try { rzChipSync(); } catch (e) {}
  try { updateBgBar(); } catch (e) {}
  const busy = !!R(), b = $('#btn-send');
  b.classList.toggle('stop', busy);
  b.innerHTML = busy ? IC.stop : IC.up;
  const hasAtt = typeof pendingAtt !== 'undefined' && pendingAtt.length;
  b.disabled = !busy && !inp.value.trim() && !hasAtt;
  $('#btn-mic').style.display = !busy && !inp.value.trim() && !hasAtt ? 'grid' : 'none';
  const ap = getActive(), ag = activeGroup(settings);
  const cm = ap && ap.provider === 'anthropic' && CLAUDE_MODELS.find(m => m.id === ap.model);
  if (ag) { const live = groupMembers(settings, ag).length, tot = (ag.members || []).filter(id => profiles().some(p => p.id === id)).length;
    $('#model-name').innerHTML = `<span class="mn-t">${esc('⇄ ' + (ag.name || 'Nhóm API'))}</span>` + `<span class="gcnt ${live === tot ? 'ok' : live ? 'part' : 'none'}" title="API dùng được / tổng số">${live}/${tot}</span>` + (live ? `<span class="gnum" title="Thứ tự API đang dùng trong nhóm">${groupCurIdx(ag)}</span>` : ''); return; }
  $('#model-name').innerHTML = `<span class="mn-t">${esc(!ap ? 'Thêm mô hình' : cm && !(ap.name || '').trim() ? cm.name : profileName(ap))}</span>`;
}
inp.addEventListener('input', () => { autosize(); updateComposer(); draftSave(); });
// bản 232 · nâng cấp: GIỮ BẢN NHÁP từng đoạn chat (chuyển chat / thoát app không mất chữ đang gõ)
let draftChat = undefined, draftT = 0;
const draftKey = id => 'octo-draft:' + (id || 'new');
function draftSave() { if (draftChat === undefined) draftChat = chat ? chat.id : null; clearTimeout(draftT); const id = draftChat, v = inp.value; draftT = setTimeout(() => { try { v.trim() ? localStorage.setItem(draftKey(id), v) : localStorage.removeItem(draftKey(id)); } catch (e) {} }, 400); }
let modelChat;
function modelSwitch() {   // vừa mở phiên khác → mô hình đang dùng = mô hình của phiên đó
  const id = chat ? chat.id : null; if (modelChat === id) return; modelChat = id;
  if (!chat) return;
  if (modelOk(chat.model)) { if (settings.activeProfile !== chat.model) { settings.activeProfile = chat.model; saveSettings(); updateComposer(); } }
  else chat.model = settings.activeProfile || null;
}
function draftSwitch() {
  const id = chat ? chat.id : null;
  if (draftChat === id) return;
  if (draftChat !== undefined) { clearTimeout(draftT); try { inp.value.trim() ? localStorage.setItem(draftKey(draftChat), inp.value) : localStorage.removeItem(draftKey(draftChat)); } catch (e) {} }
  draftChat = id;
  let v = ''; try { v = localStorage.getItem(draftKey(id)) || ''; } catch (e) {}
  if (v || inp.value) { inp.value = v; autosize(); updateComposer(); }
}
inp.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !('ontouchstart' in window)) { e.preventDefault(); $('#btn-send').click(); } });
$('#thread').addEventListener('keydown', e => { if (e.target.id === 'ask-in' && e.key === 'Enter') { e.preventDefault(); const b = document.querySelector('[data-ask-send]'); if (b) b.click(); } });
$('#btn-send').onclick = async () => {
  const r = R();
  if (r) {   // đang chạy → hỏi xác nhận để tránh ấn nhầm nút dừng
    if (!await uiConfirm('Dừng nhiệm vụ đang chạy?', {ok:'Dừng', danger:true})) return;
    r.run.stop(); toast('Đã dừng');
    return;
  }
  const t = inp.value; inp.value = ''; autosize(); clearTimeout(draftT); try { localStorage.removeItem(draftKey(chat ? chat.id : null)); } catch (e) {} send(t);
};
$('#btn-mic').onclick = () => { if (!Host.native) return toast('Chỉ có trong app'); Host.call('listen', 'vi-VN'); };
window.__speech = t => { if (!t) return; inp.value = (inp.value ? inp.value + ' ' : '') + t; autosize(); updateComposer(); if (settings.voice) $('#btn-send').click(); };
window.__prefill = t => { closeAll(); inp.value = t; autosize(); updateComposer(); inp.focus(); };

/* ───── nhấn-lâu vào tin nhắn của mình → menu Chỉnh sửa / Sao chép (giống Claude) ───── */
let editRef = null;   // {id, idx}: đang sửa tin idx của đoạn chat id → khi gửi sẽ cắt từ đó
function openMsgMenu(mi, isUser) {
  const msg = chat && chat.messages[mi];
  if (!msg) return;
  let text = (msg.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n');
  if (!text) text = (msg.content || []).filter(b => b.type === 'tool_use').map(b => { const i = b.input || {}; return [i.reason, i.command || i.content || i.script || i.query || ''].filter(Boolean).join('\n'); }).join('\n\n');   // tin công cụ: chép lý do + lệnh
  const editBtn = isUser ? `<button class="opt" data-s="edit"><span class="oi">${MI.edit}</span><span class="ot"><b>Chỉnh sửa</b></span></button>` : '';
  sheet(`<h3>${isUser ? 'Tin nhắn của bạn' : 'Tin của Octopus'}</h3>
    ${editBtn}
    <button class="opt" data-s="copy"><span class="oi">${MI.copy}</span><span class="ot"><b>Sao chép</b></span></button>
    <button class="opt" data-s="select"><span class="oi">${MI.select}</span><span class="ot"><b>Chọn văn bản</b></span></button>
    <button class="opt" data-s="fork"><span class="oi">${MI.export}</span><span class="ot"><b>Tạo phiên mới từ đây</b></span></button>`, s => {
    if (s === 'copy') copy(text);
    if (s === 'select') openSelectText(text);
    if (s === 'fork') forkFrom(mi);
    if (s === 'edit') {
      if (R()) return toast('Đang chạy — bấm ■ để dừng trước.');
      editRef = { id: chat.id, idx: mi };
      inp.value = text; autosize(); updateComposer(); inp.focus();
      toast('Sửa tin rồi gửi lại — các tin phía sau sẽ được bỏ');
    }
  });
}
// Chọn văn bản: mở trang riêng, chữ chọn được từng từ bằng tay cầm của Android, có Chọn tất cả / Sao chép
function openSelectText(text) {
  const body = $('#sel-body'); body.textContent = text || '';
  try { window.getSelection().removeAllRanges(); } catch (e) {}
  $('#selpage').classList.add('on'); $('#selpage .page-body').scrollTop = 0;
}
function closeSelectText() { try { window.getSelection().removeAllRanges(); } catch (e) {} $('#selpage').classList.remove('on'); }
$('#sel-back').innerHTML = IC.back;
$('#sel-back').onclick = closeSelectText;
$('#sel-all').onclick = () => { const r = document.createRange(); r.selectNodeContents($('#sel-body')); const s = window.getSelection(); s.removeAllRanges(); s.addRange(r); };
$('#sel-copy').onclick = () => {
  const s = window.getSelection(); const t = s && $('#sel-body').contains(s.anchorNode) ? s.toString() : '';
  copy(t || $('#sel-body').textContent); toast(t ? 'Đã chép phần đã chọn' : 'Đã chép cả tin');
};
// Fork: tạo đoạn chat MỚI gồm hội thoại TỚI tin đã chọn (gồm cả tin đó). Các tin phía sau KHÔNG có mặt → agent không thể xem lại/chế.
/* Dựng lại kế hoạch ĐÚNG với một đoạn lịch sử đã cắt (fork/sửa): phát lại các lệnh
   plan_write/plan_step CÒN trong phạm vi. Không còn plan_write → không có kế hoạch.
   Nhờ vậy phiên mới không mang kế hoạch "tương lai" (bước/tiến độ chưa xảy ra) gây loạn mô hình. */
function rebuildPlan(messages) {
  let plan = null;
  for (const m of (messages || [])) {
    if (!m || m.role !== 'assistant') continue;
    for (const b of (m.content || [])) {
      if (!b || b.type !== 'tool_use') continue;
      const inp = b.input || {};
      if (b.name === 'plan_write') {
        const steps = (Array.isArray(inp.steps) ? inp.steps : []).map(x => ({ text: String(x).slice(0, 300), done: false }));
        if (steps.length) plan = { title: String(inp.title || '').slice(0, 200), steps, t: Date.now(), _prev: plan ? Object.assign({}, plan, { _prev: undefined }) : null };
      } else if (b.name === 'plan_step' && plan && plan.steps) {
        let i = Math.floor(+inp.index) - 1; if (i < 0) i = 0;
        if (plan.steps[i]) { const done = inp.done !== false; plan.steps[i].done = done; if (done) for (let j = 0; j < i; j++) plan.steps[j].done = true; }
      }
    }
  }
  return plan;
}
/* Dọn SẠCH mọi dấu vết của phần đã cắt sau khi fork/sửa, để phiên chỉ còn đúng lịch sử tới điểm cắt
   và không có trạng thái "tương lai" nào làm mô hình loạn:
   - bỏ các tin TÓM TẮT tổng hợp và MỞ NÉN mọi tin còn lại → lịch sử literal sạch (nội dung gốc vẫn còn đủ);
   - dựng lại kế hoạch đúng; views chỉ giữ cho tool còn lại;
   - xoá mọi cache/ghi chú phái sinh (kiểm tra, ledger, nhớ-lại, ghi chú kẹt, bộ đếm nén, cờ mù ảnh, lỗi). */
/* Dựng lại GHI CHÚ CÔNG VIỆC đúng tại điểm cắt: phát lại các lệnh notes (append/write/clear) còn trong phạm vi
   và đã chạy thành công. Ghi chú viết SAU điểm cắt không mang sang. */
function rebuildNotes(messages) {
  const bad = new Set();
  for (const m of (messages || [])) for (const b of ((m && m.content) || [])) if (b && b.type === 'tool_result' && b.is_error) bad.add(b.tool_use_id);
  let notes = '';
  for (const m of (messages || [])) {
    if (!m || m.role !== 'assistant') continue;
    for (const b of (m.content || [])) {
      if (!b || b.type !== 'tool_use' || b.name !== 'notes' || bad.has(b.id)) continue;
      const i = b.input || {}, a = i.action || (i.text ? 'append' : 'read');
      if (a === 'clear') { notes = ''; continue; }
      if (a !== 'append' && a !== 'write') continue;
      const t = String(i.text || '').trim(); if (!t) continue;
      let next = a === 'write' ? t : (notes ? notes + '\n' : '') + (/^[-•*]/.test(t) ? t : '- ' + t);
      if (next.length > 4000) { next = next.slice(next.length - 4000); next = next.slice(next.indexOf('\n') + 1); }
      notes = next;
    }
  }
  return notes;
}
function cleanTruncated(chat) {
  chat.messages = (chat.messages || []).filter(m => !m.summary);
  chat.messages.forEach(m => { if (m.folded) m.folded = false; delete m.ccCleared; delete m.ccClip; });
  const p = rebuildPlan(chat.messages); if (p) { if (p._prev) chat.prevPlan = p._prev; else delete chat.prevPlan; delete p._prev; chat.plan = p; } else { delete chat.plan; delete chat.prevPlan; }
  const nt = rebuildNotes(chat.messages); if (nt) chat.notes = nt; else delete chat.notes;
  const ids = new Set();
  chat.messages.forEach(m => (m.content || []).forEach(b => { if (b.type === 'tool_use') ids.add(b.id); if (b.type === 'tool_result') ids.add(b.tool_use_id); }));
  if (chat.views) { const v = {}; for (const k in chat.views) if (ids.has(k)) v[k] = chat.views[k]; chat.views = v; }
  ['_insp', '_ledger', '_ledgerBuilt', '_recall', '_stuckNote', '_sumBroken', '_sumFails', '_noImg', '_error'].forEach(k => { delete chat[k]; });
}
function forkFrom(mi) {
  if (R()) return toast('Đang chạy — bấm ■ để dừng trước.');
  const src = chat; if (!src) return;
  let cut = Math.min(mi + 1, src.messages.length);
  // nếu tin chọn là assistant gọi công cụ, kéo thêm để GỒM kết quả công cụ của nó (khỏi tool_use mồ côi)
  while (cut < src.messages.length && src.messages[cut].role === 'user' && (src.messages[cut].content || []).every(b => b.type === 'tool_result')) cut++;
  const nc = newChat();
  nc.messages = JSON.parse(JSON.stringify(src.messages.slice(0, cut)));   // bản sao độc lập, tới đúng tin đã chọn (+ kết quả công cụ của nó)
  nc.cwd = src.cwd || null;
  nc.allow = Object.assign({}, src.allow || {});
  nc.views = Object.assign({}, src.views || {});
  if (src.stuckProfile) nc.stuckProfile = src.stuckProfile;   // lựa chọn của bạn cho đoạn chat (model chống kẹt, tắt chống kẹt) giữ nguyên
  if (src.asOff != null) nc.asOff = src.asOff;
  cleanTruncated(nc);   // dọn sạch: kế hoạch/views/tóm tắt/cache — chỉ còn đúng lịch sử tới điểm fork
  nc.title = (src.title || 'Nhánh').slice(0, 40) + ' (nhánh)';
  chat = nc; saveChat(nc); render(); scrollBottom();
  toast('Đã tạo phiên mới từ đây — hội thoại sau điểm này không có trong phiên mới');
}
(function () {
  const th = $('#thread'); let lpT = null;
  const cancel = () => { clearTimeout(lpT); lpT = null; };
  const pick = t => { const u = t.closest('.u .b[data-ui]'); if (u) return { mi: +u.dataset.ui, user: true }; const a = t.closest('[data-mi]'); if (a && +a.dataset.mi >= 0) return { mi: +a.dataset.mi, user: false }; return null; };
  th.addEventListener('touchstart', e => {
    const p = pick(e.target); if (!p) return;
    cancel(); lpT = setTimeout(() => { cancel(); openMsgMenu(p.mi, p.user); }, 480);
  }, { passive: true });
  th.addEventListener('touchmove', cancel, { passive: true });
  th.addEventListener('touchend', cancel);
  th.addEventListener('touchcancel', cancel);
  th.addEventListener('scroll', cancel, { passive: true });
  th.addEventListener('contextmenu', e => { const p = pick(e.target); if (p) { e.preventDefault(); openMsgMenu(p.mi, p.user); } });
})();

/* ───── sự kiện trong đoạn chat ───── */
$('#thread').addEventListener('click', e => {
  const t = e.target;
  const box = t.closest('[data-box]');
  if (box) { e.preventDefault(); const id = box.dataset.box; boxOpen.has(id) ? boxOpen.delete(id) : boxOpen.add(id); render(); return; }
  const rzb = t.closest('[data-rz]');
  if (rzb) { const id = rzb.dataset.rz; open.has(id) ? open.delete(id) : open.add(id); render(); return; }
  const row = t.closest('.trh');
  if (row) { const tr = row.parentElement, id = tr.dataset.tid; open.has(id) ? open.delete(id) : open.add(id); render(); return; }
  const ap = t.closest('[data-ap]');
  if (ap) { const r = R(); if (r && r.approval) { const f = r.approval.res; r.approval = null; f(ap.dataset.ap); render(); } return; }
  const eye = t.closest('#ask-eye'); if (eye) { const el = $('#ask-in'); if (el) { el.type = el.type === 'password' ? 'text' : 'password'; eye.textContent = el.type === 'password' ? 'Hiện' : 'Ẩn'; } return; }
  const aOpt = t.closest('[data-ask-opt]'); if (aOpt) { const r = R(); if (r && r.ask) { const f = r.ask.res; const v = r.ask.spec.options[+aOpt.dataset.askOpt]; r.ask = null; f(v); render(); } return; }
  if (t.closest('[data-ask-send]')) { const r = R(); if (r && r.ask) { const el = $('#ask-in'); const v = el ? el.value : ''; if (!v.trim() && r.ask.spec.type !== 'text') return; const f = r.ask.res; r.ask = null; f(v); render(); } return; }
  if (t.closest('[data-ask-skip]')) { const r = R(); if (r && r.ask) { const f = r.ask.res; r.ask = null; f(null); render(); } return; }
  const sug = t.closest('[data-sug]'); if (sug) { send(sug.dataset.sug); return; }
  if (t.closest('[data-lx]')) { startLinuxInstall(); return; }
  const cp = t.closest('[data-copy]'); if (cp) { copy(CODES[+cp.dataset.copy] || ''); return; }
  const act = t.closest('[data-act]');
  if (act) {
    const a = act.dataset.act;
    if (a === 'continue') { uiConfirm('Chạy tiếp mà không cần tin nhắn? Octopus sẽ làm tiếp việc đang dở.', { ok: 'Có', cancel: 'Không' }).then(ok => { if (ok) continueRun(); }); }
    if (a === 'retry') { uiConfirm('Tạo lại câu trả lời? Việc này sẽ bỏ câu trả lời hiện tại và sinh lại từ yêu cầu gần nhất.', { ok: 'Tạo lại', cancel: 'Huỷ', danger: true }).then(ok => { if (ok) retry(); }); }
    if (a === 'more-old') {   // giữ nguyên vị trí đang đọc khi chèn tin cũ lên trên
      const h0 = sc.scrollHeight, t0 = sc.scrollTop;
      oldShown += RENDER_WIN; render(); sc.scrollTop = t0 + (sc.scrollHeight - h0); return;
    }
    if (a === 'more-new') { const t0 = sc.scrollTop; oldShown += Math.min(RENDER_WIN, viewTail); viewTail = Math.max(0, viewTail - RENDER_WIN); render(); sc.scrollTop = t0; return; }
    if (a === 'to-latest') { toLatest(); return; }
    if (a === 'resume') resume();
    if (a === 'settings') openSettings();
    if (a === 'add-model') editProfile(null);
    if (a === 'linux-install') startLinuxInstall();
    if (a === 'copy') copy(lastTurnText());
  }
});
document.addEventListener('click', e => {
  const a = e.target.closest('a[href]'); if (!a) return;
  const h = a.getAttribute('href'); if (!/^https?:/.test(h)) return;
  e.preventDefault(); if (Host.native) { setBrowserHidden(false); Host.call('browserOpen', h); } else window.open(h);
});
function lastTurnText() {
  const out = [];
  for (let i = chat.messages.length - 1; i >= 0; i--) {
    const m = chat.messages[i];
    if (m.hidden) continue;   // bỏ qua tin tự-kiểm-tra ẩn
    if (m.role === 'assistant') out.unshift(...m.content.filter(b => b.type === 'text').map(b => b.text));
    else if (!m.content.every(b => b.type === 'tool_result')) break;
  }
  return out.join('\n\n');
}
function copy(t) { if (Host.native) Host.call('copy', t); else navigator.clipboard && navigator.clipboard.writeText(t); toast('Đã sao chép'); }
function toast(t) { const e = $('#toast'); e.textContent = t; e.classList.add('on'); clearTimeout(e._t); e._t = setTimeout(() => e.classList.remove('on'), 2200); }
// Hộp xác nhận TRONG APP (thay popup hệ thống) — trả về Promise<boolean>
function uiConfirm(message, opts) {
  opts = opts || {};
  return new Promise(resolve => {
    const prev = document.querySelector('.cfm-mask'); if (prev) { if (prev.__cancel) prev.__cancel(); else prev.remove(); }
    const mask = document.createElement('div'); mask.className = 'cfm-mask';
    mask.innerHTML = `<div class="cfm" role="dialog" aria-modal="true"><div class="cfm-msg">${esc(message)}</div><div class="cfm-btns"><button class="cfm-btn" id="cfm-cancel">${esc(opts.cancel || 'Huỷ')}</button><button class="cfm-btn ${opts.danger ? 'danger' : 'pri'}" id="cfm-ok">${esc(opts.ok || 'OK')}</button></div></div>`;
    document.body.appendChild(mask);
    const done = v => { mask.__cancel = null; mask.classList.remove('on'); setTimeout(() => mask.remove(), 160); resolve(v); };
    mask.__cancel = () => { mask.__cancel = null; mask.remove(); resolve(false); };   // bị hộp khác đè → resolve (không treo await)
    mask.querySelector('#cfm-ok').onclick = () => done(true);
    mask.querySelector('#cfm-cancel').onclick = () => done(false);
    mask.onclick = e => { if (e.target === mask) done(false); };
    requestAnimationFrame(() => mask.classList.add('on'));
  });
}

// Hộp NHẬP đẹp trong app (thay prompt() mặc định xấu "Trang web tại file://"). Trả về chuỗi (OK) hoặc null (Huỷ).
function uiPrompt(message, def, opts) {
  opts = opts || {};
  return new Promise(resolve => {
    const prev = document.querySelector('.cfm-mask'); if (prev) { if (prev.__cancel) prev.__cancel(); else prev.remove(); }
    const mask = document.createElement('div'); mask.className = 'cfm-mask';
    mask.innerHTML = `<div class="cfm" role="dialog" aria-modal="true"><div class="cfm-msg">${esc(message)}</div><input class="cfm-input" id="cfm-in" type="${opts.type === 'password' ? 'password' : 'text'}" value="${esc(def == null ? '' : def)}" placeholder="${esc(opts.placeholder || '')}"><div class="cfm-btns"><button class="cfm-btn" id="cfm-cancel">${esc(opts.cancel || 'Huỷ')}</button><button class="cfm-btn pri" id="cfm-ok">${esc(opts.ok || 'OK')}</button></div></div>`;
    document.body.appendChild(mask);
    const inp = mask.querySelector('#cfm-in');
    const done = v => { mask.__cancel = null; mask.classList.remove('on'); setTimeout(() => mask.remove(), 160); resolve(v); };
    mask.__cancel = () => { mask.__cancel = null; mask.remove(); resolve(null); };   // bị hộp khác đè → resolve null (không treo await)
    mask.querySelector('#cfm-ok').onclick = () => done(inp.value);
    mask.querySelector('#cfm-cancel').onclick = () => done(null);
    mask.onclick = e => { if (e.target === mask) done(null); };
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); done(inp.value); } });
    requestAnimationFrame(() => { mask.classList.add('on'); try { inp.focus(); inp.select(); } catch (e) {} });
  });
}

// Hộp có NHIỀU lựa chọn: buttons = [{ v, label, pri, danger }]. Trả về v của nút đã bấm, hoặc null (Huỷ / chạm ra ngoài).
function uiChoice(message, buttons, opts) {
  opts = opts || {};
  return new Promise(resolve => {
    const prev = document.querySelector('.cfm-mask'); if (prev) { if (prev.__cancel) prev.__cancel(); else prev.remove(); }
    const mask = document.createElement('div'); mask.className = 'cfm-mask';
    mask.innerHTML = `<div class="cfm" role="dialog" aria-modal="true"><div class="cfm-msg">${esc(message)}</div><div class="cfm-btns col">${buttons.map((b, k) => `<button class="cfm-btn ${b.danger ? 'danger' : b.pri ? 'pri' : ''}" data-cfm="${k}">${esc(b.label)}</button>`).join('')}<button class="cfm-btn" id="cfm-cancel">${esc(opts.cancel || 'Huỷ')}</button></div></div>`;
    document.body.appendChild(mask);
    const done = v => { mask.__cancel = null; mask.classList.remove('on'); setTimeout(() => mask.remove(), 160); resolve(v); };
    mask.__cancel = () => { mask.__cancel = null; mask.remove(); resolve(null); };
    mask.querySelectorAll('[data-cfm]').forEach(el => { el.onclick = () => done(buttons[+el.dataset.cfm].v); });
    mask.querySelector('#cfm-cancel').onclick = () => done(null);
    mask.onclick = e => { if (e.target === mask) done(null); };
    requestAnimationFrame(() => mask.classList.add('on'));
  });
}

/* ───── SAO LƯU & KHÔI PHỤC (bản 232): chuyển TOÀN BỘ dữ liệu sang app ở máy khác ─────
   Một tệp gồm: cài đặt (mô hình + API key, nhóm API, agent con, kỹ năng, trí nhớ, việc hẹn giờ, công cụ tự tạo, bản vá…),
   nhóm chat, danh sách phiên và TỪNG phiên kèm tin nhắn + mô hình riêng của phiên. Không gồm Linux tích hợp (gói đã cài, tệp trong /root).
   Tệp: { app:'octopus-backup', v:1, gz, enc, …, data: base64 } — data là JSON (nén gzip nếu máy hỗ trợ), mã hoá AES-GCM nếu đặt mật khẩu. */
const BAK_APP = 'octopus-backup', BAK_ITER = 200000;
function bytesB64(u8) { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); }
function b64Bytes(b) { const s = atob(String(b || '')), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; }
async function bakKey(pw, salt) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: BAK_ITER, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function bakStream(u8, kind, gz) { const cs = gz ? new CompressionStream(kind) : new DecompressionStream(kind); return new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(cs)).arrayBuffer()); }
function bakBusy() { return Object.keys(runs).length > 0 || SUBS.running().length > 0 || BG.running() > 0; }
function bakCollect() {
  try { if (chat && chat.messages.length && !runs[chat.id]) saveChat(chat); } catch (e) {}
  const chats = {};
  for (const x of index) {
    const live = runs[x.id] && runs[x.id].run && runs[x.id].run.chat;
    let c = null;
    if (live) { try { c = JSON.parse(JSON.stringify(Object.assign({}, live, { _insp: undefined, _ledger: undefined, _ledgerBuilt: undefined, _recall: undefined }))); } catch (e) {} }
    if (!c) c = loadJSON(`chats/${x.id}.json`, null);
    if (c) chats[x.id] = c;
  }
  let info = {}; try { info = Host.info() || {}; } catch (e) {}
  return { app: BAK_APP, v: 1, created: Date.now(), device: info.device || '', appVersion: info.version || '', settings: JSON.parse(JSON.stringify(settings)), projects: JSON.parse(JSON.stringify(projects)), index: JSON.parse(JSON.stringify(index)), chats };
}
async function bakPack(obj, pw) {
  let bytes = new TextEncoder().encode(JSON.stringify(obj));
  const head = { app: BAK_APP, v: 1, created: obj.created, device: obj.device, chats: Object.keys(obj.chats || {}).length, models: (obj.settings.profiles || []).length, gz: false, enc: false };
  if (typeof CompressionStream === 'function') { bytes = await bakStream(bytes, 'gzip', true); head.gz = true; }
  if (pw) {
    if (!(window.crypto && crypto.subtle)) throw new Error('Máy này không mã hoá được — để trống mật khẩu rồi thử lại');
    const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
    bytes = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await bakKey(pw, salt), bytes));
    Object.assign(head, { enc: true, kdf: 'PBKDF2-SHA256', iter: BAK_ITER, salt: bytesB64(salt), iv: bytesB64(iv) });
  }
  head.data = bytesB64(bytes);
  return JSON.stringify(head);
}
/** askPw() → Promise<string|null>. Trả về dữ liệu đã giải; null nếu bạn huỷ nhập mật khẩu. */
async function bakUnpack(text, askPw) {
  let head = null; try { head = JSON.parse(text); } catch (e) {}
  if (!head || head.app !== BAK_APP || !head.data) throw new Error('Tệp này không phải bản sao lưu Octopus');
  let bytes = b64Bytes(head.data);
  if (head.enc) {
    if (!(window.crypto && crypto.subtle)) throw new Error('Máy này không giải mã được bản sao lưu có mật khẩu');
    for (let tries = 0; ; tries++) {
      const pw = await askPw(tries); if (pw == null) return null;
      try { bytes = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64Bytes(head.iv) }, await (async () => { const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveKey']); return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: b64Bytes(head.salt), iterations: +head.iter || BAK_ITER, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']); })(), bytes)); break; }
      catch (e) { if (tries >= 4) throw new Error('Sai mật khẩu'); }
    }
  }
  if (head.gz) { if (typeof DecompressionStream !== 'function') throw new Error('Máy này không giải nén được bản sao lưu'); bytes = await bakStream(bytes, 'gzip', false); }
  const obj = JSON.parse(new TextDecoder().decode(bytes));
  if (!obj || obj.app !== BAK_APP || !obj.settings || !Array.isArray(obj.index)) throw new Error('Bản sao lưu bị hỏng hoặc thiếu dữ liệu');
  obj.chats = obj.chats || {}; obj.projects = obj.projects || [];
  return obj;
}
/** Gộp hai danh sách theo khoá (id → name → nội dung): giữ mục đang có, thêm mục mới từ bản sao lưu. */
function bakMergeList(cur, add) {
  cur = Array.isArray(cur) ? cur.slice() : []; if (!Array.isArray(add)) return cur;
  const key = x => x && typeof x === 'object' ? (x.id != null ? 'i:' + x.id : x.name != null ? 'n:' + x.name : 'j:' + JSON.stringify(x)) : 'v:' + JSON.stringify(x);
  const seen = new Set(cur.map(key));
  add.forEach(x => { const k = key(x); if (!seen.has(k)) { seen.add(k); cur.push(x); } });
  return cur;
}
/** Ghi bản sao lưu vào bộ nhớ app. mode 'replace' = thay toàn bộ; 'merge' = gộp thêm vào dữ liệu đang có. Trả về số liệu. */
function bakApply(obj, mode) {
  if (bakBusy()) throw new Error('Đang có agent, việc phụ hoặc lệnh nền chạy — dừng hết rồi khôi phục');
  let nChats = 0;
  if (mode === 'replace') {
    index.forEach(x => { try { Host.del(`chats/${x.id}.json`); } catch (e) {} });
    for (const [id, c] of Object.entries(obj.chats)) { Host.write(`chats/${id}.json`, JSON.stringify(c)); nChats++; }
    Host.write('settings.json', JSON.stringify(obj.settings));
    Host.write('projects.json', JSON.stringify(obj.projects));
    Host.write('chats.json', JSON.stringify(obj.index.filter(x => obj.chats[x.id])));
  } else {
    const cur = loadJSON('settings.json', {}) || {}, add = obj.settings, out = Object.assign({}, add, cur);   // giá trị đang có được giữ
    for (const k of Object.keys(add)) if (Array.isArray(add[k]) && (Array.isArray(cur[k]) || cur[k] == null)) out[k] = bakMergeList(cur[k], add[k]);
    if (!(cur.profiles || []).length && !(cur.groups || []).length) out.activeProfile = add.activeProfile;   // máy mới chưa có mô hình → dùng mô hình đang chọn trong bản sao lưu
    Host.write('settings.json', JSON.stringify(out));
    Host.write('projects.json', JSON.stringify(bakMergeList(loadJSON('projects.json', []), obj.projects)));
    let idx = loadJSON('chats.json', []) || [];
    for (const x of obj.index) {
      const c = obj.chats[x.id]; if (!c) continue;
      const have = idx.find(y => y.id === x.id);
      if (have && (+have.updated || 0) >= (+x.updated || 0)) continue;   // máy này có bản mới hơn → giữ
      Host.write(`chats/${x.id}.json`, JSON.stringify(c)); nChats++;
      idx = [x, ...idx.filter(y => y.id !== x.id)];
    }
    idx.sort((a, b) => (+b.updated || 0) - (+a.updated || 0));
    Host.write('chats.json', JSON.stringify(idx));
  }
  return { chats: nChats, models: (obj.settings.profiles || []).length, groups: (obj.settings.groups || []).length };
}
function bakStamp() { const d = new Date(), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`; }
async function doBackup() {
  const pwEl = $('#bak-pw'), pw = pwEl ? pwEl.value : '';
  if (pw && pw.length < 4) return toast('Mật khẩu cần ít nhất 4 ký tự');
  const btn = $('#bak-save'); if (btn) { btn.disabled = true; btn.textContent = 'Đang sao lưu…'; }
  try {
    const obj = bakCollect(), text = await bakPack(obj, pw);
    const name = `octopus-backup-${bakStamp()}.json`;
    const where = Host.saveMedia(name, 'application/json', b64utf8(text));
    if (!where || String(where).startsWith('err:')) throw new Error(String(where || '').replace(/^err:/, '') || 'không lưu được tệp');
    if (pwEl) pwEl.value = '';
    const n = Object.keys(obj.chats).length;
    await uiConfirm(`Đã sao lưu ${n} đoạn chat và mọi cài đặt vào ${where}${pw ? ' (có mật khẩu)' : ''}.\n\nTệp có API key của bạn: giữ kín, đừng gửi cho người khác. Mang tệp sang máy kia rồi bấm Khôi phục.`, { ok: 'Xong', cancel: 'Đóng' });
  } catch (e) { toast('Lỗi sao lưu: ' + String(e && e.message || e).slice(0, 120)); }
  finally { if (btn) { btn.disabled = false; btn.textContent = 'Sao lưu'; } }
}
async function doRestoreFile(file) {
  if (!file) return;
  if (bakBusy()) return toast('Đang có agent, việc phụ hoặc lệnh nền chạy — dừng hết rồi khôi phục');
  try {
    const text = await file.text();
    const obj = await bakUnpack(text, tries => uiPrompt(tries ? 'Sai mật khẩu, nhập lại' : 'Bản sao lưu có mật khẩu. Nhập mật khẩu', '', { type: 'password', ok: 'Mở' }));
    if (!obj) return;
    const when = new Date(obj.created || Date.now()).toLocaleString('vi-VN', { hour12: false });
    const n = Object.keys(obj.chats).length, m = (obj.settings.profiles || []).length, g = (obj.settings.groups || []).length;
    const mode = await uiChoice(`Bản sao lưu lúc ${when}${obj.device ? ' từ ' + obj.device : ''}: ${n} đoạn chat, ${m} mô hình, ${g} nhóm API.\n\nThay thế toàn bộ sẽ xoá dữ liệu hiện có trên máy này. Gộp sẽ giữ dữ liệu hiện có và thêm những gì còn thiếu.`,
      [{ v: 'merge', label: 'Gộp vào dữ liệu hiện có', pri: true }, { v: 'replace', label: 'Thay thế toàn bộ', danger: true }]);
    if (!mode) return;
    if (mode === 'replace' && !(await uiConfirm('Xoá toàn bộ dữ liệu hiện có trên máy này và thay bằng bản sao lưu? Không thể hoàn tác.', { ok: 'Thay thế', danger: true }))) return;
    const r = bakApply(obj, mode);
    window.__bakLock = true;   // tới lúc mở lại app, không để dữ liệu cũ trong bộ nhớ ghi đè lên bản vừa khôi phục
    toast(`Đã khôi phục ${r.chats} đoạn chat — đang mở lại app…`);
    setTimeout(() => (window.__bakReload || (() => location.reload()))(), 600);
  } catch (e) { toast('Lỗi khôi phục: ' + String(e && e.message || e).slice(0, 120)); }
}

/* ───── ngăn kéo ───── */
let drawerMore = { pin: false, recent: false };   // đã bấm "Xem thêm" chưa (riêng phần ghim / phần gần đây)
let drSel = null;   // Set id phiên đang chọn (chế độ chọn nhiều) hoặc null
function renderDrawer() {
  const q = ($('#dr-q').value || '').toLowerCase().trim();
  const P = curProj(), others = [];
  const now = new Date(); const day = d => Math.floor((new Date(now.toDateString()) - new Date(new Date(d).toDateString())) / 864e5);
  const pinned = [], rest = [];
  for (const x of index) {
    if (q && !(x.title || '').toLowerCase().includes(q)) continue;
    if (x.proj !== P.id) { if (q) others.push(x); continue; }   // chỉ hiện phiên của nhóm đang mở; khi tìm thì kèm kết quả ở nhóm khác
    (x.pin ? pinned : rest).push(x);
  }
  const byNew = (a, b) => (b.updated || 0) - (a.updated || 0);   // mới nhất lên trước
  pinned.sort(byNew); rest.sort(byNew);
  const N = 10;
  const pinShow = drawerMore.pin ? pinned : pinned.slice(0, N);
  const restShow = drawerMore.recent ? rest : rest.slice(0, N);
  const groups = {};   // chỉ gom nhóm theo thời gian trên 10 phiên đang hiện
  for (const x of restShow) {
    const d = day(x.updated), g = d <= 0 ? 'Hôm nay' : d === 1 ? 'Hôm qua' : d < 7 ? '7 ngày qua' : d < 30 ? '30 ngày qua' : 'Cũ hơn';
    (groups[g] = groups[g] || []).push(x);
  }
  const pinMark = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" style="vertical-align:-1px;margin-right:4px"><path d="M9 4h6l-1 7 3 3v1H7v-1l3-3z"/><path d="M12 15v5"/></svg>';
  const sel = drSel, ck = id => `<i class="dr-ck${sel && sel.has(id) ? ' on' : ''}"></i>`;
  const row = (x, sub) => `<div class="dr-i${chat && chat.id === x.id ? ' on' : ''}${sel && sel.has(x.id) ? ' sel' : ''}" data-open="${x.id}">${sel ? ck(x.id) : ''}${runs[x.id] ? '<i class="run"></i>' : ''}<span>${x.pin ? pinMark : ''}${esc(x.title)}${sub ? `<small class="dr-sub">${esc(sub)}</small>` : ''}</span>${sel ? '' : `<button class="dots" data-menu="${x.id}" aria-label="Tuỳ chọn">${IC.vdots}</button>`}</div>`;
  const chevD = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>';
  const chevU = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 15l-6-6-6 6"/></svg>';
  // >N thì có nút: chưa bung → "Xem tất cả" + số còn lại; đã bung → "Thu gọn".
  const toggleBtn = (k, total) => total <= N ? '' : (drawerMore[k]
    ? `<button class="dr-more" data-more="${k}"><span>Thu gọn</span>${chevU}</button>`
    : `<button class="dr-more" data-more="${k}"><span>Xem tất cả</span><b class="dr-more-n">${total - N}</b>${chevD}</button>`);
  const pinHtml = pinShow.length ? `<div class="dr-g">📌 Đã ghim</div>` + pinShow.map(x => row(x)).join('') + toggleBtn('pin', pinned.length) : '';
  const restHtml = Object.entries(groups).map(([g, items]) => `<div class="dr-g">${g}</div>` + items.map(x => row(x)).join('')).join('') + toggleBtn('recent', rest.length);
  others.sort(byNew);
  const otherHtml = others.length ? `<div class="dr-g">Trong nhóm khác</div>` + others.slice(0, 30).map(x => row(x, (projById(x.proj) || {}).name || '')).join('') : '';
  $('#dr-list').innerHTML = (pinHtml + restHtml + otherHtml)
    || `<div class="dr-g" style="font-weight:400">${q ? 'Không tìm thấy' : 'Nhóm này chưa có đoạn chat nào'}</div>`;
  const n = projCount(P.id);
  $('#dr-proj').innerHTML = `<span class="dp-ic">${MI.folder}</span><span class="dp-t"><small>Nhóm chat</small><b>${esc(P.name)}</b></span><span class="dp-n">${n}</span>${chevD}`;
  $('#dr-selbtn').textContent = sel ? 'Xong' : 'Chọn';
  $('#drawer').classList.toggle('sel', !!sel);
  $('#dr-selbar').innerHTML = sel ? `<div class="dsb-n">Đã chọn ${sel.size}</div><div class="dsb-btns">
      <button data-sb="all">${MI.select}<span>Tất cả</span></button><button data-sb="move"${sel.size ? '' : ' disabled'}>${MI.folder}<span>Chuyển</span></button>
      <button data-sb="copy"${sel.size ? '' : ' disabled'}>${MI.copy}<span>Sao chép</span></button><button data-sb="del" class="danger"${sel.size ? '' : ' disabled'}>${MI.trash}<span>Xoá</span></button></div>` : '';
  const lx = Host.linux();
  $('#tx-status').innerHTML = `<i class="dot ${lx.installed ? 'ok' : 'bad'}"></i>Terminal`;
}
function openDrawer() { drawerMore = { pin: false, recent: false }; drSel = null; renderDrawer(); $('#drawer').classList.add('on'); $('#drawer-mask').classList.add('on'); }
function closeDrawer() { $('#drawer').classList.remove('on'); $('#drawer-mask').classList.remove('on'); }
/* nút ⚡ cạnh icon web: bật = tự chạy MỌI lệnh, không hỏi lại (toàn bộ đoạn chat) */
function syncAutoBtn() { $('#btn-auto').classList.toggle('on', settings.permission === 'auto'); }
$('#btn-auto').onclick = () => {
  settings.permission = settings.permission === 'auto' ? 'ask' : 'auto';
  saveSettings(); syncAutoBtn();
  const s = $('#s-perm'); if (s) s.classList.toggle('on', settings.permission !== 'auto');
  toast(settings.permission === 'auto' ? '⚡ Tự chạy mọi lệnh — không hỏi lại. Bấm lại để tắt.' : 'Đã bật hỏi trước khi chạy.');
};
syncAutoBtn();
$('#btn-menu').onclick = openDrawer;
$('#drawer-mask').onclick = closeDrawer;
$('#dr-q').oninput = () => { drawerMore = { pin: false, recent: false }; renderDrawer(); };
// bản 232: tạo đoạn chat mới khi việc cũ CHƯA XONG (đang chạy, hoặc kế hoạch còn bước) → hỏi Hủy / Tiếp tục
function unfinishedWork(c) {
  if (!c || !c.messages || !c.messages.length) return '';
  if (runs[c.id]) return 'Octopus vẫn đang làm việc trong đoạn chat hiện tại (việc đó sẽ tiếp tục chạy nền).';
  // bản 232: bỏ hộp hỏi khi kế hoạch còn bước chưa xong (theo yêu cầu) — tạo chat mới luôn
  return '';
}
$('#dr-new').onclick = $('#btn-new').onclick = async () => {
  const why = unfinishedWork(chat);
  if (why && !(await uiConfirm(why + '\n\nTạo đoạn chat mới?\nHủy = ở lại đoạn chat này. Tiếp tục = tạo đoạn chat mới (đoạn cũ vẫn được lưu).', { ok: 'Tiếp tục', cancel: 'Hủy' }))) return;
  chat = newChat(); closeDrawer(); render(); inp.focus();
};
$('#dr-settings').onclick = () => { closeDrawer(); openSettings(); };
$('#tx-status').onclick = () => { closeDrawer(); openTerminal(); };
$('#dr-list').onclick = e => {
  const more = e.target.closest('[data-more]');
  if (more) { const k = more.dataset.more; drawerMore[k] = !drawerMore[k]; renderDrawer(); return; }
  const mb = e.target.closest('[data-menu]');
  if (mb) {
    e.stopPropagation(); const id = mb.dataset.menu, x = index.find(i => i.id === id);
    const r = mb.closest('.dr-i'); if (r) r.classList.add('menuing');   // tô nền phiên đang mở menu
    sheet(`<h3>${esc(x.title)}</h3>
      <button class="opt" data-s="pin"><span class="oi">${MI.pin}</span><span class="ot"><b>${x.pin ? 'Bỏ ghim' : 'Ghim lên đầu'}</b></span></button>
      <button class="opt" data-s="rename"><span class="oi">${MI.edit}</span><span class="ot"><b>Đổi tên</b></span></button>
      <button class="opt" data-s="move"><span class="oi">${MI.folder}</span><span class="ot"><b>Chuyển sang nhóm khác</b></span></button>
      <button class="opt" data-s="copy"><span class="oi">${MI.copy}</span><span class="ot"><b>Sao chép sang nhóm</b></span></button>
      <button class="opt" data-s="multi"><span class="oi">${MI.select}</span><span class="ot"><b>Chọn nhiều đoạn chat</b></span></button>
      <button class="opt danger" data-s="del"><span class="oi">${MI.trash}</span><span class="ot"><b>Xoá đoạn chat</b></span></button>`, async s => {
      if (s === 'move') { const to = await pickProject('Chuyển sang nhóm', x.proj); if (to) { moveChats([id], to); toast('Đã chuyển sang nhóm ' + projById(to).name); } return; }
      if (s === 'copy') { const to = await pickProject('Sao chép sang nhóm', null); if (to) { copyChats([id], to); toast('Đã sao chép sang nhóm ' + projById(to).name); } return; }
      if (s === 'multi') { drSel = new Set([id]); renderDrawer(); return; }
      if (s === 'pin') { x.pin = !x.pin; Host.write('chats.json', JSON.stringify(index)); renderDrawer(); toast(x.pin ? 'Đã ghim lên đầu' : 'Đã bỏ ghim'); }
      if (s === 'rename') { const n = await uiPrompt('Đổi tên đoạn chat', x.title); if (n != null && n.trim()) { const c = chat && chat.id === id ? chat : loadChat(id); if (c) { c.title = n.trim(); saveChat(c); } render(); renderDrawer(); } }
      if (s === 'del') { uiConfirm('Xoá đoạn chat này? Không thể hoàn tác.', { ok: 'Xoá', cancel: 'Huỷ', danger: true }).then(ok => { if (!ok) return; deleteChats([id]); }); }
    });
    return;
  }
  const it = e.target.closest('[data-open]');
  if (it && drSel) { const id = it.dataset.open; drSel.has(id) ? drSel.delete(id) : drSel.add(id); renderDrawer(); return; }
  if (it) {
    const id = it.dataset.open; chat = (runs[id] && runs[id].run.chat) || loadChat(id) || newChat();
    const pj = projOfId(id); if (pj && pj !== settings.curProject) { settings.curProject = pj; saveSettings(); }   // mở phiên ở nhóm khác → nhóm đó thành nhóm đang mở
    chat.proj = pj || chat.proj; open.clear(); closeDrawer(); render(); scrollBottom();
  }
};
$('#dr-selbtn').onclick = () => { drSel = drSel ? null : new Set(); renderDrawer(); };
$('#dr-selbar').onclick = async e => {
  const b = e.target.closest('[data-sb]'); if (!b || b.disabled || !drSel) return;
  const k = b.dataset.sb, ids = [...drSel];
  if (k === 'all') { const P = curProj(), all = index.filter(x => x.proj === P.id).map(x => x.id); drSel = drSel.size >= all.length ? new Set() : new Set(all); renderDrawer(); return; }
  if (!ids.length) return;
  if (k === 'move') { const to = await pickProject(`Chuyển ${ids.length} đoạn chat sang`, curProj().id); if (!to) return; moveChats(ids, to); drSel = null; renderDrawer(); toast(`Đã chuyển ${ids.length} đoạn chat sang nhóm ${projById(to).name}`); }
  if (k === 'copy') { const to = await pickProject(`Sao chép ${ids.length} đoạn chat sang`, null); if (!to) return; copyChats(ids, to); drSel = null; renderDrawer(); toast(`Đã sao chép ${ids.length} đoạn chat sang nhóm ${projById(to).name}`); }
  if (k === 'del') { if (!await uiConfirm(`Xoá ${ids.length} đoạn chat đã chọn? Không thể hoàn tác.`, { ok: 'Xoá', cancel: 'Huỷ', danger: true })) return; deleteChats(ids); drSel = null; renderDrawer(); toast(`Đã xoá ${ids.length} đoạn chat`); }
};

/* ───── thao tác phiên & nhóm ───── */
function writeIndex() { Host.write('chats.json', JSON.stringify(index)); }
function deleteChats(ids) {
  const set = new Set(ids);
  for (const id of set) { if (runs[id]) { try { runs[id].run.stop(); } catch (e) {} } Host.del(`chats/${id}.json`); }
  index = index.filter(i => !set.has(i.id)); writeIndex();
  if (chat && set.has(chat.id)) chat = newChat();
  render(); renderDrawer();
}
function moveChats(ids, to) {
  for (const id of ids) {
    const x = index.find(i => i.id === id); if (x) x.proj = to;
    if (chat && chat.id === id) chat.proj = to;
    if (runs[id] && runs[id].run.chat) runs[id].run.chat.proj = to;
  }
  writeIndex(); renderDrawer();
}
function copyChats(ids, to) {
  let n = 0;
  for (const id of ids.slice().reverse()) {   // giữ thứ tự cũ trong danh sách
    const src = loadJSON(`chats/${id}.json`, null) || (chat && chat.id === id ? chat : null); if (!src || !(src.messages || []).length) continue;
    const c = JSON.parse(JSON.stringify(src));
    const x = index.find(i => i.id === id) || {};
    c.id = newChat().id + n; c.proj = to; c.created = Date.now(); delete c.fromSchedule; delete c._error;
    c.title = (src.title || x.title || 'Đoạn chat') + (x.proj === to ? ' (bản sao)' : '');
    c.allow = c.allow || {}; c.views = c.views || {};
    index = index.filter(i => i.id !== c.id); saveChat(c); n++;
  }
  renderDrawer(); return n;
}
/** chọn nhóm đích (sheet). Trả về id nhóm hoặc null. Có "+ Nhóm mới". */
function pickProject(title, exclude) {
  return new Promise(resolve => {
    const list = projSorted().filter(p => p.id !== exclude);
    sheet(`<h3>${esc(title)}</h3>` + list.map(p => `<button class="opt" data-s="go:${p.id}"><span class="oi">${MI.folder}</span><span class="ot"><b>${esc(p.name)}</b><small>${projCount(p.id)} đoạn chat</small></span></button>`).join('') +
      `<button class="opt" data-s="new"><span class="oi">+</span><span class="ot"><b>Nhóm mới…</b></span></button>`, async s => {
      if (s === 'new') { const p = await createProject(); resolve(p ? p.id : null); return; }
      resolve(s.startsWith('go:') ? s.slice(3) : null);
    });
  });
}
async function createProject() {
  const r = await projEditor(null); if (!r) return null;
  const p = Object.assign({ id: newProjId(), created: Date.now(), used: Date.now() }, r);
  projects.push(p); saveProjects(); renderDrawer(); return p;
}
function switchProject(pid) {
  const p = projById(pid); if (!p) return;
  settings.curProject = pid; p.used = Date.now(); saveProjects(); saveSettings();
  if (chat && (chat.proj || projOfId(chat.id)) !== pid) {
    if (chat.messages.length) chat = newChat(); else chat.proj = pid;
    if (modelOk(p.model) && !chat.messages.length) setActive(p.model);   // mô hình mặc định của nhóm: chỉ cho phiên MỚI, phiên cũ giữ mô hình riêng
    render();
  }
  drSel = null; renderDrawer();
}
/** hộp tạo / sửa nhóm chat: tên, hướng dẫn riêng, mô hình mặc định */
function projEditor(p) {
  return new Promise(resolve => {
    const prev = document.querySelector('.cfm-mask'); if (prev) { if (prev.__cancel) prev.__cancel(); else prev.remove(); }
    const opts = [`<option value="">Không đổi (dùng mô hình đang chọn)</option>`]
      .concat((settings.groups || []).map(g => `<option value="${esc(g.id)}"${p && p.model === g.id ? ' selected' : ''}>⇄ ${esc(g.name || 'Nhóm API')}</option>`))
      .concat(profiles().map(x => `<option value="${esc(x.id)}"${p && p.model === x.id ? ' selected' : ''}>${esc(profileName(x))}</option>`)).join('');
    const mask = document.createElement('div'); mask.className = 'cfm-mask';
    mask.innerHTML = `<div class="cfm pje" role="dialog" aria-modal="true"><div class="cfm-msg"><b>${p ? 'Sửa nhóm chat' : 'Nhóm chat mới'}</b></div>
      <label class="pje-l">Tên nhóm</label><input class="cfm-input" id="pje-name" value="${esc(p ? p.name : '')}" placeholder="Ví dụ: Thời tiết">
      <label class="pje-l">Hướng dẫn riêng cho nhóm</label><textarea class="cfm-input" id="pje-instr" rows="3" placeholder="Octopus làm theo trong mọi đoạn chat của nhóm này">${esc(p && p.instructions || '')}</textarea>
      <label class="pje-l">Mô hình mặc định</label><select class="cfm-input" id="pje-model">${opts}</select>
      <div class="cfm-btns"><button class="cfm-btn" id="cfm-cancel">Huỷ</button><button class="cfm-btn pri" id="cfm-ok">${p ? 'Lưu' : 'Tạo nhóm chat'}</button></div></div>`;
    document.body.appendChild(mask);
    const name = mask.querySelector('#pje-name');
    const done = v => { mask.__cancel = null; mask.classList.remove('on'); setTimeout(() => mask.remove(), 160); resolve(v); };
    mask.__cancel = () => { mask.__cancel = null; mask.remove(); resolve(null); };
    mask.querySelector('#cfm-ok').onclick = () => {
      const n = name.value.trim(); if (!n) { name.focus(); toast('Nhập tên nhóm'); return; }
      done({ name: n.slice(0, 60), instructions: mask.querySelector('#pje-instr').value.trim(), model: mask.querySelector('#pje-model').value });
    };
    mask.querySelector('#cfm-cancel').onclick = () => done(null);
    mask.onclick = e => { if (e.target === mask) done(null); };
    requestAnimationFrame(() => { mask.classList.add('on'); try { name.focus(); } catch (e) {} });
  });
}
function openProjects() {
  const cur = curProj();
  sheet(`<h3>Nhóm chat</h3>` + projSorted().map(p => `<div class="pj-row${p.id === cur.id ? ' on' : ''}"><button class="pj-go" data-s="go:${p.id}"><span class="oi">${MI.folder}</span><span class="ot"><b>${p.pin ? '📌 ' : ''}${esc(p.name)}</b><small>${projCount(p.id)} đoạn chat${p.instructions ? ' · có hướng dẫn riêng' : ''}</small></span>${p.id === cur.id ? '<i class="pj-ok">✓</i>' : ''}</button><button class="pj-dots" data-keep="pm:${p.id}" aria-label="Tuỳ chọn">${IC.vdots}</button></div>`).join('') +
    `<button class="opt" data-s="new"><span class="oi">+</span><span class="ot"><b>Nhóm mới…</b></span></button>`, async s => {
    if (s === 'new') { const p = await createProject(); if (p) { switchProject(p.id); toast('Đã tạo nhóm chat ' + p.name); } return; }
    if (s.startsWith('go:')) switchProject(s.slice(3));
  }, k => { if (k.startsWith('pm:')) projMenu(k.slice(3)); });
}
function projMenu(pid) {
  const p = projById(pid); if (!p) return; const n = projCount(pid);
  sheet(`<h3>${esc(p.name)}</h3>
    <button class="opt" data-s="edit"><span class="oi">${MI.edit}</span><span class="ot"><b>Sửa tên, hướng dẫn, mô hình</b></span></button>
    <button class="opt" data-s="pin"><span class="oi">${MI.pin}</span><span class="ot"><b>${p.pin ? 'Bỏ ghim' : 'Ghim lên đầu'}</b></span></button>
    <button class="opt" data-s="dup"><span class="oi">${MI.copy}</span><span class="ot"><b>Nhân bản nhóm</b><small>Sao chép cả ${n} đoạn chat</small></span></button>
    <button class="opt danger" data-s="del"><span class="oi">${MI.trash}</span><span class="ot"><b>Xoá nhóm chat</b></span></button>`, async s => {
    if (s === 'edit') { const r = await projEditor(p); if (r) { Object.assign(p, r); saveProjects(); renderDrawer(); toast('Đã lưu nhóm chat ' + p.name); } }
    if (s === 'pin') { p.pin = !p.pin; saveProjects(); openProjects(); }
    if (s === 'dup') {
      const q = { id: newProjId(), name: (p.name + ' (bản sao)').slice(0, 60), instructions: p.instructions || '', model: p.model || '', created: Date.now(), used: Date.now() };
      projects.push(q); saveProjects();
      const k = copyChats(index.filter(x => x.proj === pid).map(x => x.id), q.id);
      switchProject(q.id); toast(`Đã nhân bản nhóm (${k} đoạn chat)`);
    }
    if (s === 'del') deleteProject(pid);
  });
}
async function deleteProject(pid) {
  const p = projById(pid); if (!p) return;
  if (projects.length <= 1) { toast('Cần giữ ít nhất một nhóm, vì mọi đoạn chat phải thuộc một nhóm'); return; }
  const ids = index.filter(x => x.proj === pid).map(x => x.id);
  if (ids.length) {
    const how = await new Promise(res => sheet(`<h3>Xoá nhóm chat ${esc(p.name)}?</h3><p class="sh-note">Nhóm còn ${ids.length} đoạn chat.</p>
      <button class="opt" data-s="move"><span class="oi">${MI.folder}</span><span class="ot"><b>Chuyển ${ids.length} đoạn chat sang nhóm khác rồi xoá</b></span></button>
      <button class="opt danger" data-s="all"><span class="oi">${MI.trash}</span><span class="ot"><b>Xoá cả nhóm và ${ids.length} đoạn chat</b></span></button>`, s => res(s)));
    if (how === 'move') { const to = await pickProject(`Chuyển ${ids.length} đoạn chat sang`, pid); if (!to) return; moveChats(ids, to); }
    else if (how === 'all') { if (!await uiConfirm(`Xoá nhóm chat ${p.name} và ${ids.length} đoạn chat? Không thể hoàn tác.`, { ok: 'Xoá hết', cancel: 'Huỷ', danger: true })) return; deleteChats(ids); }
    else return;
  } else if (!await uiConfirm(`Xoá nhóm chat ${p.name}?`, { ok: 'Xoá', cancel: 'Huỷ', danger: true })) return;
  projects = projects.filter(x => x.id !== pid); saveProjects();
  if (settings.curProject === pid) switchProject(projSorted()[0].id); else renderDrawer();
  toast('Đã xoá nhóm chat ' + p.name);
}
$('#dr-proj').onclick = () => openProjects();

/* ───── sheet ───── */
let sheetCb = null;
let sheetKeep = null;
function sheet(html, cb, keep) { sheetCb = cb; sheetKeep = keep || null; $('#sheet').innerHTML = '<div class="grab"></div>' + html; $('#sheet').classList.add('on'); $('#sheet-mask').classList.add('on'); }
function closeSheet() { $('#sheet').classList.remove('on'); $('#sheet-mask').classList.remove('on'); sheetCb = null; document.querySelectorAll('.dr-i.menuing').forEach(el => el.classList.remove('menuing')); }
$('#sheet-mask').onclick = closeSheet;
$('#sheet').onclick = e => { const k = e.target.closest('[data-keep]'); if (k) { e.stopPropagation(); if (sheetKeep) sheetKeep(k.dataset.keep, k); return; } const o = e.target.closest('[data-s]'); if (!o) return; const cb = sheetCb; closeSheet(); cb && cb(o.dataset.s); };
/* ───── Lightbox: bấm ảnh để xem toàn màn hình, bấm ảnh lần nữa để phóng to ───── */
function openLightbox(src) { const lb = $('#lightbox'); $('#lb-img').src = src; lb.classList.add('on'); lb.classList.remove('zoom'); }
function closeLightbox() { const lb = $('#lightbox'); lb.classList.remove('on', 'zoom'); $('#lb-img').src = ''; }
$('#lightbox').addEventListener('click', e => { if (e.target.id === 'lb-img') $('#lightbox').classList.toggle('zoom'); else closeLightbox(); });
document.addEventListener('click', e => { const im = e.target.closest('img.zoomable'); if (im && im.src) { e.stopPropagation(); openLightbox(im.src); } }, true);

function closeAll() { closeSheet(); closeDrawer(); if (typeof closeDropdown === 'function') closeDropdown(); $('#settings').classList.remove('on'); $('#termpage').classList.remove('on'); $('#auditpage').classList.remove('on'); $('#inspectpage').classList.remove('on'); $('#filespage').classList.remove('on'); $('#selpage').classList.remove('on'); }

/* ───── dropdown nhỏ neo theo nút (kiểu menu ⋯ của Claude) ───── */
let ddClose = null;
function closeDropdown() { if (ddClose) { ddClose(); ddClose = null; } }
function dropdown(anchor, items) {
  closeDropdown();
  const mask = document.createElement('div'); mask.className = 'dd-mask';
  const menu = document.createElement('div'); menu.className = 'dd-menu';
  menu.innerHTML = items.map((it, i) => `<button class="dd-i${it.danger ? ' danger' : ''}" data-i="${i}"><span class="dd-ic">${it.icon || ''}</span><span class="dd-t"><b>${esc(it.label)}</b>${it.sub ? `<small>${esc(it.sub)}</small>` : ''}</span>${it.checked ? '<span class="dd-ck">✓</span>' : ''}</button>`).join('');
  document.body.appendChild(mask); document.body.appendChild(menu);
  const r = anchor.getBoundingClientRect();
  menu.style.top = (r.bottom + 6) + 'px';
  menu.style.right = Math.max(6, window.innerWidth - r.right) + 'px';
  const close = () => { menu.remove(); mask.remove(); };
  ddClose = close;
  mask.onclick = close;
  menu.onclick = e => { const b = e.target.closest('[data-i]'); if (!b) return; const it = items[+b.dataset.i]; close(); ddClose = null; it.onClick && it.onClick(); };
  requestAnimationFrame(() => menu.classList.add('on'));
}

/* ───── menu ⋯ trên cùng: Tệp / Trình duyệt / Kiểm tra / Tự chạy (Đoạn chat mới nằm ngoài) ───── */
$('#btn-more').onclick = () => {
  const auto = settings.permission === 'auto';
  const asGlobalOn = (settings.antiStuckMode || 'llm') !== 'off' && settings.antiStuck !== false;
  const asOn = asGlobalOn && !(chat && chat.asOff);   // hiệu lực cho phiên hiện tại
  dropdown($('#btn-more'), [
    { icon: MI.eye, label: 'Tìm trong đoạn chat', sub: 'Theo từ khoá, cả tin đã nén', onClick: () => openFind() },
    { icon: MI.folder, label: 'Tệp', sub: 'Duyệt /root, /sdcard', onClick: openFiles },
    { icon: MI.chart, label: 'Kiểm tra', sub: 'Prompt & nén/lưu', onClick: () => $('#btn-inspect').click() },
    { icon: MI.bolt, label: 'Tự chạy mọi lệnh', sub: auto ? 'Đang BẬT — không hỏi lại' : 'Đang tắt — hỏi trước', checked: auto, onClick: () => $('#btn-auto').click() },
    { icon: MI.gear, label: 'Chống kẹt (phiên này)', sub: !asGlobalOn ? 'Đang tắt trong Cài đặt' : asOn ? 'Đang bật' : 'Đã tắt cho phiên này', checked: asOn, onClick: () => { if (!chat) return; chat.asOff = asOn; saveChat(chat); toast(asOn ? 'Chống kẹt: TẮT cho phiên này' : (asGlobalOn ? 'Chống kẹt: BẬT cho phiên này' : 'Đang tắt trong Cài đặt — bật ở Cài đặt trước')); } },
  ]);
};

/* ───── bản 232 · nâng cấp: TÌM TRONG ĐOẠN CHAT (dùng chung bộ tìm của agent: không dấu, tiền tố, gõ sai) ───── */
async function openFind(q0) {
  if (!chat || !chat.messages.length) return toast('Đoạn chat đang trống');
  const q = q0 != null ? q0 : await uiPrompt('Tìm trong đoạn chat', '', { ok: 'Tìm', placeholder: 'từ khoá, tên file, "cụm từ"…' });
  if (!q || !String(q).trim()) return;
  const list = History.list(chat);
  const idxOf = new Map(); chat.messages.forEach((mm, i) => idxOf.set(mm, i));   // tra vị trí tin O(1) thay vì indexOf (chậm ở 100.000 tin)
  const ix = m => idxOf.has(m) ? idxOf.get(m) : -1;
  let pq = History.parseQuery(q), ranked = History.rank(list, pq, {}), note = '';
  if (!ranked.length && pq.terms.length) {
    const fx = History.fuzzyFix([list], pq.terms);
    if (Object.keys(fx).length) { pq = { terms: [...new Set(pq.terms.map(t => fx[t] || t))], phrases: pq.phrases }; ranked = History.rank(list, pq, {}); note = ' · tìm gần đúng: ' + Object.entries(fx).map(([a, b]) => a + '→' + b).join(', '); }
  }
  if (!ranked.length) return toast(`Không thấy tin nào khớp "${q}"`);
  const words = String(q).replace(/"/g, ' ').split(/\s+/).filter(w => w.length > 1).map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const mark = t => words.length ? t.replace(new RegExp('(' + words.join('|') + ')', 'gi'), '<mark>$1</mark>') : t;
  const top = ranked.slice(0, 30);
  // từ cần tô trong tin: từ người dùng gõ + cụm "…" + từ đã sửa gần đúng
  const hitTerms = [...new Set([String(q).replace(/"/g, ' ').replace(/\s+/g, ' ').trim(), ...String(q).replace(/"/g, ' ').split(/\s+/), ...pq.terms, ...(pq.phrases || [])].map(w => String(w || '').trim()).filter(w => w.length > 1))];
  const termsF = hitTerms.map(foldStr).filter(t => t.length > 1);
  // chỉ giữ tin THẬT SỰ có chữ cần tìm, xếp theo thứ tự trong đoạn chat (↑/↓ đi từ trên xuống)
  let order = ranked.filter(d => findHas(findMsgText(d.m), termsF)).map(d => ix(d.m)).filter(i => i >= 0).sort((a, b) => a - b);
  { const seenT = new Set(); order = order.filter(i => { const ids = findToolIds(i, termsF), keep = findInText(i, termsF) || ids.some(id => !seenT.has(id)); ids.forEach(id => seenT.add(id)); return keep; }); }   // 1 dòng công cụ chỉ tính 1 lần
  if (!order.length) order = ranked.map(d => ix(d.m)).filter(i => i >= 0).sort((a, b) => a - b);
  sheet(`<h3>“${esc(q)}” · ${ranked.length} tin${esc(note)}</h3><div class="find-list">${top.map(d => `<button class="find-res" data-s="${ix(d.m)}"><small>#${d.n} · ${esc(History.who(d.m))}${d.m.folded ? ' · đã nén' : ''}</small>${mark(esc(History.snippet(d.raw, pq, 200)))}</button>`).join('')}</div>`,
    v => { FIND = { chatId: chat.id, q: String(q), terms: hitTerms, termsF, order, pos: Math.max(0, order.indexOf(+v)), hit: 0 }; findGo(0); });
}
/* ───── bản 232 · tìm trong chat: nhảy tới ĐÚNG CHỮ đã tìm, tô sáng, ↑/↓ giữa các chỗ khớp ───── */
let FIND = null;
const foldCh = c => { const f = c.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[đĐ]/g, 'd').toLowerCase(); return f.length === 1 ? f : c.toLowerCase().slice(0, 1) || c; };
const foldStr = s => { let o = ''; for (const c of s) o += foldCh(c); return o; };
function findClear() { document.querySelectorAll('mark.find-hit').forEach(mk => { const p = mk.parentNode; if (!p) return; p.replaceChild(document.createTextNode(mk.textContent), mk); p.normalize(); }); }
/** tô mọi chỗ khớp trong 1 tin (không phân biệt hoa/thường, dấu tiếng Việt); trả về danh sách <mark> theo thứ tự */
const WCH = /[\p{L}\p{N}_]/u;   // chữ khớp phải bắt đầu ở đầu từ; từ ngắn (≤3) phải khớp nguyên từ
function findMarkIn(el, terms) {
  const ts = terms.map(t => foldStr(t)).filter(t => t.length > 1).sort((a, b) => b.length - a.length);
  if (!ts.length) return [];
  const nodes = [], tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: n => (n.parentNode && /^(SCRIPT|STYLE|TEXTAREA)$/.test(n.parentNode.nodeName)) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT });
  while (tw.nextNode()) nodes.push(tw.currentNode);
  const marks = [];
  for (const n of nodes) {
    const raw = n.nodeValue; if (!raw || raw.length < 2) continue;
    const chars = Array.from(raw), fold = chars.map(foldCh).join('');
    if (fold.length !== chars.length) continue;
    const spans = []; let i = 0;
    while (i < fold.length) {
      let best = 0;
      if (i === 0 || !WCH.test(fold[i - 1])) for (const t of ts) if (fold.startsWith(t, i) && (t.length > 3 || i + t.length >= fold.length || !WCH.test(fold[i + t.length]))) { best = t.length; break; }
      if (best) { spans.push([i, i + best]); i += best; } else i++;
    }
    if (!spans.length) continue;
    const frag = document.createDocumentFragment(); let last = 0;
    for (const [a, b] of spans) {
      if (a > last) frag.appendChild(document.createTextNode(chars.slice(last, a).join('')));
      const mk = document.createElement('mark'); mk.className = 'find-hit'; mk.textContent = chars.slice(a, b).join(''); frag.appendChild(mk); marks.push(mk); last = b;
    }
    if (last < chars.length) frag.appendChild(document.createTextNode(chars.slice(last).join('')));
    n.parentNode.replaceChild(frag, n);
  }
  return marks;
}
function findBarSync() {
  let bar = document.getElementById('find-bar');
  if (!FIND || !chat || FIND.chatId !== chat.id) { if (bar) bar.remove(); return; }
  if (!bar) {
    bar = document.createElement('div'); bar.id = 'find-bar';
    bar.innerHTML = '<span class="fb-q"></span><span class="fb-n"></span><button data-f="prev" aria-label="Chỗ khớp trước">↑</button><button data-f="next" aria-label="Chỗ khớp sau">↓</button><button data-f="close" aria-label="Đóng tìm">✕</button>';
    bar.addEventListener('click', e => { const b = e.target.closest('[data-f]'); if (!b) return; const f = b.dataset.f; if (f === 'close') { findClear(); FIND = null; findBarSync(); } else findGo(f === 'next' ? 1 : -1); });
    (document.getElementById('composer') || document.body).appendChild(bar);
  }
  bar.querySelector('.fb-q').textContent = '“' + FIND.q + '”';
  const nh = FIND.marks ? FIND.marks.length : 0;
  bar.querySelector('.fb-n').textContent = nh ? `chỗ ${FIND.hit + 1}/${nh} · tin ${FIND.pos + 1}/${FIND.order.length}` : `tin ${FIND.pos + 1}/${FIND.order.length}`;
}
/** chữ của 1 tin (gồm lệnh của công cụ và kết quả) — để biết tin nào THẬT SỰ có chữ cần tìm */
function findMsgText(m) {
  if (!m) return '';
  if (typeof m.content === 'string') return m.content;
  return (m.content || []).map(b => b.type === 'text' ? b.text : b.type === 'tool_use' ? JSON.stringify(b.input || {}) : b.type === 'tool_result' ? (typeof b.content === 'string' ? b.content : (b.content || []).map(x => x.text || '').join(' ')) + ' ' + ((chat.views && chat.views[b.tool_use_id] && chat.views[b.tool_use_id].text) || '') : '').join('\n');
}
function findHas(text, termsF) {
  const f = foldStr(String(text || ''));
  return termsF.some(t => { let i = f.indexOf(t); while (i >= 0) { if ((i === 0 || !WCH.test(f[i - 1])) && (t.length > 3 || i + t.length >= f.length || !WCH.test(f[i + t.length]))) return true; i = f.indexOf(t, i + 1); } return false; });
}
/** các dòng công cụ (lệnh / kết quả) của tin idx có chữ cần tìm */
function findToolIds(idx, tf) {
  const m = chat.messages[idx], ids = [];
  if (!m || !Array.isArray(m.content)) return ids;
  for (const b of m.content) {
    if (b.type === 'tool_use' && findHas(JSON.stringify(b.input || {}), tf)) ids.push(b.id);
    if (b.type === 'tool_result' && findHas(findMsgText({ content: [b] }), tf)) ids.push(b.tool_use_id);
  }
  return ids;
}
/** tin có chữ cần tìm ở phần chữ thường (không phải trong công cụ) */
function findInText(idx, tf) { const m = chat.messages[idx]; return !!m && (typeof m.content === 'string' ? findHas(m.content, tf) : (m.content || []).some(b => b.type === 'text' && findHas(b.text, tf))); }
/** mở sẵn các dòng công cụ có chữ cần tìm để chữ hiện ra trên màn hình */
function findOpenTools(idx) { const ids = findToolIds(idx, FIND.termsF); ids.forEach(id => open.add(id)); return ids; }
/** mở & tô chỗ khớp trong tin FIND.order[FIND.pos]; trả về số chỗ tô được */
function findMarkCur() {
  findClear(); FIND.marks = [];
  const idx = FIND.order[FIND.pos];
  const ids = findOpenTools(idx);
  if (ids.length) render();
  const el = jumpToMsg(idx, true);
  const areas = [];
  if (el && (findInText(idx, FIND.termsF) || !ids.length)) {
    const own = [...document.querySelectorAll(`[data-ui="${idx}"], .a[data-mi="${idx}"]`)];   // mọi khối chữ của đúng tin này
    (own.length ? own : [el]).forEach(x => areas.push(x));
  }
  ids.forEach(id => { const r = document.querySelector(`.tr[data-tid="${CSS.escape(id)}"]`); if (r && !areas.some(a => a.contains(r))) areas.push(r); });
  for (const a of areas) {
    for (let d = a.parentElement; d; d = d.parentElement) if (d.tagName === 'DETAILS' && !d.open) { d.open = true; const s = d.querySelector(':scope > summary[data-box]'); if (s) boxOpen.add(s.dataset.box); }
    a.querySelectorAll('details:not([open])').forEach(d => { if (findHas(d.textContent, FIND.termsF)) d.open = true; });
  }
  // tô theo thứ tự xuất hiện trên trang
  const all = []; areas.forEach(a => all.push(...findMarkIn(a, FIND.terms)));
  all.sort((x, y) => (x.compareDocumentPosition(y) & Node.DOCUMENT_POSITION_FOLLOWING) ? -1 : 1);
  // dòng tiêu đề thu gọn của công cụ ĐANG MỞ bị cắt "…" → chữ ở đó có thể không thấy; thân dòng đã hiện đủ nên bỏ chỗ ở tiêu đề
  const keep = all.filter(m => { const h = m.closest('.trh'), tr = h && h.closest('.tr'); return !(tr && tr.classList.contains('open') && tr.querySelector('.trb mark.find-hit')); });
  all.filter(m => !keep.includes(m)).forEach(m => m.replaceWith(...m.childNodes));
  FIND.marks = keep;
  return keep.length;
}
/** dir 0 = mở tin hiện tại; ±1 = chỗ khớp kế tiếp / trước (hết chỗ trong tin thì sang tin kế tiếp; tin không hiện được chữ thì bỏ qua) */
function findGo(dir) {
  if (!FIND || !chat || FIND.chatId !== chat.id) return findBarSync();
  if (FIND.marks && FIND.marks.length && !FIND.marks.every(m => m.isConnected)) { const h = FIND.hit; findMarkCur(); FIND.hit = Math.min(h, Math.max(0, FIND.marks.length - 1)); }
  if (dir && FIND.marks && FIND.marks.length) {
    const h = FIND.hit + dir;
    if (h >= 0 && h < FIND.marks.length) { FIND.hit = h; return findShow(); }
  }
  const n = FIND.order.length;
  for (let tries = 0; tries < n; tries++) {
    if (dir || tries) FIND.pos = (FIND.pos + (dir || 1) + n) % n;
    if (findMarkCur()) { FIND.hit = dir < 0 ? FIND.marks.length - 1 : 0; return findShow(); }
  }
  toast('Không hiện được chỗ khớp nào trên màn hình (có thể nằm trong phần đã nén)');
  findBarSync();
}
function findShow() {
  document.querySelectorAll('mark.find-hit.cur').forEach(m => m.classList.remove('cur'));
  const mk = FIND.marks && FIND.marks[FIND.hit];
  if (mk) {
    mk.classList.add('cur');
    const go = () => {
      if (!mk.isConnected) return;
      // 1) cuộn mọi khung con có thanh cuộn riêng (khối lệnh, đầu ra, code: cao tối đa 360px) để chữ nằm giữa khung đó
      for (let p = mk.parentElement; p && p.id !== 'scroll'; p = p.parentElement) {
        const cs = getComputedStyle(p);
        if (p.scrollHeight > p.clientHeight + 4 && /auto|scroll/.test(cs.overflowY)) { const r = mk.getBoundingClientRect(), pr = p.getBoundingClientRect(); p.scrollTop += (r.top - pr.top) - (p.clientHeight / 2 - r.height / 2); }
        if (p.scrollWidth > p.clientWidth + 4 && /auto|scroll/.test(cs.overflowX)) { const r = mk.getBoundingClientRect(), pr = p.getBoundingClientRect(); p.scrollLeft += (r.left - pr.left) - (p.clientWidth / 2 - r.width / 2); }
      }
      // 2) cuộn khung chat để chữ nằm giữa phần NHÌN THẤY (trên thanh tìm và ô nhập, dưới đầu trang)
      const sc = document.getElementById('scroll');
      if (!sc) return mk.scrollIntoView({ block: 'center' });
      const s = sc.getBoundingClientRect(), bar = document.getElementById('find-bar');
      const bottom = Math.min(s.bottom, bar ? bar.getBoundingClientRect().top : s.bottom), top = s.top;
      const r = mk.getBoundingClientRect();
      sc.scrollTop += (r.top + r.height / 2) - (top + (bottom - top) / 2);
    };
    go(); requestAnimationFrame(go); setTimeout(go, 120);   // chờ trang dựng xong rồi cuộn lại cho đúng chữ
  }
  findBarSync(); jumpSync();
}
function jumpToMsg(idx, quiet) {
  const m = chat && chat.messages[idx]; if (!m) return;
  const sel = () => { for (let k = idx; k >= Math.max(0, idx - 2); k--) { const el = document.querySelector(`[data-ui="${k}"],[data-mi="${k}"]`); if (el) return el; } return null; };
  let el = sel();
  if (!el && !m.folded) {   // tin nằm ngoài khúc đang dựng → dựng một khúc ~150 tin QUANH tin đó (không dựng hết tới cuối: 100.000 tin vẫn nhanh)
    const all = chat.messages.filter(x => !x.hidden), p = all.indexOf(m);
    if (p >= 0) { viewTail = Math.max(0, all.length - p - Math.round(RENDER_WIN / 2)); oldShown = 0; oldShownChat = chat.id; render(); el = sel(); }
  }
  if (!el) { toast(m.folded ? `Tin #${History.list(chat).indexOf(m) + 1} đã được nén — mở mục tóm tắt tương ứng để xem nguyên văn` : 'Không mở được tin này'); return null; }
  if (!quiet) { el.scrollIntoView({ block: 'center' }); el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 1800); jumpSync(); }
  return el;
}
/* ───── bản 232 · nâng cấp: báo MẤT MẠNG (agent tự chờ có mạng rồi gửi tiếp) ───── */
function netSync() { const b = document.getElementById('net-bar'); if (b) b.style.display = navigator.onLine === false ? '' : 'none'; }
window.addEventListener('offline', () => { netSync(); });
window.addEventListener('online', () => { const was = document.getElementById('net-bar').style.display !== 'none'; netSync(); if (was) toast('Đã có mạng lại'); });
netSync();

/* ───── Trình quản lý tệp (chạy trong Linux tích hợp — thấy đúng /root/ext, /root/ff… mà agent dùng) ───── */
const files = { cwd: '/root', clip: null, vt: '' };
const shq = s => "'" + String(s).replace(/'/g, "'\\''") + "'";
const fsHuman = n => { n = +n || 0; if (n < 1024) return n + ' B'; if (n < 1048576) return (n / 1024).toFixed(1) + ' KB'; if (n < 1073741824) return (n / 1048576).toFixed(1) + ' MB'; return (n / 1073741824).toFixed(2) + ' GB'; };
const fsBase = p => p.replace(/\/+$/, '').split('/').pop() || '/';
const fsJoin = (d, n) => (d === '/' ? '' : d) + '/' + n;
const fsParent = p => { p = p.replace(/\/+$/, ''); const i = p.lastIndexOf('/'); return i <= 0 ? '/' : p.slice(0, i); };
function fsIcon(name) { const e = (name.split('.').pop() || '').toLowerCase(); if (['png','jpg','jpeg','gif','webp','bmp','svg'].includes(e)) return MI.img; if (['zip','apk','gz','tar','xz','7z','rar','jar'].includes(e)) return MI.box; if (['mp3','wav','ogg','m4a','flac'].includes(e)) return MI.music; if (['mp4','mkv','webm','avi','mov'].includes(e)) return MI.video; if (['so','bin','dex','o'].includes(e)) return MI.gear; return MI.doc; }
async function fsExec(script, cwd) { try { return await Host.exec(script, [], { cwd: cwd || files.cwd, timeoutSec: 40 }); } catch (e) { return { stdout: '', stderr: e.message, exitCode: 1 }; } }
const b64utf8 = s => btoa(unescape(encodeURIComponent(String(s == null ? '' : s))));
// Xuất dữ liệu trong bộ nhớ (trí nhớ, prompt, log chống kẹt/nhớ-lại/nén…) ra FILE để duyệt trong Tệp.
async function exportOctoData() {
  const dir = (Host.linux().home || '/root') + '/.octopus/data';
  const writeF = (name, content) => fsExec(`mkdir -p ${shq(dir)} && printf %s ${shq(b64utf8(content))} | base64 -d > ${shq(dir + '/' + name)}`, '/');
  await writeF('memory.json', JSON.stringify(settings.memory || [], null, 2));          // Trí nhớ lâu dài
  await writeF('schedules.json', JSON.stringify(settings.schedules || [], null, 2));     // Việc hẹn giờ
  await writeF('skills.json', JSON.stringify(settings.skills || [], null, 2));           // Kỹ năng
  const d = chat && chat._insp;
  await writeF('prompts.txt', d && d.prompts && d.prompts.length ? d.prompts.map(p => `# ${p.title || 'prompt'} — ${new Date(p.t || Date.now()).toLocaleString('vi-VN')}\n${p.text || ''}`).join('\n\n======================\n\n') : '(phiên hiện tại chưa có prompt nào)');   // Prompt các lần gọi
  await writeF('events.json', JSON.stringify((d && d.events) || [], null, 2));           // Chống kẹt + Tự nhớ lại + nén + offload + ghi nhớ
  return dir;
}
// OCR một ảnh bằng tesseract (tự cài lần đầu). Trả chữ đọc được (có thể rỗng).
// LƯU Ý: cài 'eng' riêng (BẮT BUỘC), 'vie' tùy chọn — nhiều repo Alpine KHÔNG có gói vie, nếu gộp chung thì cả lệnh apk fail → tesseract không cài được.
async function ocrImage(path) {
  try {
    const has = await Host.exec('command -v tesseract >/dev/null 2>&1 && echo 1 || echo 0', [], { timeoutSec: 20 });
    if ((has.stdout || '').trim() !== '1') {
      toast('Đang cài OCR lần đầu (tesseract)…');
      await Host.exec('apk add --no-cache tesseract-ocr tesseract-ocr-data-eng 2>&1 | tail -3', [], { timeoutSec: 420 });
      await Host.exec('apk add --no-cache tesseract-ocr-data-vie >/dev/null 2>&1; true', [], { timeoutSec: 300 });   // tiếng Việt: có thì tốt, không có cũng bỏ qua
    }
    // Chọn ngôn ngữ theo traineddata THỰC SỰ có; và tự tìm TESSDATA_PREFIX để tránh lỗi "không thấy traineddata".
    const r = await Host.exec(
      'L=$(tesseract --list-langs 2>&1 | grep -qx vie && echo vie+eng || echo eng); ' +
      'TD=$(find / -name eng.traineddata 2>/dev/null | head -1); ' +
      `TESSDATA_PREFIX="\${TD%/*}" tesseract ${shq(path)} stdout -l "$L" 2>/dev/null`,
      [], { timeoutSec: 180 });
    return (r.stdout || '').trim();
  } catch (e) { return ''; }
}
// Đọc file nhị phân → base64, theo mảnh 150000 byte (bội số của 3 → ghép base64 hợp lệ; mỗi mảnh < giới hạn output 256KB của exec)
async function fsReadB64(path, sz) {
  const CH = 150000, n = Math.max(1, Math.ceil((sz || 1) / CH)); let out = '';
  for (let i = 0; i < n; i++) {
    const r = await fsExec(`dd if=${shq(path)} bs=${CH} skip=${i} count=1 2>/dev/null | base64 | tr -d '\\n'`, '/');
    if (r.exitCode) break;
    const part = (r.stdout || '').trim(); out += part;
    if (part.length < 4) break;
  }
  return out;
}
function openFiles() { closeAll(); if (!Host.linux().installed) return toast('Chưa cài Linux tích hợp — vào Cài đặt › Linux tích hợp.'); $('#filespage').classList.add('on'); filesList(); }
function fsCrumbs() {
  const parts = files.cwd.split('/').filter(Boolean); let acc = '';
  const segs = [`<button class="fcrumb" data-fsgo="/">/</button>`];
  for (const p of parts) { acc += '/' + p; segs.push(`<button class="fcrumb" data-fsgo="${esc(acc)}">${esc(p)}</button>`); }
  return segs.join('<span class="fsep">›</span>');
}
const FS_LIST = 'for e in * .*; do [ "$e" = "." ] && continue; [ "$e" = ".." ] && continue; { [ -e "$e" ] || [ -L "$e" ]; } || continue; if [ -d "$e" ]; then if [ -L "$e" ]; then printf "d\\t-1\\t%s\\n" "$e"; else printf "d\\t0\\t%s\\n" "$e"; fi; else s=$(wc -c < "$e" 2>/dev/null || echo 0); printf "f\\t%s\\t%s\\n" "$s" "$e"; fi; done';
async function filesList() {
  $('#f-path').innerHTML = fsCrumbs();
  const clip = $('#f-clip'); clip.style.display = files.clip ? 'flex' : 'none';
  if (files.clip) clip.innerHTML = `<span>${files.clip.op === 'cut' ? '✂ Di chuyển' : '⧉ Sao chép'}: ${esc(fsBase(files.clip.path))}</span><button class="mini" data-fsclip="paste">Dán vào đây</button><button class="mini" data-fsclip="cancel">Huỷ</button>`;
  const lst = $('#f-list'); lst.innerHTML = '<div class="f-load">Đang đọc…</div>';
  const r = await fsExec(FS_LIST);
  const rows = (r.stdout || '').split('\n').filter(Boolean).map(l => { const i = l.indexOf('\t'), j = l.indexOf('\t', i + 1); return { type: l.slice(0, i), size: +l.slice(i + 1, j), name: l.slice(j + 1) }; });
  const dir0 = files.cwd, tok = files.tok = (files.tok || 0) + 1;
  rows.forEach(e => { if (e.type === 'd') { const c = fsSizes.get(fsJoin(dir0, e.name)); e.size = e.size < 0 ? -1 : c != null ? c : -2; } });   // -1 = liên kết, -2 = chưa tính
  fsSortRows(rows);
  fsSortBtn();
  const up = files.cwd !== '/' ? `<div class="f-i" data-fsup="1"><span class="fi-ic">↩</span><span class="fi-n">..</span></div>` : '';
  const body = rows.map(e => `<div class="f-i" data-fsname="${esc(e.name)}" data-fstype="${e.type}"><span class="fi-ic">${e.type === 'd' ? MI.folder : fsIcon(e.name)}</span><span class="fi-n">${esc(e.name)}</span><span class="fi-s">${fsSizeLabel(e)}</span><button class="fi-m" data-fsmenu="${esc(e.name)}" data-fstype="${e.type}">${IC.vdots}</button></div>`).join('');
  lst.innerHTML = up + (body || (up ? '' : '<div class="f-load">Thư mục trống</div>'));
  if (r.exitCode && (r.stderr || '').trim()) lst.innerHTML += `<div class="f-load err">${esc(r.stderr.slice(0, 300))}</div>`;
  fsTidyBtn();
  fsCalcSizes(rows, dir0, tok);
}
/* ───── bản 232 · dung lượng thư mục (tính nền, có bộ nhớ đệm) + xếp lớn nhất lên trên ───── */
const fsSizes = new Map();   // đường dẫn → số byte
const fsSizeLabel = e => e.type !== 'd' ? fsHuman(e.size) : e.size === -1 ? '↪ liên kết' : e.size === -2 ? '…' : fsHuman(e.size);
function fsSortRows(rows) {
  const bySize = settings.fsSort !== 'name';
  rows.sort((a, b) => a.type !== b.type ? (a.type === 'd' ? -1 : 1) : bySize && (b.size !== a.size) ? (b.size - a.size) : a.name.localeCompare(b.name));
}
function fsSortBtn() { const b = $('#f-sort'); if (b) b.textContent = settings.fsSort === 'name' ? '⇅ Tên' : '⇅ Dung lượng'; }
async function fsCalcSizes(rows, dir0, tok) {
  const todo = rows.filter(e => e.type === 'd' && e.size !== -1);
  for (const e of todo) {
    if (files.tok !== tok) return;
    const r = await fsExec(`du -sk -- ${shq(e.name)} 2>/dev/null | cut -f1`, dir0).catch(() => null);
    if (files.tok !== tok) return;
    const kb = parseInt(((r && r.stdout) || '').trim(), 10);
    if (!isNaN(kb)) { e.size = kb * 1024; fsSizes.set(fsJoin(dir0, e.name), e.size); }
    const row = [...document.querySelectorAll('#f-list .f-i[data-fsname]')].find(x => x.dataset.fsname === e.name);
    if (row) { const c = row.querySelector('.fi-s'); if (c) c.textContent = isNaN(kb) ? '?' : fsHuman(e.size); }
    if (settings.fsSort !== 'name') fsReorder(rows);
  }
}
function fsReorder(rows) {
  const lst = $('#f-list'); if (!lst) return;
  const sorted = rows.slice(); fsSortRows(sorted);
  const map = new Map([...lst.querySelectorAll('.f-i[data-fsname]')].map(x => [x.dataset.fsname, x]));
  const tail = lst.querySelector('.f-load.err');
  for (const e of sorted) { const x = map.get(e.name); if (x) lst.insertBefore(x, tail); }
}
/* ───── bản 232 · tách thư mục: /root/apps (công cụ, SDK, cache đã tải) và /root/work (tệp làm việc) ───── */
const FS_TOOL_DIRS = [['.android', 'android'], ['.gradle', 'gradle'], ['.cache', 'cache'], ['.npm', 'npm'], ['.cargo', 'cargo'], ['.rustup', 'rustup'], ['go', 'go'], ['.m2', 'm2'], ['.pub-cache', 'pub-cache'], ['.local', 'local'], ['android-sdk', 'android-sdk'], ['bin', 'bin'], ['.konan', 'konan'], ['.java', 'java'], ['.nvm', 'nvm'], ['.bun', 'bun'], ['.deno', 'deno'], ['.dotnet', 'dotnet'], ['flutter', 'flutter']];
// Chuyển thư mục công cụ vào apps và để LIÊN KẾT ở chỗ cũ → đường dẫn cũ vẫn chạy, không hỏng gì. Chạy mỗi lần mở app, chỉ làm khi cần.
async function fsLayoutInit() {
  if (!Host.linux().installed) return;
  const H = Host.linux().home || '/root';
  const sc = `H=${shq(H)}; A="$H/apps"; mkdir -p "$A" "$H/work" "$A/bin"; ` +
    `mv1(){ o="$H/$1"; n="$A/$2"; if [ -d "$o" ] && [ ! -L "$o" ] && [ ! -e "$n" ]; then mkdir -p "$(dirname "$n")" && mv -- "$o" "$n" && ln -s "$n" "$o" && echo "$1"; fi; }; ` +
    FS_TOOL_DIRS.map(([a, b]) => `mv1 ${shq(a)} ${shq(b)}`).join('; ') +
    `; for d in "$H"/jdk* "$H"/android-ndk* "$H"/*-jdk*; do [ -d "$d" ] && b=\${d##*/} && mv1 "$b" "$b"; done; true`;
  try {
    const r = await Host.exec(sc, [], { cwd: '/', timeoutSec: 120 });
    const moved = (r.stdout || '').split('\n').map(x => x.trim()).filter(Boolean);
    if (moved.length) { toast(`Đã gom ${moved.length} thư mục công cụ vào ${H}/apps (chỗ cũ vẫn dùng được)`); }
  } catch (e) {}
}
// Tệp làm việc nằm rải ở /root → gom vào /root/work (người dùng bấm, có xác nhận).
async function fsTidyWork() {
  const H = Host.linux().home || '/root';
  const r = await fsExec(`for e in *; do [ -e "$e" ] || continue; [ -L "$e" ] && continue; case "$e" in apps|work) continue;; esac; printf "%s\n" "$e"; done`, H);
  const names = (r.stdout || '').split('\n').map(x => x.trim()).filter(Boolean);
  if (!names.length) return toast(`Không có gì cần gom — tệp làm việc đã nằm trong ${H}/work`);
  const ok = await uiConfirm(`Chuyển ${names.length} mục vào ${H}/work:\n\n${names.slice(0, 25).map(n => '• ' + n).join('\n')}${names.length > 25 ? '\n…' : ''}\n\nCông cụ đã tải (${H}/apps) giữ nguyên. Đường dẫn mới là ${H}/work/<tên>.`, { ok: 'Chuyển' });
  if (!ok) return;
  const m = await fsExec(`for e in ${names.map(shq).join(' ')}; do if [ -e "work/$e" ]; then echo "SKIP:$e"; else mv -- "$e" "work/$e" && echo "OK:$e"; fi; done`, H);
  const out = (m.stdout || '').split('\n'), okN = out.filter(x => x.startsWith('OK:')).length, skip = out.filter(x => x.startsWith('SKIP:')).map(x => x.slice(5));
  toast(`Đã chuyển ${okN} mục vào work${skip.length ? ' · bỏ qua (trùng tên): ' + skip.join(', ') : ''}`);
  filesList();
}
function fsTidyBtn() { const b = $('#f-tidy'); if (b) b.style.display = files.cwd === (Host.linux().home || '/root') ? '' : 'none'; }
async function fsView(path, name) {
  const ext = (name.split('.').pop() || '').toLowerCase();
  const szR = await fsExec(`wc -c < ${shq(path)}`, '/'); const sz = +(szR.stdout || '0').trim() || 0;
  if (['png','jpg','jpeg','gif','webp','bmp','svg'].includes(ext)) {
    if (sz > 6 * 1048576) return sheet(`<h3>${esc(name)}</h3><div class="f-view">Ảnh quá lớn (${fsHuman(sz)}). Hãy “Xuất ra máy” để mở.</div>`);
    sheet(`<h3>${esc(name)}</h3><div class="f-view" id="f-imgwrap">Đang tải ảnh…</div>`);
    const b64 = await fsReadB64(path, sz);
    const mime = ext === 'jpg' ? 'jpeg' : ext === 'svg' ? 'svg+xml' : ext;
    const wrap = document.querySelector('#f-imgwrap');
    if (wrap) wrap.innerHTML = b64 ? `<img class="zoomable" src="data:image/${mime};base64,${b64}" style="max-width:100%;border-radius:10px">` : 'Không đọc được ảnh.';
    return;
  }
  const r = await fsExec(`head -c 300000 ${shq(path)}`, '/'); const txt = r.stdout || '';
  if (/\x00/.test(txt)) return sheet(`<h3>${esc(name)}</h3><div class="f-view">Tệp nhị phân · ${fsHuman(sz)}<br><br>Không xem được dạng chữ. Dùng “Xuất ra máy” để mở bằng app khác.</div>`);
  files.vt = txt;
  const more = sz > 300000 ? `\n\n…[đã cắt — tổng ${fsHuman(sz)}]` : '';
  sheet(`<h3>${esc(name)}</h3><pre class="f-view mono">${esc(txt)}${esc(more)}</pre><div class="f-vbtn"><button class="btn" data-fsvcopy="1">Sao chép nội dung</button></div>`);
}
function fsEntryMenu(name, type) {
  const path = fsJoin(files.cwd, name);
  sheet(`<h3>${esc(name)}</h3>
    ${type !== 'd' ? `<button class="opt" data-s="open"><span class="oi">${MI.eye}</span><span class="ot"><b>Mở / Xem</b></span></button>` : ''}
    <button class="opt" data-s="rename"><span class="oi">${MI.edit}</span><span class="ot"><b>Đổi tên</b></span></button>
    <button class="opt" data-s="copy"><span class="oi">${MI.copy}</span><span class="ot"><b>Sao chép</b></span></button>
    <button class="opt" data-s="cut"><span class="oi">${MI.cut}</span><span class="ot"><b>Di chuyển</b></span></button>
    <button class="opt" data-s="export"><span class="oi">${MI.export}</span><span class="ot"><b>Xuất ra máy</b><small>/sdcard/Download</small></span></button>
    <button class="opt danger" data-s="del"><span class="oi">${MI.trash}</span><span class="ot"><b>Xoá</b></span></button>`, async s => {
    if (s === 'open') fsView(path, name);
    if (s === 'rename') { const n = await uiPrompt('Đổi tên', name); if (n != null && n.trim() && n.trim() !== name) { const r = await fsExec(`mv -- ${shq(name)} ${shq(n.trim())}`); if (r.exitCode) toast('Lỗi: ' + (r.stderr || '').slice(0, 80)); filesList(); } }
    if (s === 'copy') { files.clip = { op: 'copy', path }; filesList(); toast('Đã chọn — mở thư mục đích rồi bấm “Dán vào đây”'); }
    if (s === 'cut') { files.clip = { op: 'cut', path }; filesList(); toast('Đã chọn — mở thư mục đích rồi bấm “Dán vào đây”'); }
    if (s === 'export') { const r = await fsExec(`mkdir -p /sdcard/Download && cp -r -- ${shq(path)} /sdcard/Download/`, '/'); toast(r.exitCode ? ('Lỗi (cần quyền bộ nhớ?): ' + (r.stderr || '').slice(0, 80)) : 'Đã xuất ra /sdcard/Download'); }
    if (s === 'del') { if (await uiConfirm(`Xoá “${name}”? Không thể hoàn tác.`, { ok: 'Xoá', cancel: 'Huỷ', danger: true })) { const r = await fsExec(`rm -rf -- ${shq(path)}`, '/'); if (r.exitCode) toast('Lỗi: ' + (r.stderr || '').slice(0, 80)); else toast('Đã xoá'); filesList(); } }
  });
}
async function fsPaste() {
  const c = files.clip; if (!c) return;
  const dest = fsJoin(files.cwd, fsBase(c.path));
  const r = await fsExec(`${c.op === 'cut' ? 'mv' : 'cp -r'} -- ${shq(c.path)} ${shq(dest)}`, '/');
  if (r.exitCode) toast('Lỗi: ' + (r.stderr || '').slice(0, 100)); else { files.clip = null; toast(c.op === 'cut' ? 'Đã di chuyển' : 'Đã sao chép'); }
  filesList();
}
$('#f-back').innerHTML = IC.back;
$('#f-back').onclick = () => $('#filespage').classList.remove('on');
$('#f-home').onclick = () => { files.cwd = '/root'; filesList(); };
$('#f-sort').onclick = () => { settings.fsSort = settings.fsSort === 'name' ? 'size' : 'name'; saveSettings(); filesList(); };
$('#f-tidy').onclick = () => fsTidyWork();
$('#f-sd').onclick = () => { files.cwd = '/sdcard'; filesList(); };
$('#f-mkdir').onclick = async () => { const n = await uiPrompt('Tên thư mục mới', '', { placeholder: 'thư-mục-mới' }); if (n != null && n.trim()) { const r = await fsExec(`mkdir -p -- ${shq(n.trim())}`); if (r.exitCode) toast('Lỗi: ' + (r.stderr || '').slice(0, 80)); filesList(); } };
$('#f-list').addEventListener('click', e => {
  if (e.target.closest('[data-fsup]')) { files.cwd = fsParent(files.cwd); return filesList(); }
  const mb = e.target.closest('[data-fsmenu]'); if (mb) { e.stopPropagation(); return fsEntryMenu(mb.dataset.fsmenu, mb.dataset.fstype); }
  const row = e.target.closest('[data-fsname]'); if (row) { const n = row.dataset.fsname; if (row.dataset.fstype === 'd') { files.cwd = fsJoin(files.cwd, n); filesList(); } else fsView(fsJoin(files.cwd, n), n); }
});
$('#f-path').addEventListener('click', e => { const g = e.target.closest('[data-fsgo]'); if (g) { files.cwd = g.dataset.fsgo; filesList(); } });
$('#f-sc').addEventListener('click', async e => {
  const g = e.target.closest('[data-fsgo2]');
  if (g) { const p = g.dataset.fsgo2; await fsExec(`mkdir -p ${shq(p)}`, '/'); files.cwd = p; return filesList(); }
  if (e.target.closest('#f-export')) {
    toast('Đang xuất dữ liệu…');
    try { const dir = await exportOctoData(); files.cwd = dir; filesList(); toast('Đã xuất ra ' + dir); }
    catch (err) { toast('Lỗi xuất: ' + String(err && err.message || err).slice(0, 80)); }
  }
});
$('#f-clip').addEventListener('click', e => { const b = e.target.closest('[data-fsclip]'); if (!b) return; if (b.dataset.fsclip === 'cancel') { files.clip = null; filesList(); } else fsPaste(); });
$('#sheet').addEventListener('click', e => { if (e.target.closest('[data-fsvcopy]')) copy(files.vt || ''); });

/* ───── xem nhật ký kiểm toán ───── */
const toolMeta = n => TOOL[n] || (settings.customTools || []).find(t => t.name === n) && { icon: '🧩' } || { icon: '⚙️' };
function openAudit() {
  const items = readAudit().reverse();   // mới nhất lên đầu
  $('#audit-body').innerHTML = items.length
    ? items.map(e => {
        const d = new Date(e.t), tm = isNaN(d) ? '' : d.toLocaleString('vi-VN', { hour12: false });
        return `<div class="aud ${e.ok ? '' : 'err'}"><div class="ah"><span class="ai">${(toolMeta(e.tool) || {}).icon || '⚙️'}</span><b>${esc(e.tool || '?')}</b><span class="at">${esc(tm)}</span><span class="ab">${e.ok ? '✓' : '✕'}</span></div>${e.args && e.args !== '{}' ? `<div class="aa">${esc(e.args)}</div>` : ''}${e.out ? `<div class="ao">${esc(e.out)}</div>` : ''}</div>`;
      }).join('')
    : '<div class="aud"><div class="ao">Chưa có hành động nào được ghi. Mọi lệnh/hành động của agent (bash, trình duyệt, android, tạo công cụ, tự sửa…) sẽ hiện ở đây.</div></div>';
  $('#auditpage').classList.add('on');
}
$('#a-back').onclick = () => $('#auditpage').classList.remove('on');
$('#a-clear').onclick = async () => { if (await uiConfirm('Xoá toàn bộ nhật ký kiểm toán?', {ok:'Xoá', danger:true})) { Host.del(AUDIT_FILE); openAudit(); toast('Đã xoá nhật ký'); } };
$('#a-copy').onclick = () => { const raw = (Host.tail ? Host.tail(AUDIT_FILE, 500000) : (Host.read(AUDIT_FILE) || '')) || ''; copy(raw); };

function openInspect() {
  const tmf = t => { const d = new Date(t); return isNaN(d) ? '' : d.toLocaleString('vi-VN', { hour12: false }); };
  const cfg = (Agent.apiCfg && Agent.apiCfg(settings)) || {};
  const D = inspOf(chat);
  const lim = +settings.promptLimit || 0, ci = chat && chat._ctxInfo;
  // bản 232: hiện NGƯỠNG THẬT đang dùng (bản cũ chỉ in số trong Cài đặt dù thực tế nén sớm hơn)
  // ngưỡng = ngữ cảnh model − phần dành cho câu trả lời (vd 100k − 12k ≈ 88k); kiểu mới còn nhân % người dùng chọn
  const limTxt = ci && ci.tokens ? `~${Math.round(ci.tokens / 1000)}k token — theo ${esc(ci.src || '')}; ngữ cảnh model ${Math.round((ci.nCtx || 0) / 1000)}k`
      + (ci.reserve && ci.src !== 'Giới hạn token prompt' ? ` − ~${Math.round(ci.reserve / 1000)}k dành cho câu trả lời` : '')
      + (ci.pct && ci.pct < 100 ? ` × ${ci.pct}%` : '') + ` · kiểu nén: ${ci.mode === 'claude' ? 'mới' : 'cũ (phân tầng)'}`
    : (lim > 0 ? `${Math.round(lim / 1000)}k token (~${Math.round(lim * 2.6 / 1000)}k ký tự)` : `theo ngữ cảnh model`);
  const status = `<div class="insp-stat">Model: <b>${esc(cfg.model || '?')}</b> · Ngữ cảnh máy chủ: <b>${esc(String((chat && chat.ctxServer) || cfg.ctx || 'auto'))}</b> · Tin nhắn: <b>${chat ? chat.messages.filter(m => !m.summary).length : 0}</b> (đã nén <b>${chat ? chat.messages.filter(m => m.folded).length : 0}</b>, vẫn lưu đủ)<br>Nén khi prompt vượt: <b>${limTxt}</b> · <span class="insp-note">1 token ≈ 2,6 ký tự</span><br>Cắt trước khi gửi: <b>${settings.preTrim ? 'BẬT' : 'tắt'}</b> · Tóm tắt khi nén: <b>${settings.summarize !== false ? 'BẬT' : 'tắt'}</b> · Lưu kết quả lớn: <b>${settings.offloadBig !== false ? 'BẬT' : 'tắt'}</b><br><i>Dữ liệu riêng của đoạn chat này.</i></div>`;
  const icon = k => k === 'compact' ? '🗜' : (k === 'recall' || k === 'memory') ? '🧠' : (k === 'stuck' || k === 'stuck-detect') ? '🔁' : k === 'replan' ? '🧭' : k === 'ctxdrop' ? '📉' : '💾';
  const bodyLabel = k => k === 'compact' ? 'Xem bản tóm tắt' : k === 'recall' ? 'Xem đoạn trích đã nạp' : (k === 'stuck' || k === 'stuck-detect') ? 'Xem chi tiết' : 'Xem nội dung';
  const card = e => `<div class="aud"><div class="ah"><span class="ai">${icon(e.kind)}</span><b>${esc(e.text)}</b><span class="at">${esc(tmf(e.t))}</span></div>${e.detail ? `<div class="ao">${esc(e.detail)}</div>` : ''}${e.body ? `<details class="insp-pr"><summary>${bodyLabel(e.kind)}</summary><pre>${esc(e.body)}</pre></details>` : ''}</div>`;
  const section = (list, empty, key) => {
    if (!list.length) return `<div class="aud"><div class="ao">${empty}</div></div>`;
    const all = inspAll.has(key), shown = all ? list : list.slice(0, 5);   // mặc định 5 cái mới nhất
    let h = shown.map(card).join('');
    if (list.length > 5) h += `<button class="insp-more" data-inspall="${key}">${all ? 'Thu gọn' : `Xem tất cả (${list.length})`}</button>`;
    return h;
  };
  const asStatus = () => {   // bản 232: chu kỳ đã lưu + số lượt tới kỳ kiểm tra + lịch sử các lần hỏi
    const off = settings.antiStuckMode === 'off' || settings.antiStuck === false || (chat && chat.asOff === true);
    const every = Math.max(5, Math.round(+settings.stuckCheckEvery || 20)), since = (chat && chat._asSince) || 0;
    // bản 232: KHÔNG hiện lịch sử các lần kiểm tra ở đây (kẹt hay không) — khi có kẹt, nhắc đã hiện ngay trong đoạn chat (theo yêu cầu)
    // bản 232: chọn model cho kiểm tra chống kẹt RIÊNG đoạn chat này (mặc định theo Cài đặt → theo model đang dùng)
    const ps = settings.profiles || [], sp = ps.find(p => p.id === settings.stuckProfile), cur = stuckProfile(settings, chat);
    const srcTxt = { chat: 'chọn ở trang này', settings: 'theo Cài đặt', active: 'theo model đang dùng' }[cur.src];
    const pick = `<div class="insp-pick">Model kiểm tra: <select id="insp-stuckmodel"><option value="">Mặc định (${sp ? 'Cài đặt: ' + esc(profileName(sp)) : 'model đang dùng'})</option>${ps.map(p => `<option value="${esc(p.id)}"${chat && chat.stuckProfile === p.id ? ' selected' : ''}>${esc(profileName(p))}</option>`).join('')}</select><br>Đang dùng: <b>${cur.p ? esc(profileName(cur.p)) : 'chưa có model'}</b> (${srcTxt})</div>`;
    return `<div class="aud"><div class="ao">${off ? 'Chống kẹt đang TẮT.' : `Chu kỳ kiểm tra: mỗi <b>${every}</b> lượt (đã lưu trong Cài đặt) · đã đếm <b>${since}</b> lượt, còn <b>${Math.max(0, every - since)}</b> lượt tới kỳ kiểm tra.`}${pick}</div></div>`;
  };
  const compacts = D.events.filter(e => e.kind === 'compact');
  const offloads = D.events.filter(e => e.kind === 'offload');
  const recalls = D.events.filter(e => e.kind === 'recall');
  const stucks = D.events.filter(e => e.kind === 'stuck' || e.kind === 'stuck-detect' || e.kind === 'replan' || e.kind === 'ctxdrop');
  const mems = D.events.filter(e => e.kind === 'memory');
  const prAll = inspAll.has('prompt'), prList = prAll ? D.prompts : D.prompts.slice(0, 5);
  const pr = D.prompts.length
    ? prList.map((p, i) => `<details class="insp-pr"${i === 0 ? ' open' : ''}><summary>#${D.prompts.length - i} · ${esc(tmf(p.t))} · ${p.msgs} tin · ~${Math.round(p.chars / 2.6 / 1000)}k token (~${Math.round(p.chars / 1000)}k ký tự)</summary><pre>${esc(p.text)}</pre></details>`).join('')
      + (D.prompts.length > 5 ? `<button class="insp-more" data-inspall="prompt">${prAll ? 'Thu gọn' : `Xem tất cả (${D.prompts.length})`}</button>` : '')
    : '<div class="aud"><div class="ao">Chưa có lần gọi model nào trong đoạn chat này.</div></div>';
  $('#inspect-body').innerHTML = status
    + '<div class="insp-h">🗜 Nén lịch sử (tóm tắt)</div>' + section(compacts, 'Chưa có lần nén nào. Chỉ nén khi prompt gần chạm giới hạn ngữ cảnh — đặt "Giới hạn token prompt" ở Cài đặt để nén sớm hơn.', 'compact')
    + '<div class="insp-h">🔁 Chống kẹt (phát hiện lặp)</div>' + asStatus() + section(stucks, 'Chưa phát hiện lần kẹt/lặp nào. Hệ thống chống kẹt chủ động liên tục so sánh mục tiêu mỗi lượt và băm kết quả để xem có lặp lại hay đọc lại thứ đã biết không; khi nghi kẹt sẽ ghi lại ở đây.', 'stuck')
    + '<div class="insp-h">📝 Ghi chú công việc (agent tự ghi, giữ qua nén)</div>' + (chat && chat.notes ? `<div class="aud"><div class="ao" style="white-space:pre-wrap">${esc(chat.notes)}</div></div>` : '<div class="aud"><div class="ao">Chưa có ghi chú. Agent dùng công cụ notes để ghi lại phát hiện quan trọng; ghi chú luôn được đưa vào prompt kể cả sau khi nén.</div></div>')
    + '<div class="insp-h">⏳ Lệnh chạy nền</div>' + bgListHTML()
    + `<div class="insp-h">🧠 Trí nhớ lâu dài <span class="insp-note">(tổng ${(settings.memory || []).length} ghi nhớ xuyên phiên)</span></div>` + section(mems, 'Chưa ghi/dùng ghi nhớ lâu dài nào trong phiên này. Agent tự ghi lỗi khi lệnh thất bại và có thể gọi memory_save để nhớ sở thích/sự thật/bài học — xem & xoá trong Cài đặt › Trí nhớ.', 'memory')
    + '<div class="insp-h">🧠 Tự nhớ lại tin cũ</div>' + section(recalls, 'Chưa lần nào (chỉ chạy khi đã có tin bị nén và tìm thấy tin cũ khớp từ khoá đặc trưng). Trong lúc agent làm, app tự tìm các tin cũ liên quan tới yêu cầu của bạn; ngoài ra agent còn tự gọi history_search / history_read khi thiếu thông tin.', 'recall')
    + '<div class="insp-h">💾 Lưu kết quả lớn ra file</div>' + section(offloads, 'Chưa có kết quả lớn nào được lưu ra file.', 'offload')
    + '<div class="insp-h">Prompt các lần gọi gần nhất</div>' + pr;
  setupInspToggle();
  $('#inspectpage').classList.add('on');
}
/** Trang Kiểm tra: gập/mở từng mục giống Cài đặt, nhớ trạng thái (lưu trong Cài đặt). */
function setupInspToggle() {
  const body = $('#inspect-body'), col = settings.inspCol || (settings.inspCol = {});
  [...body.querySelectorAll(':scope > .insp-h')].forEach(h => {
    const key = (h.firstChild && h.firstChild.nodeType === 3 ? h.firstChild.textContent : h.textContent).trim().slice(0, 40);
    const box = document.createElement('div'); box.className = 'insp-sec';
    let n = h.nextSibling;
    while (n && !(n.nodeType === 1 && n.classList.contains('insp-h'))) { const nx = n.nextSibling; box.appendChild(n); n = nx; }
    h.after(box);
    h.classList.add('sec-t'); h.dataset.isec = key;
    h.classList.toggle('col', !!col[key]); box.style.display = col[key] ? 'none' : '';
  });
}
$('#inspect-body').addEventListener('click', e => {
  const h = e.target.closest('[data-isec]'); if (!h) return;
  const col = settings.inspCol || (settings.inspCol = {}), k = h.dataset.isec;
  col[k] = !col[k]; if (!col[k]) delete col[k]; saveSettings();
  h.classList.toggle('col', !!col[k]); const box = h.nextElementSibling; if (box && box.classList.contains('insp-sec')) box.style.display = col[k] ? 'none' : '';
});
$('#inspect-body').addEventListener('change', e => { if (e.target.id !== 'insp-stuckmodel' || !chat) return; chat.stuckProfile = e.target.value || ''; if (!chat.stuckProfile) delete chat.stuckProfile; saveChat(chat); openInspect(); });
$('#inspect-body').addEventListener('click', e => { const s = e.target.closest('[data-bgstop]'); if (s) { BG.stop(s.dataset.bgstop); toast('Đã dừng lệnh nền'); openInspect(); } });
$('#inspect-body').addEventListener('click', e => { const b = e.target.closest('[data-inspall]'); if (!b) return; const k = b.dataset.inspall; inspAll.has(k) ? inspAll.delete(k) : inspAll.add(k); openInspect(); });
$('#btn-inspect').onclick = () => { inspAll.clear(); openInspect(); };
$('#ins-back').onclick = () => $('#inspectpage').classList.remove('on');
$('#ins-return').onclick = () => $('#inspectpage').classList.remove('on');

const pAvatar = p => `<span class="pav pv-${esc(p.provider)}">${esc((PROVIDERS[p.provider] || PROVIDERS.custom).label[0])}</span>`;
const pSub = p => `${esc((PROVIDERS[p.provider] || PROVIDERS.custom).label.replace(/ \(.*\)$/, ''))} · ${esc(p.model || (PROVIDERS[p.provider] || {}).model || '?')}`;
if ($('#btn-rz')) $('#btn-rz').onclick = () => openRzMenu();
$('#btn-model').onclick = () => {
  const ps = profiles(), ag = activeGroup(settings), ap = ag ? null : getActive(), gs = groups();
  if (!ps.length) return editProfile(null);
  const pfFold = !!settings.pickerPfFold;
  const pfRows = ps.map(p => `<button class="opt" data-s="p:${esc(p.id)}">${pAvatar(p)}<span class="ot"><b>${esc(profileName(p))}</b><small>${pSub(p)}</small></span>${ap && p.id === ap.id ? '<span class="ck">✓</span>' : ''}</button>`).join('');
  sheet(`<h3>Chọn mô hình</h3>${gs.length ? `<div class="sheet-sub">Nhóm API</div>${gs.map(g => groupQuickHTML(g, ag && ag.id === g.id)).join('')}` : ''}
    <div class="pfq${pfFold ? '' : ' open'}"><button class="pfq-h" data-keep="pf:fold" aria-expanded="${!pfFold}"><span class="sheet-sub">Mô hình đã lưu</span><span class="pfq-n">${ps.length}</span><span class="chev"></span></button><div class="pfq-l">${pfRows}</div></div>
    ${ap && ap.provider === 'anthropic' ? `<div class="sheet-sub">Phiên bản Claude cho “${esc(profileName(ap))}”</div>${CLAUDE_MODELS.map(m => `<button class="opt" data-s="${m.id}"><span class="ot"><b>${m.name}</b><small>${m.desc}</small></span>${m.id === ap.model ? '<span class="ck">✓</span>' : ''}</button>`).join('')}` : ''}
    <button class="opt" data-s="__add"><span class="oi" style="font-size:19px;font-weight:600">＋</span><span class="ot"><b>Thêm mô hình</b></span></button>
    <button class="opt" data-s="__manage"><span class="oi">${MI.gear}</span><span class="ot"><b>Quản lý mô hình</b><small>Sửa, xoá, đổi key</small></span></button>`, s => {
    if (s === '__add') return editProfile(null);
    if (s === '__manage') return openSettings('models');
    if (s.startsWith('p:')) { setActive(s.slice(2)); return toast('Đang dùng: ' + profileName(getActive())); }
    if (s.startsWith('g:')) { setActive(s.slice(2)); const g = activeGroup(settings); return toast('Đang dùng nhóm: ' + (g ? g.name : '')); }
    if (ap) { ap.model = s; saveSettings(); updateComposer(); }
  }, (k, el) => {
    if (k === 'pf:fold') { const w = el.closest('.pfq'); w.classList.toggle('open'); const o = w.classList.contains('open'); el.setAttribute('aria-expanded', o); settings.pickerPfFold = !o; saveSettings(); return; }
    const q = el.closest('.gq'); if (!q) return;
    if (k.startsWith('x:')) { q.classList.toggle('open'); el.setAttribute('aria-expanded', q.classList.contains('open')); return; }
    if (k.startsWith('t:')) {
      const [gid, pid] = k.slice(2).split('|'); if (toggleGroupMember(gid, pid) === null) return;
      const g = groups().find(x => x.id === gid); const fresh = document.createElement('div'); fresh.innerHTML = groupQuickHTML(g, q.querySelector('.ck') !== null);
      const nq = fresh.firstElementChild; nq.classList.add('open'); q.replaceWith(nq);
    }
  });
};
/** Nhóm trong bảng chọn mô hình: chạm tên để dùng nhóm, chạm ⌄ để xem nhanh và bật/tắt từng API. */
function groupQuickHTML(g, active) {
  const ms = (g.members || []).map(id => profiles().find(p => p.id === id)).filter(Boolean), off = g.disabled || {};
  const live = ms.filter(p => !off[p.id]).length;
  return `<div class="gq${active ? ' open' : ''}" data-gq="${esc(g.id)}"><div class="gq-h"><button class="opt" data-s="g:${esc(g.id)}"><span class="oi">⇄</span><span class="ot"><b>${esc(g.name || 'Nhóm API')}</b><small><span>${esc(groupModeName(g.mode))}</span> · <span class="gq-c ${live === ms.length ? 'ok' : live ? 'part' : 'none'}">${live}/${ms.length} API đang bật</span></small></span>${active ? '<span class="ck">✓</span>' : ''}</button><button class="gq-x" data-keep="x:${esc(g.id)}" aria-label="Xem API trong nhóm" aria-expanded="${active ? 'true' : 'false'}"><i class="chev"></i></button></div>
    <div class="gq-l">${ms.map((p, i) => gmRowHTML(g, p, i).replace('data-gtog="', 'data-keep="t:')).join('') || '<small>Chưa có API nào trong nhóm</small>'}</div></div>`;
}

/* ───── thêm / sửa mô hình ───── */
function editProfile(id) {
  const old = id ? profiles().find(p => p.id === id) : null;
  const p = Object.assign({ provider: 'anthropic', model: '', key: '', baseUrl: '', ctx: 0, name: '' }, old || {});
  const opts = Object.entries(PROVIDERS).map(([k, v]) => `<option value="${k}" ${k === p.provider ? 'selected' : ''}>${esc(v.label)}</option>`).join('');
  sheet(`<h3>${old ? 'Sửa mô hình' : 'Thêm mô hình'}</h3>
    <div class="pf">
      <label>Provider<select id="pf-prov">${opts}</select></label>
      <label>Mô hình<div class="pf-row"><input id="pf-model" list="pf-models" value="${esc(p.model)}" autocomplete="off"><button class="btn sm" id="pf-fetch" type="button">Lấy danh sách</button></div><datalist id="pf-models"></datalist></label>
      <label>API key<div class="pf-row"><input id="pf-key" type="password" autocomplete="off" placeholder=""><button class="btn sm" id="pf-eye" type="button">Hiện</button></div><small id="pf-keyhint"></small></label>
      <label>Base URL<input id="pf-url" value="${esc(p.baseUrl)}" autocomplete="off" autocapitalize="off"></label>
      <label>Tên hiển thị<input id="pf-name" value="${esc(p.name)}" placeholder=""></label>
      <label>Ngữ cảnh tối đa (token)<input id="pf-ctx" type="number" min="0" step="1024" value="${+p.ctx || ''}"><small>Để trống: nếu đã đặt “Giới hạn token prompt” thì theo giới hạn đó; nếu giới hạn = 0 thì theo model (bấm “Lấy danh sách” tự điền theo máy chủ báo). Máy chủ báo sai thì nhập thẳng — vd abliteration.ai: 262144.</small></label>
      <label style="margin-top:4px"><span style="display:flex;align-items:center;justify-content:space-between;gap:10px">Khi bí, cho lên web hỏi Claude/Gemini<input type="checkbox" id="pf-webask" ${p.webAsk ? 'checked' : ''}></span><small>Bật = thêm một dòng vào prompt cho phép model này, khi gặp khó, tự mở web hỏi Claude hoặc Gemini (kèm up ảnh/file). Mặc định TẮT.</small></label>
      <label style="margin-top:4px"><span style="display:flex;align-items:center;justify-content:space-between;gap:10px">Model không xem được ảnh (luôn OCR)<input type="checkbox" id="pf-novision" ${p.noVision ? 'checked' : ''}></span><small>Bật khi máy chủ không nạp được mmproj / model không có thị giác. Mọi ảnh gửi vào sẽ TỰ OCR đọc chữ đưa cho model (không gửi ảnh base64, không hỏi) để model khỏi bịa. Mặc định TẮT. Model xem được ảnh (vd nhiều model trên OpenRouter) thì để TẮT — khi bật, app KHÔNG gửi ảnh nên model sẽ báo không xem được. Để tắt mà model lỗi nhận ảnh thì app cũng tự chuyển sang OCR.</small></label>
      <pre class="pv" id="pf-out" style="display:none;margin-top:10px"></pre>
      <div class="btns" style="margin-top:14px"><button class="btn pri" id="pf-save">${old ? 'Lưu' : 'Thêm'}</button><button class="btn" id="pf-test">Kiểm tra kết nối</button>${old ? '<button class="btn ghost" id="pf-del" style="color:var(--err)">Xoá</button>' : ''}</div>
    </div>`, null);
  const f = id => document.getElementById(id);
  const CTXD = (window.Agent && Agent.CTX_DEFAULT) || {};
  const modelCtx = {};   // model id -> ngữ cảnh (lấy từ /models khi bấm "Lấy danh sách")
  // Ngữ cảnh "theo model": ưu tiên số máy chủ báo cho model đó, rồi mặc định của provider.
  const ctxFor = () => { const prov = f('pf-prov').value, m = f('pf-model').value.trim(); return modelCtx[m] || (prov === 'anthropic' ? 200000 : CTXD[prov]) || 32768; };
  const sync = () => {
    const P = PROVIDERS[f('pf-prov').value] || PROVIDERS.custom;
    f('pf-model').placeholder = P.model || 'tên mô hình';
    f('pf-url').placeholder = P.base || 'https://…/v1';
    f('pf-key').placeholder = old && old.key && old.provider === f('pf-prov').value ? 'để trống = giữ key cũ' : (P.key || 'API key');
    f('pf-keyhint').textContent = old && old.key ? 'Đã lưu: ' + maskKey(old.key) : '';
    f('pf-name').placeholder = autoName({ provider: f('pf-prov').value, model: f('pf-model').value.trim() });
    // Để trống: nếu đã đặt "Giới hạn token prompt" thì theo giới hạn đó; nếu giới hạn = 0 thì theo model.
    const lim = +settings.promptLimit || 0;
    f('pf-ctx').placeholder = lim > 0
      ? 'trống = theo giới hạn token prompt (' + lim.toLocaleString('vi-VN') + ' token)'
      : 'trống = theo model (' + ctxFor().toLocaleString('vi-VN') + ' token)';
    if (f('pf-prov').value === 'anthropic') f('pf-models').innerHTML = CLAUDE_MODELS.map(m => `<option value="${m.id}">${m.name}</option>`).join('');
  };
  sync();
  f('pf-prov').onchange = () => { f('pf-models').innerHTML = ''; sync(); };
  f('pf-model').oninput = sync;
  f('pf-eye').onclick = () => { const k = f('pf-key'); k.type = k.type === 'password' ? 'text' : 'password'; f('pf-eye').textContent = k.type === 'password' ? 'Hiện' : 'Ẩn'; if (!k.value && old && old.key && k.type === 'text') k.value = old.key; };
  const formProfile = () => ({
    id: old ? old.id : undefined, name: f('pf-name').value.trim(), provider: f('pf-prov').value, model: f('pf-model').value.trim(),
    key: f('pf-key').value.trim() || (old && old.provider === f('pf-prov').value ? old.key : '') || (old ? old.key : ''),
    baseUrl: f('pf-url').value.trim(), ctx: Math.max(0, +f('pf-ctx').value || 0),
    webAsk: !!(f('pf-webask') && f('pf-webask').checked),   // cho phép dòng prompt hỏi Claude/Gemini (mặc định tắt)
    noVision: !!(f('pf-novision') && f('pf-novision').checked),   // model không xem được ảnh → luôn OCR (mặc định tắt)
  });
  const out = t => { const o = f('pf-out'); o.style.display = 'block'; o.textContent = t; };
  f('pf-fetch').onclick = async () => {
    const c = profileCfg(formProfile(), settings); out('Đang lấy danh sách mô hình…');
    try {
      const r = c.wire === 'anthropic'
        ? await Host.http('GET', c.base + '/v1/models?limit=100', { 'x-api-key': c.key, 'anthropic-version': '2023-06-01' })
        : await Host.http('GET', c.base + '/models', c.key ? { authorization: 'Bearer ' + c.key } : {});
      if (r.status !== 200) return out('✕ ' + parseApiError(r.status, r.text));
      const list = (JSON.parse(r.text).data || JSON.parse(r.text).models || []);
      const ids = list.map(m => m.id || m.name).filter(Boolean);
      // ghi nhớ ngữ cảnh máy chủ báo cho từng model (để tự đặt theo model)
      for (const m of list) { const id = m.id || m.name; const n = +(m.context_length || m.max_context_length || m.max_context_window_tokens || m.context_window || (m.context || {}).total || (m.limits || {}).max_context_tokens || 0); if (id && n > 0) modelCtx[id] = n; }
      f('pf-models').innerHTML = ids.map(i => `<option value="${esc(i)}">`).join('');
      out(`✓ ${ids.length} mô hình — chạm ô “Mô hình” để chọn:\n` + ids.slice(0, 40).join('\n') + (ids.length > 40 ? '\n…' : ''));
      if (!f('pf-model').value && ids.length === 1) f('pf-model').value = ids[0];
      // tự điền ngữ cảnh theo model nếu người dùng chưa nhập VÀ không đặt giới hạn token prompt (giới hạn = 0)
      if ((+f('pf-ctx').value || 0) === 0 && (+settings.promptLimit || 0) === 0 && modelCtx[f('pf-model').value.trim()]) f('pf-ctx').value = modelCtx[f('pf-model').value.trim()];
      sync();
    } catch (e) { out('✕ ' + e.message); }
  };
  f('pf-test').onclick = async () => {
    const c = profileCfg(formProfile(), settings); out('Đang kiểm tra…');
    try {
      const msgs = [{ role: 'user', content: [{ type: 'text', text: 'Trả lời đúng một từ: OK' }] }];
      const r = await (c.wire === 'anthropic' ? streamAnthropic : streamOpenAI)(Object.assign({}, c, { maxTokens: freeCap(c) }), 'Test', msgs, [], () => {}, {});   // bản cũ 20 token → model suy luận trả về rỗng
      const said = r.blocks.filter(b => b.type === 'text').map(b => b.text).join(' ').trim();
      out('✓ Kết nối được — mô hình trả lời: ' + (said ? said.slice(0, 80) : '(' + emptyReason(r) + ')') + (r.dropped && r.dropped.length ? ' · máy chủ không nhận tham số ' + r.dropped.join(', ') + ' nên app đã tự bỏ' : ''));
    } catch (e) { out('✕ ' + e.message.slice(0, 400)); }
  };
  f('pf-save').onclick = () => {
    const np = formProfile();
    if (np.provider === 'custom' && !np.baseUrl) return out('✕ Provider tuỳ chỉnh cần Base URL');
    if (!np.model) np.model = (PROVIDERS[np.provider] || {}).model || '';
    if (!np.model) return out('✕ Nhập tên mô hình');
    const saved = upsertProfile(np, !old);
    closeSheet(); toast((old ? 'Đã lưu: ' : 'Đã thêm và đang dùng: ') + profileName(saved));
    if ($('#settings').classList.contains('on')) renderSettings(); else render();
  };
  if (f('pf-del')) f('pf-del').onclick = async () => {
    if (!await uiConfirm(`Xoá mô hình “${profileName(old)}”?`, {ok:'Xoá', danger:true})) return;
    deleteProfile(old.id); closeSheet(); toast('Đã xoá'); if ($('#settings').classList.contains('on')) renderSettings(); else render();
  };
}
$('#btn-plus').onclick = () => sheet(`
  <button class="opt" data-s="cam"><span class="oi">${MI.cam}</span><span class="ot"><b>Chụp ảnh</b><small>Chụp rồi đính vào tin nhắn</small></span></button>
  <button class="opt" data-s="img"><span class="oi">${MI.img}</span><span class="ot"><b>Ảnh</b><small>Chọn ảnh từ máy (model xem được)</small></span></button>
  <button class="opt" data-s="file"><span class="oi">${MI.file}</span><span class="ot"><b>Tệp</b><small>Đính tệp — lưu vào /root/uploads cho agent dùng</small></span></button>
  <button class="opt" data-s="browser"><span class="oi">${MI.globe}</span><span class="ot"><b>Mở trình duyệt</b><small>Ngăn trình duyệt mà Octopus điều khiển được</small></span></button>
  <button class="opt" data-s="page"><span class="oi">${MI.page}</span><span class="ot"><b>Hỏi về trang đang mở</b><small>Đưa trang hiện tại vào tin nhắn</small></span></button>
  <button class="opt" data-s="bang"><span class="oi">${MI.cmd}</span><span class="ot"><b>Chạy lệnh trực tiếp</b><small>Gõ <code>!lệnh</code> — chạy ngay trong Linux, không qua AI</small></span></button>
  <button class="opt" data-s="term"><span class="oi">${MI.term}</span><span class="ot"><b>Mở Terminal</b><small>Terminal Linux tích hợp</small></span></button>`, s => {
  if (s === 'cam') $('#pick-cam').click();
  if (s === 'img') $('#pick-img').click();
  if (s === 'file') $('#pick-any').click();
  if (s === 'browser') { setBrowserHidden(false); Host.call('browser', 'half'); }
  if (s === 'page') { const b = JSON.parse(Host.call('browserState') || '{}'); if (!b.url || b.url === 'about:blank') return toast('Trình duyệt chưa mở trang nào'); window.__prefill(`Về trang đang mở (${b.title} — ${b.url}): `); }
  if (s === 'bang') window.__prefill('!');
  if (s === 'term') openTerminal();
});

/* ───── đính kèm ảnh / tệp vào tin nhắn (pendingAtt khai báo sớm, gần updateComposer) ───── */
function renderAtt() {
  const el = $('#att'); if (!el) return;
  el.style.display = pendingAtt.length ? 'flex' : 'none';
  el.innerHTML = pendingAtt.map((a, i) => a.kind === 'image'
    ? `<div class="att-i"><img src="${a.url}"><button class="att-x" data-attx="${i}" aria-label="Bỏ">×</button></div>`
    : `<div class="att-i att-f"><span class="att-ic">${MI.file}</span><span class="att-n">${esc(a.name)}${a.ok === false ? ' ⚠' : ''}</span><button class="att-x" data-attx="${i}" aria-label="Bỏ">×</button></div>`).join('');
  updateComposer();
}
$('#att').addEventListener('click', e => { const b = e.target.closest('[data-attx]'); if (b) { pendingAtt.splice(+b.dataset.attx, 1); renderAtt(); } });
// Nén/thu nhỏ ảnh trước khi gửi model (giảm mạnh dung lượng base64 → ít "token" & nhẹ mạng). Giữ đủ nét để đọc chữ.
function compressImage(dataUrl, maxDim, quality) {
  return new Promise(resolve => {
    const img = new Image();
    img.onload = () => {
      let w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
      const scale = Math.min(1, (maxDim || 1400) / Math.max(w, h));
      w = Math.max(1, Math.round(w * scale)); h = Math.max(1, Math.round(h * scale));
      try {
        const c = document.createElement('canvas'); c.width = w; c.height = h;
        c.getContext('2d').drawImage(img, 0, 0, w, h);
        resolve(c.toDataURL('image/jpeg', quality || 0.72));
      } catch (e) { resolve(dataUrl); }
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}
function pickFiles(list) {
  for (const f of Array.from(list || [])) {
    const isImg = /^image\//.test(f.type) || /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(f.name || '');
    const rd = new FileReader();
    rd.onload = async () => {
      const res = String(rd.result || ''); const b64 = res.slice(res.indexOf(',') + 1);
      const safe = ((f.name || (isImg ? 'image.jpg' : 'file'))).replace(/[^\w.\-]+/g, '_');
      const path = '/root/uploads/' + safe;
      // Luôn lưu BẢN GỐC ra /root/uploads — để agent xử lý/OCR nét (kể cả khi model không xem được ảnh)
      let ok = false; try { const r = await Host.exec(`mkdir -p /root/uploads && base64 -d > ${shq(path)}`, [], { stdin: b64, timeoutSec: 90 }); ok = !r.exitCode; } catch (e) { }
      if (isImg) {
        // Gửi cho model bản ĐÃ NÉN (nhỏ hơn nhiều) thay vì bản gốc
        let small = res; try { small = await compressImage(res, 1400, 0.72); } catch (e) { }
        const sB64 = small.slice(small.indexOf(',') + 1);
        const kb = Math.round(sB64.length * 3 / 4 / 1024);
        pendingAtt.push({ kind: 'image', name: f.name || safe, mime: 'image/jpeg', data: sB64, url: small, path: ok ? path : null });
        renderAtt();
        if (chat && chat._noImg) toast('Model này không xem được ảnh — đã lưu vào /root/uploads để agent xử lý.');
        else toast(`Ảnh đã nén còn ~${kb}KB để gửi`);
      } else {
        pendingAtt.push({ kind: 'file', name: f.name || safe, path: ok ? path : null, ok });
        renderAtt(); toast(ok ? 'Đã đính tệp → ' + path : 'Lưu tệp lỗi');
      }
    };
    rd.readAsDataURL(f);
  }
}
['pick-cam', 'pick-img', 'pick-any'].forEach(id => { const el = $('#' + id); if (el) el.addEventListener('change', e => { pickFiles(e.target.files); e.target.value = ''; }); });
/* ✕ (hoặc Quay lại, hoặc bấm 🌐 để ẩn) → đoạn chat này dùng trình duyệt ngầm; bấm 🌐 để hiện lại */
function setBrowserHidden(h) { if (!chat) return; chat.browserHidden = h; if (!h) $('#btn-browser').classList.remove('bg'); saveChat(chat); }
window.__browserUser = m => { setBrowserHidden(m === 'hidden'); toast('Đã ẩn trình duyệt — Octopus vẫn dùng ngầm trong đoạn chat này. Bấm 🌐 để xem lại.'); };
window.__dl = d => {
  if (d.status === 'done') toast(`📥 Đã tải xuống ${d.name} → ${d.linux_path || d.path}`);
  else if (d.status === 'error') toast(`Tải xuống lỗi: ${d.name} — ${d.error || ''}`);
  else if (!d.received) toast(`Đang tải ${d.name}…`);
};
window.__browserBg = () => $('#btn-browser').classList.add('bg');
$('#btn-browser').onclick = () => {
  if (!Host.native) return toast('Trình duyệt tích hợp chỉ có trong app');
  let mode = 'hidden'; try { mode = JSON.parse(Host.call('browserState') || '{}').mode || 'hidden'; } catch (e) {}
  setBrowserHidden(mode !== 'hidden');
  Host.call('browser', mode === 'hidden' ? 'half' : 'hidden');
};
window.__browserMode = m => { $('#btn-browser').classList.toggle('on', m !== 'hidden'); if (m !== 'hidden') $('#btn-browser').classList.remove('bg'); };
$('#title-btn').onclick = async () => { if (chat && chat.messages.length) { const n = await uiPrompt('Tên đoạn chat', chat.title); if (n != null && n.trim()) { chat.title = n.trim(); saveChat(chat); render(); } } };

/* ───── cài đặt ───── */
function openSettings(focus) { if (focus) { window.__secCol = window.__secCol || {}; window.__secCol['sec-' + focus] = false; } renderSettings(); $('#settings').classList.add('on'); if (focus) setTimeout(() => { const el = document.getElementById('sec-' + focus); if (el) el.scrollIntoView({ block: 'start' }); }, 250); }
$('#set-back').onclick = () => { $('#settings').classList.remove('on'); render(); };
function syncSettingDeps() {
  // ẩn các mục cài đặt không dùng tới với lựa chọn hiện tại
  const show = (id, on) => { const el = document.getElementById(id); if (el) el.style.display = on ? '' : 'none'; };
  const sum = settings.summarize !== false;
  const tier = settings.compactMode === 'tier';
  show('row-cmode', sum);
  show('row-cpct', sum && !tier);     // chỉ kiểu nén mới
  show('row-cchunk', sum && tier);    // chỉ kiểu nén cũ
  show('row-sumto', sum);
  const as = (settings.antiStuckMode || 'llm') !== 'off' && settings.antiStuck !== false;
  show('row-stuckevery', as);
  show('row-stuckmodel', as);
}
const SEC_IC = { 'sec-groups': '🔀', 'sec-models': '🤖', 'sec-linux': '💻', 'sec-root': '🔑', 'sec-perm': '🔒', 'sec-me': '👤', 'sec-ui': '🎨', 'sec-tools': '🧩', 'sec-skills': '📘', 'sec-patches': '🛠️', 'sec-audit': '📋', 'sec-compact': '📦', 'sec-sched': '⏰', 'sec-phone': '📱', 'sec-sub': '👥', 'sec-bak': '💾', 'sec-adv': '⚙️' };
function polishSettings() {
  // giao diện Cài đặt: biểu tượng nhóm, ô chọn xuống dòng riêng, mô tả gọn 2 dòng (chạm để xem đủ)
  const body = document.getElementById('set-body'); if (!body) return;
  body.querySelectorAll('.sec').forEach(sec => { if (sec.id && SEC_IC[sec.id]) sec.dataset.ic = SEC_IC[sec.id]; });
  body.querySelectorAll('.row').forEach(row => {
    if (row.classList.contains('col') || row.classList.contains('grp-row')) return;
    if ([...row.children].some(c => c.tagName === 'SELECT' || (c.tagName === 'INPUT' && /^(text|password)$/.test(c.type)))) row.classList.add('stk');
    const sm = row.querySelector(':scope > .rl > small');
    if (!sm || sm.id || sm.querySelector('*') || (sm.textContent || '').trim().length < 95) return;
    sm.classList.add('clamp');
    const b = document.createElement('button'); b.type = 'button'; b.className = 'rmore'; b.textContent = 'Xem thêm';
    b.onclick = e => { e.stopPropagation(); const o = sm.classList.toggle('open'); b.textContent = o ? 'Thu gọn' : 'Xem thêm'; };
    sm.after(b);
  });
}
function renderSettings() {
  const lx = Host.linux();
  $('#set-body').innerHTML = `
  <div class="sec" id="sec-lang" data-noi18n>🌐 Ngôn ngữ · Language</div>
  <div class="grp">
    <div class="row col" id="s-lang-row"><div class="rl">Ngôn ngữ giao diện<small>Theo ngôn ngữ của Android. Đổi ở đây là áp dụng ngay, không cần mở lại app. Nội dung chat và câu trả lời của model không bị dịch.</small></div><select id="s-lang" data-noi18n>${uiLangOptions()}</select></div>
  </div>

  <div class="sec" id="sec-groups">Nhóm API</div>
  <div class="grp" id="grp-list">${groups().length ? groups().map(groupHTML).join('') : '<div class="row"><div class="rl">Chưa có nhóm nào<small>Gộp nhiều API vào một nhóm: dùng API kế khi API đang dùng lỗi hoặc hết lượt, hoặc xoay vòng API mỗi lần gọi.</small></div></div>'}</div>
  <div class="btns" style="margin-top:10px"><button class="btn" id="grp-add">＋ Tạo nhóm API</button></div>
  <div class="sec" id="sec-models">Mô hình AI đã lưu</div>
  <div class="grp" id="pf-list">${profiles().length ? profiles().map(p => {
    const on = getActive() && getActive().id === p.id;
    return `<div class="row prof${on ? ' on' : ''}" data-pid="${esc(p.id)}">${pAvatar(p)}<div class="rl"><b>${esc(profileName(p))}</b>${on ? ' <span class="pon">Đang dùng</span>' : ''}<small>${pSub(p)}${p.key ? ' · 🔑 ' + esc(maskKey(p.key)) : ''}${p.baseUrl ? ' · ' + esc(p.baseUrl.replace(/^https?:\/\//, '').slice(0, 32)) : ''}${+p.ctx ? ' · ' + (+p.ctx).toLocaleString('vi-VN') + ' token' : ''}</small></div>
      <button class="ib sm" data-pedit="${esc(p.id)}" aria-label="Sửa">✎</button><button class="ib sm" data-pdel="${esc(p.id)}" aria-label="Xoá">🗑</button></div>`;
  }).join('') : '<div class="row"><div class="rl">Chưa có mô hình nào<small>Thêm Claude, OpenAI, Gemini, DeepSeek, OpenRouter, Ollama hoặc máy chủ riêng (llama.cpp/Kaggle)…</small></div></div>'}</div>
  <div class="btns" style="margin-top:10px"><button class="btn pri" id="pf-add">＋ Thêm mô hình</button></div>
  <p style="color:var(--muted);font-size:12.5px;margin:8px 2px 0">Chạm một mô hình để dùng. Mỗi mô hình có key, Base URL và ngữ cảnh riêng — có thể lưu nhiều key của cùng một provider.</p>


  <div class="sec" id="sec-sub">Agent con</div>
  <div class="grp">
    <div class="row"><div class="rl">Mô hình cho agent con<small>Chọn một nhóm API để các agent con tự chia nhau: mỗi lần gọi, agent con dùng API chưa có agent nào (kể cả agent chính) đang dùng, không có thì dùng API ít agent dùng nhất</small></div><select id="s-submodel"><option value="">Giống agent chính</option>${(settings.groups || []).map(x => `<option value="${esc(x.id)}"${settings.subModel === x.id ? ' selected' : ''}>⇄ ${esc(x.name || 'Nhóm API')}</option>`).join('')}${(settings.profiles || []).map(p => `<option value="${esc(p.id)}"${settings.subModel === p.id ? ' selected' : ''}>${esc(profileName(p))}</option>`).join('')}</select></div>
    <div class="row"><div class="rl">Số agent con chạy song song<small>Số việc phụ chạy cùng lúc; việc thêm sẽ xếp hàng chờ (1–20, mặc định 5)</small></div><input type="number" id="s-subpar" min="1" max="20" value="${+settings.subParallel || 5}"></div>
    <div class="row"><div class="rl">Không giới hạn số bước của agent con<small>Agent con chạy tới khi tự xong việc — bấm ■ hoặc Dừng để dừng bất cứ lúc nào</small></div><div class="sw ${settings.subUnlimited ? 'on' : ''}" id="s-subunlim"></div></div>
    <div class="row sub" id="row-substeps" style="${settings.subUnlimited ? 'display:none' : ''}"><div class="rl">Số bước tối đa của agent con<small>Giới hạn bước cho mỗi việc phụ giao qua spawn_agent (mặc định 50). Agent có thể đặt riêng thấp hơn khi gọi</small></div><input type="number" id="s-substeps" min="1" max="200" value="${+settings.subAgentSteps || 50}"></div>
  </div>

  <div class="sec" id="sec-linux">Linux tích hợp — terminal của agent</div>
  <div class="grp">
    <div class="row"><div class="rl">Trạng thái<small>${lx.installed ? `Alpine Linux ${esc(lx.release)} · ${esc(lx.arch)} · ${esc((lx.shell || '').replace('/bin/', ''))}` : (lx.proot === false ? 'APK thiếu proot cho máy này (' + esc(lx.abi) + ')' : 'Chưa cài')}</small></div><i class="dot ${lx.installed ? 'ok' : 'bad'}"></i></div>
    <div class="row col">${linuxInstallHTML(true)}</div>
    <div class="row"><div class="rl">Truy cập bộ nhớ máy<small>${lx.storage ? 'Đã cho phép — bộ nhớ máy nằm ở /sdcard' : 'Cho agent đọc/ghi Download, Ảnh… tại /sdcard'}</small></div>${lx.storage ? '<span class="okc">✓</span>' : '<button class="btn" id="lx-storage">Cho phép</button>'}</div>
    <div class="row"><div class="rl">Terminal<small>Gõ lệnh trực tiếp, cài gói bằng <code>apk add</code></small></div><button class="btn" id="lx-term">Mở</button></div>
    <div class="row col"><div class="rl">Chạy thử</div><div class="btns"><button class="btn" id="lx-test">Chạy lệnh thử</button></div><pre class="term" id="lx-out" style="display:none"></pre></div>
    ${lx.installed ? '<div class="row"><div class="rl">Xoá môi trường Linux<small>Xoá mọi gói và file trong Linux</small></div><button class="btn" id="lx-reset" style="color:var(--err)">Xoá</button></div>' : ''}
  </div>

  <div class="sec" id="sec-root">Quyền root</div>
  ${(() => { const rs = Host.rootStatus(); return `<div class="grp">
    <div class="row"><div class="rl">Trạng thái<small>${rs.rooted ? `Máy đã root${rs.manager ? ' · ' + esc(rs.manager) : ''}${rs.su ? ' · ' + esc(rs.su) : ''}` : 'Không phát hiện root (không có su)'}</small></div><i class="dot ${rs.granted ? 'ok' : 'bad'}"></i></div>
    <div class="row col"><div class="rl">${rs.granted ? 'Octopus đã có quyền root' : 'Cấp quyền root cho Octopus'}<small>${rs.granted ? esc((rs.info || '').split('\n')[0]) : 'Trình quản lý root (Magisk / KernelSU / APatch) sẽ hỏi bạn cho phép. Agent dùng công cụ android_shell (root) để truy cập /system, /data, dữ liệu app khác.'}</small></div>
      <div class="btns"><button class="btn ${rs.granted ? '' : 'pri'}" id="rt-req">${rs.granted ? 'Kiểm tra lại' : 'Kiểm tra & xin quyền root'}</button>${rs.granted ? '<button class="btn ghost" id="rt-revoke">Thu hồi</button>' : ''}</div>
      <pre class="term" id="rt-out" style="display:none"></pre></div>
    <div class="row"><div class="rl">Chạy lệnh root không cần hỏi<small>Nguy hiểm — agent có thể sửa hệ thống mà không xác nhận</small></div><div class="sw ${settings.rootAuto ? 'on' : ''}" id="s-rootauto"></div></div>
  </div>`; })()}

  <div class="sec" id="sec-perm">Quyền</div>
  <div class="grp">
    <div class="row"><div class="rl">Hỏi trước khi chạy lệnh / sửa file<small>Tắt = agent tự chạy mọi lệnh (giống “auto-accept”)</small></div><div class="sw ${settings.permission !== 'auto' ? 'on' : ''}" id="s-perm"></div></div>
  </div>

  <div class="sec" id="sec-me">Cá nhân hoá</div>
  <div class="grp">
    <div class="row col"><div class="rl">Tên của bạn</div><input type="text" id="s-name" value="${esc(settings.name)}" placeholder="để Octopus chào bạn"></div>
    <div class="row col"><div class="rl">Hướng dẫn tuỳ chỉnh<small>Octopus luôn làm theo trong mọi đoạn chat</small></div><textarea id="s-instr" rows="4">${esc(settings.instructions)}</textarea></div>
  </div>

  <div class="sec" id="sec-ui">Giao diện &amp; giọng nói</div>
  <div class="grp">
    <div class="row"><div class="rl">Chủ đề</div><div class="seg" id="s-theme">${[['auto', 'Tự động'], ['light', 'Sáng'], ['dark', 'Tối']].map(([k, l]) => `<button data-v="${k}" class="${settings.theme === k ? 'on' : ''}">${l}</button>`).join('')}</div></div>
    <div class="row"><div class="rl">Giữ màn hình luôn sáng<small>Màn hình không tự tắt khi đang mở Octopus</small></div><div class="sw ${settings.keepScreen !== false ? 'on' : ''}" id="s-screen"></div></div>
    <div class="row" id="s-overlay"><div class="rl">Cửa sổ nổi khi điều khiển máy<small>Khi Octopus mở/điều khiển app khác, tự hiện cửa sổ nổi: tiến trình + nút Mở/Dừng + vài tin nhắn mới. Kéo 🐙 để di chuyển, chạm 🐙 để thu nhỏ dần (đầy đủ → chỉ nút → chỉ tiến trình), kéo ⤢ để đổi cỡ (số tin hiện theo kích thước)</small></div><span class="rst" id="s-overlay-st"></span></div>
    <div class="row"><div class="rl">Luôn hiện bong bóng nổi<small>Giữ bong bóng Octopus trên màn hình kể cả khi KHÔNG chạy phiên (lúc bạn thoát ra ngoài). Chạm nút Mở trên bong bóng để quay lại app chat/chọn phiên. Khi chụp màn hình, bong bóng tự ẩn để không dính vào ảnh.</small></div><div class="sw ${settings.bubbleAlways ? 'on' : ''}" id="s-bubble"></div></div>
    <div class="row"><div class="rl">Chế độ giọng nói<small>Nói xong tự gửi, đọc to câu trả lời</small></div><div class="sw ${settings.voice ? 'on' : ''}" id="s-voice"></div></div>
    <div class="row"><div class="rl">Hiện phần suy luận<small>Hiện dòng “Đã suy luận” trong câu trả lời khi mô hình có gửi phần suy nghĩ, chạm để xem. Chỉ ẩn/hiện, không đổi việc mô hình có suy luận hay không — mức suy luận chọn ở nút 💭 trong khung nhắn tin</small></div><div class="sw ${settings.showReasoning !== false ? 'on' : ''}" id="s-showrz"></div></div>
  </div>

  <div class="sec" id="sec-tools">Công cụ tự tạo</div>
  <div class="grp" id="ct-list">${(settings.customTools || []).length ? settings.customTools.map(t => `<div class="row"><span class="pav pv-custom">🧩</span><div class="rl"><b>${esc(t.name)}</b><small>${esc(t.description || '')}${(t.params || []).length ? ' · ' + esc(t.params.map(p => p.name).join(', ')) : ''}</small></div><button class="ib sm" data-ctdel="${esc(t.name)}" aria-label="Xoá">🗑</button></div>`).join('') : '<div class="row"><div class="rl">Chưa có công cụ tự tạo<small>Octopus tự tạo công cụ mới (chạy script Linux) khi cần làm lặp lại một việc — bạn có thể nhờ: “tạo công cụ xem thời tiết theo thành phố”.</small></div></div>'}</div>

  <div class="sec" id="sec-skills">Kỹ năng (nạp theo lúc cần)</div>
  <div class="grp">
    <div class="row"><div class="rl">Kỹ năng đã lưu<small>Mỗi kỹ năng là một gói HƯỚNG DẪN cho một loại việc. Danh mục (tên + khi nào dùng) hiện ở đầu prompt; agent gọi use_skill để nạp hướng dẫn đầy đủ khi gặp việc hợp — không tốn ngữ cảnh lúc không dùng</small></div></div>
    <div id="skill-list">${skillListHTML()}</div>
    <div id="skill-form" style="display:none"></div>
    <button class="btn pri" id="skill-add" style="margin-top:6px">+ Thêm kỹ năng</button>
  </div>

  ${(settings.patches || []).length ? `<div class="sec" id="sec-patches">Bản vá tự sửa (Octopus tự viết)</div>
  <div class="grp" id="pt-list">
    <div class="row"><div class="rl">Tắt tất cả bản vá<small>Dùng khi một bản vá làm app chạy sai — tắt để khôi phục</small></div><div class="sw ${!settings.patchesOff ? 'on' : ''}" id="s-patchoff"></div></div>
    ${settings.patches.map(p => `<div class="row"><span class="pav pv-custom">🛠</span><div class="rl"><b>${esc(p.name)}</b><small>JavaScript tự chạy khi mở app</small></div><button class="ib sm" data-ptdel="${esc(p.name)}" aria-label="Xoá">🗑</button></div>`).join('')}
  </div>` : ''}

  <div class="sec" id="sec-audit">Nhật ký kiểm toán</div>
  <div class="grp">
    <div class="row" id="s-audit-open"><div class="rl">Xem nhật ký<small>Ghi lại mọi lệnh/hành động của agent để xem lại</small></div><span class="rgo">›</span></div>
    <div class="row"><div class="rl">Tạm dừng ghi nhật ký<small>Không ghi hành động mới (vẫn giữ nhật ký cũ)</small></div><div class="sw ${settings.auditOff ? 'on' : ''}" id="s-auditoff"></div></div>
  </div>

  <div class="sec" id="sec-compact">Nén &amp; ngữ cảnh</div>
  <div class="grp">
    <div class="row"><div class="rl">Tóm tắt khi nén lịch sử<small>Khi hội thoại quá dài, model tự tóm tắt các lượt cũ (theo tầng: nhiều tóm tắt nhỏ gộp dần thành tóm tắt lớn), tập trung vào việc đã làm + lệnh đã dùng — đỡ "quên"</small></div><div class="sw ${settings.summarize !== false ? 'on' : ''}" id="s-summarize"></div></div>
    <div class="row sub" id="row-cmode"><div class="rl">Kiểu nén ngữ cảnh<small>Mới (mặc định): giống cách Claude xử lý khi ngữ cảnh sắp đầy — dọn kết quả công cụ cũ trước, vẫn đầy thì viết MỘT bản tóm tắt có cấu trúc cho phần cũ, giữ nguyên các tin gần nhất; lần sau gộp bản cũ vào bản mới. Cũ: nén phân tầng theo từng cụm tin</small></div><select id="s-cmode" style="padding:8px 10px;border-radius:10px"><option value="claude" ${(settings.compactMode || 'claude') === 'claude' ? 'selected' : ''}>Mới — giống Claude</option><option value="tier" ${settings.compactMode === 'tier' ? 'selected' : ''}>Cũ — phân tầng</option></select></div>
    <div class="row sub sub2" id="row-cpct"><div class="rl">Nén khi đầy (% giới hạn)<small>Chỉ cho kiểu nén mới: nén khi prompt chạm bao nhiêu % ngưỡng thật (ngưỡng = ngữ cảnh model trừ phần dành cho câu trả lời). 100 = sát ngưỡng</small></div><input type="number" id="s-cpct" min="50" max="100" step="5" value="${+settings.compactPct || 100}"></div>
    <div class="row sub sub2" id="row-cchunk"><div class="rl">Số tin gộp mỗi lần nén<small>Mỗi lần nén sẽ tóm tắt khoảng bao nhiêu tin cũ thành một ghi chú (mặc định 10)</small></div><input type="number" id="s-cchunk" min="2" max="100" value="${+settings.compactChunk || 10}"></div>
    <div class="row sub" id="row-sumto"><div class="rl">Thời gian chờ tóm tắt (phút)<small>Model chạy máy có thể tóm tắt chậm. Mặc định 10 phút. Nếu quá giờ mà vẫn chưa xong thì bỏ, và nén bằng cách CHỈ lưu lệnh (không lưu kết quả) — tin gốc vẫn còn để đọc lại</small></div><input type="number" id="s-sumto" min="1" max="60" value="${+settings.sumTimeout || 10}"></div>
    <div class="row"><div class="rl">Tự nhớ lại tin cũ liên quan<small>Tin đã nén KHÔNG bị xoá. Ngay cả khi agent đang làm (sau mỗi lần nén và vài bước một lần), app tìm trong phần đã nén các tin khớp yêu cầu mới nhất của bạn và việc agent đang làm (theo tên, đường dẫn, số, IP…), rồi đưa vài đoạn trích ngắn có số # cho agent. Agent cũng tự gọi history_search / history_read (tìm cả các đoạn chat trước) khi thiếu thông tin</small></div><div class="sw ${settings.autoRecall !== false ? 'on' : ''}" id="s-recall"></div></div>
    <div class="row"><div class="rl">Giới hạn token prompt<small>Ép prompt (system + hội thoại) không vượt số token này: vượt là tự tóm tắt lượt cũ để giữ dưới mức. 0 = tự động theo ngữ cảnh máy chủ</small></div><input type="number" id="s-promptlimit" min="0" max="2000000" step="1000" value="${+settings.promptLimit || 0}"></div>
    <div class="row"><div class="rl">Số tin mới nhất giữ nguyên<small>Số tin gần nhất TỐI THIỂU luôn giữ nguyên (không nén), mặc định 100. Đây là mức tối thiểu, không cố định: còn chỗ trong ngưỡng token thì app vẫn đưa thêm tin cũ hơn (vd đặt 150 mà còn chỗ thì có thể gửi 200 tin trở lên). Chỉ khi chừng đó tin không vừa ngưỡng mới giữ ít hơn, và Kiểm tra sẽ ghi rõ</small></div><input type="number" id="s-ckeep" min="2" max="5000" step="10" value="${+settings.compactKeep || 100}"></div>
    <div class="row"><div class="rl">Lưu kết quả lớn ra file<small>Kết quả công cụ quá dài (>8000 ký tự) tự lưu ra file, chỉ giữ phần đầu + đường dẫn trong ngữ cảnh (model dùng read_file đọc đầy đủ khi cần)</small></div><div class="sw ${settings.offloadBig !== false ? 'on' : ''}" id="s-offload"></div></div>
    <div class="row"><div class="rl">Cắt gọt lịch sử trước khi gửi<small>TẮT (khuyên dùng): gửi đủ lịch sử, chỉ cắt khi máy chủ báo tràn token rồi gửi lại. BẬT: cắt sẵn theo ước lượng ngay từ lần đầu (ít round-trip hơn với máy chủ ngữ cảnh nhỏ)</small></div><div class="sw ${settings.preTrim === true ? 'on' : ''}" id="s-pretrim"></div></div>
  </div>

  <div class="sec" id="sec-sched">Hẹn giờ &amp; lặp</div>
  <div class="grp">
    <div class="row"><div class="rl">Việc hẹn giờ<small>Tới giờ, Octopus chạy yêu cầu: lịch tạo ở đây chạy trong một phiên mới; lịch agent tạo bằng công cụ schedule chạy ngay trong đoạn chat đã tạo nó. App đang mở thì chạy đúng giờ. App đóng hẳn thì Android hiện thông báo đúng giờ, chạm vào để chạy (lặp tối thiểu 15 phút khi app đóng; một số máy tiết kiệm pin có thể báo trễ vài phút)</small></div></div>
    <div id="sched-list">${schedListHTML()}</div>
    <div id="sched-form" style="display:none"></div>
    <button class="btn pri" id="sched-add" style="margin-top:6px">+ Thêm việc hẹn giờ</button>
  </div>

  <div class="sec" id="sec-phone">Điều khiển điện thoại (không cần root)</div>
  <div class="grp">
    <div class="row"><div class="rl">Điều khiển bằng Trợ năng<small>Khi BẬT, agent có công cụ đọc màn hình và chạm/vuốt/gõ/bấm phím để điều khiển cả máy — không cần root. Phải bật thêm dịch vụ “Octopus” trong Cài đặt Trợ năng của hệ thống.</small></div><div class="sw ${settings.a11yControl ? 'on' : ''}" id="s-a11y"></div></div>
    <div class="row sub" id="row-a11yopen" style="${settings.a11yControl ? '' : 'display:none'}"><div class="rl">Dịch vụ Trợ năng hệ thống<small id="a11y-st">Kiểm tra…</small></div><button class="btn" id="s-a11yopen">Mở Cài đặt</button></div>
    <div class="row sub" id="row-screencap" style="${settings.a11yControl ? '' : 'display:none'}"><div class="rl">Chụp màn hình (phụ trợ)<small>TÍNH NĂNG PHỤ TRỢ cho Điều khiển bằng Trợ năng: cho agent chụp màn hình (MediaProjection) để model CÓ THỊ GIÁC “nhìn” giao diện. KHÔNG bắt buộc — Trợ năng một mình đã điều khiển được. Cấp quyền một lần ở hộp của hệ thống.</small></div><div class="sw ${settings.a11yControl && settings.screenCap ? 'on' : ''}" id="s-screencap"></div></div>
  </div>

  <div class="sec" id="sec-bak">Sao lưu &amp; khôi phục</div>
  <div class="grp">
    <div class="row"><div class="rl">Sao lưu toàn bộ<small>Ghi mọi cài đặt, mô hình và API key, nhóm API, agent con, kỹ năng, trí nhớ, việc hẹn giờ, công cụ tự tạo, nhóm chat và mọi đoạn chat ra một tệp trong Download/Octopus. Không gồm Linux tích hợp</small></div><button class="btn pri" id="bak-save">Sao lưu</button></div>
    <div class="row sub"><div class="rl">Mật khẩu (tuỳ chọn)<small>Đặt mật khẩu thì tệp được mã hoá. Quên mật khẩu thì không khôi phục được</small></div><input type="password" id="bak-pw" autocomplete="new-password" placeholder="Để trống nếu không cần" style="max-width:150px"></div>
    <div class="row"><div class="rl">Khôi phục<small>Chọn tệp sao lưu từ máy này hoặc máy khác. Bạn chọn thay thế toàn bộ hoặc gộp vào dữ liệu hiện có</small></div><button class="btn" id="bak-restore">Khôi phục</button><input type="file" id="bak-file" style="display:none"></div>
    <p class="bak-warn">⚠ Tệp sao lưu có API key của bạn. Hãy giữ kín, đừng gửi cho người khác hay đăng lên mạng.</p>
  </div>

  <div class="sec" id="sec-adv">Nâng cao</div>
  <div class="grp">
    <div class="row"><div class="rl">Không giới hạn số bước<small>Agent chạy tới khi tự xong việc — bấm ■ để dừng bất cứ lúc nào</small></div><div class="sw ${settings.unlimitedSteps ? 'on' : ''}" id="s-unlim"></div></div>
    <div class="row sub" id="row-steps" style="${settings.unlimitedSteps ? 'display:none' : ''}"><div class="rl">Số bước tối đa mỗi lượt</div><input type="number" id="s-steps" min="1" value="${settings.maxSteps}"></div>
    <div class="row"><div class="rl">Cho agent sửa mã nguồn app (nâng cao)<small>Khi BẬT, agent có công cụ tự đọc/sửa/thêm/xoá mã nguồn của chính app (app.js, agent.js, native.js, css, html) rồi nạp lại để áp dụng — thêm tính năng, sửa prompt, mô tả tool, thêm nút… theo lời bạn. Rủi ro: sửa sai có thể hỏng giao diện (app tự khôi phục bản gốc nếu không khởi động được; hoặc dùng "Khôi phục mã nguồn gốc")</small></div><div class="sw ${settings.selfEdit ? 'on' : ''}" id="s-selfedit"></div></div>
    <div class="row sub" id="row-srcreset" style="${settings.selfEdit ? '' : 'display:none'}"><div class="rl">Khôi phục mã nguồn gốc<small>Bỏ mọi chỉnh sửa, về bản đi kèm APK</small></div><button class="btn" id="s-srcreset" style="color:var(--err)">Khôi phục</button></div>
    <div class="row"><div class="rl">max_tokens</div><input type="number" id="s-maxtok" value="${settings.maxTokens}"></div>
    <div class="row"><div class="rl">Không giới hạn thời gian<small>Lệnh chạy bao lâu cũng được — chỉ dừng khi bạn bấm ■ (vẫn có trần 24 giờ để không kẹt mãi)</small></div><div class="sw ${settings.noTimeLimit ? 'on' : ''}" id="s-notime"></div></div>
    <div class="row sub" id="row-cmdto" style="${settings.noTimeLimit ? 'display:none' : ''}"><div class="rl">Thời gian chờ lệnh (giây)<small>Mặc định cho bash/android khi agent không tự đặt; quá hạn sẽ tự huỷ để tránh treo (5–3600)</small></div><input type="number" id="s-cmdto" min="5" max="3600" value="${settings.cmdTimeout || 120}"></div>
    <div class="row"><div class="rl">Luôn hỏi lại trước khi dừng<small>Khi tưởng đã xong, agent tự kiểm tra lại "nhiệm vụ thực sự hoàn thành chưa" — chưa thì làm tiếp. Tắt để dừng ngay khi model nghĩ là xong</small></div><div class="sw ${settings.verifyAlways !== false ? 'on' : ''}" id="s-verify"></div></div>
    <div class="row sub" id="row-vrounds" style="${settings.verifyAlways === false ? 'display:none' : ''}"><div class="rl">Số lần hỏi lại mỗi lượt<small>Tối đa bao nhiêu lần tự kiểm tra trong một lượt (1–5)</small></div><input type="number" id="s-vrounds" min="1" max="5" value="${settings.verifyRounds || 1}"></div>
    <div class="row"><div class="rl">Cơ chế chống kẹt<small>Hỏi model: khi phát hiện DẤU HIỆU kẹt thì hỏi model tự kiểm tra ngay; nếu đúng là lặp/sai hướng thì chèn một tin nhắc như bạn gửi để nó đổi hướng. KHÔNG BAO GIỜ tự dừng agent. Tắt: không dùng gì</small></div><select id="s-antistuckmode" style="padding:8px 10px;border-radius:10px"><option value="llm" ${(settings.antiStuckMode || 'llm') !== 'off' ? 'selected' : ''}>Hỏi model (không tự dừng)</option><option value="off" ${settings.antiStuckMode === 'off' ? 'selected' : ''}>Tắt</option></select></div>
    <div class="row sub" id="row-stuckevery"><div class="rl">Chu kỳ kiểm tra kẹt (lượt)<small>Ngoài lúc có dấu hiệu kẹt, cứ sau bấy nhiêu lượt lại hỏi model tự kiểm tra ĐỊNH KỲ một lần. Khi có kiểm tra (kể cả do phát hiện kẹt) thì đếm lại từ đầu. Mặc định 20</small></div><input type="number" id="s-stuckevery" min="5" max="200" value="${+settings.stuckCheckEvery || 20}"></div>
    <div class="row sub" id="row-stuckmodel"><div class="rl">Model kiểm tra chống kẹt<small>Model dùng để hỏi "có đang lặp/sai hướng không". Mặc định theo model đang dùng. Mỗi đoạn chat có thể chọn riêng ở trang Kiểm tra (mục Chống kẹt)</small></div><select id="s-stuckmodel"><option value="">Theo model đang dùng</option>${(settings.profiles || []).map(p => `<option value="${esc(p.id)}"${settings.stuckProfile === p.id ? ' selected' : ''}>${esc(profileName(p))}</option>`).join('')}</select></div>
    <div class="row"><div class="rl">Báo khi ngữ cảnh tụt (%)<small>Tụt sâu hơn mức này so với đỉnh trong phiên thì báo "có thể mất lịch sử" (và là một trong các điều kiện hỏi xác nhận khi agent lập lại kế hoạch). Mặc định 60%</small></div><input type="number" id="s-ctxdrop" min="20" max="95" value="${+settings.ctxDropPct || 60}"></div>
    <div class="row"><div class="rl">Ngôn ngữ prompt hệ thống<small>Hướng dẫn gửi cho model viết bằng tiếng Việt hay tiếng Anh. Model nhỏ thường theo tiếng Việt tốt hơn nếu bạn chủ yếu dùng tiếng Việt</small></div><select id="s-promptlang" style="padding:8px 10px;border-radius:10px"><option value="en" ${settings.promptLang !== 'vi' ? 'selected' : ''}>English</option><option value="vi" ${settings.promptLang === 'vi' ? 'selected' : ''}>Tiếng Việt</option></select></div>
    <div class="row"><div class="rl">Prompt thu gọn (cho model nhỏ)<small>Rút ngắn hướng dẫn hệ thống, ít mệnh lệnh tuyệt đối hơn — model nhỏ/ngữ cảnh hẹp đỡ loạn. Tắt = bản đầy đủ chi tiết</small></div><div class="sw ${settings.leanPrompt === true ? 'on' : ''}" id="s-leanprompt"></div></div>
    <div class="row"><div class="rl">Trí nhớ xuyên phiên<small>Agent nhớ sở thích của bạn, sự thật và bài học/lỗi GIỮA các phiên — tự ghi lỗi khi lệnh thất bại, tự nạp lại khi liên quan (càng dùng càng khôn). Tắt để không ghi và không dùng</small></div><div class="sw ${settings.memoryOff !== true ? 'on' : ''}" id="s-memory"></div></div>
    <div class="row sub"><div class="rl">Ghi nhớ đã lưu<small>${(settings.memory || []).length} mục xuyên phiên</small></div><div style="display:flex;gap:8px"><button class="btn" id="s-mem-view">Xem</button><button class="btn" id="s-mem-clear" style="color:var(--err)">Xoá hết</button></div></div>
    <div id="mem-list" style="display:none;margin:0 2px"></div>
    <div class="row"><div class="rl">Xoá toàn bộ đoạn chat</div><button class="btn" id="s-wipe" style="color:var(--err)">Xoá</button></div>
  </div>
  <p style="color:var(--muted);font-size:12.5px;margin:18px 2px">Octopus ${esc(Host.info().version || '')} · API key chỉ lưu trong bộ nhớ riêng của app và chỉ gửi tới provider bạn chọn. Lấy cảm hứng từ Octopus SI-OS.</p>`;

  const persistForm = () => {
    settings.name = $('#s-name').value.trim(); settings.instructions = $('#s-instr').value;
    settings.maxSteps = +$('#s-steps').value || 60; settings.maxTokens = +$('#s-maxtok').value || 8192;
    if ($('#s-substeps')) settings.subAgentSteps = Math.max(1, Math.min(+$('#s-substeps').value || 50, 200));
    if ($('#s-subpar')) { settings.subParallel = Math.max(1, Math.min(Math.round(+$('#s-subpar').value) || 5, 20)); SUBS.pump(); }
    if ($('#s-cmdto')) settings.cmdTimeout = Math.max(5, Math.min(+$('#s-cmdto').value || 120, 3600));
    if ($('#s-vrounds')) settings.verifyRounds = Math.max(1, Math.min(+$('#s-vrounds').value || 1, 5));
    if ($('#s-promptlimit')) settings.promptLimit = Math.max(0, Math.min(+$('#s-promptlimit').value || 0, 2000000));
    if ($('#s-cchunk')) settings.compactChunk = Math.max(2, Math.min(+$('#s-cchunk').value || 10, 100));
    if ($('#s-cpct')) settings.compactPct = Math.max(50, Math.min(+$('#s-cpct').value || 100, 100));
    if ($('#s-ckeep')) settings.compactKeep = Math.max(2, Math.min(+$('#s-ckeep').value || 100, 5000));
    if ($('#s-sumto')) settings.sumTimeout = Math.max(1, Math.min(+$('#s-sumto').value || 10, 60));
    saveSettings(); updateComposer();
  };
  $('#pf-add').onclick = () => editProfile(null);
  $('#ct-list').onclick = async e => {
    const d = e.target.closest('[data-ctdel]'); if (!d) return;
    const n = d.dataset.ctdel;
    if (!await uiConfirm(`Xoá công cụ tự tạo “${n}”?`, {ok:'Xoá', danger:true})) return;
    settings.customTools = (settings.customTools || []).filter(t => t.name !== n);
    saveSettings(); renderSettings(); toast('Đã xoá công cụ ' + n);
  };
  if ($('#s-notime')) $('#s-notime').onclick = e => {
    const on = e.currentTarget.classList.toggle('on');
    settings.noTimeLimit = on; saveSettings();
    const r = $('#row-cmdto'); if (r) r.style.display = on ? 'none' : '';
    toast(on ? 'Không giới hạn thời gian lệnh — bấm ■ để dừng' : 'Đã đặt lại thời gian chờ lệnh');
  };
  if ($('#s-verify')) $('#s-verify').onclick = e => {
    const on = e.currentTarget.classList.toggle('on');
    settings.verifyAlways = on; saveSettings();
    const r = $('#row-vrounds'); if (r) r.style.display = on ? '' : 'none';
    toast(on ? 'Agent sẽ tự kiểm tra lại trước khi dừng' : 'Đã tắt tự kiểm tra — dừng ngay khi model nghĩ là xong');
  };
  if ($('#s-antistuckmode')) $('#s-antistuckmode').onchange = e => {
    settings.antiStuckMode = e.target.value; settings.antiStuck = e.target.value !== 'off'; saveSettings(); syncSettingDeps();
    toast(e.target.value === 'off' ? 'Chống kẹt: TẮT' : e.target.value === 'llm' ? 'Chống kẹt: Mới (hỏi model)' : e.target.value === 'both' ? 'Chống kẹt: Cả hai' : 'Chống kẹt: Cũ (chủ động)');
  };
  if ($('#s-ctxdrop')) $('#s-ctxdrop').onchange = e => { settings.ctxDropPct = Math.min(95, Math.max(20, +e.target.value || 60)); e.target.value = settings.ctxDropPct; saveSettings(); };
  if ($('#s-stuckmodel')) $('#s-stuckmodel').onchange = e => { settings.stuckProfile = e.target.value || ''; saveSettings(); };
  if ($('#s-submodel')) $('#s-submodel').onchange = e => { settings.subModel = e.target.value || ''; saveSettings(); };
  if ($('#bak-save')) $('#bak-save').onclick = () => doBackup();
  if ($('#bak-restore')) $('#bak-restore').onclick = () => { if (bakBusy()) return toast('Đang có agent, việc phụ hoặc lệnh nền chạy — dừng hết rồi khôi phục'); $('#bak-file').click(); };
  if ($('#bak-file')) $('#bak-file').onchange = e => { const f = e.target.files && e.target.files[0]; e.target.value = ''; doRestoreFile(f); };
  if ($('#s-stuckevery')) $('#s-stuckevery').onchange = e => { settings.stuckCheckEvery = Math.min(200, Math.max(5, Math.round(+e.target.value || 20))); e.target.value = settings.stuckCheckEvery; saveSettings(); };
  syncSettingDeps();
  if ($('#s-cmode')) $('#s-cmode').onchange = e => {
    settings.compactMode = e.target.value === 'tier' ? 'tier' : 'claude'; saveSettings(); syncSettingDeps();
    toast(settings.compactMode === 'tier' ? 'Kiểu nén: cũ (phân tầng)' : 'Kiểu nén: mới (giống Claude)');
  };
  if ($('#s-promptlang')) $('#s-promptlang').onchange = e => {
    settings.promptLang = e.target.value === 'vi' ? 'vi' : 'en'; saveSettings();
    toast(settings.promptLang === 'vi' ? 'Prompt hệ thống: Tiếng Việt' : 'Prompt hệ thống: English');
  };
  if ($('#s-leanprompt')) $('#s-leanprompt').onclick = e => {
    settings.leanPrompt = e.currentTarget.classList.toggle('on'); saveSettings();
    toast(settings.leanPrompt ? 'Prompt thu gọn: BẬT' : 'Prompt đầy đủ');
  };
  if ($('#s-memory')) $('#s-memory').onclick = e => {
    settings.memoryOff = !e.currentTarget.classList.toggle('on'); saveSettings();
    toast(settings.memoryOff ? 'Trí nhớ xuyên phiên: TẮT' : 'Trí nhớ xuyên phiên: BẬT');
  };
  const memKind = { pref: '⭐ sở thích', fact: '📌 sự thật', success: '✅ cách hiệu quả', error: '⚠️ bài học/lỗi', note: '📝 ghi chú' };
  const renderMemList = () => {
    const el = $('#mem-list'); if (!el) return;
    const list = settings.memory || [];
    el.innerHTML = list.length
      ? list.map(m => `<div class="aud"><div class="ah"><span class="ai">🧠</span><b>${esc((memKind[m.kind] || m.kind))}</b><button class="insp-more" data-memdel="${esc(m.id)}" style="margin-left:auto;color:var(--err)">Xoá</button></div><div class="ao">${esc(m.text)}${m.tags && m.tags.length ? ' · <i>' + esc(m.tags.join(', ')) + '</i>' : ''}</div></div>`).join('')
      : '<div class="aud"><div class="ao">Chưa có ghi nhớ nào.</div></div>';
  };
  if ($('#s-mem-view')) $('#s-mem-view').onclick = () => { const el = $('#mem-list'); const show = el.style.display === 'none'; el.style.display = show ? '' : 'none'; if (show) renderMemList(); };
  if ($('#mem-list')) $('#mem-list').onclick = e => { const b = e.target.closest('[data-memdel]'); if (!b) return; settings.memory = (settings.memory || []).filter(m => m.id !== b.dataset.memdel); saveSettings(); renderMemList(); };
  if ($('#s-mem-clear')) $('#s-mem-clear').onclick = async () => { if (!(settings.memory || []).length) return toast('Chưa có ghi nhớ nào'); if (await uiConfirm('Xoá TẤT CẢ ghi nhớ xuyên phiên? Không khôi phục được.', {ok:'Xoá hết', danger:true})) { settings.memory = []; saveSettings(); renderMemList(); renderSettings(); toast('Đã xoá toàn bộ trí nhớ'); } };
  if ($('#s-selfedit')) $('#s-selfedit').onclick = async e => {
    const el = e.currentTarget;
    const on = !el.classList.contains('on');
    if (on && !await uiConfirm('Cho agent TOÀN QUYỀN sửa mã nguồn của chính app? Agent sẽ có thể thêm/sửa/xoá tính năng, prompt, công cụ… Sửa sai có thể làm hỏng giao diện (app sẽ tự khôi phục bản gốc nếu không khởi động được).', { ok: 'Bật', danger: true })) return;
    el.classList.toggle('on', on); settings.selfEdit = on; saveSettings();
    const r = $('#row-srcreset'); if (r) r.style.display = on ? '' : 'none';
    toast(on ? 'Đã bật: agent có thể sửa mã nguồn app' : 'Đã tắt sửa mã nguồn');
  };
  if ($('#s-srcreset')) $('#s-srcreset').onclick = async () => { if (await uiConfirm('Khôi phục mã nguồn app về bản gốc (bỏ mọi chỉnh sửa)? App sẽ nạp lại.', { ok: 'Khôi phục', danger: true })) { try { Host.uiReset(); } catch (e) {} } };
  // Điều khiển điện thoại — Trợ năng
  const a11ySt = () => { const el = $('#a11y-st'); if (!el) return; const on = !!(Host.a11y && Host.a11y.on()); el.textContent = on ? '✓ Dịch vụ đang BẬT — agent điều khiển được' : '⚠ Chưa bật dịch vụ Octopus trong Cài đặt Trợ năng'; el.style.color = on ? 'var(--ok, #3a3)' : 'var(--err)'; };
  if ($('#s-a11y')) $('#s-a11y').onclick = async e => {
    const el = e.currentTarget, on = !el.classList.contains('on');
    if (on && !await uiConfirm('Bật điều khiển điện thoại bằng Trợ năng? Agent sẽ đọc được màn hình và chạm/vuốt/gõ thay bạn (không cần root). Bạn còn phải bật dịch vụ “Octopus” trong Cài đặt Trợ năng của hệ thống.', { ok: 'Bật', danger: true })) return;
    el.classList.toggle('on', on); settings.a11yControl = on;
    // Chụp màn hình là mục CON — chỉ hiện khi Trợ năng bật; tắt Trợ năng thì tắt luôn chụp màn hình
    const ro = $('#row-a11yopen'); if (ro) ro.style.display = on ? '' : 'none';
    const rc = $('#row-screencap'); if (rc) rc.style.display = on ? '' : 'none';
    if (!on && settings.screenCap) { settings.screenCap = false; try { Host.capRevoke(); } catch (err) {} const sc = $('#s-screencap'); if (sc) sc.classList.remove('on'); }
    saveSettings();
    if (on) a11ySt();   // KHÔNG tự mở Cài đặt Trợ năng — người dùng tự bấm nút khi cần
    toast(on ? 'Đã bật. Khi cần, bấm “Mở Cài đặt” để bật dịch vụ Trợ năng.' : 'Đã tắt điều khiển bằng Trợ năng (kèm chụp màn hình)');
  };
  if ($('#s-a11yopen')) { $('#s-a11yopen').onclick = () => { try { Host.a11y.open(); } catch (e) {} }; a11ySt(); }
  // Điều khiển điện thoại — Chụp màn hình (MediaProjection)
  if ($('#s-screencap')) $('#s-screencap').onclick = async e => {
    const el = e.currentTarget, on = !el.classList.contains('on');
    if (on && !settings.a11yControl) return toast('Hãy bật “Điều khiển bằng Trợ năng” trước — chụp màn hình là tính năng phụ trợ');
    if (!on) { el.classList.remove('on'); settings.screenCap = false; saveSettings(); try { Host.capRevoke(); } catch (err) {} return toast('Đã tắt chụp màn hình'); }
    // KHÔNG tự xin quyền — chỉ bật cờ; quyền sẽ xin khi người dùng tự bấm “Cấp quyền chụp”, hoặc khi agent cần lúc làm việc
    el.classList.add('on'); settings.screenCap = true; saveSettings(); toast('Đã bật. Quyền chụp sẽ xin khi cần (hoặc bấm “Cấp quyền chụp”).');
  };
  if ($('#skill-add')) $('#skill-add').onclick = () => { _skillEdit = null; const f = $('#skill-form'); f.style.display = ''; f.innerHTML = skillFormHTML(); wireSkillForm(); };
  if ($('#skill-list')) $('#skill-list').onclick = e => {
    const ed = e.target.closest('[data-skilledit]'), dl = e.target.closest('[data-skilldel]');
    const refresh = () => { const el = $('#skill-list'); if (el) el.innerHTML = skillListHTML(); };
    if (ed) { const s = (settings.skills || []).find(x => x.id === ed.dataset.skilledit); if (s) { _skillEdit = s.id; const f = $('#skill-form'); f.style.display = ''; f.innerHTML = skillFormHTML(s); wireSkillForm(); } }
    else if (dl) {   // bản 232: hỏi trước khi xoá
      const s = (settings.skills || []).find(x => x.id === dl.dataset.skilldel);
      uiConfirm(`Xoá kỹ năng${s && s.name ? ' ' + s.name : ''}? Không hoàn tác được.`, { ok: 'Tiếp tục', cancel: 'Hủy', danger: true }).then(ok => {
        if (!ok) return;
        settings.skills = (settings.skills || []).filter(x => x.id !== dl.dataset.skilldel); saveSettings(); refresh(); toast('Đã xoá kỹ năng');
      });
    }
  };
  if ($('#sched-add')) $('#sched-add').onclick = () => { _schedEdit = null; const f = $('#sched-form'); f.style.display = ''; f.innerHTML = schedFormHTML(); wireSchedForm(); };
  if ($('#sched-list')) $('#sched-list').onclick = e => {
    const tg = e.target.closest('[data-schedtoggle]'), ed = e.target.closest('[data-schededit]'), dl = e.target.closest('[data-scheddel]');
    const refresh = () => { const el = $('#sched-list'); if (el) el.innerHTML = schedListHTML(); };
    if (tg) { const s = (settings.schedules || []).find(x => x.id === tg.dataset.schedtoggle); if (s) { s.enabled = !s.enabled; if (s.enabled && s.kind === 'interval') s.lastRun = Date.now(); saveSettings(); refresh(); toast(s.enabled ? 'Đã bật' : 'Đã tắt'); } }
    else if (ed) { const s = (settings.schedules || []).find(x => x.id === ed.dataset.schededit); if (s) { _schedEdit = s.id; const f = $('#sched-form'); f.style.display = ''; f.innerHTML = schedFormHTML(s); wireSchedForm(); } }
    else if (dl) { settings.schedules = (settings.schedules || []).filter(x => x.id !== dl.dataset.scheddel); saveSettings(); schedSyncNative(); refresh(); toast('Đã xoá'); }
  };
  if ($('#s-pretrim')) $('#s-pretrim').onclick = e => {
    settings.preTrim = e.currentTarget.classList.toggle('on'); saveSettings();
    toast(settings.preTrim ? 'Sẽ cắt gọt lịch sử trước khi gửi' : 'Gửi đủ lịch sử, chỉ cắt khi máy chủ báo tràn');
  };
  if ($('#s-recall')) $('#s-recall').onclick = e => {
    settings.autoRecall = e.currentTarget.classList.toggle('on'); saveSettings();
    toast(settings.autoRecall ? 'Tự nhớ lại tin cũ liên quan: BẬT' : 'Tự nhớ lại: TẮT (agent vẫn tự tìm được khi cần)');
  };
  if ($('#s-summarize')) $('#s-summarize').onclick = e => {
    settings.summarize = e.currentTarget.classList.toggle('on'); saveSettings(); syncSettingDeps();
    toast(settings.summarize ? 'Sẽ tóm tắt lịch sử khi nén' : 'Tắt tóm tắt — chỉ cắt bỏ lượt cũ');
  };
  if ($('#s-offload')) $('#s-offload').onclick = e => {
    settings.offloadBig = e.currentTarget.classList.toggle('on'); saveSettings();
    toast(settings.offloadBig ? 'Kết quả lớn sẽ lưu ra file' : 'Tắt lưu kết quả lớn ra file');
  };
  $('#s-audit-open').onclick = () => openAudit();
  $('#s-auditoff').onclick = e => { e.currentTarget.classList.toggle('on'); settings.auditOff = e.currentTarget.classList.contains('on'); saveSettings(); toast(settings.auditOff ? 'Đã tạm dừng ghi nhật ký' : 'Đã bật ghi nhật ký'); };
  if ($('#pt-list')) $('#pt-list').onclick = async e => {
    if (e.target.closest('#s-patchoff')) { const el = e.target.closest('#s-patchoff'); el.classList.toggle('on'); settings.patchesOff = !el.classList.contains('on'); saveSettings(); toast(settings.patchesOff ? 'Đã tắt tất cả bản vá (mở lại app để áp dụng)' : 'Đã bật lại bản vá'); return; }
    const d = e.target.closest('[data-ptdel]'); if (!d) return;
    const n = d.dataset.ptdel;
    if (!await uiConfirm(`Xoá bản vá “${n}”?`, {ok:'Xoá', danger:true})) return;
    settings.patches = (settings.patches || []).filter(p => p.name !== n);
    saveSettings(); renderSettings(); toast('Đã xoá bản vá ' + n);
  };
  $('#grp-add').onclick = () => { if (profiles().length < 2) return toast('Cần ít nhất 2 mô hình đã lưu để tạo nhóm'); editGroup(null); };
  $('#grp-list').onclick = async e => {
    const ed = e.target.closest('[data-gedit]'), dl = e.target.closest('[data-gdel]'), en = e.target.closest('[data-gtog]'), fd = e.target.closest('[data-gfold]'), row = e.target.closest('[data-gid]');
    if (fd) { const g = groups().find(x => x.id === fd.dataset.gfold); if (g) { g.fold = !groupFolded(g); saveSettings(); const el = fd.closest('.grp-row'); el.classList.toggle('fold', g.fold); fd.setAttribute('aria-expanded', g.fold ? 'false' : 'true'); fd.setAttribute('aria-label', g.fold ? 'Mở nhóm' : 'Thu gọn nhóm'); } return; }
    if (!en && e.target.closest('.gmem')) return;
    if (en) { const [gid, pid] = en.dataset.gtog.split('|'); if (toggleGroupMember(gid, pid) !== null) renderSettings(); return; }
    if (ed) { editGroup(ed.dataset.gedit); return; }
    if (dl) { const g = groups().find(x => x.id === dl.dataset.gdel); if (g && await uiConfirm(`Xoá nhóm “${g.name}”? Các mô hình trong nhóm vẫn được giữ.`, { ok: 'Xoá', danger: true })) { deleteGroup(g.id); renderSettings(); toast('Đã xoá nhóm'); } return; }
    if (row) { setActive(row.dataset.gid); renderSettings(); toast('Đang dùng nhóm: ' + (activeGroup(settings) || {}).name); }
  };
  $('#pf-list').onclick = async e => {
    const ed = e.target.closest('[data-pedit]'), dl = e.target.closest('[data-pdel]'), row = e.target.closest('[data-pid]');
    if (ed) return editProfile(ed.dataset.pedit);
    if (dl) { const p = profiles().find(x => x.id === dl.dataset.pdel); if (p && await uiConfirm(`Xoá mô hình “${profileName(p)}”?`, {ok:'Xoá', danger:true})) { deleteProfile(p.id); renderSettings(); toast('Đã xoá'); } return; }
    if (row) { setActive(row.dataset.pid); renderSettings(); toast('Đang dùng: ' + profileName(getActive())); }
  };
  $$('#set-body [data-url]').forEach(b => b.onclick = () => Host.call('openExternal', b.dataset.url));
  bindLinuxInstall($('#set-body'));
  if ($('#lx-storage')) $('#lx-storage').onclick = () => Host.call('requestStorage');
  $('#lx-term').onclick = () => openTerminal();
  if ($('#lx-reset')) $('#lx-reset').onclick = async () => { if (await uiConfirm('Xoá toàn bộ môi trường Linux (gói đã cài, file trong /root)?', {ok:'Xoá', danger:true})) { Host.call('linuxReset'); toast('Đang xoá…'); } };
  $('#lx-test').onclick = async () => {
    const out = $('#lx-out'); out.style.display = 'block'; out.textContent = 'Đang chạy…';
    try {
      const r = await Host.exec('echo "✓ Linux tích hợp hoạt động"; . /etc/os-release; echo "$PRETTY_NAME · $(uname -m) · user $(id -un)"; echo "shell: $OCTO_SH"; for p in python3 node git curl; do command -v $p >/dev/null && echo "  $p: có" || echo "  $p: chưa cài (apk add $p)"; done; [ -d /sdcard/Download ] && echo "/sdcard: có" || echo "/sdcard: chưa gắn"', [], { timeoutSec: 30 });
      out.textContent = (r.stdout || '') + (r.stderr ? '\n' + r.stderr : '') + (r.exitCode ? `\n[exit ${r.exitCode}]` : '');
    } catch (e) { out.textContent = '✕ ' + e.message; }
  };
  $('#s-perm').onclick = e => { e.currentTarget.classList.toggle('on'); settings.permission = e.currentTarget.classList.contains('on') ? 'ask' : 'auto'; saveSettings(); syncAutoBtn(); };
  $('#s-unlim').onclick = e => {
    const on = e.currentTarget.classList.toggle('on');
    settings.unlimitedSteps = on; saveSettings();
    $('#row-steps').style.display = on ? 'none' : '';
    toast(on ? 'Không giới hạn số bước — bấm ■ để dừng' : 'Tối đa ' + settings.maxSteps + ' bước mỗi lượt');
  };
  if ($('#s-subunlim')) $('#s-subunlim').onclick = e => {
    const on = e.currentTarget.classList.toggle('on');
    settings.subUnlimited = on; saveSettings();
    $('#row-substeps').style.display = on ? 'none' : '';
    toast(on ? 'Agent con không giới hạn số bước — bấm ■ để dừng' : 'Agent con tối đa ' + (+settings.subAgentSteps || 50) + ' bước');
  };
  $('#s-screen').onclick = e => { e.currentTarget.classList.toggle('on'); settings.keepScreen = e.currentTarget.classList.contains('on'); saveSettings(); Host.call('keepScreen', settings.keepScreen); };
  if ($('#s-overlay-st')) { const on = !!Host.call('canOverlay'); const st = $('#s-overlay-st'); st.textContent = on ? 'Đã bật' : 'Cấp quyền'; st.classList.toggle('ok', on); }
  $('#s-overlay').onclick = () => { if (Host.call('canOverlay')) { Host.call('overlay', true, 'Xem thử cửa sổ nổi — chạm để mở lại'); setTimeout(() => Host.call('overlay', false, ''), 2500); toast('Cửa sổ nổi đã bật'); } else { Host.call('requestOverlay'); toast('Bật “Hiển thị trên ứng dụng khác” cho Octopus'); } };
  if ($('#s-bubble')) $('#s-bubble').onclick = e => {
    const el = e.currentTarget, on = !el.classList.contains('on');
    if (on && !Host.call('canOverlay')) { Host.call('requestOverlay'); return toast('Bật “Hiển thị trên ứng dụng khác” cho Octopus rồi bật lại công tắc này'); }
    el.classList.toggle('on', on); settings.bubbleAlways = on; saveSettings();
    try { syncOverlay(); } catch (err) {}
    if (on) {
      // hiện thử ngay để người dùng thấy bong bóng hoạt động (foreground tạm hiện 3s)
      try { Host.call('overlay', true, 'Octopus — luôn hiện. Thoát app để dùng.'); } catch (err) {}
      setTimeout(() => { try { if (!document.hidden) Host.call('overlay', false, ''); } catch (err) {} }, 3000);
      toast('Đã bật. Thoát ra màn hình chính sẽ thấy bong bóng (kể cả khi rảnh).');
    } else { try { Host.call('overlay', false, ''); } catch (err) {} toast('Đã tắt luôn-hiện bong bóng'); }
  };
  $('#s-rootauto').onclick = async e => {
    const el = e.currentTarget;   // GIỮ tham chiếu TRƯỚC await — sau await thì e.currentTarget đã null → trước đây toggle ném lỗi, không bật được
    const on = !el.classList.contains('on');
    if (on && !await uiConfirm('Cho agent chạy lệnh ROOT mà không hỏi? Agent có thể sửa hoặc xoá dữ liệu hệ thống.', {ok:'Cho phép', danger:true})) return;
    el.classList.toggle('on', on); settings.rootAuto = on; saveSettings();
  };
  $('#rt-req').onclick = async () => {
    const out = $('#rt-out'); out.style.display = 'block'; out.textContent = 'Đang chờ trình quản lý root… (hãy bấm Cho phép / Grant)';
    const r = await Host.rootRequest();
    out.textContent = r.ok ? '✓ Đã có quyền root\n' + (r.output || '') : '✕ ' + (r.error || 'thất bại') + (r.output ? '\n' + r.output : '');
    toast(r.ok ? '✓ Đã cấp quyền root' : '✕ Chưa có quyền root');
    setTimeout(renderSettings, r.ok ? 1500 : 4000);
  };
  if ($('#rt-revoke')) $('#rt-revoke').onclick = () => { Host.call('rootRevoke'); toast('Đã thu hồi quyền root trong Octopus'); renderSettings(); };
  if ($('#s-showrz')) $('#s-showrz').onclick = e => { settings.showReasoning = e.currentTarget.classList.toggle('on'); saveSettings(); };
  $('#s-voice').onclick = e => { e.currentTarget.classList.toggle('on'); settings.voice = e.currentTarget.classList.contains('on'); saveSettings(); };
  $$('#s-theme button').forEach(b => b.onclick = () => { settings.theme = b.dataset.v; saveSettings(); applyTheme(); renderSettings(); });
  { const sl = $('#s-lang'); if (sl) sl.onchange = () => { settings.uiLang = sl.value || 'auto'; saveSettings(); try { if (window.I18N) I18N.apply(settings.uiLang); } catch (e) {} renderSettings(); toast('Đã đổi ngôn ngữ giao diện'); }; }
  ['#s-name', '#s-instr', '#s-steps', '#s-substeps', '#s-subpar', '#s-maxtok', '#s-cmdto', '#s-vrounds', '#s-promptlimit', '#s-cchunk', '#s-ckeep', '#s-sumto', '#s-cpct'].forEach(s => { const el = $(s); if (el) el.addEventListener('change', persistForm); });
  $('#s-wipe').onclick = async () => { if (!await uiConfirm('Xoá toàn bộ đoạn chat?', {ok:'Xoá hết', danger:true})) return; for (const x of index) Host.del(`chats/${x.id}.json`); index = []; Host.write('chats.json', '[]'); chat = newChat(); toast('Đã xoá'); };
  setupSecToggle();
}
// Gập/mở từng mục Cài đặt cho đỡ rối. Mặc định chỉ mở "Mô hình AI"; nhớ trạng thái.
function setupSecToggle() {
  window.__secCol = window.__secCol || {};
  polishSettings();
  const secs = $$('#set-body .sec');
  if (!window.__secInit) { window.__secInit = true; secs.forEach(s => { const k = s.id || s.textContent; if (!(k in window.__secCol)) window.__secCol[k] = (s.id !== 'sec-models' && s.id !== 'sec-lang' && s.id !== 'sec-groups'); }); }
  secs.forEach(sec => {
    const key = sec.id || sec.textContent;
    if (sec.id && settings.secCol && typeof settings.secCol[sec.id] === 'boolean') window.__secCol[key] = settings.secCol[sec.id];
    sec.classList.add('sec-t');
    const group = []; let n = sec.nextElementSibling;
    while (n && !n.classList.contains('sec')) { group.push(n); n = n.nextElementSibling; }
    const apply = () => { const c = !!window.__secCol[key]; sec.classList.toggle('col', c); group.forEach(g => g.style.display = c ? 'none' : ''); };
    apply();
    sec.onclick = () => { window.__secCol[key] = !window.__secCol[key]; apply(); if (sec.id) { settings.secCol = Object.assign({}, settings.secCol, { [sec.id]: window.__secCol[key] }); saveSettings(); } };
  });
}
window.__resumed = () => { if ($('#settings').classList.contains('on')) renderSettings(); if (!R()) render(); renderDrawer(); try { updateCtlBanner(); } catch (e) {} };

/* ───── cài Linux ───── */
let lxInstall = null, lxError = null;
function linuxInstallHTML(inSettings) {
  const lx = Host.linux();
  if (lxInstall || lx.installing) {
    const p = lxInstall || { pct: 0, msg: lx.progress || 'Đang cài…' };
    return `<div class="lx-prog"><div class="bar"><i style="width:${p.pct}%"></i></div><small class="lx-msg">${esc(p.msg)}</small></div>`;
  }
  if (lx.installed && !inSettings) return '';
  return `${lxError ? `<p class="errc" style="font-size:13px">${esc(lxError)}</p>` : ''}<button class="btn ${lx.installed ? '' : 'pri'}" data-lx="install">${lx.installed ? 'Cài lại / cập nhật' : 'Cài Linux (≈10 MB)'}</button>`;
}
function bindLinuxInstall(root) { root.querySelectorAll('[data-lx=install]').forEach(b => b.onclick = startLinuxInstall); }
async function startLinuxInstall() {
  if (!Host.native) return toast('Chỉ có trong app Android');
  if (Host.linux().installed && !await uiConfirm('Cài lại sẽ xoá các gói đã cài và file trong Linux. Tiếp tục?', {ok:'Cài lại', danger:true})) return;
  lxError = null; lxInstall = { pct: 0, msg: 'Bắt đầu…' }; Host.call('linuxInstall'); refreshLinuxUI();
}
function refreshLinuxUI() { if ($('#settings').classList.contains('on')) renderSettings(); if (!R()) render(); }
window.__linuxProgress = o => {
  lxInstall = o;
  const bars = $$('.lx-prog');
  if (!bars.length) return refreshLinuxUI();
  bars.forEach(el => { el.querySelector('i').style.width = o.pct + '%'; el.querySelector('.lx-msg').textContent = o.msg; });
};
window.__linuxDone = o => {
  lxInstall = null;
  if (o.ok) toast('✓ Đã cài Linux tích hợp'); else { lxError = o.error; toast('✕ ' + o.error); }
  refreshLinuxUI(); renderDrawer();
};

/* ───── Terminal tích hợp ───── */
const term = { mode: 'linux', ctx: { id: 'terminal', cwd: null, acwd: '/sdcard', rcwd: '/' }, hist: [], hi: -1, busy: null };
const TMODES = { linux: ['Linux', '$', 'cwd'], android: ['Android', '$', 'acwd'], root: ['Root', '#', 'rcwd'] };
const tcwd = () => (term.ctx[TMODES[term.mode][2]] || (term.mode === 'linux' ? '/root' : '/')).replace(/^\/root/, term.mode === 'linux' ? '~' : '/root');
function setTermMode(m) {
  if (m === 'root' && !Host.rootStatus().granted) { toast('Chưa có quyền root — Cài đặt › Quyền root'); return; }
  term.mode = m; $$('#t-modes button').forEach(b => b.classList.toggle('on', b.dataset.m === m)); $('#t-cwd').textContent = tcwd();
  $('#termpage').classList.toggle('rootmode', m === 'root');
}
function openTerminal() {
  closeAll();
  $('#termpage').classList.add('on');
  setTimeout(() => $('#t-in').focus(), 250);
  if (!$('#t-out').childNodes.length) tprint('d', Host.linux().installed ? 'Linux tích hợp — gõ lệnh rồi Enter. Lệnh tương tác (vim, top) chưa hỗ trợ.\n' : 'Chưa cài Linux. Vào Cài đặt › Linux tích hợp để cài.\n');
  $('#t-cwd').textContent = tcwd();
}
function tprint(cls, text) { const sp = document.createElement('span'); if (cls) sp.className = cls; sp.textContent = text; const o = $('#t-out'); o.appendChild(sp); o.scrollTop = o.scrollHeight; }
async function trun(cmd) {
  cmd = cmd.trim(); if (!cmd) return;
  if (cmd === 'clear') { $('#t-out').innerHTML = ''; return; }
  term.hist = [cmd, ...term.hist.filter(h => h !== cmd)].slice(0, 80); term.hi = -1;
  tprint('c', `${tcwd()} ${TMODES[term.mode][1]} ${cmd}\n`);
  $('#t-run').innerHTML = IC.stop; term.busy = true;
  try {
    let out, err, code, cancelled;
    if (term.mode === 'linux') {
      const r = await runShell(term.ctx, cmd, 1800);
      err = r.stderr || ''; const m = err.match(/\n?@@OCTO_CWD@@([^\n]*)\n?$/); if (m) { term.ctx.cwd = m[1] || term.ctx.cwd; err = err.slice(0, m.index); }
      out = r.stdout || ''; code = r.exitCode; cancelled = r.cancelled;
    } else {
      const r = await TOOL.android_shell.run(term.ctx, { command: cmd, root: term.mode === 'root', timeout_sec: 1800 });
      const v = r.view || {}; out = v.out || (v.kind ? '' : r.text); err = v.err || ''; code = v.kind ? v.code : (r.isError ? 1 : 0);
      if (out) out += '\n';
    }
    if (out) tprint('', out.endsWith('\n') ? out : out + '\n');
    if (err) tprint('e', err.endsWith('\n') ? err : err + '\n');
    if (code && !cancelled) tprint('d', `[exit ${code}]\n`);
    if (cancelled) tprint('d', '^C\n');
  } catch (e) { tprint('e', e.message + '\n'); }
  term.busy = null; $('#t-run').innerHTML = IC.up; $('#t-cwd').textContent = tcwd();
}

/* ───── chủ đề ───── */
function applyTheme() {
  let dark = settings.theme === 'dark';
  if (settings.theme === 'auto') { const i = Host.info(); dark = i.night !== undefined ? !!i.night : matchMedia('(prefers-color-scheme: dark)').matches; }
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  Host.call('setTheme', dark);
}

/* ───── nút back của Android ───── */
window.__onBack = () => {
  if ($('#lightbox').classList.contains('on')) { closeLightbox(); return true; }
  if (ddClose) { closeDropdown(); return true; }
  if ($('#sheet').classList.contains('on')) { closeSheet(); return true; }
  if ($('#selpage').classList.contains('on')) { closeSelectText(); return true; }
  if ($('#drawer').classList.contains('on')) { closeDrawer(); return true; }
  if ($('#auditpage').classList.contains('on')) { $('#auditpage').classList.remove('on'); return true; }
  if ($('#inspectpage').classList.contains('on')) { $('#inspectpage').classList.remove('on'); return true; }
  if ($('#filespage').classList.contains('on')) { $('#filespage').classList.remove('on'); return true; }
  if ($('#termpage').classList.contains('on')) { $('#termpage').classList.remove('on'); return true; }
  if ($('#settings').classList.contains('on')) { $('#settings').classList.remove('on'); render(); return true; }
  return false;
};

$('#t-back').innerHTML = IC.back; $('#a-back').innerHTML = IC.back; $('#t-run').innerHTML = IC.up;
$('#t-back').onclick = () => $('#termpage').classList.remove('on');
$('#t-clear').onclick = () => { $('#t-out').innerHTML = ''; };
$('#t-run').onclick = () => { if (term.busy) { Linux.cancelOwner('terminal'); return; } const i = $('#t-in'); const c = i.value; i.value = ''; trun(c); };
$('#t-in').addEventListener('keydown', e => {
  const i = e.target;
  if (e.key === 'Enter') { e.preventDefault(); $('#t-run').click(); }
  else if (e.key === 'ArrowUp') { term.hi = Math.min(term.hi + 1, term.hist.length - 1); i.value = term.hist[term.hi] || ''; e.preventDefault(); }
  else if (e.key === 'ArrowDown') { term.hi = Math.max(term.hi - 1, -1); i.value = term.hi < 0 ? '' : term.hist[term.hi]; e.preventDefault(); }
});
$('#t-modes').innerHTML = Object.entries(TMODES).map(([k, v]) => `<button data-m="${k}" class="${k === 'linux' ? 'on' : ''}">${v[0]}</button>`).join('');
$('#t-modes').onclick = e => { const b = e.target.closest('[data-m]'); if (b) setTermMode(b.dataset.m); };
$('#t-quick').innerHTML = ['ls -la', 'cd /sdcard', 'apk add python3', 'apk add nodejs npm git', 'df -h', 'uname -a', 'cat /etc/os-release', 'clear']
  .map(c => `<button data-c="${esc(c)}">${esc(c)}</button>`).join('');
$('#t-quick').onclick = e => { const b = e.target.closest('[data-c]'); if (b && !term.busy) trun(b.dataset.c); };

/* ───── bản 232 · LỆNH CHẠY NỀN: nối với giao diện ───── */
BG.chatOf = id => (chat && chat.id === id) ? chat : (() => { try { return loadChat(id); } catch (e) { return null; } })();
BG.onChange = j => {
  if (j && j.status === 'running') Host.call('keepAwake', true);   // giữ app sống khi còn lệnh nền chạy
  else if (!BG.running() && !Object.keys(runs).length) Host.call('keepAwake', false);
  if (j) { const c = BG.chatOf(j.chatId); if (c && c !== chat) saveChat(c); else if (c) { saveChatSoon(c); renderSoon(); } }
  updateBgBar();
  if ($('#inspectpage') && $('#inspectpage').classList.contains('on')) { try { openInspect(); } catch (e) {} }
};
BG.onDone = async j => {
  const c = BG.chatOf(j.chatId); if (!c) return;
  const vi = (settings.promptLang || 'vi') === 'vi';
  const tail = await BG.tail(j, 20);
  const text = vi
    ? `🔔 [Thông báo tự động] Lệnh chạy nền #${j.id} «${j.name}» ${BG.statusTxt(j)}.\n20 dòng cuối của đầu ra:\n${cut1(tail, 3000) || '(không có đầu ra)'}\n(Log đầy đủ: ${j.log}). Hãy xử lý tiếp theo kết quả này.`
    : `🔔 [Automatic notice] Background command #${j.id} «${j.name}» ${BG.statusTxt(j).replace('đã xong', 'finished').replace('bị lỗi', 'failed').replace('sau', 'after')}.\nLast 20 lines of output:\n${cut1(tail, 3000) || '(no output)'}\n(Full log: ${j.log}). Continue based on this result.`;
  const short = `${j.status === 'done' ? '✓' : '⚠'} Lệnh nền ${j.name} ${BG.statusTxt(j)}`;
  if (!j.notify) { toast(short); saveChat(c); return; }
  if (runs[c.id]) (c._inbox = c._inbox || []).push(text);   // agent đang chạy → chèn vào lượt hiện tại
  else {
    c.messages.push({ role: 'user', auto: true, ts: Date.now(), content: [{ type: 'text', text }] });
    saveChat(c);
    if (settings.bgAutoTurn !== false) runAgent(c);   // tự mở lượt mới để agent xử lý tiếp
  }
  if (document.hidden) { try { Host.call('notify', short, cut1(tail.split('\n').slice(-2).join(' '), 120)); } catch (e) {} }
  else if (chat !== c) toast(short);
  if (chat === c) renderSoon(); renderDrawer();
};
/* VIỆC PHỤ chạy nền (agent con): xong thì báo cho agent chính giống lệnh chạy nền */
SUBS.limitOf = () => settings.subParallel;
SUBS.onChange = j => {
  if (j && (j.status === 'running' || j.status === 'queued')) Host.call('keepAwake', true);
  else if (!BG.running() && !SUBS.running().length && !Object.keys(runs).length) Host.call('keepAwake', false);
  updateBgBar(); if (j && chat && chat.id === j.chatId) renderSoon();
};
SUBS.onDone = j => {
  const c = BG.chatOf(j.chatId); if (!c) return;
  const short = `${j.status === 'done' ? '✓' : '⚠'} Việc phụ #${j.id} ${j.status === 'done' ? 'đã xong' : j.status === 'stopped' ? 'đã dừng' : 'bị lỗi'}`;
  if (j.status === 'stopped') { toast(short); return; }   // bạn bấm dừng → không mở lượt mới
  if (runs[c.id]) (c._inbox = c._inbox || []).push(j.note);   // agent đang chạy → chèn vào lượt hiện tại
  else {
    c.messages.push({ role: 'user', auto: true, ts: Date.now(), content: [{ type: 'text', text: j.note }] });
    saveChat(c);
    if (settings.bgAutoTurn !== false) runAgent(c);   // tự mở lượt mới để agent xử lý tiếp
  }
  if (document.hidden) { try { Host.call('notify', short, cut1(String(j.result || '').replace(/\s+/g, ' '), 120)); } catch (e) {} }
  else if (chat !== c) toast(short);
  if (chat === c) renderSoon(); renderDrawer();
};
/* bản 232 · LỆNH CHẠY NỀN hiện rõ trong chat: nhãn trạng thái trên dòng "Chạy nền" và ô đếm ngay trên khung nhắn tin. */
function bgClock(ms) { const t = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, x = String(t % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`; }
function bgJobOf(text) {
  const id = (String(text || '').match(/#(bg[0-9a-z]+)/) || [])[1]; if (!id || !chat) return null;
  return BG.jobs.get(id) || BG.stale(chat, id);
}
function bgStText(s) { return ({ running: 'đang chạy', done: 'xong', failed: 'lỗi', timeout: 'hết giờ', stopped: 'đã dừng', lost: 'không còn chạy' })[s] || s; }
function bgChipHTML(j) {
  if (!j) return '';
  const cls = j.status === 'running' ? 'run' : j.status === 'done' ? 'ok' : 'err';
  const t = j.status === 'running' ? `<span class="bgt" data-st="${+j.start || 0}">${bgClock(Date.now() - j.start)}</span>` : (j.end && j.start ? `<span class="bgt">${bgClock(j.end - j.start)}</span>` : '');
  return `<span class="bgst ${cls}" data-bgj="${esc(j.id)}">${cls === 'run' ? '<i class="bgdot"></i>' : ''}<span>${esc(bgStText(j.status))}</span>${t}</span>`;
}
function bgRunning() { return chat ? BG.list(chat.id).filter(j => j.status === 'running') : []; }
function subRunning() { return chat ? SUBS.running(chat.id) : []; }
function updateBgBar() {
  const bar = $('#bgbar'); if (!bar) return;
  const js = bgRunning(), ss = subRunning();
  if (!js.length && !ss.length) { bar.style.display = 'none'; bar.classList.toggle('open', false); $('#bg-pill').setAttribute('aria-expanded', 'false'); return; }
  bar.style.display = ''; $('#bg-n').textContent = js.length + ss.length;
  if (bar.classList.contains('open')) {
    $('#bg-pop').innerHTML = js.map(j => `<div class="bgr" data-bgj="${esc(j.id)}"><i class="bgdot"></i><span class="bgr-t"><b>${esc(j.name)}</b><small><span>đang chạy</span> · <span class="bgt" data-st="${+j.start || 0}">${bgClock(Date.now() - j.start)}</span> · <code>#${esc(j.id)}</code></small></span><button class="btn sm bgx" data-bgx="${esc(j.id)}">Dừng</button></div>`).join('') + ss.map(j => `<div class="bgr" data-sa="${esc(j.id)}"><i class="bgdot"></i><span class="bgr-t"><b>🤖 ${esc(cut1(j.task, 60))}</b><small><span>${j.status === 'queued' ? 'đang xếp hàng' : 'việc phụ đang chạy'}</span>${j.start ? ` · <span class="bgt" data-st="${+j.start}">${bgClock(Date.now() - j.start)}</span>` : ''} · <code>#${esc(j.id)}</code></small></span><button class="btn sm bgx" data-sax="${esc(j.id)}">Dừng</button></div>`).join('');
  }
}
$('#bg-pill').onclick = () => { const bar = $('#bgbar'); bar.classList.toggle('open'); $('#bg-pill').setAttribute('aria-expanded', bar.classList.contains('open')); updateBgBar(); };
$('#bg-pop').addEventListener('click', e => { const sx = e.target.closest('[data-sax]'); if (sx) { if (SUBS.stop(sx.dataset.sax)) toast('Đã dừng việc phụ'); updateBgBar(); return; } const x = e.target.closest('[data-bgx]'); if (!x) return; if (BG.stop(x.dataset.bgx)) toast('Đã dừng lệnh nền'); updateBgBar(); });
setInterval(() => {
  const now = Date.now();
  // đồng hồ "Đang suy nghĩ" chạy mỗi giây, có hay không có lệnh nền
  $$('#thread .thinking .tk-t[data-t0]').forEach(e => { e.textContent = bgClock(now - +e.dataset.t0); });
  if (!BG.running() && !SUBS.running().length) return;
  $$('#bgbar .bgt[data-st], #thread .bgst.run .bgt[data-st]').forEach(e => { e.textContent = bgClock(now - +e.dataset.st); });
}, 1000);
function bgListHTML() {
  if (!chat) return '';
  const mem = BG.list(chat.id), seen = new Set(mem.map(j => j.id));
  const all = [...mem, ...(chat.bgJobs || []).filter(x => !seen.has(x.id)).map(x => BG.stale(chat, x.id))].slice(-12).reverse();
  if (!all.length) return '<div class="aud"><div class="ao">Chưa có lệnh chạy nền. Agent dùng công cụ bg_run cho lệnh lâu (build, tải lớn…) và được báo tự động khi xong.</div></div>';
  return all.map(j => `<div class="aud"><div class="ah"><span class="ai">${j.status === 'running' ? '⏳' : j.status === 'done' ? '✓' : '⚠'}</span><b>#${esc(j.id)} ${esc(j.name)}</b>${j.status === 'running' ? `<button class="insp-more" data-bgstop="${esc(j.id)}" style="margin-left:auto;color:var(--err)">Dừng</button>` : ''}</div><div class="ao">${esc(BG.statusTxt(j))}<br><code>${esc(cut1(j.cmd, 160))}</code></div></div>`).join('');
}

/* ───── bản 232 · BIỂU ĐỒ & SƠ ĐỒ: vẽ SVG từ dữ liệu (chữ đều được escape, không có script) ───── */
const CH_COLORS = ['#c96442', '#4f7fbf', '#4f8a3c', '#b58a1b', '#8a5cb5', '#2b9a9a', '#c2477a', '#6b7280', '#d9822b', '#3f6e4f', '#7a5230', '#4b5fd6'];
function niceScale(lo, hi, ticks) {
  if (lo === hi) { hi = lo + 1; lo = Math.min(0, lo); }
  const raw = (hi - lo) / Math.max(1, ticks), p = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / p;
  const step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
  return { lo: Math.floor(lo / step) * step, hi: Math.ceil(hi / step) * step, step };
}
const fmtNum = v => { const a = Math.abs(v); return a >= 1e9 ? +(v / 1e9).toFixed(1) + 'B' : a >= 1e6 ? +(v / 1e6).toFixed(1) + 'M' : a >= 1e4 ? +(v / 1e3).toFixed(1) + 'k' : String(+v.toFixed(2)); };
function renderChart(v) {
  try {
    const title = v.title ? `<div class="ch-title">${esc(flowText(v.title).replace(/\n/g, ' '))}</div>` : '';
    if (v.type === 'svg') {
      let svg = String(v.svg || '');
      if (!/xmlns=/.test(svg)) svg = svg.replace(/<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"');
      // hiển thị qua <img>: trình duyệt KHÔNG chạy script và KHÔNG tải tài nguyên ngoài trong ảnh SVG
      const b64 = btoa(unescape(encodeURIComponent(svg)));
      return title + `<img class="zoomable ch-img" alt="${esc(v.title || 'hình SVG')}" src="data:image/svg+xml;base64,${b64}">`;
    }
    if (v.type === 'flow') return title + flowSVG(v);
    if (v.type === 'pie') return title + pieSVG(v);
    return title + xySVG(v);
  } catch (e) { return `<div class="pv">Không vẽ được: ${esc(e.message || String(e))}</div>`; }
}
function legendHTML(names) {
  return names.length > 1 ? `<div class="ch-leg">${names.map((n, k) => `<span><i style="background:${CH_COLORS[k % CH_COLORS.length]}"></i>${esc(n)}</span>`).join('')}</div>` : '';
}
function xySVG(v) {
  const W = 640, H = 300, L = 52, R = 12, T = 14, B = 64, pw = W - L - R, ph = H - T - B;
  const vals = v.series.flatMap(s => s.data).filter(x => x != null);
  const sc = niceScale(Math.min(0, ...vals), Math.max(0, ...vals), 5);
  const y = x => T + ph - (x - sc.lo) / (sc.hi - sc.lo) * ph;
  const n = v.labels.length, slot = pw / n;
  let g = '';
  for (let t = sc.lo; t <= sc.hi + sc.step / 2; t += sc.step) g += `<line x1="${L}" x2="${W - R}" y1="${y(t).toFixed(1)}" y2="${y(t).toFixed(1)}" class="ch-grid"/><text x="${L - 6}" y="${(y(t) + 4).toFixed(1)}" text-anchor="end" class="ch-ax">${esc(fmtNum(t))}</text>`;
  const every = Math.ceil(n / 14), rot = n > 8;
  v.labels.forEach((lab, k) => { if (k % every) return; const x = L + slot * (k + 0.5); g += `<text x="${x.toFixed(1)}" y="${T + ph + 16}" class="ch-ax" text-anchor="${rot ? 'end' : 'middle'}"${rot ? ` transform="rotate(-35 ${x.toFixed(1)} ${T + ph + 16})"` : ''}>${esc(cut1(lab, 16))}</text>`; });
  if (v.type === 'bar') {
    const m = v.series.length, bw = Math.max(2, slot * 0.8 / m);
    v.series.forEach((s, si) => s.data.forEach((d, k) => {
      if (d == null) return; const x = L + slot * k + slot * 0.1 + bw * si, y0 = y(0), y1 = y(d);
      g += `<rect class="ch-bar" x="${x.toFixed(1)}" y="${Math.min(y0, y1).toFixed(1)}" width="${(bw - 1).toFixed(1)}" height="${Math.max(1, Math.abs(y1 - y0)).toFixed(1)}" fill="${CH_COLORS[si % CH_COLORS.length]}"><title>${esc(s.name ? s.name + ' · ' : '')}${esc(v.labels[k])}: ${esc(String(d))}${esc(v.unit ? ' ' + v.unit : '')}</title></rect>`;
    }));
  } else {
    v.series.forEach((s, si) => {
      const c = CH_COLORS[si % CH_COLORS.length], pts = s.data.map((d, k) => d == null ? null : [L + slot * (k + 0.5), y(d)]);
      let path = '', pen = false;
      pts.forEach(p => { if (!p) { pen = false; return; } path += (pen ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1); pen = true; });
      g += `<path class="ch-line" d="${path}" fill="none" stroke="${c}" stroke-width="2.2"/>`;
      if (n <= 40) pts.forEach((p, k) => { if (p) g += `<circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="3" fill="${c}"><title>${esc(s.name ? s.name + ' · ' : '')}${esc(v.labels[k])}: ${esc(String(s.data[k]))}${esc(v.unit ? ' ' + v.unit : '')}</title></circle>`; });
    });
  }
  g += `<line x1="${L}" x2="${W - R}" y1="${y(0).toFixed(1)}" y2="${y(0).toFixed(1)}" class="ch-axis"/>`;
  const unit = v.unit ? `<text x="${L - 6}" y="${T - 2}" text-anchor="end" class="ch-ax">${esc(v.unit)}</text>` : '';
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img">${unit}${g}</svg>` + legendHTML(v.series.map(s => s.name).filter(Boolean));
}
function pieSVG(v) {
  const d = v.series[0].data.map(x => x == null ? 0 : x), tot = d.reduce((a, b) => a + b, 0) || 1;
  const cx = 110, cy = 110, r = 100;
  let a0 = -Math.PI / 2, g = '';
  d.forEach((x, k) => {
    if (!x) return; const a1 = a0 + x / tot * Math.PI * 2, c = CH_COLORS[k % CH_COLORS.length];
    const tip = `<title>${esc(v.labels[k])}: ${esc(String(x))}${esc(v.unit ? ' ' + v.unit : '')} (${(x / tot * 100).toFixed(1)}%)</title>`;
    if (x / tot > 0.9999) g += `<circle class="ch-slice" cx="${cx}" cy="${cy}" r="${r}" fill="${c}">${tip}</circle>`;
    else g += `<path class="ch-slice" d="M${cx} ${cy}L${(cx + r * Math.cos(a0)).toFixed(2)} ${(cy + r * Math.sin(a0)).toFixed(2)}A${r} ${r} 0 ${a1 - a0 > Math.PI ? 1 : 0} 1 ${(cx + r * Math.cos(a1)).toFixed(2)} ${(cy + r * Math.sin(a1)).toFixed(2)}Z" fill="${c}">${tip}</path>`;
    a0 = a1;
  });
  const leg = `<div class="ch-leg ch-legv">${v.labels.map((l, k) => d[k] ? `<span><i style="background:${CH_COLORS[k % CH_COLORS.length]}"></i>${esc(l)} · ${esc(fmtNum(d[k]))}${esc(v.unit ? ' ' + v.unit : '')} (${(d[k] / tot * 100).toFixed(1)}%)</span>` : '').join('')}</div>`;
  return `<div class="ch-pie"><svg class="chart" viewBox="0 0 220 220" role="img" style="max-width:220px">${g}</svg>${leg}</div>`;
}
/* Nhãn trong sơ đồ: chữ "\n" model gửi → xuống dòng; công thức $…$ / lệnh TeX quen → ký tự Unicode
   (vẽ được bằng <text> của SVG nên Lưu ảnh PNG cũng ra đúng). */
const TEXU = { alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ', upsilon: 'υ', phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  hbar: 'ħ', partial: '∂', nabla: '∇', infty: '∞', cdot: '·', cdots: '⋯', ldots: '…', dots: '…', times: '×', div: '÷', pm: '±', mp: '∓',
  leq: '≤', le: '≤', geq: '≥', ge: '≥', neq: '≠', ne: '≠', approx: '≈', equiv: '≡', sim: '∼', propto: '∝', ll: '≪', gg: '≫',
  langle: '⟨', rangle: '⟩', lvert: '|', rvert: '|', vert: '|', mid: '|', dagger: '†', ast: '∗', star: '⋆', circ: '∘', bullet: '•', prime: '′',
  sum: '∑', prod: '∏', int: '∫', iint: '∬', oint: '∮', sqrt: '√', forall: '∀', exists: '∃', in: '∈', notin: '∉', subset: '⊂', subseteq: '⊆', cup: '∪', cap: '∩', emptyset: '∅',
  to: '→', rightarrow: '→', leftarrow: '←', Rightarrow: '⇒', Leftarrow: '⇐', leftrightarrow: '↔', Leftrightarrow: '⇔', mapsto: '↦', implies: '⇒', iff: '⇔',
  otimes: '⊗', oplus: '⊕', perp: '⊥', parallel: '∥', angle: '∠', degree: '°', ell: 'ℓ', Re: 'ℜ', Im: 'ℑ', aleph: 'ℵ',
  quad: ' ', qquad: '  ', ',': ' ', ';': ' ', ':': ' ', '!': '', ' ': ' ', left: '', right: '', big: '', Big: '', bigl: '', bigr: '', displaystyle: '' };
const TEX_BIN = new Set(['cdot', 'times', 'div', 'pm', 'mp', 'leq', 'le', 'geq', 'ge', 'neq', 'ne', 'approx', 'equiv', 'sim', 'propto', 'to', 'rightarrow', 'leftarrow', 'Rightarrow', 'Leftarrow', 'leftrightarrow', 'Leftrightarrow', 'mapsto', 'implies', 'iff', 'in', 'notin', 'subset', 'subseteq', 'otimes', 'oplus']);
const TEX_ACC = { hat: '\u0302', vec: '\u20D7', bar: '\u0305', overline: '\u0305', tilde: '\u0303', dot: '\u0307', ddot: '\u0308', widehat: '\u0302', widetilde: '\u0303' };
const SUP = { '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹', '+': '⁺', '-': '⁻', '=': '⁼', '(': '⁽', ')': '⁾', n: 'ⁿ', i: 'ⁱ', '*': '*', '†': '†', '′': '′', T: 'ᵀ' };
const SUB = { '0': '₀', '1': '₁', '2': '₂', '3': '₃', '4': '₄', '5': '₅', '6': '₆', '7': '₇', '8': '₈', '9': '₉', '+': '₊', '-': '₋', '=': '₌', '(': '₍', ')': '₎', a: 'ₐ', e: 'ₑ', o: 'ₒ', x: 'ₓ', h: 'ₕ', k: 'ₖ', l: 'ₗ', m: 'ₘ', n: 'ₙ', p: 'ₚ', s: 'ₛ', t: 'ₜ', i: 'ᵢ', j: 'ⱼ', r: 'ᵣ', u: 'ᵤ', v: 'ᵥ' };
function texGroup(src, i) {   // đọc một nhóm {…} hoặc một ký tự từ vị trí i → [nội dung, vị trí sau]
  while (src[i] === ' ') i++;
  if (src[i] === '{') { let d = 1, j = i + 1; for (; j < src.length && d; j++) { if (src[j] === '{') d++; else if (src[j] === '}') d--; } return [src.slice(i + 1, j - 1), j]; }
  if (src[i] === '\\') { const m = /^\\([A-Za-z]+|.)/.exec(src.slice(i)); if (m) return [m[0], i + m[0].length]; }
  return [src[i] || '', i + 1];
}
function texUni(src) {
  src = String(src || '');
  let o = '', i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === '\\') {
      const m = /^\\([A-Za-z]+|.)/.exec(src.slice(i)); if (!m) { o += c; i++; continue; }
      const name = m[1]; i += m[0].length;
      if (name === 'frac' || name === 'dfrac' || name === 'tfrac') {
        const [a, i1] = texGroup(src, i), [b, i2] = texGroup(src, i1); i = i2;
        const A = texUni(a), B = texUni(b), wrap = x => x.length > 1 && /[\s+\-−·×/]/.test(x) ? '(' + x + ')' : x;
        o += wrap(A) + '/' + wrap(B); continue;
      }
      if (name === 'sqrt') { const [a, i1] = texGroup(src, i); i = i1; const A = texUni(a); o += '√' + (A.length > 1 ? '(' + A + ')' : A); continue; }
      if (TEX_ACC[name]) { const [a, i1] = texGroup(src, i); i = i1; const A = texUni(a); o += A ? A[0] + TEX_ACC[name] + A.slice(1) : ''; continue; }
      if (/^(mathrm|mathbf|mathit|mathcal|mathbb|text|textrm|textbf|operatorname|boldsymbol)$/.test(name)) { const [a, i1] = texGroup(src, i); i = i1; o += texUni(a); continue; }
      if (/^[A-Za-z]+$/.test(name) && /^ +[A-Za-z0-9]/.test(src.slice(i))) while (src[i] === ' ') i++;   // \partial t → ∂t
      if (name in TEXU) { o += TEX_BIN.has(name) ? ' ' + TEXU[name] + ' ' : TEXU[name]; continue; }
      if (/^(sin|cos|tan|cot|log|ln|exp|lim|max|min|det|arg|deg)$/.test(name)) { o += name; continue; }
      o += m[0]; continue;
    }
    if (c === '^' || c === '_') {
      const [a, i1] = texGroup(src, i + 1); i = i1;
      const A = texUni(a), map = c === '^' ? SUP : SUB;
      o += A && [...A].every(ch => map[ch]) ? [...A].map(ch => map[ch]).join('') : (A ? c + (A.length > 1 ? '(' + A + ')' : A) : c);
      continue;
    }
    if (c === '{' || c === '}') { i++; continue; }
    o += c; i++;
  }
  return o.replace(/ {2,}/g, ' ').replace(/\( /g, '(').replace(/ \)/g, ')');
}
function flowText(s) {
  return String(s == null ? '' : s)
    .replace(/\\r\\n|\\n|\r\n|\r/g, '\n')
    .replace(/\$\$([\s\S]+?)\$\$|\$(?=\S)([^$\n]*?\S)\$(?![\w])|\\\(([\s\S]+?)\\\)/g, (m, a, b, c) => texUni(a || b || c))
    .replace(/\\(hbar|partial|nabla|psi|phi|varphi|alpha|beta|gamma|delta|Delta|theta|lambda|mu|sigma|omega|Omega|pi|langle|rangle|cdot|times|pm|leq|geq|neq|approx|infty|rightarrow|to|sum|int|hat\{[^}]*\}|vec\{[^}]*\}|frac\{[^}]*\}\{[^}]*\})/g, m => texUni(m))
    .replace(/[ \t]+\n/g, '\n').replace(/\n[ \t]+/g, '\n');
}
function flowSVG(v) {
  const N = v.nodes, E = v.edges, idx = new Map(N.map((n, k) => [n.id, k]));
  // xếp tầng: tầng của một khối = đường dài nhất từ khối gốc (bỏ cạnh tạo vòng)
  const rank = N.map(() => 0), indeg = N.map(() => 0), out = N.map(() => []);
  E.forEach(e => { const a = idx.get(e.from), b = idx.get(e.to); if (a === b) return; out[a].push(b); indeg[b]++; });
  const q = N.map((_, k) => k).filter(k => !indeg[k]), deg = indeg.slice(), seen = new Set();
  if (!q.length) q.push(0);
  while (q.length) { const a = q.shift(); if (seen.has(a)) continue; seen.add(a); for (const b of out[a]) { rank[b] = Math.max(rank[b], rank[a] + 1); if (--deg[b] <= 0) q.push(b); } }
  N.forEach((_, k) => { if (!seen.has(k)) rank[k] = Math.max(rank[k], 0); });
  const layers = []; N.forEach((_, k) => (layers[rank[k]] = layers[rank[k]] || []).push(k));
  const wrap = s => { const w = String(s).split(/[ \t]+/).filter(Boolean), o = []; let cur = ''; for (const x of w) { if ((cur + ' ' + x).trim().length > 20 && cur) { o.push(cur); cur = x; } else cur = (cur + ' ' + x).trim(); } if (cur) o.push(cur); return o; };
  const lines = s => { const o = [].concat(...flowText(s).split('\n').map(wrap)).filter(x => x !== ''); return o.length > 6 ? o.slice(0, 5).concat([o[5] + '…']) : o; };
  const NL = N.map(n => lines(n.label));
  const BW = 160, BH = Math.max(54, 20 + 17 * Math.max(1, ...NL.map(l => l.length))), GX = 30, GY = 46, LR = v.dir === 'LR';
  const maxW = Math.max(...layers.map(l => (l || []).length));
  const pos = [];
  layers.forEach((l, r) => (l || []).forEach((k, i) => {
    const off = (maxW - l.length) / 2 + i;
    pos[k] = LR ? { x: 10 + r * (BW + GY + 20), y: 10 + off * (BH + GX) } : { x: 10 + off * (BW + GX), y: 10 + r * (BH + GY) };
  }));
  const W = Math.max(...pos.map(p => p.x)) + BW + 10, H = Math.max(...pos.map(p => p.y)) + BH + 10;
  let g = '<defs><marker id="ch-arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" class="ch-arrh"/></marker></defs>';
  E.forEach(e => {
    const a = pos[idx.get(e.from)], b = pos[idx.get(e.to)]; if (!a || !b || a === b) return;
    let x1, y1, x2, y2;
    if (LR) { x1 = a.x + BW; y1 = a.y + BH / 2; x2 = b.x; y2 = b.y + BH / 2; if (b.x <= a.x) { x1 = a.x + BW / 2; y1 = a.y + BH; x2 = b.x + BW / 2; y2 = b.y + BH; } }
    else { x1 = a.x + BW / 2; y1 = a.y + BH; x2 = b.x + BW / 2; y2 = b.y; if (b.y <= a.y) { x1 = a.x + BW; y1 = a.y + BH / 2; x2 = b.x + BW; y2 = b.y + BH / 2; } }
    const back = LR ? b.x <= a.x : b.y <= a.y;
    const c = back ? (LR ? `M${x1} ${y1}C${x1} ${y1 + 40} ${x2} ${y2 + 40} ${x2} ${y2}` : `M${x1} ${y1}C${x1 + 40} ${y1} ${x2 + 40} ${y2} ${x2} ${y2}`)
      : LR ? `M${x1} ${y1}C${(x1 + x2) / 2} ${y1} ${(x1 + x2) / 2} ${y2} ${x2} ${y2}` : `M${x1} ${y1}C${x1} ${(y1 + y2) / 2} ${x2} ${(y1 + y2) / 2} ${x2} ${y2}`;
    g += `<path d="${c}" class="ch-edge" fill="none" marker-end="url(#ch-arr)"/>`;
    if (e.label) g += `<text x="${((x1 + x2) / 2 + (back ? 30 : 4)).toFixed(1)}" y="${((y1 + y2) / 2 - 3).toFixed(1)}" class="ch-elab">${esc(flowText(e.label).replace(/\n/g, ' '))}</text>`;
  });
  N.forEach((n, k) => {
    const p = pos[k], ls = NL[k], y0 = p.y + BH / 2 - (ls.length - 1) * 8.5 + 4;
    g += `<g class="ch-node"><rect x="${p.x}" y="${p.y}" width="${BW}" height="${BH}" rx="10" fill="${CH_COLORS[rank[k] % CH_COLORS.length]}22" stroke="${CH_COLORS[rank[k] % CH_COLORS.length]}"/>` +
      ls.map((t, i) => `<text x="${p.x + BW / 2}" y="${y0 + i * 17}" text-anchor="middle" class="ch-ntext">${esc(t)}</text>`).join('') + '</g>';
  });
  return `<svg class="chart ch-flow" viewBox="0 0 ${W} ${H}" role="img" style="max-width:${Math.max(W, 200)}px">${g}</svg>`;
}

/* ───── Hẹn giờ & lặp (CHỈ chạy khi app đang mở) ───── */
let _schedTimer = null; const _schedSession = Date.now(); let _schedEdit = null;
const SCHED_KINDS = { interval: 'Lặp lại mỗi N phút', daily: 'Hằng ngày lúc HH:MM', once: 'Một lần', open: 'Mỗi khi mở app' };
const _hhmmNow = () => { const d = new Date(); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
const _schedRunning = sid => Object.values(runs).some(r => r && r.run && r.run.chat && r.run.chat.fromSchedule === sid);
function schedSummary(s) { return schedDesc(s); }   // bản 232: dùng chung với công cụ schedule (có cả thứ trong tuần)
function schedDue(s, now) {
  if (!s || !s.enabled) return false;
  if (s.kind === 'once') return !s.lastRun && s.at && now >= s.at;
  if (s.kind === 'open') return s._session !== _schedSession;
  if (s.kind === 'interval') return now - (s.lastRun || 0) >= Math.max(1, +s.everyMin || 60) * 60000;
  if (s.kind === 'daily') {
    const dow = new Date().getDay() || 7;
    if (Array.isArray(s.days) && s.days.length && !s.days.includes(dow)) return false;
    return _hhmmNow() === (s.hhmm || '08:00') && s._day !== new Date().toDateString();
  }
  return false;
}
function fireSchedule(s) {
  const now = Date.now();
  s.lastRun = now; s._session = _schedSession; s._day = new Date().toDateString();
  if (s.kind === 'once') s.enabled = false;
  saveSettings();
  schedSyncNative();
  // bản 232: lịch agent tạo (có chatId) chạy NGAY TRONG đoạn chat đó (agent thấy lịch sử); lịch tạo ở Cài đặt → phiên mới như cũ
  let c = null;
  if (s.chatId) { try { c = (chat && chat.id === s.chatId) ? chat : loadChat(s.chatId); } catch (e) { c = null; } }
  const head = `⏰ Việc hẹn giờ «${s.name || 'không tên'}» (${schedDesc(s)}):\n`;
  if (c && runs[c.id]) {   // agent đang bận trong đoạn chat đó → chèn vào lượt đang chạy, không mở lượt song song
    (c._inbox = c._inbox || []).push(head + String(s.prompt || ''));
    toast('⏰ ' + (s.name || 'Việc hẹn giờ') + ': đã gửi vào lượt đang chạy');
    return;
  }
  if (!c) { c = newChat(); c.title = s.name || 'Việc hẹn giờ'; }
  c.fromSchedule = s.id;
  c.messages.push({ role: 'user', ts: now, sched: s.id, content: [{ type: 'text', text: (s.chatId ? head : '') + String(s.prompt || '') }] });
  saveChat(c);
  toast('⏰ Chạy việc hẹn giờ: ' + (s.name || String(s.prompt || '').slice(0, 30)));
  try { Host.call('notify', '⏰ ' + (s.name || 'Việc hẹn giờ'), String(s.prompt || '').slice(0, 120)); } catch (e) {}
  runAgent(c); renderDrawer();
}
/** bản 232: đặt báo thức Android cho mọi lịch → tới giờ vẫn báo (và mở app chạy) kể cả khi app đã đóng. */
function schedSyncNative() {
  try {
    const list = (settings.schedules || []).filter(s => s.enabled !== false && s.kind !== 'open' && !(s.kind === 'once' && s.lastRun)).map(s => {
      const [hh, mm] = String(s.hhmm || '08:00').split(':').map(x => +x || 0);
      return { id: s.id, name: s.name || 'Việc hẹn giờ', prompt: String(s.prompt || ''), type: s.kind, enabled: true, at: +s.at || 0, everyMin: Math.max(15, +s.everyMin || 60), hh, mm, days: Array.isArray(s.days) ? s.days : [] };
    });
    Host.call('scheduleSync', JSON.stringify(list));
  } catch (e) {}
}
/** Báo thức Android nổ (app vừa được mở/đưa lên từ thông báo) → chạy lịch đó nếu chưa chạy trong ~90 giây qua. */
function takeNativeSched() {
  let p = null; try { p = Host.call('pendingScheduled'); } catch (e) {}
  if (!p) return;
  let o = null; try { o = JSON.parse(p); } catch (e) { return; }
  const s = (settings.schedules || []).find(x => x.id === o.id);
  if (s) { if (!_schedRunning(s.id) && Date.now() - (s.lastRun || 0) > 90000) fireSchedule(s); return; }
  if (o.prompt) fireSchedule({ id: 'tmp' + Date.now(), name: o.name || 'Việc hẹn giờ', prompt: o.prompt, kind: 'once', enabled: true });   // lịch đã bị xoá khỏi danh sách nhưng báo thức cũ vẫn nổ
}
Sched.settings = () => settings;
Sched.onChange = () => { saveSettings(); schedSyncNative(); const el = $('#sched-list'); if (el) el.innerHTML = schedListHTML(); };
function tickSchedules() {
  const now = Date.now();
  for (const s of (settings.schedules || [])) { if (_schedRunning(s.id)) continue; if (schedDue(s, now)) fireSchedule(s); }
}
function startScheduler() { if (_schedTimer) return; try { takeNativeSched(); } catch (e) {} try { tickSchedules(); } catch (e) {} try { schedSyncNative(); } catch (e) {} _schedTimer = setInterval(() => { try { tickSchedules(); } catch (e) {} }, 30000); }
window.__tickSchedules = tickSchedules;   // cho e2e kích hoạt thủ công
function schedListHTML() {
  const list = settings.schedules || [];
  if (!list.length) return '<div class="aud"><div class="ao">Chưa có việc hẹn giờ nào.</div></div>';
  return list.map(s => `<div class="aud"><div class="ah"><span class="ai">⏰</span><b>${esc(s.name || '(không tên)')}</b><div class="sw ${s.enabled ? 'on' : ''}" data-schedtoggle="${esc(s.id)}" style="margin-left:auto"></div></div><div class="ao">${esc(schedSummary(s))}${s.chatId ? ' · trong đoạn chat đã tạo' : ''}${schedNext(s) ? ' · lần tới ' + esc(new Date(schedNext(s)).toLocaleString('vi-VN')) : ''} · ${esc((s.prompt || '').slice(0, 60))}</div><div style="display:flex;gap:8px;margin-top:4px"><button class="insp-more" data-schededit="${esc(s.id)}">Sửa</button><button class="insp-more" data-scheddel="${esc(s.id)}" style="color:var(--err)">Xoá</button></div></div>`).join('');
}
function schedFormHTML(s) {
  s = s || { kind: 'daily', enabled: true, hhmm: '08:00', everyMin: 60 };
  const atVal = s.at ? new Date(s.at - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '';
  return `<div class="grp" style="margin:6px 0">
    <div class="row"><div class="rl">Tên</div><input id="sf-name" value="${esc(s.name || '')}" placeholder="Vd: Tóm tắt tin sáng"></div>
    <div class="row"><div class="rl">Yêu cầu gửi cho agent</div></div>
    <textarea id="sf-prompt" style="width:100%;min-height:64px;box-sizing:border-box" placeholder="Vd: Tìm 5 tin công nghệ nổi bật hôm nay kèm nguồn">${esc(s.prompt || '')}</textarea>
    <div class="row"><div class="rl">Kiểu lặp</div><select id="sf-kind" style="padding:8px 10px;border-radius:10px">${Object.entries(SCHED_KINDS).map(([k, v]) => `<option value="${k}" ${s.kind === k ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
    <div class="row" id="sf-row-interval" style="${s.kind === 'interval' ? '' : 'display:none'}"><div class="rl">Mỗi (phút)</div><input type="number" id="sf-every" min="1" value="${+s.everyMin || 60}"></div>
    <div class="row" id="sf-row-daily" style="${s.kind === 'daily' ? '' : 'display:none'}"><div class="rl">Lúc (HH:MM)</div><input id="sf-hhmm" value="${esc(s.hhmm || '08:00')}" placeholder="08:00"></div>
    <div class="row" id="sf-row-days" style="${s.kind === 'daily' ? '' : 'display:none'}"><div class="rl">Ngày<small>Bỏ trống = mọi ngày</small></div><div class="sf-days">${[1, 2, 3, 4, 5, 6, 7].map(d => `<label><input type="checkbox" value="${d}" ${Array.isArray(s.days) && s.days.includes(d) ? 'checked' : ''}>${SCHED_DOW[d]}</label>`).join('')}</div></div>
    <div class="row" id="sf-row-once" style="${s.kind === 'once' ? '' : 'display:none'}"><div class="rl">Thời điểm</div><input type="datetime-local" id="sf-at" value="${atVal}"></div>
    <div style="display:flex;gap:8px;margin-top:6px"><button class="btn pri" id="sf-save">Lưu</button><button class="btn" id="sf-cancel">Huỷ</button></div>
  </div>`;
}
function wireSchedForm() {
  if ($('#sf-kind')) $('#sf-kind').onchange = e => { const k = e.target.value; const sh = (id, on) => { const r = $(id); if (r) r.style.display = on ? '' : 'none'; }; sh('#sf-row-interval', k === 'interval'); sh('#sf-row-daily', k === 'daily'); sh('#sf-row-days', k === 'daily'); sh('#sf-row-once', k === 'once'); };
  if ($('#sf-cancel')) $('#sf-cancel').onclick = () => { _schedEdit = null; const f = $('#sched-form'); if (f) f.style.display = 'none'; };
  if ($('#sf-save')) $('#sf-save').onclick = () => {
    const name = $('#sf-name').value.trim(), p = $('#sf-prompt').value.trim(), kind = $('#sf-kind').value;
    if (!p) return toast('Nhập yêu cầu gửi cho agent');
    settings.schedules = settings.schedules || [];
    const s = _schedEdit ? settings.schedules.find(x => x.id === _schedEdit) : { id: 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 4), enabled: true };
    if (!s) return;
    s.name = name || p.slice(0, 30); s.prompt = p; s.kind = kind;
    s.everyMin = Math.max(1, +(($('#sf-every') || {}).value) || 60); s.hhmm = ((($('#sf-hhmm') || {}).value) || '08:00').trim();
    s.at = ($('#sf-at') && $('#sf-at').value) ? new Date($('#sf-at').value).getTime() : 0;
    if (kind === 'interval' && !_schedEdit) s.lastRun = Date.now();   // mới tạo thì KHÔNG chạy ngay, chờ đủ chu kỳ
    if (kind === 'once') { s.lastRun = 0; }
    const days = [...document.querySelectorAll('.sf-days input:checked')].map(x => +x.value);
    s.days = kind === 'daily' && days.length && days.length < 7 ? days : undefined;
    if (!_schedEdit) settings.schedules.push(s);
    saveSettings(); schedSyncNative(); _schedEdit = null;
    const f = $('#sched-form'); if (f) f.style.display = 'none';
    const el = $('#sched-list'); if (el) el.innerHTML = schedListHTML();
    toast('Đã lưu việc hẹn giờ');
  };
}

/* ───── Kỹ năng (skills) ───── */
let _skillEdit = null;
function skillListHTML() {
  const list = settings.skills || [];
  if (!list.length) return '<div class="aud"><div class="ao">Chưa có kỹ năng nào. Agent có thể tự gọi save_skill khi học được quy trình, hoặc bạn tự thêm ở đây.</div></div>';
  return list.map(s => `<div class="aud"><div class="ah"><span class="ai">📚</span><b>${esc(s.name)}</b></div><div class="ao">${esc(s.when || '')}${s.when ? ' · ' : ''}${esc((s.instructions || '').slice(0, 70))}…</div><div style="display:flex;gap:8px;margin-top:4px"><button class="insp-more" data-skilledit="${esc(s.id)}">Sửa</button><button class="insp-more" data-skilldel="${esc(s.id)}" style="color:var(--err)">Xoá</button></div></div>`).join('');
}
function skillFormHTML(s) {
  s = s || {};
  return `<div class="grp" style="margin:6px 0">
    <div class="row"><div class="rl">Tên</div><input id="skf-name" value="${esc(s.name || '')}" placeholder="Vd: Đăng bài Facebook"></div>
    <div class="row"><div class="rl">Khi nào dùng</div><input id="skf-when" value="${esc(s.when || '')}" placeholder="Vd: khi cần đăng ảnh/bài lên Facebook"></div>
    <div class="row"><div class="rl">Hướng dẫn</div></div>
    <textarea id="skf-instr" style="width:100%;min-height:90px;box-sizing:border-box" placeholder="Các bước chi tiết, lưu ý, lệnh mẫu…">${esc(s.instructions || '')}</textarea>
    <div style="display:flex;gap:8px;margin-top:6px"><button class="btn pri" id="skf-save">Lưu</button><button class="btn" id="skf-cancel">Huỷ</button></div>
  </div>`;
}
function wireSkillForm() {
  if ($('#skf-cancel')) $('#skf-cancel').onclick = () => { _skillEdit = null; const f = $('#skill-form'); if (f) f.style.display = 'none'; };
  if ($('#skf-save')) $('#skf-save').onclick = () => {
    const name = $('#skf-name').value.trim(), instr = $('#skf-instr').value.trim(), when = $('#skf-when').value.trim();
    if (!name) return toast('Nhập tên kỹ năng');
    if (!instr) return toast('Nhập hướng dẫn');
    settings.skills = settings.skills || [];
    const s = _skillEdit ? settings.skills.find(x => x.id === _skillEdit) : { id: 'sk' + Date.now().toString(36) + Math.random().toString(36).slice(2, 4) };
    if (!s) return;
    s.name = name.slice(0, 40); s.when = when.slice(0, 200); s.instructions = instr.slice(0, 4000);
    if (!_skillEdit) settings.skills.push(s);
    saveSettings(); _skillEdit = null;
    const f = $('#skill-form'); if (f) f.style.display = 'none';
    const el = $('#skill-list'); if (el) el.innerHTML = skillListHTML();
    toast('Đã lưu kỹ năng');
  };
}

/* ───── khởi động ───── */
Host.call('keepScreen', settings.keepScreen !== false);
try { const res = applySelfPatches(settings); const bad = res.filter(x => x.includes('LỖI')); if (bad.length) setTimeout(() => toast('Bản vá lỗi: ' + bad.join('; ')), 800); } catch (e) {}
applyTheme();
chat = newChat();
render();
renderDrawer();
setTimeout(() => { fsLayoutInit(); }, 1500);   // bản 232: gom thư mục công cụ vào /root/apps (để liên kết ở chỗ cũ)
startScheduler();   // bắt đầu bộ hẹn giờ (chỉ chạy khi app đang mở)
try { if (window.Native && Native.uiReady) Native.uiReady(); } catch (e) {}   // báo native: giao diện đã khởi động OK (tắt cơ chế tự khôi phục)
document.addEventListener('visibilitychange', () => {
  syncOverlay();
  if (document.hidden) return;
  try { takeNativeSched(); tickSchedules(); } catch (e) {}   // bản 232: báo thức Android vừa mở app / app quay lại → chạy lịch tới hạn
  render();
});
