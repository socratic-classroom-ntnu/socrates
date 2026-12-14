import { toDisplay, fromDisplay, dispToRaw, rawToDisp, h, svg, ICON, fmt, api, copy, toast, openModal, banner, chip, tagsOf, highlightHtml, cut, diffUnits, inspectTabs, diffJudge, judgeView, rawView } from './ui.js';


const S = {
  server: null, texts: {}, orig: {}, sel: 0, view: 'single',
  ctx: { scenario: '', tutor_goal: '', answer: '', output_locale: 'zh-Hant', revise_hint: '' },
  src: { label: '', caseId: '', sampleId: '' }, ctxOpen: false, importError: null,
  conv: [], busy: false, abort: null, selTurn: null, tab: 'judge', input: '',
  tags: JSON.parse(localStorage.getItem('wb.tags') || '[]'),   // 試跑欄位：只加進 B 邊／單次呼叫的輸出格式，不是後端契約
  order: [], extra: [],   // 段落的順序（可拖曳調整）和「只在工作台試跑」的新增段落
  replay: { A: [], B: [], running: false, sel: null, sync: true, inA: '', inB: '', shared: '', showScript: false },
  // 學生接下來的台詞（第 2 句起）：對話和整段重播的灰字都只看這一份；來源是題庫檔的 followups 或載入檔案的 history
  lines: [], linesFor: '', linesFrom: '',
};
const $app = document.getElementById('app');
// 學生的台詞只有一份（S.lines）：對話、整段重播（左右兩邊、共用框）的灰字都從 suggestLine 拿，不會兩邊不一樣。
// 台詞只在 scenario 還是「設定它的那一題」時才用；換題或手改 scenario 就不給，避免問到不相干的話。
const followups = () => (S.lines.length && S.ctx.scenario === S.linesFor ? S.lines : []);
/** count＝學生已經說了幾句。0 → 第 1 句（answer）；之後照台詞往下，用完從頭循環；沒有台詞就空白，自己輸入 */
const suggestLine = (count) => (count <= 0 ? S.ctx.answer.trim() : followups().length ? followups()[(count - 1) % followups().length] : '');
/** 換了題目／檔案：設定台詞來源，並清掉屬於上一題的對話和重播 */
function setSource(src, lines, from) {
  S.src = src; S.lines = (lines || []).map((l) => String(l)); S.linesFor = S.ctx.scenario; S.linesFrom = S.lines.length ? from : '';
  S.conv = []; S.selTurn = null; S.input = '';
  Object.assign(S.replay, { A: [], B: [], sel: null, inA: '', inB: '', shared: '' });
}
const segs0 = () => S.server.segments;
const allSegs = () => [...S.server.segments, ...S.extra];
const segs = () => { const by = Object.fromEntries(allSegs().map((g) => [g.id, g])); return S.order.map((id) => by[id]).filter(Boolean); };
const fileSegs = () => S.server.segments;   // 真的有檔案的段落（寫回只處理這些）
const orderChanged = () => S.order.join() !== S.server.segments.map((g) => g.id).join();
function moveSeg(from, to) {
  if (to < 0 || to >= S.order.length || from === to) return;
  const id = S.order[S.sel];
  const [x] = S.order.splice(from, 1); S.order.splice(to, 0, x);
  S.sel = S.order.indexOf(id); render();
}
function addSeg() {
  const n = S.extra.length + 1;
  const g = { id: 'extra:' + Date.now(), title: '新增段落 ' + n, file: '（還沒有檔案，只在工作台試跑）', kind: 'extra', shared: false, reach: '試跑用：會加進送給模型的 system，不會寫回', text: '' };
  S.extra.push(g); S.texts[g.id] = ''; S.orig[g.id] = ''; S.order.push(g.id); S.sel = S.order.length - 1; render();
  setTimeout(() => document.getElementById('ed')?.focus(), 0);
}
function removeSeg(id) {
  S.extra = S.extra.filter((g) => g.id !== id); S.order = S.order.filter((x) => x !== id); delete S.texts[id]; delete S.orig[id];
  S.sel = Math.min(S.sel, S.order.length - 1); render();
}
const isExtra = (id) => String(id).startsWith('extra:');
const modified = (id) => !isExtra(id) && S.texts[id] !== S.orig[id];
const editedCount = () => fileSegs().filter((s) => modified(s.id)).length;
const usedSegs = () => segs().filter((g) => g.kind !== 'extra' || S.texts[g.id].trim());   // 空的新增段落不送
const totalChars = (texts) => usedSegs().reduce((a, s) => a + texts[s.id].length, 0) + 2 * (usedSegs().length - 1);
/** 送給伺服器的段落（含 id，伺服器依 id 決定要不要去頭尾空白）。A 邊永遠是檔案原本的順序、沒有新增的段落。 */
const partsOf = (t, original) => (original ? fileSegs() : usedSegs()).map((g) => ({ id: g.id, text: t[g.id] }));

// ───────────── 啟動 ─────────────
async function boot() {
  S.server = await api('/api/state');
  for (const s of segs0()) { S.texts[s.id] = s.text; S.orig[s.id] = s.text; }
  S.order = S.server.segments.map((g) => g.id);
  const c = S.server.bank.cases[0];
  S.ctx.scenario = S.server.bank.scenario;
  S.ctx.tutor_goal = S.server.bank.tutor_goal;
  if (c) { S.ctx.answer = c.answer; setSource({ label: '評估題庫・' + c.id, caseId: c.id, sampleId: '' }, S.server.bank.followups, '評估題庫（eval_cases.json）'); }
  render();
}

// 重畫時保住輸入框的游標。
function render() {
  const a = document.activeElement;
  const keep = a && a.id ? { id: a.id, s: a.selectionStart, e: a.selectionEnd } : null;
  const sy = window.scrollY;
  $app.replaceChildren(header(), h('main', {}, S.view === 'single' ? singleView() : S.view === 'roles' ? roleMapView() : replayView()));
  window.scrollTo(0, sy);
  if (keep) {
    const el = document.getElementById(keep.id);
    if (el) { el.focus(); try { el.setSelectionRange(keep.s, keep.e); } catch {} }
  }
}

// ───────────── 共用區塊 ─────────────
function header() {
  const st = S.server.settings;
  const connected = st.provider === 'demo' || st.key_saved;
  return h('header', { class: 'top' },
    h('div', { class: 'brand' }, h('div', { class: 'logo' }, '問'), h('h1', {}, 'prompt 工作台'), h('span', { class: 'pill' }, '開發專用・只在本機')),
    h('nav', { class: 'nav', 'aria-label': '工作台分頁' },
      navBtn('single', '單次呼叫'), navBtn('replay', '整段重播'), navBtn('roles', '角色地圖')),
    h('div', { class: 'top-right' },
      S.server.branch ? h('span', { class: 'mono', style: 'color:#C7D6CC' }, S.server.branch) : null,
      editedCount() ? chip('gold', editedCount() + ' 個檔案未存') : null,
      h('button', { class: 'btn-top', onClick: openSettings, 'aria-haspopup': 'dialog' },
        h('span', { class: 'dot' + (connected ? '' : ' off') }), 'AI 設定',
        h('span', { style: 'color:#C7D6CC;font-size:12px' }, st.provider === 'demo' ? '示範' : st.provider + (st.model ? '・' + st.model : '')))));
}
const navBtn = (v, label) => h('button', { 'aria-current': S.view === v ? 'page' : null, onClick: () => { S.view = v; render(); } }, label);

const usedLabel = () => (editedCount() ? `這次用：修改後的 prompt（${editedCount()} 段改過，還沒寫回）` : '這次用：檔案目前的 prompt');
const usedChip = () => h('span', { class: 'chip ' + (editedCount() ? 'gold' : '') }, usedLabel());

// ───────────── 單次呼叫 ─────────────
function singleView() {
  return h('div', {},
    h('div', { class: 'row', style: 'margin-bottom:16px' },
      h('strong', {}, '要測的角色'),
      h('span', { class: 'chip dark', style: 'font-weight:700;padding:5px 14px' }, '蘇格拉底回覆', h('span', { class: 'mono', style: 'margin-left:10px;color:var(--gold);font-weight:400;font-size:13px' }, S.server.role)),
      h('span', { class: 'note' }, `輸出格式 PersonalTutorTurn・送出前檢查 ${S.server.checks.length} 項`),
      h('button', { class: 'linkbtn', onClick: () => { S.view = 'roles'; render(); } }, `換角色（共 ${S.server.role_count || 19} 個）→ 角色地圖`),
      h('span', { class: 'note ml-auto', title: S.server.root }, 'prompt 來源：', h('span', { class: 'mono' }, shorten(S.server.root)))),
    h('div', { class: 'cols' }, h('div', { class: 'col-l' }, editorCard()), h('div', { class: 'col-r' }, contextCard(), chatCard(), inspectCard())));
}
const fill = (el, ...kids) => el.replaceChildren(...kids.flat().filter((k) => k != null && k !== false));
const shorten = (p) => (p.length > 46 ? '…' + p.slice(-45) : p);

