/**
 * 賓客名單：清單（搜尋、篩選、批次操作、匯出 Excel）與單筆新增／編輯。
 * 大量建立名單請用匯入（guest-import-ui.js）；這裡的表單用於少量補人與修正。
 */
import {
  listGuests, listTables, getGuest, createGuest, updateGuest, deleteGuests, bulkUpdateGuests,
  ensureTable, listAudit, listRecordsByGuest, loadForPackage, ValidationError,
} from './data-service.js';
import { GUEST_FIELDS, normalizeGuest, validateGuest, tableLabel, compareTables, parseTableName } from './model.js';
import { computeListVersion } from './guest-package.js';
import { scoreGuest } from './guest-search.js';
import { SIDES, GUEST_GROUPS, NAME_MAX, GROUP_MAX, NOTE_MAX, HEADCOUNT_MAX } from './constants.js';
import {
  icon, toast, confirmDialog, emptyState, sideBadge, optionList, sectionHead, withFocus,
} from './ui.js';
import { escapeHtml, nameKey, fmtNumber, fmtDateTime, debounce } from './utils.js';
import { writeWorkbook, stamp } from './excel.js';
import { refreshIcons } from './vendor.js';

/* =====================================================================
   清單
   ===================================================================== */

/** 清單的篩選狀態（離開頁面後保留，直到重新整理）。 */
const state = { q: '', side: '', table: '', sort: 'name' };

/** 和收禮台同一套搜尋：姓名、別名、注音／拼音首字、關係、備註。 */
function matchesQuery(g, q) {
  return !q.trim() || scoreGuest(g, q) !== null;
}

function sortGuests(list, tableById) {
  const byName = (a, b) => a.name.localeCompare(b.name, 'zh-Hant-TW');
  if (state.sort === 'table') {
    return list.sort((a, b) => {
      const ta = tableById.get(a.tableId);
      const tb = tableById.get(b.tableId);
      if (!ta && !tb) return byName(a, b);
      if (!ta) return 1; // 未安排排最後
      if (!tb) return -1;
      return compareTables(ta, tb) || byName(a, b);
    });
  }
  if (state.sort === 'updated') return list.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  return list.sort(byName);
}

/** 名單包狀態：提醒另一台是否需要重新匯入。 */
async function listVersionNotice(guests) {
  if (!guests.length) return '';
  const local = await loadForPackage();
  const current = await computeListVersion(local.guests, local.tables);
  if (!local.listVersion) {
    return `<div class="callout">${icon('info')}<div>名單建好後，到「<a href="#/merge">兩台合併</a>」匯出<strong>名單包</strong>給另一台機器，兩台的名單才會完全一致。</div></div>`;
  }
  if (local.listVersion !== current) {
    return `<div class="callout callout-warning">${icon('triangle-alert')}<div>名單在上次匯出／匯入名單包後<strong>有變更</strong>。若另一台也要用，請到「<a href="#/merge">兩台合併</a>」重新匯出名單包給它。</div></div>`;
  }
  return '';
}

