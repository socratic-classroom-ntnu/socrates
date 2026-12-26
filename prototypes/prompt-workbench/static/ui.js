// 共用小工具：DOM、diff、API、彈出視窗、提示訊息、檢視內容。沒有任何外部套件。

export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') typeof v === 'string' ? (el.style.cssText = v) : Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked' || k === 'disabled' || k === 'open') el[k] = !!v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}
export const svg = (inner, size = 18) => {
  const w = document.createElement('span');
  w.style.display = 'inline-flex';
  w.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
  return w;
};
export const ICON = {
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/>',
  alert: '<circle cx="12" cy="12" r="9"/><path d="M12 7v6M12 16.5v.5"/>',
  check: '<path d="M4 12l5 5L20 6"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19 12a7 7 0 0 0-.1-1.3l2-1.5-2-3.4-2.3.9a7 7 0 0 0-2.2-1.3L14 3h-4l-.4 2.4a7 7 0 0 0-2.2 1.3l-2.3-.9-2 3.4 2 1.5A7 7 0 0 0 5 12c0 .4 0 .9.1 1.3l-2 1.5 2 3.4 2.3-.9c.7.6 1.4 1 2.2 1.3L10 21h4l.4-2.4c.8-.3 1.5-.7 2.2-1.3l2.3.9 2-3.4-2-1.5c.1-.4.1-.9.1-1.3z"/>',
};

export const fmt = (n) => Number(n).toLocaleString('en-US');

export async function api(path, body, signal) {
  const r = await fetch(path, body === undefined ? { signal } : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}

// ── 句子差異 ──
// 中文標點後、英文 . ! ? ; 後面接空白時，都算一句結束（英文的程式模板不然會變成一整行）
export const cut = (t) => t.split(/(?<=[。；！？\n])|(?<=[.!?;]\s)(?=\S)/).filter((x) => x.length > 0);
export function diffUnits(a, b) {
  const m = a.length, n = b.length;
  const L = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) for (let j = n - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const ops = [];
  let i = 0, j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) { ops.push({ k: 'same', t: a[i] }); i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) { ops.push({ k: 'del', t: a[i] }); i++; }
    else { ops.push({ k: 'add', t: b[j] }); j++; }
  }
  while (i < m) ops.push({ k: 'del', t: a[i++] });
  while (j < n) ops.push({ k: 'add', t: b[j++] });
  return ops;
}
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// ── 編輯器的「顯示換行」：每一句結束後換一行，只是顯示，原文不動 ──
// 顯示用的換行前面藏一個零寬字元當記號，才分得出「顯示加的」和「原文本來就有的」。
export const SEP = '\u200B\n';
export const toDisplay = (raw) => cut(raw).map((u, i, a) => (i < a.length - 1 && !u.endsWith('\n') ? u + SEP : u)).join('');
export const fromDisplay = (disp) => disp.replace(/\u200B\n/g, '').replace(/\u200B/g, '');
/** 顯示文字裡的游標位置 → 原文的位置 */
export function dispToRaw(disp, idx) {
  let removed = 0;
  for (const m of disp.matchAll(/\u200B\n/g)) removed += Math.min(2, Math.max(0, idx - m.index));
  return idx - removed;
}
/** 原文的位置 → 顯示文字裡的位置（剛好在句尾時，落在下一行開頭） */
export function rawToDisp(raw, idx) {
  let pos = 0, added = 0;
  const us = cut(raw);
  us.forEach((u, i) => { pos += u.length; if (i < us.length - 1 && !u.endsWith('\n') && idx >= pos) added += 2; });
  return idx + added;
}
/** 目前文字的 HTML（和編輯器顯示的一樣，含顯示換行）：改過的句子包 <mark>（給編輯器背後的黃底用，字是透明的）。 */
export function highlightHtml(orig, cur) {
  const ops = orig === cur ? cut(cur).map((t) => ({ k: 'same', t })) : diffUnits(cut(orig), cut(cur)).filter((o) => o.k !== 'del');
  return ops.map((o, i) => (o.k === 'add' ? `<mark>${esc(o.t)}</mark>` : esc(o.t)) + (i < ops.length - 1 && !o.t.endsWith('\n') ? SEP : '')).join('') + '\n';
}

// ── toast ──
let toastEl;
export function toast(msg) {
  toastEl?.remove();
  toastEl = h('div', { role: 'status', style: 'position:fixed;left:50%;bottom:28px;transform:translateX(-50%);background:#22372F;color:#EAF0EA;padding:10px 20px;border-radius:999px;z-index:99;font-weight:700' }, msg);
  document.body.append(toastEl);
  setTimeout(() => toastEl?.remove(), 1800);
}
export async function copy(text) {
  try { await navigator.clipboard.writeText(text); }
  catch { const t = h('textarea', { style: 'position:fixed;opacity:0' }); t.value = text; document.body.append(t); t.select(); try { document.execCommand('copy'); } catch {} t.remove(); }
  toast('已複製');
}

