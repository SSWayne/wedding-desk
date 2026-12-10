/**
 * 桌次：座位總覽（預計／座位／已到、狀態）、新增（單桌或一次多桌）、修改、刪除、列印座位表、匯出 Excel。
 * 賓客要換桌請到賓客名單（可批次指定桌次）。
 */
import { listGuests, listTables, listRecords, createTable, createTables, updateTable, deleteTable } from './data-service.js';
import { tableLabel } from './model.js';
import { tableOccupancy, TABLE_STATUS } from './seating.js';
import { compareZhuyin } from './phonetic.js';
import { DEFAULT_TABLE_CAPACITY, TABLE_CAPACITY_MAX, TABLE_NAME_MAX, NOTE_MAX } from './constants.js';
import { loadSettings } from './settings.js';
import { icon, toast, confirmDialog, emptyState, kpiCard, withFocus } from './ui.js';
import { escapeHtml, fmtNumber, fmtDate } from './utils.js';
import { writeWorkbook, stamp } from './excel.js';
import { refreshIcons } from './vendor.js';

const FILTERS = [
  { key: 'all', label: '全部', test: () => true },
  { key: 'free', label: '有空位', test: (r) => r.free > 0 },
  { key: 'over', label: '超過座位', test: (r) => r.over },
  { key: 'empty', label: '空桌', test: (r) => r.status === 'empty' },
];
const NAMES_SHOWN = 14;

const state = { filter: 'all' };