export async function renderList(view, ctx) {
  view.innerHTML = '<div class="page stack" id="guestsPage"></div>';
  const page = view.querySelector('#guestsPage');
  if (ctx.params.get('q')) state.q = ctx.params.get('q');
  // 從桌次頁點「名單」：只看這桌（或未安排）
  if (ctx.params.has('table')) { state.table = ctx.params.get('table'); state.q = ''; state.side = ''; }
  let guests = [];
  let tables = [];
  let tableById = new Map();
  const selected = new Set();

  function filtered() {
    const list = guests.filter((g) => matchesQuery(g, state.q)
      && (!state.side || (state.side === 'none' ? !g.side : g.side === state.side))
      && (!state.table || (state.table === 'none' ? !g.tableId : g.tableId === state.table)));
    return sortGuests(list, tableById);
  }

  async function load() {
    [guests, tables] = await Promise.all([listGuests(), listTables()]);
    tableById = new Map(tables.map((t) => [t.id, t]));
    for (const id of [...selected]) if (!guests.some((g) => g.id === id)) selected.delete(id);
  }

  function rowHtml(g) {
    const t = tableById.get(g.tableId);
    const on = selected.has(g.id);
    return `<tr data-row="${escapeHtml(g.id)}"${on ? ' class="selected"' : ''}>
      <td class="check-cell"><input type="checkbox" data-select="${escapeHtml(g.id)}" ${on ? 'checked' : ''} aria-label="選取 ${escapeHtml(g.name)}"></td>
      <td><a class="guest-name" href="#/guest-edit?id=${encodeURIComponent(g.id)}">${escapeHtml(g.name)}</a>
        ${g.source === 'walkin' ? '<span class="badge badge-warning">臨時</span>' : ''}
        ${g.aliases.length ? `<span class="aliases">${escapeHtml(g.aliases.join('、'))}</span>` : ''}</td>
      <td>${sideBadge(g.side)}</td>
      <td>${escapeHtml(g.group || '—')}</td>
      <td class="num">${g.expectedCount === null ? '—' : fmtNumber(g.expectedCount)}</td>
      <td>${t ? escapeHtml(tableLabel(t.name)) : '<span class="muted">未安排</span>'}</td>
      <td class="note-cell">${escapeHtml(g.note || '')}</td>
    </tr>`;
  }

  function drawTable() {
    const list = filtered();
    const allOn = list.length > 0 && list.every((g) => selected.has(g.id));
    const box = page.querySelector('#guestTableBox');
    box.innerHTML = list.length ? `
      <div class="table-wrap">
        <table class="table guest-table">
          <thead><tr>
            <th scope="col" class="check-cell"><input type="checkbox" data-select-all ${allOn ? 'checked' : ''} aria-label="全選目前顯示的賓客"></th>
            <th scope="col">姓名</th><th scope="col">所屬方</th><th scope="col">關係</th>
            <th scope="col" class="num">預計人數</th><th scope="col">桌號</th><th scope="col">備註</th>
          </tr></thead>
          <tbody>${list.map(rowHtml).join('')}</tbody>
        </table>
      </div>` : `<div class="empty-state compact"><p>沒有符合條件的賓客。</p></div>`;
    page.querySelector('#guestCount').textContent = list.length === guests.length
      ? `共 ${fmtNumber(guests.length)} 位`
      : `共 ${fmtNumber(guests.length)} 位，顯示 ${fmtNumber(list.length)} 位`;
    drawBulk();
  }

  function drawBulk() {
    const bar = page.querySelector('#bulkBar');
    bar.hidden = selected.size === 0;
    if (bar.hidden) return;
    bar.querySelector('.count').textContent = `已選取 ${selected.size} 位`;
  }

  async function draw() {
    await load();
    const notice = await listVersionNotice(guests);
    if (!guests.length) {
      page.innerHTML = `<div class="card">${emptyState({
        iconName: 'users',
        title: '還沒有賓客名單',
        text: '可以直接上傳 Excel 名單（.xlsx／.xls／.csv），或從 Excel 複製貼上；少量的也可以一筆一筆新增。',
        actionHtml: `<a class="btn btn-primary" href="#/guests-import">${icon('file-spreadsheet')}匯入 Excel 名單</a>
          <a class="btn btn-secondary" href="#/guest-new">${icon('user-plus')}新增一位賓客</a>`,
      })}</div>`;
      refreshIcons();
      return;
    }
    page.innerHTML = `
      <div class="page-intro">
        <p id="guestCount"></p>
        <div class="page-actions">
          <button type="button" class="btn btn-secondary" data-action="export">${icon('download')}匯出 Excel</button>
          <a class="btn btn-secondary" href="#/guests-import">${icon('file-spreadsheet')}匯入 Excel</a>
          <a class="btn btn-primary" href="#/guest-new">${icon('user-plus')}新增賓客</a>
        </div>
      </div>
      ${notice}
      <section class="card flush">
        <div class="toolbar">
          <div class="grow search-box">${icon('search')}
            <input type="search" id="guestSearch" placeholder="搜尋姓名、別名、注音首字、關係、備註" aria-label="搜尋賓客" value="${escapeHtml(state.q)}">
          </div>
          <select id="sideFilter" aria-label="所屬方篩選">
            ${optionList([{ value: '', label: '全部所屬方' }, ...SIDES.map((s) => ({ value: s, label: s })), { value: 'none', label: '未設定' }], state.side)}
          </select>
          <select id="tableFilter" aria-label="桌號篩選">
            ${optionList([{ value: '', label: '全部桌次' }, { value: 'none', label: '未安排座位' }, ...tables.map((t) => ({ value: t.id, label: tableLabel(t.name) }))], state.table)}
          </select>
          <select id="sortSel" aria-label="排序">
            ${optionList([{ value: 'name', label: '依姓名' }, { value: 'table', label: '依桌號' }, { value: 'updated', label: '最近修改' }], state.sort)}
          </select>
        </div>
        <div class="bulk-bar" id="bulkBar" hidden>
          <span class="count"></span>
          <select id="bulkTable" aria-label="批次指定桌次">
            ${optionList([{ value: '', label: '指定桌次…' }, { value: 'none', label: '改為未安排' }, ...tables.map((t) => ({ value: t.id, label: tableLabel(t.name) }))], '')}
          </select>
          <select id="bulkSide" aria-label="批次設定所屬方">
            ${optionList([{ value: '', label: '設定所屬方…' }, ...SIDES.map((s) => ({ value: s, label: s })), { value: 'none', label: '未設定' }], '')}
          </select>
          <button type="button" class="btn btn-sm btn-secondary" data-action="bulk-apply">套用</button>
          <button type="button" class="btn btn-sm btn-danger" data-action="bulk-delete">${icon('trash-2')}刪除</button>
          <button type="button" class="btn btn-sm btn-secondary" data-action="bulk-clear">取消選取</button>
        </div>
        <div id="guestTableBox"></div>
      </section>`;
    drawTable();
    refreshIcons();
  }

  const onSearch = debounce(() => withFocus(async () => { drawTable(); }), 150);

  page.addEventListener('input', (e) => {
    if (e.target.id === 'guestSearch') { state.q = e.target.value; onSearch(); }
  });
  page.addEventListener('change', (e) => {
    const t = e.target;
    if (t.id === 'sideFilter') { state.side = t.value; drawTable(); }
    else if (t.id === 'tableFilter') { state.table = t.value; drawTable(); }
    else if (t.id === 'sortSel') { state.sort = t.value; drawTable(); }
    else if (t.matches('[data-select]')) {
      if (t.checked) selected.add(t.dataset.select); else selected.delete(t.dataset.select);
      t.closest('tr').classList.toggle('selected', t.checked);
      const list = filtered();
      const all = page.querySelector('[data-select-all]');
      if (all) all.checked = list.length > 0 && list.every((g) => selected.has(g.id));
      drawBulk();
    } else if (t.matches('[data-select-all]')) {
      for (const g of filtered()) { if (t.checked) selected.add(g.id); else selected.delete(g.id); }
      withFocus(async () => { drawTable(); });
    }
  });

  page.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    if (action === 'export') exportGuests(guests, tableById);
    else if (action === 'bulk-clear') { selected.clear(); drawTable(); }
    else if (action === 'bulk-apply') {
      const tableVal = page.querySelector('#bulkTable').value;
      const sideVal = page.querySelector('#bulkSide').value;
      if (!tableVal && !sideVal) { toast('請先選擇要指定的桌次或所屬方', 'warning'); return; }
      const patch = {};
      if (tableVal) patch.tableId = tableVal === 'none' ? null : tableVal;
      if (sideVal) patch.side = sideVal === 'none' ? null : sideVal;
      try {
        await bulkUpdateGuests([...selected], patch);
        toast(`已更新 ${selected.size} 位賓客`, 'success');
        selected.clear();
        await draw();
      } catch (err) { toast(err.message, 'error'); }
    } else if (action === 'bulk-delete') {
      const names = guests.filter((g) => selected.has(g.id)).map((g) => g.name);
      const ok = await confirmDialog({
        title: `刪除 ${names.length} 位賓客？`,
        message: '已有收禮紀錄的賓客不能刪除；刪除會留下紀錄，婚後合併時另一台的這些賓客也會一併刪除。',
        detailHtml: `<ul>${names.slice(0, 20).map((n) => `<li>${escapeHtml(n)}</li>`).join('')}${names.length > 20 ? `<li>…等 ${names.length} 位</li>` : ''}</ul>`,
        confirmText: '刪除', danger: true,
      });
      if (!ok) return;
      try {
        await deleteGuests([...selected]);
        toast(`已刪除 ${names.length} 位賓客`, 'success');
        selected.clear();
        await draw();
      } catch (err) { toast(err.message, 'error'); }
    }
  });

  await draw();
  const onChange = (e) => { if (e.detail?.entity !== 'record') withFocus(draw); };
  window.addEventListener('data:changed', onChange);
  return () => { onSearch.cancel(); window.removeEventListener('data:changed', onChange); };
}