function editorCard() {
  const s = segs()[S.sel];
  const parts = {};
  const card = h('section', { class: 'card', 'aria-labelledby': 'ed-h' });

  parts.head = h('div', { class: 'pad', style: 'padding-bottom:12px;display:flex;flex-direction:column;gap:8px' });
  parts.tabs = h('div', { class: 'segtabs', role: 'tablist', 'aria-label': 'prompt 的分段' });
  parts.diff = h('div');
  parts.foot = h('div', { class: 'foot row' });

  const ta = h('textarea', { id: 'ed', spellcheck: 'false', 'aria-label': '編輯 ' + s.title });
  ta.value = toDisplay(S.texts[s.id]);
  const hl = h('div', { class: 'hl', 'aria-hidden': 'true' });
  const wrap = h('div', { class: 'editor-wrap' }, hl, ta);
  const syncScroll = () => { hl.scrollTop = ta.scrollTop; };
  ta.addEventListener('scroll', syncScroll);
  new ResizeObserver(() => { hl.style.height = ta.offsetHeight + 'px'; }).observe(ta);

  const update = () => {
    const t = S.texts[s.id];
    hl.innerHTML = highlightHtml(S.orig[s.id], t);
    // 段落頁籤
    parts.tabs.replaceChildren(...segs().map((g, i) => h('button', { class: 'segtab' + (g.kind === 'extra' ? ' extra' : ''), role: 'tab', draggable: 'true', title: '可以拖曳換順序', 'aria-selected': String(i === S.sel), onClick: () => { S.sel = i; render(); },
      onDragstart: (e) => { e.dataTransfer.setData('text/plain', String(i)); e.dataTransfer.effectAllowed = 'move'; },
      onDragover: (e) => { e.preventDefault(); e.currentTarget.classList.add('over'); },
      onDragleave: (e) => e.currentTarget.classList.remove('over'),
      onDrop: (e) => { e.preventDefault(); const from = Number(e.dataTransfer.getData('text/plain')); S.sel = from; moveSeg(from, i); } },
      h('span', { class: 't' }, h('span', { class: 'n' }, i + 1), g.title, modified(g.id) ? h('span', { class: 'edit-dot', title: '這段改過，還沒寫回', 'aria-label': '這段改過，還沒寫回' }) : null),
      h('span', { class: 's' }, fmt(S.texts[g.id].length) + ' 字' + (g.kind === 'extra' ? '・試跑用' : '')))),
      h('button', { class: 'segtab add', title: '新增一段 prompt（只在工作台試跑）', onClick: addSeg }, h('span', { class: 't' }, '＋ 新增一段'), h('span', { class: 's' }, '放在最後，可拖曳')));
    // 標頭
    const dl = t.length - S.orig[s.id].length;
    fill(parts.head,
      h('div', { class: 'row' },
        h('h2', { id: 'ed-h' }, 'prompt 編輯器'),
        h('span', { class: 'note' }, `system ${usedSegs().length} 段・共 ${fmt(totalChars(S.texts))} 字 ＋ user（右邊的 context）`),
        h('button', { class: 'btn primary ml-auto', id: 'start', onClick: startTest, disabled: S.busy }, S.busy ? '測試中…' : '開始測試　⌘↵')),
      h('div', { class: 'row' },
        s.kind === 'extra' ? h('input', { id: 'seg-name', type: 'text', value: s.title, 'aria-label': '這一段的名稱', style: 'width:200px', onInput: (e) => { s.title = e.target.value || '（沒有名稱）'; render(); } }) : null,
        h('span', { class: 'mono note', style: 'overflow-wrap:anywhere' }, s.file),
        h('span', { class: 'chip ' + (s.shared ? 'gold' : 'guard'), style: 'font-weight:700' }, s.reach),
        h('span', { class: 'row ml-auto', style: 'gap:6px' },
          h('button', { class: 'btn sm', disabled: S.sel === 0, title: '這一段往前移（也可以拖曳頁籤）', onClick: () => moveSeg(S.sel, S.sel - 1) }, '← 前移'),
          h('button', { class: 'btn sm', disabled: S.sel === S.order.length - 1, title: '這一段往後移', onClick: () => moveSeg(S.sel, S.sel + 1) }, '後移 →'),
          s.kind === 'extra' ? h('button', { class: 'btn sm', onClick: () => removeSeg(s.id) }, '刪除這段') : null),
        h('span', { class: 'note' }, fmt(t.length) + ' 字', modified(s.id) ? h('b', { style: `margin-left:4px;color:${dl >= 0 ? 'var(--ok)' : '#7A2419'}` }, `（${dl >= 0 ? '+' : '−'}${Math.abs(dl)}）`) : null)));
    // 差異
    const orderNote = (S.extra.length || orderChanged()) ? h('div', { class: 'note', style: 'padding:6px 16px' }, `順序${orderChanged() ? '已調整，' : ''}${S.extra.length ? `有 ${S.extra.length} 段新增的內容，` : ''}只用在「開始測試」和「整段重播」的 B 邊；A 邊永遠是檔案原本的順序。寫回只處理原本就有檔案的段落，順序和新增的段落不會寫進檔案。`) : null;
    if (!modified(s.id)) parts.diff.replaceChildren(...[orderNote].filter(Boolean));
    else {
      const ops = diffUnits(cut(S.orig[s.id]), cut(t));
      const rows = []; let run = [];
      const flush = () => { if (run.length > 2) rows.push(run[0], { k: 'gap', t: `… 中間 ${run.length - 2} 句沒有改` }, run.at(-1)); else rows.push(...run); run = []; };
      ops.forEach((o) => (o.k === 'same' ? run.push(o) : (flush(), rows.push(o)))); flush();
      parts.diff.replaceChildren(...[orderNote].filter(Boolean), h('div', { class: 'diffbox' },
        h('div', { class: 'h' }, '這一段和檔案的差異', h('span', { class: 'muted', style: 'font-weight:400' }, `＋${ops.filter((o) => o.k === 'add').length} 句　−${ops.filter((o) => o.k === 'del').length} 句`)),
        rows.slice(0, 40).map((r) => h('div', { class: 'diffrow ' + r.k }, h('b', { 'aria-hidden': 'true' }, r.k === 'add' ? '＋' : r.k === 'del' ? '−' : ''), h('span', {}, r.t.replace(/\n+$/, ''))))));
    }
    // 頁尾
    const n = editedCount();
    fill(parts.foot,
      h('button', { class: 'btn icon', title: '複製這一段', 'aria-label': '複製這一段', onClick: () => copy(S.texts[s.id]) }, svg(ICON.copy, 20)),
      h('button', { class: 'btn', disabled: !modified(s.id), onClick: () => { S.texts[s.id] = S.orig[s.id]; render(); } }, '還原這段'),
      h('span', { class: 'note grow' }, n ? `${n} 個檔案有修改，還沒寫回` : '全部和檔案一致。改任何一段，這裡就會出現「寫回檔案」。'),
      n ? h('button', { class: 'btn', onClick: () => { for (const g of fileSegs()) S.texts[g.id] = S.orig[g.id]; render(); } }, '全部還原') : null,
      h('button', { class: 'btn', title: '試著在模型的輸出多加一個欄位', onClick: openTags }, '試跑欄位（tag）' + (S.tags.length ? ` ${S.tags.length}` : '') + '…'),
      h('button', { class: 'btn primary', disabled: !n, onClick: openWriteback }, '寫回檔案…'));
    syncScroll();
  };
  ta.addEventListener('input', () => {
    const a = ta.selectionStart, b = ta.selectionEnd, raw = fromDisplay(ta.value);
    const ra = dispToRaw(ta.value, a), rb = dispToRaw(ta.value, b);
    S.texts[s.id] = raw;
    const d = toDisplay(raw);
    if (d !== ta.value) { ta.value = d; ta.setSelectionRange(rawToDisp(raw, ra), rawToDisp(raw, rb)); }
    update(); updateHeaderChip();
  });
  // 複製、剪下的都是原文，不帶顯示用的換行記號
  for (const type of ['copy', 'cut']) ta.addEventListener(type, (e) => {
    e.preventDefault();
    e.clipboardData.setData('text/plain', fromDisplay(ta.value.slice(ta.selectionStart, ta.selectionEnd)));
    if (type === 'cut') document.execCommand('insertText', false, '');
  });
  update();
  card.append(parts.head, parts.tabs, wrap, h('div', { class: 'note', style: 'margin:8px 22px 0' }, '每個句號後自動換行，只是方便閱讀的顯示；複製和寫回的都是原文，不會多出換行。'), parts.diff, parts.foot);
  return card;
}
function updateHeaderChip() {
  const old = document.querySelector('.top-right .chip.gold');
  const n = editedCount();
  if (n && old) old.textContent = n + ' 個檔案未存';
  else if (!!n !== !!old) { const top = document.querySelector('header.top'); if (top) top.replaceWith(header()); }
}