export async function render(view, ctx) {
  view.innerHTML = '<div class="page stack" id="tablesPage"></div>';
  const page = view.querySelector('#tablesPage');
  let occ = null;
  /** 新增表單：null＝關閉；{ mode: 'one'|'many', values, errors } */
  let adding = null;
  /** 正在編輯的桌：{ id, values, errors } */
  let editing = null;

  async function load() {
    const [guests, tables, records] = await Promise.all([listGuests(), listTables(), listRecords()]);
    occ = tableOccupancy({ guests, tables, records });
    if (editing && !occ.rows.some((r) => r.table.id === editing.id)) editing = null;
  }

  function dirty() {
    return Boolean(adding || editing);
  }
  ctx.setLeaveGuard(dirty);

  /* ---------- 版面 ---------- */

  function kpis() {
    const t = occ.totals;
    return `<div class="kpi-grid">
      ${kpiCard({ label: '桌數', value: `${fmtNumber(t.tables)}<span class="unit">桌</span>`, foot: t.overTables ? `${t.overTables} 桌超過座位數` : '', iconName: 'armchair' })}
      ${kpiCard({ label: '座位', value: `${fmtNumber(t.capacity)}<span class="unit">位</span>`, foot: `已安排預計 ${fmtNumber(t.expected)} 位・空 ${fmtNumber(t.free)} 位`, iconName: 'users' })}
      ${kpiCard({ label: '未安排座位', value: `${fmtNumber(t.unassigned)}<span class="unit">位賓客</span>`, foot: t.unassigned ? `約 ${fmtNumber(t.unassignedExpected)} 人` : '全部都已安排', iconName: 'user-round-x' })}
      ${kpiCard({ label: '已到', value: `${fmtNumber(t.arrived)}<span class="unit">人</span>`, foot: `已安排桌次的賓客`, iconName: 'user-check' })}
    </div>`;
  }

  function fieldErr(errors, k, id) {
    return errors?.[k] ? `<span class="field-error" id="${id}">${escapeHtml(errors[k])}</span>` : '';
  }
  function invalid(errors, k, id) {
    return errors?.[k] ? ` aria-invalid="true" aria-describedby="${id}"` : '';
  }

  function addFormHtml() {
    if (!adding) return '';
    const v = adding.values;
    const e = adding.errors;
    const f = (k) => `field${e?.[k] ? ' has-error' : ''}`;
    const body = adding.mode === 'one' ? `
      <div class="form-grid">
        <div class="${f('name')}"><label class="field-label" for="a-name">桌名<span class="req">*</span></label>
          <input id="a-name" maxlength="${TABLE_NAME_MAX}" value="${escapeHtml(v.name)}" placeholder="例如：8、主桌、親友A"${invalid(e, 'name', 'ea-name')}>
          <span class="field-help">數字會顯示成「第 8 桌」</span>${fieldErr(e, 'name', 'ea-name')}</div>
        <div class="${f('capacity')}"><label class="field-label" for="a-capacity">座位數<span class="req">*</span></label>
          <input id="a-capacity" type="number" inputmode="numeric" min="1" max="${TABLE_CAPACITY_MAX}" value="${escapeHtml(v.capacity)}"${invalid(e, 'capacity', 'ea-capacity')}>${fieldErr(e, 'capacity', 'ea-capacity')}</div>
        <div class="${f('note')}"><label class="field-label" for="a-note">備註</label>
          <input id="a-note" maxlength="${NOTE_MAX}" value="${escapeHtml(v.note)}" placeholder="例如：靠舞台、兒童椅 2 張">${fieldErr(e, 'note', 'ea-note')}</div>
      </div>` : `
      <div class="form-grid">
        <div class="${f('from')}"><label class="field-label" for="a-from">從第幾桌<span class="req">*</span></label>
          <input id="a-from" type="number" inputmode="numeric" min="1" max="200" value="${escapeHtml(v.from)}"${invalid(e, 'from', 'ea-from')}>${fieldErr(e, 'from', 'ea-from')}</div>
        <div class="${f('to')}"><label class="field-label" for="a-to">到第幾桌<span class="req">*</span></label>
          <input id="a-to" type="number" inputmode="numeric" min="1" max="200" value="${escapeHtml(v.to)}"${invalid(e, 'to', 'ea-to')}>${fieldErr(e, 'to', 'ea-to')}</div>
        <div class="${f('capacity')}"><label class="field-label" for="a-capacity">每桌座位數<span class="req">*</span></label>
          <input id="a-capacity" type="number" inputmode="numeric" min="1" max="${TABLE_CAPACITY_MAX}" value="${escapeHtml(v.capacity)}"${invalid(e, 'capacity', 'ea-capacity')}>${fieldErr(e, 'capacity', 'ea-capacity')}</div>
      </div>
      <p class="field-help">已經存在的桌會自動略過。</p>`;
    return `
      <section class="card" aria-labelledby="addTitle">
        <div class="card-head">
          <div><h2 class="card-title" id="addTitle">新增桌次</h2></div>
          <div class="segmented" role="group" aria-label="新增方式">
            <button type="button" data-mode="one" class="${adding.mode === 'one' ? 'active' : ''}" aria-pressed="${adding.mode === 'one'}">單桌</button>
            <button type="button" data-mode="many" class="${adding.mode === 'many' ? 'active' : ''}" aria-pressed="${adding.mode === 'many'}">一次多桌</button>
          </div>
        </div>
        <form id="addForm" class="stack" novalidate>
          ${body}
          <div class="form-actions-bar">
            <button type="button" class="btn btn-secondary" data-action="add-cancel">取消</button>
            <button type="submit" class="btn btn-primary">${icon('check')}新增</button>
          </div>
        </form>
      </section>`;
  }

  function editHtml(r) {
    const v = editing.values;
    const e = editing.errors;
    const f = (k) => `field${e?.[k] ? ' has-error' : ''}`;
    return `
      <form class="table-card is-editing stack" data-edit-form="${escapeHtml(r.table.id)}" novalidate aria-label="修改${escapeHtml(tableLabel(r.table.name))}">
        <div class="${f('name')}"><label class="field-label" for="e-name">桌名</label>
          <input id="e-name" maxlength="${TABLE_NAME_MAX}" value="${escapeHtml(v.name)}"${invalid(e, 'name', 'ee-name')}>${fieldErr(e, 'name', 'ee-name')}</div>
        <div class="${f('capacity')}"><label class="field-label" for="e-capacity">座位數</label>
          <input id="e-capacity" type="number" inputmode="numeric" min="1" max="${TABLE_CAPACITY_MAX}" value="${escapeHtml(v.capacity)}"${invalid(e, 'capacity', 'ee-capacity')}>${fieldErr(e, 'capacity', 'ee-capacity')}</div>
        <div class="${f('note')}"><label class="field-label" for="e-note">備註</label>
          <input id="e-note" maxlength="${NOTE_MAX}" value="${escapeHtml(v.note)}">${fieldErr(e, 'note', 'ee-note')}</div>
        <div class="form-actions-bar">
          <button type="button" class="btn btn-sm btn-secondary" data-action="edit-cancel">取消</button>
          <button type="submit" class="btn btn-sm btn-primary">儲存</button>
        </div>
      </form>`;
  }

  function cardHtml(r) {
    if (editing?.id === r.table.id) return editHtml(r);
    const st = TABLE_STATUS[r.status];
    const pct = Math.min(100, Math.round((r.expected / r.table.capacity) * 100));
    const label = tableLabel(r.table.name);
    const names = r.guests.slice(0, NAMES_SHOWN);
    return `
      <article class="table-card status-${r.status}${r.over ? ' is-over' : ''}" aria-labelledby="t-${escapeHtml(r.table.id)}">
        <div class="table-card-head">
          <h3 id="t-${escapeHtml(r.table.id)}">${escapeHtml(label)}</h3>
          <span class="badge ${st.badge}">${st.label}</span>
          ${r.over ? '<span class="badge badge-danger">超過座位</span>' : ''}
        </div>
        <div class="seat-meter" role="img" aria-label="預計 ${r.expected} 位，座位 ${r.table.capacity} 位"><span style="--fill: ${pct}%"></span></div>
        <div class="table-card-nums">
          <span>預計 <strong>${fmtNumber(r.expected)}</strong>／${fmtNumber(r.table.capacity)} 座</span>
          <span class="${r.over ? 'text-danger' : 'muted'}">${r.free > 0 ? `空 ${r.free}` : r.free === 0 ? '坐滿' : `多 ${-r.free}`}</span>
          <span>已到 <strong>${fmtNumber(r.arrived)}</strong></span>
        </div>
        ${r.expectedMissing ? `<p class="small muted">${r.expectedMissing} 位沒填人數，以 1 位計算</p>` : ''}
        ${r.table.note ? `<p class="small">${icon('sticky-note')} ${escapeHtml(r.table.note)}</p>` : ''}
        ${r.guests.length ? `<ul class="table-names">${names.map((g) => `
          <li${occ.arrivals.get(g.id)?.records ? ' class="is-in"' : ''}><a href="#/guest-edit?id=${encodeURIComponent(g.id)}">${escapeHtml(g.name)}</a>${g.expectedCount > 1 ? `<span class="muted">×${g.expectedCount}</span>` : ''}${occ.arrivals.get(g.id)?.records ? `<span class="sr-only">（已到）</span>${icon('check')}` : ''}</li>`).join('')}
          ${r.guests.length > NAMES_SHOWN ? `<li class="muted">…等 ${r.guests.length} 位</li>` : ''}</ul>` : '<p class="small muted">還沒有安排賓客</p>'}
        <div class="table-card-actions">
          <a class="btn btn-sm btn-ghost" href="#/guests?table=${encodeURIComponent(r.table.id)}">${icon('list')}名單</a>
          <button type="button" class="btn btn-sm btn-ghost" data-action="edit" data-table="${escapeHtml(r.table.id)}" aria-label="修改${escapeHtml(label)}">${icon('pencil')}修改</button>
          <button type="button" class="btn btn-sm btn-ghost text-danger" data-action="delete" data-table="${escapeHtml(r.table.id)}" aria-label="刪除${escapeHtml(label)}">${icon('trash-2')}</button>
        </div>
      </article>`;
  }

  function unassignedHtml() {
    const list = occ.unassigned;
    if (!list.length) return '';
    return `
      <section class="card" aria-labelledby="unTitle">
        <div class="card-head">
          <div><h2 class="card-title" id="unTitle">未安排座位（${fmtNumber(list.length)} 位）</h2>
            <p class="card-sub">到賓客名單勾選後，用「指定桌次」一次安排</p></div>
          <a class="btn btn-sm btn-secondary" href="#/guests?table=none">${icon('list')}在名單中安排</a>
        </div>
        <ul class="table-names inline">${list.slice(0, 60).map((g) => `<li><a href="#/guest-edit?id=${encodeURIComponent(g.id)}">${escapeHtml(g.name)}</a>${g.expectedCount > 1 ? `<span class="muted">×${g.expectedCount}</span>` : ''}</li>`).join('')}
          ${list.length > 60 ? `<li class="muted">…等 ${list.length} 位</li>` : ''}</ul>
      </section>`;
  }

  function draw() {
    if (!occ.rows.length && !occ.unassigned.length && !adding) {
      page.innerHTML = `<div class="card">${emptyState({
        iconName: 'armchair', title: '還沒有桌次',
        text: '匯入名單時，名單中的桌號會自動建立桌次；也可以先一次建立 1–30 桌。',
        actionHtml: `<button type="button" class="btn btn-primary" data-action="add" data-mode="many">${icon('plus')}一次建立多桌</button>
          <a class="btn btn-secondary" href="#/guests-import">${icon('file-spreadsheet')}匯入 Excel 名單</a>`,
      })}</div>`;
      refreshIcons();
      return;
    }
    const counts = Object.fromEntries(FILTERS.map((f) => [f.key, occ.rows.filter(f.test).length]));
    const filter = FILTERS.find((f) => f.key === state.filter) || FILTERS[0];
    const rows = occ.rows.filter(filter.test);
    // 編輯中的桌不因篩選消失
    if (editing && !rows.some((r) => r.table.id === editing.id)) {
      const r = occ.rows.find((x) => x.table.id === editing.id);
      if (r) rows.push(r);
    }
    page.innerHTML = `
      <div class="page-intro">
        <p>每桌預計人數依賓客的「預計人數」加總；已到人數來自收禮台的報到紀錄。</p>
        <div class="page-actions">
          <button type="button" class="btn btn-secondary" data-action="export">${icon('download')}匯出 Excel</button>
          <button type="button" class="btn btn-secondary" data-action="print" data-by="table">${icon('printer')}列印（依桌次）</button>
          <button type="button" class="btn btn-secondary" data-action="print" data-by="name">${icon('printer')}列印（依姓名）</button>
          <button type="button" class="btn btn-primary" data-action="add">${icon('plus')}新增桌次</button>
        </div>
      </div>
      ${kpis()}
      ${addFormHtml()}
      <section class="card flush">
        <div class="toolbar">
          <div class="segmented wrap" role="group" aria-label="篩選桌次">
            ${FILTERS.map((f) => `<button type="button" data-filter="${f.key}" class="${f.key === filter.key ? 'active' : ''}" aria-pressed="${f.key === filter.key}">${f.label} ${counts[f.key]}</button>`).join('')}
          </div>
          <span class="small muted legend">${Object.values(TABLE_STATUS).filter((s) => s.label !== '空桌').map((s) => `<span class="badge ${s.badge}">${s.label}</span>`).join(' ')}</span>
        </div>
        ${rows.length ? `<div class="table-grid">${rows.map(cardHtml).join('')}</div>` : '<div class="empty-state compact"><p>沒有符合條件的桌次。</p></div>'}
      </section>
      ${unassignedHtml()}
      <div class="print-only" id="printArea" aria-hidden="true"></div>`;
    refreshIcons();
  }

  /* ---------- 新增 ---------- */

  function readAdd() {
    const f = page.querySelector('#addForm');
    if (!f || !adding) return;
    for (const el of f.querySelectorAll('input')) adding.values[el.id.slice(2)] = el.value;
  }

  async function submitAdd() {
    readAdd();
    const v = adding.values;
    try {
      if (adding.mode === 'one') {
        const t = await createTable({ name: v.name, capacity: v.capacity, note: v.note });
        toast(`已新增${tableLabel(t.name)}`, 'success');
      } else {
        const from = Number(v.from);
        const to = Number(v.to);
        const errors = {};
        if (!Number.isInteger(from) || from < 1 || from > 200) errors.from = '請輸入 1–200 的整數';
        if (!Number.isInteger(to) || to < 1 || to > 200) errors.to = '請輸入 1–200 的整數';
        else if (!errors.from && to < from) errors.to = '必須大於或等於起始桌號';
        else if (!errors.from && to - from >= 100) errors.to = '一次最多建立 100 桌';
        if (Object.keys(errors).length) { adding.errors = errors; redrawKeep(); focusInvalid(); return; }
        const raws = [];
        for (let n = from; n <= to; n++) raws.push({ name: String(n), capacity: v.capacity });
        const res = await createTables(raws);
        toast(`已新增 ${res.created.length} 桌${res.skipped.length ? `，略過已存在的 ${res.skipped.length} 桌` : ''}`, 'success');
      }
      adding = null;
      await refresh();
    } catch (err) {
      if (!err.errors) { toast(err.message, 'error'); return; }
      adding.errors = err.errors;
      redrawKeep();
      focusInvalid();
    }
  }

  /* ---------- 修改／刪除 ---------- */

  function readEdit() {
    const f = page.querySelector('[data-edit-form]');
    if (!f || !editing) return;
    for (const el of f.querySelectorAll('input')) editing.values[el.id.slice(2)] = el.value;
  }

  async function submitEdit() {
    readEdit();
    try {
      const t = await updateTable(editing.id, { name: editing.values.name, capacity: editing.values.capacity, note: editing.values.note });
      editing = null;
      toast(`已更新${tableLabel(t.name)}`, 'success');
      await refresh();
      page.querySelector(`[data-action="edit"][data-table="${CSS.escape(t.id)}"]`)?.focus();
    } catch (err) {
      if (!err.errors) { toast(err.message, 'error'); return; }
      editing.errors = err.errors;
      redrawKeep();
      focusInvalid();
    }
  }

  async function remove(id) {
    const r = occ.rows.find((x) => x.table.id === id);
    if (!r) return;
    const label = tableLabel(r.table.name);
    const ok = await confirmDialog({
      title: `刪除${label}？`,
      message: r.guests.length
        ? `這桌有 ${r.guests.length} 位賓客，刪除後他們會改為「未安排座位」（賓客資料與收禮紀錄不受影響）。`
        : '這桌目前沒有賓客。',
      confirmText: '刪除', danger: true,
    });
    if (!ok) return;
    try {
      const n = await deleteTable(id);
      toast(`已刪除${label}${n ? `，${n} 位賓客改為未安排` : ''}`, 'success');
      await refresh();
    } catch (err) { toast(err.message, 'error'); }
  }

  /* ---------- 列印／匯出 ---------- */

  function weddingTitle() {
    const w = loadSettings().wedding;
    const couple = [w.groomName, w.brideName].filter(Boolean).join(' ＆ ');
    return [couple ? `${couple} 婚宴` : '婚宴', w.date ? fmtDate(w.date) : '', w.venue].filter(Boolean).join('　');
  }

  function allGuestsByName() {
    const tableOf = new Map();
    for (const r of occ.rows) for (const g of r.guests) tableOf.set(g.id, r.table);
    const all = [...occ.rows.flatMap((r) => r.guests), ...occ.unassigned];
    return all.sort((a, b) => compareZhuyin(a.name, b.name)).map((g) => ({ g, t: tableOf.get(g.id) || null }));
  }

  function print(by) {
    const box = page.querySelector('#printArea');
    const title = weddingTitle();
    if (by === 'table') {
      box.innerHTML = `<h1>${escapeHtml(title)}・座位表（依桌次）</h1>
        <div class="print-tables">${occ.rows.filter((r) => r.guests.length).map((r) => `
          <section><h2>${escapeHtml(tableLabel(r.table.name))}<small>（${r.expected} 位）</small></h2>
            <ol>${r.guests.map((g) => `<li>${escapeHtml(g.name)}${g.expectedCount > 1 ? `　×${g.expectedCount}` : ''}</li>`).join('')}</ol></section>`).join('')}
        </div>
        ${occ.unassigned.length ? `<section class="print-unassigned"><h2>未安排座位</h2><p>${occ.unassigned.map((g) => escapeHtml(g.name)).join('、')}</p></section>` : ''}`;
    } else {
      box.innerHTML = `<h1>${escapeHtml(title)}・座位表（依姓名注音排序）</h1>
        <ul class="print-names">${allGuestsByName().map(({ g, t }) => `<li><span>${escapeHtml(g.name)}</span><span>${escapeHtml(t ? tableLabel(t.name) : '未安排')}</span></li>`).join('')}</ul>`;
    }
    window.print();
  }

  function exportExcel() {
    const byTable = [['桌次', '座位數', '預計人數', '已到人數', '狀態', '賓客']];
    for (const r of occ.rows) {
      byTable.push([tableLabel(r.table.name), r.table.capacity, r.expected, r.arrived,
        `${TABLE_STATUS[r.status].label}${r.over ? '・超過座位' : ''}`,
        r.guests.map((g) => (g.expectedCount > 1 ? `${g.name}×${g.expectedCount}` : g.name)).join('、')]);
    }
    const byName = [['姓名', '所屬方', '桌次', '預計人數']];
    for (const { g, t } of allGuestsByName()) byName.push([g.name, g.side || '', t ? tableLabel(t.name) : '未安排', g.expectedCount]);
    try {
      writeWorkbook(`座位表-${stamp()}.xlsx`, [
        { name: '依桌次', rows: byTable, widths: [10, 8, 9, 9, 14, 80] },
        { name: '依姓名', rows: byName, widths: [14, 8, 10, 9] },
      ]);
    } catch (err) { toast(err.message, 'error'); }
  }

  /* ---------- 互動 ---------- */

  function redrawKeep() {
    withFocus(async () => draw());
  }

  function focusInvalid() {
    page.querySelector('[aria-invalid="true"]')?.focus();
  }

  async function refresh() {
    await load();
    draw();
  }

  page.addEventListener('click', async (e) => {
    const filterBtn = e.target.closest('[data-filter]');
    if (filterBtn) { state.filter = filterBtn.dataset.filter; redrawKeep(); return; }
    const modeBtn = e.target.closest('[data-mode]:not([data-action])');
    if (modeBtn && adding) {
      readAdd();
      adding.mode = modeBtn.dataset.mode;
      adding.errors = {};
      redrawKeep();
      return;
    }
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const a = btn.dataset.action;
    if (a === 'add') {
      const nextNum = occ.rows.reduce((m, r) => (/^\d+$/.test(r.table.name) ? Math.max(m, Number(r.table.name)) : m), 0) + 1;
      adding = {
        mode: btn.dataset.mode || 'one',
        values: { name: String(nextNum), capacity: String(DEFAULT_TABLE_CAPACITY), note: '', from: String(nextNum), to: String(nextNum + 9) },
        errors: {},
      };
      draw();
      page.querySelector('#addForm input')?.focus();
    } else if (a === 'add-cancel') { adding = null; draw(); page.querySelector('[data-action="add"]')?.focus(); }
    else if (a === 'edit') {
      const r = occ.rows.find((x) => x.table.id === btn.dataset.table);
      editing = { id: r.table.id, values: { name: r.table.name, capacity: String(r.table.capacity), note: r.table.note || '' }, errors: {} };
      draw();
      page.querySelector('#e-name')?.focus();
    } else if (a === 'edit-cancel') {
      const id = editing?.id;
      editing = null;
      draw();
      page.querySelector(`[data-action="edit"][data-table="${CSS.escape(id)}"]`)?.focus();
    } else if (a === 'delete') remove(btn.dataset.table);
    else if (a === 'print') print(btn.dataset.by);
    else if (a === 'export') exportExcel();
  });

  page.addEventListener('submit', (e) => {
    e.preventDefault();
    if (e.target.id === 'addForm') submitAdd();
    else if (e.target.matches('[data-edit-form]')) submitEdit();
  });

  page.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (e.target.closest('[data-edit-form]')) { e.stopPropagation(); page.querySelector('[data-action="edit-cancel"]').click(); }
    else if (e.target.closest('#addForm')) { e.stopPropagation(); page.querySelector('[data-action="add-cancel"]').click(); }
  });

  await refresh();
  const onChange = () => {
    readAdd();
    readEdit();
    load().then(() => withFocus(async () => draw()));
  };
  window.addEventListener('data:changed', onChange);
  return () => window.removeEventListener('data:changed', onChange);
}