function exportGuests(guests, tableById) {
  const header = GUEST_FIELDS.map((f) => f.label);
  const rows = [...guests].sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant-TW')).map((g) => GUEST_FIELDS.map((f) => {
    if (f.key === 'tableId') return tableById.get(g.tableId)?.name ?? '';
    if (f.key === 'aliases') return g.aliases.join('、');
    return g[f.key];
  }));
  try {
    writeWorkbook(`賓客名單-${stamp()}.xlsx`, [{ name: '賓客名單', rows: [header, ...rows], widths: [14, 8, 10, 8, 8, 18, 30] }]);
  } catch (err) { toast(err.message, 'error'); }
}

/* =====================================================================
   新增／編輯
   ===================================================================== */

const FIELD_ERR_KEY = { tableId: 'table' };

function fieldHtml({ key, label, control, help = '', required = false, span = '' }) {
  return `<div class="field${span ? ` ${span}` : ''}" data-field="${key}">
    <label class="field-label" for="f-${key}">${escapeHtml(label)}${required ? '<span class="req" aria-hidden="true">*</span>' : ''}</label>
    ${control}
    ${help ? `<span class="field-help" id="f-${key}-help">${escapeHtml(help)}</span>` : ''}
    <span class="field-error" id="f-${key}-err"></span>
  </div>`;
}