// ───────────── context ─────────────
function contextCard() {
  const bank = S.server.bank, samples = S.server.samples || [];
  const set = (k) => (e) => { S.ctx[k] = e.target.value; };
  const closed = h('div', { style: 'display:flex;flex-direction:column;gap:8px' },
    h('div', { class: 'row', style: 'gap:8px' }, chip('', 'turn_index 1'), chip('', S.ctx.output_locale), S.ctx.revise_hint ? chip('', 'revise_hint：' + S.ctx.revise_hint) : null),
    h('div', { style: 'font-size:14px' }, h('span', { class: 'mono note' }, 'answer'), '　', S.ctx.answer || h('span', { class: 'muted' }, '（還沒有）')));
  const open = h('div', { style: 'display:flex;flex-direction:column;gap:12px' },
    h('div', { class: 'field' }, h('label', { for: 'f-case' }, '題目 ', h('span', {}, `範例題目 ${samples.length} 個（題目檔現場讀）・評估題庫 ${bank.cases.length} 題`)),
      h('select', { id: 'f-case', onChange: (e) => pickQuestion(e.target.value) },
        h('option', { value: '' }, S.src.caseId || S.src.sampleId ? '（改成自己輸入）' : '（手動輸入）'),
        sampleGroups(samples).map(([label, xs]) => h('optgroup', { label }, xs.map((x) => h('option', { value: 'sample:' + x.id, selected: S.src.sampleId === x.id }, x.title)))),
        bank.cases.length ? h('optgroup', { label: '評估題庫（固定測試題，附學生的第一個回答）' }, bank.cases.map((c) => h('option', { value: 'case:' + c.id, selected: S.src.caseId === c.id }, `${c.id}・${c.category}`))) : null),
      S.src.sampleId ? h('div', { class: 'note' }, '範例題目沒有學生的回答；answer 請自己輸入，或改選評估題庫的題目。') : null,
      h('div', { class: 'note' }, '評估題庫＝solo_tutor 的固定測試題（eval_cases.json，共 ' + bank.cases.length + ' 題，分一般作答、敷衍、離題、提到自殺、指令覆寫…等類型）。每題有一句學生的第一個回答，和「這種回答該不該被標記、蘇格拉底該用哪種提問」的期望，送出後的「判定與檢查」就是拿它對。')),
    h('div', { class: 'field' }, h('label', { for: 'f-scenario' }, 'scenario'), h('textarea', { id: 'f-scenario', onInput: set('scenario') }, S.ctx.scenario)),
    h('div', { class: 'field' }, h('label', { for: 'f-goal' }, 'tutor_goal ', h('span', {}, '追問方向')), h('input', { id: 'f-goal', type: 'text', value: S.ctx.tutor_goal, onInput: set('tutor_goal') })),
    h('div', { class: 'field' }, h('label', { for: 'f-answer' }, 'answer ', h('span', {}, '學生的第一個回答')), h('input', { id: 'f-answer', type: 'text', value: S.ctx.answer, onInput: (e) => { S.ctx.answer = e.target.value; S.src.caseId = ''; } })),
    h('div', { class: 'grid3' },
      h('div', { class: 'field' }, h('label', { for: 'f-loc' }, 'output_locale'), h('select', { id: 'f-loc', onChange: set('output_locale') }, ['zh-Hant', 'zh-Hans', 'en'].map((l) => h('option', { value: l, selected: S.ctx.output_locale === l }, l)))),
      h('div', { class: 'field' }, h('label', { for: 'f-rev' }, 'revise_hint ', h('span', {}, '選填')), h('select', { id: 'f-rev', onChange: set('revise_hint') }, ['', 'stance', 'reason', 'condition', 'changed_mind'].map((l) => h('option', { value: l, selected: S.ctx.revise_hint === l }, l || '（不送）')))),
      h('div', { class: 'field' }, h('label', {}, 'history'), h('div', { class: 'inp muted', style: 'display:flex;align-items:center;border-style:dashed' }, '由對話自動帶入'))));
  const fileInput = h('input', { type: 'file', accept: '.json,application/json', class: 'sr', id: 'f-file', onChange: (e) => importFile(e.target.files[0]) });
  return h('section', { class: 'card', 'aria-labelledby': 'ctx-h' }, h('div', { class: 'pad', style: 'display:flex;flex-direction:column;gap:12px' },
    h('div', { class: 'row' },
      h('h2', { id: 'ctx-h' }, 'context'),
      h('span', { class: 'note' }, '學生回覆檔：', h('strong', { style: 'color:var(--ink)' }, S.src.label || '（手動輸入）')),
      h('span', { class: 'ml-auto row', style: 'gap:8px' },
        fileInput, h('button', { class: 'btn sm', onClick: () => fileInput.click() }, '載入檔案'),
        h('button', { class: 'btn sm', 'aria-expanded': String(S.ctxOpen), onClick: () => { S.ctxOpen = !S.ctxOpen; render(); } }, S.ctxOpen ? '收合' : '展開編輯'))),
    S.importError ? banner({ title: `${S.importError.file} 不是後台「分析紀錄」匯出的格式`, errs: [S.importError.reason], actions: [{ label: '知道了', run: () => { S.importError = null; render(); } }] }) : null,
    S.ctxOpen ? open : closed));
}

// 範例題目：工作台每次開啟都現場讀 repo 的題目檔（ladders/*.yaml 和 practice_bank.yaml），依檔案裡的分組排；分類名稱只是顯示用，沒對到的就顯示原字
const CATEGORY = { life: '生命與責任', honesty: '誠實', self: '自我與身分', tech: '科技' };
function sampleGroups(samples) {
  const groups = new Map();
  for (const x of samples) {
    const [kind, name] = [x.group.split(':')[0], x.group.slice(x.group.indexOf(':') + 1)];
    const label = (kind === 'bank' ? '題庫・' + (CATEGORY[name] || name || '未分類') : '範例階梯・' + name) + '（沒有學生的回答）';
    groups.set(label, [...(groups.get(label) || []), x]);
  }
  return [...groups];
}
function pickQuestion(v) {
  if (v.startsWith('case:')) return pickCase(v.slice(5));
  if (v.startsWith('sample:')) return pickSample(v.slice(7));
  S.src = { label: '', caseId: '', sampleId: '' }; render();   // 手動：台詞留著，scenario 一改就自動不用
}
function pickSample(id) {
  const x = (S.server.samples || []).find((y) => y.id === id);
  if (!x) return;
  S.ctx.scenario = x.scenario; S.ctx.tutor_goal = x.tutor_goal;   // 沒有追問方向的題目就不送，不沿用上一題的
  setSource({ label: '範例題目・' + x.title, caseId: '', sampleId: x.id }, [], ''); render();
}
function pickCase(id) {
  const c = S.server.bank.cases.find((x) => x.id === id);
  if (!c) return;
  S.ctx.scenario = S.server.bank.scenario || S.ctx.scenario; S.ctx.tutor_goal = S.server.bank.tutor_goal || S.ctx.tutor_goal;
  S.ctx.answer = c.answer;
  setSource({ label: '評估題庫・' + c.id, caseId: c.id, sampleId: '' }, S.server.bank.followups, '評估題庫（eval_cases.json）'); render();
}
async function importFile(file) {
  if (!file) return;
  try {
    const j = JSON.parse(await file.text());
    const c = Array.isArray(j) ? j.find((x) => x && x.context)?.context : j.context || j;
    if (!c || typeof c.answer !== 'string') throw new Error('找不到 context.answer（學生的第一個回答）。');
    S.ctx = { ...S.ctx, scenario: c.scenario ?? S.ctx.scenario, tutor_goal: c.tutor_goal ?? S.ctx.tutor_goal, answer: c.answer, output_locale: c.output_locale || S.ctx.output_locale, revise_hint: c.revise_hint || '' };
    const hist = Array.isArray(c.history) ? c.history.filter((m) => m && m.role === 'student' && typeof m.text === 'string').map((m) => m.text) : [];
    if (hist[0] === c.answer) hist.shift();   // history 裡第一句就是 answer，不重複
    setSource({ label: file.name, caseId: '', sampleId: '' }, hist, file.name + ' 的 history'); S.importError = null;
  } catch (e) {
    S.importError = { file: file.name, reason: e instanceof SyntaxError ? '不是有效的 JSON。' : e.message + ' 沒有動到目前的 context。' };
  }
  render();
}

