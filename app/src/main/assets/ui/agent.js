/* Agent: vòng lặp gọi mô hình (stream) + công cụ. Terminal = Linux tích hợp trong app (Alpine/PRoot); trình duyệt = trình duyệt tích hợp. */
'use strict';

const PROVIDERS = {
  anthropic: { label: 'Anthropic (Claude)', wire: 'anthropic', base: 'https://api.anthropic.com', model: 'claude-sonnet-5-5', key: 'sk-ant-…' },
  openai: { label: 'OpenAI', wire: 'openai', base: 'https://api.openai.com/v1', model: 'gpt-4.1', key: 'sk-…' },
  openrouter: { label: 'OpenRouter', wire: 'openai', base: 'https://openrouter.ai/api/v1', model: 'anthropic/claude-sonnet-4.5', key: 'sk-or-…' },
  gemini: { label: 'Google Gemini', wire: 'openai', base: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.5-flash', key: 'AIza…' },
  deepseek: { label: 'DeepSeek', wire: 'openai', base: 'https://api.deepseek.com/v1', model: 'deepseek-chat', key: 'sk-…' },
  groq: { label: 'Groq', wire: 'openai', base: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile', key: 'gsk_…' },
  ollama: { label: 'Ollama (máy cục bộ)', wire: 'openai', base: 'http://127.0.0.1:11434/v1', model: 'llama3.2', key: '(không cần)' },
  custom: { label: 'Tuỳ chỉnh (OpenAI-compatible)', wire: 'openai', base: '', model: '', key: '' },
};
const CLAUDE_MODELS = [
  { id: 'claude-opus-5-5', name: 'Opus 5.5', desc: 'Mạnh nhất cho việc phức tạp, nhiều bước' },
  { id: 'claude-sonnet-5-5', name: 'Sonnet 5.5', desc: 'Thông minh và nhanh — phù hợp hằng ngày' },
  { id: 'claude-haiku-5-5', name: 'Haiku 5.5', desc: 'Nhanh và tiết kiệm nhất' },
];

/* ───────────── tiện ích ───────────── */
const clip = (s, n) => { s = String(s == null ? '' : s); return s.length <= n ? s : s.slice(0, n) + `\n…[đã cắt ${s.length - n} ký tự]`; };
function b64encode(str) {
  const bytes = new TextEncoder().encode(str); let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
function b64decode(b64) {
  const bin = atob(b64.replace(/\s+/g, '')); const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}
const textOf = c => typeof c === 'string' ? c : (c || []).filter(b => b.type === 'text').map(b => b.text).join('\n');

/* ───────────── Linux tích hợp (Alpine trên PRoot, chạy ngay trong app) ───────────── */
const Linux = {
  running: new Map(),   // id -> {owner, cancel}
  get home() { return Host.linux().home || '/root'; },
  get apps() { return this.home + '/apps'; },   // bản 232: công cụ / SDK / app / cache đã tải về
  get work() { return this.home + '/work'; },   // bản 232: tệp làm việc (sao chép, di chuyển, giải nén, kết quả)
  resolve(chat, p) {
    p = String(p == null ? '' : p).trim(); const home = this.home, cwd = chat.cwd || this.work;
    if (!p || p === '.') return cwd;
    if (p === '~') return home;
    if (p.startsWith('~/')) return home + p.slice(1);
    if (p.startsWith('/')) return p;
    return cwd.replace(/\/$/, '') + '/' + p;
  },
  /** Chờ một tiến trình có "đồng hồ canh" — nếu quá hạn thì huỷ và báo lỗi, không treo vô hạn. */
  await(p, timeoutSec, owner) {
    this.running.set(p.id, { owner, cancel: p.cancel });
    const ms = (Math.max(1, +timeoutSec || 60) + 20) * 1000;
    let timer;
    const guard = new Promise((_, rej) => { timer = setTimeout(() => { try { p.cancel(); } catch (e) {} rej(new Error(`Lệnh quá thời gian (~${Math.round(ms / 1000)}s) nên đã bị huỷ để tránh treo. Thử lại hoặc chia nhỏ việc.`)); }, ms); });
    return Promise.race([p, guard]).finally(() => { clearTimeout(timer); this.running.delete(p.id); });
  },
  /** Chạy script; owner = id đoạn chat (để nút dừng huỷ được). */
  async run(script, args, opts) {
    opts = opts || {};
    const st = Host.linux();
    if (!st.installed) throw new Error('Môi trường Linux chưa được cài. Vào Cài đặt › Linux tích hợp (hoặc bấm “Cài Linux” ở màn hình chính).');
    return this.await(Host.exec(script, args, opts), opts.timeoutSec, opts.owner);
  },
  cancelOwner(owner) { for (const [id, r] of this.running) if (r.owner === owner) r.cancel(); },
};

/* ───── bản 232 · LỆNH CHẠY NỀN: lệnh lâu chạy riêng, agent làm việc khác, TỰ ĐƯỢC BÁO khi xong ───── */
const cut1 = (s, n) => { s = String(s == null ? '' : s); return s.length <= n ? s : s.slice(0, n - 1) + '…'; };   // cắt gọn cho nhãn/tên
const fmtDur = ms => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? s + ' giây' : s < 3600 ? Math.floor(s / 60) + ' phút ' + (s % 60) + ' giây' : Math.floor(s / 3600) + ' giờ ' + Math.floor((s % 3600) / 60) + ' phút'; };
/* ───── VIỆC PHỤ (agent con): số việc chạy cùng lúc theo cài đặt (mặc định 5); chạy nền thì agent chính làm tiếp, xong tự báo như lệnh chạy nền ───── */
const SUBS = {
  jobs: new Map(), n: 0, active: 0, wait: [], onChange: null, onDone: null,
  limitOf: null,   // app.js gắn: () => settings.subParallel
  max() { const v = Math.round(+(this.limitOf ? this.limitOf() : 5)) || 5; return Math.max(1, Math.min(v, 20)); },
  async slot() { if (this.active < this.max()) { this.active++; return; } await new Promise(r => this.wait.push(r)); },   // pump() đã tăng active trước khi gọi
  pump() { while (this.wait.length && this.active < this.max()) { this.active++; this.wait.shift()(); } },
  free() { this.active = Math.max(0, this.active - 1); this.pump(); },
  list(chatId) { return [...this.jobs.values()].filter(j => !chatId || j.chatId === chatId); },
  running(chatId) { return this.list(chatId).filter(j => j.status === 'running' || j.status === 'queued'); },
  stop(id) { const j = this.jobs.get(id); if (!j || (j.status !== 'running' && j.status !== 'queued')) return false; j.stopReq = true; try { j.child && j.child.stop(); } catch (e) {} return true; },
};
/* Bản 232: HOẠT ĐỘNG CỦA AGENT CON hiện thu nhỏ trong thẻ "Giao việc phụ".
   SUBVIEW: id lần gọi spawn_agent → { sub (đoạn chat riêng của agent con), live (khối đang viết), running (công cụ đang chạy), status, t0, t1 }.
   Xong thì nén gọn (subCompact) và lưu vào chat.subLogs[id] để xem lại sau. */
const SUBVIEW = new Map();
function subCompact(sv) {
  const sub = sv.sub || {}, cl = (x, n) => typeof x === 'string' ? clip(x, n) : x;
  const msgs = (sub.messages || []).filter(m => m.role === 'assistant').slice(-80).map(m => ({ role: 'assistant', content: (m.content || [])
    .filter(b => (b.type === 'text' && b.text) || b.type === 'tool_use')
    .map(b => b.type === 'text' ? { type: 'text', text: clip(b.text, 4000) } : { type: 'tool_use', id: b.id, name: b.name, input: Object.fromEntries(Object.entries(b.input || {}).map(([k, v]) => [k, cl(v, 1500)])) }) }))
    .filter(m => m.content.length);
  (sub.messages || []).filter(m => m.role === 'assistant').slice(-80).forEach((m, k, arr) => { if (m.reasoning && msgs[msgs.length - arr.length + k]) Object.assign(msgs[msgs.length - arr.length + k], { reasoning: clip(String(m.reasoning), 8000), reasoningMs: m.reasoningMs || 0 }); });
  const views = {};
  for (const [k, v] of Object.entries(sub.views || {})) {
    if (!v) continue;
    const o = { isError: !!v.isError, text: clip(String(v.text || ''), 2000) };
    if (v.denied) o.denied = true;
    if (v.view && v.view.kind !== 'image') {
      const w = Object.assign({}, v.view); delete w.data;
      ['out', 'err', 'body', 'old', 'new', 'cmd'].forEach(f => { if (typeof w[f] === 'string') w[f] = clip(w[f], 2000); });
      if (JSON.stringify(w).length < 8000) o.view = w;
    }
    views[k] = o;
  }
  const plan = sub.plan && sub.plan.steps ? { title: sub.plan.title, steps: sub.plan.steps.map(s => ({ text: clip(String(s.text || ''), 200), done: !!s.done })) } : null;
  return { msgs, views, plan, subLogs: sub.subLogs || null, status: sv.status, t0: sv.t0, t1: sv.t1 || Date.now() };
}
const BG = {
  jobs: new Map(), seq: 0,
  onDone: null, onChange: null,   // app.js gắn: báo agent/người dùng khi xong, vẽ lại giao diện
  dir() { return String(Linux.home || '/root').replace(/\/$/, '') + '/.octo-bg'; },
  list(chatId) { return [...this.jobs.values()].filter(j => !chatId || j.chatId === chatId); },
  running() { let n = 0; for (const j of this.jobs.values()) if (j.status === 'running') n++; return n; },
  snap(j) { return { id: j.id, name: j.name, cmd: cut1(j.cmd, 300), status: j.status, code: j.code, start: j.start, end: j.end || 0, log: j.log, timeoutMin: j.timeoutMin }; },
  statusTxt(j) {
    const d = fmtDur((j.end || Date.now()) - j.start);
    if (j.status === 'running') return `đang chạy (${d})`;
    if (j.status === 'done') return `đã xong (exit 0) sau ${d}`;
    if (j.status === 'failed') return `bị lỗi (exit ${j.code == null ? '?' : j.code}) sau ${d}${j.err ? ' — ' + clip(j.err, 200) : ''}`;
    if (j.status === 'timeout') return `bị dừng vì quá giới hạn ${j.timeoutMin} phút`;
    if (j.status === 'stopped') return `đã bị dừng sau ${d}`;
    if (j.status === 'lost') return 'không còn chạy (app đã khởi động lại khi lệnh đang chạy)';
    return j.status;
  },
  async tail(j, n) {
    try { const r = await Linux.run('tail -n "$2" -- "$1" 2>/dev/null', [j.log, String(n || 30)], { owner: 'bg-tail', timeoutSec: 20 }); return String(r.stdout || '').replace(/\n$/, ''); }
    catch (e) { return ''; }
  },
  save(j) {
    const c = this.chatOf ? this.chatOf(j.chatId) : null;
    if (c) c.bgJobs = [...(c.bgJobs || []).filter(x => x.id !== j.id), this.snap(j)].slice(-20);
  },
  start(chat, cmd, o) {
    o = o || {};
    const id = 'bg' + (++this.seq) + Date.now().toString(36).slice(-3);
    const mins = Math.max(1, Math.min(Math.round(+o.timeout_min || 120), 720));
    const j = { id, chatId: chat.id, name: cut1(String(o.name || cmd.split('\n')[0]).trim(), 60), cmd, cwd: chat.cwd || Linux.work, start: Date.now(), status: 'running', code: null, log: this.dir() + '/' + id + '.log', notify: o.notify !== false, timeoutMin: mins };
    this.jobs.set(id, j);
    chat.bgJobs = [...(chat.bgJobs || []).filter(x => x.id !== id), this.snap(j)].slice(-20);
    // đầu ra ghi vào file log (đọc được trong lúc chạy); exit code ghi ra .code khi xong
    const script = 'mkdir -p "$(dirname "$4")"; [ "$1" = "$HOME/work" ] && mkdir -p -- "$1" 2>/dev/null; cd -- "$1" 2>/dev/null || cd "$HOME"; timeout -k 5 "$2" "$OCTO_SH" -c "$3" > "$4" 2>&1 < /dev/null; rc=$?; echo "$rc" > "$4.code"; exit $rc';
    Linux.run(script, [j.cwd, String(mins * 60), cmd, j.log], { owner: 'bg:' + id, timeoutSec: mins * 60 + 30 })
      .then(r => this.finish(j, r.cancelled ? 'stopped' : r.exitCode === 0 ? 'done' : (r.exitCode === 124 || r.timedOut) ? 'timeout' : 'failed', r.exitCode))
      .catch(e => this.finish(j, 'failed', null, e && e.message || String(e)));
    if (this.onChange) this.onChange(j);
    return j;
  },
  finish(j, status, code, err) {
    if (j.status !== 'running') { j.end = j.end || Date.now(); this.save(j); if (this.onChange) this.onChange(j); return; }   // đã dừng tay → không báo lại
    j.status = status; j.code = code == null ? null : code; j.end = Date.now(); if (err) j.err = err;
    this.save(j);
    if (this.onDone) { try { this.onDone(j); } catch (e) {} }
    if (this.onChange) this.onChange(j);
  },
  stop(id) {
    const j = this.jobs.get(id); if (!j || j.status !== 'running') return false;
    j.status = 'stopped'; j.end = Date.now(); this.save(j);
    Linux.cancelOwner('bg:' + id);
    if (this.onChange) this.onChange(j);
    return true;
  },
  /** Lệnh ghi trong đoạn chat nhưng không còn trong bộ nhớ (app đã khởi động lại) → coi là đã mất. */
  stale(chat, id) {
    const s = (chat.bgJobs || []).find(x => x.id === id); if (!s) return null;
    const j = Object.assign({ chatId: chat.id }, s); if (j.status === 'running') j.status = 'lost';
    return j;
  },
};

/* ───── bản 232 · HẸN GIỜ: tính lần chạy kế tiếp (dùng chung cho công cụ schedule và giao diện) ───── */
function schedNext(s, now) {
  now = now || Date.now();
  if (!s || s.enabled === false) return 0;
  if (s.kind === 'once') return s.lastRun ? 0 : (+s.at || 0);
  if (s.kind === 'interval') return (s.lastRun || now) + Math.max(1, +s.everyMin || 60) * 60000;
  if (s.kind === 'daily') {
    const [hh, mm] = String(s.hhmm || '08:00').split(':').map(x => +x || 0);
    const days = Array.isArray(s.days) && s.days.length ? s.days : null;
    for (let k = 0; k < 8; k++) {
      const d = new Date(now); d.setDate(d.getDate() + k); d.setHours(hh, mm, 0, 0);
      if (d.getTime() < now - 60000) continue;
      if (k === 0 && s._day === new Date(now).toDateString()) continue;
      const dow = d.getDay() || 7;
      if (days && !days.includes(dow)) continue;
      return d.getTime();
    }
  }
  return 0;
}
const SCHED_DOW = ['', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'];
function schedDesc(s) {
  if (s.kind === 'interval') return `mỗi ${s.everyMin || 60} phút`;
  if (s.kind === 'daily') return (Array.isArray(s.days) && s.days.length && s.days.length < 7 ? s.days.map(d => SCHED_DOW[d] || d).join(', ') + ' ' : 'hằng ngày ') + 'lúc ' + (s.hhmm || '08:00');
  if (s.kind === 'once') return 'một lần' + (s.at ? ' · ' + new Date(s.at).toLocaleString('vi-VN') : '');
  if (s.kind === 'open') return 'mỗi khi mở app';
  return s.kind || '?';
}
const Sched = { onChange: null, settings: null };   // app.js gắn: lưu cài đặt + đặt báo thức Android + vẽ lại danh sách

/* ───── bản 232 · BIỂU ĐỒ & SƠ ĐỒ trong khung chat: kiểm tra và chuẩn hoá dữ liệu (giao diện vẽ bằng SVG, không chạy script) ───── */
function chartSpec(i) {
  const type = String(i.type || (i.svg ? 'svg' : (i.nodes ? 'flow' : 'bar'))).toLowerCase();
  const title = cut1(String(i.title || ''), 120), unit = cut1(String(i.unit || ''), 20);
  const num = x => { const v = typeof x === 'number' ? x : parseFloat(String(x).replace(/,/g, '')); return Number.isFinite(v) ? v : null; };
  if (type === 'svg') {
    const svg = String(i.svg || '').trim();
    if (!/^<svg[\s>]/i.test(svg.replace(/^<\?xml[^>]*>\s*/i, ''))) return { error: 'svg phải là mã SVG bắt đầu bằng <svg …>.' };
    if (svg.length > 100000) return { error: 'svg quá lớn (tối đa 100 KB).' };
    return { type, title, svg };
  }
  if (type === 'flow') {
    const nodes = (Array.isArray(i.nodes) ? i.nodes : []).slice(0, 60).map((n, k) => typeof n === 'string' ? { id: n, label: n } : { id: String(n.id != null ? n.id : 'n' + k), label: cut1(String(n.label != null ? n.label : n.id), 200) });
    if (!nodes.length) return { error: 'Sơ đồ cần nodes = [{id, label}].' };
    const ids = new Set(nodes.map(n => n.id));
    const edges = (Array.isArray(i.edges) ? i.edges : []).slice(0, 120).map(e => ({ from: String(e.from), to: String(e.to), label: e.label ? cut1(String(e.label), 80) : '' })).filter(e => ids.has(e.from) && ids.has(e.to));
    return { type, title, nodes, edges, dir: String(i.direction || 'TB').toUpperCase() === 'LR' ? 'LR' : 'TB' };
  }
  if (!['bar', 'line', 'pie'].includes(type)) return { error: 'type phải là bar, line, pie, flow hoặc svg.' };
  const labels = (Array.isArray(i.labels) ? i.labels : []).slice(0, 200).map(x => cut1(String(x), 40));
  let series = Array.isArray(i.series) ? i.series : (Array.isArray(i.data) ? [{ name: '', data: i.data }] : []);
  series = series.slice(0, type === 'pie' ? 1 : 12).map((s, k) => ({ name: cut1(String(s && s.name || (series.length > 1 ? 'Dãy ' + (k + 1) : '')), 40), data: (Array.isArray(s && s.data) ? s.data : []).slice(0, 200).map(num) }));
  if (!series.length || !series.some(s => s.data.some(v => v != null))) return { error: 'Cần series = [{name, data:[số…]}] có ít nhất một số.' };
  const n = Math.max(labels.length, ...series.map(s => s.data.length));
  while (labels.length < n) labels.push(String(labels.length + 1));
  if (type === 'pie' && series[0].data.some(v => v != null && v < 0)) return { error: 'Biểu đồ tròn không nhận số âm.' };
  return { type, title, unit, labels, series };
}

/* ───────────── công cụ ───────────── */
/** Loại tệp theo đuôi: 'image' | 'video' | 'audio' | '' (dùng chung cho công cụ và giao diện). */
function mediaKindOf(src) {
  const ext = (String(src || '').split(/[?#]/)[0].split('.').pop() || '').toLowerCase();
  if (/^(png|jpe?g|gif|webp|bmp|svg|heic|avif)$/.test(ext)) return 'image';
  if (/^(mp4|webm|mkv|mov|3gp|m4v)$/.test(ext)) return 'video';
  if (/^(mp3|m4a|aac|ogg|oga|wav|flac|opus)$/.test(ext)) return 'audio';
  return '';
}
const S = (props, req) => ({ type: 'object', properties: props, required: req || [] });
let SETTINGS = {};   // trỏ tới settings của lượt đang chạy (để công cụ đọc, vd thời gian chờ mặc định)
/** Thời gian chờ mặc định (giây) khi mô hình không tự đặt — người dùng chỉnh trong Cài đặt. 0 = không giới hạn. */
const NO_LIMIT = 86400;   // "không giới hạn" trên thực tế = 24 giờ (vẫn có trần để không kẹt mãi)
const defTimeout = () => SETTINGS.noTimeLimit ? NO_LIMIT : Math.max(5, Math.min(+SETTINGS.cmdTimeout || 120, 3600));
const capTimeout = t => SETTINGS.noTimeLimit ? NO_LIMIT : Math.max(5, Math.min(t, 1800));

/** Chạy lệnh như một terminal: giữ thư mục hiện tại (chat.cwd), có timeout. */
async function runShell(chat, command, t) {
  const inner = `${command}\n__octo_rc=$?\nprintf '\\n@@OCTO_CWD@@%s\\n' "$PWD" >&2\nexit $__octo_rc`;
  // bản 232: thư mục mặc định là ~/work — tự tạo nếu chưa có (để lệnh bash và read/write_file cùng một chỗ)
  const script = (chat.cwd ? '' : 'mkdir -p -- "$1" 2>/dev/null; ') + 'cd -- "$1" 2>/dev/null || cd "$HOME"; exec timeout -k 5 "$2" "$OCTO_SH" -c "$3" < /dev/null';
  return Linux.run(script, [chat.cwd || Linux.work, t, inner], { owner: chat.id, timeoutSec: t + 15 });
}
/* ───────────── Bộ nhớ hội thoại (RAG): tìm & đọc lại tin cũ — không tin nào bị xoá khi nén ───────────── */
const _tokCache = new WeakMap();   // tin nhắn → token đã tách (tránh tách lại 2000 tin mỗi bước)
const _normC = new Map();   // ký tự → ký tự không dấu (bảng nhớ cho History.norm)
const _txtCache = new WeakMap();   // tin nhắn → chữ phẳng (History.text) — tin cũ không đổi nên khỏi dựng lại 100.000 lần mỗi lần tìm
// từ quá phổ biến (đã bỏ dấu) — không dùng làm từ khoá tìm kiếm
const STOP = new Set(('toi ban la va cua co khong cho de thi nay do cac nhung mot duoc trong voi khi da dang se roi lai nua cung con hay '
  + 'nhu the nao gi sao vay oi a nhe di ra vao len xuong lam xem giup dum minh no ho chung ta tu den tai vi neu ma hoac '
  + 'the the is are was were be been to of in on at for and or not no it this that with from by as an do does did can will please '
  + 'you we they he she i me my your our what how why which when where who command cmd bash input output path content true false null').split(' '));
const History = {
  // bỏ dấu tiếng Việt nhưng GIỮ độ dài chuỗi (để cắt đoạn trích đúng chỗ)
  norm(s) {   // nhanh: chữ ASCII đi thẳng, chữ có dấu tra bảng nhớ (bản cũ normalize từng ký tự → chậm nhất khi tìm trong 100.000 tin)
    s = String(s || ''); let o = '';
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c < 128) { o += c >= 65 && c <= 90 ? String.fromCharCode(c + 32) : s[i]; continue; }
      const ch = s[i]; let r = _normC.get(ch);
      if (r === undefined) { const n = ch.normalize('NFD').replace(/[̀-ͯ]/g, ''); r = (n ? n[0] : ' ').toLowerCase()[0] || ' '; if (r === 'đ') r = 'd'; _normC.set(ch, r); }
      o += r;
    }
    return o;
  },
  toks(s) {
    const out = [];
    for (let t of this.norm(s).split(/[^a-z0-9_.\/:-]+/)) {
      t = t.replace(/^[.:\/-]+|[.:\/-]+$/g, ''); if (t.length < 2) continue;
      out.push(t);
      if (/[._\/:-]/.test(t)) for (const p of t.split(/[._\/:-]+/)) if (p.length >= 2) out.push(p);   // tên_có_gạch_dưới cũng tách   // 10.0.0.5, /etc/hosts → cả phần nhỏ
    }
    return out;
  },
  /** Tin nhắn có số thứ tự cố định #1.. (bỏ ghi chú tóm tắt — chúng không phải tin thật). */
  list(chat) { return (chat.messages || []).filter(m => !m.summary); },
  text(m) {
    const cc = _txtCache.get(m), ct = m.content;
    if (cc && cc.c === ct && cc.n === (ct || []).length && cc.b === ((ct || [])[(ct || []).length - 1])) return cc.raw;
    const raw = this._text(m);
    if (m && typeof m === 'object') _txtCache.set(m, { c: ct, n: (ct || []).length, b: (ct || [])[(ct || []).length - 1], raw });
    return raw;
  },
  _text(m) {
    return (m.content || []).map(b => b.type === 'text' ? b.text
      : b.type === 'tool_use' ? `→ ${b.name}(${clip(JSON.stringify(b.input || {}), 500)})`
      : b.type === 'tool_result' ? `⇐ ${b.is_error ? '[LỖI] ' : ''}${textOf(b.content)}` : '').filter(Boolean).join('\n');
  },
  who(m) { return m.role === 'assistant' ? 'Agent' : (m.content || []).some(b => b.type === 'tool_result') ? 'Kết quả công cụ' : 'Người dùng'; },
  time(m) { if (!m.ts) return ''; const d = new Date(m.ts); return `${d.getDate()}/${d.getMonth() + 1} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; },
  /** Tách truy vấn: "cụm trong ngoặc kép" = cụm phải khớp nguyên văn (không dấu); phần còn lại = từ khoá. */
  parseQuery(query) {
    const phrases = [];
    const rest = String(query || '').replace(/["“”«»]([^"“”«»]{2,})["“”«»]/g, (_, p) => { phrases.push(this.norm(p).replace(/\s+/g, ' ').trim()); return ' ' + p + ' '; });
    let terms = [...new Set(this.toks(rest))];
    const kept = terms.filter(t => !STOP.has(t));
    return { terms: kept.length ? kept : terms, phrases: phrases.filter(Boolean) };
  },
  _doc(m, raw) {   // token + chuỗi không dấu của một tin, có cache
    const c = _tokCache.get(m);
    if (c && c.len === raw.length && c.nr) return c;
    const t = this.toks(raw), tf = {};
    for (const x of t) tf[x] = (tf[x] || 0) + 1;
    const d = { len: raw.length, t, tf, keys: Object.keys(tf), nr: this.norm(raw) };
    _tokCache.set(m, d); return d;
  },
  /**
   * Xếp hạng tin theo truy vấn. Trả [{n, m, raw, score, hit, rare, spec, hits}].
   * - BM25 trên từng tin, KHÔNG dấu; tách cả phần nhỏ của đường dẫn/IP/tên_có_gạch (backend_pool → backend, pool)
   * - khớp TIỀN TỐ cho từ ≥4 ký tự (config ↔ configuration), điểm thấp hơn khớp đủ
   * - thưởng theo ĐỘ PHỦ (khớp nhiều từ khác nhau của truy vấn) và theo cụm "trong ngoặc kép"
   * - lọc tuỳ chọn: role (user/agent/tool), from/to (#), errors (chỉ kết quả lỗi), onlyFolded, skip
   */
  rank(list, query, opts) {
    opts = opts || {};
    const pq = typeof query === 'object' && query && query.terms ? query : this.parseQuery(query);
    const q = pq.terms; if (!q.length && !pq.phrases.length) return [];
    const roleOf = m => m.role === 'assistant' ? 'agent' : (m.content || []).some(b => b.type === 'tool_result') ? 'tool' : 'user';
    const docs = list.map((m, i) => ({ n: i + 1, m, raw: this.text(m) })).filter(d => !d.m.hidden && d.raw
      && (!opts.onlyFolded || d.m.folded) && (!opts.skip || !opts.skip.has(d.n))
      && (!opts.role || opts.role === 'any' || roleOf(d.m) === opts.role)
      && (!(+opts.from > 0) || d.n >= +opts.from) && (!(+opts.to > 0) || d.n <= +opts.to)
      && (!opts.errors || (d.m.content || []).some(b => b.type === 'tool_result' && b.is_error) || /\b(error|lỗi|loi|failed|exception|traceback|denied|not found)\b/i.test(d.raw)));
    if (!docs.length) return [];
    for (const d of docs) { const c = this._doc(d.m, d.raw); d.t = c.t; d.tf = c.tf; d.keys = c.keys; d.nr = c.nr; }
    const N = docs.length, avg = docs.reduce((a, d) => a + d.t.length, 0) / N || 1, df = {};
    const pre = t => t.length >= 4 && !/^\d+$/.test(t);
    // CHỈ MỤC NGƯỢC (từ → các tin chứa nó): chỉ chấm điểm tin có khớp, khớp tiền tố tra trên từ điển đã sắp xếp.
    // Bản cũ duyệt MỌI từ của MỌI tin cho MỖI từ khoá → 100.000 tin mất ~3,4 giây mỗi lần tự nhớ lại.
    // chỉ mục dùng lại giữa các lần tìm khi tập tin nhắn không đổi (tự nhớ lại chạy vài bước một lần trên cùng ~100.000 tin)
    let sig = docs.length + ':'; { let sn = 0; for (const d of docs) sn += d.n * 31 + d.raw.length; sig += sn; }
    const ic = History._idxCache;
    let post, vocab = null;
    if (ic && ic.sig === sig && ic.first === docs[0].m && ic.last === docs[docs.length - 1].m) { post = ic.post; vocab = ic.vocab; }
    else {
      post = new Map();
      docs.forEach((d, i) => { for (const k of d.keys) { const a = post.get(k); if (a) a.push(i); else post.set(k, [i]); } });
      History._idxCache = { sig, first: docs[0].m, last: docs[docs.length - 1].m, post, vocab: null };
    }
    const prefKeys = t => { if (!vocab) { vocab = [...post.keys()].sort(); if (History._idxCache && History._idxCache.post === post) History._idxCache.vocab = vocab; } let lo = 0, hi = vocab.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (vocab[mid] < t) lo = mid + 1; else hi = mid; } const out = []; for (let i = lo; i < vocab.length && vocab[i].startsWith(t); i++) if (vocab[i].length > t.length) out.push(vocab[i]); return out; };
    const match = {};   // từ khoá → Map(chỉ số tin → {f, w}): khớp đủ, hoặc khớp tiền tố (×0.6) khi tin không có từ đủ
    for (const t of q) {
      const mm = new Map();
      for (const i of (post.get(t) || [])) mm.set(i, { f: docs[i].tf[t], w: 1 });
      if (pre(t)) for (const k of prefKeys(t)) for (const i of post.get(k)) { if (docs[i].tf[t]) continue; const r = mm.get(i); if (r) r.f += docs[i].tf[k]; else mm.set(i, { f: docs[i].tf[k], w: 0.6 }); }
      match[t] = mm; df[t] = mm.size;
    }
    const fOf = (d, t) => match[t].get(d._i) || null;
    const nq = this.norm(typeof query === 'string' ? query : '').replace(/\s+/g, ' ').trim();
    let cand = docs;
    if (q.length) { const ids = new Set(); for (const t of q) for (const i of match[t].keys()) ids.add(i); cand = [...ids].map(i => docs[i]); }
    docs.forEach((d, i) => { d._i = i; d.score = 0; });
    for (const d of cand) {
      let sc = 0, hit = 0, rare = 0, spec = 0; const hits = [];
      for (const t of q) {
        const r = fOf(d, t); if (!r) continue;
        hit++; hits.push(t); if (df[t] / N < 0.35) rare++;
        if (df[t] / N < 0.35 || /[0-9._\/:-]/.test(t) || t.length >= 7) spec++;   // từ khoá "đặc trưng": hiếm, hoặc là số/đường dẫn/IP/tên dài
        const idf = Math.log(1 + (N - df[t] + 0.5) / (df[t] + 0.5));
        sc += r.w * idf * r.f * 2.2 / (r.f + 1.2 * (0.25 + 0.75 * d.t.length / avg));
      }
      if (q.length > 1 && hit) sc *= 0.5 + hit / q.length;                       // độ phủ: khớp nhiều từ khác nhau xếp trên
      if (nq.length >= 4 && d.nr.includes(nq)) sc += 3;                           // khớp nguyên câu truy vấn
      let ph = 0; for (const p of pq.phrases) if (d.nr.replace(/\s+/g, ' ').includes(p)) ph++;
      if (pq.phrases.length) { if (ph) sc += 3 * ph; else sc *= 0.2; }            // "cụm trong ngoặc kép" phải khớp
      if (!q.length && ph) { hit = ph; spec = ph; }
      Object.assign(d, { score: sc, hit, rare, spec, hits });
    }
    return docs.filter(d => d.score > 0).sort((a, b) => b.score - a.score || b.n - a.n);
  },
  /** Đoạn trích quanh chỗ DÀY từ khoá nhất (không chỉ chỗ khớp đầu tiên). */
  snippet(raw, query, len) {
    len = len || 260;
    const nr = this.norm(raw);
    const pq = typeof query === 'object' && query && query.terms ? query : this.parseQuery(query);
    const terms = [...pq.phrases, ...pq.terms].filter(t => t.length >= 2);
    const pos = [];
    for (const t of terms) { let i = -1, c = 0; while ((i = nr.indexOf(t, i + 1)) >= 0 && c++ < 50) pos.push({ i, t }); }
    let st = 0;
    if (pos.length) {
      pos.sort((a, b) => a.i - b.i);
      let best = -1, bi = pos[0].i, l = 0; const span = Math.floor(len * 0.8);
      for (let r = 0; r < pos.length; r++) {
        while (pos[r].i - pos[l].i > span) l++;
        const k = new Set(pos.slice(l, r + 1).map(p => p.t)).size;
        if (k > best) { best = k; bi = pos[l].i; }
      }
      st = Math.max(0, bi - Math.floor(len / 5));
    }
    return (st > 0 ? '…' : '') + raw.slice(st, st + len).replace(/\s+/g, ' ').trim() + (st + len < raw.length ? '…' : '');
  },
  /** Gợi ý sửa từ gõ sai: tìm từ trong lịch sử cách ≤1–2 ký tự. */
  fuzzyFix(lists, terms) {
    const vocab = new Map();
    for (const list of lists) for (const m of list) { if (m.hidden) continue; const raw = this.text(m); if (!raw) continue; const c = this._doc(m, raw); for (const k of c.keys) vocab.set(k, (vocab.get(k) || 0) + c.tf[k]); }
    const dist = (a, b, max) => {
      if (Math.abs(a.length - b.length) > max) return max + 1;
      let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
      for (let i = 1; i <= a.length; i++) {
        const cur = [i]; let mn = i;
        for (let j = 1; j <= b.length; j++) { cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); mn = Math.min(mn, cur[j]); }
        if (mn > max) return max + 1; prev = cur;
      }
      return prev[b.length];
    };
    const fixes = {};
    for (const t of terms) {
      if (t.length < 4 || vocab.has(t)) continue;
      const max = t.length >= 8 ? 2 : 1; let best = null, bd = 9, bc = 0;
      for (const [k, c] of vocab) { if (Math.abs(k.length - t.length) > max) continue; const d = dist(t, k, max); if (d <= max && (d < bd || (d === bd && c > bc))) { best = k; bd = d; bc = c; } }
      if (best) fixes[t] = best;
    }
    return fixes;
  },
  /** chats: [{id,title,chat}] — chat hiện tại đứng đầu. opts: role/from/to/errors. */
  search(chats, query, limit, opts) {
    limit = Math.max(1, Math.min(+limit || 8, 20)); opts = opts || {};
    let pq = this.parseQuery(query), note = '';
    const run = () => {
      const all = [];
      chats.forEach((c, ci) => {
        const ranked = this.rank(this.list(c.chat), pq, ci === 0 ? opts : Object.assign({}, opts, { from: 0, to: 0 }));
        const top = ranked.length ? ranked[0].score : 1;
        for (const d of ranked) all.push(Object.assign(d, { c, ci, rel: d.score / top }));   // điểm BM25 giữa các chat không cùng thang → so theo tỉ lệ trong từng chat
      });
      all.sort((a, b) => (b.ci === 0 ? b.score + 0.5 : b.score * 0.8) - (a.ci === 0 ? a.score + 0.5 : a.score * 0.8));
      return all;
    };
    let all = run();
    if (!all.length && pq.terms.length) {   // không thấy → thử sửa từ gõ sai / gần đúng rồi tìm lại
      const fx = this.fuzzyFix(chats.map(c => this.list(c.chat)), pq.terms);
      if (Object.keys(fx).length) {
        pq = { terms: [...new Set(pq.terms.map(t => fx[t] || t))], phrases: pq.phrases };
        note = ` (không thấy đúng từ, đã tìm gần đúng: ${Object.entries(fx).map(([a, b]) => a + '→' + b).join(', ')})`;
        all = run();
      }
    }
    if (!all.length && pq.phrases.length) { pq = { terms: [...new Set([...pq.terms, ...this.toks(pq.phrases.join(' '))])], phrases: [] }; note = ' (không thấy nguyên cụm, đã tìm theo từng từ)'; all = run(); }
    if (!all.length) return { text: `Không thấy tin nào khớp "${query}". Thử: từ khoá NGẮN, đặc trưng (tên lệnh, file, IP, số, tên biến); bỏ bớt từ thường; hoặc scope="all" để tìm cả các đoạn chat trước.` };
    // gộp tin LIỀN NHAU của cùng chat (lệnh + kết quả) thành một mục để đỡ trùng
    const top = [], owner = new Map();
    for (const d of all) {
      const key = n => d.ci + ':' + n;
      const o = owner.get(key(d.n));
      if (o) { if (o.near.length < 3) o.near.push(d.n); continue; }   // tin kề bên tin đã chọn → ghi kèm số # thay vì liệt kê riêng
      if (top.length >= limit) continue;
      d.near = [];
      owner.set(key(d.n), d); owner.set(key(d.n - 1), d); owner.set(key(d.n + 1), d);
      top.push(d);
    }
    const shown = top.reduce((a, d) => a + 1 + d.near.length, 0);
    const lines = top.map(d => {
      const where = d.ci === 0 ? '' : `[chat ${d.c.id} «${clip(d.c.title || 'không tên', 40).split('\n')[0]}»] `;
      const hl = d.hits && d.hits.length ? ` [khớp: ${d.hits.slice(0, 5).join(', ')}]` : '';
      const nb = d.near.length ? ` (tin kề cũng khớp: ${d.near.sort((a, b) => a - b).map(n => '#' + n).join(', ')})` : '';
      return `${where}#${d.n} · ${this.time(d.m)} · ${this.who(d.m)}${d.m.folded ? ' (đã nén)' : ''}${hl}${nb}: ${this.snippet(d.raw, pq, 300)}`;
    });
    const more = all.length > shown ? `\n(còn ${all.length - shown} tin khớp yếu hơn — thêm từ khoá, lọc role/from/to, hoặc tăng limit)` : '';
    return { text: `${top.length} tin khớp nhất "${query}"${note} — đọc đủ: history_read from=<#> (đặt nhỏ hơn 1 để thấy cả lệnh đã chạy)${chats.length > 1 ? ', thêm chat=<id> nếu ở chat khác' : ''}; output dài thì thêm grep=<từ>:\n` + lines.join('\n') + more };
  },
  read(chat, from, count, grep) {
    const list = this.list(chat);
    if (!list.length) return { text: 'Đoạn chat này chưa có tin nào.', isError: true };
    let i = Math.max(1, Math.floor(+from) || 1); if (i > list.length) return { text: `Chỉ có ${list.length} tin (#1–#${list.length}).`, isError: true };
    const n = Math.max(1, Math.min(+count || 4, 20)), out = []; let total = 0, k = i;
    const g = grep ? this.parseQuery(String(grep)) : null, gt = g ? [...g.phrases, ...g.terms] : [];
    // grep: chỉ lấy các DÒNG chứa từ khoá (kèm 2 dòng trước/sau, có số dòng) — đọc được log/output rất dài mà không tràn ngữ cảnh
    const filt = s => {
      if (!gt.length) return null;
      const ls = String(s).split('\n'), keepL = new Set();
      ls.forEach((l, j) => { const nl = this.norm(l); if (gt.some(t => nl.includes(t))) for (let x = Math.max(0, j - 2); x <= Math.min(ls.length - 1, j + 2); x++) keepL.add(x); });
      if (!keepL.size) return '';
      const idx = [...keepL].sort((a, b) => a - b).slice(0, 120); let prev = -2; const res = [];
      for (const x of idx) { if (x !== prev + 1) res.push('…'); res.push(`${x + 1}: ${clip(ls[x], 400)}`); prev = x; }
      return res.join('\n');
    };
    const big = (s, lim) => s.length <= lim ? s : s.slice(0, Math.floor(lim * 0.7)) + `\n…[còn ${s.length - lim} ký tự ở giữa — thêm grep=<từ> để lọc đúng dòng cần]…\n` + s.slice(s.length - Math.floor(lim * 0.3));
    for (; k < i + n && k <= list.length; k++) {
      const m = list[k - 1]; if (m.hidden) continue;
      let t = (m.content || []).map(b => {
        const s = b.type === 'text' ? b.text : b.type === 'tool_use' ? `→ gọi ${b.name}(${clip(JSON.stringify(b.input || {}), 1500)})` : b.type === 'tool_result' ? textOf(b.content) : '';
        if (!s) return '';
        if (gt.length && s.length > 600) { const f = filt(s); return f === '' ? '' : (b.type === 'tool_result' ? `⇐ ${b.is_error ? '[LỖI] ' : ''}[lọc theo "${grep}"]\n` : '') + f; }
        return b.type === 'tool_result' ? `⇐ ${b.is_error ? '[LỖI] ' : ''}${big(s, 4000)}` : b.type === 'text' ? big(s, 6000) : s;
      }).filter(Boolean).join('\n');
      if (!t && gt.length) t = `(không có dòng nào chứa "${grep}")`;
      const block = `#${k} · ${this.time(m)} · ${this.who(m)}${m.folded ? ' (đã nén)' : ''}\n${t}`;
      if (total && total + block.length > 14000) break;
      out.push(block); total += block.length;
    }
    const more = k <= list.length ? `\n\n…còn tin #${k}–#${list.length}; gọi history_read from=${k} để đọc tiếp.` : '';
    return { text: out.join('\n\n────\n') + more };
  },
};

let _lastTap = { x: -999, y: -999, t: 0 };   // chống chạm-trùng (screen_tap)
const TOOLS = [
  {
    name: 'plan_write', icon: '🗂', custom: false,
    description: 'GỌI ĐẦU TIÊN cho mọi việc cần từ 3 lần dùng công cụ trở lên (cài đặt, viết/sửa code, tìm lỗi, tra cứu nhiều nguồn, thao tác nhiều bước…), TRƯỚC mọi công cụ khác. Chỉ bỏ qua khi trả lời ngay hoặc 1–2 thao tác. Viết 3–7 bước ngắn, mỗi bước là một kết quả kiểm chứng được (vd "Cài ffmpeg", "Chạy thử với 1 file", "Báo kết quả"). Hiện thành checklist cho người dùng và được lưu cùng đoạn chat để làm tiếp khi bị gián đoạn. Đang có kế hoạch mà cần thêm/sửa bước → dùng plan_step (add/text), KHÔNG lập lại kế hoạch. title: tên việc; steps: các bước.',
    input_schema: S({ title: { type: 'string' }, steps: { type: 'array', items: { type: 'string' } } }, ['steps']),
    label: i => i.title || `${(i.steps || []).length} bước`, verb: 'Lập kế hoạch', run: () => ({ text: '' }),
  },
  {
    name: 'plan_step', icon: '🗂',
    description: 'Cập nhật kế hoạch đang có, không cần lập lại: đánh dấu bước xong NGAY khi làm xong (index từ 1, done=true, note: kết quả ngắn); sửa lời một bước (index + text); thêm bước mới vào cuối (add: "nội dung bước"). Dùng add/text khi phát hiện việc mới hay đổi hướng giữa chừng.',
    input_schema: S({ index: { type: 'number' }, done: { type: 'boolean' }, note: { type: 'string' }, text: { type: 'string' }, add: { type: 'string' } }),
    label: i => { const n = planStepIndex(i); return i.add ? `thêm bước: ${clip(i.add, 40)}` : i.text ? `sửa bước ${n || '?'}` : `bước ${n || '?'}${i.done === false ? ' (chưa)' : ' ✓'}`; }, verb: 'Cập nhật bước', run: () => ({ text: '' }),
  },
  {
    name: 'define_tool', icon: '🧩',
    description: 'Tự tạo một công cụ MỚI dùng lại được, chạy bằng script Linux (bash) trong app. Sau khi tạo, công cụ xuất hiện ngay và bạn (hoặc lượt chat sau) gọi thẳng như công cụ có sẵn — khỏi lặp lại cả chuỗi lệnh. Dùng khi một thao tác sẽ làm nhiều lần. '
      + 'name: chữ thường a-z0-9_ (không trùng công cụ có sẵn). params: danh sách tham số, mỗi cái {name, type:"string|number|boolean", required, description}; trong script tham chiếu bằng biến $ARG_<name>. script: bash, in kết quả ra màn hình (stdout). '
      + 'Ví dụ: name="thoi_tiet", params=[{name:"thanh_pho",required:true}], script=`curl -s "wttr.in/$ARG_thanh_pho?format=3&lang=vi"`. Lần sau chỉ cần gọi thoi_tiet{thanh_pho:"Hà Nội"}.',
    input_schema: S({ name: { type: 'string' }, description: { type: 'string' }, params: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, type: { type: 'string' }, required: { type: 'boolean' }, description: { type: 'string' } }, required: ['name'] } }, script: { type: 'string' } }, ['name', 'description', 'script']),
    label: i => i.name, verb: 'Tạo công cụ',
    run: () => ({ text: '' }),   // xử lý riêng trong runTool (cần lưu settings)
  },
  {
    name: 'remove_tool', icon: '🧩',
    description: 'Xoá một công cụ tự tạo theo tên.',
    input_schema: S({ name: { type: 'string' } }, ['name']),
    label: i => i.name, verb: 'Xoá công cụ',
    run: () => ({ text: '' }),   // xử lý riêng trong runTool
  },
  {
    name: 'spawn_agent', icon: '🤖',
    description: 'Giao một VIỆC PHỤ trọn gói cho một AGENT CON chạy riêng, rồi nhận lại KẾT QUẢ GỌN. Agent con có đủ công cụ (bash, trình duyệt, file…) và dùng CHUNG Linux/thư mục với bạn, nhưng NGỮ CẢNH RIÊNG — hợp để: nghiên cứu/thu thập nhiều bước rồi tóm tắt, thử một hướng rủi ro, hoặc làm một nhánh việc độc lập mà KHÔNG làm rối ngữ cảnh chính của bạn. Mô tả task thật rõ, TỰ CHỨA (agent con không thấy hội thoại của bạn); đưa thông tin cần vào context. Nó trả về việc đã làm + kết quả. Dùng cho việc phụ gọn; đừng lồng quá sâu. Nhiều spawn_agent trong CÙNG một lượt chạy SONG SONG (số việc cùng lúc theo cài đặt, thừa thì xếp hàng). background=true: giao xong làm tiếp ngay, việc phụ chạy nền; khi xong kết quả tự báo vào hội thoại như lệnh chạy nền (xem sớm bằng agent_result).',
    input_schema: S({ task: { type: 'string' }, context: { type: 'string' }, max_steps: { type: 'integer' }, background: { type: 'boolean' } }, ['task']),
    label: i => (i.background ? '[nền] ' : '') + clip(i.task, 50), verb: 'Giao việc phụ', run: () => ({ text: '' }),
  },
  {
    name: 'agent_result', icon: '🤖',
    description: 'Xem trạng thái/kết quả các VIỆC PHỤ đã giao chạy nền (spawn_agent background=true). id: mã việc phụ (vd sa1), bỏ trống = tất cả. wait=true: chờ việc đó (hoặc tất cả) xong rồi trả kết quả. Thường không cần gọi: việc phụ xong sẽ tự báo vào hội thoại như lệnh chạy nền.',
    input_schema: S({ id: { type: 'string' }, wait: { type: 'boolean' } }),
    label: i => (i.id || 'tất cả') + (i.wait ? ' · chờ' : ''), verb: 'Kết quả việc phụ', run: () => ({ text: '' }),
  },
  {
    name: 'save_skill', icon: '📚',
    description: 'Lưu một KỸ NĂNG dùng lại: gói HƯỚNG DẪN (cách làm một loại việc, quy trình, lưu ý). Khác define_tool (một lệnh chạy ngay) — skill là KIẾN THỨC/quy trình bạn nạp khi gặp việc hợp. name: tên ngắn. when: khi nào dùng (một câu, để nhận ra lúc cần). instructions: các bước/lưu ý chi tiết. Dùng khi học được một quy trình đáng dùng lại nhiều lần.',
    input_schema: S({ name: { type: 'string' }, when: { type: 'string' }, instructions: { type: 'string' } }, ['name', 'instructions']),
    label: i => i.name, verb: 'Lưu kỹ năng', run: () => ({ text: '' }),
  },
  {
    name: 'use_skill', icon: '📚',
    description: 'Nạp HƯỚNG DẪN đầy đủ của một kỹ năng đã lưu (theo name trong "KỸ NĂNG CÓ SẴN" ở đầu prompt). Gọi khi gặp việc khớp một kỹ năng để làm theo đúng quy trình đã lưu.',
    input_schema: S({ name: { type: 'string' } }, ['name']),
    label: i => i.name, verb: 'Dùng kỹ năng', run: () => ({ text: '' }),
  },
  {
    name: 'remove_skill', icon: '📚',
    description: 'Xoá một kỹ năng đã lưu theo tên.',
    input_schema: S({ name: { type: 'string' } }, ['name']),
    label: i => i.name, verb: 'Xoá kỹ năng', run: () => ({ text: '' }),
  },
  {
    name: 'run_js', icon: '🛠', approve: true,
    description: 'TỰ SỬA CHÍNH MÌNH: chạy JavaScript ngay trong app (cùng ngữ cảnh giao diện) để tự kiểm tra và sửa lỗi của chính Octopus khi một việc không chạy được. Truy cập được window.Agent (TOOLS, TOOL, AgentRun, Linux, PROVIDERS…), window.Host (bridge xuống Android), document, localStorage. Trả về giá trị (được JSON hoá). Ví dụ xem công cụ đang có: `JSON.stringify(Agent.TOOLS.map(t=>t.name))`; sửa nóng một công cụ, thêm công cụ bằng Agent.TOOLS.push(...). Thay đổi bằng run_js chỉ áp dụng tới khi tắt app — muốn giữ lại thì dùng save_self_patch.',
    input_schema: S({ code: { type: 'string' } }, ['code']),
    label: i => clip(i.code, 60), verb: 'Chạy JS',
    run: () => ({ text: '' }),   // xử lý riêng trong runTool
  },
  {
    name: 'save_self_patch', icon: '🛠', approve: true,
    description: 'Lưu một BẢN VÁ cho chính Octopus: đoạn JavaScript được chạy lại mỗi lần mở app (cùng ngữ cảnh như run_js). Dùng để tự sửa/ghi đè hành vi, thêm công cụ… một cách LÂU DÀI (giữ qua khởi động lại). Cùng name = ghi đè bản vá cũ (đây là cách “sửa” bản vá). Giữ code ngắn gọn và tự bắt lỗi; bản vá lỗi sẽ bị bỏ qua chứ không làm hỏng app. Có thể tắt toàn bộ bản vá trong Cài đặt.',
    input_schema: S({ name: { type: 'string' }, code: { type: 'string' } }, ['name', 'code']),
    label: i => i.name, verb: 'Lưu bản vá',
    run: () => ({ text: '' }),   // xử lý riêng trong runTool
  },
  {
    name: 'remove_self_patch', icon: '🛠',
    description: 'Xoá một bản vá tự tạo theo tên.',
    input_schema: S({ name: { type: 'string' } }, ['name']),
    label: i => i.name, verb: 'Xoá bản vá',
    run: () => ({ text: '' }),   // xử lý riêng trong runTool
  },
  // ── TỰ SỬA MÃ NGUỒN APP (chỉ xuất hiện khi bật "Cho agent sửa mã nguồn app" trong Cài đặt) ──
  {
    name: 'app_src_list', icon: '🧬',
    description: 'Liệt kê các TỆP MÃ NGUỒN của chính app (app.js, agent.js, native.js, index.html, app.css…) để chuẩn bị đọc/sửa. Đây là mã nguồn THẬT của app (bản ghi được), sửa xong gọi app_reload để áp dụng.',
    input_schema: S({}), label: () => 'mã nguồn app', verb: 'Liệt kê mã nguồn', run: () => ({ text: '' }),
  },
  {
    name: 'app_src_read', icon: '🧬',
    description: 'Đọc một tệp mã nguồn của app (kèm số dòng). path: tên tệp như "app.js", "agent.js", "index.html", "app.css".',
    input_schema: S({ path: { type: 'string' } }, ['path']), label: i => i.path, verb: 'Đọc mã nguồn', run: () => ({ text: '' }),
  },
  {
    name: 'app_src_edit', icon: '🧬',
    description: 'Sửa mã nguồn app bằng cách thay old (khớp CHÍNH XÁC, duy nhất) bằng new trong một tệp. all=true để thay mọi chỗ. Sửa xong nhớ gọi app_reload. Hãy sửa cẩn thận — sai cú pháp có thể làm hỏng giao diện (app sẽ tự khôi phục bản gốc nếu không khởi động được).',
    input_schema: S({ path: { type: 'string' }, old: { type: 'string' }, new: { type: 'string' }, all: { type: 'boolean' } }, ['path', 'old', 'new']), label: i => i.path, verb: 'Sửa mã nguồn', run: () => ({ text: '' }),
  },
  {
    name: 'app_src_write', icon: '🧬',
    description: 'Ghi ĐÈ toàn bộ một tệp mã nguồn app bằng nội dung mới (hoặc tạo tệp mới). Dùng khi thêm tệp hoặc thay cả tệp. Sửa xong gọi app_reload. Cẩn thận cú pháp.',
    input_schema: S({ path: { type: 'string' }, content: { type: 'string' } }, ['path', 'content']), label: i => i.path, verb: 'Ghi mã nguồn', run: () => ({ text: '' }),
  },
  {
    name: 'app_src_delete', icon: '🧬',
    description: 'Xoá một tệp mã nguồn app theo tên. Cẩn thận.',
    input_schema: S({ path: { type: 'string' } }, ['path']), label: i => i.path, verb: 'Xoá tệp mã nguồn', run: () => ({ text: '' }),
  },
  {
    name: 'app_reload', icon: '🧬',
    description: 'Nạp lại giao diện app để ÁP DỤNG các thay đổi mã nguồn vừa sửa. Gọi SAU KHI đã sửa xong (và tự kiểm cú pháp). Lưu ý: nạp lại sẽ khởi động lại giao diện nên lượt hiện tại kết thúc tại đây — gọi cuối cùng.',
    input_schema: S({}), label: () => 'áp dụng', verb: 'Nạp lại app', run: () => ({ text: '' }),
  },
  {
    name: 'app_reset_source', icon: '🧬',
    description: 'KHÔI PHỤC mã nguồn app về bản gốc đi kèm APK (bỏ mọi chỉnh sửa). Dùng khi chỉnh sửa gây lỗi và muốn quay lại bản sạch. Sẽ nạp lại app.',
    input_schema: S({}), label: () => 'khôi phục gốc', verb: 'Khôi phục mã nguồn', run: () => ({ text: '' }),
  },
  {
    name: 'history_search', icon: '🧠',
    description: 'Tìm lại TIN NHẮN CŨ (không tin nào bị xoá, kể cả phần đã nén thành tóm tắt hoặc không còn gửi trong prompt). Dùng khi thiếu thông tin chính xác: lệnh đã chạy, kết quả/output, đường dẫn, IP, số liệu, điều người dùng đã nói. query: vài từ khoá NGẮN và ĐẶC TRƯNG (tên lệnh, file, IP, số, tên biến); có/không dấu đều được; khớp cả tiền tố (config ↔ configuration) và tự sửa từ gõ sai; "cụm trong ngoặc kép" = phải khớp nguyên cụm. Lọc thêm: role="user" (điều người dùng nói) / "agent" / "tool" (output lệnh); errors_only=true (chỉ lỗi); from/to = khoảng số tin #. scope: "chat" (mặc định) hoặc "all" (cả các đoạn chat trước). Trả về #số + đoạn trích quanh chỗ khớp nhiều nhất; sau đó dùng history_read để đọc đầy đủ.',
    input_schema: S({ query: { type: 'string' }, scope: { type: 'string', enum: ['chat', 'all'] }, limit: { type: 'number' }, role: { type: 'string', enum: ['any', 'user', 'agent', 'tool'] }, errors_only: { type: 'boolean' }, from: { type: 'number' }, to: { type: 'number' } }, ['query']),
    label: i => `"${clip(i.query, 50)}"${i.scope === 'all' ? ' · mọi chat' : ''}`, verb: 'Tìm tin cũ', run: () => ({ text: '' }),
  },
  {
    name: 'history_read', icon: '🧠',
    description: 'Đọc NGUYÊN VĂN các tin cũ theo số thứ tự (#n lấy từ history_search hoặc từ ghi chú tóm tắt "tin #a–#b"). from: số tin bắt đầu (đặt nhỏ hơn 1–2 để xem cả lệnh đã chạy trước kết quả); count: số tin (mặc định 4, tối đa 20); grep: chỉ lấy các DÒNG chứa từ này (kèm 2 dòng trước/sau, có số dòng) — dùng cho log/output rất dài; chat: id đoạn chat khác (chỉ khi history_search trả về từ chat khác).',
    input_schema: S({ from: { type: 'number' }, count: { type: 'number' }, grep: { type: 'string' }, chat: { type: 'string' } }, ['from']),
    label: i => `#${i.from}${i.count ? '–#' + (+i.from + +i.count - 1) : ''}${i.chat ? ' · ' + i.chat : ''}`, verb: 'Đọc lại tin cũ', run: () => ({ text: '' }),
  },
  {
    name: 'memory_save', icon: '🧠',
    description: 'Ghi nhớ LÂU DÀI, dùng được ở các phiên chat sau (khác history_search chỉ trong lịch sử một đoạn chat). Dùng khi gặp: sở thích/yêu cầu lặp lại của người dùng (kind="pref"), một sự thật ổn định đáng nhớ (kind="fact"), một cách làm hiệu quả (kind="success"), hoặc một lỗi/bài học để lần sau tránh (kind="error"). text: nội dung ngắn gọn, TỰ CHỨA (người đọc sau không có ngữ cảnh). tags: vài từ khoá để tìm lại.',
    input_schema: S({ kind: { type: 'string', enum: ['pref', 'fact', 'success', 'error', 'note'] }, text: { type: 'string' }, tags: { type: 'array', items: { type: 'string' } } }, ['text']),
    label: i => clip(i.text, 50), verb: 'Ghi nhớ', run: () => ({ text: '' }),
  },
  {
    name: 'memory_search', icon: '🧠',
    description: 'Tìm trong TRÍ NHỚ LÂU DÀI (các ghi nhớ từ những phiên trước) theo từ khoá. Dùng khi muốn kiểm tra đã biết gì về việc/người dùng này từ trước. Các ghi nhớ liên quan còn được TỰ nạp vào đầu mỗi việc, nên chỉ cần gọi khi muốn tra thêm.',
    input_schema: S({ query: { type: 'string' }, limit: { type: 'number' } }, ['query']),
    label: i => `"${clip(i.query, 40)}"`, verb: 'Tra trí nhớ', run: () => ({ text: '' }),
  },
  {
    name: 'memory_forget', icon: '🧠',
    description: 'Xoá ghi nhớ lâu dài: theo id (lấy từ memory_search) hoặc theo query (xoá mọi ghi nhớ chứa chuỗi đó). Dùng khi một ghi nhớ đã sai hoặc lỗi thời.',
    input_schema: S({ id: { type: 'string' }, query: { type: 'string' } }),
    label: i => i.id || i.query || '', verb: 'Quên', run: () => ({ text: '' }),
  },
  {
    name: 'ask_user', icon: '💬',
    description: 'Hỏi người dùng khi bạn cần thông tin hoặc một quyết định mà bạn không tự quyết được: thông tin đăng nhập (tài khoản, mật khẩu, mã OTP), lựa chọn giữa nhiều phương án, xác nhận một việc quan trọng, hay bất cứ dữ liệu nào chỉ người dùng mới biết. ' +
      'type="password" cho dữ liệu nhạy cảm (mật khẩu, mã OTP, token): giá trị KHÔNG hiện cho bạn và KHÔNG lưu lại — bạn chỉ nhận một token, truyền token đó vào ô text của browser_type để điền vào trang (token tự thay bằng giá trị thật). ' +
      'type="choice" kèm options để người dùng chọn nhanh. Dùng khi thật sự cần; đừng hỏi những gì bạn tự làm được.',
    input_schema: S({ question: { type: 'string' }, type: { type: 'string', enum: ['text', 'password', 'choice'] }, options: { type: 'array', items: { type: 'string' } }, placeholder: { type: 'string' } }, ['question']),
    label: i => clip(i.question, 60), verb: 'Hỏi bạn',
    run: () => ({ text: '' }),   // xử lý riêng trong runTool (cần giao diện hỏi)
  },
  {
    name: 'bash', icon: '⌨️', approve: true,
    description: 'Chạy lệnh bash trong môi trường Linux (Alpine) tích hợp ngay trong app trên điện thoại người dùng — đây là terminal của bạn. Không có stdin, có timeout. Thư mục hiện tại được giữ giữa các lần gọi trong cùng đoạn chat. Cài phần mềm bằng `apk add <gói>`.',
    input_schema: S({ command: { type: 'string', description: 'Lệnh bash' }, timeout_sec: { type: 'integer', description: 'Giới hạn giây (mặc định theo cài đặt, tối đa 1800)' } }, ['command']),
    label: i => i.command ? String(i.command).split('\n')[0] : 'Chạy lệnh',
    verb: 'Chạy lệnh',
    async run(chat, i) {
      const t = i.timeout_sec ? capTimeout(+i.timeout_sec) : defTimeout();
      const r = await runShell(chat, i.command, t);
      let err = r.stderr || '';
      const m = err.match(/\n?@@OCTO_CWD@@([^\n]*)\n?$/);
      if (m) { chat.cwd = m[1] || chat.cwd; err = err.slice(0, m.index); }
      const code = r.exitCode;
      let out = (r.stdout || '').replace(/\n$/, '');
      let text = out;
      if (err.trim()) text += (text ? '\n' : '') + '[stderr]\n' + err.replace(/\n$/, '');
      if (code === 124) text += `\n[đã dừng: quá ${t} giây]`;
      else if (code !== 0) text += `\n[exit code ${code}]`;
      if (r.cancelled) text += '\n[đã huỷ]';
      if (r.truncated) text = '[đầu ra quá dài — chỉ giữ ~256KB cuối]\n' + text;
      return { text: clip(text || '(không có đầu ra)', 60000), isError: false, view: { kind: 'term', cmd: i.command, out, err, code, cwd: chat.cwd } };
    },
  },
  {
    name: 'android_shell', icon: '📱',
    description: 'Chạy lệnh trong shell Android THẬT của điện thoại (toybox: pm, am, cmd, settings, dumpsys, input, screencap, logcat, getprop, svc…), KHÔNG phải Linux tích hợp. ' +
      'root=true để chạy với quyền root (qua su — chỉ khi máy đã root và người dùng đã cấp quyền): toàn quyền /system, /data, dữ liệu của app khác, bật/tắt app, sửa cài đặt hệ thống. ' +
      'Thư mục hiện tại được giữ giữa các lần gọi. Bộ nhớ máy ở /sdcard. Thao tác nguy hiểm (xoá, sửa /system, gỡ app) phải hỏi người dùng trước.',
    input_schema: S({ command: { type: 'string' }, root: { type: 'boolean', description: 'chạy bằng su (root)' }, timeout_sec: { type: 'integer' } }, ['command']),
    approveKey: i => i.root ? 'android_shell:root' : 'android_shell',
    needsApproval: (i, settings) => i.root ? !settings.rootAuto : settings.permission !== 'auto',
    label: i => i.command ? String(i.command).split('\n')[0] : '',
    verb: i => i.root ? 'Root #' : 'Android',
    async run(chat, i) {
      if (i.root) {
        const rs = Host.rootStatus();
        if (!rs.granted) return { text: rs.rooted ? 'Chưa được cấp quyền root. Nhờ người dùng vào Cài đặt › Quyền root để cấp.' : 'Máy này chưa root (không có su). Dùng android_shell không root hoặc cách khác.', isError: true };
      }
      const t = i.timeout_sec ? capTimeout(+i.timeout_sec) : defTimeout();
      const key = i.root ? 'rcwd' : 'acwd';
      const inner = `${i.command}\n__octo_rc=$?\nprintf '\\n@@OCTO_CWD@@%s\\n' "$PWD" >&2\nexit $__octo_rc`;
      const p = Host.android(inner, [], { cwd: chat[key] || (i.root ? '/' : '/sdcard'), timeoutSec: t, root: !!i.root });
      const r = await Linux.await(p, t, chat.id);
      let err = r.stderr || '';
      const m = err.match(/\n?@@OCTO_CWD@@([^\n]*)\n?$/);
      if (m) { chat[key] = m[1] || chat[key]; err = err.slice(0, m.index); }
      const out = (r.stdout || '').replace(/\n$/, '');
      let text = out;
      if (err.trim()) text += (text ? '\n' : '') + '[stderr]\n' + err.replace(/\n$/, '');
      if (r.exitCode === 124 || r.exitCode === 143) text += `\n[đã dừng: quá ${t} giây]`;
      else if (r.exitCode !== 0) text += `\n[exit code ${r.exitCode}]`;
      return { text: clip(text || '(không có đầu ra)', 60000), view: { kind: 'term', cmd: i.command, out, err, code: r.exitCode, cwd: chat[key], root: !!i.root } };
    },
  },
  {
    name: 'read_file', icon: '📄',
    description: 'Đọc file văn bản trong Linux tích hợp (đánh số dòng). Đường dẫn tương đối tính từ thư mục hiện tại; ~ là /root.',
    input_schema: S({ path: { type: 'string' }, start_line: { type: 'integer' }, max_lines: { type: 'integer', description: 'mặc định 400' } }, ['path']),
    label: i => i.path, verb: 'Đọc',
    async run(chat, i) {
      const p = Linux.resolve(chat, i.path), s = Math.max(1, +i.start_line || 1), n = Math.max(1, Math.min(+i.max_lines || 400, 3000));
      const awk = 'NR>=s && NR<e { l=$0; if (length(l)>2000) l=substr(l,1,2000) "…"; printf "%6d\\t%s\\n", NR, l } END { printf "@@TOTAL@@%d\\n", NR > "/dev/stderr" }';
      const script = 'f="$1"; [ -e "$f" ] || { echo "Không tồn tại: $f" >&2; exit 2; }; [ -d "$f" ] && { echo "Đây là thư mục: $f" >&2; exit 2; }; ' +
        'a=$(head -c 4000 "$f" | wc -c); b=$(head -c 4000 "$f" | tr -d "\\000" | wc -c); if [ "$a" != "$b" ]; then echo "File nhị phân ($(wc -c < "$f") byte)" >&2; exit 3; fi; awk -v s="$2" -v e="$3" "$4" "$f"';
      const r = await Linux.run(script, [p, s, s + n, awk], { owner: chat.id, timeoutSec: 60 });
      if (r.exitCode) return { text: (r.stderr || 'Lỗi đọc file').trim(), isError: true };
      const total = +((r.stderr || '').match(/@@TOTAL@@(\d+)/) || [])[1] || 0;
      let text = r.stdout || '(file trống)';
      if (total >= s + n) text += `\n… (file có ${total} dòng; đọc tiếp với start_line=${s + n})`;
      return { text: clip(text, 80000), view: { kind: 'code', path: p, body: r.stdout } };
    },
  },
  {
    name: 'show_media', icon: '🎞',
    description: 'HIỆN ảnh, video hoặc âm thanh NGAY TRONG KHUNG CHAT cho người dùng xem/nghe (chạm để phóng to hoặc phát, có nút lưu về máy). Nhận đường dẫn tệp (Linux tích hợp như ~/out.png, hoặc /sdcard/Download/a.mp4) hoặc link http(s). Dùng khi đã tạo, tải về hoặc tìm được ảnh/video mà người dùng muốn xem. Không dùng để TỰ xem ảnh (việc đó là view_image). Mỗi lần một tệp; nhiều tệp thì gọi nhiều lần.',
    input_schema: S({ src: { type: 'string', description: 'đường dẫn tệp hoặc link http(s)' }, caption: { type: 'string', description: 'chú thích ngắn (tuỳ chọn)' } }, ['src']),
    label: i => String(i.src || '').split(/[/?#]/).filter(Boolean).pop() || '', verb: 'Hiện',
    async run(chat, i) {
      const src = String(i.src || '').trim(); const caption = String(i.caption || '').trim().slice(0, 200);
      if (!src) return { text: 'Thiếu src (đường dẫn tệp hoặc link).', isError: true };
      if (/^https?:\/\//i.test(src)) {
        const kind = mediaKindOf(src) || 'image';
        return { text: `Đã hiện ${kind === 'video' ? 'video' : kind === 'audio' ? 'âm thanh' : 'ảnh'} từ link trong khung chat.`, view: { kind: 'media', src, media: kind, caption } };
      }
      const p = Linux.resolve(chat, src);
      const kind = mediaKindOf(p);
      if (!kind) return { text: `"${p}" không phải ảnh, video hay âm thanh (đuôi tệp hỗ trợ: png jpg gif webp bmp svg, mp4 webm mkv mov 3gp, mp3 m4a aac ogg wav flac).`, isError: true };
      let info = Host.mediaInfo(p);
      if (!info) { const m = p.match(/^\/storage\/emulated\/0(\/.*)$/); if (m) info = Host.mediaInfo('/sdcard' + m[1]); }
      if (!info) return { text: 'Không tìm thấy tệp: ' + p, isError: true };
      return { text: `Đã hiện ${kind === 'video' ? 'video' : kind === 'audio' ? 'âm thanh' : 'ảnh'} ${p} trong khung chat.`, view: { kind: 'media', src: p, media: kind, caption } };
    },
  },
  {
    name: 'view_image', icon: '🖼',
    description: 'NHÌN/ĐỌC nội dung một file ảnh ở đường dẫn. Khi người dùng đưa đường dẫn một ảnh (vd /sdcard/… hay /storage/emulated/0/…) và muốn bạn xem hoặc đọc chữ trong ảnh, hãy GỌI NGAY công cụ này với đúng đường dẫn đó. TUYỆT ĐỐI KHÔNG tự làm bằng tay: không ls/cp/copy file, KHÔNG tự `apk add tesseract`, KHÔNG tự chạy `tesseract`/OCR. Công cụ tự tìm file, tự thu nhỏ, và lo HẾT: nếu model có thị giác thì trả ảnh để bạn xem; nếu model không xem được ảnh thì nó TỰ cài tesseract + chạy OCR và trả chữ cho bạn. Đây là cách duy nhất và nhanh nhất để xem/đọc một ảnh ở đường dẫn — chỉ một bước.',
    input_schema: S({ path: { type: 'string' } }, ['path']),
    label: i => (i.path || '').split('/').pop(), verb: 'Xem ảnh',
    async run(chat, i) {
      const p0 = Linux.resolve(chat, i.path);
      // Thử cả ánh xạ Android: /storage/emulated/0 ↔ /sdcard (proot thường mount /sdcard)
      const cands = [p0];
      let mm = p0.match(/^\/storage\/emulated\/0(\/.*)?$/); if (mm) cands.push('/sdcard' + (mm[1] || ''));
      mm = p0.match(/^\/sdcard(\/.*)?$/); if (mm) cands.push('/storage/emulated/0' + (mm[1] || ''));
      const fr = await Linux.run('for f in "$@"; do [ -e "$f" ] && { echo "$f"; exit 0; }; done; exit 2', cands, { owner: chat.id, timeoutSec: 20 });
      if (fr.exitCode) return { text: 'Không tìm thấy ảnh: ' + p0, isError: true };
      const p = (fr.stdout || '').trim() || p0;
      const szr = await Linux.run('wc -c < "$1"', [p], { owner: chat.id, timeoutSec: 30 });
      const sz = +(szr.stdout || '0').trim() || 0;
      if (sz > 25 * 1048576) return { text: `Ảnh quá lớn (${Math.round(sz / 1048576)}MB) để xem.`, isError: true };
      // Model có thị giác → trả ảnh để xem. Chỉ khi model KHÔNG xem được ảnh (noVision / đã học) mới OCR đọc chữ (khỏi chậm cho model thị giác).
      if (modelBlind(chat)) {
        let ocr = '';
        if (typeof ocrImage === 'function') { try { ocr = ((await ocrImage(p)) || '').trim(); } catch (e) {} }
        if (ocr) return { text: `Chữ đọc được trong ảnh (OCR, vì model không xem trực tiếp được ảnh):\n${ocr}` };
        // Không đọc được chữ và model mù → NÓI THẲNG để agent báo người dùng, không đoán.
        return { text: `Không đọc được chữ trong ảnh và model này KHÔNG có thị giác → bạn không thực sự xem được ảnh ${p}. Hãy nói thẳng với người dùng là không xem được nội dung ảnh (nhờ họ mô tả hoặc gửi lại), TUYỆT ĐỐI không đoán/bịa nội dung ảnh.`, isError: true };
      }
      const CH = 150000, n = Math.max(1, Math.ceil((sz || 1) / CH)); let raw = '';
      for (let k = 0; k < n; k++) {
        const r = await Linux.run(`dd if="$1" bs=${CH} skip=${k} count=1 2>/dev/null | base64 | tr -d '\\n'`, [p], { owner: chat.id, timeoutSec: 60 });
        if (r.exitCode) break; const part = (r.stdout || '').trim(); raw += part; if (part.length < 4) break;
      }
      if (!raw) return { text: 'Không đọc được ảnh: ' + p, isError: true };
      let b64 = raw;
      try {   // nén bằng canvas cho nhẹ (WebView có DOM)
        const ext = (p.split('.').pop() || '').toLowerCase();
        const srcMime = ext === 'png' ? 'png' : ext === 'webp' ? 'webp' : ext === 'gif' ? 'gif' : 'jpeg';
        const small = await shrinkImageB64(raw, `image/${srcMime}`, 1400, 0.72);
        if (small) b64 = small;
      } catch (e) {}
      return { text: `Đã nạp ảnh ${p} để xem.`, image: b64, view: { kind: 'image', data: b64 } };
    },
  },
  {
    name: 'open_app', icon: '📲',
    description: 'MỞ một app hoặc màn hình Cài đặt bằng Intent — CHẠY ĐƯỢC KHÔNG CẦN ROOT (dùng cái này thay cho android_shell "am start"/"monkey"/"svc" vì chúng bị CHẶN QUYỀN khi máy không root). app: tên gói (vd com.android.settings), một action (android.settings.BLUETOOTH_SETTINGS), hoặc từ khoá: settings/bluetooth/wifi/location/display/sound/nfc/airplane/mạng, hoặc TÊN app (vd "Zalo"). Sau khi mở, chờ ~1s rồi screen_read để xem rồi screen_tap vào công tắc/nút.',
    input_schema: S({ app: { type: 'string' } }, ['app']),
    label: i => i.app, verb: 'Mở app',
    async run(chat, i) {
      const target = String(i.app || '');
      // XIN QUYỀN CHỤP TRƯỚC KHI MỞ APP — lúc này Octopus còn ở TRƯỚC nên hộp xin quyền hiện SẠCH và không treo
      // (xin SAU khi đã vào game thì Octopus ở nền → hộp khó hiện + dễ treo). Chỉ xin 1 lần/phiên, chỉ khi bật tính năng chụp.
      if (SETTINGS.a11yControl && SETTINGS.screenCap && (!Host.capStatus || !Host.capStatus()) && !chat._capAsked) {
        chat._capAsked = true;
        try { await Host.capRequest(); } catch (e) {}
      }
      const ok = Host.call('appLaunch', target);
      const capOk = Host.capStatus && Host.capStatus();
      return { text: ok ? `Đã mở "${target}". Chờ ~1s rồi ${capOk ? 'screen_shot để NHÌN màn hình' : 'screen_read (nếu rỗng vì game SurfaceView thì cần quyền chụp — nhờ người dùng cấp rồi mới tiếp)'} , sau đó screen_tap vào mục cần.` : `Không mở được "${target}" — thử đúng tên gói (vd com.android.settings) hoặc từ khoá settings/bluetooth/wifi/…`, isError: !ok };
    },
  },
  {
    name: 'screen_read', icon: '📜',
    description: 'ĐỌC giao diện màn hình điện thoại hiện tại qua Trợ năng (không cần root): trả danh sách phần tử (chữ/mô tả/loại/bấm được) kèm toạ độ [trái,trên,phải,dưới] px. Dùng để BIẾT trên màn hình có gì và lấy toạ độ để screen_tap. Chạm vào TÂM phần tử = trung điểm hộp.',
    input_schema: S({ max: { type: 'number' } }, []),
    label: () => '', verb: 'Đọc màn hình',
    async run(chat, i) {
      if (!Host.a11y || !Host.a11y.on()) return { text: 'Dịch vụ Trợ năng của Octopus chưa bật. Vào Cài đặt → Điều khiển điện thoại → bật “Điều khiển bằng Trợ năng”, rồi bật Octopus trong Cài đặt Trợ năng của hệ thống.', isError: true };
      const d = Host.a11y.dump(+i.max || 120), nodes = (d && d.nodes) || [];
      if (!nodes.length) return { text: d && d.error ? 'Không đọc được màn hình: ' + d.error : 'Màn hình không có phần tử đọc được.', isError: !!(d && d.error) };
      const lines = nodes.map(n => `[${n.i}] ${n.click ? '(bấm) ' : ''}${n.edit ? '(nhập) ' : ''}${n.cls || ''} «${n.text || n.desc || ''}» @${(n.b || []).join(',')}`);
      return { text: `Màn hình ${d.w}×${d.h}px — ${nodes.length} phần tử (toạ độ [trái,trên,phải,dưới]; chạm tâm bằng screen_tap):\n` + lines.join('\n'), view: { kind: 'code', path: 'screen-ui', body: lines.join('\n').slice(0, 6000) } };
    },
  },
  {
    name: 'screen_tap', icon: '👆',
    description: 'CHẠM màn hình điện thoại tại toạ độ (x,y) pixel, gốc trên-trái. Lấy toạ độ từ screen_read (tâm phần tử). Không cần root.',
    input_schema: S({ x: { type: 'number' }, y: { type: 'number' } }, ['x', 'y']),
    label: i => `(${Math.round(i.x)}, ${Math.round(i.y)})`, verb: 'Chạm',
    async run(chat, i) {
      if (!Host.a11y || !Host.a11y.on()) return { text: 'Trợ năng chưa bật (Cài đặt → Điều khiển điện thoại).', isError: true };
      if (i.x == null || i.y == null) return { text: 'Thiếu toạ độ x, y.', isError: true };
      const now = Date.now();
      // Chống chạm-TRÙNG: cùng chỗ trong ~1.1s → bỏ qua để KHÔNG chạm 2 lần ngoài ý muốn (mua/gửi/bật-tắt 2 lần)
      if (Math.abs(+i.x - _lastTap.x) < 14 && Math.abs(+i.y - _lastTap.y) < 14 && now - _lastTap.t < 1100) {
        return { text: `Đã chạm (${Math.round(i.x)}, ${Math.round(i.y)}) cách đây ${((now - _lastTap.t) / 1000).toFixed(1)}s rồi — BỎ QUA lần chạm trùng này (tránh chạm 2 lần). Nếu lần trước trượt, hãy screen_read/screen_shot kiểm tra rồi mới chạm tiếp.` };
      }
      _lastTap = { x: +i.x, y: +i.y, t: now };
      const ok = Host.a11y.tap(+i.x, +i.y);
      return { text: ok ? `Đã chạm MỘT lần tại (${Math.round(i.x)}, ${Math.round(i.y)}). Dùng screen_read/screen_shot để xem kết quả trước khi chạm tiếp.` : 'Chạm thất bại.', isError: !ok };
    },
  },
  {
    name: 'screen_swipe', icon: '↔',
    description: 'VUỐT màn hình từ (x1,y1) đến (x2,y2) trong duration mili-giây (mặc định 300). Dùng để cuộn, kéo, chuyển trang. Không cần root.',
    input_schema: S({ x1: { type: 'number' }, y1: { type: 'number' }, x2: { type: 'number' }, y2: { type: 'number' }, duration: { type: 'number' } }, ['x1', 'y1', 'x2', 'y2']),
    label: () => '', verb: 'Vuốt',
    async run(chat, i) {
      if (!Host.a11y || !Host.a11y.on()) return { text: 'Trợ năng chưa bật (Cài đặt → Điều khiển điện thoại).', isError: true };
      const ok = Host.a11y.swipe(+i.x1, +i.y1, +i.x2, +i.y2, +i.duration || 300);
      return { text: ok ? 'Đã vuốt.' : 'Vuốt thất bại.', isError: !ok };
    },
  },
  {
    name: 'screen_input', icon: '⌨',
    description: 'GÕ chữ vào ô nhập đang có tiêu điểm trên màn hình (hãy screen_tap vào ô trước). append=true để nối thêm vào chữ sẵn có. Không cần root.',
    input_schema: S({ text: { type: 'string' }, append: { type: 'boolean' } }, ['text']),
    label: i => clip(String(i.text || ''), 30), verb: 'Gõ chữ',
    async run(chat, i) {
      if (!Host.a11y || !Host.a11y.on()) return { text: 'Trợ năng chưa bật (Cài đặt → Điều khiển điện thoại).', isError: true };
      const ok = Host.a11y.text(String(i.text == null ? '' : i.text), !!i.append);
      return { text: ok ? 'Đã gõ chữ.' : 'Gõ thất bại — hãy screen_tap vào ô nhập trước rồi thử lại.', isError: !ok };
    },
  },
  {
    name: 'screen_key', icon: '🔘',
    description: 'Bấm PHÍM hệ thống: back (quay lại), home (màn hình chính), recents (ứng dụng gần đây), notifications (mở thanh thông báo). Không cần root.',
    input_schema: S({ button: { type: 'string', enum: ['back', 'home', 'recents', 'notifications'] } }, ['button']),
    label: i => i.button || 'back', verb: 'Bấm phím',
    async run(chat, i) {
      if (!Host.a11y || !Host.a11y.on()) return { text: 'Trợ năng chưa bật (Cài đặt → Điều khiển điện thoại).', isError: true };
      const ok = Host.a11y.global(i.button || 'back');
      return { text: ok ? `Đã bấm ${i.button || 'back'}.` : 'Bấm phím thất bại.', isError: !ok };
    },
  },
  {
    name: 'screen_shot', icon: '📸',
    description: 'CHỤP màn hình điện thoại hiện tại để NHÌN (ảnh gửi cho model có thị giác). scale = phần trăm thu nhỏ (mặc định 60). Dùng khi cần thấy giao diện trực quan; nếu model không có thị giác thì dùng screen_read. Không cần root.',
    input_schema: S({ scale: { type: 'number' } }, []),
    label: () => '', verb: 'Chụp màn hình',
    async run(chat, i) {
      if (modelBlind(chat)) return { text: 'Model này KHÔNG có thị giác nên ảnh chụp vô ích — dùng screen_read để đọc giao diện dạng chữ.', isError: true };
      if (!Host.capStatus || !Host.capStatus()) {
        // KHÔNG tự bật hộp xin quyền ở đây (lúc này thường đã vào game, Octopus ở nền → bật hộp sẽ TREO).
        // Quyền chụp phải được xin TRƯỚC khi mở app (xem tool open_app). Ở đây chỉ báo để agent dừng/đổi cách.
        return { text: 'Chưa có quyền chụp màn hình (và không thể xin lúc đang ở trong app khác — dễ treo). ĐỪNG gọi screen_shot lại. Dùng screen_read; nếu rỗng (game SurfaceView) thì gọi ask_user nhờ người dùng về Octopus bấm dải "📱 Điều khiển điện thoại → Cấp quyền chụp" rồi mở lại. ĐỪNG dùng screencap/dumpsys qua shell (bị chặn khi không root).', isError: true };
      }
      const r = await Host.capShot(+i.scale || 70);
      if (!r || !r.ok) return { text: 'Chụp màn hình thất bại: ' + ((r && r.error) || '?') + '. ĐỪNG lùi về screencap/dumpsys (bị chặn) — nhờ người dùng cấp lại quyền chụp.', isError: true };
      const sx = r.rw && r.w ? (r.rw / r.w) : 1, sy = r.rh && r.h ? (r.rh / r.h) : 1;
      const note = (r.rw && Math.abs(sx - 1) > 0.02)
        ? ` Ảnh ${r.w}×${r.h} là màn hình THẬT ${r.rw}×${r.rh} thu nhỏ. Toạ độ để screen_tap tính trên MÀN HÌNH THẬT: nhân toạ độ bạn thấy trên ảnh với ${sx.toFixed(2)} (x) và ${sy.toFixed(2)} (y).`
        : '';
      return { text: `Ảnh màn hình (${r.w}×${r.h}).${note}`, image: r.image, view: { kind: 'image', data: r.image } };
    },
  },
  {
    name: 'read_doc', icon: '📑',
    description: 'Trích VĂN BẢN từ tài liệu: PDF, Word (.docx), Excel (.xlsx), PowerPoint (.pptx), CSV hoặc file văn bản — ở đường dẫn (Linux tích hợp hoặc /sdcard). Tự chọn cách đọc theo định dạng (PDF tự cài poppler nếu cần; docx/xlsx/pptx đọc trực tiếp). Dùng khi cần đọc NỘI DUNG tài liệu (read_file chỉ cho văn bản thuần). PDF scan ảnh thì dùng view_image để OCR.',
    input_schema: S({ path: { type: 'string' }, max_chars: { type: 'integer' } }, ['path']),
    label: i => i.path, verb: 'Đọc tài liệu',
    async run(chat, i) {
      const p = Linux.resolve(chat, String(i.path || ''));
      const script = `f="$1"
test -f "$f" || { echo "__NOFILE__"; exit 0; }
low=$(printf '%s' "$f" | tr 'A-Z' 'a-z')
case "$low" in
 *.pdf) command -v pdftotext >/dev/null 2>&1 || apk add --no-cache poppler-utils >/dev/null 2>&1; pdftotext -layout "$f" - 2>/dev/null ;;
 *.docx) unzip -p "$f" word/document.xml 2>/dev/null | sed -e 's/<\\/w:p>/\\n/g' -e 's/<[^>]*>//g' ;;
 *.xlsx) unzip -p "$f" xl/sharedStrings.xml 2>/dev/null | sed -e 's/<\\/t>/\\n/g' -e 's/<[^>]*>//g' ;;
 *.pptx) unzip -p "$f" 'ppt/slides/slide*.xml' 2>/dev/null | sed -e 's/<\\/a:p>/\\n/g' -e 's/<[^>]*>//g' ;;
 *) cat "$f" ;;
esac`;
      const r = await Linux.run(script, [p], { owner: chat.id, timeoutSec: 300 });
      let out = (r.stdout || '').replace(/\n{3,}/g, '\n\n').trim();
      if (out.startsWith('__NOFILE__')) return { text: `Không thấy file: ${p}`, isError: true };
      if (!out) return { text: `Không trích được văn bản từ ${i.path} (có thể PDF scan ảnh → dùng view_image để OCR, hoặc định dạng chưa hỗ trợ).`, isError: false };
      return { text: clip(`[${i.path}]\n` + out, Math.min(+i.max_chars || 40000, 120000)), isError: false, view: { kind: 'code', path: i.path, body: out.slice(0, 6000) } };
    },
  },
  {
    name: 'write_file', icon: '📝', approve: true,
    description: 'Tạo hoặc ghi đè file trong Linux tích hợp với toàn bộ nội dung. Tự tạo thư mục cha.',
    input_schema: S({ path: { type: 'string' }, content: { type: 'string' } }, ['path', 'content']),
    label: i => i.path, verb: 'Ghi',
    async run(chat, i) {
      const p = Linux.resolve(chat, i.path);
      const r = await Linux.run('mkdir -p -- "$(dirname -- "$1")" && base64 -d > "$1" && wc -c < "$1"', [p], { owner: chat.id, timeoutSec: 60, stdin: b64encode(i.content == null ? '' : i.content) });
      if (r.exitCode) return { text: (r.stderr || 'Ghi thất bại').trim(), isError: true };
      return { text: `Đã ghi ${(r.stdout || '').trim()} byte vào ${p}`, view: { kind: 'code', path: p, body: i.content } };
    },
  },
  {
    name: 'edit_file', icon: '✏️', approve: true,
    description: 'Sửa file bằng cách thay old_str (phải khớp chính xác và duy nhất) bằng new_str. Dùng replace_all=true để thay mọi chỗ.',
    input_schema: S({ path: { type: 'string' }, old_str: { type: 'string' }, new_str: { type: 'string' }, replace_all: { type: 'boolean' }, edits: { type: 'array', description: 'Nhiều chỗ sửa trong CÙNG file, áp dụng lần lượt, tất cả hoặc không: [{old_str, new_str, replace_all}]', items: { type: 'object', properties: { old_str: { type: 'string' }, new_str: { type: 'string' }, replace_all: { type: 'boolean' } }, required: ['old_str', 'new_str'] } } }, ['path']),
    label: i => i.path, verb: 'Sửa',
    async run(chat, i) {
      const p = Linux.resolve(chat, i.path);
      const r = await Linux.run('[ -f "$1" ] || { echo "Không tồn tại: $1" >&2; exit 2; }; base64 "$1" | tr -d "\\n"', [p], { owner: chat.id, timeoutSec: 60 });
      if (r.exitCode) return { text: (r.stderr || 'Không đọc được file').trim(), isError: true };
      if (r.truncated) return { text: 'File quá lớn để sửa bằng edit_file (>180KB). Dùng bash (sed/python) thay thế.', isError: true };
      const src = b64decode(r.stdout || '');
      // bản 232 · nâng cấp: nhận nhiều chỗ sửa (edits[]) trong một lần, áp dụng tất cả hoặc không gì cả
      const list = Array.isArray(i.edits) && i.edits.length ? i.edits : [{ old_str: i.old_str, new_str: i.new_str, replace_all: i.replace_all }];
      let out = src, total = 0;
      for (let k = 0; k < list.length; k++) {
        const e = list[k] || {}, tag = list.length > 1 ? `Sửa #${k + 1}: ` : '';
        if (typeof e.old_str !== 'string' || typeof e.new_str !== 'string') return { text: tag + 'Thiếu old_str/new_str.', isError: true };
        const count = e.old_str ? out.split(e.old_str).length - 1 : 0;
        if (!count) return { text: tag + 'Không tìm thấy old_str trong file (chưa sửa gì). Hãy read_file để lấy đúng nội dung (kể cả khoảng trắng).', isError: true };
        if (count > 1 && !e.replace_all) return { text: tag + `old_str xuất hiện ${count} lần (chưa sửa gì). Thêm ngữ cảnh để duy nhất, hoặc đặt replace_all=true.`, isError: true };
        total += e.replace_all ? count : 1;
        out = e.replace_all ? out.split(e.old_str).join(e.new_str) : out.replace(e.old_str, () => e.new_str);
      }
      const w = await Linux.run('base64 -d > "$1"', [p], { owner: chat.id, timeoutSec: 60, stdin: b64encode(out) });
      if (w.exitCode) return { text: (w.stderr || 'Ghi thất bại').trim(), isError: true };
      return { text: `Đã sửa ${p} (${total} chỗ${list.length > 1 ? ', ' + list.length + ' lần sửa' : ''}).`, view: { kind: 'diff', path: p, old: list.map(e => e.old_str).join('\n⋯\n'), new: list.map(e => e.new_str).join('\n⋯\n') } };
    },
  },
  // ── bản 232 · lệnh chạy nền ──
  {
    name: 'bg_run', icon: '⏳', approve: true, approveKey: () => 'bash',
    description: 'Chạy một lệnh bash LÂU (build, tải lớn, huấn luyện, nén/giải nén nặng, server…) ở NỀN trong Linux tích hợp: trả về NGAY một mã (vd bg1abc) để bạn làm việc khác. ' +
      'Khi lệnh xong bạn TỰ ĐỘNG được báo (trạng thái, exit code, các dòng cuối) — đừng gọi bg_status liên tục để chờ. Xem tiến độ: bg_status; dừng: bg_stop. Đầu ra ghi vào file log. Lệnh ngắn (dưới ~1 phút) thì dùng bash.',
    input_schema: S({ command: { type: 'string', description: 'Lệnh bash' }, name: { type: 'string', description: 'Tên ngắn để nhận ra' }, timeout_min: { type: 'integer', description: 'Giới hạn phút (mặc định 120, tối đa 720)' }, notify: { type: 'boolean', description: 'Báo khi xong (mặc định true)' } }, ['command']),
    label: i => i.name || (i.command ? String(i.command).split('\n')[0] : ''), verb: 'Chạy nền',
    async run(chat, i) {
      const cmd = String(i.command || '').trim();
      if (!cmd) return { text: 'Thiếu command.', isError: true };
      if (!Host.linux().installed) return { text: 'Môi trường Linux chưa được cài.', isError: true };
      const j = BG.start(chat, cmd, i);
      return { text: `Đã chạy nền #${j.id} («${j.name}»), giới hạn ${j.timeoutMin} phút. Log: ${j.log}. ` + (j.notify ? 'Bạn sẽ được báo tự động khi lệnh xong — trong lúc chờ hãy làm việc khác (hoặc kết thúc lượt nếu không còn gì để làm).' : 'Không tự báo khi xong (notify=false) — dùng bg_status để xem.') };
    },
  },
  {
    name: 'bg_status', icon: '⏳',
    description: 'Xem lệnh chạy nền: không có id → liệt kê các lệnh nền của đoạn chat này; có id → trạng thái, thời gian chạy, exit code và các dòng cuối của đầu ra (tail_lines, mặc định 30, tối đa 300).',
    input_schema: S({ id: { type: 'string' }, tail_lines: { type: 'integer' } }),
    label: i => i.id ? '#' + i.id : 'tất cả', verb: 'Tiến độ nền',
    async run(chat, i) {
      if (!i.id) {
        const mem = BG.list(chat.id), seen = new Set(mem.map(j => j.id));
        const all = [...mem, ...(chat.bgJobs || []).filter(x => !seen.has(x.id)).map(x => BG.stale(chat, x.id))];
        if (!all.length) return { text: 'Chưa có lệnh chạy nền nào trong đoạn chat này.' };
        return { text: all.map(j => `#${j.id} «${j.name}» — ${BG.statusTxt(j)}`).join('\n') };
      }
      const id = String(i.id).replace(/^#/, '');
      const j = BG.jobs.get(id) || BG.stale(chat, id);
      if (!j) return { text: `Không có lệnh nền #${id}. Gọi bg_status không kèm id để xem danh sách.`, isError: true };
      const n = Math.max(1, Math.min(+i.tail_lines || 30, 300));
      const t = await BG.tail(j, n);
      return { text: `#${j.id} «${j.name}» — ${BG.statusTxt(j)}\nLog: ${j.log}\n--- ${n} dòng cuối ---\n${t || '(chưa có đầu ra)'}` };
    },
  },
  {
    name: 'bg_stop', icon: '⏹',
    description: 'Dừng một lệnh chạy nền theo id (mã mà bg_run trả về).',
    input_schema: S({ id: { type: 'string' } }, ['id']),
    label: i => '#' + (i.id || ''), verb: 'Dừng lệnh nền',
    run(chat, i) {
      const id = String(i.id || '').replace(/^#/, ''), j = BG.jobs.get(id);
      if (!j) { const s = BG.stale(chat, id); return s ? { text: `#${id} ${BG.statusTxt(s)}.` } : { text: `Không có lệnh nền #${id}.`, isError: true }; }
      if (j.status !== 'running') return { text: `#${id} ${BG.statusTxt(j)} — không cần dừng.` };
      BG.stop(id);
      return { text: `Đã dừng lệnh nền #${id} («${j.name}»).` };
    },
  },
  // ── bản 232 · hẹn giờ cho agent ──
  {
    name: 'schedule', icon: '⏰', approve: true,
    needsApproval: (i, s) => ['create', 'update', 'delete'].includes(i.action || 'create') && s.permission !== 'auto',
    description: 'HẸN GIỜ để bạn tự làm việc sau. action="create": kind "once" (một lần — at="YYYY-MM-DD HH:MM" theo giờ máy, hoặc in_minutes), "interval" (lặp mỗi every_min phút), "daily" (lúc time="HH:MM" hằng ngày; days=[1..7] với 1=Thứ 2 … 7=Chủ nhật nếu chỉ một số ngày). ' +
      'Tới giờ app gửi prompt vào ĐOẠN CHAT NÀY (target="chat", mặc định — bạn thấy được lịch sử) hoặc một đoạn chat MỚI (target="new") rồi chạy agent. ' +
      'Viết prompt đầy đủ, tự đứng được. action="list" xem các lịch, "update" sửa theo id (chỉ gửi trường cần đổi, enabled=false để tạm tắt), "delete" xoá theo id. Chỉ tạo lịch khi người dùng yêu cầu. ' +
      'App đóng hẳn: Android vẫn hiện thông báo đúng giờ, chạm vào để chạy (lặp tối thiểu 15 phút khi app đóng).',
    input_schema: S({
      action: { type: 'string', enum: ['create', 'list', 'update', 'delete'] }, id: { type: 'string' }, name: { type: 'string' }, prompt: { type: 'string' },
      kind: { type: 'string', enum: ['once', 'interval', 'daily'] }, at: { type: 'string', description: 'YYYY-MM-DD HH:MM' }, in_minutes: { type: 'number' },
      every_min: { type: 'integer' }, time: { type: 'string', description: 'HH:MM' }, days: { type: 'array', items: { type: 'integer' } },
      target: { type: 'string', enum: ['chat', 'new'] }, enabled: { type: 'boolean' },
    }, ['action']),
    label: i => (i.action || 'create') + (i.name ? ': ' + clip(i.name, 40) : i.id ? ' ' + i.id : ''), verb: 'Hẹn giờ',
    run(chat, i) {
      const st = Sched.settings ? Sched.settings() : SETTINGS; st.schedules = st.schedules || [];
      const a = i.action || 'create', now = Date.now();
      const line = s => `${s.id} «${s.name}» — ${schedDesc(s)}${s.enabled === false ? ' (đang tắt)' : ''} · ${s.chatId ? (s.chatId === chat.id ? 'chạy trong đoạn chat này' : 'chạy trong một đoạn chat khác') : 'chạy trong đoạn chat mới'}` + (schedNext(s, now) ? ` · lần tới ${new Date(schedNext(s, now)).toLocaleString('vi-VN')}` : '') + `\n   prompt: ${cut1(s.prompt || '', 160)}`;
      if (a === 'list') return { text: st.schedules.length ? st.schedules.map(line).join('\n') : 'Chưa có lịch hẹn giờ nào.' };
      const find = () => st.schedules.find(x => x.id === String(i.id || ''));
      if (a === 'delete') {
        const s = find(); if (!s) return { text: `Không có lịch ${i.id || '(thiếu id)'}. Dùng action="list" để xem.`, isError: true };
        st.schedules = st.schedules.filter(x => x !== s); if (Sched.onChange) Sched.onChange();
        return { text: `Đã xoá lịch ${s.id} «${s.name}».` };
      }
      const s = a === 'update' ? find() : { id: 's' + now.toString(36) + Math.random().toString(36).slice(2, 4), enabled: true };
      if (!s) return { text: `Không có lịch ${i.id || '(thiếu id)'}. Dùng action="list" để xem.`, isError: true };
      const draft = Object.assign({}, s);
      if (i.prompt != null) draft.prompt = String(i.prompt).trim();
      if (i.name != null) draft.name = cut1(String(i.name).trim(), 60);
      let kind = i.kind || (a === 'update' ? draft.kind : (i.at || i.in_minutes ? 'once' : i.every_min ? 'interval' : i.time ? 'daily' : ''));
      if (!['once', 'interval', 'daily'].includes(kind)) return { text: 'Cần kind: once (kèm at hoặc in_minutes), interval (kèm every_min) hoặc daily (kèm time).', isError: true };
      draft.kind = kind;
      if (kind === 'once' && (i.at != null || i.in_minutes != null || a === 'create')) {
        let at = 0;
        if (i.in_minutes != null) at = now + Math.max(0.1, +i.in_minutes || 0) * 60000;
        else if (i.at) { const m = String(i.at).trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})/); at = m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime() : Date.parse(i.at); }
        if (!Number.isFinite(at) || at <= now) return { text: 'Thời điểm (at/in_minutes) không hợp lệ hoặc đã qua. Dạng đúng: at="2026-12-20 07:30" (giờ máy) hoặc in_minutes=30.', isError: true };
        draft.at = Math.round(at); draft.lastRun = 0;
      }
      if (kind === 'interval' && (i.every_min != null || a === 'create')) {
        const e = Math.round(+i.every_min); if (!(e >= 1)) return { text: 'every_min phải là số phút ≥ 1.', isError: true };
        draft.everyMin = e; if (a === 'create' || s.kind !== 'interval') draft.lastRun = now;   // không chạy ngay, chờ đủ chu kỳ
      }
      if (kind === 'daily') {
        if (i.time != null || a === 'create') { const m = String(i.time || '').trim().match(/^(\d{1,2}):(\d{2})$/); if (!m || +m[1] > 23 || +m[2] > 59) return { text: 'time phải dạng HH:MM, vd "07:30".', isError: true }; draft.hhmm = m[1].padStart(2, '0') + ':' + m[2]; }
        if (i.days != null) { const d = [...new Set((Array.isArray(i.days) ? i.days : []).map(x => Math.round(+x)).filter(x => x >= 1 && x <= 7))].sort(); draft.days = d.length && d.length < 7 ? d : undefined; }
      }
      if (i.target != null || a === 'create') draft.chatId = (i.target || 'chat') === 'new' ? undefined : chat.id;
      if (i.enabled != null) draft.enabled = !!i.enabled;
      if (!draft.prompt) return { text: 'Thiếu prompt — việc agent sẽ làm khi tới giờ.', isError: true };
      if (!draft.name) draft.name = cut1(draft.prompt.replace(/\s+/g, ' '), 30);
      Object.keys(s).forEach(k => delete s[k]); Object.assign(s, draft);
      if (a === 'create') st.schedules.push(s);
      if (Sched.onChange) Sched.onChange();
      const warn = kind === 'interval' && s.everyMin < 15 ? ' Lưu ý: khi app đóng hẳn, Android chỉ báo tối thiểu mỗi 15 phút; lặp ngắn hơn chỉ chạy đúng khi app đang mở.' : '';
      return { text: (a === 'create' ? 'Đã tạo lịch: ' : 'Đã cập nhật lịch: ') + line(s) + warn };
    },
  },
  // ── bản 232 · biểu đồ / sơ đồ trong khung chat ──
  {
    name: 'chart', icon: '📊',
    description: 'Vẽ BIỂU ĐỒ hoặc SƠ ĐỒ hiện ngay trong khung chat cho người dùng xem. type="bar" (cột), "line" (đường), "pie" (tròn): labels = nhãn, series = [{name, data:[số…]}] (bar/line nhiều dãy được; pie dùng dãy đầu). ' +
      'type="flow" (sơ đồ khối / quy trình): nodes=[{id,label}], edges=[{from,to,label?}], direction "TB" (trên xuống, mặc định) hoặc "LR" (trái sang phải). type="svg": svg = mã SVG thuần do bạn viết (hiển thị như ảnh, không chạy script). ' +
      'title, unit (đơn vị) tuỳ chọn. Chỉ dùng số liệu thật đã có; vẽ xong vẫn nói ngắn gọn điều biểu đồ cho thấy.',
    input_schema: S({
      type: { type: 'string', enum: ['bar', 'line', 'pie', 'flow', 'svg'] }, title: { type: 'string' }, unit: { type: 'string' },
      labels: { type: 'array', items: { type: 'string' } }, series: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, data: { type: 'array', items: { type: 'number' } } } } },
      nodes: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, label: { type: 'string' } } } }, edges: { type: 'array', items: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' }, label: { type: 'string' } } } },
      direction: { type: 'string', enum: ['TB', 'LR'] }, svg: { type: 'string' },
    }, ['type']),
    label: i => i.title ? (typeof flowText === 'function' ? flowText(i.title).replace(/\n/g, ' ') : i.title) : (i.type || ''), verb: 'Vẽ',
    run(chat, i) {
      const v = chartSpec(i || {});
      if (v.error) return { text: v.error, isError: true };
      const what = { bar: 'biểu đồ cột', line: 'biểu đồ đường', pie: 'biểu đồ tròn', flow: 'sơ đồ', svg: 'hình SVG' }[v.type];
      const sum = v.type === 'flow' ? `${v.nodes.length} khối, ${v.edges.length} mũi tên` : v.type === 'svg' ? `${v.svg.length} ký tự` : `${v.labels.length} nhãn, ${v.series.length} dãy`;
      return { text: `Đã vẽ ${what}${v.title ? ' «' + v.title + '»' : ''} (${sum}) — người dùng thấy ngay trong khung chat.`, view: Object.assign({ kind: 'chart' }, v) };
    },
  },
  // ── bản 232 · nâng cấp: công cụ giúp agent làm việc tốt hơn ──
  {
    name: 'notes', icon: '📝',
    description: 'GHI CHÚ CÔNG VIỆC của đoạn chat này (bộ nhớ làm việc): ghi lại điều quan trọng đã phát hiện (đường dẫn, lệnh đúng, giá trị, quyết định, việc còn dở). Ghi chú LUÔN được đưa vào đầu prompt mỗi lượt và KHÔNG mất khi lịch sử bị nén. action: "append" (thêm dòng, mặc định), "write" (thay toàn bộ), "read", "clear". Giữ ngắn gọn, tối đa ~4000 ký tự.',
    input_schema: S({ action: { type: 'string', enum: ['append', 'write', 'read', 'clear'] }, text: { type: 'string' } }),
    label: i => (i.action || 'append') + (i.text ? ': ' + clip(i.text, 40) : ''), verb: 'Ghi chú',
    run(chat, i) {
      const a = i.action || (i.text ? 'append' : 'read'), cur = String(chat.notes || '');
      if (a === 'read') return { text: cur ? cur : '(chưa có ghi chú)' };
      if (a === 'clear') { chat.notes = ''; return { text: 'Đã xoá ghi chú.' }; }
      const t = String(i.text || '').trim(); if (!t) return { text: 'Thiếu text.', isError: true };
      let next = a === 'write' ? t : (cur ? cur + '\n' : '') + (/^[-•*]/.test(t) ? t : '- ' + t);
      let cut = '';
      if (next.length > 4000) { next = next.slice(next.length - 4000); next = next.slice(next.indexOf('\n') + 1); cut = ' (đã bỏ bớt phần cũ nhất để giữ dưới 4000 ký tự — hãy write lại bản gọn)'; }
      chat.notes = next;
      return { text: `Đã lưu ghi chú (${next.length} ký tự)${cut}.` };
    },
  },
  {
    name: 'think', icon: '💭',
    description: 'Suy nghĩ thành tiếng cho MỘT bước khó: phân tích kết quả vừa có, so sánh cách làm, kiểm tra giả định. Không chạy gì, không đổi gì. KHÔNG phải kế hoạch: việc nhiều bước vẫn bắt đầu bằng plan_write. Dùng khi kết quả bất ngờ, khi sắp làm việc khó đảo ngược, hoặc khi đã thử 2 cách không được.',
    input_schema: S({ thought: { type: 'string' } }, ['thought']),
    label: i => clip(i.thought, 50), verb: 'Suy nghĩ',
    run: () => ({ text: 'Đã ghi nhận. Làm bước tiếp theo theo suy nghĩ trên.' }),
  },
  {
    name: 'calc', icon: '🧮',
    description: 'Tính toán CHÍNH XÁC một biểu thức số (đừng tự nhẩm): + - * / % ** ( ), và hàm Math: sqrt, pow, abs, round, floor, ceil, min, max, log, log10, log2, exp, sin, cos, tan, PI, E. Ví dụ "1250000*0.08*3", "round(sqrt(2)*1000)/1000". Có thể truyền nhiều biểu thức, mỗi dòng một biểu thức.',
    input_schema: S({ expression: { type: 'string' } }, ['expression']),
    label: i => clip(i.expression, 50), verb: 'Tính',
    run(chat, i) {
      const lines = String(i.expression || '').split(/\n|;/).map(x => x.trim()).filter(Boolean).slice(0, 30);
      if (!lines.length) return { text: 'Thiếu biểu thức.', isError: true };
      const out = []; let bad = false;
      for (const ex of lines) {
        const e = ex.replace(/[,_](?=\d{3}\b)/g, '').replace(/\^/g, '**').replace(/×/g, '*').replace(/÷/g, '/');
        if (!/^[\d\s+\-*/%().eE]*$/.test(e.replace(/\b(sqrt|pow|abs|round|floor|ceil|min|max|log|log10|log2|exp|sin|cos|tan|PI|E)\b/g, '').replace(/,/g, ''))) { out.push(`${ex} → lỗi: chỉ nhận số, toán tử và hàm Math`); bad = true; continue; }
        try {
          const v = Function('M', `"use strict"; const {sqrt,pow,abs,round,floor,ceil,min,max,log,log10,log2,exp,sin,cos,tan,PI,E}=M; return (${e});`)(Math);
          out.push(`${ex} = ${typeof v === 'number' ? (Number.isInteger(v) ? String(v) : String(+v.toPrecision(12))) : String(v)}`);
        } catch (x) { out.push(`${ex} → lỗi: ${x.message}`); bad = true; }
      }
      return { text: out.join('\n'), isError: bad && out.length === 1 };
    },
  },
  {
    name: 'find_files', icon: '🔍',
    description: 'Tìm trong FILE ở Linux tích hợp (chỉ đọc, an toàn): theo nội dung (pattern = chữ hoặc regex, trả về file:dòng:nội dung) và/hoặc theo tên (name = mẫu như "*.py", "config*"). path = thư mục gốc (mặc định thư mục hiện tại). Bỏ qua .git, node_modules. Kết quả tối đa ~200 dòng — dùng thay cho grep/find dài dòng trong bash.',
    input_schema: S({ pattern: { type: 'string' }, name: { type: 'string' }, path: { type: 'string' }, ignore_case: { type: 'boolean' }, limit: { type: 'number' } }),
    label: i => [i.pattern && `"${clip(i.pattern, 30)}"`, i.name, i.path].filter(Boolean).join(' · '), verb: 'Tìm file',
    async run(chat, i) {
      if (!i.pattern && !i.name) return { text: 'Cần pattern (nội dung) hoặc name (tên file).', isError: true };
      const p = Linux.resolve(chat, i.path || '.'), lim = Math.max(10, Math.min(+i.limit || 200, 500));
      const ex = "-path '*/.git' -prune -o -path '*/node_modules' -prune -o -path '/proc' -prune -o -path '/sys' -prune -o";
      let script;
      if (i.pattern) script = `cd "$1" 2>/dev/null || { echo "Không có thư mục: $1" >&2; exit 2; }; ` + (i.name
        ? `find . ${ex} -type f -name "$3" -print0 2>/dev/null | xargs -0 -r grep -nI ${i.ignore_case ? '-i' : ''} -E -- "$2" 2>/dev/null | head -n "$4"`
        : `grep -rnI ${i.ignore_case ? '-i' : ''} -E --exclude-dir=.git --exclude-dir=node_modules -- "$2" . 2>/dev/null | head -n "$4"`);
      else script = `cd "$1" 2>/dev/null || { echo "Không có thư mục: $1" >&2; exit 2; }; find . ${ex} -${i.ignore_case ? 'iname' : 'name'} "$3" -print 2>/dev/null | head -n "$4"`;
      const r = await Linux.run(script, [p, i.pattern || '', i.name || '*', String(lim)], { owner: chat.id, timeoutSec: 60 });
      if (r.exitCode === 2) return { text: (r.stderr || '').trim(), isError: true };
      const lines = String(r.stdout || '').split('\n').filter(Boolean).map(l => clip(l, 300));
      if (!lines.length) return { text: `Không thấy kết quả trong ${p}. Thử bỏ bớt điều kiện, ignore_case=true, hoặc path khác.` };
      return { text: `${p} — ${lines.length}${lines.length >= lim ? '+' : ''} kết quả:\n` + lines.join('\n') + (lines.length >= lim ? `\n…(đã cắt ở ${lim}; thu hẹp pattern/name/path)` : '') };
    },
  },
  {
    name: 'list_dir', icon: '📁',
    description: 'Liệt kê thư mục trong Linux tích hợp.',
    input_schema: S({ path: { type: 'string' } }),
    label: i => i.path || '.', verb: 'Xem thư mục',
    async run(chat, i) {
      const p = Linux.resolve(chat, i.path || '.');
      const r = await Linux.run('ls -lAh -- "$1" 2>&1 | head -n 400', [p], { owner: chat.id, timeoutSec: 30 });
      return { text: `${p}\n${r.stdout || r.stderr}`, isError: !!r.exitCode };
    },
  },
  {
    name: 'web_search', icon: '🔎',
    description: 'Tìm kiếm web nhanh (DuckDuckGo), trả về tiêu đề, link, đoạn trích.',
    input_schema: S({ query: { type: 'string' } }, ['query']),
    label: i => i.query, verb: 'Tìm kiếm',
    async run(chat, i) {
      const r = await webSearch(String(i.query || ''));
      if (!r.items.length) return r.ok ? { text: 'Không có kết quả.', isError: false } : { text: `Tìm kiếm thất bại (${r.tried.join('; ')}). Thử browser_navigate tới trang tìm kiếm.`, isError: true };
      const items = r.items;
      return { text: items.map((x, k) => `${k + 1}. ${x.title}\n   ${x.url}\n   ${x.snippet}`).join('\n'), view: { kind: 'links', items } };
    },
  },
  {
    name: 'web_fetch', icon: '🌍',
    description: 'Tải một URL (không chạy JavaScript) và trả về nội dung dạng văn bản. Dùng cho trang tĩnh, tài liệu, API JSON.',
    input_schema: S({ url: { type: 'string' }, max_chars: { type: 'integer' } }, ['url']),
    label: i => i.url, verb: 'Đọc trang',
    async run(chat, i) {
      let url = String(i.url).trim(); if (!/^https?:\/\//.test(url)) url = 'https://' + url;
      const r = await Host.http('GET', url, { 'User-Agent': UA, 'Accept-Language': 'vi,en;q=0.8' });
      if (r.status === 0) return { text: 'Lỗi mạng: ' + r.text, isError: true };
      const ct = (r.meta && r.meta.contentType) || '';
      let text = r.text;
      if (/html/i.test(ct) || /^\s*<(!doctype|html)/i.test(text)) text = htmlToText(text, (r.meta && r.meta.url) || url);
      return { text: clip(`URL: ${(r.meta && r.meta.url) || url}\nHTTP ${r.status}\n\n${text}`, Math.min(+i.max_chars || 20000, 80000)), isError: r.status >= 400 };
    },
  },
  {
    name: 'browser_navigate', icon: '🌐',
    description: 'Mở URL (hoặc từ khoá tìm kiếm) trong trình duyệt tích hợp mà người dùng nhìn thấy. Sau đó dùng browser_read.',
    input_schema: S({ url: { type: 'string' } }, ['url']),
    label: i => i.url, verb: 'Mở',
    run: (chat, i) => browserTool('navigate', i, chat),
  },
  {
    name: 'browser_tab', icon: '🗂',
    description: 'Quản lý THẺ trình duyệt (tối đa 10 thẻ). action: "list" xem các thẻ (nhãn #N, tiêu đề, khoá?), "new" mở thẻ mới cho bạn (có thể kèm url), "switch" chuyển sang thẻ #N để làm việc, "close" đóng thẻ #N. BẠN KHÔNG đọc/đóng/chuyển được thẻ KHOÁ (🔒) của người dùng — đó là thẻ riêng tư. Thẻ #1 là thẻ chính của bạn (không đóng được). Khi cần nhiều việc web song song thì mở thêm thẻ. Người dùng hỏi về các thẻ đang mở thì gọi list trước rồi trả lời theo kết quả.',
    input_schema: S({ action: { type: 'string', enum: ['list', 'new', 'switch', 'close'] }, label: { type: 'integer' }, url: { type: 'string' } }, ['action']),
    label: i => (i.action || '') + (i.label != null ? ' #' + i.label : ''), verb: 'Thẻ',
    run: (chat, i) => browserTool('tab_' + (i.action || 'list'), { label: i.label, url: i.url }, chat),
  },
  {
    name: 'browser_read', icon: '👁',
    description: 'Đọc trang đang mở: văn bản + danh sách phần tử tương tác có chỉ số [i] để click/nhập. label=N: đọc thẻ số N (số trên thanh thẻ, xem bằng browser_tab list) mà không chuyển thẻ.',
    input_schema: S({ max_chars: { type: 'integer' }, label: { type: 'integer' } }),
    label: i => i && i.label ? 'thẻ ' + i.label : 'trang hiện tại', verb: 'Đọc',
    run: (chat, i) => browserTool('read', i, chat),
  },
  {
    name: 'browser_click', icon: '👆',
    description: 'Click phần tử theo chỉ số từ browser_read (hoặc CSS selector).',
    input_schema: S({ index: { type: 'integer' }, selector: { type: 'string' } }),
    label: i => i.selector || `[${i.index}]`, verb: 'Nhấn',
    run: (chat, i) => browserTool('click', i, chat),
  },
  {
    name: 'browser_type', icon: '⌨',
    description: 'Nhập chữ vào ô theo chỉ số (hoặc selector). submit=true để nhấn Enter/gửi form.',
    input_schema: S({ index: { type: 'integer' }, selector: { type: 'string' }, text: { type: 'string' }, submit: { type: 'boolean' } }, ['text']),
    label: i => `"${clip(i.text, 40)}"`, verb: 'Nhập',
    run: (chat, i) => browserTool('type', i, chat),
  },
  {
    name: 'browser_scroll', icon: '↕',
    description: 'Cuộn trang lên/xuống.',
    input_schema: S({ direction: { type: 'string', enum: ['down', 'up'] }, amount: { type: 'number' } }),
    label: i => i.direction === 'up' ? 'lên' : 'xuống', verb: 'Cuộn',
    run: (chat, i) => browserTool('scroll', i, chat),
  },
  {
    name: 'browser_back', icon: '←',
    description: 'Quay lại trang trước.', input_schema: S({}),
    label: () => '', verb: 'Quay lại',
    run: (chat, i) => browserTool('back', i, chat),
  },
  {
    name: 'browser_screenshot', icon: '📸',
    description: 'Chụp ảnh phần trình duyệt đang hiển thị để xem bố cục, hình ảnh.', input_schema: S({}),
    label: () => '', verb: 'Chụp màn hình',
    run: (chat, i) => browserTool('screenshot', i, chat),
  },
  {
    name: 'browser_upload', icon: '📤', approve: true,
    description: 'Tải ẢNH, VIDEO hoặc FILE bất kỳ lên trang đang mở (ảnh/video đăng Facebook, Instagram, Zalo, Drive, biểu mẫu…). paths: đường dẫn trong Linux tích hợp hoặc /sdcard (vd /sdcard/DCIM/Camera/a.jpg, /sdcard/Movies/clip.mp4, /root/report.pdf). Tự chọn đúng ô theo loại tệp (ảnh/video). Hợp cả video lớn. index/selector: chỉ cần khi trang có nhiều nút; bỏ trống = tự tìm ô chọn file hợp loại. Với trang như Facebook: trước tiên browser_click vào nút "Ảnh/video" để hiện ô chọn, rồi gọi browser_upload; sau khi tải xong thường phải bấm nút Đăng/Gửi.',
    input_schema: S({ paths: { type: 'array', items: { type: 'string' } }, index: { type: 'integer' }, selector: { type: 'string' } }, ['paths']),
    label: i => (i.paths || []).join(', '), verb: 'Tải lên',
    run: (chat, i) => browserTool('upload', Object.assign({}, i, { paths: (i.paths || []).map(p => /^\/(sdcard|storage)\b/.test(p) ? p : Linux.resolve(chat, p)) }), chat),
  },
  {
    name: 'browser_download', icon: '📥',
    description: 'Tải file về máy bằng trình duyệt tích hợp (dùng cookie đăng nhập của trình duyệt). Cho url, hoặc index/selector của link/ảnh/video. Trả về đường dẫn file (linux_path dùng được ngay trong bash). Click vào nút/link tải xuống bằng browser_click cũng tự tải và báo đường dẫn.',
    input_schema: S({ url: { type: 'string' }, index: { type: 'integer' }, selector: { type: 'string' }, filename: { type: 'string' } }),
    label: i => i.url || i.selector || (i.index != null ? `[${i.index}]` : ''), verb: 'Tải xuống',
    run: (chat, i) => browserTool('download', i, chat),
  },
  {
    name: 'browser_downloads', icon: '🗂',
    description: 'Danh sách file đã tải xuống gần đây trong trình duyệt tích hợp (tên, trạng thái, đường dẫn).', input_schema: S({}),
    label: () => '', verb: 'Xem tải xuống',
    run: (chat, i) => browserTool('downloads', i, chat),
  },
  {
    name: 'browser_eval', icon: '⚙️', approve: true,
    description: 'Chạy JavaScript trong trang hiện tại và trả về kết quả.',
    input_schema: S({ script: { type: 'string' } }, ['script']),
    label: i => clip(i.script, 60), verb: 'Chạy JS',
    run: (chat, i) => browserTool('eval', i, chat),
  },
];
const TOOL = Object.fromEntries(TOOLS.map(t => [t.name, t]));
const BUILTIN_NAMES = new Set(TOOLS.map(t => t.name));
const TOOL_NAME_RE = /^[a-z][a-z0-9_]{1,39}$/;
// Các tool CHỈ-ĐỌC, không cần duyệt, không đổi trạng thái dùng chung (cwd/plan/settings/trình duyệt) → an toàn chạy song song.
const PARALLEL_SAFE = new Set(['web_search', 'web_fetch', 'read_file', 'list_dir', 'view_image', 'history_search', 'history_read', 'memory_search']);

// Mô tả công cụ bằng TIẾNG ANH — dùng khi promptLang='en' (mô tả gốc trong TOOLS là tiếng Việt).
const TOOL_DESC_EN = {
  bg_run: 'Run a LONG bash command (build, big download, training, heavy install, server…) in the BACKGROUND in the built-in Linux: returns an id at once so you can keep working. When it finishes you are AUTOMATICALLY notified (status, exit code, last lines) — do not poll bg_status in a loop. Progress: bg_status; stop: bg_stop. Output goes to a log file. For short commands use bash.',
  bg_status: 'Background commands: no id → list this chat\'s background commands; with id → status, run time, exit code and the last lines of output (tail_lines, default 30, max 300).',
  bg_stop: 'Stop a background command by its id (from bg_run).',
  schedule: 'SCHEDULE work for yourself later. action="create": kind "once" (at="YYYY-MM-DD HH:MM" device time, or in_minutes), "interval" (every every_min minutes), "daily" (at time="HH:MM"; days=[1..7], 1=Mon … 7=Sun, for some days only). At that time the app sends the prompt into THIS chat (target="chat", default — you see its history) or a NEW chat (target="new") and runs the agent. Write a complete, self-contained prompt. action="list" shows schedules, "update" edits by id (send only fields to change; enabled=false pauses), "delete" removes by id. Only create schedules when the user asks. If the app is fully closed, Android still shows a notification on time; tapping it runs the task (repeats at least every 15 min while closed).',
  chart: 'Draw a CHART or DIAGRAM shown right in the chat. type="bar", "line", "pie": labels, series=[{name, data:[numbers…]}] (bar/line can have several series; pie uses the first). type="flow" (flowchart/process): nodes=[{id,label}], edges=[{from,to,label?}], direction "TB" (default) or "LR". type="svg": svg = plain SVG you write (shown as an image, no scripts run). Optional title, unit. Use only real data; after drawing, still say briefly what it shows.',
  notes: 'WORKING NOTES for this chat: record what matters (paths, the command that worked, values, decisions, what is left). Notes are ALWAYS put at the top of the prompt and survive history compaction. action: "append" (default), "write" (replace all), "read", "clear". Keep them short (~4000 chars max).',
  think: 'Think out loud about ONE hard step: analyse the last result, compare approaches, check assumptions. Runs nothing, changes nothing. NOT a plan: a multi-step task still starts with plan_write. Use it after a surprising result, before something hard to undo, or after 2 failed attempts.',
  calc: 'Compute a numeric expression EXACTLY (do not do mental math): + - * / % ** ( ) and Math functions sqrt, pow, abs, round, floor, ceil, min, max, log, log10, log2, exp, sin, cos, tan, PI, E. One expression per line.',
  find_files: 'Search FILES in the integrated Linux (read-only): by content (pattern = text or regex, returns file:line:text) and/or by name (name = glob like "*.py"). path = root dir (default current dir). Skips .git and node_modules. Up to ~200 lines — use instead of long grep/find in bash.',
  define_tool: 'Create a NEW reusable tool that runs a Linux (bash) script inside the app. Once created it appears immediately and you (or later chats) can call it directly like a built-in tool — no need to repeat the whole command chain. Use it when an operation will be done many times. name: lowercase a-z0-9_ (must not clash with a built-in tool). params: list of parameters, each {name, type:"string|number|boolean", required, description}; reference them in the script via $ARG_<name>. script: bash, print the result to stdout. Example: name="weather", params=[{name:"city",required:true}], script=`curl -s "wttr.in/$ARG_city?format=3"`. Next time just call weather{city:"Hanoi"}.',
  remove_tool: 'Delete a self-made tool by name.',
  app_src_list: 'List the app\'s own SOURCE files (app.js, agent.js, native.js, index.html, app.css…) to prepare to read/edit. This is the app\'s real (writable) source; after editing call app_reload to apply.',
  app_src_read: 'Read one of the app\'s source files (with line numbers). path: a filename like "app.js", "agent.js", "index.html", "app.css".',
  app_src_edit: 'Edit the app source by replacing old (must match EXACTLY and uniquely) with new in a file. all=true replaces every occurrence. Call app_reload afterward. Edit carefully — a syntax error can break the UI (the app auto-restores the original if it fails to start).',
  app_src_write: 'Overwrite a whole app source file with new content (or create a new file). Use to add a file or replace a whole file. Call app_reload afterward. Mind the syntax.',
  app_src_delete: 'Delete an app source file by name. Be careful.',
  app_reload: 'Reload the app UI to APPLY source edits. Call AFTER editing (and self-checking syntax). Note: reloading restarts the UI so the current turn ends here — call it last.',
  app_reset_source: 'RESTORE the app source to the original bundled with the APK (discard all edits). Use when an edit broke something. Reloads the app.',
  open_app: 'OPEN an app or a Settings screen via an Intent — works WITHOUT root (use this instead of android_shell "am start"/"monkey"/"svc", which are permission-blocked without root). app: a package name (e.g. com.android.settings), an action (android.settings.BLUETOOTH_SETTINGS), a keyword (settings/bluetooth/wifi/location/display/sound/nfc/airplane), or an app NAME (e.g. "Zalo"). After opening, wait ~1s then screen_read and screen_tap the control.',
  screen_read: 'READ the phone\'s current screen via Accessibility (no root): returns UI elements (text/desc/class/clickable, editable) with screen coordinates [left,top,right,bottom] px. Use it to see what is on screen and get coordinates for screen_tap — tap the CENTER of an element\'s box.',
  screen_tap: 'TAP the phone screen at pixel (x,y), origin top-left. Get coordinates from screen_read (element center). No root.',
  screen_swipe: 'SWIPE from (x1,y1) to (x2,y2) over duration ms (default 300). For scrolling, dragging, paging. No root.',
  screen_input: 'TYPE text into the currently focused input field (screen_tap the field first). append=true to append. No root.',
  screen_key: 'Press a SYSTEM key: back, home, recents, notifications. No root.',
  screen_shot: 'SCREENSHOT the phone screen to SEE it (image sent to a vision model). scale = shrink percent (default 60). If the model has no vision, use screen_read instead. No root.',
  save_skill: 'Save a reusable SKILL: a package of INSTRUCTIONS (how to do a kind of task, a procedure, caveats). Unlike define_tool (a command that runs immediately), a skill is KNOWLEDGE/a procedure you load when a matching task comes up. name: short name. when: when to use it (one sentence, so you recognize the moment). instructions: detailed steps/notes. Use when you learn a procedure worth reusing many times.',
  use_skill: 'Load the full INSTRUCTIONS of a saved skill (by name from "AVAILABLE SKILLS" at the top of the prompt). Call it when a task matches a skill, to follow the saved procedure.',
  remove_skill: 'Delete a saved skill by name.',
  show_media: 'SHOW an image, video or audio RIGHT IN THE CHAT for the user to see/hear (tap to enlarge or play, with a save button). Takes a file path (integrated Linux like ~/out.png, or /sdcard/Download/a.mp4) or an http(s) link. Use it after you made, downloaded or found an image/video the user wants to see. Not for viewing an image yourself (that is view_image). One file per call.',
  read_doc: 'Extract TEXT from a document: PDF, Word (.docx), Excel (.xlsx), PowerPoint (.pptx), CSV or a text file — at a path (integrated Linux or /sdcard). Picks the method by format (PDF auto-installs poppler if needed; docx/xlsx/pptx read directly). Use when you need a document\'s CONTENT (read_file is for plain text only). For a scanned-image PDF, use view_image to OCR.',
  spawn_agent: 'Hand off a bounded SUBTASK to a separate CHILD AGENT and get back a CONCISE result. The child has all tools (bash, browser, files…) and SHARES your Linux/working directory, but has its OWN context — good for: multi-step research/gathering then summarizing, trying a risky approach, or an independent branch of work WITHOUT cluttering your main context. Describe the task clearly and SELF-CONTAINED (the child cannot see your conversation); put needed info in context. It returns what it did + the result. Use for small subtasks; do not nest too deep. Several spawn_agent calls in the SAME turn run in PARALLEL (how many at once follows the settings; extra ones queue). background=true: returns immediately so you keep working while it runs; when it finishes its result is posted into the conversation like a background command (check early with agent_result).',
  agent_result: 'Check status/results of background SUBTASKS (spawn_agent background=true). id: subtask id (e.g. sa1), empty = all. wait=true: wait until it (or all) finish and return results. Usually not needed: finished subtasks report into the conversation like background commands.',
  run_js: 'SELF-MODIFY: run JavaScript right inside the app (same UI context) to inspect and fix Octopus\'s own bugs when something doesn\'t work. You can access window.Agent (TOOLS, TOOL, AgentRun, Linux, PROVIDERS…), window.Host (bridge to Android), document, localStorage. Returns the value (JSON-encoded). Example, list current tools: `JSON.stringify(Agent.TOOLS.map(t=>t.name))`; hot-patch a tool or add one via Agent.TOOLS.push(...). Changes via run_js only last until the app closes — to keep them use save_self_patch.',
  save_self_patch: 'Save a PATCH for Octopus itself: a piece of JavaScript re-run every time the app opens (same context as run_js). Use it to self-fix/override behavior, add tools… PERMANENTLY (kept across restarts). Same name = overwrite the old patch (this is how you "edit" a patch). Keep the code short and self-catching; a faulty patch is skipped rather than breaking the app. You can disable all patches in Settings.',
  remove_self_patch: 'Delete a self-made patch by name.',
  plan_write: 'CALL FIRST for any task needing 3 or more tool calls (installing, writing/fixing code, debugging, multi-source research, multi-step actions), BEFORE any other tool. Skip only for an instant answer or 1–2 actions. Write 3–7 short steps, each a checkable result (e.g. "Install ffmpeg", "Test on one file", "Report the result"). Shown as a checklist to the user and saved with the chat so work can resume after an interruption. If a plan exists and you need to add/change steps, use plan_step (add/text), do NOT re-plan. title: task name; steps: the steps.',
  plan_step: 'Update the existing plan without re-planning: tick a step done the MOMENT it is finished (index from 1, done=true, note: short result); reword a step (index + text); append a new step (add: "step text"). Use add/text when you discover new work or change direction mid-way.',
  history_search: 'Find OLD MESSAGES again (none are ever deleted, including parts compacted into summaries or no longer sent in the prompt). Use when you lack an exact detail: a command that was run, its result/output, a path, IP, number, or something the user said. query: a few SHORT, DISTINCTIVE keywords (command, file, IP, number, variable name); accents optional; prefixes match (config ↔ configuration) and typos are auto-corrected; "quoted phrase" = must match that phrase. Filters: role="user" (what the user said) / "agent" / "tool" (command output); errors_only=true; from/to = range of message #. scope: "chat" (default) or "all" (previous chats too). Returns #numbers + excerpts around the densest match; then use history_read to read in full.',
  history_read: 'Read OLD messages VERBATIM by their number (#n from history_search or from a summary note "messages #a–#b"). from: starting message number (set it 1–2 lower to also see the command before its result); count: number of messages (default 4, max 20); grep: keep only LINES containing this word (with 2 lines of context and line numbers) — for very long logs/output; chat: another chat\'s id (only when history_search returned from another chat).',
  memory_save: 'Store a LONG-TERM memory, usable in later chat sessions (unlike history_search which only covers one chat\'s history). Use when you encounter: a recurring user preference/requirement (kind="pref"), a stable fact worth keeping (kind="fact"), an approach that worked (kind="success"), or an error/lesson to avoid next time (kind="error"). text: short, SELF-CONTAINED content (a later reader has no context). tags: a few keywords to find it again.',
  memory_search: 'Search LONG-TERM MEMORY (notes from previous sessions) by keyword. Use to check what is already known about this task/user from before. Relevant memories are also auto-loaded at the start of each task, so only call this to look up more.',
  memory_forget: 'Delete a long-term memory: by id (from memory_search) or by query (delete every memory containing that string). Use when a memory is wrong or outdated.',
  ask_user: 'Ask the user when you need information or a decision you cannot make yourself: login details (account, password, OTP code), a choice among options, confirmation of something important, or any data only the user knows. type="password" for sensitive data (password, OTP, token): the value is NOT shown to you and NOT stored — you only get a token; pass that token into browser_type\'s text field to fill it into the page (the token is replaced by the real value automatically). type="choice" with options for a quick pick. Use only when truly needed; don\'t ask for things you can do yourself.',
  bash: 'Run a bash command in the Linux (Alpine) environment built into the app on the user\'s phone — this is your terminal. No stdin, has a timeout. The current directory persists between calls within the same chat. Install software with `apk add <pkg>`.',
  android_shell: 'Run a command in the phone\'s REAL Android shell (toybox: pm, am, cmd, settings, dumpsys, input, screencap, logcat, getprop, svc…), NOT the integrated Linux. root=true to run with root (via su — only when the device is rooted and the user granted permission): full access to /system, /data, other apps\' data, enable/disable apps, change system settings. The current directory persists between calls. Device storage is at /sdcard. Dangerous actions (delete, modify /system, uninstall apps) must ask the user first.',
  read_file: 'Read a text file in the integrated Linux (with line numbers). Relative paths are from the current directory; ~ is /root.',
  view_image: 'SEE/READ the contents of an image file at a path. When the user gives a path to an image (e.g. /sdcard/… or /storage/emulated/0/…) and wants you to view it or read its text, CALL THIS tool immediately with that exact path. NEVER do it by hand: no ls/cp/copy, do NOT `apk add tesseract` yourself, do NOT run `tesseract`/OCR yourself. The tool finds the file, shrinks it, and handles EVERYTHING: if the model has vision it returns the image for you to see; if the model cannot see images it installs tesseract + runs OCR itself and returns the text. This is the only and fastest way to view/read an image at a path — one step.',
  write_file: 'Create or overwrite a file in the integrated Linux with the full content. Parent directories are created automatically.',
  edit_file: 'Edit a file by replacing old_str (must match exactly and uniquely) with new_str. Use replace_all=true to replace every occurrence.',
  list_dir: 'List a directory in the integrated Linux.',
  web_search: 'Quick web search (DuckDuckGo), returns titles, links, snippets.',
  web_fetch: 'Fetch a URL (no JavaScript) and return the content as text. Use for static pages, documents, JSON APIs.',
  browser_navigate: 'Open a URL (or a search keyword) in the built-in browser the user can see. Then use browser_read.',
  browser_tab: 'Manage browser TABS (up to 10). action: "list" to see tabs (label #N, title, locked?), "new" to open your own new tab (optional url), "switch" to tab #N, "close" tab #N. You CANNOT read/close/switch to a LOCKED (🔒) tab — those are the user\'s private tabs. Tab #1 is your main tab (cannot be closed). Open more tabs when you need parallel web work. When the user asks about open tabs, call list first and answer from its result.',
  browser_read: 'Read the open page: text + a list of interactive elements with index [i] to click/type. label=N: read tab number N (the number on the tab bar, see browser_tab list) without switching tabs.',
  browser_click: 'Click an element by its index from browser_read (or a CSS selector).',
  browser_type: 'Type text into a field by index (or selector). submit=true to press Enter/submit the form.',
  browser_scroll: 'Scroll the page up/down.',
  browser_back: 'Go back to the previous page.',
  browser_screenshot: 'Take a screenshot of the visible browser area to see layout and images.',
  browser_upload: 'Upload an IMAGE, VIDEO or any FILE to the open page (post photos/videos to Facebook, Instagram, Zalo, Drive, forms…). paths: paths in the integrated Linux or /sdcard (e.g. /sdcard/DCIM/Camera/a.jpg, /sdcard/Movies/clip.mp4, /root/report.pdf). It picks the right field by file type (image/video). Works for large videos too. index/selector: only needed when the page has many buttons; leave empty = auto-find the matching file input. For sites like Facebook: first browser_click the "Photo/video" button to reveal the file input, then call browser_upload; after uploading you usually must click the Post/Send button.',
  browser_download: 'Download a file via the built-in browser (uses the browser\'s login cookies). Give a url, or the index/selector of a link/image/video. Returns the file path (linux_path usable right away in bash). Clicking a download button/link with browser_click also downloads and reports the path.',
  browser_downloads: 'List recently downloaded files in the built-in browser (name, status, path).',
  browser_eval: 'Run JavaScript in the current page and return the result.',
};
// Chọn mô tả theo ngôn ngữ prompt (EN nếu có bản dịch, ngược lại giữ tiếng Việt gốc).
const toolDesc = t => ((SETTINGS.promptLang || 'vi') === 'en' && TOOL_DESC_EN[t.name]) ? TOOL_DESC_EN[t.name] : t.description;

/** Công cụ tự tạo (settings.customTools) → định nghĩa tool chạy bằng script Linux. */
function customToolDefs(settings) {
  return (settings.customTools || []).map(ct => {
    const params = Array.isArray(ct.params) ? ct.params : [];
    const props = {};
    for (const p of params) if (p && p.name) props[p.name] = { type: p.type || 'string', description: p.description || '' };
    return {
      name: ct.name, icon: '🧩', custom: true, approve: true,
      approveKey: () => 'custom:' + ct.name,
      description: (ct.description || ct.name) + ((SETTINGS.promptLang || 'vi') === 'en' ? ' — a self-made tool (runs a Linux script).' : ' — công cụ tự tạo (chạy script Linux).'),
      input_schema: S(props, params.filter(p => p && p.required).map(p => p.name)),
      label: i => { try { return clip(params.map(p => i[p.name]).filter(v => v != null).join(' '), 60) || ct.name; } catch (e) { return ct.name; } },
      verb: ct.name,
      _ct: ct,
      async run(chat, i) {
        const cwd = chat.cwd || Linux.work;
        // $1 = thư mục làm việc; sau shift, $1.. = các tham số theo thứ tự → gán vào ARG_<name>
        const prelude = 'cd -- "$1" 2>/dev/null || cd "$HOME"; shift\n' + params.map((p, k) => `ARG_${p.name}="$${k + 1}"`).join('\n');
        const args = [cwd, ...params.map(p => i[p.name] == null ? '' : String(i[p.name]))];
        const r = await Linux.run(prelude + '\n' + ct.script, args, { owner: chat.id, timeoutSec: +ct.timeout || 120 });
        const out = (r.stdout || '').trimEnd() + (r.exitCode ? `\n[thoát ${r.exitCode}] ${r.stderr || ''}` : (r.stderr ? '\n' + r.stderr : ''));
        return { text: clip(out || '(không có kết quả)', 6000), isError: r.exitCode !== 0 };
      },
    };
  });
}
/** Toàn bộ công cụ hiện có = built-in + tự tạo. */
// Thêm tham số BẮT BUỘC `reason` vào mọi công cụ: model nêu 1 câu "vừa thấy gì + đang làm gì" mỗi khi gọi lệnh.
// App hiển thị câu này ngay trên lệnh; nó bị bỏ qua khi chạy và khi so trùng lệnh.
function withReason(t) {
  const sc = t.input_schema || { type: 'object', properties: {} };
  const props = Object.assign({ reason: { type: 'string', description: 'BẮT BUỘC. Một câu ngắn bằng tiếng người dùng: kết quả vừa rồi cho biết gì và bạn đang làm gì tiếp theo.' } }, sc.properties || {});
  const required = ['reason'].concat(sc.required || []);
  return Object.assign({}, t, { input_schema: Object.assign({}, sc, { type: 'object', properties: props, required }) });
}
const SELF_EDIT_TOOLS = new Set(['app_src_list', 'app_src_read', 'app_src_edit', 'app_src_write', 'app_src_delete', 'app_reload', 'app_reset_source']);
const SCREEN_A11Y_TOOLS = new Set(['open_app', 'screen_read', 'screen_tap', 'screen_swipe', 'screen_input', 'screen_key']);   // điều khiển qua Trợ năng
const SCREEN_CAP_TOOLS = new Set(['screen_shot']);   // chụp màn hình qua MediaProjection
function allTools(settings) {
  let t = settings.selfEdit ? TOOLS : TOOLS.filter(x => !SELF_EDIT_TOOLS.has(x.name));   // tool tự-sửa-app chỉ hiện khi người dùng bật
  if (!settings.a11yControl) t = t.filter(x => !SCREEN_A11Y_TOOLS.has(x.name));   // điều khiển bằng Trợ năng chỉ hiện khi người dùng bật
  if (!(settings.screenCap && settings.a11yControl)) t = t.filter(x => !SCREEN_CAP_TOOLS.has(x.name));   // chụp màn hình là mục CON của Trợ năng → cần CẢ HAI
  return t.concat(customToolDefs(settings)).map(withReason);
}

/** Chạy JS trong ngữ cảnh app (để tự kiểm tra / tự sửa). Trả về chuỗi kết quả. */
async function runSelfJs(code) {
  let r = (0, eval)(code);          // eval toàn cục: thấy window.Agent, window.Host…
  if (r && typeof r.then === 'function') r = await r;
  return r === undefined ? '(không có giá trị trả về)' : typeof r === 'string' ? r : (() => { try { return JSON.stringify(r); } catch (e) { return String(r); } })();
}
/** Áp dụng các bản vá tự tạo khi mở app (mỗi bản vá tự bắt lỗi, lỗi không làm hỏng app). */
function applySelfPatches(settings) {
  const out = [];
  if (settings.patchesOff) return out;
  for (const p of settings.patches || []) {
    try { (0, eval)(p.code); out.push(p.name + ': ok'); }
    catch (e) { out.push(p.name + ': LỖI ' + (e.message || e)); }
  }
  return out;
}
const UA = 'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Mobile Safari/537.36';

/* ───── Tìm kiếm web: nhiều nguồn, nguồn này chặn (DuckDuckGo hay trả HTTP 202 = trang chống bot) thì sang nguồn khác ───── */
const _sClean = t => String(t || '').replace(/\s+/g, ' ').trim();
function _sDoc(html) { return new DOMParser().parseFromString(html || '', 'text/html'); }
function parseDDG(html) {
  const doc = _sDoc(html);
  return [...doc.querySelectorAll('.result')].slice(0, 10).map(el => {
    const a = el.querySelector('a.result__a'); if (!a) return null;
    let href = a.getAttribute('href') || '';
    const m = href.match(/[?&]uddg=([^&]+)/); if (m) href = decodeURIComponent(m[1]);
    if (href.startsWith('//')) href = 'https:' + href;
    const sn = el.querySelector('.result__snippet');
    return { title: _sClean(a.textContent), url: href, snippet: sn ? _sClean(sn.textContent) : '' };
  }).filter(x => x && x.url && !/duckduckgo\.com\/y\.js/.test(x.url));
}
function parseDDGLite(html) {
  const doc = _sDoc(html), out = [];
  for (const a of doc.querySelectorAll('a.result-link')) {
    let href = a.getAttribute('href') || ''; const m = href.match(/[?&]uddg=([^&]+)/); if (m) href = decodeURIComponent(m[1]);
    if (href.startsWith('//')) href = 'https:' + href;
    const tr = a.closest('tr'); let sn = '';
    if (tr) { let n = tr.nextElementSibling; for (let k = 0; n && k < 2; k++, n = n.nextElementSibling) { const c = n.querySelector('.result-snippet'); if (c) { sn = _sClean(c.textContent); break; } } }
    if (href && !/duckduckgo\.com\/y\.js/.test(href)) out.push({ title: _sClean(a.textContent), url: href, snippet: sn });
  }
  return out.slice(0, 10);
}
function bingUrl(href) {   // https://www.bing.com/ck/a?…&u=a1aHR0cHM6Ly9… → địa chỉ thật
  try {
    const u = new URL(href, 'https://www.bing.com'); const x = u.searchParams.get('u');
    if (/bing\.com$/.test(u.hostname) && x && x.startsWith('a1')) { const b = x.slice(2).replace(/-/g, '+').replace(/_/g, '/'); return decodeURIComponent(escape(atob(b + '==='.slice((b.length + 3) % 4)))); }
  } catch (e) {}
  return href;
}
function parseBing(html) {
  const doc = _sDoc(html);
  return [...doc.querySelectorAll('li.b_algo')].slice(0, 10).map(el => {
    // Bing đổi cấu trúc theo máy: <h2><a>tiêu đề</a></h2> (bản cũ) hoặc <div class="b_algoheader"><a><h2>tiêu đề</h2></a></div> (bản điện thoại hiện nay)
    const h2 = el.querySelector('h2');
    const a = (h2 && (h2.querySelector('a[href]') || h2.closest('a[href]'))) || el.querySelector('.b_algoheader a[href]') || el.querySelector('a.tilk[href]'); if (!a) return null;
    const sn = el.querySelector('.b_caption p, p.b_lineclamp2, p.b_lineclamp3, p.b_lineclamp4, .b_snippet, p');
    return { title: _sClean((h2 || a).textContent), url: bingUrl(a.getAttribute('href') || ''), snippet: sn ? _sClean(sn.textContent) : '' };
  }).filter(x => x && x.title && /^https?:\/\//.test(x.url));
}
function parseMojeek(html) {
  const doc = _sDoc(html);
  return [...doc.querySelectorAll('ul.results-standard > li')].slice(0, 10).map(el => {
    const a = el.querySelector('h2 a') || el.querySelector('a.title') || el.querySelector('a.ob'); if (!a) return null;
    const sn = el.querySelector('p.s');
    return { title: _sClean(a.textContent), url: a.getAttribute('href') || '', snippet: sn ? _sClean(sn.textContent) : '' };
  }).filter(x => x && /^https?:\/\//.test(x.url));
}
const _sBlocked = t => /anomaly-modal|g-recaptcha|challenge-form|captcha|bots use DuckDuckGo too|confirm this search was made by a human|sending automated queries/i.test(String(t || '').slice(0, 200000));
/** Trang ghi rõ là KHÔNG có kết quả (khác với trang không đọc được). */
const _sNoResults = t => /class="no-results|No results found for|Không tìm thấy kết quả|class="b_no"|There are no results for/i.test(String(t || ''));
/** Trả { items, ok, tried }: ok = có nguồn trả lời bình thường (kể cả 0 kết quả); tried = các nguồn đã thử và kết quả. */
async function webSearch(q) {
  const enc = encodeURIComponent(q), H = { 'User-Agent': UA, 'Accept-Language': 'vi,en;q=0.8', 'Accept': 'text/html,application/xhtml+xml' };
  const form = Object.assign({ 'Content-Type': 'application/x-www-form-urlencoded', 'Referer': 'https://html.duckduckgo.com/', 'Origin': 'https://html.duckduckgo.com' }, H);
  const srcs = [
    { name: 'DuckDuckGo', go: () => Host.http('GET', 'https://html.duckduckgo.com/html/?q=' + enc, H), parse: parseDDG },
    { name: 'DuckDuckGo (POST)', go: () => Host.http('POST', 'https://html.duckduckgo.com/html/', form, 'q=' + enc + '&b='), parse: parseDDG },
    { name: 'DuckDuckGo Lite', go: () => Host.http('POST', 'https://lite.duckduckgo.com/lite/', Object.assign({}, form, { 'Referer': 'https://lite.duckduckgo.com/', 'Origin': 'https://lite.duckduckgo.com' }), 'q=' + enc), parse: parseDDGLite },
    { name: 'Bing', go: () => Host.http('GET', 'https://www.bing.com/search?q=' + enc + '&setlang=vi', H), parse: parseBing },
    { name: 'Mojeek', go: () => Host.http('GET', 'https://www.mojeek.com/search?q=' + enc, H), parse: parseMojeek },
  ];
  const tried = []; let ok = false;
  for (const s of srcs) {
    let r; try { r = await s.go(); } catch (e) { r = { status: 0, text: String(e) }; }
    if (!r || r.status !== 200) { tried.push(`${s.name}: HTTP ${r ? r.status : 0}`); continue; }   // 202 = DuckDuckGo đang chặn máy → thử nguồn sau
    if (_sBlocked(r.text)) { tried.push(`${s.name}: trang chống bot`); continue; }
    let items = []; try { items = s.parse(r.text); } catch (e) {}
    if (items.length) return { items, ok: true, tried: tried.concat(`${s.name}: ${items.length} kết quả`) };
    if (_sNoResults(r.text)) { ok = true; tried.push(`${s.name}: không có kết quả`); continue; }   // trang ghi rõ không có kết quả
    tried.push(`${s.name}: trang không đọc được kết quả`);   // trả 200 nhưng không đúng dạng (đổi giao diện, trang chặn lạ) → thử nguồn sau, không coi là "không có kết quả"
  }
  return { items: [], ok, tried };
}

/* Bí mật người dùng nhập qua ask_user (mật khẩu…): giữ trong RAM, KHÔNG gửi cho mô hình, KHÔNG lưu vào đoạn chat.
   Mô hình chỉ thấy token; token được thay bằng giá trị thật ngay trước khi gõ vào trang. */
const SECRETS = new Map();
function resolveSecret(v) { return typeof v === 'string' && SECRETS.has(v) ? SECRETS.get(v) : v; }

// Nén một ảnh base64 xuống tối đa maxDim px (JPEG chất lượng q) để ảnh lớn (vd ảnh chụp màn hình) không làm server lỗi.
// Đã nhỏ hơn maxDim thì giữ nguyên. Lỗi gì cũng trả lại ảnh gốc (không chặn luồng).
function shrinkImageB64(b64, srcMime, maxDim, q) {
  return new Promise(res => {
    try {
      const img = new Image();
      img.onload = () => { try {
        let w = img.naturalWidth, h = img.naturalHeight; const s = Math.min(1, maxDim / Math.max(w, h));
        if (s >= 1) return res(b64);
        w = Math.max(1, Math.round(w * s)); h = Math.max(1, Math.round(h * s));
        const c = document.createElement('canvas'); c.width = w; c.height = h; c.getContext('2d').drawImage(img, 0, 0, w, h);
        const d = c.toDataURL('image/jpeg', q); res(d.slice(d.indexOf(',') + 1) || b64);
      } catch (e) { res(b64); } };
      img.onerror = () => res(b64);
      img.src = `data:${srcMime};base64,${b64}`;
    } catch (e) { res(b64); }
  });
}

async function browserTool(cmd, args, chat) {
  args = Object.assign({}, args);
  if (typeof args.text === 'string') args.text = resolveSecret(args.text);   // thay token mật khẩu bằng giá trị thật
  // người dùng đã bấm ✕ trong đoạn chat này → chạy ngầm, không bật ngăn trình duyệt lên
  const r = await Host.browserCmd(cmd, Object.assign({}, args, { _show: !(chat && chat.browserHidden) }));
  if (!r.ok) return { text: 'Lỗi trình duyệt: ' + (r.error || '?'), isError: true };
  const res = r.result;
  if (cmd === 'read' && res && typeof res === 'object') {
    const lines = [`URL: ${res.url}`, `Tiêu đề: ${res.title}`, `Cuộn: y=${res.scroll && res.scroll.y}/${res.scroll && res.scroll.height}`, '', '── Văn bản ──', res.text || ''];
    if (res.truncated) lines.push('…[còn nữa — browser_scroll rồi đọc lại]');
    lines.push('', '── Phần tử tương tác ──');
    for (const e of res.elements || []) {
      const extra = ['type', 'name', 'value', 'href', 'options'].filter(k => e[k]).map(k => `${k}=${JSON.stringify(e[k])}`).join(' ');
      lines.push(`[${e.i}] <${e.tag}> ${e.text || ''} ${extra}`.trimEnd());
    }
    return { text: lines.join('\n'), view: { kind: 'page', url: res.url, title: res.title } };
  }
  if (cmd === 'screenshot' && res && res.jpeg_b64) {
    const small = await shrinkImageB64(res.jpeg_b64, 'image/jpeg', 1400, 0.7);   // nén như ảnh upload để không làm server lỗi
    return { text: `Ảnh chụp ${res.url} (${res.w}x${res.h})`, image: small, view: { kind: 'image', data: small } };
  }
  if (cmd === 'download' && res) return { text: `Đã tải xuống ${res.name} (${res.size} byte)\nĐường dẫn trong Linux: ${res.linux_path || '(ngoài Linux)'}\nĐường dẫn Android: ${res.path}` };
  if (cmd.startsWith('tab_') && res && res.tabs) {
    const lines = res.tabs.map(t => `Thẻ ${t.label}${t.main ? ' (chính)' : ''}${t.active ? ' ◀ bạn đang làm việc ở thẻ này' : ''}${t.shown ? ' 👁 đang hiện trên màn hình' : ''}${t.locked ? ' 🔒 KHOÁ (riêng tư của người dùng)' : ''} — ${t.locked ? '(ẩn)' : `${t.title || 'thẻ mới'}${t.url && t.url !== t.title ? ' · ' + clip(t.url, 160) : ''}`}`);
    return { text: `Đang mở ${res.tabs.length} thẻ trình duyệt (tối đa 10):\n` + lines.join('\n') };
  }
  if (res && typeof res === 'object' && res.url) return { text: JSON.stringify(res), view: { kind: 'page', url: res.url, title: res.title } };
  return { text: typeof res === 'string' ? res : JSON.stringify(res) };
}

function htmlToText(html, base) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script,style,noscript,svg,iframe,template,nav,footer').forEach(e => e.remove());
  const out = []; const BLOCK = /^(P|DIV|SECTION|ARTICLE|LI|UL|OL|H[1-6]|TR|TABLE|BR|HEADER|MAIN|BLOCKQUOTE|PRE|FIGURE|DT|DD)$/;
  (function walk(n) {
    for (const c of n.childNodes) {
      if (c.nodeType === 3) { out.push(c.nodeValue.replace(/\s+/g, ' ')); continue; }
      if (c.nodeType !== 1) continue;
      const tag = c.tagName;
      if (/^H[1-6]$/.test(tag)) out.push('\n\n' + '#'.repeat(+tag[1]) + ' ');
      else if (tag === 'LI') out.push('\n- ');
      else if (BLOCK.test(tag)) out.push('\n');
      if (tag === 'A' && c.getAttribute('href') && !c.getAttribute('href').startsWith('#')) {
        let href = c.getAttribute('href'); try { href = new URL(href, base).href; } catch (e) {}
        const t = c.textContent.replace(/\s+/g, ' ').trim();
        if (t) out.push(` [${t}](${href}) `); continue;
      }
      walk(c);
      if (BLOCK.test(tag)) out.push('\n');
    }
  })(doc.body || doc);
  const title = (doc.querySelector('title') || {}).textContent || '';
  return (title ? `# ${title.trim()}\n\n` : '') + out.join('').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').replace(/ {2,}/g, ' ').trim();
}

/* ───────────── mô hình (stream) ───────────── */
const STREAM_IDLE_SEC = 180;   // mặc định cho NHÓM API: không nhận byte nào trong 3 phút → coi như API treo (đặt / tắt riêng từng nhóm)
/** Thời gian chờ của một nhóm API (giây); 0 = tắt. */
function groupStallSec(g) { return !g || g.stallOff ? 0 : Math.max(30, Math.min(+g.stallSec || STREAM_IDLE_SEC, 3600)); }
/** Giới hạn chờ (ms) cho một lời gọi; 0 = KHÔNG giới hạn (chờ đến khi API trả lời hoặc bấm ■).
 *  Chỉ NHÓM API mới có thời gian chờ; API thường không có. */
function streamIdleMs(cfg) {
  const st = SETTINGS || {};
  if (st._stallMs) return +st._stallMs;
  if (!cfg || !cfg.group) return 0;
  return groupStallSec((st.groups || []).find(x => x.id === cfg.group)) * 1000;
}
/** Header nội bộ báo phần Android đọc stream được im lặng bao lâu (0 = không giới hạn). Phần Android gỡ header này trước khi gửi. */
function readTimeoutHeader(cfg) { const ms = streamIdleMs(cfg); return { 'X-Octo-Read-Timeout': String(ms ? ms + 30000 : 0) }; }
/** Theo dõi "im lặng" của stream: gọi onIdle nếu quá lâu không có dữ liệu.
 *  wait(p): chờ p nhưng KHÔNG chờ mãi — khi treo hoặc khi bấm Dừng mà lời gọi gốc không chịu kết thúc, sau vài giây tự trả về. */
function idleGuard(onIdle, cfg) {
  let last = Date.now(), hit = false, kicked = false, wake = null;
  const limit = streamIdleMs(cfg);
  const fire = () => { if (wake) { const w = wake; wake = null; setTimeout(() => w({ status: -2, text: '' }), 3000); } };
  const timer = setInterval(() => { if (limit && !hit && Date.now() - last > limit) { hit = true; try { onIdle(); } catch (e) {} fire(); } }, 2000);
  return {
    bump: () => { last = Date.now(); }, stop: () => clearInterval(timer), get hit() { return hit; }, limit,
    kick: () => { kicked = true; fire(); },
    wait: p => Promise.race([p, new Promise(res => { wake = res; if (kicked || hit) fire(); })]),
  };
}
/** Số bước (từ 1) trong plan_step; model nhỏ hay đặt tên khác (step, id, number…) hoặc gửi dạng chữ "2". 0 = không có. */
function planStepIndex(i) {
  if (!i) return 0;
  for (const k of ['index', 'step', 'step_index', 'stepIndex', 'step_number', 'stepNumber', 'id', 'number', 'idx', 'n', 'i']) {
    const v = i[k]; if (v == null || v === '') continue;
    const n = Math.floor(+String(v).replace(/[^0-9.-]/g, ''));
    if (Number.isFinite(n)) return Math.max(1, n);
  }
  return 0;
}
/** Lỗi "API không phản hồi" (treo) — lỗi tạm, đánh dấu stall để nhóm API chuyển ngay sang API kế. */
function stallError(guard) {
  return Object.assign(apiError(0, `API không phản hồi trong ${Math.round(guard.limit / 1000)} giây (treo).`), { stall: true });
}
/** Phát hiện model (thường là model nhỏ/yếu) bị kẹt LẶP VÔ HẠN: đuôi văn bản là một đoạn ngắn lặp lại nhiều lần liên tiếp. */
function isRepeating(s) {
  if (!s || s.length < 400) return false;
  const tail = s.slice(-1600);
  for (let L = 12; L <= 140; L++) {
    const unit = tail.slice(-L);
    if (!unit.trim()) continue;
    let k = 1;
    while (k < 11 && tail.length >= L * (k + 1) && tail.slice(-L * (k + 1), -L * k) === unit) k++;
    if (k >= 8) return true;        // cùng một đoạn lặp ≥8 lần liên tiếp → coi là kẹt (ngưỡng cao để tránh báo nhầm bảng/danh sách)
  }
  return false;
}
/** Theo dõi luồng text, gọi onLoop() một lần khi thấy lặp vô hạn. Chỉ quét định kỳ cho nhẹ. */
function loopGuard(onLoop) {
  let fired = false, lastLen = 0;
  return {
    hit: false,
    check(text) {
      if (fired || !text || text.length - lastLen < 280) return;
      lastLen = text.length;
      if (isRepeating(text)) { fired = this.hit = true; try { onLoop(); } catch (e) {} }
    },
  };
}
/** Mô hình đang dùng = một hồ sơ đã lưu (settings.profiles) — mỗi hồ sơ có provider, model, key, Base URL, ngữ cảnh riêng. */
function activeProfile(settings) {
  const ps = settings.profiles || [];
  const g = activeGroup(settings);
  if (g) return (groupMembers(settings, g)[0] || groupEnabled(settings, g)[0]) || null;   // nhóm API: hồ sơ "đang dùng" = API đầu tiên còn bật (cho ảnh/OCR, tên…)
  return ps.find(p => p.id === settings.activeProfile) || ps[0] || null;
}
/* ───── NHÓM API (bản 232) ─────
   settings.groups = [{ id:'g…', name, mode:'failover'|'roundrobin', members:[profileId…], fails:{id:n}, disabled:{id:{reason,t}}, rr:n }]
   failover  : dùng tiếp API đang dùng (g.lastId); lỗi/hết lượt → sang API kế theo thứ tự và DÙNG TIẾP API đó; hết danh sách mới quay lại API đầu (đi hết một vòng).
               Lỗi 3 lần LIÊN TIẾP → ĐÓNG API đó trong nhóm (hiện đỏ kèm lý do, bật lại trong Cài đặt).
   roundrobin: mỗi lần gọi dùng API kế tiếp theo vòng; API lỗi → thử API sau (cũng tính lỗi như trên). */
/* Bản 232: API nào đang bận — để agent con chọn API rảnh nhất trong nhóm.
   inflight[id] = số lời gọi đang chạy trên API đó; owner: agent (ctl.agentKey) → API nó dùng gần nhất (giữ tới khi agent đó xong lượt). */
const API_USE = {
  inflight: {}, owner: new Map(),
  load(id, self) { let n = +this.inflight[id] || 0; for (const [k, v] of this.owner) if (v === id && k !== self) n++; return n; },
  begin(id, ctl) { if (!id) return; this.inflight[id] = (+this.inflight[id] || 0) + 1; if (ctl && ctl.agentKey) this.owner.set(ctl.agentKey, id); },
  end(id) { if (id && this.inflight[id] > 0) this.inflight[id]--; },
  release(ctl) { if (ctl && ctl.agentKey) this.owner.delete(ctl.agentKey); },
};
/** Cài đặt cho agent con: mô hình/nhóm API riêng (settings.subModel, rỗng = giống agent chính) và tự chọn API rảnh trong nhóm. */
function subSettings(settings) {
  const id = settings && settings.subModel;
  const ok = id && ((settings.profiles || []).some(p => p.id === id) || (settings.groups || []).some(x => x.id === id));
  return new Proxy(settings, { get: (t, k) => k === 'activeProfile' ? (ok ? id : t.activeProfile) : k === 'subBalance' ? true : t[k] });
}
const GROUP_MAX_FAILS = 2;   // mỗi API: gọi 1 lần + thử lại 1 lần; vẫn lỗi thì tắt API đó trong nhóm (cả hai chế độ)
function activeGroup(settings) { const id = settings && settings.activeProfile; return id ? (settings.groups || []).find(g => g.id === id) || null : null; }
const GROUP_COOL_SEC = 30;   // mặc định: lỗi tạm (quá tải, giới hạn theo phút, mạng) → API nghỉ 30 giây rồi tự bật lại (đặt riêng từng nhóm: g.coolSec)
const groupCoolSec = g => +g.coolSec > 0 ? +g.coolSec : +g.coolMin > 0 ? +g.coolMin * 60 : GROUP_COOL_SEC;
/** Máy chủ bảo chờ bao lâu (Gemini "retryDelay": "41s", "Please retry in 12.5s", "retry after 30 seconds"…) → mili giây, không có thì 0. */
function retryAfterMs(e) {
  const t = String((e && e.raw) || '') + ' ' + String((e && e.message) || '');
  const m = t.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i) || t.match(/retry (?:again )?(?:in|after)\s+(\d+(?:\.\d+)?)\s*(?:s\b|sec|second)/i);
  if (m) return Math.min(3600, +m[1]) * 1000;
  const h = e && e.retryAfter; return h > 0 ? Math.min(3600, h) * 1000 : 0;
}
/** API đang tạm nghỉ trong nhóm? (hết hạn thì tự xoá) */
function groupCool(g, id) {
  const c = g && g.cool && g.cool[id];
  if (!c) return null;
  if (c.until > Date.now()) return c;
  delete g.cool[id]; return null;
}
/** Các API được bật trong nhóm (kể cả đang tạm nghỉ). */
function groupEnabled(settings, g) {
  const ps = settings.profiles || [], off = g.disabled || {};
  return (g.members || []).map(id => ps.find(p => p.id === id)).filter(p => p && !off[p.id]);
}
/** Các API dùng được NGAY (bật và không tạm nghỉ). */
function groupMembers(settings, g) { return groupEnabled(settings, g).filter(p => !groupCool(g, p.id)); }
/** Hết lượt gọi TRONG NGÀY (khác giới hạn theo phút): Gemini ghi quotaId/metric có "PerDay", máy chủ khác ghi "daily" / "per day". */
function dailyQuotaError(e) {
  if (!e || !(e.status === 429 || e.status === 403 || e.status === 402)) return false;
  const t = String(e.raw || '') + ' ' + String(e.message || '');
  if (/insufficient_quota/i.test(t)) return true;                                                       // OpenAI: hết tiền / hết hạn mức
  if (/per[ _-]?day|perday|requestsperday|daily|quota.{0,40}\bday\b|lượt.{0,20}ngày/i.test(t)) return true;   // Gemini QuotaFailure ghi rõ theo NGÀY
  return false;   // còn lại (kể cả "exceeded your current quota" không ghi rõ theo ngày) → chỉ tạm nghỉ rồi thử lại
}
/** quotaId / quotaMetric trong lỗi (Gemini QuotaFailure) để ghi vào nhật ký Kiểm tra. */
function quotaIdOf(e) {
  const r = String((e && e.raw) || ''), ids = [];
  r.replace(/"(quotaId|quotaMetric)"\s*:\s*"([^"]+)"/g, (m, k, v) => { ids.push(k + ': ' + v); return m; });
  return ids.join(', ');
}
/** Lý do ngắn, dễ đọc cho dòng API trong nhóm (lỗi gốc vẫn giữ trong nhật ký Kiểm tra). */
function apiShortWhy(e) {
  const s = e && e.status, m = String((e && e.message) || '');
  if (dailyQuotaError(e)) return 'hết hạn mức ngày';
  if (s === 401 || /api[ _-]?key (is )?(not valid|invalid)|invalid[ _-]api[ _-]?key|incorrect api key/i.test(m)) return 'API key sai hoặc hết hiệu lực';
  if (s === 403) return 'không có quyền dùng model này';
  if (s === 404 || /no such model|model .{0,60}(not found|does not exist)/i.test(m)) return 'không tìm thấy model';
  if (s === 400) return 'máy chủ từ chối yêu cầu';
  if (s === 429) return /quota/i.test(String((e && e.raw) || '') + m) ? 'vượt hạn mức theo phút' : 'vượt giới hạn theo phút';
  if (s === 503 || /overloaded|high demand|quá tải/i.test(m)) return 'máy chủ quá tải';
  if (s >= 500) return 'lỗi máy chủ';
  if (e && e.stall) return 'không phản hồi (treo)';
  if (!s || /network|timeout|timed out|fetch/i.test(m)) return 'lỗi mạng';
  return 'lỗi ' + s;
}
/** Lỗi cần người dùng sửa (sai key, không có quyền, sai tên model, yêu cầu sai) → tắt hẳn. Còn lại là lỗi tạm. */
function hardApiError(e) {
  if (!e) return false;
  if (e.hard) return true;
  const s = e.status, m = String(e.message || '');
  if (s === 400 || s === 401 || s === 403 || s === 404) return true;
  return /api[ _-]?key (is )?(not valid|invalid)|invalid[ _-]api[ _-]?key|incorrect api key|unauthori[sz]ed|permission denied|no such model|model .{0,60}(not found|does not exist)/i.test(m) && !(s === 0 || s === 429 || s >= 500);
}
// Model KHÔNG xem được ảnh? → do công tắc hồ sơ "noVision" (người dùng bật khi server thiếu mmproj) HOẶC đã học qua lỗi 500 trong phiên.
// Khi true: bỏ ảnh base64 khỏi prompt, và view_image tự OCR đọc chữ thay vì trả ảnh — để model không bao giờ bịa về ảnh nó không thấy.
function modelBlind(chat) { return !!(chat && chat._noImg) || !!(activeProfile(SETTINGS) || {}).noVision; }   // công tắc hồ sơ "luôn OCR" (giữ theo yêu cầu) HOẶC đã học qua lỗi; bản 232 còn tự OCR khi máy chủ báo không nhận ảnh
function profileCfg(p, settings) {
  const P = PROVIDERS[p.provider] || PROVIDERS.custom;
  return {
    id: p.id, provider: p.provider, wire: P.wire,
    base: (p.baseUrl || P.base || '').trim().replace(/\/$/, ''),
    model: (p.model || P.model || '').trim(),
    key: (p.key || '').trim(),
    ctx: +p.ctx || 0,
    maxTokens: +settings.maxTokens || 8192,
  };
}
/** Bản 232: model cho KIỂM TRA CHỐNG KẸT — ưu tiên: chọn ở trang Kiểm tra (theo từng chat) > chọn trong Cài đặt > model đang dùng. */
function stuckProfile(settings, chat) {
  const ps = settings.profiles || [], byId = id => id && ps.find(p => p.id === id);
  const c = byId(chat && chat.stuckProfile); if (c) return { p: c, src: 'chat' };
  const s = byId(settings.stuckProfile); if (s) return { p: s, src: 'settings' };
  return { p: activeProfile(settings), src: 'active' };
}
function stuckCfg(settings, chat) { const p = stuckProfile(settings, chat).p; return p ? profileCfg(p, settings) : apiCfg(settings); }
function apiCfg(settings) {
  const g = activeGroup(settings);
  if (g) {
    const ms = groupMembers(settings, g).length ? groupMembers(settings, g) : groupEnabled(settings, g);
    if (!ms.length) return { provider: 'none', wire: 'none', base: '', model: '', key: '', ctx: 0, maxTokens: +settings.maxTokens || 8192, group: g.id, groupName: g.name, groupEmpty: true };
    return Object.assign(profileCfg(ms[0], settings), { group: g.id, groupName: g.name || 'Nhóm', balance: !!settings.subBalance });
  }
  const p = activeProfile(settings);
  return p ? profileCfg(p, settings) : { provider: 'none', wire: 'none', base: '', model: '', key: '', ctx: 0, maxTokens: +settings.maxTokens || 8192 };
}

/** Giới hạn độ dài trả lời cho các lời gọi model PHỤ (tóm tắt, giám sát, chống kẹt, thử kết nối):
 *  giao thức OpenAI → KHÔNG gửi max_tokens (model dùng mặc định; model suy luận không bị hết token giữa chừng);
 *  giao thức Anthropic BẮT BUỘC có max_tokens → dùng số đã cài cho model (mặc định 8192). */
function freeCap(cfg) { return cfg && cfg.wire === 'anthropic' ? (+cfg.maxTokens || 8192) : undefined; }

/** Gọi model: hồ sơ đơn → gọi thẳng; NHÓM API → chọn API theo chế độ, lỗi thì chuyển API. */
function cfgProblem(c) {
  if (c.wire === 'anthropic' && !c.key) return 'chưa có API key';
  if (c.wire === 'openai' && !c.base) return 'chưa có Base URL';
  if (c.wire === 'openai' && !c.key && !['ollama', 'custom'].includes(c.provider)) return 'chưa có API key';
  return '';
}
async function callModel(cfg, system, messages, tools, onUpdate, ctl) {
  if (!cfg || !cfg.group) { API_USE.begin(cfg && cfg.id, ctl); try { return await (cfg.wire === 'anthropic' ? streamAnthropic : streamOpenAI)(cfg, system, messages, tools, onUpdate, ctl); } finally { API_USE.end(cfg && cfg.id); } }
  const st = SETTINGS || {}, g = (st.groups || []).find(x => x.id === cfg.group);
  if (!g) throw new Error('Nhóm API đã bị xoá — chọn lại mô hình.');
  const hook = (kind, text, detail) => { try { API_HOOK.onGroup && API_HOOK.onGroup(kind, text, detail); } catch (x) {} };
  g.fails = g.fails || {}; g.disabled = g.disabled || {};
  g.cool = g.cool || {};
  let ms = groupMembers(st, g);
  if (!ms.length) {
    const en = groupEnabled(st, g);
    if (!en.length) throw new Error(`Nhóm API ${g.name || ''} không còn API nào bật — vào Cài đặt › Nhóm API để bật lại.`);
    // mọi API đang tạm nghỉ → chờ API được bật lại sớm nhất rồi gọi tiếp (không báo lỗi)
    const until = Math.min(...en.map(p => (groupCool(g, p.id) || { until: Date.now() }).until));
    hook('api', `⏳ Mọi API trong nhóm ${g.name} đang tạm nghỉ — chờ API sớm nhất được bật lại`, '');
    while (Date.now() < until) {
      if (ctl && ctl.stopped) throw Object.assign(new Error('Đã dừng'), { aborted: true });
      const left = Math.max(0, Math.ceil((until - Date.now()) / 1000));
      try { ctl && ctl.onWait && ctl.onWait(`⏳ Mọi API trong nhóm ${g.name} đang tạm nghỉ — thử lại sau ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`); } catch (x) {}
      await new Promise(res => setTimeout(res, Math.min(1000, until - Date.now() + 20)));
    }
    try { ctl && ctl.onWait && ctl.onWait(null); } catch (x) {}
    ms = groupMembers(st, g);
    if (!ms.length) ms = en;
  }
  if (g.mode === 'roundrobin' || cfg.balance) { const k = (+g.rr || 0) % ms.length; g.rr = (k + 1) % ms.length; ms = ms.slice(k).concat(ms.slice(0, k)); }
  else if (g.lastId) {   // dự phòng: bắt đầu từ API đang dùng (hoặc API ngay sau nó nếu nó đang nghỉ/tắt) — không quay về API số 1 khi chưa hết vòng
    const mem = g.members || [], at = mem.indexOf(g.lastId);
    if (at >= 0) { const pos = p => (mem.indexOf(p.id) - at + mem.length) % mem.length; ms = ms.slice().sort((a, b) => pos(a) - pos(b)); }
  }
  if (cfg.balance) { const self = ctl && ctl.agentKey, ld = new Map(ms.map(p => [p.id, API_USE.load(p.id, self)])); ms = ms.slice().sort((a, b) => ld.get(a.id) - ld.get(b.id)); }   // agent con: ưu tiên API không agent nào đang dùng, rồi API ít agent dùng nhất
  let last = null;
  for (let i = 0; i < ms.length; i++) {
    const p = ms[i], base = profileCfg(p, st);
    const mc = Object.assign({}, cfg, base, { group: g.id, groupName: g.name, maxTokens: cfg.maxTokens, stripImages: !!(cfg.stripImages || p.noVision) });
    if (mc.wire === 'anthropic' && !mc.maxTokens) mc.maxTokens = +st.maxTokens || 8192;
    const name = (p.name || '').trim() || mc.model;
    for (let att = 1; att <= GROUP_MAX_FAILS; att++) {
      try {
        const bad = cfgProblem(mc); if (bad) throw Object.assign(new Error(bad), { hard: true });
        API_USE.begin(p.id, ctl);
        let r; try { r = await (mc.wire === 'anthropic' ? streamAnthropic : streamOpenAI)(mc, system, messages, tools, onUpdate, ctl); } finally { API_USE.end(p.id); }
        g.fails[p.id] = 0;
        r.model = mc.model; r.servedBy = name; g.lastId = p.id;
        hook('api', `⇄ Nhóm ${g.name} (${g.mode === 'roundrobin' ? 'xoay vòng' : 'dự phòng'}) · trả lời bởi ${name}`, (i ? `đã thử ${i} API lỗi trước đó · ` : '') + mc.base + ' · ' + mc.model);
        if (API_HOOK.save) try { API_HOOK.save(); } catch (x) {}
        return r;
      } catch (e) {
        if (e && (e.aborted || (ctl && ctl.stopped))) throw e;
        if (contextOverflow(e) || imageUnsupported(e)) throw e;   // lỗi do nội dung → để vòng chính nén / bỏ ảnh rồi gửi lại
        last = e;
        const why = clip(String((e && e.message) || e), 200);
        const qid = e && e.status === 429 ? quotaIdOf(e) : '';
        const whyLog = e && e.status === 429 ? why + ' · ' + (qid || 'không có quotaId') : why;   // ghi quotaId gốc để kiểm tra trên máy
        g.fails[p.id] = att;
        if (att < GROUP_MAX_FAILS && !(e && e.stall)) {   // treo → không thử lại cùng API (mỗi lần treo mất cả phút), chuyển luôn
          hook('api', `↻ ${name} lỗi — thử lại 1 lần (nhóm ${g.name})`, why);
          await new Promise(res => setTimeout(res, 800));
          if (ctl && ctl.stopped) throw Object.assign(new Error('Đã dừng'), { aborted: true });
          continue;
        }
        g.fails[p.id] = 0;
        const daily = dailyQuotaError(e);
        if (daily || hardApiError(e)) {
          g.disabled[p.id] = { reason: why, short: apiShortWhy(e), status: e && e.status, t: Date.now(), hard: true, daily };
          delete g.cool[p.id];
          hook('api', daily ? `⛔ Đã TẮT ${name} trong nhóm ${g.name} vì hết hạn mức ngày — chuyển sang API kế` : `⛔ Đã TẮT ${name} trong nhóm ${g.name} vì lỗi cần bạn sửa (key, tên model…) — chuyển sang API kế`, whyLog);
          try { API_HOOK.onDisable && API_HOOK.onDisable(name, g.name, why); } catch (x) {}
        } else {
          const coolMs = Math.max(groupCoolSec(g) * 1000, retryAfterMs(e));   // lấy thời gian dài hơn giữa cài đặt và máy chủ yêu cầu
          g.cool[p.id] = { until: Date.now() + coolMs, reason: why, short: apiShortWhy(e), status: e && e.status, t: Date.now() };
          hook('api', `⏸ ${name} tạm nghỉ ${Math.round(coolMs / 1000)} giây vì lỗi tạm — chuyển sang API kế (nhóm ${g.name})`, whyLog);
        }
        if (API_HOOK.save) try { API_HOOK.save(); } catch (x) {}
        break;
      }
    }
  }
  if (last) { last.message = `Mọi API trong nhóm ${g.name} đều lỗi. Lỗi cuối: ${last.message}`; throw last; }
  throw new Error('Nhóm API không có API nào dùng được.');
}
/** Lý do một lời gọi phụ không có chữ trả lời (để ghi vào Kiểm tra thay cho câu chung chung). */
function emptyReason(r) {
  const stop = r && r.stop, why = (stop === 'length' || stop === 'max_tokens') ? 'hết token khi đang suy luận' : 'model trả về rỗng';
  return why + (stop ? ' (finish=' + stop + ')' : '') + (r && r.reasoning ? ' — chỉ có phần suy luận, không có câu trả lời' : '');
}

/** Đọc kết luận chống kẹt từ câu trả lời của model, CHỊU được: khối ```json, nháy đơn, True/False, chữ thừa,
 *  JSON bị cắt, hoặc trả lời bằng chữ (KET/OK, STUCK/NOT STUCK, "có lặp"/"không lặp"). loose=true: chỉ tìm khoá ket_qua (dùng cho phần suy luận). */
function parseStuckVerdict(raw, loose) {
  const t = String(raw || '').replace(/<\/?think>/gi, ' ').trim();
  if (!t) return null;
  const why0 = (t.match(/["']?giai_thich["']?\s*[:=]\s*["']([^"'\n]{0,400})/i) || [])[1] || '';
  const mk = (stuck, why) => ({ stuck, why: String(why || '').replace(/\s+/g, ' ').trim().slice(0, 300) });
  const objs = t.match(/\{[^{}]*\}/g) || [];
  for (const o of objs.reverse()) {
    for (const cand of [o, o.replace(/'/g, '"').replace(/\bTrue\b/g, 'true').replace(/\bFalse\b/g, 'false').replace(/,\s*\}/g, '}')]) {
      try { const j = JSON.parse(cand); if (j && 'ket_qua' in j) { const kq = j.ket_qua; const st = kq === true || /^\s*(true|1|có|co|yes)\s*$/i.test(String(kq)); return mk(st, j.giai_thich || why0); } } catch (e) {}
    }
  }
  const kv = t.match(/["']?ket_qua["']?\s*[:=]\s*["']?(true|false|1|0|có|không|yes|no)\b/i);
  if (kv) return mk(/^(true|1|có|yes)$/i.test(kv[1]), why0);
  if (loose) return null;
  const head = t.replace(/^[`*_#>\s-]+/, '').slice(0, 200);
  const rest = () => head.replace(/^\S+[\s.:,-]*/, '');
  if (/^(KHÔNG\s+KẸT|KHONG\s+KET|NOT\s+STUCK|OK|ỔN|KHÔNG)\b/i.test(head)) return mk(false, why0 || rest());
  if (/^(KẸT|KET|STUCK|CÓ\s+KẸT|CÓ)\b/i.test(head)) return mk(true, why0 || rest());
  if (/^\s*(true|false)\s*\.?\s*$/i.test(t)) return mk(/true/i.test(t), '');
  return null;
}

function apiError(status, text) {
  return Object.assign(new Error(parseApiError(status, text)), { status, raw: String(text || '') });
}
function parseApiError(status, text) {
  try { let j = JSON.parse(text); if (Array.isArray(j)) j = j[0] || {}; const m = (j.error && (j.error.message || j.error)) || j.message; if (m) return `${typeof m === 'string' ? m : JSON.stringify(m)} (HTTP ${status})`; } catch (e) {}
  if (status === 0) return 'Không kết nối được tới máy chủ mô hình: ' + clip(text, 200);
  return `HTTP ${status}: ${clip(text, 400)}`;
}

function sseLoop(onEvent) {
  let buf = '';
  return chunk => {
    buf += chunk.replace(/\r/g, '');
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i); buf = buf.slice(i + 2);
      const lines = block.split('\n');
      const err = lines.find(l => l.startsWith('error:'));
      if (err) { const raw = err.slice(6).trim(); let o; try { o = JSON.parse(raw); } catch (x) { o = { message: raw }; } onEvent(JSON.stringify({ error: o.error || o })); continue; }
      const data = lines.filter(l => l.startsWith('data:')).map(l => l.slice(5).replace(/^ /, '')).join('\n');
      if (data) onEvent(data);
    }
  };
}

// Trường riêng của máy chủ khác (vd chữ ký Gemini b.extra/b.fnExtra/b.extraFrom) KHÔNG được gửi sang Anthropic (API này từ chối trường lạ)
const FOREIGN_KEYS = ['extra', 'fnExtra', 'extraFrom'];
function anthClean(messages) {
  return messages.map(m => !Array.isArray(m.content) || !m.content.some(b => b && FOREIGN_KEYS.some(k => k in b)) ? m
    : Object.assign({}, m, { content: m.content.map(b => { if (!b || !FOREIGN_KEYS.some(k => k in b)) return b; const o = Object.assign({}, b); FOREIGN_KEYS.forEach(k => delete o[k]); return o; }) }));
}
const REASON_MAX = 100000;
const RZ_BUDGET = { low: 1024, medium: 8192, high: 24576 };   // Gemini: số token suy nghĩ theo mức   // phần suy luận giữ tối đa 100.000 ký tự mỗi lượt (để hiện cho người dùng)
async function streamAnthropic(cfg, system, messages, tools, onUpdate, ctl) {
  const body = { model: cfg.model, max_tokens: cfg.maxTokens, system, messages: anthClean(messages), stream: true };
  if (tools.length) body.tools = tools.map(t => ({ name: t.name, description: toolDesc(t), input_schema: t.input_schema }));
  const blocks = []; let stop = null, usage = {}, apiErr = null, p;
  const guard = idleGuard(() => { try { p && p.cancel(); } catch (e) {} }, cfg);
  const loop = loopGuard(() => { try { p && p.cancel(); } catch (e) {} });
  p = Host.stream('POST', cfg.base + '/v1/messages',
    Object.assign({ 'content-type': 'application/json', 'x-api-key': cfg.key, 'anthropic-version': '2023-06-01' }, readTimeoutHeader(cfg)),
    JSON.stringify(body), sseLoop(data => {
      guard.bump();
      let e; try { e = JSON.parse(data); } catch (x) { return; }
      if (!e.type && e.error) { apiErr = e.error; return; }
      switch (e.type) {
        case 'message_start': Object.assign(usage, (e.message && e.message.usage) || {}); break;
        case 'content_block_start': {
          const cb = e.content_block || {};
          blocks[e.index] = cb.type === 'tool_use' ? { type: 'tool_use', id: cb.id, name: cb.name, input: {}, _json: '' }
            : cb.type === 'text' ? { type: 'text', text: cb.text || '' } : cb.type === 'thinking' ? { type: 'reasoning', text: cb.thinking || '', _skip: true, t0: Date.now(), t1: 0 } : { type: cb.type, _skip: true };
          break;
        }
        case 'content_block_delta': {
          const b = blocks[e.index], d = e.delta || {}; if (!b) break;
          if (d.type === 'text_delta') { b.text += d.text; loop.check(b.text); }
          else if (d.type === 'input_json_delta') b._json += d.partial_json || '';
          else if (d.type === 'thinking_delta' && b.type === 'reasoning' && b.text.length < REASON_MAX) b.text += d.thinking || '';
          break;
        }
        case 'content_block_stop': {
          const b = blocks[e.index];
          if (b && b.type === 'tool_use') { try { b.input = b._json ? JSON.parse(b._json) : {}; } catch (x) { b.input = { _raw: b._json }; } delete b._json; }
          if (b && b.type === 'reasoning') b.t1 = Date.now();
          break;
        }
        case 'message_delta': stop = (e.delta && e.delta.stop_reason) || stop; Object.assign(usage, e.usage || {}); break;
        case 'error': apiErr = e.error || { message: 'Lỗi API' }; break;
      }
      onUpdate(blocks.filter(b => b && (!b._skip || (b.type === 'reasoning' && b.text))));
    }));
  ctl.cancel = () => { try { p.cancel(); } catch (e) {} guard.kick(); };
  let res; try { res = await guard.wait(p); } finally { guard.stop(); }
  if (loop.hit && !ctl.stopped) {   // model lặp text vô hạn → CẮT luồng này cho đỡ tốn, nhưng KHÔNG dừng nhiệm vụ: giữ phần đã có, vòng sau tự nhắc đổi hướng
    for (const b of blocks) if (b && b.type === 'tool_use' && b._json !== undefined) { try { b.input = b._json ? JSON.parse(b._json) : {}; } catch (x) { b.input = {}; } delete b._json; }
    return { blocks: blocks.filter(b => b && !b._skip && (b.type !== 'text' || b.text)), stop, usage, _looped: true };
  }
  if (guard.hit && !ctl.stopped) throw stallError(guard);
  if (res.status === -1 || ctl.stopped) throw Object.assign(new Error('Đã dừng'), { aborted: true, partial: blocks.filter(b => b && b.type === 'text' && b.text) });
  if (res.status !== 200) throw apiError(res.status, res.text);
  if (apiErr) throw apiError({ overloaded_error: 529, rate_limit_error: 429, api_error: 500 }[apiErr.type] || 400, JSON.stringify({ error: apiErr }));
  for (const b of blocks) if (b && b.type === 'tool_use' && b._json !== undefined) { try { b.input = b._json ? JSON.parse(b._json) : {}; } catch (x) { b.input = {}; } delete b._json; }
  const rzb = blocks.filter(b => b && b.type === 'reasoning' && b.text), reasoning = rzb.map(b => b.text).join('\n\n'), reasoningMs = rzb.reduce((n, b) => n + ((b.t1 || Date.now()) - b.t0), 0);
  return { blocks: blocks.filter(b => b && !b._skip && (b.type !== 'text' || b.text) && (b.type !== 'tool_use' || String(b.name || '').trim())), stop, usage, reasoning, reasoningMs };
}

// Đếm "độ dài" nội dung để ước lượng token — bản 232: ẢNH KHÔNG TÍNH (0) theo yêu cầu, không đếm base64 → tránh nén oan / báo tụt ngữ cảnh oan
function msgChars(content) {
  if (!Array.isArray(content)) return JSON.stringify(content || '').length;
  let n = 0;
  for (const b of content) {
    if (b.type === 'image') continue;   // ảnh không tính
    if (b.type === 'tool_result' && Array.isArray(b.content)) {
      for (const c of b.content) n += c.type === 'image' ? 0 : JSON.stringify(c).length;
      continue;
    }
    n += JSON.stringify(b).length;
  }
  return n;
}
// Chỉ số lượt NGƯỜI dùng cuối (tin có text, không phải tool_result) — ảnh ở các lượt TRƯỚC đó sẽ bị bỏ khi gửi
function lastHumanTurn(messages) {
  let idx = -1;
  for (let k = 0; k < messages.length; k++) { const m = messages[k]; if (m.role === 'user' && Array.isArray(m.content) && m.content.some(b => b.type === 'text') && !m.content.some(b => b.type === 'tool_result')) idx = k; }
  return idx;
}
/* Trường LẠ trên tin trả lời / lệnh gọi công cụ (vd Gemini: tool_calls[i].extra_content.google.thought_signature)
   phải được giữ NGUYÊN và gửi trả lại ở các lượt sau, nếu không Gemini báo 400 "missing a thought_signature".
   Lưu vào khối (b.extra / b.fnExtra, kèm b.extraFrom = base URL) và chỉ gửi lại cho ĐÚNG máy chủ đã cấp. */
function mergeExtra(a, b) {
  const o = Object.assign({}, a || {});
  for (const k in b) o[k] = (o[k] && typeof o[k] === 'object' && !Array.isArray(o[k]) && b[k] && typeof b[k] === 'object' && !Array.isArray(b[k])) ? mergeExtra(o[k], b[k]) : b[k];
  return o;
}
const GEMINI_SKIP_SIG = 'skip_thought_signature_validator';   // chữ ký giả Google cho phép dùng với lệnh gọi KHÔNG do Gemini tạo (đổi model giữa chừng, lịch sử dựng lại)
function hasSig(c) { return !!(c && c.extra_content && c.extra_content.google && c.extra_content.google.thought_signature); }
function toOpenAI(system, messages, stripImages, opts) {
  opts = opts || {};
  const same = b => !!(b && b.extraFrom && opts.base && b.extraFrom === opts.base);
  // stripImages=true: BỎ ảnh toàn bộ (model không xem được ảnh). Ngoài ra ảnh của các lượt CŨ cũng bị bỏ — chỉ gửi ảnh của lượt hiện tại khi cần.
  const out = [{ role: 'system', content: system }];
  const lastHuman = lastHumanTurn(messages);
  // Lỗi 400 "tool_calls[0].function.name must be a non-empty string": một số model (qua OpenRouter) phát lệnh gọi công cụ TÊN RỖNG.
  // Bỏ các lệnh đó khi gửi lại, và đổi kết quả công cụ không còn lệnh gọi tương ứng thành văn bản thường (tránh lỗi "tool_call_id không tồn tại").
  const okIds = new Set();
  for (const m of messages) if (m.role === 'assistant' && Array.isArray(m.content)) for (const b of m.content) if (b.type === 'tool_use' && String(b.name || '').trim()) okIds.add(b.id);
  for (let mi = 0; mi < messages.length; mi++) {
    const m = messages[mi];
    const dropImg = stripImages || mi < lastHuman;   // ảnh ở lượt cũ (trước yêu cầu hiện tại) → không gửi lại cho nhẹ
    if (m.role === 'user') {
      const texts = [], images = [];
      for (const b of m.content) {
        if (b.type === 'tool_result') {
          // model kiểu OpenAI không có trường is_error → ghi rõ vào nội dung để model biết công cụ đã lỗi
          const body = textOf(b.content) || '(trống)';
          if (!okIds.has(b.tool_use_id)) { texts.push('[Kết quả công cụ] ' + clip(body, 4000)); continue; }
          out.push({ role: 'tool', tool_call_id: b.tool_use_id, content: b.is_error ? '[CÔNG CỤ LỖI — kết quả có thể sai hoặc không đầy đủ, đừng coi là đúng]\n' + body : body });
          if (Array.isArray(b.content)) b.content.filter(x => x.type === 'image').forEach(x => images.push(x));
        } else if (b.type === 'text') texts.push(b.text);
        else if (b.type === 'image') images.push(b);
      }
      if (images.length && !dropImg) out.push({ role: 'user', content: [{ type: 'text', text: texts.join('\n') || '(ảnh từ công cụ)' }, ...images.map(x => ({ type: 'image_url', image_url: { url: `data:${x.source.media_type};base64,${x.source.data}` } }))] });
      else if (images.length) {
        // Ảnh KHÔNG gửi (lượt cũ model đã xem rồi, hoặc model không xem được ảnh) → bỏ bytes IM LẶNG, không chèn ghi chú nào.
        // Đường dẫn ảnh đã nằm sẵn trong text ("[Ảnh đã lưu: …]") hoặc trong kết quả công cụ (vd ảnh chụp màn hình),
        // nên model vẫn biết ảnh ở đâu và tự gọi view_image khi cần — khỏi câu thừa để model khỏi chép lại.
        const body = texts.join('\n');
        if (body) out.push({ role: 'user', content: body });
      }
      else if (texts.length) out.push({ role: 'user', content: texts.join('\n') });
    } else {
      const msg = { role: 'assistant', content: m.content.filter(b => b.type === 'text').map(b => b.text).join('\n') || null };
      for (const b of m.content) if (b.type === 'text' && same(b) && b.extra) Object.assign(msg, b.extra);
      const calls = m.content.filter(b => b.type === 'tool_use' && okIds.has(b.id)).map(b => {
        const c = { id: b.id, type: 'function', function: { name: String(b.name).trim(), arguments: JSON.stringify(b.input || {}) } };
        if (same(b)) { if (b.extra) Object.assign(c, b.extra); if (b.fnExtra) Object.assign(c.function, b.fnExtra); }
        return c;
      });
      // Gemini: lệnh gọi ĐẦU của mỗi lượt cần chữ ký; lệnh không có (model khác tạo, hoặc bản cũ chưa lưu) → dùng chữ ký giả Google cho phép
      if (opts.gemini && calls.length && !calls.some(hasSig)) calls[0].extra_content = mergeExtra(calls[0].extra_content, { google: { thought_signature: GEMINI_SKIP_SIG } });
      if (calls.length) msg.tool_calls = calls;
      if (!calls.length && msg.content == null) msg.content = '…';
      out.push(msg);
    }
  }
  return out;
}

/* Tham số TUỲ CHỌN: vài máy chủ "OpenAI-compatible" (vd Gemini generativelanguage.googleapis.com/v1beta/openai)
   trả 400 "Unknown name \"frequency_penalty\"". Gemini: không gửi phạt lặp. Máy chủ khác: gặp 400 nêu đúng tên
   một tham số tuỳ chọn → bỏ tham số đó, thử lại, NHỚ theo base URL (các lần sau không gửi nữa) và ghi vào trang Kiểm tra. */
const OPTIONAL_PARAMS = ['extra_body', 'reasoning', 'reasoning_effort', 'frequency_penalty', 'presence_penalty', 'logit_bias', 'seed', 'top_k', 'top_p', 'min_p', 'repetition_penalty', 'parallel_tool_calls', 'stream_options', 'max_tokens'];
const OAI_DELTA_KEYS = new Set(['role', 'content', 'tool_calls', 'reasoning', 'reasoning_content', 'reasoning_details', 'refusal', 'function_call', 'audio', 'annotations']);
const paramDrops = {};                 // base URL → Set tên tham số đã bỏ
const API_HOOK = { onDrop: null };     // app.js gắn hàm ghi sự kiện
function noPenalty(cfg) { return cfg.provider === 'gemini' || /generativelanguage\.googleapis\.com/i.test(cfg.base || ''); }
function unknownParam(status, raw) {
  if (status !== 400 && status !== 422) return '';
  const s = String(raw || '');
  if (/include_thoughts|thinking_config|thinking[ _]?budget|budget \d+ is invalid|only works in thinking mode|extra_body|thinking is not (?:supported|enabled)/i.test(s)) return 'extra_body';   // Gemini không nhận yêu cầu gửi suy nghĩ → bỏ
  const pats = [/Unknown name \\*"([A-Za-z_]+)\\*"/i, /Unrecognized request arguments? supplied:?\s*([A-Za-z_]+)/i,
    /unknown (?:field|parameter|argument)s?:?\s*[`'"\\]*([A-Za-z_]+)/i, /[`'"]([A-Za-z_]+)[`'"]\s*(?:is not supported|is not allowed|is not permitted|not supported)/i,
    /\b([a-z_]+) is not supported/i, /Extra inputs are not permitted[\s\S]{0,200}?[`'"]([A-Za-z_]+)[`'"]/i, /property [`'"]?([A-Za-z_]+)[`'"]? is unsupported/i];
  for (const r of pats) { const m = s.match(r); if (m && OPTIONAL_PARAMS.includes(m[1])) return m[1]; }
  return '';
}
async function streamOpenAI(cfg, system, messages, tools, onUpdate, ctl) {
  const omit = paramDrops[cfg.base || ''] || (paramDrops[cfg.base || ''] = new Set());
  const dropped = [];
  for (let i = 0; ; i++) {
    try {
      const r = await streamOpenAIOnce(cfg, system, messages, tools, onUpdate, ctl, omit);
      if (dropped.length) r.dropped = dropped;
      return r;
    } catch (e) {
      const f = i < 4 && e && !e.aborted ? unknownParam(e.status, e.raw) : '';
      if (!f || omit.has(f)) throw e;
      omit.add(f); dropped.push(f);
      try { API_HOOK.onDrop && API_HOOK.onDrop(f, cfg, e.message); } catch (x) {}
    }
  }
}
async function streamOpenAIOnce(cfg, system, messages, tools, onUpdate, ctl, omit) {
  // max_tokens (chặn sinh vô hạn) + phạt lặp lại để model nhỏ đỡ kẹt lặp (trừ Gemini: không nhận)
  const body = { model: cfg.model, max_tokens: cfg.maxTokens, messages: toOpenAI(system, messages, cfg.stripImages, { base: cfg.base || '', gemini: noPenalty(cfg) }), stream: true };
  if (!noPenalty(cfg)) { body.frequency_penalty = 0.3; body.presence_penalty = 0.3; }
  // MỨC SUY LUẬN (chọn ở khung nhắn tin, theo từng phiên): auto | off | low | medium | high — chỉ áp cho lượt của agent (cfg.reasoning)
  const lv = cfg.reasoning;
  if (lv && noPenalty(cfg)) {   // Gemini: luôn xin gửi kèm phần suy nghĩ (trả về trong thẻ <thought>); mức → ngân sách suy nghĩ
    body.extra_body = { google: { thinking_config: lv === 'off' ? { thinking_budget: 0 } : Object.assign({ include_thoughts: true }, RZ_BUDGET[lv] ? { thinking_budget: RZ_BUDGET[lv] } : {}) } };
  } else if (lv && lv !== 'auto') {
    if (cfg.provider === 'openrouter' || /openrouter\.ai/i.test(cfg.base || '')) body.reasoning = lv === 'off' ? { enabled: false } : { effort: lv };
    else if (lv !== 'off') body.reasoning_effort = lv;
    else if (cfg.provider === 'openai') body.reasoning_effort = 'minimal';
  }
  if (omit) for (const f of omit) delete body[f];
  if (tools.length) body.tools = tools.map(t => ({ type: 'function', function: { name: t.name, description: toolDesc(t), parameters: t.input_schema } }));
  const headers = { 'content-type': 'application/json' };
  if (cfg.key) headers.authorization = 'Bearer ' + cfg.key;
  if (cfg.provider === 'openrouter') { headers['HTTP-Referer'] = 'https://github.com/thanhminh97'; headers['X-Title'] = 'Octopus'; }
  const text = { type: 'text', text: '' }; const calls = []; let stop = null, usage = {}, apiErr = null, p, reasoning = '', raw = '', tagThink = '', rzT0 = 0, rzT1 = 0;
  const rzAll = () => reasoning + (tagThink ? (reasoning ? '\n\n' : '') + tagThink : '');
  const rzMark = () => { if (rzT0 && !rzT1) rzT1 = Date.now(); };   // câu trả lời/công cụ bắt đầu về → hết thời gian suy luận
  const view = () => (rzAll() ? [{ type: 'reasoning', text: rzAll(), t0: rzT0, t1: rzT1 }] : []).concat([text, ...calls].filter(b => b && (b.type !== 'text' || b.text)));   // khối 'reasoning' CHỈ để hiện khi đang về, không gửi lại cho model
  const finalCalls = () => { const out = []; for (const c of calls) { if (!c) continue; if (c._json !== undefined) { try { c.input = c._json ? JSON.parse(c._json) : {}; } catch (x) { c.input = { _raw: c._json }; } delete c._json; } c.name = String(c.name || '').trim(); if (c.name) out.push(c); } return out; };   // bỏ lệnh gọi công cụ TÊN RỖNG (gây lỗi HTTP 400 khi gửi lại)
  const guard = idleGuard(() => { try { p && p.cancel(); } catch (e) {} }, cfg);
  const loop = loopGuard(() => { try { p && p.cancel(); } catch (e) {} });
  p = Host.stream('POST', cfg.base + '/chat/completions', Object.assign({}, headers, readTimeoutHeader(cfg)), JSON.stringify(body), sseLoop(data => {
    guard.bump();
    if (data.trim() === '[DONE]') return;
    let e; try { e = JSON.parse(data); } catch (x) { return; }
    if (e.error) { apiErr = typeof e.error === 'object' ? e.error : { message: String(e.error) }; return; }
    if (e.usage) usage = e.usage;
    const ch = (e.choices || [])[0]; if (!ch) return;
    const d = ch.delta || ch.message || {};
    if (typeof d.content === 'string' && d.content) {
      raw += d.content;
      if (/<thought>/i.test(raw)) {   // Gemini gửi suy nghĩ trong thẻ <thought>…</thought> ở đầu nội dung → tách ra phần suy luận
        const th = []; const ans = raw.replace(/<thought>([\s\S]*?)(?:<\/thought>|$)/gi, (m, x) => { th.push(x); return ''; });
        tagThink = th.join('\n').trim().slice(0, REASON_MAX); if (tagThink && !rzT0) rzT0 = Date.now();
        text.text = ans.replace(/^\s+/, ''); if (text.text) rzMark();
      } else { text.text = raw; rzMark(); }
      loop.check(text.text);
    }
    for (const k in d) if (!OAI_DELTA_KEYS.has(k) && d[k] != null) { text.extra = mergeExtra(text.extra, { [k]: d[k] }); text.extraFrom = cfg.base || ''; }   // trường lạ ở tin trả lời (vd extra_content) → giữ
    { const rz = typeof d.reasoning === 'string' ? d.reasoning : typeof d.reasoning_content === 'string' ? d.reasoning_content : ''; if (rz && reasoning.length < REASON_MAX) { reasoning += rz; if (!rzT0) rzT0 = Date.now(); } }   // phần SUY LUẬN (OpenRouter/DeepSeek…) — trước đây bỏ qua
    (d.tool_calls || []).forEach((tc, k) => {
      const idx = tc.index == null ? k : tc.index;
      const c = calls[idx] || (calls[idx] = { type: 'tool_use', id: tc.id || `call_${Date.now()}_${idx}`, name: '', input: {}, _json: '' }); rzMark();
      if (tc.id) c.id = tc.id;
      if (tc.function) { if (tc.function.name) c.name += tc.function.name; if (tc.function.arguments) c._json += tc.function.arguments; }
      // giữ NGUYÊN mọi trường lạ (Gemini: extra_content.google.thought_signature) để gửi trả lại đúng như nhận
      for (const k in tc) if (!['index', 'id', 'type', 'function'].includes(k) && tc[k] != null) { c.extra = mergeExtra(c.extra, { [k]: tc[k] }); c.extraFrom = cfg.base || ''; }
      if (tc.function) for (const k in tc.function) if (k !== 'name' && k !== 'arguments' && tc.function[k] != null) { c.fnExtra = mergeExtra(c.fnExtra, { [k]: tc.function[k] }); c.extraFrom = cfg.base || ''; }
    });
    if (ch.finish_reason) stop = ch.finish_reason;
    onUpdate(view());
  }));
  ctl.cancel = () => { try { p.cancel(); } catch (e) {} guard.kick(); };
  let res; try { res = await guard.wait(p); } finally { guard.stop(); }
  if (loop.hit && !ctl.stopped) {   // model lặp text vô hạn → CẮT luồng này cho đỡ tốn, nhưng KHÔNG dừng nhiệm vụ (bản cũ dùng biến 'blocks' không tồn tại ở nhánh OpenAI → lỗi)
    return { blocks: [text, ...finalCalls()].filter(b => b.type !== 'text' || b.text), stop, usage, _looped: true };
  }
  if (guard.hit && !ctl.stopped) throw stallError(guard);
  if (res.status === -1 || ctl.stopped) throw Object.assign(new Error('Đã dừng'), { aborted: true, partial: text.text ? [text] : [] });
  if (res.status !== 200) throw apiError(res.status, res.text);
  if (apiErr) throw apiError(apiErr.code >= 400 ? apiErr.code : 400, JSON.stringify({ error: apiErr }));
  const good = finalCalls();
  // một số model bọc phân tích trong <think>...</think>: bỏ THẺ nhưng GIỮ nội dung để hiện cùng câu trả lời/lệnh
  if (/<\/?think>/i.test(text.text)) text.text = text.text.replace(/<\/?think>/gi, '').replace(/^\s+/, '');
  return { blocks: [text, ...good].filter(b => b.type !== 'text' || b.text), stop, usage, reasoning: rzAll(), reasoningMs: rzT0 ? (rzT1 || Date.now()) - rzT0 : 0 };
}

/* ───────────── ngữ cảnh ───────────── */
const CTX_DEFAULT = { anthropic: 200000, openai: 128000, openrouter: 128000, gemini: 1000000, deepseek: 64000, groq: 128000, ollama: 8192, custom: 131072 };
const ctxCache = {};   // base URL → n_ctx do máy chủ báo
async function contextTokens(cfg, settings) {
  if (cfg && cfg.group) {   // nhóm: lấy ngữ cảnh NHỎ NHẤT trong các API còn bật (để lời gọi nào cũng vừa)
    const g = (settings.groups || []).find(x => x.id === cfg.group);
    let m = Infinity;
    for (const p of g ? groupEnabled(settings, g) : []) { try { m = Math.min(m, await contextTokens(profileCfg(p, settings), settings)); } catch (e) {} }
    if (isFinite(m) && m > 0) return m;
  }
  const manual = +cfg.ctx || 0;
  if (manual > 0) return manual;
  const ck = cfg.base + '|' + cfg.model;   // cache theo CẢ base + model (OpenRouter: nhiều model chung một base URL)
  if (ctxCache[ck]) return ctxCache[ck];
  if (cfg.wire === 'openai' && ['custom', 'ollama', 'openrouter'].includes(cfg.provider) && cfg.base) {
    const root = cfg.base.replace(/\/v1\/?$/, '');
    // llama.cpp: /props
    for (const u of (cfg.provider === 'openrouter' ? [] : [root + '/props', cfg.base + '/props'])) {
      try {
        const r = await Host.http('GET', u, cfg.key ? { authorization: 'Bearer ' + cfg.key } : {});
        if (r.status === 200) {
          const j = JSON.parse(r.text);
          const n = +((j.default_generation_settings || {}).n_ctx || j.n_ctx || 0);
          if (n > 0) return (ctxCache[ck] = n);
        }
      } catch (e) {}
    }
    // OpenAI-compatible: /models trả context_length / max_context cho từng model
    try {
      const r = await Host.http('GET', cfg.base.replace(/\/$/, '') + '/models', cfg.key ? { authorization: 'Bearer ' + cfg.key } : {});
      if (r.status === 200) {
        const j = JSON.parse(r.text), list = j.data || j.models || [];
        const pick = m => +(m && (m.context_length || m.max_context_length || m.max_context_window_tokens || m.context_window || (m.context || {}).total || (m.limits || {}).max_context_tokens || 0));
        const mm = list.find(x => (x.id || x.name) === cfg.model);
        // KHÔNG lấy số LỚN NHẤT của cả danh sách (OpenRouter liệt kê cả model 1–2 triệu token → ngưỡng nén sai). Chỉ dùng khi máy chủ có ≤3 model.
        const n = pick(mm) || (list.length <= 3 ? Math.max(0, ...list.map(pick)) : 0);
        if (n > 0) return (ctxCache[ck] = n);
      }
    } catch (e) {}
  }
  return (ctxCache[ck] = CTX_DEFAULT[cfg.provider] || 32768);
}
/**
 * NGƯỠNG NÉN THẬT (token + ký tự) — dùng CHUNG cho maybeCompact và cắt gọt trước khi gửi, để hai chỗ không lệch nhau.
 *  - Có "Giới hạn token prompt" → nén theo giới hạn đó, trừ khi ngữ cảnh của model/hồ sơ còn NHỎ hơn (khi đó báo rõ nguồn).
 *  - chat.ctxScale chỉ học TRONG một lượt (start() đặt lại = 1) → không còn tụt dần mãi về 0,05 như bản cũ.
 */
function compactLimit(cfg, nCtx, settings, chat) {
  const scale = Math.min(1, Math.max(0.3, (chat && chat.ctxScale) || 1));
  const reserve = Math.min(+cfg.maxTokens || 8192, Math.floor(nCtx / 4), 12000) + 4000;   // chỗ cho câu trả lời
  const modelTok = Math.max(2000, nCtx - reserve);
  const lim = +((settings || {}).promptLimit) || 0;
  let tokens, src;
  if (lim > 0 && lim <= modelTok) { tokens = lim; src = 'Giới hạn token prompt'; }
  else { tokens = modelTok; src = lim > 0 ? (cfg.ctx ? `Ngữ cảnh tối đa của hồ sơ model (${cfg.ctx}) nhỏ hơn giới hạn ${lim}` : `ngữ cảnh máy chủ (${nCtx}) nhỏ hơn giới hạn ${lim}`) : (cfg.ctx ? `Ngữ cảnh tối đa của hồ sơ model (${cfg.ctx})` : `ngữ cảnh máy chủ/mặc định (${nCtx})`); }
  return { tokens, chars: Math.floor(tokens * 2.6 * scale), src, nCtx, scale, floor: src === 'Giới hạn token prompt' ? 1000 : 3000, reserve };   // sàn: có giới hạn token prompt thì cho xuống 1000 ký tự (như bản cũ)
}
/** Server báo không nhận được ảnh (model text-only / server chưa nạp mmproj)? */
function imageUnsupported(e) {
  const t = (e && (e.raw || e.message)) || '';
  return /image input is not supported|image input not supported|does not support image|no multimodal|not a multimodal|mmproj|vision (is )?not support|image_url[^\n]*not support/i.test(t);
}
/** Lỗi tràn ngữ cảnh? Trả {prompt, ctx} (có thể 0 nếu không rõ) hoặc null. */
function contextOverflow(e) {
  const t = (e && (e.raw || e.message)) || '';
  if (!/exceed_context_size|exceeds the available context|context_length_exceeded|maximum context length|prompt is too long|context window|too many tokens|reduce the length/i.test(t)) return null;
  let m = t.match(/"n_prompt_tokens"\s*:\s*(\d+)[\s\S]*?"n_ctx"\s*:\s*(\d+)/) || t.match(/\((\d+) tokens\) exceeds the available context size \((\d+) tokens\)/);
  if (m) return { prompt: +m[1], ctx: +m[2] };
  m = t.match(/(\d{4,})\s*tokens?\s*>\s*(\d{4,})/) || t.match(/maximum context length is (\d+)[^\d]+(\d+)/);
  if (m) return /maximum context length/.test(t) ? { prompt: +m[2], ctx: +m[1] } : { prompt: +m[1], ctx: +m[2] };
  return { prompt: 0, ctx: 0 };
}
const transientError = e => !e.aborted && (e.status === 0 || e.status === 408 || e.status === 409 || e.status === 425 || e.status === 429 || e.status >= 500);

// ───────── CHỐNG KẸT (anti-stuck) ─────────
// Công cụ nào là "HÀNH ĐỘNG thay đổi trạng thái" (ngược với chỉ đọc/phân tích).
const DECISIVE_TOOLS = new Set(['write_file', 'edit_file', 'define_tool', 'remove_tool', 'save_self_patch', 'remove_self_patch', 'browser_type', 'browser_click', 'browser_upload', 'browser_download', 'browser_navigate', 'ask_user']);
// bash/android_shell chỉ tính là HÀNH ĐỘNG nếu lệnh có ghi/sửa (không phải chỉ đọc như cat/grep/ls/disasm).
const SHELL_WRITE_RE = /(^|[\s|;&(])(dd\b[^|;]*\bof=|cp\b|mv\b|rm\b|patch\b|tee\b|mkdir\b|touch\b|chmod\b|chown\b|ln\s|apk\s+add|pip\s+install|npm\s+i)|sed\s+-i|printf[^|;]*>|echo[^|;]*>|[^<>|]>>?[^>]|\.write\(|open\([^)]*['"][wa]/;
function isDecisiveCall(call) {
  const n = call.name, inp = call.input || {};
  if (n === 'bash' || n === 'android_shell') return SHELL_WRITE_RE.test(String(inp.command || ''));
  return DECISIVE_TOOLS.has(n);
}
function normTxt(s) { return String(s || '').toLowerCase().replace(/\s+/g, ' ').trim(); }
function hashStr(s) { let h = 0; for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0; return h; }
function jaccardWords(a, b) {
  const A = new Set(a.split(' ').filter(w => w.length > 3)), B = new Set(b.split(' ').filter(w => w.length > 3));
  if (!A.size || !B.size) return 0;
  let inter = 0; for (const w of A) if (B.has(w)) inter++;
  return inter / (A.size + B.size - inter);
}
// Tin người dùng THẬT gần nhất (không phải tin tự chèn, không phải kết quả công cụ) — dùng làm "neo" trong system prompt
function latestRequest(chat) {
  const ms = (chat && chat.messages) || [];
  for (let k = ms.length - 1; k >= 0; k--) {
    const m = ms[k];
    if (m.role !== 'user' || m.auto || m.hidden || !Array.isArray(m.content) || m.content.some(b => b.type === 'tool_result')) continue;
    const t = m.content.filter(b => b.type === 'text').map(b => b.text).join('\n').replace(/\[(Ảnh đã lưu|Đã tải lên tệp): [^\]]+\]/g, '').trim();
    if (t) return clip(t.replace(/\s+/g, ' '), 800);
  }
  return '';
}
function systemPrompt(chat, settings) {
  const info = Host.info(), home = Linux.home, lx = Host.linux();
  const now = new Date();
  const rs = Host.rootStatus();
  const vi = (settings.promptLang || 'vi') === 'vi';   // ngôn ngữ prompt
  const lean = settings.leanPrompt === true;           // bản thu gọn cho model nhỏ
  const custom = (settings.customTools || []).length ? (vi ? ' Công cụ của bạn: ' : ' Your tools: ') + settings.customTools.map(t => t.name).join(', ') + '.' : '';
  const dev = `${vi ? 'Thiết bị' : 'Device'} ${info.device || 'Android'} · Android ${info.android || '?'} · ${now.toLocaleString('vi-VN')}. ${vi ? 'Trả lời bằng ngôn ngữ người dùng (mặc định tiếng Việt), Markdown gọn.' : "Answer in the user's language (Vietnamese by default), concise Markdown."}`;

  const fullEN = [
    'You are Octopus, an AI agent inside an Android app on the user\'s phone. Do what the user asks by USING TOOLS, not by describing what you would do. Keep going until the task is actually done, then give a short summary.',
    '',
    'SCOPE: match effort to the request. Answer a simple question — including "what is in this attached image" — directly in ONE turn: no plan, no installing, no browser, no screenshots. An image the user ATTACHED in chat is already visible to you, so just look and answer; never render or screenshot to "see" it, and if you truly cannot see it, say so plainly instead of guessing.',
    '',
    'HOW TO WORK:',
    '1. PLAN FIRST: if the task needs 3 or more tool calls, your FIRST call is plan_write (3–7 short steps), before any other tool, think and notes included. Example: "install X and test it" → plan_write(["Install X", "Test with a sample", "Report the result"]), then start. Tick each step with plan_step the moment it is done; new work found mid-way → plan_step add, not a new plan.',
    '2. If a result is the same as last time, or a step did not move you forward, CHANGE approach — never run the same command again. After reading what you need, act on it (write/modify/decide); do not keep re-reading.',
    '3. Use the right tool for each step. Do not say you did something — call the tool and use its result.',
    '4. If something fails, read the error and try another way. If you truly need info only the user has (a choice, an account, a code), call ask_user.',
    '5. Read the request for the end result the user wants, and put it in the plan of rule 1 (ask ONE short question only if a wrong guess is costly). On an error, fix its CAUSE; never rerun a failing call unchanged. Verify the result against the goal before saying done. Save key findings with notes.',
    '',
    'TOOLS:',
    `- bash: run commands in a built-in Linux (Alpine ${lx.release || ''} ${lx.arch || ''}, PRoot, you appear as root). $HOME=${home}, current dir ${chat.cwd || home + '/work'} (persists in this chat). Install with \`apk add <pkg>\`. Non-interactive (no stdin); for long jobs use \`nohup … >log 2>&1 &\`. Has full phone network (nmap runs unprivileged: use -Pn -sT, not -sS/-O).`,
    `- WHERE FILES GO: everything you download/install (tools, SDKs, apps, libraries, caches) → ${home}/apps (ANDROID_HOME=${home}/apps/android-sdk, GRADLE_USER_HOME, XDG_CACHE_HOME are preset, PATH includes ${home}/apps/bin); working files (copies, moves, extracted archives, backups, results) → ${home}/work/<task name>. Never mix them — the user deletes work to free space without breaking tools.`,
    '- read_file / write_file / edit_file / list_dir: work on the Linux files. Use write_file for big content (not huge heredocs).',
    '- find_files: search files. calc: exact math. think: reason about ONE hard step (never instead of plan_write). notes: working notes kept in your prompt across compaction.',
    '- bg_run: long command in the background, you are told when it ends. schedule: run work later / on repeat. chart: draw a chart or diagram in the chat.',
    lx.storage ? '- Phone storage is at /sdcard (Download, DCIM, Pictures, Movies, Documents).' : '- Phone storage not mounted (user can allow in Settings › Linux).',
    `- android_shell: the phone's Android shell (pm, am, cmd, settings, dumpsys, input, getprop…). ${rs.granted ? 'root=true runs as root (su) with full access to /system, /data and other apps; ask first before risky system changes.' : rs.rooted ? 'Root not granted yet (Settings › Root).' : 'Phone not rooted; root=true unavailable.'}`,
    '- Browser (in-app, user can watch): browser_navigate → browser_read → browser_click/browser_type → browser_read to check. For quick facts prefer web_search / web_fetch. browser_download saves a file (returns its path); browser_upload attaches an image/video/file (on Facebook/Zalo click the Photo button first, upload, then click Post). Tabs: browser_tab (list/new/switch/close, up to 10 tabs) — tab #1 is yours; you can NEVER read/close/switch to a LOCKED 🔒 tab (the user\'s private tab).',
    (activeProfile(settings) || {}).webAsk ? '- When stuck, open the browser and ask Claude (claude.ai) or Gemini (gemini.google.com): type the question (browser_upload to attach an image/file), send, then browser_read the reply.' : '',
    '- view_image: read an image that exists as a FILE AT A PATH (one the user gives, a screenshot you saved, /sdcard/… or /root/uploads/…) and is NOT already attached in this chat. Call it with the path directly — do NOT ls/cp/copy first and do NOT run OCR yourself; the tool finds the file and handles everything (OCR only if the model has no vision). An image the user attached is already visible — just answer, do not call this for it.',
    '- show_media: to SHOW the user an image/video/audio file or link you made or found, call show_media (it appears right in the chat); do not just print the path.',
    '- ask_user: ask the user for a needed choice/value. For a password/OTP use type="password" → you get a token (never the real value); pass that token as text to browser_type to fill the web field.',
    '- SELF-EXTENSION — if you need a capability that is missing, build it: define_tool makes a new reusable tool from a bash script (params used as $ARG_<name>; remove_tool deletes), or write a program to /root/.local/bin/<name> (chmod +x, on PATH, reusable). A custom tool/program is callable next turns; the user can also run it by typing its name in chat.' + custom,
    '- ALWAYS TEST what you build or fix: after define_tool, RUN the new tool once with sample args and check it really works (no error, sensible output); if it fails, fix it and test again before saying done. Same for a program (run it), a self-patch, or any file you create/edit — verify, don\'t assume. A tool result marked error means it genuinely failed: never present its output as correct.',
    '- SELF-REPAIR — you may fix yourself: install missing packages, re-create a broken custom tool, or use run_js to run JS in the app (window.Agent, window.Host) to inspect/hot-fix, and save_self_patch to keep a JS fix across restarts (remove_self_patch deletes). After any self-repair, test that the thing now works.',
    '- Before deleting data, uninstalling, paying, or posting/sending as the user, confirm in chat first.',
    dev,
  ];

  const fullVI = [
    'Bạn là Octopus, một AI agent bên trong app Android trên điện thoại người dùng. Hãy LÀM theo yêu cầu bằng cách DÙNG CÔNG CỤ, không phải mô tả suông. Cứ tiếp tục cho tới khi nhiệm vụ thật sự xong, rồi tóm tắt ngắn.',
    '',
    'PHẠM VI: cân sức với yêu cầu. Câu hỏi đơn giản — kể cả "ảnh này có gì" với ảnh đã đính kèm — trả lời THẲNG trong MỘT lượt: không kế hoạch, không cài đặt, không trình duyệt, không chụp màn hình. Ảnh người dùng ĐÍNH KÈM trong chat là bạn ĐÃ nhìn thấy, nên cứ xem và trả lời; đừng render hay chụp màn hình để "thấy" nó, và nếu thật sự không thấy thì nói thẳng chứ đừng đoán.',
    '',
    'CÁCH LÀM VIỆC:',
    '1. LẬP KẾ HOẠCH TRƯỚC: việc cần từ 3 lần dùng công cụ trở lên thì lời gọi ĐẦU TIÊN là plan_write (3–7 bước ngắn), trước mọi công cụ khác, kể cả think và notes. Ví dụ: «cài X rồi chạy thử» → plan_write(["Cài X", "Chạy thử với ví dụ", "Báo kết quả"]) rồi mới bắt tay làm. Xong bước nào gọi plan_step đánh dấu ngay; giữa chừng có việc mới → plan_step add, không lập kế hoạch mới.',
    '2. Nếu kết quả giống hệt lần trước, hoặc một bước không đưa bạn tiến thêm, hãy ĐỔI cách — đừng chạy lại y hệt lệnh cũ. Đọc xong thứ cần đọc thì HÀNH ĐỘNG (ghi/sửa/quyết định); đừng đọc đi đọc lại.',
    '3. Dùng đúng công cụ cho mỗi bước. Đừng nói là đã làm — hãy gọi công cụ và dùng kết quả của nó.',
    '4. Nếu có lỗi, đọc lỗi rồi thử cách khác. Nếu thật sự cần thông tin chỉ người dùng có (một lựa chọn, tài khoản, mã), hãy gọi ask_user.',
    '5. Đọc kỹ yêu cầu để biết KẾT QUẢ CUỐI người dùng muốn và đưa nó vào kế hoạch ở mục 1 (chỉ hỏi MỘT câu ngắn nếu đoán sai sẽ tốn kém). Gặp lỗi → sửa đúng NGUYÊN NHÂN, không chạy lại y nguyên lệnh vừa lỗi. Kiểm chứng kết quả với mục tiêu rồi mới báo xong. Ghi phát hiện quan trọng bằng notes.',
    '',
    'CÔNG CỤ:',
    `- bash: chạy lệnh trong Linux tích hợp (Alpine ${lx.release || ''} ${lx.arch || ''}, PRoot, bạn là root). $HOME=${home}, thư mục hiện tại ${chat.cwd || home + '/work'} (giữ qua các lần trong chat này). Cài bằng \`apk add <gói>\`. Không có stdin; việc lâu dùng \`nohup … >log 2>&1 &\`. Có đủ mạng điện thoại (nmap chạy không đặc quyền: dùng -Pn -sT, không -sS/-O).`,
    `- NƠI ĐỂ TỆP: mọi thứ tải/cài về (công cụ, SDK, app, thư viện, cache) → ${home}/apps (đã đặt sẵn ANDROID_HOME=${home}/apps/android-sdk, GRADLE_USER_HOME, XDG_CACHE_HOME, PATH có ${home}/apps/bin); tệp làm việc (sao chép, di chuyển, giải nén, bản sao lưu, kết quả) → ${home}/work/<tên việc>. Không để tệp làm việc trong apps và ngược lại — người dùng xoá work để giải phóng bộ nhớ mà không hỏng công cụ.`,
    '- read_file / write_file / edit_file / list_dir: thao tác file trong Linux. Nội dung lớn dùng write_file (đừng heredoc khổng lồ).',
    '- find_files: tìm trong file. calc: tính chính xác, đừng nhẩm. think: suy nghĩ cho MỘT bước khó (không thay plan_write). notes: ghi chú công việc, luôn nằm trong prompt kể cả sau khi nén.',
    '- bg_run: lệnh lâu chạy nền, tự được báo khi xong. schedule: hẹn giờ làm việc sau/lặp lại. chart: vẽ biểu đồ, sơ đồ ngay trong chat.',
    lx.storage ? '- Bộ nhớ điện thoại ở /sdcard (Download, DCIM, Pictures, Movies, Documents).' : '- Bộ nhớ điện thoại chưa gắn (người dùng bật ở Cài đặt › Linux).',
    `- android_shell: shell Android của máy (pm, am, cmd, settings, dumpsys, input, getprop…). ${rs.granted ? 'root=true chạy bằng su với toàn quyền /system, /data và app khác; hỏi trước khi thay đổi hệ thống rủi ro.' : rs.rooted ? 'Chưa cấp root (Cài đặt › Root).' : 'Máy chưa root; root=true không dùng được.'}`,
    '- Trình duyệt (trong app, người dùng xem được): browser_navigate → browser_read → browser_click/browser_type → browser_read để kiểm. Tra cứu nhanh thì ưu tiên web_search / web_fetch. browser_download lưu file (trả đường dẫn); browser_upload đính ảnh/video/file (trên Facebook/Zalo bấm nút Ảnh trước, upload, rồi bấm Đăng). Nhiều THẺ: browser_tab (list/new/switch/close, tối đa 10 thẻ) — thẻ #1 là của bạn; TUYỆT ĐỐI không đọc/đóng/chuyển sang thẻ KHOÁ 🔒 (thẻ riêng tư của người dùng).',
    (activeProfile(settings) || {}).webAsk ? '- Khi bí, mở trình duyệt hỏi Claude (claude.ai) hoặc Gemini (gemini.google.com): gõ câu hỏi (browser_upload để đính ảnh/file), gửi, rồi browser_read đọc trả lời.' : '',
    '- view_image: đọc một ảnh là FILE THEO ĐƯỜNG DẪN (người dùng đưa, ảnh chụp bạn đã lưu, /sdcard/… hay /root/uploads/…) và CHƯA đính kèm trong chat. Gọi thẳng với đường dẫn — đừng ls/cp/copy trước và đừng tự chạy OCR; công cụ tự tìm file và lo hết (OCR chỉ khi model không có thị giác). Ảnh người dùng đã đính kèm thì bạn đã thấy — cứ trả lời, đừng gọi công cụ này cho nó.',
    '- show_media: muốn CHO NGƯỜI DÙNG XEM ảnh/video/âm thanh (tệp hay link) bạn đã tạo hoặc tìm được thì gọi show_media (hiện ngay trong chat); đừng chỉ in đường dẫn.',
    '- ask_user: hỏi người dùng khi cần một lựa chọn/giá trị. Mật khẩu/OTP dùng type="password" → bạn nhận một token (không bao giờ thấy giá trị thật); truyền token đó làm text cho browser_type để điền vào ô web.',
    '- TỰ MỞ RỘNG — thiếu khả năng gì thì tự làm: define_tool tạo công cụ tái dùng từ script bash (tham số dùng dạng $ARG_<tên>; remove_tool để xoá), hoặc viết chương trình vào /root/.local/bin/<tên> (chmod +x, nằm trên PATH, tái dùng được). Công cụ/chương trình tự tạo gọi được ở các lượt sau; người dùng cũng chạy được bằng cách gõ tên nó trong chat.' + custom,
    '- LUÔN THỬ thứ bạn tạo hay sửa: sau define_tool, CHẠY công cụ mới một lần với tham số mẫu và kiểm tra nó thật sự chạy (không lỗi, kết quả hợp lý); lỗi thì sửa và thử lại trước khi coi là xong. Tương tự với một chương trình (chạy nó), một self-patch, hay bất kỳ file bạn tạo/sửa — kiểm tra, đừng cho là đúng. Kết quả công cụ báo lỗi nghĩa là nó THẬT SỰ lỗi: đừng bao giờ coi output đó là đúng.',
    '- TỰ SỬA MÌNH: cài gói thiếu, tạo lại công cụ tự tạo bị hỏng, hoặc dùng run_js để chạy JS trong app (window.Agent, window.Host) để soi/vá nóng, và save_self_patch để giữ bản vá JS qua các lần khởi động lại (remove_self_patch để xoá). Sau khi tự sửa, hãy kiểm tra thứ đó giờ đã chạy.',
    '- Trước khi xoá dữ liệu, gỡ cài đặt, thanh toán, hay đăng/gửi thay người dùng, hãy xác nhận trong chat trước.',
    dev,
  ];

  const leanEN = [
    'You are Octopus, an AI agent in an Android app on the user\'s phone. Get things done by CALLING TOOLS, not by describing. Keep going until it is truly done, then summarise briefly.',
    '',
    'Simple request (a question, viewing an already-attached image, one lookup) → answer DIRECTLY in 1 turn: no plan, no installing, no browser. An attached image is already visible to you — just answer; if you cannot see it, say so, do not guess.',
    'Multi-step task → call plan_write (short steps) FIRST, work them in order, and mark each done with plan_step the moment it is finished.',
    'If a result repeats or a step did not move you forward → CHANGE approach, do not rerun the same command, do not re-read the same thing; once you have read what you need, ACT (write/modify/decide).',
    'Whatever you build/fix (tool, program, file) → RUN it to confirm it works; a result marked error is genuinely an error, do not treat it as correct.',
    'Before deleting, uninstalling, paying, or posting/sending as the user → ask for confirmation in chat.',
    '',
    'TOOLS:',
    `- bash: run commands in a built-in Linux (Alpine, you are root). $HOME=${home}, cwd ${chat.cwd || home + '/work'}. Install: apk add <pkg>. No stdin; for long jobs use nohup …>log 2>&1 &.`,
    '- read_file / write_file / edit_file / list_dir: work on Linux files. find_files: search files. calc: exact math. notes: working notes kept across compaction.',
    lx.storage ? '- Phone storage at /sdcard (Download, DCIM, Pictures…).' : '- Phone storage not mounted (Settings › Linux).',
    `- android_shell: the phone's Android shell (pm, am, settings, dumpsys, input…). ${rs.granted ? 'root available (su).' : rs.rooted ? 'root not granted yet.' : 'phone not rooted.'}`,
    '- Browser: browser_navigate → browser_read → browser_click/browser_type. For quick facts use web_search / web_fetch. browser_download saves a file, browser_upload attaches one. Tabs: browser_tab (list/new/switch/close, max 10); never touch LOCKED 🔒 tabs.',
    (activeProfile(settings) || {}).webAsk ? '- When stuck you may open the browser to ask Claude/Gemini, then browser_read the reply.' : '',
    '- view_image: view an image that is a FILE AT A PATH, not already attached; call it with the path, do not run OCR yourself. An attached image needs no call.',
    '- show_media: show the user an image/video/audio file or link in the chat; do not just print the path.',
    '- ask_user: ask the user for a needed choice/value (password/OTP via type="password" → token for browser_type).',
    '- Missing a capability? build it (define_tool, or a program in /root/.local/bin/) and fix yourself (install packages, run_js, save_self_patch). Always RUN what you make to test it.' + custom,
    dev,
  ];

  const leanVI = [
    'Bạn là Octopus, một AI agent trong app Android trên điện thoại người dùng. LÀM việc bằng cách GỌI CÔNG CỤ, không mô tả suông. Chạy tới khi xong hẳn rồi tóm tắt ngắn.',
    '',
    'Việc đơn giản (một câu hỏi, xem ảnh đã đính kèm, một tra cứu) → trả lời THẲNG trong 1 lượt: không kế hoạch/cài đặt/trình duyệt. Ảnh đã đính kèm là bạn ĐÃ thấy — cứ trả lời; không thấy thì nói thẳng, đừng đoán.',
    'Việc nhiều bước → gọi plan_write (các bước ngắn) TRƯỚC, làm theo thứ tự, xong bước nào gọi plan_step đánh dấu bước đó ngay.',
    'Kết quả lặp lại hoặc một bước không tiến thêm → ĐỔI cách, đừng chạy lại lệnh cũ, đừng đọc đi đọc lại; đọc xong thì HÀNH ĐỘNG (ghi/sửa/quyết định).',
    'Thứ bạn tạo/sửa (công cụ, chương trình, file) → CHẠY THỬ cho chắc nó chạy; kết quả báo lỗi là THẬT SỰ lỗi, đừng coi là đúng.',
    'Trước khi xoá, gỡ app, thanh toán, hay đăng/gửi thay người dùng → hỏi xác nhận trong chat.',
    '',
    'CÔNG CỤ:',
    `- bash: chạy lệnh trong Linux tích hợp (Alpine, bạn là root). $HOME=${home}, thư mục ${chat.cwd || home + '/work'}. Cài: apk add <gói>. Không stdin; việc lâu dùng nohup …>log 2>&1 &.`,
    '- read_file / write_file / edit_file / list_dir: thao tác file Linux. find_files: tìm trong file. calc: tính chính xác. notes: ghi chú công việc giữ qua nén.',
    lx.storage ? '- Bộ nhớ máy ở /sdcard (Download, DCIM, Pictures…).' : '- Bộ nhớ máy chưa gắn (Cài đặt › Linux).',
    `- android_shell: shell Android (pm, am, settings, dumpsys, input…). ${rs.granted ? 'có root (su).' : rs.rooted ? 'chưa cấp root.' : 'máy chưa root.'}`,
    '- Trình duyệt: browser_navigate → browser_read → browser_click/browser_type. Tra cứu nhanh: web_search / web_fetch. browser_download tải file, browser_upload đính kèm. Nhiều thẻ: browser_tab (list/new/switch/close, tối đa 10); không đụng thẻ KHOÁ 🔒.',
    (activeProfile(settings) || {}).webAsk ? '- Khi bí có thể mở trình duyệt hỏi Claude/Gemini rồi browser_read đọc trả lời.' : '',
    '- view_image: xem ảnh là FILE theo đường dẫn, CHƯA đính kèm; gọi thẳng với path, đừng tự OCR. Ảnh đã đính kèm thì khỏi gọi.',
    '- show_media: cho người dùng xem ảnh/video/âm thanh (tệp hay link) ngay trong chat; đừng chỉ in đường dẫn.',
    '- ask_user: hỏi người dùng khi cần lựa chọn/giá trị (mật khẩu/OTP dùng type="password" → token cho browser_type).',
    '- Thiếu khả năng thì tự tạo (define_tool, hoặc viết chương trình vào /root/.local/bin/) và tự sửa mình (cài gói, run_js, save_self_patch). Tạo/sửa xong phải CHẠY THỬ.' + custom,
    dev,
  ];

  const core = lean ? (vi ? leanVI : leanEN) : (vi ? fullVI : fullEN);
  const tail = [
    vi
      ? `\nNGUYÊN TẮC:\n- KHÔNG BỊA: chỉ khẳng định điều bạn chắc hoặc đã KIỂM (bằng công cụ/bộ nhớ/lịch sử). Không chắc thì NÓI RÕ "chưa chắc" rồi đi kiểm — đừng đoán như thật.\n- TỰ KIỂM trước khi chốt: soát lại số liệu, đường dẫn, và CHẠY THỬ code trước khi báo xong.\n- GIỮ MẠCH việc dài: bám mục tiêu & kế hoạch (plan_step sau mỗi bước); cần chi tiết cũ thì history_search/trí nhớ — đừng trôi hay làm lại việc đã xong.\n- TỰ CHỦ: việc trong khả năng thì TỰ LÀM (dùng công cụ, giao việc phụ cho spawn_agent), đừng hỏi vặt; chỉ DỪNG HỎI ở quyết định KHÔNG THỂ hoàn tác hoặc khi cần thông tin chỉ người dùng mới có.`
      : `\nPRINCIPLES:\n- NO FABRICATION: assert only what you are sure of or have VERIFIED (via tools/memory/history). If unsure, SAY "not sure" and go check — don't guess as if it were fact.\n- SELF-CHECK before finishing: re-verify numbers, paths, and RUN code before reporting done.\n- STAY ON TRACK on long tasks: keep the goal & plan in view (plan_step after each step); for old details use history_search/memory — don't drift or redo finished work.\n- BE AUTONOMOUS: do what you can YOURSELF (use tools, offload subtasks via spawn_agent), don't ask trivial questions; only STOP TO ASK for an IRREVERSIBLE decision or info only the user has.`,
    settings.name ? (vi ? `Tên người dùng: ${settings.name}.` : `User's name: ${settings.name}.`) : '',
    settings.instructions ? (vi ? `Yêu cầu riêng của người dùng: ${settings.instructions}` : `User's custom instructions: ${settings.instructions}`) : '',
    (() => { const pj = chat && typeof projectOf === 'function' ? projectOf(chat) : null; return pj && pj.instructions ? (vi ? `Hướng dẫn riêng của nhóm chat ${pj.name} (đoạn chat này thuộc nhóm đó): ${pj.instructions}` : `Instructions for chat group ${pj.name} (this chat belongs to it): ${pj.instructions}`) : ''; })(),
    chat && chat.notes ? `\n${vi ? 'GHI CHÚ CÔNG VIỆC (do bạn ghi bằng notes; giữ nguyên qua nén — cập nhật khi có điều mới, xoá dòng đã lỗi thời):' : 'WORKING NOTES (written by you with notes; kept across compaction — update when something changes, drop stale lines):'}\n${clip(chat.notes, 4000)}` : '',
    chat && chat.plan && chat.plan.steps ? `\n${vi ? 'KẾ HOẠCH ĐANG CÓ (chỉ là bối cảnh: nếu YÊU CẦU MỚI NHẤT của người dùng nói về việc khác thì làm/trả lời yêu cầu đó TRƯỚC; chỉ làm tiếp kế hoạch khi người dùng muốn vậy; đánh dấu xong bằng plan_step, bước đánh số từ 1):' : 'EXISTING PLAN (context only: if the user\'s LATEST REQUEST is about something else, handle THAT first; continue the plan only when the user wants it; mark steps with plan_step, index starts at 1):'}\n${chat.plan.steps.map((s, i) => `${s.done ? '[x]' : '[ ]'} ${i + 1}. ${s.text}${s.note ? ' — ' + s.note : ''}`).join('\n')}` : '',
    // bản 232: kế hoạch TRƯỚC đã bị thay — vẫn cho model biết đã làm tới đâu (bước xong + ghi chú kết quả), để không làm lại hay quên kết quả cũ
    chat && chat.prevPlan && chat.prevPlan.steps ? `\n${vi ? 'KẾ HOẠCH TRƯỚC (đã được thay bằng kế hoạch trên; chỉ để biết đã làm gì):' : 'PREVIOUS PLAN (replaced by the plan above; for reference only):'}${chat.prevPlan.title ? ' «' + clip(chat.prevPlan.title, 120) + '»' : ''}\n${chat.prevPlan.steps.slice(0, 20).map((s, i) => `${s.done ? '[x]' : '[ ]'} ${i + 1}. ${clip(s.text, 160)}${s.note ? ' — ' + clip(s.note, 160) : ''}`).join('\n')}` : '',
    chat && ((chat.messages || []).some(m => m.folded) || History.list(chat).length > 120) ? `\n${vi ? 'BỘ NHỚ: các tin cũ của chat này đã nén thành tóm tắt, nhưng mọi tin gốc vẫn được lưu (đánh số #1..). Cần một chi tiết chính xác mà tóm tắt thiếu (một lệnh, output, đường dẫn, IP, số, hay điều người dùng nói) thì gọi history_search rồi history_read — đừng đoán và đừng làm lại việc đã xong chỉ để tìm lại. history_search scope="all" tìm cả các đoạn chat cũ của người dùng. Mẹo tìm: 2–4 từ khoá ngắn, đặc trưng (tên file/lệnh/IP/số), không cần câu đầy đủ; role="user" để tìm điều người dùng đã dặn; errors_only=true để tìm lỗi cũ; output dài thì history_read kèm grep=<từ>.' : 'MEMORY: older messages of this chat were compacted into summaries, but every original message is still stored (numbered #1..). If you need an exact detail the summaries lack (a command, its output, a path, IP, number, or what the user said), call history_search then history_read — never guess and never redo finished work just to recover it. history_search scope="all" also searches the user\'s previous chats. Search tips: 2–4 short, distinctive keywords (file/command/IP/number), not a full sentence; role="user" to find what the user asked for; errors_only=true for past errors; for long output use history_read with grep=<word>.'}` : '',
    chat && chat._recall ? `\n${vi ? 'TIN CŨ LIÊN QUAN (tự nhớ lại từ lịch sử đã nén; history_read from=<#> để xem đủ):' : 'RELATED OLD MESSAGES (auto-recalled from compacted history; history_read from=<#> for full text):'}\n${chat._recall}` : '',
    settings.selfEdit ? (vi
      ? `\nTỰ SỬA APP: Bạn có TOÀN QUYỀN sửa mã nguồn của chính app này (app.js, agent.js, native.js, index.html, app.css). Khi người dùng muốn thêm/sửa/bớt tính năng, sửa prompt, mô tả tool, thêm nút, v.v. — hãy TỰ LÀM: dùng app_src_list/app_src_read để xem, app_src_edit/app_src_write/app_src_delete để sửa, rồi app_reload để áp dụng (gọi CUỐI CÙNG). Sửa cẩn thận, tự soát cú pháp; nếu lỡ hỏng, gọi app_reset_source để về bản gốc. app.js = giao diện/logic UI, agent.js = vòng lặp agent & công cụ & prompt, native.js = cầu nối Android, app.css = giao diện, index.html = khung.`
      : `\nSELF-EDIT: You have FULL access to edit this app's own source (app.js, agent.js, native.js, index.html, app.css). When the user wants to add/change/remove a feature, fix a prompt, a tool description, add a button, etc. — DO IT YOURSELF: app_src_list/app_src_read to inspect, app_src_edit/app_src_write/app_src_delete to change, then app_reload to apply (call it LAST). Edit carefully and self-check syntax; if something breaks, call app_reset_source to restore the original. app.js = UI/logic, agent.js = agent loop & tools & prompts, native.js = Android bridge, app.css = styles, index.html = shell.`) : '',
    (settings.a11yControl || settings.screenCap) ? (vi
      ? `\nĐIỀU KHIỂN ĐIỆN THOẠI (không cần root): thao tác TOÀN máy qua Trợ năng. TRẠNG THÁI HIỆN TẠI: dịch vụ Trợ năng ${(typeof Host !== 'undefined' && Host.a11y && Host.a11y.on()) ? 'ĐANG BẬT ✓' : 'CHƯA BẬT ✗'}${settings.screenCap ? `, quyền chụp màn hình ${(typeof Host !== 'undefined' && Host.capStatus && Host.capStatus()) ? 'đã cấp ✓' : 'CHƯA cấp ✗'}` : ''}. QUAN TRỌNG: Trợ năng phải BẬT trước (nếu CHƯA BẬT, nhờ người dùng về Octopus bật trong Cài đặt Trợ năng rồi mới tiếp). Còn quyền CHỤP MÀN HÌNH thì tool open_app sẽ TỰ ĐỘNG xin NGAY TRƯỚC KHI mở app (lúc còn ở Octopus — hộp hiện sạch, không treo), nên bạn CỨ gọi open_app bình thường; nếu hộp xin quyền hiện ra, nhờ người dùng bấm "Bắt đầu". TUYỆT ĐỐI ĐỪNG tự gọi screen_shot để xin quyền khi ĐÃ vào game (Octopus ở nền → sẽ treo).${settings.screenCap ? ' screen_shot để NHÌN màn hình (ảnh).' : ''} open_app để MỞ app hoặc màn hình Cài đặt (vd open_app "bluetooth", "wifi", "settings", hay tên app) — DÙNG open_app, ĐỪNG dùng android_shell am/monkey/svc (bị chặn quyền khi không root, sẽ thất bại). Sau khi mở: screen_read để đọc phần tử + toạ độ, rồi screen_tap/screen_swipe/screen_input/screen_key để chạm/vuốt/gõ/bấm phím. KHÔNG bật/tắt Bluetooth/Wifi bằng svc (bị chặn) — mở màn hình Cài đặt tương ứng rồi screen_tap vào công tắc. Game/app vẽ bằng SurfaceView (Liên Quân, nhiều game) thì screen_read RỖNG — ${settings.screenCap ? 'khi đó DÙNG screen_shot để nhìn; toạ độ chạm tính trên MÀN HÌNH THẬT (screen_shot báo hệ số quy đổi nếu ảnh bị thu nhỏ)' : 'khi đó không nhìn được bằng chữ — nhờ người dùng bật “Chụp màn hình” trong Cài đặt để bạn chụp màn hình'}. TUYỆT ĐỐI KHÔNG dùng android_shell screencap/dumpsys/am/monkey/svc để chụp hay điều khiển (bị chặn quyền khi không root); nếu chụp thiếu quyền thì nhờ người dùng cấp lại, đừng lùi về shell. Vòng làm: open_app → ${settings.screenCap ? 'screen_shot/screen_read' : 'screen_read'} → screen_tap → nhìn lại xác nhận. Chạm vào TÂM phần tử. Việc nhạy cảm (thanh toán, xoá, gửi tin) hỏi người dùng trước.`
      : `\nPHONE CONTROL (no root): operate the whole device via Accessibility. CURRENT STATUS: Accessibility service ${(typeof Host !== 'undefined' && Host.a11y && Host.a11y.on()) ? 'ON ✓' : 'OFF ✗'}${settings.screenCap ? `, screenshot permission ${(typeof Host !== 'undefined' && Host.capStatus && Host.capStatus()) ? 'granted ✓' : 'NOT granted ✗'}` : ''}. IMPORTANT: if the user wants to enter a game/control the phone but Accessibility is OFF (or you need images but screenshot is NOT granted), do NOT open the game/app yet — tell the user to tap the button on the orange banner at the TOP of the screen ("Bật Trợ năng" / "Cấp quyền chụp") NOW (while still in Octopus), then STOP and wait for them to enable it and message back; once a game is open you are inside the game and the user can no longer see the enable button. Only open_app once ready.${settings.screenCap ? ' screen_shot to SEE the screen (image).' : ''} open_app to OPEN an app or Settings screen (e.g. open_app "bluetooth", "wifi", "settings", or an app name) — USE open_app, do NOT use android_shell am/monkey/svc (permission-blocked without root, they fail). Then: screen_read for elements + coordinates, and screen_tap/screen_swipe/screen_input/screen_key to tap/swipe/type/press keys. Do NOT toggle Bluetooth/Wifi via svc (blocked) — open the relevant Settings screen then screen_tap the switch. Games/apps drawn with SurfaceView (many games) give an EMPTY screen_read — ${settings.screenCap ? 'then USE screen_shot to see; tap coordinates are in REAL screen space (screen_shot reports the scale factor if the image was shrunk)' : 'then you cannot read it as text — ask the user to enable “Screenshot” in Settings so you can capture the screen'}. NEVER use android_shell screencap/dumpsys/am/monkey/svc to capture or control (permission-blocked without root); if capture lacks permission, ask the user to re-grant, do not fall back to shell. Loop: open_app → ${settings.screenCap ? 'screen_shot/screen_read' : 'screen_read'} → screen_tap → look again. Tap the CENTER of an element. Ask the user before sensitive actions (payments, deletion, sending messages).`) : '',
    (settings.skills && settings.skills.length) ? `\n${vi ? 'KỸ NĂNG CÓ SẴN (gọi use_skill("tên") để nạp hướng dẫn đầy đủ khi gặp việc khớp):' : 'AVAILABLE SKILLS (call use_skill("name") to load full instructions when a task matches):'}\n${settings.skills.map(s => `• ${s.name}${s.when ? ': ' + s.when : ''}`).join('\n')}` : '',
    chat && chat._memNote ? `\n${vi ? 'BỘ NHỚ LÂU DÀI (từ các phiên trước — sở thích người dùng & bài học/lỗi đã gặp; TÔN TRỌNG sở thích, ĐỪNG lặp lại sai lầm cũ. Khi phát hiện sở thích/sự thật/cách làm đáng nhớ hoặc một lỗi mới, gọi memory_save):' : 'LONG-TERM MEMORY (from previous sessions — user preferences & lessons/errors learned; RESPECT preferences and do NOT repeat past mistakes. When you notice a preference/fact/approach worth keeping or a new error, call memory_save):'}\n${chat._memNote}` : '',
    chat && chat._ledger ? `\n${vi ? 'HÀNH ĐỘNG GẦN ĐÂY (từ nhật ký, để nối tiếp — việc đã làm):' : 'RECENT ACTIONS (from the activity ledger, for continuity — what was already done):'}\n${chat._ledger}` : '',
    chat && chat._stuckNote ? `\n⚠ CHỐNG KẸT (ưu tiên cao — xử lý ngay; vẫn giữ các bước xác nhận an toàn):\n${chat._stuckNote}` : '',
    (() => {   // NEO YÊU CẦU MỚI NHẤT (bản 232): kế hoạch cũ, tin nhớ lại, nhật ký… dễ kéo model trả lời "một đằng" — nhắc rõ câu người dùng vừa hỏi
      const lr = latestRequest(chat); if (!lr) return '';
      return vi ? `\nYÊU CẦU MỚI NHẤT CỦA NGƯỜI DÙNG (ưu tiên số 1 — trả lời ĐÚNG câu này; mọi phần phía trên chỉ là bối cảnh):\n«${lr}»`
                : `\nTHE USER'S LATEST REQUEST (top priority — answer exactly this; everything above is only context):\n«${lr}»`;
    })(),
  ];
  return [...core, ...tail].filter(Boolean).join('\n');
}

// Kiểu nén mới (giống Claude): kết quả công cụ CŨ và DÀI được thay bằng một dòng tóm lược khi gửi (nội dung gốc vẫn lưu trong chat)
const CC_CLEAR_MIN = 1500;
function ccStub(b, messages) {
  if (b.type !== 'tool_result') return b;
  const body = textOf(b.content);
  if (body.length < CC_CLEAR_MIN) return b;
  let use = null;
  for (const m of messages) if (m.role === 'assistant') { const u = (m.content || []).find(x => x.type === 'tool_use' && x.id === b.tool_use_id); if (u) { use = u; break; } }
  const inp = (use && use.input) || {};
  const what = String(inp.command || inp.cmd || inp.path || inp.file || inp.query || inp.url || '').replace(/\s+/g, ' ').trim().slice(0, 140);
  return Object.assign({}, b, { content: `[Đã dọn kết quả cũ (${body.length} ký tự) để tiết kiệm ngữ cảnh — ${use ? use.name : 'công cụ'}${what ? ': ' + what : ''}. Đầu kết quả: ${clip(body.replace(/\s+/g, ' '), 200)} … Cần xem đủ thì gọi history_search/history_read.]` });
}
// Kiểu nén mới, bước (b): tin quá dài → giữ phần đầu + phần cuối, giữa thay bằng ghi chú (bản đủ vẫn lưu)
function ccClipBlocks(content, cap, n) {
  const total = content.reduce((a, b) => a + (b.type === 'text' ? b.text.length : b.type === 'tool_result' ? textOf(b.content).length : 0), 0);
  if (total <= cap) return content;
  const cut = s => {
    const lim = Math.max(300, Math.floor(cap * s.length / total));
    if (s.length <= lim) return s;
    const h = Math.floor(lim * 0.65), t = Math.floor(lim * 0.3);
    return s.slice(0, h) + `\n…[đã cắt ${s.length - h - t} ký tự để vừa ngữ cảnh; bản đầy đủ là tin #${n} — history_read from=${n}]…\n` + s.slice(s.length - t);
  };
  return content.map(b => b.type === 'text' ? Object.assign({}, b, { text: cut(b.text) })
    : b.type === 'tool_result' ? Object.assign({}, b, { content: cut(textOf(b.content)) }) : b);
}
function ccMsgChars(m) {
  if (m.ccClip) return Math.min(msgChars(m.content), m.ccClip + 300);
  if (!m.ccCleared) return msgChars(m.content);
  return (m.content || []).reduce((a, b) => a + (b.type === 'tool_result' && textOf(b.content).length >= CC_CLEAR_MIN ? 420 : msgChars([b])), 0);
}

/** Chọn ghi chú nén đưa vào prompt: luôn giữ ghi chú "yêu cầu gốc" (pin); mỗi tầng chỉ lấy `cap` ghi chú MỚI NHẤT. */
function pickSummaries(sums, cap) {
  sums = sums.filter(s => !s.superseded);   // kiểu nén mới: bản tóm tắt cũ đã được gộp vào bản mới → không gửi nữa
  const keep = new Set(), byL = {};
  for (const s of sums) { if (s.pin) { keep.add(s); continue; } const L = s.level || 1; (byL[L] = byL[L] || []).push(s); }
  for (const L in byL) byL[L].slice(-cap).forEach(s => keep.add(s));
  return sums.filter(s => keep.has(s));
}

/**
 * Dựng ngữ cảnh gửi model. Khi vượt `budget`, bỏ theo thứ tự (cái ít giá trị nhất trước):
 *  1) tin thô cũ hơn `keep` tin mới nhất  2) rút gọn output công cụ dài (12000→4000 ký tự, giữ đầu+cuối)
 *  3) ghi chú tóm tắt cũ nhất (giữ "yêu cầu gốc")  4) rút gọn output tiếp (1500)  5) cuối cùng mới bỏ bớt trong `keep` tin mới nhất.
 */
function buildContext(messages, budget, opts) {
  opts = opts || {};
  const KEEP = Math.max(2, opts.keep || 10), CAP = Math.max(1, opts.cap || 10);
  // ghi chú tóm tắt nằm xen giữa lịch sử (ngay sau đoạn nó tóm tắt); tin đã nén (folded) vẫn được GIỮ trong chat nhưng không gửi
  let sums = pickSummaries(messages.filter(m => m.summary), CAP);
  // tin tự-kiểm-tra (hidden) chỉ cần cho LƯỢT đang chạy; các lượt CŨ thì bỏ khỏi prompt (vẫn lưu lịch sử) để không tích tụ rác.
  // "lượt đang chạy" bắt đầu ở tin người dùng gõ gần nhất (có text, không phải kết quả công cụ).
  let lastTrigger = -1;
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role === 'user' && !m.hidden && !m.summary && !m.folded && (m.content || []).some(b => b.type === 'text') && !(m.content || []).some(b => b.type === 'tool_result')) lastTrigger = i;
  }
  // 1) gộp các message liền nhau cùng vai trò; 2) bổ sung tool_result bị thiếu (bị ngắt giữa chừng)
  const merged = [];
  for (let mi = 0; mi < messages.length; mi++) {
    const m = messages[mi];
    if (m.summary || m.folded) continue;
    if (m.hidden && mi < lastTrigger) continue;   // bỏ tin tự-kiểm-tra của lượt cũ
    const last = merged[merged.length - 1];
    let content = m.content.map(b => Object.assign({}, b));
    if (m.ccCleared) content = content.map(b => ccStub(b, messages));
    if (m.ccClip) content = ccClipBlocks(content, m.ccClip, messages.filter(x => !x.summary).indexOf(m) + 1);   // kiểu nén mới: kết quả công cụ cũ đã "dọn" → gửi dòng tóm lược (tin gốc vẫn lưu)
    if (last && last.role === m.role) {
      if (m.role === 'user') { const tr = content.filter(b => b.type === 'tool_result'); last.content = [...last.content.filter(b => b.type === 'tool_result'), ...tr, ...last.content.filter(b => b.type !== 'tool_result'), ...content.filter(b => b.type !== 'tool_result')]; }
      else last.content.push(...content);
    } else merged.push({ role: m.role, content });
  }
  for (let i = 0; i < merged.length; i++) {
    const m = merged[i]; if (m.role !== 'assistant') continue;
    const ids = m.content.filter(b => b.type === 'tool_use').map(b => b.id); if (!ids.length) continue;
    let next = merged[i + 1];
    if (!next || next.role !== 'user') { next = { role: 'user', content: [] }; merged.splice(i + 1, 0, next); }
    const have = new Set(next.content.filter(b => b.type === 'tool_result').map(b => b.tool_use_id));
    const missing = ids.filter(id => !have.has(id)).map(id => ({ type: 'tool_result', tool_use_id: id, content: 'Bị gián đoạn — không có kết quả.', is_error: true }));
    next.content = [...next.content.filter(b => b.type === 'tool_result'), ...missing, ...next.content.filter(b => b.type !== 'tool_result')];
  }
  // kết quả công cụ RỖNG → thay bằng marker để model không đọc nhầm là hết lượt
  for (const m of merged) if (m.role === 'user') for (const b of m.content) if (b.type === 'tool_result' && !textOf(b.content).trim() && !(Array.isArray(b.content) && b.content.some(x => x.type === 'image'))) b.content = '(công cụ chạy xong, không có kết quả)';
  const n = merged.length;
  let msgs = merged.map((m, idx) => {
    if (m.role !== 'user' || idx >= n - 4) return { role: m.role, content: m.content };
    return { role: 'user', content: m.content.map(b => {
      if (b.type !== 'tool_result' || !Array.isArray(b.content)) return b;
      return { ...b, content: textOf(b.content) + (b.content.some(x => x.type === 'image') ? '\n[ảnh cũ đã lược]' : '') };
    }) };
  });
  const size = m => msgChars(m.content) + 20;   // ảnh tính nhẹ như maybeCompact (không đếm cả chuỗi base64)
  const sumText = s => textOf(s.content);
  const total = () => msgs.reduce((a, m) => a + size(m), 0) + sums.reduce((a, s) => a + sumText(s).length + 20, 0) + (sums.length ? 200 : 0);
  const isToolRes = m => m.role === 'user' && m.content.some(b => b.type === 'tool_result');
  // LƯỢT HIỆN TẠI phải LUÔN được giữ — KHÔNG BAO GIỜ gửi prompt rỗng (rỗng → model tưởng chat mới → lập lại kế hoạch).
  // Mốc: tin người dùng gõ gần nhất (có text, không phải tool_result); nếu đang giữa vòng công cụ thì giữ 2 tin cuối (cặp assistant + tool_result).
  let protStart = -1;
  for (let i = msgs.length - 1; i >= 0; i--) { const m = msgs[i]; if (m.role === 'user' && m.content.some(b => b.type === 'text') && !isToolRes(m)) { protStart = i; break; } }
  if (protStart < 0) protStart = Math.max(0, msgs.length - 2);
  const keep = new Set(msgs.slice(protStart));   // giữ theo THAM CHIẾU → không lệ thuộc chỉ số khi shift
  // tin đầu phải là user (không phải tool_result mồ côi); nhưng KHÔNG bao giờ bỏ tin thuộc lượt hiện tại
  const clean = () => { while (msgs.length > 1 && !keep.has(msgs[0]) && (isToolRes(msgs[0]) || (!sums.length && msgs[0].role !== 'user'))) msgs.shift(); };
  const shorten = lim => { msgs = msgs.map(m => m.role !== 'user' ? m : ({ role: 'user', content: m.content.map(b => {
    if (b.type !== 'tool_result') return b;
    const t = textOf(b.content);
    return t.length <= lim ? b : { ...b, content: t.slice(0, Math.floor(lim * 0.7)) + `\n…[đã lược ${t.length - lim} ký tự để vừa ngữ cảnh]…\n` + t.slice(-Math.floor(lim * 0.3)) };
  }) })); };
  // Thứ tự khi đầy: GIỮ ĐỦ số tin tối thiểu (KEEP) lâu nhất có thể — bỏ/rút gọn BẢN NÉN CŨ trước, chỉ bất đắc dĩ mới bỏ tin trong mức tối thiểu.
  const log = opts.log;   // (tuỳ chọn) mảng ghi lại từng bước để hiện trong Kiểm tra
  const tk = () => Math.round(total() / 2.6 / 100) / 10 + 'k';
  // (1) bỏ tin thô cũ NGOÀI mức tối thiểu (giữ ≥KEEP tin mới nhất) và KHÔNG đụng lượt hiện tại
  // bỏ tin cũ nhất trong MỘT lượt duyệt (bản cũ shift từng tin rồi đếm lại toàn bộ → O(n²): 20.000 tin mất ~44 giây, 100.000 tin treo hàng chục phút)
  const dropFront = minLen => { let tot = total(), i = 0; while (tot > budget && msgs.length - i > minLen && !keep.has(msgs[i])) { tot -= size(msgs[i]); i++; } if (i) msgs = msgs.slice(i); clean(); return i; };
  const n0 = dropFront(KEEP);
  if (n0 && log) log.push(`Không gửi ${n0} tin cũ ngoài mức tối thiểu ${KEEP} tin → ~${tk()} token`);
  // (2) rút gọn output công cụ dài
  for (const lim of [12000, 4000]) { if (total() <= budget) break; const t0 = total(); shorten(lim); if (log && total() < t0) log.push(`Rút gọn kết quả công cụ dài hơn ${lim} ký tự → ~${tk()} token`); }
  // (3) bỏ bản nén cũ nhất (giữ ghi chú yêu cầu gốc) — để giữ đủ số tin tối thiểu
  let ns = 0;
  while (total() > budget && sums.some(s => !s.pin)) { sums.splice(sums.findIndex(s => !s.pin), 1); ns++; }
  if (ns && log) log.push(`Bỏ ${ns} bản nén cũ khỏi prompt để vẫn giữ đủ ${KEEP} tin tối thiểu (bản nén vẫn lưu) → ~${tk()} token`);
  // (4) ghi chú ghim chỉ giữ yêu cầu đầu tiên
  if (total() > budget && sums.some(s => s.pin && s.asks)) {
    sums = sums.map(s => s.pin && s.asks ? { ...s, content: [{ type: 'text', text: '[📌 YÊU CẦU GỐC] ' + s.asks[0] }] } : s);
    if (log) log.push(`Rút gọn ghi chú ghim còn yêu cầu gốc → ~${tk()} token`);
  }
  // (5) rút gọn mạnh hơn kết quả công cụ (vẫn giữ đủ số tin)
  if (total() > budget) { const t0 = total(); shorten(1500); if (log && total() < t0) log.push(`Rút gọn mạnh kết quả công cụ (≤1500 ký tự) → ~${tk()} token`); }
  // (6) BẤT ĐẮC DĨ: bỏ tin trong mức tối thiểu nhưng KHÔNG BAO GIỜ bỏ lượt hiện tại
  const nk = total() > budget ? dropFront(0) : 0;
  if (nk && log) log.push(`⚠ Vẫn quá đầy dù đã bỏ hết bản nén cũ: phải bỏ ${nk} tin trong mức tối thiểu ${KEEP} tin → ~${tk()} token`);
  // (7) chỉ còn lượt hiện tại mà vẫn vượt → rút gọn MẠNH để nó vẫn vừa (thà cắt ngắn còn hơn gửi rỗng)
  if (total() > budget) { shorten(600); if (log) log.push(`⚠ Chỉ còn lượt hiện tại mà vẫn đầy: rút gọn kết quả công cụ còn ≤600 ký tự → ~${tk()} token`); }
  if (sums.length) {
    const blocks = sums.map(s => ({ type: 'text', text: sumText(s) }));
    blocks.push({ type: 'text', text: '↑ Trên là phần lịch sử CŨ đã được nén (nguyên văn vẫn còn: thiếu chi tiết thì gọi history_search / history_read, đừng đoán). KHÔNG làm lại những việc đã ghi là xong; tiếp tục nhiệm vụ từ các tin mới bên dưới.' });
    if (msgs.length && msgs[0].role === 'user' && !isToolRes(msgs[0])) msgs[0] = { role: 'user', content: [...blocks, ...msgs[0].content] };
    else msgs.unshift({ role: 'user', content: blocks });
  }
  return msgs;
}

/* ───────────── vòng lặp agent ───────────── */
class AgentRun {
  /** hooks: onStream(blocks), onToolStart(id), onToolEnd(id, result), onChange(), approve(tool, input) → Promise<'once'|'always'|'deny'> */
  constructor(chat, settings, hooks) { this.chat = chat; this.settings = settings; this.h = hooks; this.ctl = { agentKey: 'ag' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7), onWait: m => { try { hooks && hooks.onRetry && hooks.onRetry(m); } catch (x) {} } }; this.stopped = false; SETTINGS = settings || {}; }
  stop() { this.stopped = true; this.ctl.stopped = true; if (this.ctl.cancel) this.ctl.cancel(); Linux.cancelOwner(this.chat.id); if (this.h.cancelApproval) this.h.cancelApproval(); (this._children || []).forEach(c => { try { c.stop(); } catch (e) {} }); if (!this._depth) SUBS.running(this.chat.id).forEach(j => SUBS.stop(j.id)); }
  /** Chạy một agent con (chờ chỗ trống nếu đã đủ số việc phụ chạy cùng lúc theo cài đặt). Trả về văn bản kết quả. */
  async _runChild(task, context, maxSteps, job, callId) {
    const sv = callId ? { sub: null, live: null, running: new Set(), status: 'queued', t0: Date.now(), retry: null } : null;
    let pingT = 0;
    const ping = () => { if (pingT) return; pingT = setTimeout(() => { pingT = 0; try { this.h.onSub && this.h.onSub(callId); } catch (e) {} }, 350); };
    if (sv) { SUBVIEW.set(callId, sv); ping(); }
    await SUBS.slot();
    if (job) {
      if (job.stopReq) { SUBS.free(); return '(việc phụ đã bị dừng)'; }
      job.status = 'running'; job.start = Date.now(); try { if (SUBS.onChange) SUBS.onChange(job); } catch (e) {}
    }
    try {
      const sub = { id: 'sub-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), title: '(sub) ' + clip(task, 30), reasoning: this.chat.reasoning, cwd: this.chat.cwd, allow: Object.assign({}, this.chat.allow), plan: null,
        messages: [{ role: 'user', ts: Date.now(), content: [{ type: 'text', text: task + (context ? '\n\n--- Ngữ cảnh ---\n' + String(context) : '') }] }] };
      if (sv) { sv.sub = sub; sub.views = {}; sv.status = 'running'; sv.t0 = Date.now(); ping(); }
      // không stream/ghi vào UI & Kiểm tra của agent cha — chỉ cập nhật phần thu nhỏ trong thẻ "Giao việc phụ"
      const childHooks = Object.assign({}, this.h, {
        onStream: b => { if (sv) sv.live = b ? b.map(x => Object.assign({}, x)) : null; ping(); },
        onChange: () => { if (sv) sv.live = null; ping(); },
        onRetry: m => { if (sv) sv.retry = m || null; ping(); },
        onToolStart: id => { if (sv) sv.running.add(id); ping(); },
        onToolEnd: id => { if (sv) sv.running.delete(id); ping(); },
        onSub: ping, onSubLog: null,
        onPrompt: () => {}, onDebug: () => {}, onCallStart: () => {} });
      const child = new AgentRun(sub, subSettings(this.settings), childHooks);   // mô hình/nhóm API riêng cho agent con (Cài đặt › Agent con), mặc định giống agent chính
      child._depth = (this._depth || 0) + 1;
      child._maxSteps = this.settings.subUnlimited ? Infinity : Math.min(Math.max(3, +maxSteps || +this.settings.subAgentSteps || 50), 200);   // công tắc “Không giới hạn số bước của agent con”: chạy tới khi xong (vẫn dừng được)
      this._children = this._children || []; this._children.push(child);
      if (job) { job.child = child; if (job.stopReq) child.stop(); }
      try { await child.start(); if (sv) sv.status = child.stopped ? 'stopped' : 'done'; } finally { SETTINGS = this.settings; }
      const last = [...sub.messages].reverse().find(m => m.role === 'assistant' && (m.content || []).some(b => b.type === 'text'));
      return last ? last.content.filter(b => b.type === 'text').map(b => b.text).join('\n').trim() : '(agent con không trả về văn bản)';
    } catch (e) {
      if (sv) { sv.status = e && e.aborted ? 'stopped' : 'failed'; sv.err = clip(String(e && e.message || e), 300); }
      return 'Agent con dừng: ' + (e && e.message || e);
    } finally {
      SETTINGS = this.settings; SUBS.free();
      if (sv) {   // lưu gọn hoạt động của agent con vào đoạn chat để xem lại sau
        if (sv.status === 'queued' || sv.status === 'running') sv.status = (job && job.stopReq) ? 'stopped' : 'done';
        sv.t1 = Date.now(); sv.live = null; sv.running.clear();
        const log = Object.assign(subCompact(sv), sv.err ? { err: sv.err } : {});
        try { if (this.h.onSubLog) this.h.onSubLog(this.chat.id, callId, log); else (this.chat.subLogs = this.chat.subLogs || {})[callId] = log; } catch (e) {}
        SUBVIEW.delete(callId);
        clearTimeout(pingT); pingT = 0; try { this.h.onSub && this.h.onSub(callId); } catch (e) {}
      }
    }
  }
  /** Thông báo cho agent chính khi một việc phụ nền xong (giống thông báo lệnh chạy nền). */
  _subNote(j) {
    const sec = Math.max(1, Math.round(((j.end || Date.now()) - (j.start || j.queued)) / 1000));
    const st = j.status === 'done' ? `xong sau ${sec} giây` : j.status === 'stopped' ? 'đã dừng' : 'bị lỗi';
    return `🤖 [Thông báo tự động] Việc phụ #${j.id} «${clip(j.task, 60)}» ${st}. Kết quả:\n${clip(j.result || '', 6000)}\nHãy xử lý tiếp theo kết quả này.`;
  }

  /** Gọi model để tóm tắt/gộp — tập trung vào VIỆC ĐÃ LÀM, LỆNH đã chạy làm gì và kết quả. */
  async summarize(cfg, text, kind) {
    try {
      const vi = (this.settings.promptLang || 'vi') === 'vi';
      const sys = vi
        ? 'Bạn là bộ nén ngữ cảnh cho một agent tự động. Tóm tắt NGẮN GỌN, chính xác, KHÔNG bịa, để agent đọc lại mà tiếp tục nhiệm vụ.'
        : 'You are a context compressor for an autonomous agent. Summarize BRIEFLY, accurately, NO fabrication, so the agent can re-read it and continue the task.';
      const prompt = vi
        ? `${kind === 'merge' ? 'Gộp các bản tóm tắt dưới đây thành MỘT bản cô đọng hơn, vẫn theo đúng khung sau' : 'Tóm tắt đoạn làm việc dưới đây theo đúng khung sau'} (bỏ mục nào không có), viết gọn bằng tiếng Việt:
• Mục tiêu: nhiệm vụ đang làm.
• Đã làm được: các việc đã hoàn thành kèm kết quả cụ thể (số liệu, đường dẫn file đã tạo/sửa, URL).
• Lệnh đã chạy: liệt kê từng lệnh quan trọng theo dạng — \`LỆNH\` → làm gì → kết quả. Ví dụ: \`nmap -Pn 1.2.3.4\` → quét cổng → thấy cổng 80, 443 mở.
• Quyết định / phát hiện quan trọng.
• Lỗi gặp phải và cách xử lý (nếu có).
GIỮ chính xác tên lệnh, đường dẫn, số liệu. BỎ lời qua lại vụn vặt. Đây là các tin nhắn CŨ đã qua — chỉ tóm tắt việc ĐÃ làm, KHÔNG suy đoán việc còn dang dở hay bước tiếp theo. Tối đa ~180 từ.\n\n---\n${text}\n---`
        : `${kind === 'merge' ? 'Merge the summaries below into ONE more concise summary, keeping the same frame' : 'Summarize the work excerpt below using exactly this frame'} (drop any section that is empty), written concisely in English:
• Goal: the task being worked on.
• Done: completed work with concrete results (numbers, paths of files created/edited, URLs).
• Commands run: list each important command as — \`COMMAND\` → what it did → result. Example: \`nmap -Pn 1.2.3.4\` → port scan → found ports 80, 443 open.
• Key decisions / findings.
• Errors hit and how they were handled (if any).
KEEP command names, paths, numbers exact. DROP small talk. These are OLD past messages — summarize only what was DONE, do NOT speculate about unfinished work or next steps. Max ~180 words.\n\n---\n${text}\n---`;
      const fn = callModel;
      // Nén KHÔNG được treo cả lượt: truyền tín hiệu dừng (nút Dừng) + hẹn giờ 60s + giới hạn độ dài bản tóm tắt.
      const ctl = {}; Object.defineProperty(ctl, 'stopped', { get: () => this.stopped });
      const scfg = Object.assign({}, cfg, { maxTokens: freeCap(cfg) });   // bản cũ giới hạn 800 token → model suy luận (auto/free) tiêu hết cho phần nghĩ → bản tóm tắt RỖNG
      const p = fn(scfg, sys, [{ role: 'user', content: [{ type: 'text', text: prompt }] }], [], () => {}, ctl);
      const mins = +(this.settings && this.settings.sumTimeout) > 0 ? +this.settings.sumTimeout : 10;   // thời gian chờ tóm tắt (phút), mặc định 10
      const timer = setTimeout(() => { try { ctl.cancel && ctl.cancel(); } catch (e) {} }, mins * 60000);
      try { const res = await p; const t = textOf(res.blocks).trim(); if (!t) this._sumFail(emptyReason(res), cfg.model); return t; } finally { clearTimeout(timer); }
    } catch (e) { if (!(e && e.aborted)) this._sumFail('lỗi mạng/API: ' + clip((e && e.message) || String(e), 160), cfg && cfg.model); return ''; }
  }

  /** Ghi lý do THẬT khi model tóm tắt không trả kết quả (app tự dùng bản trích thay thế). */
  _sumFail(reason, model) {
    this._lastSumErr = reason;
    if (this.h.onDebug) this.h.onDebug('compact', '⚠ Model tóm tắt không có kết quả', 'Lý do: ' + reason + ' — dùng bản trích tự động thay thế', 'Model tóm tắt: ' + (model || '?'));
  }

  /** TỰ trích THÔNG TIN từ các tin bị nén (không nhờ model): mỗi lệnh/thao tác + kết quả ngắn. Luôn giữ được dù model tóm tắt yếu. */
  _factsOf(chunk) {
    const lines = [], defs = new Map(allTools(this.settings).map(t => [t.name, t]));   // tra công cụ 1 lần (bản cũ dựng lại danh sách cho TỪNG lệnh)
    const res = new Map(); for (const x of chunk) if (x.role === 'user') for (const c of (x.content || [])) if (c.type === 'tool_result') res.set(c.tool_use_id, c);
    for (const m of chunk) {
      if (lines.length >= 24) break;
      if (m.role !== 'assistant') continue;
      for (const b of (m.content || [])) {
        if (b.type !== 'tool_use') continue;
        const inp = b.input || {};
        const what = String(inp.command || inp.cmd || inp.path || inp.file || inp.query || inp.url || JSON.stringify(inp).slice(0, 80) || '').replace(/\s+/g, ' ').trim().slice(0, 140);
        const def = defs.get(b.name) || {};
        const verb = def.icon ? def.icon + ' ' : '';
        const rc = res.get(b.id);
        let out = '';
        if (rc) { const t = textOf(rc.content).replace(/\s+/g, ' ').trim(); out = (rc.is_error ? '[LỖI] ' : '') + t.slice(0, 120); }
        lines.push(`• ${verb}${b.name}${what ? ` \`${what}\`` : ''}${out ? ` → ${out}` : ''}`);
      }
    }
    if (!lines.length) return '';
    return 'Lệnh/thao tác đã chạy (tự trích):\n' + lines.slice(0, 24).join('\n');
  }

  /** Fallback GỌN NHẤT khi AI tóm tắt vẫn thất bại: CHỈ lưu LỆNH, KHÔNG lưu kết quả (tin gốc vẫn còn để RAG đọc lại). */
  _cmdsOnly(chunk) {
    const lines = [];
    for (const m of chunk) {
      if (m.role !== 'assistant') continue;
      for (const b of (m.content || [])) {
        if (b.type !== 'tool_use') continue;
        const inp = b.input || {};
        const what = String(inp.command || inp.cmd || inp.path || inp.file || inp.query || inp.url || '').replace(/\s+/g, ' ').trim().slice(0, 160);
        const def = (allTools(this.settings).find(t => t.name === b.name) || {});
        const verb = def.icon ? def.icon + ' ' : '';
        lines.push(`• ${verb}${b.name}${what ? ` \`${what}\`` : ''}`);
      }
    }
    if (!lines.length) return '';
    return 'Các lệnh đã chạy (chỉ lệnh, kết quả xem lại ở tin gốc):\n' + lines.slice(0, 40).join('\n');
  }

  /** Bản tóm tắt có NỘI DUNG thực không (không chỉ là khung rỗng kiểu "Đã làm được: -")? */
  _hasContent(s) {
    if (!s) return false;
    const body = s.replace(/\[TÓM TẮT[^\]]*\]/g, '')
      .split('\n')
      .map(l => l.replace(/^[•\-\s*>]+/, '').trim())
      .filter(l => l
        && !/^Mục tiêu/i.test(l)   // bỏ dòng Mục tiêu (thường luôn có, không tính là "đã làm")
        && !/^(Đã làm được|Lệnh đã chạy|Quyết định|Lỗi gặp phải)\s*[:：]?\s*-?\s*$/i.test(l));   // bỏ nhãn khung rỗng
    return body.join(' ').replace(/[\s\-•*:：]/g, '').length >= 30;   // cần ít nhất ~30 ký tự nội dung thực
  }

  /** Gộp phân tầng: tầng nào có ≥ MERGE ghi chú thì gộp các ghi chú CŨ NHẤT của tầng đó thành 1 ghi chú tầng trên (sửa tại chỗ). */
  async _mergeLevel(cfg, MERGE) {
    const MAXLEVEL = 3;   // không gộp quá 3 tầng: tóm tắt-của-tóm tắt nhiều lần làm loãng dần ("context collapse")
    const chat = this.chat, byL = {};
    for (const s of chat.messages) { if (!s.summary || s.pin) continue; const L = s.level || 1; (byL[L] = byL[L] || []).push(s); }
    for (const L of Object.keys(byL).map(Number).sort((a, b) => a - b)) {
      if (L >= MAXLEVEL) continue;   // đã ở tầng cao nhất thì thôi, để pickSummaries tự giữ các bản mới nhất
      if (byL[L].length < MERGE) continue;
      const group = byL[L].slice(0, MERGE);
      const txt = group.map(s => textOf(s.content)).join('\n\n').slice(0, 24000);
      const sum = await this.summarize(cfg, txt, 'merge');
      if (this.stopped) return false;
      // model nhỏ hay gộp ra RỖNG ("Đã làm được: -") → giữ nguyên nội dung tóm tắt con để KHÔNG mất thông tin
      const body = this._hasContent(sum) ? sum
        : group.map(s => textOf(s.content).replace(/^\[TÓM TẮT[^\]]*\]\s*/, '').trim()).filter(Boolean).join('\n\n').slice(0, 4000);
      if (!body.trim()) return false;
      const from = group[0].from, to = group[group.length - 1].to;
      const note = { role: 'user', summary: true, level: L + 1, ts: group[0].ts, from, to,
        content: [{ type: 'text', text: `[TÓM TẮT CẤP ${L + 1}${from ? ` · tin #${from}–#${to}` : ''}]\n${body}` }] };
      chat.messages.splice(chat.messages.indexOf(group[group.length - 1]), 1, note);
      chat.messages = chat.messages.filter(m => !group.includes(m));
      this._lastMerge = { from, to, level: L + 1 }; this._lastMergeNote = note;
      return true;
    }
    return false;
  }

  /** Ghi chú "yêu cầu gốc": lời người dùng gõ (không phải kết quả công cụ) bị nén vẫn được giữ nguyên văn: câu đầu tiên + 3 câu mới nhất. */
  _pinAsks(chunk) {
    const chat = this.chat;
    const asks = chunk.filter(m => m.role === 'user' && !m.hidden && !m.direct && !m.summary && !m.content.some(b => b.type === 'tool_result'))
      .map(m => textOf(m.content).trim()).filter(Boolean).map(t => t.length > 300 ? t.slice(0, 300) + '…' : t);
    if (!asks.length) return;
    let pin = chat.messages.find(s => s.pin);
    const merged = [...(pin ? pin.asks : []), ...asks];
    const all = merged.length <= 4 ? merged : [merged[0], ...merged.slice(-3)];   // luôn giữ yêu cầu ĐẦU TIÊN (mục tiêu gốc) + 3 yêu cầu mới nhất
    const text = '[📌 YÊU CẦU CỦA NGƯỜI DÙNG — nguyên văn, từ phần đã nén]\n' + all.map((a, i) => `${i + 1}. ${a}`).join('\n');
    if (pin) { pin.asks = all; pin.content = [{ type: 'text', text }]; }
    else chat.messages.unshift({ role: 'user', summary: true, pin: true, level: 0, asks: all, ts: Date.now(), content: [{ type: 'text', text }] });
  }

  /**
   * Nén phân tầng — KHÔNG xoá tin nào: cụm tin cũ được đánh dấu folded (vẫn lưu, vẫn hiện, agent đọc lại bằng history_read)
   * và một ghi chú tóm tắt L1 được chèn ngay sau cụm đó; đủ MERGE ghi chú L1 thì gộp thành L2…
   */
  /**
   * KIỂU NÉN MỚI — làm giống cách Claude xử lý khi ngữ cảnh sắp đầy:
   *  1) Rẻ trước: "dọn" kết quả công cụ CŨ và DÀI (chỉ gửi một dòng tóm lược; tin gốc vẫn lưu để history_read).
   *  2) Vẫn vượt → nén ĐẦY ĐỦ một lần: gọi model viết MỘT bản tóm tắt có cấu trúc cho mọi thứ trước vài lượt gần nhất
   *     (gồm cả bản tóm tắt trước đó) → thay toàn bộ tin cũ trong prompt bằng bản này, giữ nguyên các tin gần nhất.
   *  3) Lần nén sau tóm tắt lại (bản cũ + tin mới hơn) thành MỘT bản mới — không chồng nhiều tầng.
   *  force=true (máy chủ báo tràn ngữ cảnh) → bỏ qua bước 1, nén đầy đủ ngay.
   */
  async compactClaude(cfg, nCtx, sysLen, force) {
    const chat = this.chat;
    const lim = compactLimit(cfg, nCtx, this.settings, chat);
    const pct = Math.min(100, Math.max(50, +this.settings.compactPct || 100)) / 100;
    const budget = Math.max(lim.floor, Math.floor(lim.chars * pct) - sysLen);
    chat._ctxInfo = { nCtx, tokens: Math.floor(lim.tokens * pct), src: lim.src, scale: lim.scale, reserve: lim.reserve, pct: Math.round(pct * 100), mode: 'claude', t: Date.now() };
    const live = () => chat.messages.filter(m => !m.summary && !m.folded);
    const active = () => chat.messages.filter(m => m.summary && !m.superseded);
    const sizeOf = m => ccMsgChars(m) + 20;
    const size = () => active().reduce((a, m) => a + sizeOf(m), 0) + live().reduce((a, m) => a + sizeOf(m), 0);
    const tok = c => (c / 2.6 / 1000).toFixed(1);
    const before = size();
    if (!force && before <= budget) return;
    if (live().length < 4) return;
    let changed = false;
    // ── Bước 1: dọn kết quả công cụ cũ (giữ nguyên 6 lượt kết quả gần nhất)
    if (!force) {
      const lv = live(), trIdx = [];
      lv.forEach((m, i) => { if (m.role === 'user' && (m.content || []).some(b => b.type === 'tool_result')) trIdx.push(i); });
      let n = 0;
      for (const i of trIdx.slice(0, Math.max(0, trIdx.length - 6))) {
        const m = lv[i];
        if (m.ccCleared) continue;
        if ((m.content || []).some(b => b.type === 'tool_result' && textOf(b.content).length >= CC_CLEAR_MIN)) { m.ccCleared = true; n++; }
      }
      if (n) {
        const after = size(); changed = true;
        if (this.h.onDebug) this.h.onDebug('compact', `🧹 Dọn ${n} kết quả công cụ cũ: ~${tok(before)}k → ~${tok(after)}k token`, 'Kiểu nén mới — bước 1 (rẻ, không gọi model). Kết quả gốc vẫn lưu, agent đọc lại bằng history_read khi cần.', '');
        if (after <= budget) { if (this.h.onChange) this.h.onChange(); return; }
      }
    }
    // ── Bước 2: nén đầy đủ — MỘT bản tóm tắt cho mọi thứ trước vài lượt gần nhất
    // Không nén lại liên tục: vừa nén xong mà mới có < 6 tin mới thì thôi (phần dư do buildContext cắt), trừ khi máy chủ báo tràn
    if (!force && this._ccLiveAt != null && live().length - this._ccLiveAt < 6) { if (changed && this.h.onChange) this.h.onChange(); return; }
    const lv = live();
    // Số tin giữ nguyên: TỐI THIỂU = "Số tin mới nhất giữ nguyên" (mặc định 100); còn chỗ thì giữ thêm tin cũ hơn (tới ~50% ngưỡng).
    // Chỉ khi chừng đó tin vẫn không vừa (> ~85% ngưỡng) mới giữ ít hơn mức tối thiểu — và ghi rõ vào Kiểm tra.
    const KEEP = +this.settings.compactKeep > 0 ? +this.settings.compactKeep : 100;
    const fitFrom = cap => { let i = lv.length, a = 0; while (i > 0 && a + sizeOf(lv[i - 1]) <= cap) { i--; a += sizeOf(lv[i]); } return i; };
    const kFit = fitFrom(Math.floor(budget * 0.5));
    let k = Math.min(kFit, Math.max(0, lv.length - KEEP)), underKeep = '';
    const keptSize = i => lv.slice(i).reduce((a, m) => a + sizeOf(m), 0);
    if (keptSize(k) > budget * 0.9) { k = Math.max(k, fitFrom(Math.floor(budget * 0.9))); }   // chỉ khi riêng số tin tối thiểu đã không vừa
    if (k < 2) k = Math.max(k, kFit);
    k = Math.min(k, lv.length - 2);
    if (lv.length - k < Math.min(KEEP, lv.length)) underKeep = `Chỉ giữ ${lv.length - k} tin gần nhất (ít hơn mức tối thiểu ${KEEP} tin) vì chừng đó tin không vừa ngưỡng.`;
    // ranh giới sạch: tin giữ lại đầu tiên KHÔNG được là kết quả công cụ mồ côi
    while (k < lv.length - 1 && lv[k].role === 'user' && (lv[k].content || []).every(b => b.type === 'tool_result')) k++;
    const old = lv.slice(0, k);
    if (old.length < 2) { if (changed && this.h.onChange) this.h.onChange(); return; }
    if (this.h.onRetry) this.h.onRetry('Ngữ cảnh sắp đầy — đang tóm tắt hội thoại (kiểu nén mới)…');
    const prev = active();
    let prevText = prev.map(s => textOf(s.content)).join('\n\n');
    const lines = old.filter(m => !m.hidden).map(m => `${History.who(m)}: ${clip(String(History.text(m)), 3000)}`);
    const maxIn = Math.max(8000, Math.min(120000, Math.floor(lim.chars * 0.5)));
    const chunks = []; let cur = '';
    for (const l of lines) { if (cur && cur.length + l.length > maxIn) { chunks.push(cur); cur = ''; } cur += (cur ? '\n' : '') + l; }
    if (cur) chunks.push(cur);
    const skipped = Math.max(0, chunks.length - 8);   // quá dài → tóm tắt cuốn chiếu tối đa 8 đoạn mới nhất (phần cũ hơn đã có ở bản tóm tắt trước / tin gốc)
    let sum = '', ok = true, acc2 = prevText;
    if (skipped) {   // phần quá dài phía trước: không gọi model từng đoạn, mà trích nhanh (yêu cầu người dùng + lệnh/đường dẫn/lỗi) làm "bản trước"
      const cut = old.slice(0, Math.max(1, Math.floor(old.length * skipped / chunks.length)));
      const asks0 = cut.filter(m => m.role === 'user' && !m.hidden && !m.auto && !(m.content || []).some(b => b.type === 'tool_result'))
        .map(m => '«' + clip(String(History.text(m)).replace(/\s+/g, ' '), 300) + '»').slice(-10);
      acc2 = [prevText, asks0.length ? 'Yêu cầu của người dùng (phần cũ):\n' + asks0.join('\n') : '', clip(this._factsOf(cut), 4000)].filter(Boolean).join('\n\n');
    }
    for (const c of chunks.slice(skipped)) {
      if (this.stopped) { ok = false; break; }
      const s = await this._ccSummarize(cfg, acc2, c);
      if (!s) { ok = false; break; }
      acc2 = s; sum = s;
    }
    if (!ok || !sum) {   // model không tóm tắt được → vẫn nén, bằng cách tự trích (không gọi model)
      const asks = old.filter(m => m.role === 'user' && !m.hidden && !m.auto && (m.content || []).some(b => b.type === 'text') && !(m.content || []).some(b => b.type === 'tool_result'))
        .map(m => '«' + clip(String(History.text(m)).replace(/\s+/g, ' '), 300) + '»').slice(-15);
      sum = [sum || (prevText ? 'Tóm tắt trước đó:\n' + clip(prevText, 6000) : ''), asks.length ? 'Yêu cầu của người dùng:\n' + asks.join('\n') : '', this._factsOf(old)].filter(Boolean).join('\n\n') + '\n(Tự trích — model tóm tắt không phản hồi.)';
    }
    if (this.stopped && !sum) { if (this.h.onRetry) this.h.onRetry(null); return; }
    const nums = History.list(chat), to = nums.indexOf(old[old.length - 1]) + 1;
    old.forEach(m => { m.folded = true; });
    prev.forEach(s => { s.superseded = true; });
    const note = { role: 'user', summary: true, cc: true, level: 1, ts: Date.now(), from: 1, to,
      content: [{ type: 'text', text: `[TÓM TẮT HỘI THOẠI TRƯỚC ĐÓ — tin #1–#${to}; tin gốc vẫn lưu, cần chi tiết chính xác thì gọi history_search/history_read]\n${sum}` }] };
    chat.messages.splice(chat.messages.indexOf(old[old.length - 1]) + 1, 0, note);
    let after = size();
    const head = `[TÓM TẮT HỘI THOẠI TRƯỚC ĐÓ — tin #1–#{TO}; tin gốc vẫn lưu, cần chi tiết chính xác thì gọi history_search/history_read]\n`;
    const steps = [];
    // ── Nén một lần mà VẪN đầy → lần lượt (mỗi bước làm đúng MỘT lần, không lặp):
    // (a) cắt tin/kết quả RẤT dài còn giữ lại → phần đầu + phần cuối (bản đủ vẫn lưu, history_read) — giữ được số tin tối thiểu
    if (after > budget) {
      const cap = Math.max(1500, Math.floor(budget * 0.25)); let n = 0;
      for (const m of live()) if (ccMsgChars(m) > cap) { m.ccClip = cap; n++; }
      after = size();
      if (n) steps.push(`(a) Cắt ${n} tin rất dài còn phần đầu + cuối (bản đủ vẫn lưu) → ~${tok(after)}k token`);
    }
    // (b) rút gọn / bỏ bớt bản tóm tắt (bản nén cũ) TRƯỚC — để vẫn giữ đủ số tin tối thiểu đã cài
    if (after > budget) {
      const noteLen = textOf(note.content).length, body = textOf(note.content).replace(/^[^\n]*\n/, '');
      const target = Math.max(400, Math.min(Math.floor(budget * 0.4), budget - (after - noteLen) - 300));
      if (body.length > target) {
        let s = this.stopped ? '' : await this._ccSummarize(cfg, '', `[Rút gọn bản tóm tắt dưới đây còn TỐI ĐA ${target} ký tự; giữ yêu cầu của người dùng, đường dẫn/lệnh/số liệu, việc đang làm và bước tiếp theo]\n${body}`);
        if (!s || s.length > target) s = clip(s || body, target);
        note.content = [{ type: 'text', text: head.replace('{TO}', note.to) + s }];
        after = size();
        steps.push(`(b) Rút gọn bản tóm tắt (bản nén cũ) còn ~${tok(s.length)}k token → ~${tok(after)}k token`);
      }
    }
    // (c) bất đắc dĩ: giữ ít tin gần hơn mức tối thiểu (tối thiểu 2 tin cuối: lệnh đang chạy + kết quả; yêu cầu mới nhất luôn có ở cuối prompt hệ thống)
    if (after > budget) {
      const lv2 = live(), extra = []; let j = 0;
      const orphan = m => m.role === 'user' && (m.content || []).length && (m.content || []).every(b => b.type === 'tool_result');
      while (after > budget && lv2.length - j > 2) {
        extra.push(lv2[j]); lv2[j].folded = true; j++;
        while (lv2.length - j > 2 && orphan(lv2[j])) { extra.push(lv2[j]); lv2[j].folded = true; j++; }
        after = size();
      }
      if (extra.length) {
        const last = extra[extra.length - 1], to2 = History.list(chat).indexOf(last) + 1;
        note.to = to2;
        note.content = [{ type: 'text', text: head.replace('{TO}', to2) + textOf(note.content).replace(/^[^\n]*\n/, '') + `\n\nThêm (tự trích, tin #${to + 1}–#${to2}):\n` + clip(this._factsOf(extra), 3000) }];
        chat.messages.splice(chat.messages.indexOf(note), 1);
        chat.messages.splice(chat.messages.indexOf(last) + 1, 0, note);
        after = size();
        steps.push(`(c) Giữ ít tin hơn mức tối thiểu (vì đã rút gọn bản tóm tắt mà vẫn đầy): gộp thêm ${extra.length} tin (#${to + 1}–#${to2}) vào tóm tắt → ~${tok(after)}k token`);
      }
    }
    // (d) vẫn vượt → báo rõ mục nào quá lớn, KHÔNG nén lặp
    let tooBig = '';
    if (after > budget) {
      const big = [...live(), note].map(m => ({ m, c: m === note ? textOf(note.content).length : ccMsgChars(m) })).sort((a, b) => b.c - a.c)[0];
      const desc = big.m === note ? 'bản tóm tắt' : `tin #${History.list(chat).indexOf(big.m) + 1} (${History.who(big.m)})`;
      tooBig = `Ngữ cảnh vẫn quá đầy sau khi nén: tổng ~${tok(after + sysLen)}k token > ngưỡng ~${tok(budget + sysLen)}k (prompt hệ thống chiếm ~${tok(sysLen)}k). Mục lớn nhất: ${desc} ~${tok(big.c)}k token. Hãy tăng "Ngữ cảnh tối đa"/"Giới hạn token prompt", hoặc bớt hướng dẫn/kỹ năng/ghi nhớ trong prompt hệ thống.`;
      steps.push('(d) ' + tooBig);
    }
    this._ccLiveAt = live().length;
    this._promptPeak = 0; this._dropNotified = false;
    if (this.h.onRetry) this.h.onRetry(null);
    if (this.h.onDebug) this.h.onDebug('compact', `🗜 Nén kiểu mới: ~${tok(before)}k → ~${tok(after)}k token (tóm tắt tin #1–#${note.to}, giữ ${live().length} tin gần nhất)${tooBig ? ' ⚠️ vẫn quá đầy' : ''}`,
      `${force ? 'Do máy chủ báo tràn ngữ cảnh. ' : ''}Ngưỡng ~${tok(budget + sysLen)}k token (${Math.round(pct * 100)}% giới hạn; ${lim.reserve ? `đã trừ ~${tok(lim.reserve * 2.6)}k token dành cho câu trả lời` : ''}).${prev.length ? ` Đã gộp ${prev.length} bản tóm tắt trước vào bản mới.` : ''}${skipped ? ` ${skipped} đoạn cũ nhất được trích nhanh (không gọi model) rồi gộp vào bản tóm tắt.` : ''}${underKeep ? '\n' + underKeep : ''}${steps.length ? '\nVẫn đầy sau khi nén nên đã:\n' + steps.join('\n') : ''}`, textOf(note.content));
    if (this.h.onChange) this.h.onChange();
    if (tooBig && force) throw new Error(tooBig);   // máy chủ đã từ chối vì tràn mà nén hết mức vẫn không vừa → dừng với lỗi rõ ràng thay vì lặp
  }

  /** Kiểu nén mới: gọi model viết MỘT bản tóm tắt có cấu trúc (bản trước + đoạn hội thoại tiếp theo). Trả '' nếu lỗi. */
  async _ccSummarize(cfg, prevSummary, convo) {
    try {
      const vi = (this.settings.promptLang || 'vi') === 'vi';
      const sys = vi
        ? 'Bạn tóm tắt hội thoại giữa người dùng và một agent tự động để agent làm tiếp mà KHÔNG mất thông tin quan trọng. Chính xác, không bịa.'
        : 'You summarize a conversation between a user and an autonomous agent so the agent can continue WITHOUT losing important information. Be exact; do not invent.';
      const prompt = vi
        ? `${prevSummary ? 'Đây là BẢN TÓM TẮT TRƯỚC ĐÓ và phần hội thoại TIẾP THEO. Viết MỘT bản tóm tắt mới bao trùm cả hai' : 'Tóm tắt phần hội thoại dưới đây'} theo đúng các mục sau (bỏ mục trống):
1. Yêu cầu & ý định của người dùng — trích NGUYÊN VĂN các yêu cầu quan trọng.
2. Kiến thức / quyết định kỹ thuật quan trọng.
3. Tệp, đường dẫn, lệnh, IP, URL, số liệu (giữ CHÍNH XÁC).
4. Lỗi đã gặp và cách đã sửa.
5. Đã làm xong.
6. Đang làm dở ngay trước thời điểm này.
7. Việc còn lại và BƯỚC TIẾP THEO.
${prevSummary ? `\n=== BẢN TÓM TẮT TRƯỚC ĐÓ ===\n${prevSummary}\n` : ''}\n=== HỘI THOẠI ===\n${convo}`
        : `${prevSummary ? 'Below are the PREVIOUS SUMMARY and the NEXT part of the conversation. Write ONE new summary covering both' : 'Summarize the conversation below'} using exactly these sections (drop empty ones):
1. User requests & intent — quote key requests VERBATIM.
2. Key technical knowledge / decisions.
3. Files, paths, commands, IPs, URLs, numbers (keep EXACT).
4. Errors hit and how they were fixed.
5. Done.
6. In progress right before now.
7. Pending work and the NEXT STEP.
${prevSummary ? `\n=== PREVIOUS SUMMARY ===\n${prevSummary}\n` : ''}\n=== CONVERSATION ===\n${convo}`;
      const fn = callModel;
      const ctl = {}; Object.defineProperty(ctl, 'stopped', { get: () => this.stopped });
      const scfg = Object.assign({}, cfg, { maxTokens: freeCap(cfg), stripImages: true });   // bản cũ giới hạn 3000 token
      const p = fn(scfg, sys, [{ role: 'user', content: [{ type: 'text', text: prompt }] }], [], () => {}, ctl);
      const mins = +(this.settings && this.settings.sumTimeout) > 0 ? +this.settings.sumTimeout : 10;
      const timer = setTimeout(() => { try { ctl.cancel && ctl.cancel(); } catch (e) {} }, mins * 60000);
      try { const res = await p; const t = textOf(res.blocks).trim(); if (!t) this._sumFail(emptyReason(res), cfg.model); return t; } finally { clearTimeout(timer); }
    } catch (e) { if (!(e && e.aborted)) this._sumFail('lỗi mạng/API: ' + clip((e && e.message) || String(e), 160), cfg && cfg.model); return ''; }
  }

  /** Ghi MỘT sự kiện nén vào Kiểm tra — chỉ phần vừa nén ở bước này (không liệt kê lại các bản tóm tắt cũ). */
  _compactEvent(ranges, notes, liveN) {
    if (!this.h.onDebug || !ranges.length) return;
    const sums = this.chat.messages.filter(m => m.summary).length;
    const body = `📍 Lần này nén: ${ranges.join(', ')}\n(tin gốc vẫn giữ nguyên trong đoạn chat, bấm mục nén để mở lại)\n\n` + notes.map(n => textOf(n.content)).join('\n\n────────\n\n');
    this.h.onDebug('compact', `Đã nén tin nhắn ${ranges.join(', ')} (còn ${sums} tóm tắt + ${liveN} tin mới; tin cũ vẫn giữ nguyên để đọc lại)`, '', body);
  }
  async maybeCompact(cfg, nCtx, sysLen, force) {
    if (this.settings.summarize === false || this.stopped) return;
    if ((this.settings.compactMode || 'claude') === 'claude') return this.compactClaude(cfg, nCtx, sysLen, force);   // kiểu nén MỚI (chọn trong Cài đặt)
    const chat = this.chat;
    // Giữ NHIỀU tin nhất có thể: chỉ chừa chỗ cho câu trả lời + system, phần còn lại của ngữ cảnh dành hết cho tin nhắn.
    const lim = compactLimit(cfg, nCtx, this.settings, chat);
    const budget = Math.max(lim.floor, lim.chars - sysLen);
    chat._ctxInfo = { nCtx, tokens: lim.tokens, src: lim.src, scale: lim.scale, reserve: lim.reserve, mode: 'tier', t: Date.now() };   // màn Kiểm tra hiện NGƯỠNG THẬT đang dùng
    const sz = arr => arr.reduce((a, m) => a + msgChars(m.content) + 20, 0);
    const CHUNK = Math.max(2, +this.settings.compactChunk || 10);          // số tin gộp mỗi lần nén
    const KEEP = (+this.settings.compactKeep > 0) ? +this.settings.compactKeep : 100;   // tối thiểu (mặc định 100); còn chỗ thì giữ thêm
    // Nén TIẾT KIỆM: mỗi lượt chỉ nén 1 cụm CŨ NHẤT (hoặc gộp 1 lần) khi gần hết ngữ cảnh; chưa đủ thì lượt sau nén tiếp.
    // Mỗi lần nén: tối đa MAXLLM lần gọi model (tóm tắt/gộp tầng); phần còn lại nén RẺ (tự trích, không gọi model) để BẮT KỊP
    // khi tồn đọng hàng nghìn tin (bản cũ chỉ nén 10 tin mỗi bước → 2300 tin mà chỉ nén được 1 lần, phần còn lại bị cắt ngầm).
    const MERGE = Math.max(3, CHUNK), MAXLLM = 2, MAXROUNDS = 400;
    const live = () => chat.messages.filter(m => !m.summary && !m.folded);
    const promptSize = () => sz(pickSummaries(chat.messages.filter(m => m.summary), MERGE)) + sz(live());
    if (promptSize() <= budget || live().length <= KEEP + 2) return;
    // TRỄ (hysteresis): đã nén thì nén xuống ~75% ngưỡng, để vài chục lượt sau mới phải nén lại — không nén liên tục từng bước nữa.
    const target = Math.floor(budget * 0.75);
    let calls = 0, llm = 0, rounds = 0, changed = false, folded = 0; const ranges = [], madeNotes = [];
    if (this.h.onRetry) this.h.onRetry('Lịch sử dài — đang nén (tóm tắt phân tầng)…');
    while (promptSize() > target && rounds++ < MAXROUNDS && !this.stopped) {
      this._lastMerge = null;
      this._lastMergeNote = null; if (llm < MAXLLM && await this._mergeLevel(cfg, MERGE)) { calls++; llm++; changed = true; if (this._lastMerge) ranges.push(`#${this._lastMerge.from}–#${this._lastMerge.to} → cấp ${this._lastMerge.level}`); if (this._lastMergeNote) madeNotes.push(this._lastMergeNote); this._compactEvent(ranges.slice(-1), this._lastMergeNote ? [this._lastMergeNote] : [], live().length); continue; }   // ưu tiên gộp tầng nếu dồn nhiều ghi chú
      if (this.stopped) break;
      const raws = live(), avail = raws.length - KEEP;
      if (avail < 2) break;
      const cheap = llm >= MAXLLM;   // đã dùng hết lượt gọi model → nén RẺ, cụm lớn hơn để bắt kịp nhanh
      // tồn đọng RẤT lớn (vd 100.000 tin chưa nén): cụm rẻ to dần để bắt kịp trong ~40 vòng (bản cũ tối đa 400 vòng × 30 tin = 12.000 tin/lượt → lượt đầu gửi cả 88.000 tin)
      let take = Math.min(cheap ? Math.max(CHUNK * 3, Math.ceil(avail / 40)) : CHUNK, avail);
      // ranh giới sạch: KHÔNG để tin giữ lại đầu tiên là tool_result mồ côi (tool_use của nó bị nén mất). Lùi tối đa vài bước, không sập về 1.
      let g = 0; while (take > 1 && g++ < CHUNK && raws[take] && raws[take].role === 'user' && raws[take].content.some(b => b.type === 'tool_result')) take--;
      if (take < 1) break;
      const chunk = raws.slice(0, take);
      let facts = this._factsOf(chunk);   // TỰ trích lệnh + kết quả (không phụ thuộc model) → luôn giữ được thông tin
      // NÉN RẺ TRƯỚC: chỉ gọi model khi cụm có đoạn phân tích đáng tóm tắt; cụm toàn lệnh/kết quả thì facts là đủ (không gọi model, không treo).
      const narr = chunk.filter(m => m.role === 'assistant').map(m => (m.content || []).filter(b => b.type === 'text').map(b => b.text).join(' ')).join(' ').trim();
      const wantLLM = !cheap && !chat._sumBroken && narr.length > 200;
      let sum = '', aiFailed = false;
      if (wantLLM) {
        const flat = chunk.map(m => `${History.who(m)}: ${History.text(m)}`).join("\n").slice(0, 24000);
        sum = await this.summarize(cfg, flat, 'chunk'); llm++;
        // CIRCUIT BREAKER: tóm tắt trống (lỗi/treo/timeout) 2 lần liên tiếp → thôi gọi model, nén bằng facts cho nhanh.
        if (!sum) { aiFailed = true; chat._sumFails = (chat._sumFails || 0) + 1; if (chat._sumFails >= 2) { chat._sumBroken = true; if (this.h.onDebug) this.h.onDebug('compact', 'Model tóm tắt không phản hồi — tạm nén bằng cách tự trích lệnh/kết quả (không gọi model nữa).', '', ''); } }
        else { chat._sumFails = 0; chat._sumBroken = false; }
      }
      calls++;
      // cụm toàn lời nói (không có lệnh) mà không tóm tắt bằng model → trích nhanh từng tin (bản cũ dừng hẳn ở đây → không nén được nữa)
      if (!sum && !facts) facts = 'Trích nhanh (không gọi model):\n' + chunk.filter(m => !m.hidden).map(m => `${History.who(m)}: ${clip(String(History.text(m)).replace(/\s+/g, ' '), 160)}`).slice(0, 20).join('\n');
      if (this.stopped || (!sum && !facts)) break;
      const nums = History.list(chat), from = nums.indexOf(chunk[0]) + 1, to = nums.indexOf(chunk[chunk.length - 1]) + 1;
      chunk.forEach(m => { m.folded = true; });
      this._pinAsks(chunk);   // giữ NGUYÊN VĂN yêu cầu người dùng bị nén (ý tưởng "thiết lập cố định" của TiniX Story)
      // AI tóm tắt được → giữ ĐẦY ĐỦ (lệnh + kết quả + tóm tắt). AI THẤT BẠI (hoặc cầu dao đã ngắt) → CHỈ lưu LỆNH cho gọn
      // (kết quả vẫn còn ở tin gốc để RAG đọc lại). Cụm toàn lệnh bỏ qua AI để nén rẻ thì vẫn giữ facts (lệnh + kết quả).
      const lean = aiFailed || !!chat._sumBroken;
      const parts = sum ? [facts, sum].filter(Boolean).join('\n\n')
        : lean ? (this._cmdsOnly(chunk) || facts)
        : facts;
      const note = { role: 'user', summary: true, level: 1, ts: Date.now(), from, to, content: [{ type: 'text', text: `[TÓM TẮT tin #${from}–#${to}]\n${parts}` }] };
      chat.messages.splice(chat.messages.indexOf(chunk[chunk.length - 1]) + 1, 0, note);
      ranges.push(`#${from}–#${to}`); madeNotes.push(note); folded += take; changed = true;
      this._compactEvent([`#${from}–#${to}`], [note], live().length);   // bản 232: MỖI cụm một sự kiện (một lần nén có thể làm nhiều cụm để bắt kịp)
    }
    if (this.h.onRetry) this.h.onRetry(null);
    if (changed) {
      this._promptPeak = 0; this._dropNotified = false;   // nén CHỦ Ý làm prompt nhỏ lại → không tính là "tụt ngữ cảnh"
      if (!ranges.length && this.h.onDebug) this.h.onDebug('compact', `Đã nén ${folded} lượt cũ`, '', '');
      if (this.h.onChange) this.h.onChange();
    }
  }

  /**
   * Tự nhớ lại (thiết kế lại): chạy ở ĐẦU lượt VÀ trong lúc agent làm (sau mỗi lần nén, và mỗi 3 bước) — bản cũ chỉ chạy
   * một lần lúc bắt đầu lượt, khi chưa có tin nào bị nén, nên trong một lượt dài gần như không bao giờ kích hoạt.
   * Truy vấn = yêu cầu mới nhất của người dùng + việc agent đang làm ngay lúc này (vài tin gần nhất).
   * Chỉ tìm trong tin ĐÃ NÉN (không còn trong prompt), bỏ từ phổ biến, cần ít nhất một từ khoá đặc trưng
   * (hiếm / số / đường dẫn / IP / tên dài). Đưa vào tối đa vài đoạn trích có số # trong ngân sách nhỏ.
   */
  buildRecall(force) {
    const chat = this.chat;
    if (this.settings.autoRecall === false) { chat._recall = ''; return; }
    const list = History.list(chat);
    const nFold = list.reduce((a, m) => a + (m.folded ? 1 : 0), 0);
    if (!nFold) { chat._recall = ''; return; }
    this._recallStep = (this._recallStep || 0) + 1;
    if (!force && this._recallFold === nFold && this._recallStep < 3) return;   // không có gì mới → giữ kết quả cũ
    this._recallFold = nFold; this._recallStep = 0;
    const isAsk = m => m.role === 'user' && !m.hidden && !(m.content || []).some(b => b.type === 'tool_result');
    const req = [...list].reverse().find(m => isAsk(m) && !m.auto) || [...list].reverse().find(isAsk);
    const reqText = req ? textOf(req.content).slice(0, 700) : '';
    const focus = list.filter(m => !m.folded && !m.hidden).slice(-4).map(m => History.text(m)).join('\n').slice(-1200);
    const q = (reqText + '\n' + focus).trim();
    if (!q) { chat._recall = ''; return; }
    const budget = Math.max(400, Math.min(+this.settings.recallChars || 1600, 6000));
    let hits = History.rank(list, q, { onlyFolded: true }).filter(d => d.spec > 0);
    // yêu cầu của người dùng quan trọng hơn: tin của người dùng được cộng điểm; từ khoá trong YÊU CẦU nặng hơn từ khoá trong việc đang làm
    const reqToks = new Set(History.toks(reqText));
    for (const d of hits) { if (isAsk(d.m)) d.score *= 1.3; d.score += 0.5 * d.hits.filter(t => reqToks.has(t)).length; }
    hits.sort((a, b) => b.score - a.score || b.n - a.n);
    hits = hits.filter(d => d.score >= hits[0].score * 0.4 && (d.spec >= 2 || d.score >= 2)).slice(0, 4);
    if (!hits.length) {
      if (chat._recall) { chat._recall = ''; this._recallIds = ''; }
      return;
    }
    // kèm tin ngay TRƯỚC một kết quả công cụ trúng (để biết lệnh nào sinh ra nó); khử trùng; cắt theo ngân sách
    const seen = new Set(), lines = []; let used = 0;
    const add = (n, m, raw, len) => {
      if (seen.has(n) || used >= budget) return;
      seen.add(n);
      const s = `#${n} ${History.who(m)}: ${History.snippet(raw, q, Math.min(len, budget - used))}`;
      lines.push(s); used += s.length;
    };
    for (const d of hits.sort((a, b) => a.n - b.n)) {
      const prev = d.n >= 2 ? list[d.n - 2] : null;
      if (prev && !prev.hidden && (d.m.content || []).some(b => b.type === 'tool_result')) add(d.n - 1, prev, History.text(prev), 180);
      add(d.n, d.m, d.raw, 380);
    }
    chat._recall = lines.join('\n');
    const ids = [...seen].join(',');
    if (ids !== this._recallIds) {   // chỉ ghi vào Kiểm tra khi tập tin nhớ lại thay đổi (không ghi trùng mỗi bước)
      this._recallIds = ids;
      const kw = [...new Set(hits.flatMap(d => d.hits))].slice(0, 8);
      if (this.h.onDebug) this.h.onDebug('recall', `Tự nhớ lại ${seen.size} tin cũ: ${[...seen].map(n => '#' + n).join(', ')} (từ khoá: ${kw.join(', ')})`,
        `Tìm trong ${nFold} tin đã nén. Truy vấn = yêu cầu mới nhất${focus ? ' + việc đang làm' : ''}: «${clip(reqText.replace(/\s+/g, ' '), 160)}». Đưa vào prompt ~${Math.round(used / 2.6)} token.`, chat._recall);
    }
  }

  /* ───────── TRÍ NHỚ XUYÊN PHIÊN (settings.memory) ─────────
     Kho nhớ bền giữa các phiên: sở thích người dùng (pref), sự thật (fact), bài học/lỗi (error), cách làm hiệu quả (success).
     Tự ghi lỗi khi lệnh thất bại + tự nạp các ghi nhớ liên quan vào prompt → "càng dùng càng khôn", không lặp sai lầm cũ. */
  mem() { SETTINGS.memory = Array.isArray(SETTINGS.memory) ? SETTINGS.memory : []; return SETTINGS.memory; }
  memSave(kind, text, tags, auto) {
    text = String(text == null ? '' : text).replace(/\s+/g, ' ').trim(); if (!text) return null;
    kind = ['fact', 'pref', 'error', 'success', 'note'].includes(kind) ? kind : 'note';
    const list = this.mem();
    const key = kind + '|' + normTxt(text).slice(0, 160);
    if (list.some(m => (m.kind + '|' + normTxt(m.text).slice(0, 160)) === key)) return null;   // khử trùng
    const e = { id: 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), kind, text: text.slice(0, 500), tags: (Array.isArray(tags) ? tags : String(tags || '').split(',')).map(s => String(s).trim().toLowerCase()).filter(Boolean).slice(0, 6), chat: this.chat.id, ts: Date.now(), auto: !!auto };
    list.unshift(e);
    if (list.length > 200) { let over = list.length - 200; for (let i = list.length - 1; i >= 0 && over > 0; i--) if (list[i].kind !== 'pref') { list.splice(i, 1); over--; } }   // cap 200, giữ 'pref'
    if (this.h.saveSettings) this.h.saveSettings();
    if (this.h.onDebug) this.h.onDebug('memory', `🧠 ${auto ? 'Tự ghi nhớ' : 'Ghi nhớ'} (${kind}): ${clip(text, 90)}`, e.tags.length ? ('nhãn: ' + e.tags.join(', ')) : '', '');
    return e;
  }
  memSearch(query, limit) {
    const qWords = [...new Set(normTxt(query).split(' ').filter(w => w.length > 2))];
    if (!qWords.length) return [];
    const scored = this.mem().map(e => {
      const words = new Set(normTxt(e.text + ' ' + (e.tags || []).join(' ')).split(' ').filter(w => w.length > 2));
      let s = 0; for (const w of qWords) if (words.has(w)) s++;
      return { e, s };
    }).filter(x => x.s > 0).sort((a, b) => b.s - a.s || b.e.ts - a.e.ts);
    return scored.slice(0, limit || 8).map(x => x.e);
  }
  buildMemory() {
    const chat = this.chat; chat._memNote = '';
    if (this.settings.memoryOff === true) return;
    const list = this.mem(); if (!list.length) return;
    const last = [...History.list(chat)].reverse().find(m => m.role === 'user' && !m.hidden && !m.content.some(b => b.type === 'tool_result'));
    const q = last ? textOf(last.content).slice(0, 500) : '';
    const prefs = list.filter(e => e.kind === 'pref').slice(0, 8);               // sở thích: LUÔN nạp
    const rel = (q ? this.memSearch(q, 12) : []).filter(e => e.kind !== 'pref').slice(0, 6);   // bài học/lỗi/sự thật liên quan việc hiện tại
    if (!prefs.length && !rel.length) return;
    chat._memNote = [...prefs, ...rel].map(e => `• [${e.kind}] ${e.text}`).join('\n');
  }

  /** Nối lại nhiệm vụ: nạp tóm tắt hành động gần đây từ nhật ký (ledger) của đoạn chat này. */
  buildLedgerNote() {
    const chat = this.chat;
    if (chat._ledgerBuilt || !this.h.ledger || !chat.plan) return;   // chỉ khi đang nối lại một kế hoạch
    chat._ledgerBuilt = true;
    try {
      const es = this.h.ledger(chat.id, 15);
      if (es && es.length) chat._ledger = es.map(e => `- ${e.tool}(${e.args || ''}) → ${e.ok ? 'ok' : 'LỖI'}${e.out ? ': ' + e.out : ''}`).join('\n');
    } catch (e) {}
  }

  /** Cơ chế chống kẹt đang chọn: 'off' | 'heuristic' (cũ) | 'llm' (mới) | 'both' (cả hai). Phiên có thể TẮT riêng (chat.asOff). */
  _asMode() { if (this.chat && this.chat.asOff === true) return 'off'; if (SETTINGS.antiStuckMode === 'off' || SETTINGS.antiStuck === false) return 'off'; return 'llm'; }   // chỉ còn "hỏi model" (đã bỏ cơ chế cũ chủ động); không bao giờ tự dừng
  /** Prompt lượt này có TỤT SÂU so với đỉnh trong phiên không? Ngưỡng % chỉnh trong Cài đặt (mặc định 60%). */
  _ctxDropped() { const d = Math.min(0.95, Math.max(0.2, (+SETTINGS.ctxDropPct || 60) / 100)); return (this._promptPeak || 0) > 30000 && this._promptLast && this._promptLast < this._promptPeak * (1 - d); }

  /**
   * CHỐNG KẸT CHỦ ĐỘNG — chạy sau mỗi lượt có gọi công cụ. Kết hợp:
   *  (1) phát hiện không-tiến-triển theo ĐỘ MỚI + chuỗi ĐỌC-không-hành-động + lặp MỤC TIÊU (bắt cả khi lệnh khác nhau)
   *  (3) tự-phản-tư định kỳ    (4) critic/giám sát phụ ở tier 2    (5) can thiệp LEO THANG (nhắc → đổi cách → dừng hỏi)
   * Can thiệp qua chat._stuckNote (chèn vào system prompt lượt sau, ẩn với người dùng). Trả về/throw lỗi looped ở tier 3.
   */
  async antiStuck(calls, results, assistantText) {
    if (SETTINGS.antiStuck === false) return;
    const chat = this.chat, S = this._stuck;
    const vi = (this.settings.promptLang || 'vi') === 'vi';   // ghi chú chèn vào prompt phải KHỚP ngôn ngữ prompt (không rò VI↔EN)
    // "Mục tiêu" của lượt = text model + 'reason' (field BẮT BUỘC trên mọi tool). Tín hiệu CHÍNH: lặp mục tiêu trong cửa sổ.
    const goal = normTxt((assistantText || '') + ' ' + calls.map(c => (c.input || {}).reason || '').join(' ')).slice(0, 240);
    const goalRepeat = goal ? S.goals.filter(g => jaccardWords(g, goal) >= 0.6).length : 0;   // mấy mục tiêu gần đây GIỐNG mục tiêu này
    if (goal) S.goals = [...S.goals, goal].slice(-6);
    const planDone = calls.some(c => c.name === 'plan_step' && (c.input || {}).done);
    const decisive = calls.some(isDecisiveCall);
    S.readStreak = decisive ? 0 : S.readStreak + 1;
    // độ mới: băm kết quả; TẤT CẢ đã thấy trước → đọc lại thứ đã có
    const hs = results.map(r => hashStr(normTxt(textOf(r.content)).slice(0, 3000)));
    const allSeen = hs.length > 0 && hs.every(h => S.hashes.includes(h));
    S.dupStreak = allSeen ? S.dupStreak + 1 : 0;
    S.hashes = [...S.hashes, ...hs].slice(-40);
    S.sinceReflect = (decisive || planDone) ? 0 : S.sinceReflect + 1;

    const progressed = planDone || goalRepeat === 0;   // đổi mục tiêu hoặc đánh dấu bước xong = tiến bộ thật
    // COOLDOWN sau mỗi can thiệp: cho model vài lượt để sửa, giữ nguyên ghi chú, không xét lại (tránh spam critic). Nếu nó tiến bộ thật thì thoát sớm.
    if (S.skip > 0) { S.skip--; if (progressed) { S.skip = 0; S.tier = 0; chat._stuckNote = ''; } return; }

    // KẸT dựa trên LẶP, không phải trên việc "đọc nhiều": lặp mục tiêu (≥3/6 lượt gần nhất), HOẶC đọc lại y hệt thứ đã có (≥3),
    // HOẶC rất nhiều bước không-hành-động KÈM mục tiêu lặp (đọc nhiều mà mục tiêu đa dạng, vd nghiên cứu, thì KHÔNG tính là kẹt).
    const stuck = goalRepeat >= 3 || S.dupStreak >= 3 || (S.readStreak >= 8 && goalRepeat >= 1);
    // GHI LỊCH SỬ phát hiện trùng/lặp vào Kiểm tra (im lặng, không toast): ghi rõ PHƯƠNG PHÁP nào kích hoạt + số liệu.
    if (stuck && this.h.onDebug) {
      const why = goalRepeat >= 3 ? `lặp MỤC TIÊU — ${goalRepeat}/6 lượt gần nhau giống nhau (so khớp Jaccard ≥ 0.6)`
        : S.dupStreak >= 3 ? `đọc lại KẾT QUẢ Y HỆT — ${S.dupStreak} lượt liền (băm nội dung trùng thứ đã thấy)`
        : `nhiều bước KHÔNG hành động (${S.readStreak}) kèm mục tiêu lặp (${goalRepeat})`;
      this.h.onDebug('stuck-detect', `🔁 Phát hiện trùng/lặp: ${why}`, `goalRepeat=${goalRepeat} · dupStreak=${S.dupStreak} · readStreak=${S.readStreak} · sắp vào tier ${S.tier + 1}`, 'Mục tiêu lượt này: ' + (goal || '(trống)'));
    }
    const notes = [];
    if (!stuck) {
      if (progressed) S.tier = 0;
      if (S.sinceReflect >= 7 && goalRepeat >= 1) { notes.push(vi ? `Tự rà nhanh rồi tiếp: (1) mục tiêu hiện tại là gì? (2) mấy bước qua bạn đã biết/làm thêm được gì? (3) bước THẬT SỰ tiếp theo đưa nhiệm vụ tiến lên là gì — và làm nó ngay.` : `Quick self-check, then continue: (1) what is the current goal? (2) what have you learned/accomplished in the last few steps? (3) what is the REAL next step that moves the task forward — and do it now.`); S.sinceReflect = 0; }
      chat._stuckNote = notes.join(' ');
      return;
    }
    // ĐANG NGHI KẸT
    S.tier++;
    if (S.tier >= 2) {
      // (4) CRITIC làm TRỌNG TÀI: nếu nó bảo đang TIẾN thì đây là báo động giả → bỏ qua, cho chạy tiếp.
      const v = await this.runCritic().catch(() => '');
      if (v && /\btien\b/i.test(v) && !/\bquay\b/i.test(v)) { S.tier = 0; S.skip = 4; chat._stuckNote = ''; return; }
      // KHÔNG BAO GIỜ tự dừng — chỉ ép đổi hướng mạnh hơn.
      notes.push(vi ? `BỊ KẸT (lần ${S.tier}).${v ? ' Giám sát: ' + v : ''} Cách hiện tại không đưa nhiệm vụ tiến lên — hãy ĐỔI HẲN hướng. Gọi plan_write viết lại kế hoạch với bước ĐẦU TIÊN đưa nhiệm vụ tiến thêm một bước thật, rồi thực thi.` : `STUCK (attempt ${S.tier}).${v ? ' Supervisor: ' + v : ''} The current approach is not advancing the task — CHANGE direction entirely. Call plan_write to rewrite the plan with a FIRST step that truly moves the task forward one step, then execute it.`);
    } else {
      notes.push(vi ? `Bạn đang LẶP LẠI cùng một việc nhiều lượt mà chưa tiến tới kết quả. Đừng lặp lại kiểu bước đó nữa. Dựa trên những gì ĐÃ biết, hãy làm MỘT bước thật sự đưa nhiệm vụ tiến lên (tạo ra kết quả, thực hiện thay đổi, hoặc chạy phép thử quyết định). Nếu còn thiếu đúng một dữ kiện, lấy nó bằng một bước rồi dùng ngay. Nếu cách hiện tại không hiệu quả, ĐỔI cách.` : `You are REPEATING the same action across several turns without reaching a result. Stop repeating that kind of step. Based on what you ALREADY know, take ONE real step that moves the task forward (produce a result, make a change, or run a decisive test). If you are missing exactly one fact, get it in one step and use it immediately. If the current approach isn't working, CHANGE it.`);
    }
    S.skip = 2;   // cooldown: cho model 2 lượt để sửa trước khi xét lại
    if (this.h.onRetry) this.h.onRetry(`Phát hiện agent kẹt/lặp (lần ${S.tier}) — đang ép đổi hướng & hành động…`);
    chat._stuckNote = notes.join(' ');
    if (chat._stuckNote && this.h.onDebug) this.h.onDebug('stuck', `⚠ Gỡ kẹt${S.tier ? ' (tier ' + S.tier + ')' : ''}`, '', chat._stuckNote);
  }

  /** (4) Critic/giám sát phụ: một lời gọi model NHẸ chỉ xem các hành động gần đây → "TIEN" hay "QUAY: <quyết định bị né>". */
  async runCritic() {
    const chat = this.chat;
    const lines = [];
    for (const m of chat.messages.slice(-16)) {
      if (m.role === 'assistant') {
        const t = (m.content || []).filter(b => b.type === 'text').map(b => b.text).join(' ').replace(/\s+/g, ' ').slice(0, 140);
        const tc = (m.content || []).filter(b => b.type === 'tool_use').map(b => b.name + '(' + clip(JSON.stringify(b.input || {}), 70) + ')');
        if (t || tc.length) lines.push('• ' + (t ? t + ' ' : '') + tc.join(', '));
      } else if (m.role === 'user') {
        const rs = (m.content || []).filter(b => b.type === 'tool_result').map(b => clip(textOf(b.content), 110));
        if (rs.length) lines.push('  → ' + rs.join(' | '));
      }
    }
    if (!lines.length) return '';
    const vi = (this.settings.promptLang || 'vi') === 'vi';
    const sys = vi
      ? 'Bạn là người giám sát một AI agent. CHỈ nhìn các hành động gần đây, đánh giá NGẮN GỌN: mỗi bước có đưa nhiệm vụ TIẾN thêm (thu được điều mới, tiến gần kết quả) không, hay đang QUAY vòng — lặp lại cùng một việc mà không tạo ra tiến triển mới? Lưu ý: đọc/tra cứu/phân tích để thu thập thông tin MỚI vẫn là tiến bộ; chỉ tính là quay khi lặp lại thứ đã biết hoặc đã thử. Nếu đang quay, nêu đúng việc nó đang NÉ. Trả lời 1–2 câu tiếng Việt, mở đầu bằng TIEN hoặc QUAY.'
      : 'You are supervising an AI agent. Look ONLY at the recent actions and judge BRIEFLY: is each step moving the task FORWARD (gaining something new, getting closer to a result), or going in CIRCLES — repeating the same thing without new progress? Note: reading/looking up/analyzing to gather NEW information still counts as progress; only count it as circling when it repeats what is already known or tried. If circling, name exactly what it is AVOIDING. Answer in 1–2 English sentences, starting with the word TIEN (progressing) or QUAY (circling).';
    const cfg = stuckCfg(this.settings, this.chat); this._stuckModel = cfg.model;   // model chọn riêng cho chống kẹt
    const fn = callModel;
    const r = await fn(Object.assign({}, cfg, { maxTokens: freeCap(cfg), stripImages: true }),   // bản cũ 140 token → model suy luận trả về rỗng
       sys, [{ role: 'user', content: [{ type: 'text', text: (vi ? 'Các bước gần đây:\n' : 'Recent steps:\n') + lines.join('\n') }] }], [], () => {}, {});
    let out = (r.blocks || []).filter(b => b.type === 'text').map(b => b.text).join(' ').replace(/\s+/g, ' ').trim();
    if (!out && r.reasoning) { const ms = String(r.reasoning).match(/(QUAY\s*:[^\n]{0,200}|TIEN)/g); if (ms) out = ms[ms.length - 1]; }   // model suy luận chỉ để kết luận trong phần nghĩ
    return out.slice(0, 300);
  }

  /** Tóm tắt các bước gần đây (dùng chung cho critic & self-check). */
  _recentSteps() {
    const lines = [];
    for (const m of this.chat.messages.slice(-16)) {
      if (m.role === 'assistant') {
        const t = (m.content || []).filter(b => b.type === 'text').map(b => b.text).join(' ').replace(/\s+/g, ' ').slice(0, 140);
        const tc = (m.content || []).filter(b => b.type === 'tool_use').map(b => b.name + '(' + clip(JSON.stringify(b.input || {}), 70) + ')');
        if (t || tc.length) lines.push('• ' + (t ? t + ' ' : '') + tc.join(', '));
      } else if (m.role === 'user') {
        const rs = (m.content || []).filter(b => b.type === 'tool_result').map(b => clip(textOf(b.content), 110));
        if (rs.length) lines.push('  → ' + rs.join(' | '));
      }
    }
    return lines;
  }

  /** CƠ CHẾ MỚI — hỏi model TỰ KIỂM TRA, trả JSON {giai_thich, ket_qua}. */
  async stuckCheckLLM() {
    // Trả về { stuck, why } khi đọc được kết quả, hoặc { error: 'lý do' } khi không — để trang Kiểm tra hiện LÝ DO THẬT.
    const lines = this._recentSteps();
    if (!lines.length) return { error: 'chưa có bước nào để xem' };
    const vi = (this.settings.promptLang || 'vi') === 'vi';
    const sys = vi
      ? 'Bạn đang TỰ KIỂM TRA chính mình. Nhìn các bước GẦN ĐÂY của BẠN và trả lời: bạn có đang LẶP LẠI những thông tin/thao tác đã biết, HOẶC đang đi SAI hướng để tới mục tiêu không? KHÔNG gọi công cụ, KHÔNG viết dài. CHỈ trả về MỘT dòng JSON đúng dạng: {"giai_thich":"lý do ngắn","ket_qua":true hoặc false} (true = có lặp/sai hướng).'
      : 'You are SELF-CHECKING. Look at YOUR RECENT steps: are you REPEATING information/actions you already know, OR going the WRONG way toward the goal? Do NOT call tools, keep it short. Return ONLY one line of JSON exactly like: {"giai_thich":"short why","ket_qua":true or false} (true = repeating/wrong way).';
    const sys2 = vi
      ? 'Trả lời đúng MỘT từ: KET nếu các bước dưới đây đang lặp lại hoặc đi sai hướng, OK nếu không. Sau đó một câu ngắn giải thích.'
      : 'Answer with exactly ONE word: STUCK if the steps below are repeating or going the wrong way, OK if not. Then one short sentence why.';
    let cfg;
    try { cfg = stuckCfg(this.settings, this.chat); } catch (e) { return { error: 'không lấy được cấu hình model: ' + clip(e.message || String(e), 120) }; }
    this._stuckModel = cfg.model;   // model chọn riêng cho chống kẹt
    const fn = callModel;
    const user = [{ role: 'user', content: [{ type: 'text', text: (vi ? 'Các bước gần đây của tôi:\n' : 'My recent steps:\n') + lines.join('\n') }] }];
    let last = '';
    for (const [k, sp] of [[0, sys], [1, sys2]]) {
      let r;
      // KHÔNG giới hạn token: model "auto"/suy luận tiêu hết giới hạn cũ (200) cho phần suy nghĩ → câu trả lời RỖNG. Giao thức OpenAI: bỏ hẳn max_tokens (model dùng mặc định của nó).
      // Riêng giao thức Anthropic BẮT BUỘC có max_tokens → dùng đúng số đã cài cho model đó.
      try { r = await fn(Object.assign({}, cfg, { maxTokens: freeCap(cfg), stripImages: true }), sp, user, [], () => {}, {}); }
      catch (e) {
        if (e && e.aborted) return { error: 'đã dừng' };
        last = 'lỗi mạng/API: ' + clip((e && e.message) || String(e), 160);
        const st = e && e.status;
        if (st === 429 || st >= 500 || st === 0) { await new Promise(res => setTimeout(res, 2500)); continue; }   // giới hạn tốc độ / máy chủ bận → thử lại một lần
        return { error: last };
      }
      const txt = (r.blocks || []).filter(b => b.type === 'text').map(b => b.text).join(' ').trim();
      const think = String(r.reasoning || '') + ' ' + (r.blocks || []).filter(b => b.type === 'thinking').map(b => b.thinking || b.text || '').join(' ');
      const v = parseStuckVerdict(txt) || (!txt ? parseStuckVerdict(think, true) : null);
      if (v) { if (k) v.why = v.why || (vi ? '(lần hỏi thứ hai)' : '(second try)'); return v; }
      if (!txt) last = (r.stop === 'length' || r.stop === 'max_tokens')
        ? 'model trả về RỖNG — hết token khi đang suy luận (finish=' + r.stop + ')'
        : 'model trả về RỖNG' + (r.stop ? ' (finish=' + r.stop + ')' : '') + ((r.blocks || []).some(b => b.type === 'tool_use') ? ' — nó gọi công cụ thay vì trả lời' : '');
      else last = 'không đọc được kết quả, model viết: «' + clip(txt.replace(/\s+/g, ' '), 140) + '»';
    }
    return { error: last || 'không rõ' };
  }

  /**
   * CƠ CHẾ CHỐNG KẸT MỚI — khi NGHI kẹt (tín hiệu rẻ), hỏi model tự kiểm tra (ẩn, bỏ sau khi dùng).
   *  - ket_qua=false: không làm gì, nghỉ vài lượt (không kiểm tra liên tục/sâu).
   *  - ket_qua=true: chèn MỘT tin như người dùng gửi, nhắc nó đang lặp/sai hướng → xem lại & chỉnh hướng.
   */
  async antiStuckLLM(calls, results, assistantText) {
    const chat = this.chat, S = this._stuckL;   // state RIÊNG để khi chạy 'cả hai' không đụng bộ đếm của cơ chế cũ
    const goal = normTxt((assistantText || '') + ' ' + calls.map(c => (c.input || {}).reason || '').join(' ')).slice(0, 240);
    const goalRepeat = goal ? S.goals.filter(g => jaccardWords(g, goal) >= 0.6).length : 0;
    if (goal) S.goals = [...S.goals, goal].slice(-6);
    const decisive = calls.some(isDecisiveCall);
    S.readStreak = decisive ? 0 : S.readStreak + 1;
    const hs = results.map(r => hashStr(normTxt(textOf(r.content)).slice(0, 3000)));
    const allSeen = hs.length > 0 && hs.every(h => S.hashes.includes(h));
    S.dupStreak = allSeen ? S.dupStreak + 1 : 0;
    S.hashes = [...S.hashes, ...hs].slice(-40);
    chat._asSince = (chat._asSince || 0) + 1; S.sinceCheck = chat._asSince;   // đếm lượt cho KIỂM TRA ĐỊNH KỲ — LƯU vào chat (bản cũ đặt lại 0 mỗi lần gửi tin nên chu kỳ 20 gần như không bao giờ tới)
    if (S.skip > 0) { S.skip--; return; }
    const every = Math.max(5, Math.round(+this.settings.stuckCheckEvery || 20));   // chu kỳ kiểm tra định kỳ (Cài đặt)
    const suspect = goalRepeat >= 3 || S.readStreak >= 6 || S.dupStreak >= 3;   // DẤU HIỆU kẹt → hỏi model NGAY
    const periodic = S.sinceCheck >= every;                                     // HOẶC đã tới kỳ kiểm tra định kỳ
    if (!suspect && !periodic) return;
    if (this.h.onRetry) this.h.onRetry(suspect ? 'Nghi kẹt — đang hỏi model tự kiểm tra…' : 'Kiểm tra định kỳ — hỏi model…');
    let v = await this.stuckCheckLLM().catch(e => ({ error: clip((e && e.message) || String(e), 160) }));
    const vErr = v && v.error ? v.error : (!v ? 'không rõ' : ''); if (vErr) v = null;
    if (this.h.onRetry) this.h.onRetry(null);
    S.sinceCheck = 0; chat._asSince = 0;   // RESET bộ đếm định kỳ sau MỖI lần kiểm tra (kể cả khi do phát hiện kẹt)
    chat._asLog = [...(chat._asLog || []), { t: Date.now(), kind: suspect ? 'nghi kẹt' : 'định kỳ', res: !v ? 'lỗi' : (v.stuck ? 'kẹt' : 'ok'), why: v ? clip(v.why || '', 200) : clip(vErr, 200), model: this._stuckModel || '' }].slice(-30);   // lịch sử kiểm tra (xem ở trang Kiểm tra)
    if (!v && this.h.onDebug) this.h.onDebug('stuck-detect', suspect ? '🔎 Hỏi model tự kiểm tra → KHÔNG có kết quả' : '🔎 Kiểm tra định kỳ → KHÔNG có kết quả', 'Lý do: ' + vErr + ' — bỏ qua lần này', 'Model kiểm tra: ' + (this._stuckModel || '?'));
    if (!v || !v.stuck) { S.skip = Math.min(every, 8); S.hits = 0; if (v && this.h.onDebug) this.h.onDebug('stuck-detect', suspect ? '🔎 Hỏi model tự kiểm tra → KHÔNG kẹt' : '🔎 Kiểm tra định kỳ → KHÔNG kẹt', 'Model trả về: KHÔNG kẹt (ket_qua=false) — vẫn đang tiến, bỏ qua', 'Giải thích của model: ' + (v.why || '(model không nêu lý do)')); return; }
    // ĐANG kẹt/sai hướng → chèn MỘT tin như người dùng gửi (model coi là góp ý của người dùng). KHÔNG BAO GIỜ tự dừng.
    S.hits = (S.hits || 0) + 1;   // leo thang: kẹt thật càng nhiều lần, nhắc càng mạnh (vẫn không dừng)
    const viL = (this.settings.promptLang || 'vi') === 'vi';
    const esc = S.hits >= 3 ? (viL
      ? ` Đây là lần kẹt thứ ${S.hits} — cách tiếp cận hiện tại RÕ RÀNG không hiệu quả. BỎ HẲN nó: dùng CÔNG CỤ KHÁC hoặc hướng KHÁC; nếu cần thông tin/quyết định chỉ người dùng có, hãy HỎI người dùng (ask_user) thay vì thử lại kiểu cũ.`
      : ` This is stuck #${S.hits} — the current approach is CLEARLY not working. DROP it entirely: use a DIFFERENT tool or a DIFFERENT direction; if you need info/a decision only the user has, ASK the user (ask_user) instead of retrying the same way.`) : '';
    chat.messages.push({ role: 'user', auto: true, ts: Date.now(), content: [{ type: 'text', text: (viL
      ? `⚠ Có vẻ bạn đang LẶP LẠI thông tin/thao tác đã biết, hoặc đi SAI hướng tới mục tiêu. ${v.why || ''} Hãy XEM LẠI và CHỈNH hướng đi — làm một bước thật sự đưa nhiệm vụ tiến lên, đừng lặp lại thứ đã có.${esc}`
      : `⚠ It looks like you are REPEATING information/actions you already know, or going the WRONG way toward the goal. ${v.why || ''} Please REVIEW and ADJUST course — take one real step that moves the task forward, don't repeat what you already have.${esc}`).replace(/\s+/g, ' ').trim() }] });
    S.skip = Math.min(every, 8);   // nghỉ vài lượt tránh hỏi liên tục (định kỳ sẽ tự tới sau ~N lượt)
    if (this.h.onChange) this.h.onChange();
    if (this.h.onDebug) this.h.onDebug('stuck', '⚠ Hỏi model tự kiểm tra → CÓ KẸT/sai hướng', 'Model trả về: CÓ kẹt (ket_qua=true) — đã chèn nhắc như người dùng để chỉnh hướng', 'Giải thích của model: ' + (v.why || '(model không nêu lý do)'));
  }

  /** Model báo không nhận ảnh → đọc chữ (OCR) trong các ảnh của tin người dùng gần nhất và ghi thêm vào tin đó (một lần). */
  async ocrFallback() {
    if (typeof ocrImage !== 'function') return;
    const ms = this.chat.messages;
    for (let k = ms.length - 1; k >= 0; k--) {
      const m = ms[k];
      if (m.role !== 'user' || m.auto || !Array.isArray(m.content) || m.content.some(b => b.type === 'tool_result')) continue;
      const tb = m.content.find(b => b.type === 'text');
      if (!tb || !m.content.some(b => b.type === 'image') || /\[Chữ OCR từ ảnh/.test(tb.text)) return;
      const paths = [...tb.text.matchAll(/\[Ảnh đã lưu: ([^\]]+)\]/g)].map(x => x[1]);
      const out = [];
      for (const p of paths) { let t = ''; try { t = ((await ocrImage(p)) || '').trim(); } catch (e) {} out.push(`[Chữ OCR từ ảnh ${p.split('/').pop()}]:\n${t || '(không đọc được chữ)'}`); }
      if (out.length) { tb.text += '\n' + out.join('\n'); if (this.h.onChange) this.h.onChange(); }
      return;
    }
  }

  async start() { try { return await this._start(); } finally { API_USE.release(this.ctl); } }
  async _start() {
    const chat = this.chat, cfg = apiCfg(this.settings);
    cfg.reasoning = chat.reasoning || this.settings.reasoningLevel || 'auto';   // mức suy luận của phiên
    cfg.stripImages = modelBlind(chat);   // model đã từng báo không nhận ảnh → bỏ ảnh ngay từ đầu (khỏi 500 & khỏi bịa)
    if (cfg.stripImages) {   // bản 232: OCR chạy TRONG lượt (sau khi tin của người dùng đã hiện lên khung chat) — không chặn bong bóng như bản cũ
      if (this.h.onRetry) this.h.onRetry('Model không xem được ảnh — đang OCR đọc chữ trong ảnh…');
      try { await this.ocrFallback(); } catch (e) {}
      if (this.h.onRetry) this.h.onRetry(null);
    }
    if (cfg.groupEmpty) throw new Error(`Nhóm API ${cfg.groupName || ''} không còn API nào bật — vào Cài đặt › Nhóm API để bật lại.`);
    if (cfg.wire === 'none') throw new Error('Chưa có mô hình nào. Vào Cài đặt › Mô hình AI › “Thêm mô hình”.');
    if (!cfg.group && cfg.wire === 'anthropic' && !cfg.key) throw new Error('Chưa có API key. Vào Cài đặt › Mô hình để nhập key Anthropic.');
    if (!cfg.group && cfg.wire === 'openai' && !cfg.base) throw new Error('Chưa có Base URL cho provider tuỳ chỉnh (Cài đặt › Mô hình).');
    if (!cfg.group && cfg.wire === 'openai' && !cfg.key && !['ollama', 'custom'].includes(cfg.provider)) throw new Error(`Chưa có API key cho ${PROVIDERS[cfg.provider].label}.`);
    // không giới hạn: chạy tới khi mô hình tự xong hoặc người dùng bấm Dừng
    const maxSteps = this._maxSteps || (this.settings.unlimitedSteps ? Infinity : (+this.settings.maxSteps || 60));   // sub-agent có thể đặt giới hạn bước riêng (nhỏ hơn)
    let nCtx = await contextTokens(cfg, this.settings);
    chat.ctxScale = 1;   // ĐẶT LẠI mỗi lượt: hệ số chỉ học trong lượt này (bản cũ lưu vĩnh viễn và tụt dần tới 0,05 → nén ở 40–50k dù giới hạn 100k)
    // tự kiểm tra "đã xong thật chưa" trước khi dừng — số lần tối đa theo cài đặt
    let didWork = false, verifyCount = 0;
    const maxVerify = SETTINGS.verifyAlways === false ? 0 : Math.max(1, Math.min(+SETTINGS.verifyRounds || 1, 5));
    this.callSigs = new Map();     // đếm số lần gọi TRÙNG một lệnh (phát hiện model lặp lệnh qua nhiều lượt)
    this._stuck = { readStreak: 0, dupStreak: 0, hashes: [], goals: [], tier: 0, sinceReflect: 0, skip: 0 };   // trạng thái chống kẹt (cũ)
    this._stuckL = { readStreak: 0, dupStreak: 0, hashes: [], goals: [], skip: 0 };   // trạng thái cơ chế mới (hỏi model) — riêng
    chat._stuckNote = '';
    this._recallIds = ''; this._recallFold = -1;
    this.buildRecall(true);                 // RAG: tự kéo các tin cũ (đã nén) liên quan tới yêu cầu mới
    this.buildMemory();                     // Trí nhớ xuyên phiên: nạp sở thích + bài học/lỗi liên quan việc hiện tại
    this.buildLedgerNote();                 // nối lại: nạp tóm tắt hành động cũ từ ledger (nếu đang tiếp tục một kế hoạch)
    for (let step = 0; step < maxSteps; step++) {
      if (this.stopped) return;
      await this.maybeCompact(cfg, nCtx, systemPrompt(chat, this.settings).length);   // nén (tóm tắt) lịch sử cũ nếu quá dài
      if (this.stopped) return;
      if (step > 0) this.buildRecall();   // nhớ lại cả TRONG lượt: sau mỗi lần nén và theo việc agent đang làm
      const fn = callModel;
      let res, overflowTries = 0, transientTries = 0, offlineWaits = 0;
      if (this.h.onCallStart) try { this.h.onCallStart(Date.now()); } catch (x) {}
      for (;;) {
        // ngân sách ký tự ≈ (ngữ cảnh − phần trả lời − system/tools) × ~2.6 ký tự/token × hệ số học được
        const sys = systemPrompt(chat, this.settings);

        // trừ luôn độ dài system prompt (nó cũng chiếm ngữ cảnh) để model ngữ cảnh nhỏ vẫn vừa
        const _cl = compactLimit(cfg, nCtx, SETTINGS, chat); let fullBudget = Math.max(_cl.floor, _cl.chars - sys.length);   // cùng ngưỡng với maybeCompact
        // Giới hạn token prompt do người dùng đặt (nếu có): ép prompt không vượt mức này
        const hasLimit = +SETTINGS.promptLimit > 0;

        // Mặc định KHÔNG cắt gọt trước: gửi đủ lịch sử, chỉ cắt khi máy chủ báo tràn rồi gửi lại (giống proxy/SI-OS).
        // Bật "Cắt gọt trước khi gửi" hoặc đặt giới hạn token → cắt/giữ dưới mức ngay từ lần đầu.
        const budget = (SETTINGS.preTrim === true || hasLimit || overflowTries > 0) ? fullBudget : Infinity;
        const _trim = [];
        const ctx = buildContext(chat.messages, budget, { keep: (+SETTINGS.compactKeep > 0) ? +SETTINGS.compactKeep : 100, cap: Math.max(3, +SETTINGS.compactChunk || 10), log: _trim });
        // ghi vào Kiểm tra các bước cắt khi gửi (chỉ khi khác lần trước, không ghi trùng mỗi bước)
        const _tk = _trim.filter(t => !/^Không gửi \d+ tin cũ ngoài/.test(t)).map(t => t.replace(/ → ~[\d.]+k token$/, '')).join('|');
        if (_tk && _tk !== this._trimKey && this.h.onDebug) this.h.onDebug('compact', `✂ Prompt vẫn đầy khi gửi — đã: ${_trim[_trim.length - 1].replace(/ → .*$/, '')}`, _trim.join('\n'), '');
        this._trimKey = _tk;
        if (!this.verifying) {   // theo dõi cỡ prompt → phát hiện tụt sâu (mất ngữ cảnh); BÁO độc lập, kể cả khi không tạo kế hoạch
          const _pc = sys.length + ctx.reduce((a, m) => a + msgChars(m.content) + 20, 0);   // không đếm base64 ảnh (trước đây ảnh làm "đỉnh" ảo → báo tụt oan)
          this._promptPeak = Math.max(this._promptPeak || 0, _pc); this._promptLast = _pc;
          if (this._ctxDropped() && !this._dropNotified && this._asMode() !== 'off') {
            this._dropNotified = true;
            const pct = Math.round(100 - _pc / this._promptPeak * 100);
            if (this.h.notify) this.h.notify(`⚠ Ngữ cảnh prompt vừa tụt ~${pct}% — có thể mất lịch sử (app vẫn giữ lượt hiện tại & đã nén phần cũ).`);
            if (this.h.onDebug) this.h.onDebug('ctxdrop', `⚠ Ngữ cảnh tụt sâu ~${pct}%`, `prompt ~${Math.round(_pc / 2.6 / 1000)}k token (đỉnh ~${Math.round(this._promptPeak / 2.6 / 1000)}k)`, '');
          } else if (_pc > this._promptPeak * 0.7) { this._dropNotified = false; }   // hồi phục → cho phép báo lại ở đợt sau
        }
        // ghi prompt để xem trong Kiểm tra — CHỈ ở lần thử đầu của bước này; thử lại (mất mạng/tràn ngữ cảnh) KHÔNG ghi trùng,
        // tránh Kiểm tra đầy prompt giống nhau khi kết nối chập chờn (chat chỉ đang "thử lại", chưa có nội dung).
        if (!this.verifying && this.h.onPrompt && overflowTries === 0 && transientTries === 0) try { this.h.onPrompt(sys, ctx, cfg); } catch (e) {}
        let throttle = 0;
        try {
          res = await fn(cfg, sys, ctx, allTools(this.settings), blocks => {
            if (this.verifying) return;   // lượt tự-kiểm-tra chạy ngầm, không hiện stream để tránh nhấp nháy
            const t = Date.now(); if (t - throttle < 50) return; throttle = t; this.h.onStream(blocks);
          }, this.ctl);
          if (this.h.onRetry) this.h.onRetry(null);
          break;
        } catch (e) {
          this.h.onStream(null);
          if (e.aborted && e.partial && e.partial.length) {   // giữ phần đã viết khi người dùng bấm dừng
            chat.messages.push({ role: 'assistant', content: e.partial.map(b => ({ type: 'text', text: b.text + ' …' })), model: cfg.model, ts: Date.now(), stopped: true });
            this.h.onChange();
          }
          if (e.aborted || this.stopped) throw e;
          const ov = contextOverflow(e);
          if (ov && overflowTries < 4) {        // tràn ngữ cảnh → học giới hạn thật, lược thêm lịch sử rồi gửi lại
            overflowTries++;
            if (ov.ctx) { nCtx = ov.ctx; }   // chỉ học TRONG lượt này — không ghi cache (openrouter/free đổi model mỗi lần gọi; 1 lần tràn không được bóp nhỏ mọi lượt sau)
            const sent = ctx.reduce((a, m) => a + msgChars(m.content) + 20, 0);
            chat.ctxScale = ov.prompt && ov.ctx ? Math.min(chat.ctxScale * 0.9, chat.ctxScale * (ov.ctx * 0.75) / ov.prompt * (budget / Math.max(sent, 1))) : chat.ctxScale * 0.6;
            chat.ctxScale = Math.max(0.3, chat.ctxScale);
            if (this.h.onRetry) this.h.onRetry(`Lịch sử vượt ngữ cảnh ${ov.ctx || nCtx} token — đang nén bớt rồi gửi lại…`);
            // NÉN (tóm tắt) phần cũ theo ngữ cảnh thật vừa học được → giữ TRÍ NHỚ (summary + ghi chú "BỘ NHỚ" để model biết history_search), thay vì cắt trụi rồi quên.
            try { await this.maybeCompact(cfg, nCtx, systemPrompt(chat, this.settings).length, true); } catch (e) {}   // kiểu nén mới: tràn → nén đầy đủ ngay rồi gửi lại
            continue;
          }
          if (imageUnsupported(e) && !cfg.stripImages) {   // model không xem được ảnh → tự BỎ ảnh (thay bằng ghi chú) rồi gửi lại; nhớ cho cả phiên
            cfg.stripImages = true; chat._noImg = true; chat._noImgModel = cfg.model; if (this.h.onChange) this.h.onChange();
            if (this.h.onRetry) this.h.onRetry('Model không xem được ảnh — đang OCR đọc chữ trong ảnh rồi gửi lại…');
            try { await this.ocrFallback(); } catch (x) {}   // bản 232: tự OCR ảnh của tin người dùng gần nhất (thay công tắc "luôn OCR")
            continue;
          }
          if (transientError(e) && !e.status && typeof navigator !== 'undefined' && navigator.onLine === false && offlineWaits < 3) {
            // bản 232 · nâng cấp: MẤT MẠNG hẳn → chờ có mạng lại (tối đa 10 phút) rồi gửi tiếp, KHÔNG tính vào số lần thử
            offlineWaits++;
            if (this.h.onRetry) this.h.onRetry('Mất mạng — đang chờ có mạng lại để gửi tiếp…');
            await new Promise(res => {
              const t0 = Date.now();
              const done = () => { clearInterval(iv); try { window.removeEventListener('online', done); } catch (x) {} res(); };
              const iv = setInterval(() => { if (this.stopped || navigator.onLine !== false || Date.now() - t0 > 600000) done(); }, 1000);
              try { window.addEventListener('online', done); } catch (x) {}
            });
            if (this.stopped) throw Object.assign(new Error('Đã dừng'), { aborted: true });
            continue;
          }
          if (transientError(e) && transientTries < ((e.stall || cfg.group) ? 2 : 6)) {   // 429 / 5xx / mất mạng → chờ rồi thử lại (bản 232: 6 lần, chờ tối đa 60s, có độ lệch ngẫu nhiên)
            transientTries++;
            const wait = Math.round(Math.min(60, 2 ** transientTries) * (0.85 + Math.random() * 0.3) * 1000);
            if (this.h.onRetry) this.h.onRetry(`${e.stall ? 'API không phản hồi' : e.status === 429 ? 'Bị giới hạn tốc độ' : e.status ? 'Máy chủ lỗi ' + e.status : 'Mất kết nối'} — thử lại sau ${Math.round(wait / 1000)}s (${transientTries}/${(e.stall || cfg.group) ? 2 : 6})…`);
            await new Promise(r => setTimeout(r, wait));
            if (this.stopped) throw Object.assign(new Error('Đã dừng'), { aborted: true });
            continue;
          }
          if (ov) throw Object.assign(new Error(`Hội thoại vượt ngữ cảnh của máy chủ (${ov.ctx || nCtx} token) kể cả sau khi lược. Hãy bắt đầu đoạn chat mới hoặc tăng ngữ cảnh máy chủ.`), { status: 400 });
          throw e;
        }
      }
      this.h.onStream(null);
      const blocks = res.blocks.length ? res.blocks : [{ type: 'text', text: '(không có phản hồi)' }];
      const calls = blocks.filter(b => b.type === 'tool_use');
      const amVerifying = this.verifying; this.verifying = false;
      // lượt tự-kiểm-tra mà model xác nhận đã xong (không gọi công cụ) → ẩn tin này để đoạn chat gọn như cũ
      const hideMsg = amVerifying && !calls.length;
      chat.messages.push({ role: 'assistant', content: blocks, model: (res && res.model) || cfg.model, ts: Date.now(), ...(hideMsg ? { hidden: true } : {}), ...(res && res.reasoning ? { reasoning: clip(String(res.reasoning), REASON_MAX), reasoningMs: +res.reasoningMs || 0 } : {}) });
      chat.usage = chat.usage || {}; for (const [k, v] of Object.entries(res.usage || {})) if (typeof v === 'number') chat.usage[k] = (chat.usage[k] || 0) + v;
      this.h.onChange();
      if (!calls.length) {
        // trước khi dừng: nếu đã làm việc thật, hỏi lại chính mình "đã xong thật chưa" (tối đa maxVerify lần); chưa thì làm tiếp
        if (didWork && verifyCount < maxVerify && !this.stopped) {
          verifyCount++; this.verifying = true;
          const plan = chat.plan && chat.plan.steps ? chat.plan.steps.filter(s => !s.done).length : 0;
          const viV = (this.settings.promptLang || 'vi') === 'vi';
          chat.messages.push({ role: 'user', hidden: true, ts: Date.now(), content: [{ type: 'text', text: viV
            ? `[Tự kiểm tra] (1) Nhiệm vụ đã THỰC SỰ hoàn thành đầy đủ chưa?${plan ? ` (Kế hoạch còn ${plan} bước chưa đánh dấu xong.)` : ''} (2) Kết quả có ĐÚNG không — soát lại số liệu, đường dẫn, và CHẠY THỬ code nếu có. Nếu CHƯA xong hoặc phát hiện sai, hãy SỬA/LÀM TIẾP ngay (gọi công cụ) cho tới khi đúng và xong — đừng dừng giữa chừng. Nếu đã xong và đã kiểm đúng, trả lời xác nhận ngắn gọn, không gọi công cụ.`
            : `[Tự kiểm tra] (1) Is the task TRULY fully complete?${plan ? ` (Plan has ${plan} step(s) not marked done.)` : ''} (2) Is the result CORRECT — re-check numbers, paths, and RUN the code if any. If NOT done or you find a mistake, FIX/CONTINUE now (call tools) until it is correct and done — don't stop midway. If done and verified correct, reply with a short confirmation, no tool call.` }] });
          this.h.onChange();
          continue;
        }
        return;
      }
      didWork = true;
      // phát hiện model lặp lại Y HỆT một lệnh qua nhiều lượt (vd cứ đọc đi đọc lại cùng file thay vì tiến tới)
      for (const c of calls) {
        const { reason, ...rest } = c.input || {};         // 'reason' chỉ để hiển thị, không tính vào chữ ký lặp
        const sig = c.name + ':' + JSON.stringify(rest);
        const n = (this.callSigs.get(sig) || 0) + 1; this.callSigs.set(sig, n); c._repeat = n;
        // KHÔNG tự dừng dù lặp nhiều lần — chỉ đếm để nhắc model (xem [LẶP LẠI] gắn vào kết quả bên dưới).
      }
      // Chạy tool theo ĐÚNG THỨ TỰ model gọi (giữ phụ thuộc đọc-sau-ghi), nhưng gom các tool CHỈ-ĐỌC an toàn
      // LIÊN TIẾP (đọc file/web/trí nhớ/lịch sử) thành một batch chạy SONG SONG cho nhanh. Tool ghi/duyệt/trình duyệt
      // vẫn tuần tự để tránh tranh chấp & hộp duyệt chồng nhau.
      const results = new Array(calls.length);
      for (let i = 0; i < calls.length;) {
        const par = c => PARALLEL_SAFE.has(c.name) || (c.name === 'spawn_agent' && !(c.input && c.input.background));   // nhiều agent con trong một lượt → chạy song song
        if (par(calls[i])) {
          let j = i; const batch = [];
          while (j < calls.length && par(calls[j])) { batch.push(j); j++; }
          if (batch.length > 1) await Promise.all(batch.map(async k => { results[k] = await this.runTool(calls[k]); }));
          else results[batch[0]] = await this.runTool(calls[batch[0]]);
          i = j;
        } else { results[i] = await this.runTool(calls[i]); i++; }
      }
      chat.messages.push({ role: 'user', content: results, ts: Date.now() });   // lưu kết quả TRƯỚC để cơ chế mới chèn tin nhắc đúng thứ tự
      // TỰ GHI NHỚ LỖI (xuyên phiên): lệnh thực thi/ghi file thất bại → lưu bài học để phiên sau không lặp (khử trùng trong memSave).
      if (this.settings.memoryOff !== true) for (let k = 0; k < calls.length; k++) {
        const r = results[k], c = calls[k];
        if (r && r.is_error && /^(bash|android_shell|write_file|edit_file|run_js|save_self_patch|browser_eval)$/.test(c.name)) {
          const what = c.name + (c.input && c.input.command ? (': ' + clip(String(c.input.command), 120)) : (c.input && c.input.path ? (' ' + c.input.path) : ''));
          this.memSave('error', `Lỗi khi ${what} → ${clip(textOf(r.content), 160)}`, [c.name], true);
        }
      }
      // bản 232: thông báo chờ sẵn (lệnh chạy nền vừa xong, việc hẹn giờ tới lúc agent đang bận) → chèn như tin tự động
      if (chat._inbox && chat._inbox.length) {
        const t = chat._inbox.splice(0).join('\n\n');
        chat.messages.push({ role: 'user', auto: true, ts: Date.now(), content: [{ type: 'text', text: t }] });
        if (this.h.onChange) this.h.onChange();
      }
      // CHỐNG KẸT: chọn cơ chế trong Cài đặt — 'heuristic' (cũ: phát hiện + leo thang) hoặc 'llm' (mới: hỏi model tự kiểm tra).
      const aText = blocks.filter(b => b.type === 'text').map(b => b.text).join(' ');
      try {
        const m = this._asMode();
        if (m === 'heuristic' || m === 'both') await this.antiStuck(calls, results, aText);
        if (m === 'llm' || m === 'both') await this.antiStuckLLM(calls, results, aText);
      } catch (e) {
        if (e && e.looped) {
          // Học từ sai lầm: ghi nhớ xuyên phiên về tình huống kẹt để lần sau tránh lặp cách tiếp cận này.
          if (this.settings.memoryOff !== true) try { this.memSave('error', 'Bị kẹt/lặp khi: ' + clip(aText || (calls[0] && calls[0].name) || '', 140) + ' — cách tiếp cận này không tiến tới kết quả, cần đổi hướng.', ['stuck', calls[0] && calls[0].name].filter(Boolean), true); } catch (_) {}
          throw e;
        }
      }
      this.h.onChange();
      if (this.stopped) return;
    }
    throw new Error(`Đã chạy ${maxSteps} bước liên tục — dừng lại để bạn kiểm tra. Nhắn "tiếp tục" để chạy tiếp, hoặc bật “Không giới hạn số bước” trong Cài đặt › Nâng cao.`);
  }

  manageTool(kind, input) {
    const s = this.settings; s.customTools = Array.isArray(s.customTools) ? s.customTools : [];
    if (kind === 'remove_tool') {
      const n = String(input.name || '').trim().toLowerCase();
      const before = s.customTools.length;
      s.customTools = s.customTools.filter(t => t.name !== n);
      if (s.customTools.length === before) return { text: `Không có công cụ tự tạo tên "${n}".`, isError: true };
      if (this.h.saveSettings) this.h.saveSettings();
      return { text: `Đã xoá công cụ "${n}".` };
    }
    const name = String(input.name || '').trim().toLowerCase();
    if (!TOOL_NAME_RE.test(name)) return { text: 'Tên công cụ không hợp lệ: chữ thường/số/gạch dưới, 2–40 ký tự, bắt đầu bằng chữ.', isError: true };
    if (BUILTIN_NAMES.has(name)) return { text: `"${name}" trùng công cụ có sẵn — chọn tên khác.`, isError: true };
    const script = String(input.script || '').trim();
    if (!script) return { text: 'Thiếu script cho công cụ.', isError: true };
    const params = (Array.isArray(input.params) ? input.params : [])
      .filter(p => p && p.name && /^[A-Za-z_][A-Za-z0-9_]{0,40}$/.test(String(p.name)))
      .map(p => ({ name: String(p.name), type: ['string', 'number', 'boolean'].includes(p.type) ? p.type : 'string', required: !!p.required, description: String(p.description || '') }));
    const ct = { name, description: String(input.description || name).slice(0, 300), params, script, timeout: Math.min(600, +input.timeout || 120) };
    s.customTools = s.customTools.filter(t => t.name !== name); s.customTools.push(ct);
    if (this.h.saveSettings) this.h.saveSettings();
    const ex = params.length ? ` Tham số: ${params.map(p => p.name + (p.required ? '*' : '')).join(', ')}.` : '';
    return { text: `Đã tạo công cụ "${name}".${ex} Từ giờ gọi trực tiếp ${name}{…}.` };
  }

  /** Tạo/sửa công cụ tự tạo rồi TỰ KIỂM THỬ: kiểm tra cú pháp script, và nhắc model chạy thử thật. */
  async defineAndTest(call, input) {
    this.h.onToolStart(call.id);
    const done = (text, isError) => {
      this.chat.views = this.chat.views || {};
      this.chat.views[call.id] = { isError: !!isError, text: clip(text, 400) };
      this.h.onToolEnd(call.id, {});
      return { type: 'tool_result', tool_use_id: call.id, content: text, is_error: !!isError };
    };
    let saved;
    try { saved = this.manageTool('define_tool', input); }
    catch (e) { return done('Lỗi: ' + (e && e.message || e), true); }
    if (saved.isError) return done(saved.text, true);     // tên/script không hợp lệ → dừng ngay
    const name = String(input.name || '').trim().toLowerCase();
    const ct = (this.settings.customTools || []).find(t => t.name === name);
    // 1) kiểm tra cú pháp script (không chạy thật, chỉ sh -n)
    let syntax = '';
    try {
      const chk = await Linux.run('printf %s "$1" > "$HOME/.octo_tooltest.sh" && sh -n "$HOME/.octo_tooltest.sh"',
        [ct ? ct.script : ''], { owner: this.chat.id, timeoutSec: 25 });
      if (chk.exitCode) {
        // công cụ hỏng cú pháp → KHÔNG giữ lại, buộc model sửa rồi tạo lại
        this.settings.customTools = (this.settings.customTools || []).filter(t => t.name !== name);
        if (this.h.saveSettings) this.h.saveSettings();
        return done(`⚠ KIỂM THỬ CÚ PHÁP THẤT BẠI (chưa lưu công cụ "${name}"):\n${(chk.stderr || 'script có lỗi cú pháp').trim()}\nHãy sửa script rồi gọi define_tool lại.`, true);
      }
      syntax = '✓ Cú pháp script hợp lệ.';
    } catch (e) {
      syntax = '(Chưa kiểm tra được cú pháp — Linux có thể chưa cài. Hãy chạy thử công cụ để chắc chắn.)';
    }
    // 2) buộc model chạy thử thật (lỗi lúc chạy — vd mạng/thiếu lệnh — chỉ lộ khi chạy)
    const ex = ct && ct.params && ct.params.length
      ? ` Gọi ${name} với tham số mẫu, ví dụ: ${name}{${ct.params.map(p => `"${p.name}":"…"`).join(', ')}}.`
      : ` Gọi ${name}{} một lần.`;
    return done(`${saved.text}\n${syntax}\n\nBẮT BUỘC: hãy CHẠY THỬ công cụ NGAY bây giờ để kiểm tra nó thật sự hoạt động.${ex} Nếu kết quả báo lỗi hoặc sai, hãy sửa (define_tool lại) rồi thử lại cho tới khi chạy đúng mới coi là xong.`, false);
  }

  /** Công cụ "tức thì" (lưu settings/chat, không chạy tiến trình): luôn báo bắt đầu→xong và bắt lỗi để không bị treo. */
  instant(call, produce) {
    this.h.onToolStart(call.id);
    let r;
    try { r = produce() || { text: 'Xong.' }; }
    catch (e) { r = { text: 'Lỗi: ' + (e && e.message || e), isError: true }; }
    this.chat.views = this.chat.views || {};
    this.chat.views[call.id] = { isError: !!r.isError, text: clip(r.text, 400) };
    this.h.onToolEnd(call.id, {});
    return { type: 'tool_result', tool_use_id: call.id, content: r.text, is_error: !!r.isError };
  }

  /** Kết quả công cụ quá dài → lưu ra file artifacts, chỉ gửi model phần đầu + đường dẫn (đỡ nhồi/nén ngữ cảnh). */
  async offloadBig(call, res) {
    const BIG = 8000;
    if (this.settings.offloadBig === false || /^history_/.test(call.name)) return res;   // đọc lại tin cũ: giữ nguyên trong ngữ cảnh
    if (!res || res.is_error || typeof res.content !== 'string' || res.content.length <= BIG) return res;
    try {
      const path = `${Linux.home || '/root'}/.octopus/artifacts/${call.name}-${Date.now().toString(36)}.txt`;
      const w = await Linux.run('mkdir -p -- "$(dirname -- "$1")" && base64 -d > "$1"', [path], { owner: this.chat.id, timeoutSec: 30, stdin: b64encode(res.content) });
      if (w.exitCode) return res;   // không lưu được → giữ nguyên (buildContext sẽ tự cắt)
      if (this.h.onDebug) this.h.onDebug('offload', `Đã lưu kết quả ${res.content.length} ký tự ra file`, path, res.content.slice(0, 6000));
      res.content = `${res.content.slice(0, 2000)}\n…\n[Kết quả dài ${res.content.length} ký tự đã được lưu ra file: ${path}\nDùng read_file "${path}" để đọc đầy đủ phần còn lại nếu cần.]`;
    } catch (e) {}
    return res;
  }

  async runTool(call) {
    const started = Date.now();
    let res;
    try { res = await this._runTool(call); }
    catch (e) {
      try { this.h.onToolEnd(call.id, {}); } catch (_) {}
      res = { type: 'tool_result', tool_use_id: call.id, content: 'Lỗi: ' + (e && e.message || e), is_error: true };
    }
    res = await this.offloadBig(call, res);
    // cảnh báo sớm khi bắt đầu lặp cùng một lệnh (3–5 lần) — nhắc model dùng kết quả đã có, đừng lặp
    if (call._repeat >= 3 && res && typeof res.content === 'string' && !res.content.includes('[LẶP LẠI]'))
      res.content += `\n\n[LẶP LẠI] Bạn đã chạy lệnh này y hệt ${call._repeat} lần và kết quả không đổi. DỪNG lặp lại — hãy sang bước khác: dùng kết quả đã có để GHI/SỬA dữ liệu hoặc xác nhận đã hoàn thành.`;
    try {
      if (this.h.audit) this.h.audit({
        t: new Date().toISOString(), chat: this.chat.id, tool: call.name,
        args: clip(JSON.stringify(call.input || {}).replace(/\s+/g, ' '), 400),
        ok: !res.is_error, ms: Date.now() - started,
        out: clip(String(res && res.content || '').replace(/\s+/g, ' '), 400),
      });
    } catch (e) {}
    return res;
  }

  async _runTool(call) {
    const chat = this.chat, tool = TOOL[call.name] || allTools(this.settings).find(t => t.name === call.name);
    const fail = text => ({ type: 'tool_result', tool_use_id: call.id, content: text, is_error: true });
    if (this.stopped) return fail('Người dùng đã dừng.');
    if (!tool) return fail(`Không có công cụ "${call.name}".`);
    // Canh ở LỚP THỰC THI: điều khiển điện thoại phải do người dùng bật trong Cài đặt (không chỉ ẩn tool)
    if (SCREEN_A11Y_TOOLS.has(tool.name) && !this.settings.a11yControl) return fail('Điều khiển điện thoại bằng Trợ năng đang TẮT. Người dùng cần bật trong Cài đặt → Điều khiển điện thoại.');
    if (SCREEN_CAP_TOOLS.has(tool.name) && !(this.settings.screenCap && this.settings.a11yControl)) return fail('Chụp màn hình đang TẮT (là tính năng phụ trợ của Điều khiển bằng Trợ năng). Người dùng cần bật cả hai trong Cài đặt → Điều khiển điện thoại.');
    chat.allow = chat.allow || {};
    const input = call.input || {};
    // xoá công cụ (cần lưu settings)
    if (tool.name === 'remove_tool')
      return this.instant(call, () => this.manageTool(tool.name, input));
    // tự tạo/sửa công cụ → lưu rồi TỰ KIỂM THỬ (cú pháp) trước khi báo xong
    if (tool.name === 'define_tool')
      return this.defineAndTest(call, input);
    // bộ nhớ hội thoại: tìm / đọc lại tin cũ
    if (tool.name === 'history_search' || tool.name === 'history_read')
      return this.instant(call, () => {
        const others = () => { try { return (this.h.chatList ? this.h.chatList() : []).filter(x => x.id !== chat.id).slice(0, 100); } catch (e) { return []; } };
        const load = id => { try { return this.h.loadChat ? this.h.loadChat(id) : null; } catch (e) { return null; } };
        if (tool.name === 'history_search') {
          const q = String(input.query || '').trim(); if (!q) return { text: 'Cần query (từ khoá).', isError: true };
          const chats = [{ id: chat.id, title: chat.title, chat }];
          if (input.scope === 'all') for (const x of others()) { const c = load(x.id); if (c && c.messages) chats.push({ id: x.id, title: x.title, chat: c }); }
          return History.search(chats, q, input.limit, { role: input.role, errors: input.errors_only === true, from: input.from, to: input.to });
        }
        let c = chat;
        if (input.chat && input.chat !== chat.id) { c = load(String(input.chat)); if (!c) return { text: `Không tìm thấy đoạn chat ${input.chat}.`, isError: true }; }
        return History.read(c, input.from, input.count, input.grep);
      });
    // trí nhớ xuyên phiên: ghi / tìm / quên
    if (tool.name === 'memory_save' || tool.name === 'memory_search' || tool.name === 'memory_forget')
      return this.instant(call, () => {
        if (tool.name === 'memory_save') {
          const e = this.memSave(input.kind, input.text, input.tags, false);
          return { text: e ? `Đã ghi nhớ (${e.kind}): ${clip(e.text, 120)}` : 'Bỏ qua: nội dung trống hoặc đã có ghi nhớ tương tự.' };
        }
        if (tool.name === 'memory_search') {
          const r = this.memSearch(String(input.query || ''), +input.limit || 8);
          return { text: r.length ? r.map(e => `${e.id} [${e.kind}] ${e.text}${e.tags && e.tags.length ? ' (' + e.tags.join(', ') + ')' : ''}`).join('\n') : 'Không có ghi nhớ nào khớp.' };
        }
        const list = this.mem(); const id = String(input.id || '').trim(); let n = 0;
        if (id) { const i = list.findIndex(e => e.id === id); if (i >= 0) { list.splice(i, 1); n = 1; } }
        else if (input.query) { const q = normTxt(String(input.query)); for (let i = list.length - 1; i >= 0; i--) if (normTxt(list[i].text).includes(q)) { list.splice(i, 1); n++; } }
        if (n && this.h.saveSettings) this.h.saveSettings();
        return { text: n ? `Đã quên ${n} ghi nhớ.` : 'Không tìm thấy ghi nhớ để quên.' };
      });
    // TỰ SỬA MÃ NGUỒN APP (bản sao ghi được trong filesDir/ui)
    if (tool.name === 'app_src_list' || tool.name === 'app_src_read' || tool.name === 'app_src_edit' || tool.name === 'app_src_write' || tool.name === 'app_src_delete' || tool.name === 'app_reload' || tool.name === 'app_reset_source')
      return this.instant(call, () => {
        // Canh ở LỚP THỰC THI: quyền tự-sửa phải do người dùng bật, không chỉ ẩn tool khỏi danh mục
        if (!this.settings.selfEdit) return { text: 'Quyền tự sửa mã nguồn app đang TẮT. Người dùng cần bật trong Cài đặt → "Tự sửa mã nguồn" trước. Không thể thao tác.', isError: true };
        try {
          if (tool.name === 'app_src_list') { const l = Host.uiList(); return { text: 'Tệp mã nguồn app:\n' + (l.length ? l.join('\n') : '(trống)') }; }
          if (tool.name === 'app_src_read') { const c = Host.uiRead(String(input.path || '')); return { text: c.split('\n').map((ln, k) => (k + 1) + '\t' + ln).join('\n'), view: { kind: 'code', path: input.path, body: c.slice(0, 6000) } }; }
          if (tool.name === 'app_src_edit') {
            const p = String(input.path || ''); const c = Host.uiRead(p);
            const oldS = String(input.old || ''), newS = String(input.new == null ? '' : input.new);
            if (!oldS) return { text: 'Thiếu "old".', isError: true };
            if (input.all) { if (!c.includes(oldS)) return { text: 'Không tìm thấy đoạn cần thay trong ' + p, isError: true }; Host.uiWrite(p, c.split(oldS).join(newS)); return { text: `Đã thay mọi chỗ trong ${p}. Nhớ gọi app_reload để áp dụng.` }; }
            const idx = c.indexOf(oldS); if (idx < 0) return { text: 'Không tìm thấy đoạn cần thay trong ' + p, isError: true };
            if (c.indexOf(oldS, idx + 1) >= 0) return { text: 'Đoạn "old" xuất hiện NHIỀU lần — thêm ngữ cảnh cho duy nhất, hoặc dùng all=true.', isError: true };
            Host.uiWrite(p, c.slice(0, idx) + newS + c.slice(idx + oldS.length));
            return { text: `Đã sửa ${p}. Nhớ gọi app_reload để áp dụng.` };
          }
          if (tool.name === 'app_src_write') { Host.uiWrite(String(input.path || ''), String(input.content == null ? '' : input.content)); return { text: `Đã ghi ${input.path}. Nhớ gọi app_reload để áp dụng.` }; }
          if (tool.name === 'app_src_delete') { Host.uiDelete(String(input.path || '')); return { text: `Đã xoá ${input.path}. Nhớ gọi app_reload.` }; }
          if (tool.name === 'app_reset_source') { Host.uiReset(); return { text: 'Đang khôi phục mã nguồn gốc và nạp lại app…' }; }
          Host.uiReload(); return { text: 'Đang nạp lại app để áp dụng thay đổi…' };   // app_reload
        } catch (e) { return { text: 'Lỗi thao tác mã nguồn: ' + (e && e.message || e), isError: true }; }
      });
    // KỸ NĂNG: lưu / nạp / xoá gói hướng dẫn dùng lại
    if (tool.name === 'save_skill' || tool.name === 'use_skill' || tool.name === 'remove_skill')
      return this.instant(call, () => {
        const s = this.settings; s.skills = Array.isArray(s.skills) ? s.skills : [];
        const nm = String(input.name || '').trim();
        if (tool.name === 'use_skill') {
          const sk = s.skills.find(x => x.name.toLowerCase() === nm.toLowerCase());
          return sk ? { text: `KỸ NĂNG "${sk.name}"${sk.when ? (' — ' + sk.when) : ''}:\n${sk.instructions}` } : { text: `Không có kỹ năng "${nm}". Danh mục: ${s.skills.map(x => x.name).join(', ') || '(trống)'}`, isError: true };
        }
        if (tool.name === 'remove_skill') {
          const before = s.skills.length; s.skills = s.skills.filter(x => x.name.toLowerCase() !== nm.toLowerCase());
          if (this.h.saveSettings) this.h.saveSettings();
          return { text: before > s.skills.length ? `Đã xoá kỹ năng "${nm}".` : `Không có kỹ năng "${nm}".`, isError: before === s.skills.length };
        }
        if (!nm) return { text: 'Thiếu tên kỹ năng.', isError: true };
        const instr = String(input.instructions || '').trim();
        if (!instr) return { text: 'Thiếu instructions (hướng dẫn) cho kỹ năng.', isError: true };
        s.skills = s.skills.filter(x => x.name.toLowerCase() !== nm.toLowerCase());
        s.skills.push({ id: 'sk' + Date.now().toString(36), name: nm.slice(0, 40), when: String(input.when || '').slice(0, 200), instructions: instr.slice(0, 4000) });
        if (this.h.saveSettings) this.h.saveSettings();
        return { text: `Đã lưu kỹ năng "${nm}". Lần sau gặp việc hợp, gọi use_skill("${nm}") để nạp hướng dẫn.` };
      });
    // AGENT CON: giao một việc phụ cho một AgentRun riêng (ngữ cảnh riêng, dùng chung Linux), trả kết quả gọn.
    if (tool.name === 'spawn_agent') {
      if ((this._depth || 0) >= 2) return this.instant(call, () => ({ text: 'Đang ở trong agent con sâu — không tạo thêm (tránh lồng vô hạn). Hãy tự làm việc này.', isError: true }));
      const task = String(input.task || '').trim();
      if (!task) return this.instant(call, () => ({ text: 'Thiếu "task" cho agent con.', isError: true }));
      if (input.background && !this._depth) {   // CHẠY NỀN: trả lời ngay, agent chính làm tiếp; xong tự báo như lệnh chạy nền
        const id = 'sa' + (++SUBS.n);
        const job = { id, chatId: chat.id, task, status: 'queued', queued: Date.now(), start: 0, end: 0, result: '' };
        SUBS.jobs.set(id, job);
        const busy = SUBS.active >= SUBS.max();
        job.promise = this._runChild(task, input.context, input.max_steps, job, call.id).then(out => {
          job.result = out; job.end = Date.now(); job.status = job.stopReq ? 'stopped' : /^Agent con dừng:/.test(out) ? 'failed' : 'done';
          job.note = this._subNote(job); job.child = null;
          try { if (SUBS.onChange) SUBS.onChange(job); } catch (e) {}
          try { if (!job.waiting && SUBS.onDone) SUBS.onDone(job); } catch (e) {}
        });
        try { if (SUBS.onChange) SUBS.onChange(job); } catch (e) {}
        return this.instant(call, () => ({ text: `Đã giao việc phụ #${id} chạy nền${busy ? ` (đang đủ ${SUBS.max()} việc phụ chạy, việc này xếp hàng chờ)` : ''}. Bạn làm tiếp việc khác; khi xong, kết quả tự báo vào hội thoại. Xem sớm: agent_result id="${id}" (wait=true để chờ).` }));
      }
      this.h.onToolStart(call.id);
      if (this.h.onRetry) this.h.onRetry('🤖 Agent con đang làm việc phụ…');
      let out = '';
      try { out = await this._runChild(task, input.context, input.max_steps, null, call.id); }
      finally { if (this.h.onRetry) this.h.onRetry(null); }
      this.chat.views = this.chat.views || {}; this.chat.views[call.id] = { isError: false, text: clip(out, 400) };
      this.h.onToolEnd(call.id, {});
      return { type: 'tool_result', tool_use_id: call.id, content: clip(out, 8000), is_error: false };
    }
    if (tool.name === 'agent_result') {
      const id = String(input.id || '').replace(/^#/, '').trim(), mine = SUBS.list(chat.id);
      const pick = id ? mine.filter(j => j.id === id) : mine;
      if (!pick.length) return this.instant(call, () => ({ text: id ? `Không có việc phụ #${id} trong đoạn chat này.` : 'Chưa giao việc phụ chạy nền nào (spawn_agent background=true).', isError: !!id }));
      this.h.onToolStart(call.id);
      if (input.wait) {
        const pend = pick.filter(j => j.status === 'running' || j.status === 'queued');
        pend.forEach(j => { j.waiting = true; });   // đã chờ ở đây thì không báo thêm lần nữa
        if (this.h.onRetry && pend.length) this.h.onRetry(`🤖 Đang chờ ${pend.length} việc phụ…`);
        let tk; try { await Promise.race([Promise.all(pend.map(j => j.promise)), new Promise(r => { tk = setInterval(() => { if (this.stopped) r(); }, 300); })]); }
        finally { clearInterval(tk); if (this.h.onRetry) this.h.onRetry(null); pend.forEach(j => { if (j.status === 'running' || j.status === 'queued') j.waiting = false; }); }
      }
      const txt = pick.map(j => (j.status === 'running' || j.status === 'queued')
        ? `#${j.id} «${clip(j.task, 60)}»: ${j.status === 'queued' ? 'đang xếp hàng' : 'đang chạy ' + Math.round((Date.now() - j.start) / 1000) + ' giây'}`
        : (j.note || this._subNote(j)).replace(/^🤖 \[Thông báo tự động\] /, '').replace(/\nHãy xử lý tiếp theo kết quả này\.$/, '')).join('\n\n');
      this.chat.views = this.chat.views || {}; this.chat.views[call.id] = { isError: false, text: clip(txt, 400) };
      this.h.onToolEnd(call.id, {});
      return { type: 'tool_result', tool_use_id: call.id, content: clip(txt, 12000), is_error: false };
    }
    // kế hoạch (lưu vào đoạn chat)
    if (tool.name === 'plan_write' || tool.name === 'plan_step') {
      // CẢNH BÁO RE-PLAN: đã có kế hoạch mà agent lập kế hoạch MỚI ngay khi ngữ cảnh vừa tụt sâu (dấu hiệu mất lịch sử → tưởng chat mới) → hỏi người dùng.
      if (tool.name === 'plan_write' && chat.plan && chat.plan.steps && chat.plan.steps.some(s => !s.done) && this.h.confirm) {
        // Bản 232: kế hoạch cũ CHƯA XONG mà agent lập kế hoạch mới → luôn hiện hộp Hủy / Tiếp tục
        const left = chat.plan.steps.filter(s => !s.done).length, dropped = this._ctxDropped();
        this.h.onToolStart(call.id);
        let ok = false;
        try { ok = await this.h.confirm(`Agent muốn lập KẾ HOẠCH MỚI trong khi kế hoạch cũ${chat.plan.title ? ' ' + clip(chat.plan.title, 80) : ''} còn ${left} bước chưa xong. Tiếp tục sẽ thay kế hoạch cũ.${dropped ? '\n\n⚠ Ngữ cảnh vừa tụt mạnh — có thể agent mất lịch sử nên tưởng là việc mới.' : ''}\n\nHủy = giữ kế hoạch cũ và DỪNG phiên ngay. Tiếp tục = dùng kế hoạch mới.`); } catch (e) {}
        this.h.onToolEnd(call.id, {});
        if (this.h.onDebug) this.h.onDebug('replan', ok ? '⚠ Lập kế hoạch mới — người dùng chọn Tiếp tục' : '⚠ Lập kế hoạch mới — người dùng chọn Hủy', `kế hoạch cũ còn ${left} bước`, '');
        if (!ok) {
          const r = { text: 'Người dùng đã HỦY kế hoạch mới và DỪNG phiên ngay. Giữ nguyên kế hoạch cũ.' };   // bản 232: Hủy = DỪNG phiên ngay (kể cả khi không tụt ngữ cảnh)
          chat.views = chat.views || {}; chat.views[call.id] = { isError: false, text: clip(r.text, 400) };
          this.stop();   // DỪNG HẲN phiên ngay lập tức
          return { type: 'tool_result', tool_use_id: call.id, content: r.text, is_error: false };
        }
      } else if (tool.name === 'plan_write' && chat.plan && chat.plan.steps && chat.plan.steps.length && this._asMode() !== 'off') {
        if (this._ctxDropped() && this.h.ask) {   // CẢ HAI dấu hiệu (đã có kế hoạch + ngữ cảnh tụt sâu) → hộp xác nhận CHẶN
          this.h.onToolStart(call.id);
          let ans = null;
          try { ans = await this.h.ask({ question: '⚠ Agent đang LẬP KẾ HOẠCH MỚI dù đã có kế hoạch đang làm, mà ngữ cảnh vừa tụt mạnh (có thể do mất lịch sử nên tưởng là đoạn chat mới). Tạo mới sẽ THAY kế hoạch cũ.\n\nHủy = DỪNG phiên ngay, giữ nguyên kế hoạch cũ. Tiếp tục = cho tạo kế hoạch mới.', type: 'choice', options: ['Hủy & dừng phiên', 'Tiếp tục — tạo kế hoạch mới'] }, call.id); } catch (e) {}
          this.h.onToolEnd(call.id, {});
          if (ans == null || /h[uủ]y|d[uừ]ng|gi[uữ]/i.test(String(ans))) {
            const r = { text: 'Người dùng đã HỦY và DỪNG phiên (nghi mất ngữ cảnh). Giữ nguyên kế hoạch cũ.' };
            chat.views = chat.views || {}; chat.views[call.id] = { isError: false, text: clip(r.text, 400) };
            this.stop();   // DỪNG HẲN phiên ngay lập tức
            return { type: 'tool_result', tool_use_id: call.id, content: r.text, is_error: false };
          }
        } else {   // chỉ re-plan (KHÔNG tụt sâu) → chỉ BÁO, vẫn cho tạo
          if (this.h.notify) this.h.notify('⚠ Agent tạo kế hoạch MỚI (đã có kế hoạch đang làm) — kế hoạch cũ sẽ bị thay.');
          if (this.h.onDebug) this.h.onDebug('replan', '⚠ Agent lập kế hoạch mới (đã có kế hoạch cũ)', 'Không kèm tụt ngữ cảnh', 'Kế hoạch cũ bị thay bằng kế hoạch mới.');
        }
      }
      return this.instant(call, () => {
        if (tool.name === 'plan_write') {
          const steps = (Array.isArray(input.steps) ? input.steps : []).map(x => ({ text: String(x).slice(0, 300), done: false }));
          if (!steps.length) return { text: 'Cần ít nhất một bước.', isError: true };
          if (chat.plan && chat.plan.steps && chat.plan.steps.length) chat.prevPlan = chat.plan;   // giữ kế hoạch cũ để model vẫn biết đã làm gì (không xoá gì khác)
          chat.plan = { title: String(input.title || '').slice(0, 200), steps, t: Date.now() }; if (this.h.onChange) this.h.onChange();
          return { text: `Đã lập kế hoạch ${steps.length} bước. Làm lần lượt và plan_step để cập nhật.` };
        }
        const p = chat.plan;
        if (input.add != null && String(input.add).trim()) {   // thêm bước — rẻ, không cần lập lại kế hoạch
          if (!p) { chat.plan = { title: '', steps: [{ text: String(input.add).slice(0, 300), done: false }], t: Date.now() }; if (this.h.onChange) this.h.onChange(); return { text: 'Đã tạo kế hoạch với bước 1.' }; }
          p.steps.push({ text: String(input.add).slice(0, 300), done: false }); if (this.h.onChange) this.h.onChange();
          return { text: `Đã thêm bước ${p.steps.length}. Kế hoạch giờ có ${p.steps.length} bước.` };
        }
        if (!p || !p.steps || !p.steps.length) return { text: 'Chưa có kế hoạch. Gọi plan_write trước.', isError: true };
        let n = planStepIndex(input);
        // thiếu số bước mà đang đánh dấu xong → đánh dấu bước CHƯA XONG đầu tiên (model nhỏ hay quên index)
        if (!n && input.done !== false && !(input.text != null && String(input.text).trim())) { const k = p.steps.findIndex(x => !x.done); n = k >= 0 ? k + 1 : 0; }
        const i = n - 1;
        if (!p.steps[i]) return { text: `Không có bước ${n || '(thiếu số bước)'}. Gọi plan_step với index là số thứ tự bước, đếm từ 1. Kế hoạch hiện có ${p.steps.length} bước:\n` + p.steps.map((x, k) => `${k + 1}. ${x.done ? '[x]' : '[ ]'} ${clip(x.text, 80)}`).join('\n'), isError: true };
        if (input.text != null && String(input.text).trim() && input.done == null) { p.steps[i].text = String(input.text).slice(0, 300); if (this.h.onChange) this.h.onChange(); return { text: `Đã sửa bước ${i + 1}.` }; }
        if (input.text != null && String(input.text).trim()) p.steps[i].text = String(input.text).slice(0, 300);
        const done = input.done !== false;
        p.steps[i].done = done;
        // kế hoạch làm TUẦN TỰ: đánh dấu bước N xong thì các bước trước đó cũng coi như xong (model hay quên gọi từng bước)
        if (done) for (let j = 0; j < i; j++) p.steps[j].done = true;
        if (input.note != null) p.steps[i].note = String(input.note).slice(0, 200); if (this.h.onChange) this.h.onChange();
        const left = p.steps.filter(s => !s.done).length;
        return { text: `Bước ${i + 1} ${done ? 'xong' : 'để lại'} (${p.steps.length - left}/${p.steps.length}). ${left ? 'Tiếp bước ' + (p.steps.findIndex(s => !s.done) + 1) + '.' : 'Xong hết — kiểm tra lại rồi tổng kết.'}` };
      });
    }
    // hỏi người dùng (thông tin, mật khẩu, lựa chọn…) — tự nó là tương tác với người dùng nên không cần "duyệt"
    if (tool.name === 'ask_user') {
      if (!this.h.ask) return fail('Giao diện này không hỏi người dùng được.');
      const spec = {
        question: String(input.question || '').slice(0, 1000),
        type: ['text', 'password', 'choice'].includes(input.type) ? input.type : (Array.isArray(input.options) && input.options.length ? 'choice' : 'text'),
        options: Array.isArray(input.options) ? input.options.slice(0, 8).map(x => String(x).slice(0, 120)) : null,
        placeholder: String(input.placeholder || '').slice(0, 120),
      };
      this.h.onToolStart(call.id);
      const ans = await this.h.ask(spec, call.id);
      chat.views = chat.views || {};
      this.h.onToolEnd(call.id, {});
      if (ans == null) {
        chat.views[call.id] = { isError: true, text: 'Bạn chưa trả lời.' };
        return fail('Người dùng chưa trả lời (bỏ qua hoặc đã dừng). Hãy dừng lại và chờ chỉ dẫn, đừng tự đoán giá trị.');
      }
      if (spec.type === 'password') {
        const token = 'secret:' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
        SECRETS.set(token, ans);
        chat.views[call.id] = { ask: true, text: clip(spec.question, 200) + '  →  ••••••' };   // chỉ lưu dấu •, không lưu giá trị
        return { type: 'tool_result', tool_use_id: call.id, content: `Người dùng đã nhập (được giấu vì nhạy cảm — bạn KHÔNG thấy giá trị và nó không được lưu). Để điền, gọi browser_type với text="${token}" để điền vào trang — token tự thay bằng giá trị thật. Mỗi token dùng một lần; đừng hỏi lại hay in token ra.`, is_error: false };
      }
      chat.views[call.id] = { ask: true, text: clip(spec.question + '  →  ' + ans, 400) };
      return { type: 'tool_result', tool_use_id: call.id, content: 'Người dùng trả lời: ' + ans, is_error: false };
    }
    const akey = tool.approveKey ? tool.approveKey(input) : tool.name;
    const needs = tool.needsApproval ? tool.needsApproval(input, this.settings) : (tool.approve && this.settings.permission !== 'auto');
    if (needs && !chat.allow[akey]) {
      const ans = await this.h.approve(tool, input, call.id);
      if (ans === 'always') chat.allow[akey] = true;
      if (ans !== 'once' && ans !== 'always') {
        chat.views = chat.views || {}; chat.views[call.id] = { denied: true };
        return fail(this.stopped ? 'Người dùng đã dừng.' : 'Người dùng đã từ chối thao tác này. Đừng thử lại cách tương tự; hãy hỏi người dùng muốn làm gì.');
      }
    }
    // tự sửa chính mình (sau khi đã duyệt): chạy JS / lưu-xoá bản vá
    if (tool.name === 'run_js' || tool.name === 'save_self_patch' || tool.name === 'remove_self_patch') {
      this.h.onToolStart(call.id);
      let rr;
      try {
        if (tool.name === 'run_js') {
          rr = { text: 'Kết quả: ' + clip(await runSelfJs(String(input.code || '')), 6000) };
        } else if (tool.name === 'remove_self_patch') {
          const n = String(input.name || '').trim();
          const s = this.settings; s.patches = (s.patches || []).filter(p => p.name !== n);
          if (this.h.saveSettings) this.h.saveSettings();
          rr = { text: 'Đã xoá bản vá "' + n + '".' };
        } else {
          const n = String(input.name || '').trim(), code = String(input.code || '');
          if (!n) throw new Error('Thiếu tên bản vá');
          const applied = await runSelfJs(code);          // chạy thử ngay; nếu lỗi sẽ ném ra
          const s = this.settings; s.patches = (s.patches || []).filter(p => p.name !== n); s.patches.push({ name: n, code });
          if (this.h.saveSettings) this.h.saveSettings();
          rr = { text: 'Đã lưu & áp dụng bản vá "' + n + '" (chạy lại mỗi lần mở app). Kết quả chạy thử: ' + clip(applied, 2000) };
        }
      } catch (e) { rr = { text: 'Lỗi: ' + (e.message || e), isError: true }; }
      chat.views = chat.views || {};
      chat.views[call.id] = { isError: !!rr.isError, text: clip(rr.text, 1000) };
      this.h.onToolEnd(call.id, rr);
      return { type: 'tool_result', tool_use_id: call.id, content: rr.text, is_error: !!rr.isError };
    }
    this.h.onToolStart(call.id);
    let r;
    try { r = await tool.run(chat, call.input || {}); }
    catch (e) { r = { text: 'Lỗi: ' + (e.message || e), isError: true }; }
    if (r && r.isError) {   // bản 232 · nâng cấp: cùng một lỗi lặp lại → nhắc agent phân tích nguyên nhân và đổi cách, đừng thử y nguyên
      const k = tool.name + '|' + normTxt(String(r.text || '')).replace(/\d+/g, '#').slice(0, 160);
      this._errSeen = this._errSeen || new Map(); const n = (this._errSeen.get(k) || 0) + 1; this._errSeen.set(k, n);
      if (n >= 2) {
        const vi = (this.settings.promptLang || 'vi') === 'vi';
        r = Object.assign({}, r, { text: String(r.text || '') + (vi ? `\n\n⚠ Lỗi này đã gặp ${n} lần trong lượt này. Đừng thử lại y nguyên: đọc kỹ nguyên nhân trong lỗi, dùng think để liệt kê nguyên nhân có thể, rồi đổi cách (công cụ khác, lệnh khác, cài gói thiếu, sửa đường dẫn) hoặc hỏi người dùng nếu cần thông tin chỉ họ có.`
          : `\n\n⚠ This same error has happened ${n} times this turn. Do not retry unchanged: read the cause in the error, use think to list possible causes, then change approach (another tool/command, install the missing package, fix the path) or ask the user if only they have the info.`) });
      }
    }
    chat.views = chat.views || {};
    chat.views[call.id] = Object.assign({ isError: !!r.isError, text: clip(r.text, 6000) }, r.view && r.view.kind !== 'image' ? { view: r.view } : {}, r.image ? { image: true } : {});
    this.h.onToolEnd(call.id, r);
    const content = r.image ? [{ type: 'text', text: r.text }, { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: r.image } }] : r.text;
    return { type: 'tool_result', tool_use_id: call.id, content, is_error: !!r.isError };
  }
}

/** Chạy lệnh trực tiếp (người dùng gõ "!lệnh") — không qua mô hình. */
async function directBash(chat, command) {
  return TOOL.bash.run(chat, { command, timeout_sec: 600 });
}

window.Agent = { stuckProfile, stuckCfg, compactLimit, ctxCache, activeProfile, profileCfg, SECRETS, allTools, customToolDefs, runSelfJs, applySelfPatches, contextOverflow, contextTokens, PROVIDERS, CLAUDE_MODELS, CTX_DEFAULT, TOOLS, TOOL, AgentRun, apiCfg, directBash, Linux, runShell, htmlToText, toOpenAI, buildContext, msgChars };