// ── 彈出視窗 ──
export function openModal({ title, size = 'md', body, footer, onClose }) {
  const prev = document.activeElement;
  const close = () => { scrim.remove(); document.removeEventListener('keydown', key); onClose?.(); prev?.focus?.(); };
  const key = (e) => { if (e.key === 'Escape') close(); };
  const modal = h('div', { class: 'modal ' + size, role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('div', { class: 'hd' }, h('h2', { style: 'font-size:18px' }, title), h('button', { class: 'btn icon sm x', 'aria-label': '關閉', onClick: close }, svg(ICON.x))),
    h('div', { class: 'bd' }, body),
    footer ? h('div', { class: 'ft' }, footer) : null);
  const scrim = h('div', { class: 'scrim', onMousedown: (e) => { if (e.target === scrim) close(); } }, modal);
  document.addEventListener('keydown', key);
  document.body.append(scrim);
  (modal.querySelector('input,select,textarea,button.primary') || modal.querySelector('.x')).focus();
  return { close, el: modal };
}

// ── 提示訊息／錯誤（單次呼叫與整段重播共用） ──
export function banner({ title, errs = [], actions = [], kind = 'error' }) {
  return h('div', { class: 'banner' + (kind === 'info' ? ' info' : ''), role: 'alert' },
    svg(ICON.alert, 20),
    h('div', { class: 'b' },
      h('strong', {}, title),
      errs.length ? h('div', { class: 'errs' }, errs.map((e) => h('div', {}, e))) : null,
      actions.length ? h('div', { class: 'acts' }, actions.map((a) => h('button', { class: 'btn sm', onClick: a.run }, a.label))) : null));
}

// ── 小元件 ──
export const chip = (cls, text) => h('span', { class: 'chip ' + cls }, text);
const showTag = (v) => (typeof v === 'boolean' ? (v ? '是' : '否') : v || '（空）');
export function tagsOf(res) {
  const p = res?.parsed;
  if (!p) return [];
  const tags = Object.entries(res.tags || {}).map(([k, t]) => (t.ok
    ? (t.match === false ? chip('bad', `${k}：${showTag(t.value)}（題庫期望 ${showTag(t.expected)}）`) : chip('label', `${k}：${showTag(t.value)}${t.match === true ? ' ✓' : ''}`))
    : chip('bad', `${k}：${t.problem}`)));
  return [chip('move', 'move：' + p.move), ...tags];
}
const yn = (v) => (v === true ? '✓ 是' : v === false ? '✗ 否' : String(v));

// ── 檢視：三個分頁的內容 ──
export function judgeView(res, { onlyDiffAgainst } = {}) {
  if (!res?.parsed) return h('div', { class: 'note' }, '這一輪沒有可看的判定。');
  const o = res.parsed.observations;
  const cs = res.checks || [];
  const bad = cs.filter((c) => c.status === 'fail').length;
  const good = cs.filter((c) => c.status === 'pass').length;
  const obsRows = Object.entries(o).map(([k, v]) => h('tr', {}, h('td', {}, k, res.tags?.[k] ? h('span', { class: 'chip label', style: 'margin-left:6px' }, '試跑') : null),
    h('td', {}, typeof v === 'boolean' ? yn(v) : v, res.tags?.[k] && !res.tags[k].ok ? h('span', { class: 'bad-t', style: 'margin-left:8px' }, res.tags[k].problem) : null,
    res.tags?.[k]?.match !== undefined && res.tags[k].expected !== undefined ? h('span', { class: res.tags[k].match ? 'ok-t' : 'bad-t', style: 'margin-left:8px' }, `題庫期望 ${showTag(res.tags[k].expected)}${res.tags[k].match ? ' ✓' : res.tags[k].match === false ? ' ✗ 不一樣' : ''}`) : null)));
  const checkRows = cs.map((c) => h('div', { class: 'check' },
    svg(c.status === 'pass' ? ICON.check : c.status === 'fail' ? ICON.x : '<path d="M5 12h14"/>', 16),
    h('span', { class: 'k' }, c.id), h('span', { class: 'd' }, c.label),
    h('span', { class: 'v ' + (c.status === 'pass' ? 'ok-t' : c.status === 'fail' ? 'bad-t' : 'na-t') }, c.status === 'na' ? '不適用' : c.detail)));
  return h('div', { style: 'display:flex;flex-direction:column;gap:10px' },
    h('details', { class: 'sec' }, h('summary', {}, '模型回報的 observations', h('span', { class: 'm' }, `${Object.values(o).filter((v) => v === true).length} 是／${Object.values(o).filter((v) => v === false).length} 否・principle_label：${o.principle_label}`)),
      h('table', { class: 'kv' }, h('tbody', {}, obsRows))),
    h('details', { class: 'sec', open: bad > 0 }, h('summary', {}, '送出前檢查', h('span', { class: 'm' }, `${good} 項通過${bad ? `・${bad} 項沒過` : ''}・不適用 ${cs.length - good - bad}`)), checkRows));
}

export function sentView(res) {
  if (!res?.sent) return h('div', { class: 'note' }, '還沒送出。');
  const s = res.sent;
  return h('div', { style: 'display:flex;flex-direction:column;gap:10px' },
    h('div', { class: 'note' }, `system（${fmt(s.system.length)} 字，依 ${s.segment_chars.length} 段接起來）`),
    h('details', { class: 'sec' }, h('summary', {}, 'system：4 段合併後的全文', h('span', { class: 'm' }, fmt(s.system.length) + ' 字')), h('pre', { class: 'code' }, s.system)),
    h('details', { class: 'sec', open: true }, h('summary', {}, 'user（context，JSON）'), h('pre', { class: 'code' }, JSON.stringify(JSON.parse(s.user), null, 2))),
    h('details', { class: 'sec' }, h('summary', {}, '工作台附加的輸出格式', h('span', { class: 'm' }, '不屬於 prompt，只為了拿到 JSON')), h('pre', { class: 'code' }, s.contract)));
}

export function rawView(res) {
  if (!res?.raw) return h('div', { class: 'note' }, res?.error ? '模型沒有回傳可看的內容。' : '還沒送出。');
  let text = res.raw;
  try { text = JSON.stringify(JSON.parse(res.raw), null, 2); } catch {}
  const lines = text.split('\n').map((ln) => {
    const hit = /"(move|guard|principle_label)"\s*:/.test(ln);
    return hit ? h('mark', {}, ln + '\n') : ln + '\n';
  });
  return h('pre', { class: 'code', style: 'margin:0;background:#fff;border:1px solid var(--line);border-radius:10px;padding:12px 14px' }, lines);
}

export function inspectTabs(getRes, state, rerender, tabs = ['judge', 'sent', 'raw']) {
  const names = { judge: '判定與檢查', sent: '送給模型的', raw: '模型回傳的' };
  const bar = h('div', { class: 'tabs', role: 'tablist' }, tabs.map((t) => h('button', {
    class: 'tab', role: 'tab', 'aria-selected': String(state.tab === t), onClick: () => { state.tab = t; rerender(); } }, names[t])));
  const res = getRes();
  const view = state.tab === 'judge' ? judgeView(res) : state.tab === 'sent' ? sentView(res) : rawView(res);
  return h('div', { style: 'display:flex;flex-direction:column;gap:12px' }, bar, view);
}

/** A、B 並排時只列「不一樣的」。 */
export function diffJudge(a, b) {
  const rows = [];
  let same = 0;
  const pa = a?.parsed, pb = b?.parsed;
  if (!pa || !pb) return h('div', { class: 'note' }, 'A 或 B 這一輪沒有可比的內容。');
  const cmp = (k, x, y) => { if (JSON.stringify(x) === JSON.stringify(y)) same++; else rows.push([k, x, y]); };
  cmp('move', pa.move, pb.move);
  cmp('guard', pa.guard, pb.guard);
  for (const k of Object.keys(pa.observations)) cmp(k, pa.observations[k], pb.observations[k]);
  const ca = Object.fromEntries((a.checks || []).map((c) => [c.id, c.status])), cb = Object.fromEntries((b.checks || []).map((c) => [c.id, c.status]));
  for (const k of new Set([...Object.keys(ca), ...Object.keys(cb)])) cmp('檢查 ' + k, ca[k], cb[k]);
  const show = (v) => (v === undefined ? '—（這邊沒有）' : typeof v === 'boolean' ? (v ? '是' : '否') : v === 'pass' ? '通過' : v === 'fail' ? '沒過' : v === 'na' ? '不適用' : String(v));
  return h('div', { style: 'display:flex;flex-direction:column;gap:6px' },
    rows.map(([k, x, y]) => h('div', { class: 'check' }, h('span', { class: 'hlline' }, '≠ ' + k), h('span', { class: 'v' }, `A ${show(x)} → B ${show(y)}`))),
    h('div', { class: 'note' }, `${same} 項 A、B 都一樣`));
}