// ───────────── 送出 ─────────────
function contextFor(conv) {
  const students = conv.filter((m) => m.role === 'student');
  const hist = conv.slice(1).filter((m) => m.role === 'student' || m.res?.parsed).map((m) => ({ role: m.role, text: m.role === 'student' ? m.text : m.res.parsed.reply_text }));
  return { scenario: S.ctx.scenario, tutor_goal: S.ctx.tutor_goal, answer: students[0].text, history: hist, turn_index: students.length, output_locale: S.ctx.output_locale, revise_hint: S.ctx.revise_hint };
}
// 題庫的 tag 期望值：只有「這題的第一個回答、沒被改過」才有意義，後面幾輪或改過答案就不比
function expectFor(conv) {
  if (!S.src.caseId || conv.filter((m) => m.role === 'student').length !== 1) return undefined;
  const c = S.server.bank.cases.find((x) => x.id === S.src.caseId);
  return c && c.answer === S.ctx.answer ? c.tags : undefined;
}
async function ask(texts, conv, signal, original = false) {
  try { return await api('/api/run', { parts: partsOf(texts, original), tags: original ? [] : S.tags, expect: original ? undefined : expectFor(conv), context: contextFor(conv) }, signal); }
  catch (e) { if (e.name === 'AbortError') return { error: { kind: 'aborted', message: '已取消' } }; return { error: { kind: 'no_connection', message: '工作台後端沒有回應：' + e.message } }; }
}
async function startTest() {
  if (S.busy) return;
  if (!S.ctx.answer.trim()) { S.ctxOpen = true; S.importError = null; render(); document.getElementById('f-answer')?.focus(); return toast('先填學生的第一個回答'); }
  S.conv = [{ role: 'student', text: S.ctx.answer.trim() }];
  S.selTurn = null; S.tab = 'judge';
  await turn();
}
async function sendLine(text) {
  const t = (text || '').trim();
  if (S.busy || !t || !S.conv.length) return;
  S.conv.push({ role: 'student', text: t }); S.input = '';
  await turn();
}
async function turn() {
  S.busy = true; S.abort = new AbortController();
  const entry = { role: 'tutor', pending: true };
  S.conv.push(entry); render();
  const res = await ask(S.texts, S.conv.slice(0, -1), S.abort.signal);
  S.busy = false; S.abort = null;
  if (res.error?.kind === 'aborted') S.conv.splice(S.conv.indexOf(entry), 1);
  else { delete entry.pending; entry.res = res; }
  S.selTurn = null; render();
  document.getElementById('cin')?.focus();
}
const tutorTurns = () => S.conv.map((m, i) => ({ m, i })).filter((x) => x.m.role === 'tutor' && !x.m.pending);
const selectedRes = () => { const ts = tutorTurns(); const x = S.selTurn != null ? ts.find((t) => t.i === S.selTurn) : ts.at(-1); return x?.m.res; };

function errorBanner(res, idx) {
  const e = res.error;
  const goSettings = { label: '去 AI 設定', run: openSettings };
  const again = { label: '再送一次', run: () => { S.conv.splice(idx, 1); turn(); } };
  switch (e.kind) {
    case 'bad_format': return banner({ title: e.message, errs: e.errors, actions: [{ label: '看原始回傳', run: () => { S.tab = 'raw'; S.selTurn = idx; render(); } }, again] });
    case 'check_failed': return banner({ title: e.message, actions: [{ label: '看檢查', run: () => { S.tab = 'judge'; S.selTurn = idx; render(); } }, again] });
    case 'no_key': case 'no_model': case 'bad_key': return banner({ title: e.kind === 'bad_key' ? '金鑰被拒絕' : '沒有模型連線', errs: [e.message], actions: [goSettings, again] });
    case 'no_credit': return banner({ title: '額度不夠：回答上限太大（服務會先預留最大費用）', errs: [e.message, '到「AI 設定 → 進階」把回答上限調低（例如 600），或幫帳戶加值。'], actions: [goSettings, again] });
    default: return banner({ title: '沒有模型連線', errs: [e.message], actions: [goSettings, again] });
  }
}

// ───────────── 檢視 / 對話 ─────────────
function inspectCard() {
  const ts = tutorTurns();
  const cur = S.selTurn != null ? ts.find((t) => t.i === S.selTurn) : ts.at(-1);
  const res = cur?.m.res;
  const n = cur ? ts.indexOf(cur) + 1 : 0;
  return h('section', { class: 'card', id: 'inspect', 'aria-label': '原始內容（分頁）' }, h('div', { class: 'pad', style: 'display:flex;flex-direction:column;gap:12px' },
    h('div', { class: 'row' }, h('h2', {}, '檢視'),
      n ? h('span', { class: 'note' }, `第 ${n} 輪・${res.model || ''}${res.seconds != null ? '・' + res.seconds + ' 秒' : ''}${res.usage?.input ? `・輸入 ${res.usage.input}／輸出 ${res.usage.output} tokens` : ''}`) : null,
      res?.demo ? h('span', { class: 'tag-demo ml-auto' }, '示意資料') : null),
    cur ? inspectTabs(() => res, S, render) : h('div', { class: 'note', style: 'border:1px dashed var(--field-line);border-radius:10px;padding:24px;text-align:center' }, '還沒送出。按「開始測試」，這裡會顯示判定與檢查、送給模型的內容、模型回傳的原文。')));
}

function bubbleRow(m, i) {
  if (m.role === 'student') return h('div', { class: 'msg student' }, h('div', { class: 'av s' }, '生'), h('div', { class: 'msg-col' }, h('div', { class: 'bubble' }, m.text)));
  if (m.pending) return h('div', { class: 'msg' }, h('div', { class: 'av t' }, '蘇'), h('div', { class: 'bubble', role: 'status', style: 'display:flex;gap:12px;align-items:center' }, h('span', { class: 'spin' }), '等模型回覆…',
    h('button', { class: 'btn sm', style: 'background:transparent;color:var(--green-ink);border-color:#6F8A7E', onClick: () => S.abort?.abort() }, '取消')));
  const res = m.res;
  const reply = res.parsed?.reply_text;
  return h('div', { class: 'msg' }, h('div', { class: 'av t' }, '蘇'), h('div', { class: 'msg-col' },
    reply ? h('button', { class: 'bubble clickable' + (S.selTurn === i ? ' sel' : ''), style: 'font:inherit;border:2px solid transparent', title: '點一下：下面的「檢視」顯示這一輪', onClick: () => { S.selTurn = i; S.tab = 'raw'; render(); document.getElementById('inspect')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } }, reply)
      : h('div', { class: 'bubble', style: 'background:#fff;color:var(--muted);border:1px dashed var(--field-line)' }, '（這一輪沒有回覆）'),
    h('div', { class: 'row', style: 'padding-left:0' }, tagsOf(res)),
    res.error ? errorBanner(res, i) : null));
}

function ghostInput(value, ghost, onChange, onSend, disabled, id) {
  const input = h('input', { id, type: 'text', value, disabled, 'aria-label': '學生的下一句', autocomplete: 'off', onInput: (e) => { onChange(e.target.value); g.style.display = e.target.value ? 'none' : 'flex'; },
    onKeydown: (e) => {
      if (e.key === 'Tab' && !input.value && ghost && !e.shiftKey) { e.preventDefault(); input.value = ghost; onChange(ghost); g.style.display = 'none'; }
      else if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); onSend(); }
    } });
  const g = h('div', { class: 'ghost', 'aria-hidden': 'true', style: value ? 'display:none' : '' }, h('span', { style: 'overflow:hidden;text-overflow:ellipsis' }, ghost), h('kbd', {}, 'Tab 採用'));
  return h('div', { class: 'ghost-wrap' }, input, g);
}