function auditSummary(entry, tableName) {
  const labels = { name: '姓名', side: '所屬方', group: '關係', expectedCount: '預計人數', tableId: '桌號', aliases: '別名', note: '備註' };
  const fmt = (k, v) => {
    if (v === null || v === undefined || (Array.isArray(v) && !v.length)) return '（空白）';
    if (k === 'tableId') return tableLabel(tableName(v));
    if (Array.isArray(v)) return v.join('、');
    return String(v);
  };
  if (entry.action === 'create') return '建立';
  if (entry.action === 'delete') return '刪除';
  const parts = Object.keys(labels)
    .filter((k) => JSON.stringify(entry.before?.[k] ?? null) !== JSON.stringify(entry.after?.[k] ?? null))
    .map((k) => `${labels[k]}：${fmt(k, entry.before?.[k])} → ${fmt(k, entry.after?.[k])}`);
  return parts.length ? parts.join('；') : '修改（內容相同）';
}

/**
 * @param {'create'|'edit'} mode
 */
export async function renderForm(view, ctx, mode) {
  const id = ctx.params.get('id');
  const [tables, allGuests] = await Promise.all([listTables(), listGuests()]);
  const g = mode === 'edit' ? await getGuest(id) : null;
  if (mode === 'edit' && !g) {
    view.innerHTML = `<div class="card">${emptyState({ iconName: 'user-x', title: '找不到這位賓客', text: '可能已被刪除。', actionHtml: '<a class="btn btn-primary" href="#/guests">回賓客名單</a>' })}</div>`;
    return;
  }
  const tableById = new Map(tables.map((t) => [t.id, t]));
  const groups = [...new Set([...GUEST_GROUPS, ...allGuests.map((x) => x.group).filter(Boolean)])];
  const v = g || { name: '', side: null, group: null, expectedCount: null, tableId: null, aliases: [], note: null };

  view.innerHTML = `
    <div class="page stack">
      <form id="guestForm" class="card" novalidate>
        ${sectionHead(mode === 'edit' ? '賓客資料' : '新增賓客', mode === 'edit' ? '' : '大量建立請用「匯入 Excel」')}
        <div class="form-grid">
          ${fieldHtml({ key: 'name', label: '姓名', required: true, control: `<input type="text" id="f-name" name="name" maxlength="${NAME_MAX}" value="${escapeHtml(v.name)}" required autocomplete="off">` })}
          ${fieldHtml({ key: 'side', label: '所屬方', control: `<select id="f-side" name="side">${optionList(SIDES.map((s) => ({ value: s, label: s })), v.side, '未設定')}</select>` })}
          ${fieldHtml({ key: 'group', label: '關係', help: '可選建議值或自行輸入', control: `<input type="text" id="f-group" name="group" list="groupList" maxlength="${GROUP_MAX}" value="${escapeHtml(v.group || '')}" autocomplete="off" aria-describedby="f-group-help">
            <datalist id="groupList">${groups.map((x) => `<option value="${escapeHtml(x)}">`).join('')}</datalist>` })}
          ${fieldHtml({ key: 'expectedCount', label: '預計人數', control: `<input type="number" id="f-expectedCount" name="expectedCount" min="0" max="${HEADCOUNT_MAX}" step="1" inputmode="numeric" value="${v.expectedCount ?? ''}">` })}
          ${fieldHtml({ key: 'table', label: '桌號', help: '例如 8、主桌；輸入新的桌號會自動建立', control: `<input type="text" id="f-table" name="table" list="tableList" value="${escapeHtml(tableById.get(v.tableId)?.name ?? '')}" autocomplete="off" aria-describedby="f-table-help">
            <datalist id="tableList">${tables.map((t) => `<option value="${escapeHtml(t.name)}">${escapeHtml(tableLabel(t.name))}</option>`).join('')}</datalist>` })}
          ${fieldHtml({ key: 'aliases', label: '別名', help: '多個以「、」分隔，例如 王伯伯、王叔（收禮台搜尋用）', control: `<input type="text" id="f-aliases" name="aliases" value="${escapeHtml(v.aliases.join('、'))}" autocomplete="off" aria-describedby="f-aliases-help">` })}
          ${fieldHtml({ key: 'note', label: '備註', span: 'span-3', control: `<textarea id="f-note" name="note" maxlength="${NOTE_MAX}" rows="2">${escapeHtml(v.note || '')}</textarea>` })}
        </div>
        <div class="form-actions-bar mt-4">
          ${mode === 'edit' ? `<button type="button" class="btn btn-danger-ghost" data-action="delete">${icon('trash-2')}刪除</button><span class="grow"></span>` : ''}
          <a class="btn btn-secondary" href="#/guests">取消</a>
          ${mode === 'create' ? `<button type="submit" class="btn btn-secondary" value="next">${icon('plus')}儲存並新增下一位</button>` : ''}
          <button type="submit" class="btn btn-primary" value="save">${icon('check')}儲存</button>
        </div>
      </form>
      ${mode === 'edit' ? '<section class="card" id="historyBox"></section>' : ''}
    </div>`;

  const form = view.querySelector('#guestForm');
  const snapshot = () => JSON.stringify(Object.fromEntries(new FormData(form)));
  let saved = snapshot();
  ctx.setLeaveGuard(() => snapshot() !== saved);

  function showErrors(errors) {
    form.querySelectorAll('.field').forEach((f) => {
      f.classList.remove('has-error');
      const input = f.querySelector('input, select, textarea');
      input.removeAttribute('aria-invalid');
      const help = f.querySelector('.field-help');
      if (help) input.setAttribute('aria-describedby', help.id); else input.removeAttribute('aria-describedby');
    });
    let first = null;
    for (const [k, msg] of Object.entries(errors)) {
      const key = FIELD_ERR_KEY[k] || k;
      const f = form.querySelector(`[data-field="${key}"]`);
      if (!f) continue;
      f.classList.add('has-error');
      f.querySelector('.field-error').textContent = msg;
      const input = f.querySelector('input, select, textarea');
      input.setAttribute('aria-invalid', 'true');
      input.setAttribute('aria-describedby', `f-${key}-err`);
      first = first || input;
    }
    if (first) first.focus();
    return Boolean(first);
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const next = e.submitter?.value === 'next';
    const fd = Object.fromEntries(new FormData(form));
    const raw = { name: fd.name, side: fd.side || null, group: fd.group, expectedCount: fd.expectedCount, aliases: fd.aliases, note: fd.note };
    const tableName = parseTableName(fd.table);
    // 先驗證賓客資料，通過後才建立新桌次（避免留下用不到的桌次）
    const draftErrors = validateGuest(normalizeGuest(raw, g));
    if (tableName && tableName.length > 20) draftErrors.table = '桌名最多 20 個字';
    if (showErrors(draftErrors)) return;

    const nk = nameKey(raw.name);
    const same = allGuests.filter((x) => x.id !== g?.id && nameKey(x.name) === nk);
    if (same.length && (mode === 'create' || nameKey(g.name) !== nk)) {
      const ok = await confirmDialog({
        title: `已有同名賓客「${raw.name.trim()}」`,
        message: '如果是同名同姓的不同人，建議在備註或別名區分（例如「男方同事」），收禮時才不會選錯。',
        detailHtml: `<ul>${same.map((x) => `<li>${escapeHtml(x.name)}（${escapeHtml(x.side || '未設定')}・${escapeHtml(tableLabel(tableById.get(x.tableId)?.name))}${x.note ? `・${escapeHtml(x.note)}` : ''}）</li>`).join('')}</ul>`,
        confirmText: mode === 'create' ? '仍要新增' : '仍要儲存',
      });
      if (!ok) return;
    }
    try {
      raw.tableId = tableName ? (await ensureTable(tableName)).id : null;
      if (mode === 'create') await createGuest(raw);
      else await updateGuest(g.id, raw);
      saved = snapshot();
      toast(mode === 'create' ? `已新增「${raw.name.trim()}」` : '已儲存', 'success');
      if (next) {
        ctx.setLeaveGuard(null);
        await renderForm(view, ctx, 'create');
        refreshIcons();
        view.querySelector('#f-name').focus();
      } else ctx.navigate('guests');
    } catch (err) {
      if (err instanceof ValidationError) showErrors(err.errors);
      else toast(err.message, 'error');
    }
  });

  if (mode === 'edit') {
    form.querySelector('[data-action="delete"]').addEventListener('click', async () => {
      const recs = await listRecordsByGuest(g.id);
      if (recs.length) {
        await confirmDialog({ title: '不能刪除', message: `「${g.name}」已有 ${recs.length} 筆收禮／報到紀錄，請先在收禮台刪除這些紀錄。`, confirmText: '知道了' });
        return;
      }
      const ok = await confirmDialog({ title: `刪除「${g.name}」？`, message: '刪除會留下紀錄，婚後合併時另一台的這位賓客也會一併刪除。', confirmText: '刪除', danger: true });
      if (!ok) return;
      try {
        await deleteGuests([g.id]);
        saved = snapshot();
        ctx.setLeaveGuard(null);
        toast(`已刪除「${g.name}」`, 'success');
        ctx.navigate('guests');
      } catch (err) { toast(err.message, 'error'); }
    });

    const history = await listAudit(g.id);
    const tableName = (tid) => tableById.get(tid)?.name ?? '（已刪除的桌次）';
    view.querySelector('#historyBox').innerHTML = `${sectionHead('異動紀錄', '誰、什麼時候改了什麼')}
      ${history.length ? `<ul class="history-list">${history.slice(0, 30).map((h) => `<li>
        <span class="history-time">${escapeHtml(fmtDateTime(h.at))}</span>
        <span class="history-who">${escapeHtml(h.deviceCode ? `${h.deviceCode} 機` : '')}${h.operator ? `・${escapeHtml(h.operator)}` : ''}</span>
        <span class="history-what">${escapeHtml(auditSummary(h, tableName))}</span></li>`).join('')}</ul>` : '<p class="muted small">沒有紀錄。</p>'}`;
  }
}
