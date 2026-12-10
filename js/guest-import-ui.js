/**
 * 匯入賓客名單頁：上傳 Excel／CSV 或貼上 → 選工作表與標題列 → 欄位對應 → 逐列預覽與修正 → 匯入 → 結果摘要。
 * 解析與檢查邏輯在 guest-import.js（純函式）；寫入用 data-service.importGuests（單一 transaction，匯入前自動備份）。
 */
import {
  IMPORT_FIELDS, parseDelimited, detectHeaderRow, autoMap, headerSignature, validateMapping,
  analyzeRows, evaluateItem, finalizeItems, countActions, buildImportPlan, templateRows,
} from './guest-import.js';
import { listGuests, listTables, importGuests } from './data-service.js';
import { tableLabel } from './model.js';
import { readSpreadsheet, writeWorkbook, pickFile } from './excel.js';
import { icon, toast, confirmDialog, sectionHead, optionList, withFocus } from './ui.js';
import { escapeHtml, fmtNumber, debounce } from './utils.js';
import { refreshIcons } from './vendor.js';

const MAPPING_KEY = 'wedding-desk:import-mappings';
const ACCEPT = '.xlsx,.xls,.csv,.tsv,.txt';

/** 記住手動調整過的欄位對應（依標題簽章；只是方便用，讀不到就用自動對應）。 */
function loadSavedMapping(sig, width) {
  try {
    const all = JSON.parse(localStorage.getItem(MAPPING_KEY) || '{}');
    const m = all[sig];
    const keys = new Set(IMPORT_FIELDS.map((f) => f.key));
    if (Array.isArray(m) && m.length === width && m.every((k) => k === '' || keys.has(k))) return m;
  } catch { /* 忽略 */ }
  return null;
}
function saveMapping(sig, mapping) {
  try {
    const all = JSON.parse(localStorage.getItem(MAPPING_KEY) || '{}');
    all[sig] = mapping;
    const entries = Object.entries(all).slice(-20); // 只保留最近 20 種格式
    localStorage.setItem(MAPPING_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch { /* 忽略 */ }
}

const STATUS = {
  ok: { icon: 'circle-check', label: '可匯入', cls: 'st-ok' },
  warn: { icon: 'circle-alert', label: '需確認', cls: 'st-warn' },
  error: { icon: 'circle-x', label: '有錯誤', cls: 'st-error' },
};
const ACTION_LABEL = { create: '新增', update: '更新既有', skip: '略過', error: '不匯入' };
const FIELD_ORDER = ['name', 'side', 'group', 'expectedCount', 'table', 'aliases', 'note'];
const FIELD_LABEL = Object.fromEntries(IMPORT_FIELDS.map((f) => [f.key, f.label]));

export async function render(view, ctx) {
  /** 頁面狀態 */
  const st = {
    source: null,      // { fileName, encoding?, sheets }
    sheetIdx: 0,
    headerIndex: -1,
    mapping: [],
    items: [],
    skipped: null,
    filter: 'all',
    editing: new Set(), // 正在修改的列（line）
    existingGuests: [],
    tables: [],
    result: null,
  };
  ctx.setLeaveGuard(() => st.items.length > 0 && !st.result);

  view.innerHTML = '<div class="page stack" id="importPage"></div>';
  const page = view.querySelector('#importPage');

  const sheet = () => st.source?.sheets[st.sheetIdx];
  const width = () => Math.max(0, ...(sheet()?.rows.slice(0, 50).map((r) => r.length) || [0]));

  async function loadExisting() {
    [st.existingGuests, st.tables] = await Promise.all([listGuests(), listTables()]);
  }

  function setupSheet() {
    const sh = sheet();
    st.headerIndex = detectHeaderRow(sh.rows);
    applyHeader();
  }

  function currentHeaders() {
    const w = width();
    return st.headerIndex >= 0 ? Array.from({ length: w }, (_, i) => sheet().rows[st.headerIndex][i] ?? '') : Array(w).fill('');
  }

  function applyHeader() {
    const w = width();
    const headers = currentHeaders();
    const sig = headerSignature(headers);
    st.mapping = (st.headerIndex >= 0 && loadSavedMapping(sig, w)) || autoMap(headers);
    while (st.mapping.length < w) st.mapping.push('');
    analyze();
  }

  function analyze() {
    const sh = sheet();
    if (validateMapping(st.mapping).length) { st.items = []; st.skipped = null; return; }
    const r = analyzeRows(sh.rows, {
      headerIndex: st.headerIndex, mapping: st.mapping, firstLine: sh.firstLine,
      existingGuests: st.existingGuests, tables: st.tables,
    });
    st.items = r.items;
    st.skipped = r.skipped;
    st.editing.clear();
  }

  /* ---------- 畫面 ---------- */

  function sourceHtml() {
    return `
      <section class="card">
        ${sectionHead('1. 選擇名單來源', '檔案只在這台機器的瀏覽器內讀取，不會上傳')}
        <div class="import-sources">
          <div class="drop-zone" id="dropZone" tabindex="0" role="button" aria-describedby="dropHelp">
            ${icon('file-spreadsheet')}
            <strong>選擇 Excel 檔，或拖曳到這裡</strong>
            <span id="dropHelp" class="small muted">支援 .xlsx、.xls、.csv（UTF-8 或 Big5）</span>
          </div>
          <div class="paste-box">
            <label class="field-label" for="pasteArea">或從 Excel 複製儲存格貼上</label>
            <textarea id="pasteArea" rows="5" placeholder="在 Excel 選取範圍（含標題列）→ Ctrl+C → 在這裡 Ctrl+V"></textarea>
            <div class="row between wrap">
              <button type="button" class="btn btn-secondary btn-sm" data-action="template">${icon('download')}下載名單範本.xlsx</button>
              <button type="button" class="btn btn-primary btn-sm" data-action="paste">${icon('clipboard-paste')}解析貼上的內容</button>
            </div>
          </div>
        </div>
        ${st.source ? `<p class="small secondary mt-4">${icon('file-check')} 目前：<strong>${escapeHtml(st.source.fileName)}</strong>${st.source.encoding ? `（${escapeHtml(st.source.encoding)}）` : ''}</p>` : ''}
      </section>`;
  }

  function mappingHtml() {
    const sh = sheet();
    const w = width();
    const errs = validateMapping(st.mapping);
    const samples = sh.rows.slice(st.headerIndex + 1).filter((r) => r.some((c) => String(c).trim())).slice(0, 3);
    const headerOptions = [{ value: '-1', label: '沒有標題列（第一列就是資料）' },
      ...sh.rows.slice(0, 10).map((r, i) => ({ value: String(i), label: `第 ${sh.firstLine + i} 列：${r.filter(Boolean).slice(0, 4).join('、').slice(0, 40) || '（空白）'}` }))];
    return `
      <section class="card">
        ${sectionHead('2. 確認欄位', '系統已自動辨識，辨識錯的請用下拉選單修改；下次同格式的檔案會記住')}
        <div class="import-options">
          ${st.source.sheets.length > 1 ? `<div class="field">
            <label class="field-label" for="sheetSel">工作表</label>
            <select id="sheetSel">${optionList(st.source.sheets.map((s, i) => ({ value: String(i), label: `${s.name}（${s.rows.length} 列）` })), String(st.sheetIdx))}</select>
          </div>` : ''}
          <div class="field field-wide">
            <label class="field-label" for="headerSel">標題列</label>
            <select id="headerSel">${optionList(headerOptions, String(st.headerIndex))}</select>
          </div>
        </div>
        <div class="table-wrap mt-4">
          <table class="table map-table">
            <thead><tr><th scope="col">Excel 欄</th><th scope="col">標題</th><th scope="col">範例資料</th><th scope="col">對應到</th></tr></thead>
            <tbody>
              ${Array.from({ length: w }, (_, col) => `<tr>
                <td class="num">${escapeHtml(colName(col))}</td>
                <td>${escapeHtml(st.headerIndex >= 0 ? sh.rows[st.headerIndex][col] ?? '' : '—')}</td>
                <td class="sample-cell">${escapeHtml(samples.map((r) => r[col] ?? '').filter(Boolean).join('、') || '—')}</td>
                <td><select data-map="${col}" aria-label="第 ${escapeHtml(colName(col))} 欄對應到">
                  ${optionList([{ value: '', label: '（不匯入）' }, ...IMPORT_FIELDS.map((f) => ({ value: f.key, label: f.label + (f.required ? '（必填）' : '') }))], st.mapping[col])}
                </select></td>
              </tr>`).join('')}
            </tbody>
          </table>
        </div>
        ${errs.length ? `<div class="callout callout-warning mt-4" role="alert">${icon('triangle-alert')}<div>${errs.map(escapeHtml).join('<br>')}</div></div>` : ''}
      </section>`;
  }

  function filteredItems() {
    const f = st.filter;
    if (f === 'all') return st.items;
    if (f === 'warn' || f === 'error') return st.items.filter((it) => it.status === f);
    return st.items.filter((it) => it.action === f);
  }

  function itemRow(it) {
    const s = STATUS[it.status];
    const editing = st.editing.has(it.line) || it.status === 'error';
    const cell = (k) => {
      if (!(k in it.values)) return '<td class="muted">—</td>';
      if (editing) return `<td><input type="text" class="cell-input" data-edit="${it.line}" data-key="${k}" value="${escapeHtml(it.values[k])}" aria-label="第 ${it.line} 列 ${FIELD_LABEL[k]}"${it.errors[k === 'table' ? 'table' : k] ? ' aria-invalid="true"' : ''}></td>`;
      // 顯示整理後的值（「2人」→ 2、「男」→ 男方、「第3桌」→ 第 3 桌）
      let shown = it.values[k];
      if (k === 'table') shown = it.tableName ? tableLabel(it.tableName) : '';
      else if (k === 'side') shown = it.draft.side || it.values.side;
      else if (k === 'expectedCount' && typeof it.draft.expectedCount === 'number') shown = String(it.draft.expectedCount);
      else if (k === 'aliases') shown = it.draft.aliases.join('、');
      return `<td${k === 'expectedCount' ? ' class="num"' : ''}>${escapeHtml(shown || '')}</td>`;
    };
    const problems = [...Object.values(it.errors), ...it.warnings];
    const infos = it.infos || [];
    const changes = it.action === 'update' && it.changes.length
      ? `<div class="small secondary">將更新：${it.changes.map((c) => `${escapeHtml(c.label)} ${escapeHtml(c.from ?? '（空白）')} → ${escapeHtml(c.to)}`).join('；')}</div>` : '';
    return `<tr class="imp-${it.status}${it.action === 'skip' ? ' imp-skip' : ''}">
      <td class="num">${it.line}</td>
      <td><span class="imp-status ${s.cls}">${icon(s.icon)}${s.label}</span></td>
      ${FIELD_ORDER.map(cell).join('')}
      <td>${it.allowed.length > 1
        ? `<select data-action-for="${it.line}" aria-label="第 ${it.line} 列處理方式">${optionList(it.allowed.map((a) => ({ value: a, label: ACTION_LABEL[a] })), it.action)}</select>`
        : `<span class="small">${ACTION_LABEL[it.action]}</span>`}</td>
      <td class="problem-cell">${problems.length ? `<ul class="problem-list">${problems.map((p) => `<li>${escapeHtml(p)}</li>`).join('')}</ul>` : ''}${changes}
        ${infos.length ? `<div class="small muted">${infos.map(escapeHtml).join('；')}</div>` : ''}
        ${it.status !== 'error' ? `<button type="button" class="btn btn-ghost btn-sm" data-toggle-edit="${it.line}">${editing ? '完成' : '修改'}</button>` : ''}</td>
    </tr>`;
  }

  function previewHtml() {
    if (!st.skipped) return '';
    const c = countActions(st.items);
    const total = c.create + c.update;
    const sk = st.skipped;
    const skippedText = [sk.blank && `空白列 ${sk.blank}`, sk.header && `重複的標題列 ${sk.header}`, sk.total && `合計列 ${sk.total}`].filter(Boolean).join('、');
    const chips = [
      ['all', `全部 ${st.items.length}`], ['create', `新增 ${c.create}`], ['update', `更新 ${c.update}`],
      ['skip', `略過 ${c.skip}`], ['warn', `需確認 ${st.items.filter((i) => i.status === 'warn').length}`], ['error', `有錯誤 ${c.error}`],
    ];
    const list = filteredItems();
    return `
      <section class="card flush">
        ${sectionHead('3. 預覽與確認', '有錯誤的列可以直接修改；需確認的列請選擇處理方式')}
        <div class="toolbar">
          <div class="segmented wrap" role="group" aria-label="顯示篩選">
            ${chips.map(([k, label]) => `<button type="button" data-filter="${k}" class="${st.filter === k ? 'active' : ''}" aria-pressed="${st.filter === k}">${escapeHtml(label)}</button>`).join('')}
          </div>
          ${skippedText ? `<span class="small muted">已自動略過：${escapeHtml(skippedText)}</span>` : ''}
        </div>
        ${list.length ? `<div class="table-wrap import-preview">
          <table class="table">
            <thead><tr><th scope="col" class="num">列</th><th scope="col">狀態</th>
              ${FIELD_ORDER.map((k) => `<th scope="col">${escapeHtml(FIELD_LABEL[k])}</th>`).join('')}
              <th scope="col">處理</th><th scope="col">說明</th></tr></thead>
            <tbody>${list.map(itemRow).join('')}</tbody>
          </table>
        </div>` : '<div class="empty-state compact"><p>沒有符合篩選條件的列。</p></div>'}
        <div class="import-actions">
          <span class="small secondary">${c.error ? `${c.error} 列有錯誤，修正前不會匯入。` : '匯入前會自動備份目前的名單。'}</span>
          <button type="button" class="btn btn-primary" data-action="import" ${total ? '' : 'disabled'}>
            ${icon('upload')}匯入 ${fmtNumber(total)} 位（新增 ${fmtNumber(c.create)}、更新 ${fmtNumber(c.update)}）
          </button>
        </div>
      </section>`;
  }

  async function resultHtml() {
    const r = st.result;
    const [guests, tables] = await Promise.all([listGuests(), listTables()]);
    const perTable = tables.map((t) => {
      const list = guests.filter((g) => g.tableId === t.id);
      const people = list.reduce((a, g) => a + (g.expectedCount ?? 1), 0);
      return { t, n: list.length, people, over: people > t.capacity };
    });
    const unseated = guests.filter((g) => !g.tableId).length;
    return `
      <section class="card">
        <div class="result-head">${icon('circle-check')}<h2>匯入完成</h2></div>
        <dl class="dl mt-4">
          <div><dt>新增</dt><dd>${fmtNumber(r.created)} 位</dd></div>
          <div><dt>更新</dt><dd>${fmtNumber(r.updated)} 位</dd></div>
          <div><dt>略過／未匯入</dt><dd>${fmtNumber(r.skipped)} 列</dd></div>
          <div><dt>新建立的桌次</dt><dd>${r.tablesCreated.length ? escapeHtml(r.tablesCreated.map(tableLabel).join('、')) : '無'}</dd></div>
          <div><dt>名單總數</dt><dd>${fmtNumber(guests.length)} 位</dd></div>
          <div><dt>未安排座位</dt><dd>${fmtNumber(unseated)} 位</dd></div>
        </dl>
      </section>
      ${perTable.length ? `<section class="card flush">
        ${sectionHead('各桌人數', '人數依「預計人數」加總（沒填的算 1 位）')}
        <div class="table-wrap"><table class="table">
          <thead><tr><th scope="col">桌次</th><th scope="col" class="num">賓客筆數</th><th scope="col" class="num">預計人數</th><th scope="col" class="num">座位數</th><th scope="col">狀態</th></tr></thead>
          <tbody>${perTable.map((x) => `<tr>
            <td>${escapeHtml(tableLabel(x.t.name))}</td><td class="num">${x.n}</td><td class="num">${x.people}</td><td class="num">${x.t.capacity}</td>
            <td>${x.over ? `<span class="badge badge-warning">${icon('triangle-alert')}超過 ${x.people - x.t.capacity} 位</span>` : '<span class="badge badge-success">正常</span>'}</td>
          </tr>`).join('')}</tbody>
        </table></div>
      </section>` : ''}
      <div class="form-actions-bar">
        <button type="button" class="btn btn-secondary" data-action="again">${icon('file-spreadsheet')}再匯入一份</button>
        <a class="btn btn-primary" href="#/guests">${icon('users')}查看賓客名單</a>
      </div>`;
  }

  async function draw() {
    if (st.result) {
      page.innerHTML = await resultHtml();
    } else {
      page.innerHTML = sourceHtml() + (st.source ? mappingHtml() + previewHtml() : '');
    }
    refreshIcons();
  }
  const redraw = () => withFocus(draw);

  /* ---------- 載入資料 ---------- */

  async function useSource(source) {
    await loadExisting();
    st.source = source;
    st.sheetIdx = 0;
    st.filter = 'all';
    st.result = null;
    setupSheet();
    await draw();
    page.querySelectorAll('.card')[1]?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    if (!st.items.length && !validateMapping(st.mapping).length) toast('這份資料沒有可匯入的列', 'warning');
  }

  async function loadFile(file) {
    if (!file) return;
    try {
      await useSource(await readSpreadsheet(file));
      toast(`已讀取「${file.name}」`, 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  /* ---------- 事件 ---------- */

  page.addEventListener('click', async (e) => {
    const drop = e.target.closest('#dropZone');
    if (drop) { loadFile(await pickFile(ACCEPT)); return; }
    const filterBtn = e.target.closest('[data-filter]');
    if (filterBtn) { st.filter = filterBtn.dataset.filter; redraw(); return; }
    const tgl = e.target.closest('[data-toggle-edit]');
    if (tgl) {
      const line = Number(tgl.dataset.toggleEdit);
      if (st.editing.has(line)) st.editing.delete(line); else st.editing.add(line);
      redraw();
      return;
    }
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    if (action === 'template') {
      try {
        writeWorkbook('賓客名單範本.xlsx', [{ name: '賓客名單', rows: templateRows(), widths: [14, 8, 10, 8, 8, 18, 30] }]);
      } catch (err) { toast(err.message, 'error'); }
    } else if (action === 'paste') {
      const text = page.querySelector('#pasteArea').value;
      if (!text.trim()) { toast('請先貼上 Excel 的內容', 'warning'); return; }
      await useSource({ fileName: '貼上的內容', sheets: [{ name: '貼上的內容', rows: parseDelimited(text), firstLine: 1 }] });
    } else if (action === 'import') {
      const c = countActions(st.items);
      const warnCount = st.items.filter((i) => i.status === 'warn' && (i.action === 'create' || i.action === 'update')).length;
      const ok = await confirmDialog({
        title: `匯入 ${c.create + c.update} 位賓客？`,
        message: `新增 ${c.create} 位、更新 ${c.update} 位、略過 ${c.skip + c.error} 列。${warnCount ? `其中 ${warnCount} 列標示「需確認」，請確定已看過。` : ''}匯入前會自動備份目前的名單。`,
        confirmText: '確定匯入',
      });
      if (!ok) return;
      btn.disabled = true;
      try {
        const res = await importGuests(buildImportPlan(st.items));
        st.result = { ...res, skipped: c.skip + c.error };
        if (st.headerIndex >= 0) saveMapping(headerSignature(currentHeaders()), st.mapping);
        toast(`已匯入：新增 ${res.created} 位、更新 ${res.updated} 位`, 'success');
        await draw();
        window.scrollTo(0, 0);
      } catch (err) {
        btn.disabled = false;
        toast(err.message, 'error');
      }
    } else if (action === 'again') {
      st.source = null; st.items = []; st.skipped = null; st.result = null;
      await draw();
    }
  });

  page.addEventListener('keydown', async (e) => {
    if (e.target.id === 'dropZone' && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      loadFile(await pickFile(ACCEPT));
    }
  });
  page.addEventListener('dragover', (e) => {
    const zone = e.target.closest('#dropZone');
    if (!zone) return;
    e.preventDefault();
    zone.classList.add('is-over');
  });
  page.addEventListener('dragleave', (e) => e.target.closest('#dropZone')?.classList.remove('is-over'));
  page.addEventListener('drop', (e) => {
    const zone = e.target.closest('#dropZone');
    if (!zone) return;
    e.preventDefault();
    zone.classList.remove('is-over');
    loadFile(e.dataTransfer.files?.[0]);
  });

  page.addEventListener('change', (e) => {
    const t = e.target;
    if (t.id === 'sheetSel') { st.sheetIdx = Number(t.value); setupSheet(); redraw(); }
    else if (t.id === 'headerSel') { st.headerIndex = Number(t.value); applyHeader(); redraw(); }
    else if (t.matches('[data-map]')) { st.mapping[Number(t.dataset.map)] = t.value; analyze(); redraw(); }
    else if (t.matches('[data-action-for]')) {
      const line = Number(t.dataset.actionFor);
      st.items = finalizeItems(st.items.map((it) => (it.line === line ? { ...it, userAction: t.value } : it)));
      redraw();
    }
  });

  // 預覽中修改內容：停止輸入後重新檢查該列（並重新判斷檔案內同名）
  const reevaluate = debounce(() => {
    st.items = finalizeItems(st.items.map((it) => (it.dirty
      ? { ...evaluateItem({ line: it.line, values: it.values, userAction: it.userAction }, { existingGuests: st.existingGuests, tables: st.tables }) }
      : it)));
    redraw();
  }, 400);
  page.addEventListener('input', (e) => {
    const t = e.target;
    if (!t.matches('[data-edit]')) return;
    const line = Number(t.dataset.edit);
    const it = st.items.find((x) => x.line === line);
    if (!it) return;
    it.values = { ...it.values, [t.dataset.key]: t.value };
    it.dirty = true;
    st.editing.add(line);
    reevaluate();
  });

  await loadExisting();
  await draw();
  return () => reevaluate.cancel();
}

/** 0 → A、25 → Z、26 → AA */
function colName(i) {
  let s = '';
  let n = i + 1;
  while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s;
}