function chatCard() {
  const st = S.server.settings;
  const students = S.conv.filter((m) => m.role === 'student').length;
  const ghost = suggestLine(students);
  return h('section', { class: 'card', 'aria-labelledby': 'chat-h' }, h('div', { class: 'pad', style: 'display:flex;flex-direction:column;gap:14px' },
    h('div', { class: 'row' }, h('h2', { id: 'chat-h' }, '對話'), usedChip(),
      h('span', { class: 'note ml-auto' }, '模型：', h('strong', { style: 'color:var(--ink)' }, st.provider === 'demo' ? '示範（不連線）' : `${st.provider}・${st.model || '（未填）'}`))),
    S.conv.length ? h('div', { class: 'chat' }, S.conv.map(bubbleRow))
      : h('div', { class: 'note', style: 'border:1px dashed var(--field-line);border-radius:10px;padding:24px;text-align:center' }, '學生的第一句已經帶進來了。按左上「開始測試」，蘇格拉底會回第一句。'),
    S.conv.length ? h('div', { class: 'row', style: 'gap:10px' },
      ghostInput(S.input, ghost, (v) => { S.input = v; }, () => sendLine(S.input || ''), S.busy, 'cin'),
      h('button', { class: 'btn primary', disabled: S.busy, onClick: () => sendLine(S.input) }, '送出這句')) : null,
    S.conv.length ? h('div', { class: 'note' }, ghost ? `灰字（Tab 採用）：第 ${students + 1} 句，來自 ${S.linesFrom}；和「整段重播」同一份，可在那邊的「學生台詞」改。` : '這題沒有預設的下一句，請自己輸入。') : null));
}

function openPeek(res, tab) {
  const local = { tab };
  const box = h('div');
  const draw = () => box.replaceChildren(inspectTabs(() => res, local, draw));
  draw();
  openModal({ title: '檢視・模型這一輪的內容', size: 'md', body: box });
}

// ───────────── AI 設定（彈出） ─────────────
function openSettings() {
  const st = S.server.settings;
  const form = { provider: st.provider, base_url: st.base_url, model: st.model, api_key: '', max_tokens: st.max_tokens, thinking_budget: st.thinking_budget, effort: st.effort };
  const models = { list: [], live: false, note: '', loading: false, custom: false };
  const status = h('div', { role: 'status', class: 'note' });
  const body = h('div', { style: 'display:flex;flex-direction:column;gap:14px' });
  // 金鑰欄位不用 type=password：瀏覽器會跳「儲存密碼／強密碼」提示，第一下點「儲存」只是把提示關掉。
  // 能用 CSS 遮字就用 CSS 遮；不能再退回 password。
  const maskable = typeof CSS !== 'undefined' && CSS.supports('-webkit-text-security', 'disc');
  const keyEl = h('input', { id: 's-key', type: maskable ? 'text' : 'password', name: 'wb-api-secret', autocomplete: 'off', spellcheck: 'false', 'data-lpignore': 'true', 'data-1p-ignore': 'true', 'data-bwignore': 'true',
    style: maskable ? '-webkit-text-security:disc' : '', placeholder: st.key_saved ? '●●●●●●●●●●●●' : '貼上金鑰' });
  keyEl.addEventListener('input', () => { form.api_key = keyEl.value; });
  keyEl.addEventListener('change', () => { form.api_key = keyEl.value; });
  const readKey = () => { if (keyEl.value) form.api_key = keyEl.value; };  // 自動填入或貼上沒觸發 input 時，儲存／測試前再讀一次
  const draw = () => {
    const p = st.providers[form.provider];
    fill(body,
      h('div', { class: 'field' }, h('label', { for: 's-prov' }, '服務'), h('select', { id: 's-prov', onChange: (e) => { form.provider = e.target.value; form.base_url = st.providers[form.provider].base_url; form.model = ''; models.list = []; models.note = ''; models.custom = false; draw(); loadModels(); } },
        Object.entries(st.providers).map(([k, v]) => h('option', { value: k, selected: k === form.provider }, v.label)))),
      form.provider === 'demo' ? h('div', { class: 'note' }, '示範模式不連線，回覆是固定規則產生的示意資料，只用來看畫面。要真的測 prompt，請選一個服務並填金鑰。') : [
        h('div', { class: 'field' }, h('label', { for: 's-model' }, '模型 ', h('span', {}, models.loading ? '讀清單中…' : models.list.length ? `${models.list.length} 個可選${models.live ? '' : '（備用清單）'}` : '')),
          h('div', { class: 'row', style: 'gap:8px;flex-wrap:nowrap' },
            models.list.length && !models.custom
              ? h('select', { id: 's-model', onChange: (e) => { if (e.target.value === '__custom__') { models.custom = true; draw(); document.getElementById('s-model')?.focus(); } else form.model = e.target.value; } },
                  !form.model ? h('option', { value: '' }, '（選一個模型）') : null,
                  [...new Set([form.model, ...models.list].filter(Boolean))].map((m) => h('option', { value: m, selected: m === form.model }, m)),
                  h('option', { value: '__custom__' }, '自己輸入其他名稱…'))
              : h('input', { id: 's-model', autocomplete: 'off', value: form.model, placeholder: p.model || '例如 gpt-4o-mini', onInput: (e) => { form.model = e.target.value; } }),
            h('button', { class: 'btn sm', disabled: models.loading, onClick: () => { models.custom = false; loadModels(); } }, '更新清單')),
          models.note ? h('div', { class: 'note bad-t' }, '讀不到即時清單：' + models.note) : null,
          form.provider === 'openrouter' ? h('div', { class: 'note' }, '模型名稱要連廠商一起寫，例如 anthropic/claude-sonnet-5.5；金鑰在 openrouter.ai/keys 申請。') : null),
        h('div', { class: 'field' }, h('label', { for: 's-key' }, 'API 金鑰（不顯示明碼）'),
          h('div', { class: 'row', style: 'gap:10px;flex-wrap:nowrap' },
            keyEl,
            st.key_saved ? chip('guard', '已儲存') : null),
          h('div', { class: 'note' }, '金鑰只存在這台電腦的 data/settings.json（權限 600），畫面不會再顯示它。')),
        h('details', { class: 'sec' }, h('summary', {}, '進階（回答上限、思考上限、思考強度）'),
          h('div', { class: 'field', style: 'margin-top:8px' }, h('label', { for: 's-max' }, '回答上限（max tokens）'), h('input', { id: 's-max', type: 'number', min: 100, max: 64000, step: 100, value: form.max_tokens, onInput: (e) => { form.max_tokens = e.target.value; } })),
          h('div', { class: 'field', style: 'margin-top:8px' }, h('label', { for: 's-think' }, '思考上限（0 = 不思考）'), h('input', { id: 's-think', type: 'number', min: 0, max: 64000, step: 256, value: form.thinking_budget, onInput: (e) => { form.thinking_budget = e.target.value; } }),
            h('div', { class: 'note' }, form.provider === 'anthropic' ? '開思考時至少 1024；回答上限會自動比思考上限多留 1024。' : '給了思考上限，就不會再用「思考強度」。')),
          h('div', { class: 'field', style: 'margin-top:8px' }, h('label', { for: 's-effort' }, '思考強度'),
            h('select', { id: 's-effort', onChange: (e) => { form.effort = e.target.value; } }, [['', '不指定'], ['low', '低'], ['medium', '中'], ['high', '高']].map(([v, l]) => h('option', { value: v, selected: v === form.effort }, l))),
            form.provider === 'anthropic' ? h('div', { class: 'note' }, 'Anthropic 直連請用「思考上限」；這個選項在這裡不會送出。') : null),
          h('div', { class: 'field', style: 'margin-top:8px' }, h('label', { for: 's-url' }, 'base URL'), h('input', { id: 's-url', value: form.base_url, onInput: (e) => { form.base_url = e.target.value; } })),
          st.key_saved ? h('button', { class: 'btn sm danger', style: 'margin-top:10px', onClick: async () => { S.server.settings = await api('/api/settings', { clear_key: true }); m.close(); render(); toast('已清除金鑰'); } }, '清除已儲存的金鑰') : null)],
      status);
  };
  const loadModels = async () => {
    if (form.provider === 'demo') { models.list = []; models.note = ''; return draw(); }
    models.loading = true; draw();
    try {
      const r = await api(`/api/models?provider=${encodeURIComponent(form.provider)}&base_url=${encodeURIComponent(form.base_url)}`);
      models.list = r.models || []; models.live = !!r.live; models.note = r.note || '';
      if (!form.model && models.list.includes(st.providers[form.provider].model)) form.model = st.providers[form.provider].model;  // 只在清單裡真的有這個模型時才預選
    } catch (e) { models.list = []; models.note = e.message; }
    models.loading = false; draw();
  };
  draw();
  loadModels();
  const test = h('button', { class: 'btn', onClick: async () => {
    readKey(); status.textContent = '連線中…'; status.className = 'note';
    const r = await api('/api/settings/test', form);
    if (r.ok) { status.textContent = `連線成功（${r.seconds} 秒）`; status.className = 'note ok-t'; }
    else { status.textContent = '連線失敗：' + r.message; status.className = 'note bad-t'; }
  } }, '測試連線');
  const m = openModal({ title: 'AI 模型設定', size: 'sm', body,
    footer: [test, h('span', { class: 'grow' }), h('button', { class: 'btn', onClick: () => m.close() }, '取消'),
      h('button', { class: 'btn primary', onClick: async () => { try { readKey(); const wantKey = !!form.api_key; S.server.settings = await api('/api/settings', form); if (wantKey && !S.server.settings.key_saved) throw new Error('金鑰沒有存進去，請再貼一次'); m.close(); render(); toast('已儲存'); } catch (e) { status.textContent = e.message; status.className = 'note bad-t'; } } }, '儲存')] });
}

// ───────────── 試跑欄位（tag） ─────────────
// 在模型輸出的 observations 多加欄位：會同時改「說明給模型的格式文字」和「嚴格 JSON schema」，每一輪都檢查有沒有回、型別對不對。
// 只在工作台試：A 邊（檔案原本的）不加；後端的 Observations 是 strict，要正式加得另外改契約。
const TAG_TYPE = { bool: '是／否', enum: '列舉', text: '文字' };
function openTags() {
  const draft = S.tags.map((t) => ({ ...t, values: (t.values || []).join('、') }));
  const list = h('div', { style: 'display:flex;flex-direction:column;gap:14px' });
  const err = h('div', { class: 'note bad-t', role: 'alert' });
  const draw = () => list.replaceChildren(...draft.map((t, i) => h('div', { class: 'tagrow' },
    h('input', { type: 'text', value: t.name, placeholder: 'tag 名稱，如 needs_example', 'aria-label': 'tag 名稱', onInput: (e) => { t.name = e.target.value; } }),
    h('select', { 'aria-label': '類型', onChange: (e) => { t.type = e.target.value; draw(); } }, Object.entries(TAG_TYPE).map(([k, l]) => h('option', { value: k, selected: t.type === k }, l))),
    t.type === 'enum' ? h('input', { type: 'text', value: t.values, placeholder: '選項，用頓號分隔：高、中、低', 'aria-label': '選項', onInput: (e) => { t.values = e.target.value; } }) : h('span', { class: 'note' }, t.type === 'bool' ? 'true／false' : '一段文字'),
    h('button', { class: 'btn sm', onClick: () => { draft.splice(i, 1); draw(); } }, '刪除'),
    h('input', { class: 'full', type: 'text', value: t.desc, placeholder: '什麼時候標？（會寫進給模型的格式說明）', 'aria-label': '說明', onInput: (e) => { t.desc = e.target.value; } }))),
    draft.length ? null : h('div', { class: 'note' }, '還沒有試跑欄位。'),
    h('div', {}, h('button', { class: 'btn sm', disabled: draft.length >= 8, onClick: () => { draft.push({ name: '', type: 'bool', values: '', desc: '' }); draw(); } }, '＋ 加一個欄位')));
  draw();
  const m = openModal({ title: '試跑欄位（tag）', size: 'md', body: h('div', { style: 'display:flex;flex-direction:column;gap:12px' },
    h('div', { class: 'note' }, '加在模型輸出的 observations 裡。會同時改兩處：給模型看的輸出格式說明，和嚴格 JSON schema（模型被要求每個欄位都要回）。每一輪的結果會顯示在泡泡下方的標籤和「判定與檢查」；模型沒回或型別不對只會標出來，不算這輪失敗。'),
    h('div', { class: 'note' }, '只有「單次呼叫」和「整段重播」的 B 邊會加；A 邊是檔案原本的格式，所以兩邊並排時會看到 A 沒有這個欄位。'),
    list, err),
    footer: [h('span', { class: 'grow' }), h('button', { class: 'btn', onClick: () => m.close() }, '取消'),
      h('button', { class: 'btn primary', onClick: () => {
        const next = draft.map((t) => ({ name: t.name.trim(), type: t.type, values: t.type === 'enum' ? t.values.split(/[、,，]/).map((v) => v.trim()).filter(Boolean) : [], desc: t.desc.trim() }));
        const names = new Set(), bad = next.map((t) => {
          if (!/^[a-z][a-z0-9_]{0,39}$/.test(t.name)) return `「${t.name || '（空）'}」名稱要小寫英文、數字、底線，且以英文開頭`;
          if (names.has(t.name) || (S.server.obs_keys || []).includes(t.name)) return `「${t.name}」和別的欄位重複`;
          names.add(t.name);
          if (t.type === 'enum' && new Set(t.values).size < 2) return `「${t.name}」是列舉，至少要兩個不同的選項`;
          return '';
        }).find(Boolean);
        if (bad) { err.textContent = bad; return; }
        S.tags = next; localStorage.setItem('wb.tags', JSON.stringify(next)); m.close(); render(); toast(next.length ? `已設定 ${next.length} 個試跑欄位` : '已清除試跑欄位');
      } }, '儲存')] });
}

// ───────────── 寫回前確認 ─────────────
async function openWriteback() {
  const texts = Object.fromEntries(fileSegs().filter((s) => modified(s.id)).map((s) => [s.id, S.texts[s.id]]));
  const box = h('div', { class: 'note' }, '檢查中…');
  const foot = h('div', { style: 'display:contents' });
  const m = openModal({ title: '寫回前先檢查（自動執行）', size: 'md', body: box, footer: foot });
  const plan = await api('/api/writeback/plan', { texts });
  box.replaceWith(h('div', { style: 'display:flex;flex-direction:column;gap:14px' },
    h('div', { class: 'banner info', style: 'max-width:none' }, svg(ICON.alert, 20), h('div', { class: 'b' }, h('strong', {}, plan.writes_in_place ? '會直接改 prompt 根目錄裡的檔案' : '目前只會寫到工作台自己的 writeback 資料夾'),
      h('span', {}, plan.writes_in_place ? '改之前會先把原檔備份到 data/backups/。' : '想直接改原檔，要用 --write 重新啟動工作台。'))),
    h('div', { class: 'note' }, '打開這個畫面就自動執行，不用按按鈕；用的是服務啟動時同一套檢查（validate_programs）。'),
    plan.problems.length ? banner({ title: '不能寫回：服務啟動時就會失敗', errs: plan.problems }) : null,
    h('div', { style: 'display:flex;flex-direction:column;gap:6px' }, plan.checks.map((c) => h('div', { class: 'check' }, svg(c.ok ? ICON.check : ICON.x, 16), h('span', { class: 'd' }, c.label), h('span', { class: 'v ' + (c.ok ? 'ok-t' : 'bad-t') }, c.ok ? '通過' : '沒過')))),
    h('div', { class: 'note' }, '鐵則（L1、L2、ROUTER.json）和 socratic.md 也能改。改到的檔案會一起列在這裡，每個檔案各自有一份差異和檢查。'),
    plan.files.map((f) => h('details', { class: 'sec', open: plan.files.length === 1 }, h('summary', {}, f.title, h('span', { class: 'mono m' }, f.path), f.shared ? chip('gold', f.reach) : null, h('span', { class: 'm ml-auto' }, `＋${f.added} −${f.removed}`)),
      f.id === 'template' ? h('div', { class: 'note', style: 'margin:8px 0' }, '只改這一個欄位。檔案其他地方的格式、縮排、順序都原樣保留。') : null,
      h('pre', { class: 'code' }, f.diff.map((d) => h('div', { class: d.startsWith('+') ? 'ok-t' : d.startsWith('-') ? 'bad-t' : 'muted' }, d || ' '))))),
    h('div', { class: 'card', style: 'padding:12px 16px;gap:6px' },
      h('strong', {}, '寫回後，請在本機跑'),
      h('code', { class: 'mono', style: 'overflow-wrap:anywhere;font-size:13px' }, 'cd backend && pytest tests/classroom/test_prompt_validation.py tests/classroom/test_iron_rules.py tests/classroom/test_solo_programs.py tests/solo_activity'),
      h('div', { class: 'note' }, '寫回後就是一般的檔案修改：照常 commit、開 PR，CI 一樣會擋。工作台不會幫你 commit。'))));
  const go = h('button', { class: 'btn primary', disabled: !plan.ok, onClick: async () => {
    const r = await api('/api/writeback/apply', { texts });
    if (!r.ok) return toast('沒有寫入：' + (r.plan?.problems || []).join('、'));
    if (r.in_place) { for (const s of fileSegs()) S.orig[s.id] = S.texts[s.id]; }
    m.close(); render();
    openModal({ title: '寫回完成', size: 'sm', body: h('div', { style: 'display:flex;flex-direction:column;gap:8px' }, h('p', { style: 'margin:0' }, r.note), r.written.map((p) => h('div', { class: 'mono note', style: 'overflow-wrap:anywhere' }, p)), r.backup_dir ? h('div', { class: 'note' }, '備份：' + r.backup_dir) : null) });
  } }, '確認寫回');
  foot.replaceChildren(h('span', { class: 'grow note' }, plan.ok ? `${plan.files.length} 個檔案` : ''), h('button', { class: 'btn', onClick: () => m.close() }, '取消'), go);
}

// ───────────── 角色地圖 ─────────────
const PART = [['l1', '鐵則 L1（共通）', 'p-l1'], ['l2', '鐵則 L2（各角色）', 'p-l2'], ['method', '蘇格拉底方法', 'p-method'], ['template', '程式模板', 'p-template']];
function roleMapView() {
  const m = S.roleMap;
  if (!m) {
    if (!S.roleErr) api('/api/roles').then((r) => { S.roleMap = r; S.server.role_count = r.count; render(); }).catch((e) => { S.roleErr = e.message; render(); });
    return S.roleErr ? banner({ title: '讀不到角色地圖', errs: [S.roleErr, '如果剛更新過工作台，請重新啟動 server.py。'] }) : h('div', { class: 'note' }, '讀取角色中…');
  }
  const row = (r) => h('div', { class: 'rrow' + (r.current ? ' cur' : '') },
    h('div', { class: 'rhead' },
      h('div', { class: 'rname' }, h('strong', { class: 'mono' }, r.role), h('span', { class: 'mono note' }, r.schema || '（沒有 program）')),
      h('div', { class: 'bar', role: 'img', 'aria-label': PART.filter(([k]) => r.parts[k]).map(([k, l]) => `${l} ${fmt(r.parts[k])} 字`).join('，') },
        PART.filter(([k]) => r.parts[k]).map(([k, , c]) => h('i', { class: c, style: `width:${(r.parts[k] / m.max_total) * 100}%` }))),
      h('strong', { class: 'rtotal' }, fmt(r.total) + ' 字')),
    h('div', { class: 'row rmeta', style: 'gap:8px' }, h('span', { class: 'mono note' }, 'L2：' + r.l2), h('span', { class: 'note' }, '・　送出前檢查：'), r.checks.map((c) => h('span', { class: 'chip mono' }, c)),
      r.current ? h('span', { class: 'note ml-auto', style: 'color:var(--gold-ink);font-weight:700' }, '單次呼叫畫的就是這個 →') : null));
  const group = (g) => h('section', { class: 'card gcard' }, h('div', { class: 'row' }, h('h3', { style: 'margin:0;font-size:17px' }, g.title), h('span', { class: 'note' }, g.note)), g.roles.map(row));
  const shared = m.shared_l2.map((x) => `${x.roles.join(' 和 ')} 共用同一份 L2（${x.file}）`).join('；');
  return h('div', { style: 'display:flex;flex-direction:column;gap:18px' },
    h('div', { class: 'row', style: 'align-items:flex-end' },
      h('div', {}, h('h2', { style: 'margin:0;font-size:26px' }, `${m.count} 個 AI 角色，各由哪幾段組成`),
        h('p', { class: 'note', style: 'margin:6px 0 0;max-width:640px' }, '每個角色的 system prompt 都是「鐵則 L1 共通 ＋ 路由指定的 L2 ＋ 蘇格拉底方法 ＋ 程式模板」依序接起來。條的長度是各段的字數。')),
      h('div', { class: 'row legend ml-auto' }, PART.map(([, l, c]) => h('span', { class: 'row', style: 'gap:6px' }, h('i', { class: 'sw ' + c }), l)))),
    h('div', { class: 'cols2' },
      h('div', { class: 'col2' }, m.groups.filter((_, i) => i % 2 === 0).map(group)),
      h('div', { class: 'col2' }, m.groups.filter((_, i) => i % 2 === 1).map(group))),
    h('p', { class: 'note', style: 'max-width:760px' }, `字數全部由工作台讀 programs.json 與 skills/classroom 算出，不是手填。${shared ? shared + '。' : ''}${m.no_program.length ? `沒有 program 的 ${m.no_program.length} 個角色（${m.no_program.join('、')}）只有鐵則兩段。` : ''}`));
}

// ───────────── 整段重播 ─────────────
const R = S.replay;
async function replaySide(side, texts, line) {
  const conv = R[side];
  conv.push({ role: 'student', text: line });
  const entry = { role: 'tutor', pending: true };
  conv.push(entry); render();
  const res = await ask(texts, conv.slice(0, -1), undefined, side === 'A');
  delete entry.pending; entry.res = res;
}
const countOf = (side) => R[side].filter((m) => m.role === 'student').length;
/** 預設的下一句：和「對話」同一份台詞（suggestLine），沒有就空白，要自己輸入 */
const defaultLine = (side) => suggestLine(countOf(side));
const textsOf = (side) => (side === 'A' ? S.orig : S.texts);
/** 一次只送一輪：先左（A）、再右（B），一個回來再送下一個。 */
async function runTurn(sides, lineFor) {
  R.running = true; render();
  try { for (const side of sides) await replaySide(side, textsOf(side), lineFor(side)); }
  finally { R.running = false; render(); }
}
async function runScript() {  // 開始重播：重頭來，只送第 1 句（先 A 再 B），後面的等你按送出
  if (R.running) return;
  const first = suggestLine(0);
  if (!first) return toast('先在 context 填學生的第一個回答');
  R.A = []; R.B = []; R.sel = null; R.inA = R.inB = R.shared = '';
  await runTurn(['A', 'B'], () => first);
}
async function sendReplay() {  // 兩邊一起送（同步或選了泡泡）：先 A 再 B
  if (R.running) return;
  const shared = R.sel != null;
  const typed = (shared ? R.shared : (R.inA || R.inB)).trim();
  const line = typed || defaultLine('A');
  if (!line) return toast('這題沒有預設的下一句，請在框裡輸入學生要說的話');
  if (shared) { R.A = R.A.slice(0, R.sel + 1); R.B = R.B.slice(0, R.sel + 1); R.sel = null; }
  R.inA = R.inB = R.shared = '';
  await runTurn(['A', 'B'], () => line);
}
async function sendSide(side) {  // 沒勾同步：左邊的送出只送 A，右邊的只送 B
  if (R.running) return;
  const line = R['in' + side].trim() || defaultLine(side);
  if (!line) return toast('這題沒有預設的下一句，請在框裡輸入學生要說的話');
  R['in' + side] = '';
  await runTurn([side], () => line);
}
function setReplayInput(side, v) {
  R['in' + side] = v;
  if (!R.sync) return;
  const other = side === 'A' ? 'B' : 'A';
  R['in' + other] = v;
  const o = document.getElementById('rin-' + other);
  if (o && o.value !== v) { o.value = v; o.dispatchEvent(new Event('input')); }
}

function paneTurns(side) {
  return R[side].map((m, i) => {
    if (m.role === 'student') return h('div', { class: 'msg student' }, h('div', { class: 'av s' }, '生'), h('div', { class: 'msg-col' }, h('div', { class: 'bubble' }, m.text)));
    if (m.pending) return h('div', { class: 'msg' }, h('div', { class: 'av t' }, '蘇'), h('div', { class: 'bubble', role: 'status', style: 'display:flex;gap:10px;align-items:center' }, h('span', { class: 'spin' }), '等模型回覆…'));
    const res = m.res;
    return h('div', { class: 'msg' }, h('div', { class: 'av t' }, '蘇'), h('div', { class: 'msg-col' },
      res.parsed?.reply_text
        ? h('button', { class: 'bubble clickable' + (R.sel === i ? ' sel' : ''), style: 'font:inherit;border:2px solid transparent', title: '點一下：A、B 並排看這一輪，並從這輪接著重播', onClick: () => { R.sel = i; render(); openCompare(i); } }, res.parsed.reply_text)
        : h('div', { class: 'bubble', style: 'background:#fff;color:var(--muted);border:1px dashed var(--field-line)' }, '（這一輪沒有回覆）'),
      h('div', { class: 'row' }, tagsOf(res)),
      res.error ? banner({ title: res.error.message, errs: res.error.errors || [] }) : null));
  });
}

function replayView() {
  const n = editedCount();
  const sharedMode = R.sel != null;
  const pane = (side, label, sub) => h('section', { class: 'pane', 'aria-label': label },
    h('div', { class: 'ph' }, h('strong', {}, label), h('span', { class: 'note' }, sub)),
    h('div', { class: 'pb' }, R[side].length ? paneTurns(side) : h('div', { class: 'note', style: 'margin:auto' }, '按「開始重播」，這裡會依序出現每一輪。')),
    sharedMode ? null : h('div', { class: 'pf row', style: 'gap:10px;flex-wrap:nowrap' },
      ghostInput(R['in' + side], defaultLine(side), (v) => setReplayInput(side, v), () => (R.sync ? sendReplay() : sendSide(side)), R.running, 'rin-' + side),
      R.sync ? null : h('button', { class: 'btn primary', disabled: R.running, onClick: () => sendSide(side) }, '送出到 ' + side)));
  return h('div', { style: 'display:flex;flex-direction:column;gap:20px' },
    h('section', { class: 'card' }, h('div', { class: 'pad', style: 'display:flex;flex-direction:column;gap:12px' },
      h('div', { class: 'row' }, h('h2', {}, '整段重播'),
        h('span', { class: 'note' }, 'A：檔案目前的 prompt　B：你改過的 prompt（', n ? n + ' 段改過' : orderChanged() || S.extra.length ? '只調了順序／新增段落' : '還沒改', '）'),
        h('button', { class: 'btn sm ml-auto', 'aria-expanded': String(R.showScript), onClick: () => { R.showScript = !R.showScript; render(); } }, '學生台詞（' + (1 + followups().length) + ' 句）'),
        h('button', { class: 'btn primary', disabled: R.running, onClick: runScript }, R.running ? '送出中…' : R.A.length ? '重新開始（送第 1 句）' : '開始重播（送第 1 句）')),
      R.showScript ? h('div', { class: 'field' },
        h('label', { for: 'r-script' }, '第 2 句起的學生台詞，一行一句 ', h('span', {}, S.linesFrom ? '來自 ' + S.linesFrom : '這題沒有現成的台詞')),
        h('div', { class: 'note' }, '第 1 句固定是 context 的 answer：', S.ctx.answer || '（還沒有）'),
        h('textarea', { id: 'r-script', style: 'min-height:120px', onInput: (e) => { S.lines = e.target.value.split('\n').map((l) => l.trim()).filter(Boolean); S.linesFor = S.ctx.scenario; S.linesFrom = S.lines.length ? '你在這裡改的台詞' : ''; } }, followups().join('\n')),
        h('div', { class: 'note' }, '對話和這裡的灰字（Tab 採用）都用這一份；按送出才送下一輪。')) : null,
      !n && !orderChanged() && !S.extra.length ? banner({ kind: 'info', title: 'B 和 A 現在一模一樣', errs: ['先到「單次呼叫」改一段 prompt，再回來比；沒改也能重播，只是兩邊會很像。'], actions: [{ label: '去改 prompt', run: () => { S.view = 'single'; render(); } }] }) : null)),
    sharedMode ? h('div', { class: 'banner info', style: 'max-width:none;align-items:center' }, svg(ICON.alert, 20), h('div', { class: 'b' }, h('strong', {}, `已選第 ${Math.floor(R.sel / 2) + 1} 輪：A、B 共用一個輸入框，從這輪之後一起接`)),
      h('button', { class: 'btn sm ml-auto', onClick: () => { R.sel = null; render(); } }, '取消選取')) : null,
    h('div', { class: 'note' }, 'A、B 各自捲動；點任一則泡泡開「檢視」小視窗'),
    h('div', { class: 'panes' }, pane('A', 'A　檔案目前的 prompt', S.server.settings.provider === 'demo' ? '示範模式' : ''), pane('B', 'B　修改後的 prompt', n ? n + ' 段改過' : '')),
    sharedMode ? h('section', { class: 'card' }, h('div', { class: 'pad row', style: 'gap:10px' },
      ghostInput(R.shared, suggestLine(Math.floor(R.sel / 2) + 1), (v) => { R.shared = v; }, sendReplay, R.running, 'rin-shared'),
      h('button', { class: 'btn primary', disabled: R.running, onClick: sendReplay }, '送出'))) :
      h('div', { class: 'row' }, h('label', { class: 'row', style: 'gap:8px' }, h('input', { type: 'checkbox', checked: R.sync, onChange: (e) => { R.sync = e.target.checked; if (R.sync) R.inB = R.inA = R.inA || R.inB; render(); } }),
        R.sync ? '兩邊輸入同步；按「送出」一次送一輪' : '兩邊分開：左邊的框只送 A，右邊的框只送 B，內容不同步'),
        R.sync ? h('button', { class: 'btn primary ml-auto', disabled: R.running, onClick: sendReplay }, '送出') : h('span', { class: 'note ml-auto' }, '框留空就送預設的下一句（Tab 採用）')),
    compareTable());
}

function compareTable() {
  const ta = R.A.filter((m) => m.role === 'tutor' && m.res), tb = R.B.filter((m) => m.role === 'tutor' && m.res);
  const rows = Math.min(ta.length, tb.length);
  if (!rows) return null;
  const cell = (v, diff) => h('td', { class: diff ? 'diff' : '' }, v);
  const fails = (r) => (r.failed || []).concat(r.error?.kind === 'bad_format' ? ['格式'] : []).join('、') || '—';
  const body = [];
  for (let i = 0; i < rows; i++) {
    const a = ta[i].res, b = tb[i].res;
    const am = a.parsed?.move ?? '—', bm = b.parsed?.move ?? '—';
    const al = a.parsed?.reply_text.length ?? 0, bl = b.parsed?.reply_text.length ?? 0;
    body.push(h('tr', {}, h('td', {}, '第 ' + (i + 1) + ' 輪'), cell(am, am !== bm), cell(bm, am !== bm), cell(al + ' 字', al !== bl), cell(bl + ' 字', al !== bl), cell(fails(a), fails(a) !== fails(b)), cell(fails(b), fails(a) !== fails(b)),
      h('td', {}, h('button', { class: 'btn sm', onClick: () => openCompare((i) * 2 + 1) }, 'A、B 並排'))));
  }
  const diffs = body.filter((r) => r.querySelector('.diff')).length;
  return h('section', { class: 'card' }, h('div', { class: 'pad', style: 'display:flex;flex-direction:column;gap:10px' },
    h('div', { class: 'row' }, h('h2', {}, '逐輪對照'), h('span', { class: 'note' }, `${rows} 輪中有 ${diffs} 輪不一樣（黃底）。數字都是程式算的。`),
      R.A.some((m) => m.res?.demo) ? h('span', { class: 'tag-demo ml-auto' }, '示意資料') : null),
    h('table', { class: 'cmp' }, h('thead', {}, h('tr', {}, ['輪', 'A move', 'B move', 'A 字數', 'B 字數', 'A 沒過的檢查', 'B 沒過的檢查', ''].map((x) => h('th', {}, x)))), h('tbody', {}, body))));
}

function openCompare(convIndex) {
  // convIndex 是 conv 陣列裡 tutor 那筆的位置：每輪 = student + tutor，所以第 k 輪在 2k+1。
  const a = R.A[convIndex]?.res, b = R.B[convIndex]?.res;
  const col = (label, res) => h('div', { style: 'display:flex;flex-direction:column;gap:10px;min-width:0' },
    h('div', { class: 'row' }, h('strong', {}, label), res?.parsed ? chip('move', 'move：' + res.parsed.move) : null),
    res?.parsed ? h('div', { class: 'bubble', style: 'background:var(--green)' }, res.parsed.reply_text) : h('div', { class: 'note' }, '這一輪沒有回覆'),
    res?.error ? banner({ title: res.error.message, errs: res.error.errors || [] }) : null,
    rawView(res));
  openModal({ title: `A、B 並排・第 ${Math.floor(convIndex / 2) + 1} 輪`, size: 'lg',
    body: [h('div', { class: 'card', style: 'padding:14px 18px;gap:8px' }, h('div', { class: 'row' }, h('strong', {}, '判定：只列不一樣的')), diffJudge(a, b)),
      h('div', { class: 'panes' }, col('A　檔案目前的 prompt', a), col('B　修改後的 prompt', b))] });
}

// ───────────── 鍵盤 ─────────────
document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && S.view === 'single' && !document.querySelector('.scrim')) { e.preventDefault(); startTest(); }
});

boot().catch((e) => { $app.replaceChildren(h('main', {}, banner({ title: '工作台後端沒有回應', errs: [String(e)] }))); });
