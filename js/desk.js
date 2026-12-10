/**
 * 收禮台（系統首頁）：查座位＋報到＋收禮。
 *
 * - 大型搜尋框：姓名任一字、別名、注音首字（ㄨㄒ）、拼音首字（wx），也有螢幕注音鍵盤（平板好用）。
 * - 結果每列直接顯示桌號；選取後大字顯示桌號，下面就是「報到＋收禮」表單（desk-receive.js）與同桌賓客。
 * - 登記完清空搜尋、回到搜尋框，上方提示紅包編號（請寫在紅包袋上）；待命時顯示本機最近登記。
 * - 找不到人：臨時新增賓客，並建議有空位的桌次。
 */
import { listGuests, listTables, listRecords, createGuest, getEnvelopeHigh } from './data-service.js';
import { normalizeGuest, validateGuest, tableLabel } from './model.js';
import { searchGuests } from './guest-search.js';
import { tableOccupancy, suggestTables, TABLE_STATUS } from './seating.js';
import { ZHUYIN_INITIALS, phoneticSupported, hasZhuyin, isInitialsQuery } from './phonetic.js';
import { SIDES, HEADCOUNT_MAX, NAME_MAX } from './constants.js';
import { icon, toast, emptyState, sideBadge, optionList, withFocus } from './ui.js';
import { createReceive, recentHtml, savedBannerHtml } from './desk-receive.js';
import { loadSettings } from './settings.js';
import { escapeHtml, fmtNumber, debounce, toNumber } from './utils.js';
import { refreshIcons } from './vendor.js';

const RESULT_LIMIT = 30;

/** 離開頁面後保留（例如去編輯賓客再回來）。 */
const state = { q: '', selectedId: null, pad: false };

export async function render(view, ctx) {
  view.innerHTML = '<div class="page stack desk-page" id="deskPage"></div>';
  const page = view.querySelector('#deskPage');
  let guests = [];
  let occ = null;
  let guestById = new Map();
  let rowByTable = new Map();
  /** 臨時新增表單：null＝關閉；否則為目前輸入的值 */
  let walkin = null;
  let walkinErrors = {};
  let records = [];
  let envelopeHigh = {};
  let recordsByGuest = new Map();
  /** 剛登記完的提示：{ rec, mode } */
  let saved = null;

  async function load() {
    const [g, tables, recs, high] = await Promise.all([listGuests(), listTables(), listRecords(), getEnvelopeHigh()]);
    guests = g;
    records = recs;
    envelopeHigh = high;
    recordsByGuest = new Map();
    for (const r of records) {
      if (!recordsByGuest.has(r.guestId)) recordsByGuest.set(r.guestId, []);
      recordsByGuest.get(r.guestId).push(r);
    }
    occ = tableOccupancy({ guests, tables, records });
    guestById = new Map(guests.map((x) => [x.id, x]));
    rowByTable = new Map(occ.rows.map((r) => [r.table.id, r]));
    if (state.selectedId && !guestById.has(state.selectedId)) state.selectedId = null;
  }

  const results = () => (state.q.trim() ? searchGuests(guests, state.q, { limit: RESULT_LIMIT + 1 }) : []);

  /* ---------- 報到＋收禮 ---------- */

  const rx = createReceive({
    envelopeHigh: () => envelopeHigh,
    rerender: () => withFocus(async () => { drawDetail(); refreshIcons(); }),
    onSaved: async (rec, mode) => {
      saved = { rec, mode };
      toast(mode === 'edit' ? '已更新紀錄' : rec.envelopeNo ? `已登記 ${rec.envelopeNo}` : '已登記報到', 'success');
      if (mode === 'create') {
        // 下一位：清空搜尋、回到搜尋框
        state.q = '';
        state.selectedId = null;
        page.querySelector('#deskQuery').value = '';
      }
      await redraw();
      const input = page.querySelector('#deskQuery');
      if (mode === 'create') { input.focus(); window.scrollTo({ top: 0 }); }
    },
    onDeleted: () => redraw(),
  });

  function dirty() {
    return Boolean((walkin && (walkin.name || walkin.note)) || rx.dirty());
  }
  ctx.setLeaveGuard(dirty);

  function drawSaved() {
    const box = page.querySelector('#savedBanner');
    if (!saved) { box.innerHTML = ''; return; }
    const g = guestById.get(saved.rec.guestId);
    // 紀錄被刪掉或改掉就不再顯示舊提示
    const cur = records.find((r) => r.id === saved.rec.id);
    if (!cur) { saved = null; box.innerHTML = ''; return; }
    box.innerHTML = savedBannerHtml(cur, g, g ? tableText(g) : '', saved.mode);
  }

  /** 開啟某位賓客；focusForm：把游標放到金額（收禮台最快的流程：搜尋 → Enter → 按金額 → Enter）。 */
  function focusForm() {
    const target = page.querySelector('#r-amount') || page.querySelector('#receiveForm button[type="submit"]');
    target?.focus({ preventScroll: true });
  }

  /* ---------- 版面 ---------- */

  function shell() {
    const pad = [...ZHUYIN_INITIALS].map((z) => `<button type="button" class="pad-key" data-key="${z}">${z}</button>`).join('');
    const phonetic = phoneticSupported();
    page.innerHTML = `
      <section class="card desk-search">
        <label class="desk-label" for="deskQuery">${icon('search')}查座位</label>
        <div class="desk-search-row">
          <input type="search" id="deskQuery" class="desk-input" autocomplete="off" spellcheck="false" enterkeyhint="search"
            placeholder="${phonetic ? '輸入姓名、別名，或注音首字（ㄨㄒㄇ）' : '輸入姓名或別名'}" value="${escapeHtml(state.q)}"
            aria-describedby="deskHint" aria-controls="deskResults">
          ${phonetic ? `<button type="button" class="btn btn-secondary pad-toggle" data-action="toggle-pad" aria-expanded="${state.pad}" aria-controls="zhuyinPad">注音鍵盤</button>` : ''}
        </div>
        <p class="field-help" id="deskHint">${phonetic
          ? '姓名任一字、別名、注音首字（王小明＝ㄨㄒㄇ）或拼音首字（wxm）都可以。Enter 開啟第一筆，Esc 清除。'
          : '輸入姓名任一字或別名。這個瀏覽器不支援注音首字搜尋。'}</p>
        ${phonetic ? `<div class="zhuyin-pad" id="zhuyinPad" ${state.pad ? '' : 'hidden'} role="group" aria-label="注音鍵盤">
          ${pad}
          <button type="button" class="pad-key pad-wide" data-key="back" aria-label="退格">${icon('delete')}</button>
          <button type="button" class="pad-key pad-wide" data-key="clear">清除</button>
        </div>` : ''}
      </section>
      <div id="savedBanner"></div>
      <div class="desk-grid">
        <section class="card flush desk-results" id="deskResults" aria-label="搜尋結果"></section>
        <div id="deskDetail" class="desk-detail"></div>
      </div>`;
  }

  /* ---------- 搜尋結果 ---------- */

  function arrivalBadge(g) {
    const a = occ.arrivals.get(g.id);
    if (!a?.records) return '';
    return `<span class="badge badge-success">${icon('check')}已報到${a.headcount ? ` ${a.headcount} 人` : ''}</span>`;
  }

  function tableText(g) {
    const r = rowByTable.get(g.tableId);
    return r ? tableLabel(r.table.name) : '未安排';
  }

  function drawResults() {
    const box = page.querySelector('#deskResults');
    const q = state.q.trim();
    if (!q) {
      box.innerHTML = `<div class="desk-idle">
        <p><strong>${fmtNumber(guests.length)}</strong> 位賓客・<strong>${fmtNumber(occ.rows.length)}</strong> 桌</p>
        <p class="muted small">輸入姓名開始查詢</p>
        <button type="button" class="btn btn-secondary btn-sm" data-action="walkin">${icon('user-plus')}臨時新增賓客</button>
      </div>
      ${recentHtml(records, guestById, loadSettings().device.id)}`;
      return;
    }
    const list = results();
    if (!list.length) {
      box.innerHTML = `<div class="desk-idle">
        <p>找不到「${escapeHtml(q)}」</p>
        <p class="muted small">試試只打姓氏、別名或注音首字；真的不在名單上，就臨時新增。</p>
        <button type="button" class="btn btn-primary" data-action="walkin">${icon('user-plus')}臨時新增賓客</button>
      </div>`;
      return;
    }
    const shown = list.slice(0, RESULT_LIMIT);
    box.innerHTML = `
      <div class="results-head"><span>找到 ${list.length > RESULT_LIMIT ? `超過 ${RESULT_LIMIT}` : list.length} 位</span>
        <button type="button" class="btn btn-sm btn-ghost" data-action="walkin">${icon('user-plus')}臨時新增</button></div>
      <ul class="result-list">
        ${shown.map(({ guest: g, by }) => `
          <li><button type="button" class="result-item${g.id === state.selectedId ? ' is-selected' : ''}" data-guest="${escapeHtml(g.id)}" aria-pressed="${g.id === state.selectedId}">
            <span class="result-main">
              <span class="result-name">${escapeHtml(g.name)}${g.source === 'walkin' ? ' <span class="badge badge-warning">臨時</span>' : ''}</span>
              <span class="result-meta">${sideBadge(g.side)}${g.group ? `<span>${escapeHtml(g.group)}</span>` : ''}
                ${by === 'alias' || by === 'initials' ? `<span class="muted">${escapeHtml((g.aliases || []).join('、'))}</span>` : ''}
                ${by === 'note' ? `<span class="muted">${escapeHtml(g.note || '')}</span>` : ''}
                ${arrivalBadge(g)}</span>
            </span>
            <span class="result-table${g.tableId && rowByTable.has(g.tableId) ? '' : ' is-none'}">${escapeHtml(tableText(g))}</span>
          </button></li>`).join('')}
      </ul>
      ${list.length > RESULT_LIMIT ? '<p class="muted small result-more">結果太多，請多打幾個字。</p>' : ''}`;
  }

  /* ---------- 選取的賓客 ---------- */

  function drawDetail() {
    const box = page.querySelector('#deskDetail');
    if (walkin) { box.innerHTML = walkinHtml(); return; }
    const g = guestById.get(state.selectedId);
    if (!g) {
      rx.close(); // 沒有選人時表單不顯示，也不留著輸入到一半的值
      box.innerHTML = guests.length ? '' : `<div class="card">${emptyState({
        iconName: 'users', title: '還沒有賓客名單', text: '先到「賓客名單」匯入 Excel 名單，這裡才查得到座位。',
        actionHtml: `<a class="btn btn-primary" href="#/guests-import">${icon('file-spreadsheet')}匯入 Excel 名單</a>`,
      })}</div>`;
      return;
    }
    const row = rowByTable.get(g.tableId);
    const a = occ.arrivals.get(g.id);
    const mates = row ? row.guests.filter((x) => x.id !== g.id) : [];
    const st = row ? TABLE_STATUS[row.status] : null;
    box.innerHTML = `
      <section class="card seat-card" aria-labelledby="seatName">
        <div class="seat-head">
          <div class="min-w-0">
            <h2 class="seat-name" id="seatName">${escapeHtml(g.name)}</h2>
            <div class="result-meta">${sideBadge(g.side)}${g.group ? `<span>${escapeHtml(g.group)}</span>` : ''}
              ${g.aliases.length ? `<span class="muted">別名：${escapeHtml(g.aliases.join('、'))}</span>` : ''}</div>
          </div>
          ${a?.records ? `<span class="badge badge-success">${icon('check')}已報到${a.headcount ? ` ${a.headcount} 人` : ''}</span>` : '<span class="badge badge-neutral">尚未報到</span>'}
        </div>
        <div class="seat-number${row ? '' : ' is-none'}" aria-live="polite">
          <span class="seat-number-label">座位</span>
          <strong>${escapeHtml(row ? tableLabel(row.table.name) : '未安排')}</strong>
        </div>
        ${g.note ? `<p class="seat-note">${icon('sticky-note')}${escapeHtml(g.note)}</p>` : ''}
        ${row ? '' : `<div class="callout callout-warning">${icon('triangle-alert')}<div>這位賓客還沒有安排桌次。${suggestHtml(g.expectedCount)}</div></div>`}
        <div class="receive-box">${rx.html(g, recordsByGuest.get(g.id) || [], records)}</div>
        <dl class="dl seat-facts">
          <div><dt>預計人數</dt><dd>${g.expectedCount === null ? '未填' : `${fmtNumber(g.expectedCount)} 位`}</dd></div>
          ${row ? `<div><dt>這桌</dt><dd>預計 ${fmtNumber(row.expected)}／${fmtNumber(row.table.capacity)} 座${row.over ? ' <span class="badge badge-danger">超過座位</span>' : ''}</dd></div>
          <div><dt>這桌已到</dt><dd>${fmtNumber(row.arrived)} 位 <span class="badge ${st.badge}">${st.label}</span></dd></div>` : ''}
        </dl>
        ${row ? `
          <h3 class="mini-title">同桌賓客（${mates.length} 位）</h3>
          ${mates.length ? `<ul class="mate-list">${mates.map((m) => `
            <li><button type="button" class="mate-item" data-guest="${escapeHtml(m.id)}">
              <span>${escapeHtml(m.name)}${m.expectedCount > 1 ? `<span class="muted"> ×${m.expectedCount}</span>` : ''}</span>
              ${occ.arrivals.get(m.id)?.records ? `<span class="mate-in">${icon('check')}已到</span>` : ''}
            </button></li>`).join('')}</ul>` : '<p class="muted small">這桌目前只有這位賓客。</p>'}` : ''}
        <div class="form-actions-bar mt-4">
          <a class="btn btn-secondary btn-sm" href="#/guest-edit?id=${encodeURIComponent(g.id)}">${icon('pencil')}編輯賓客資料</a>
        </div>
      </section>`;
  }

  /** 建議有空位的桌次（臨時賓客、未安排的賓客）。 */
  function suggestHtml(needed) {
    const list = suggestTables(occ.rows, needed || 1);
    if (!list.length) return occ.rows.length ? '目前沒有空位足夠的桌。' : '';
    return `有空位的桌：${list.map((r) => `${escapeHtml(tableLabel(r.table.name))}（空 ${r.free} 位）`).join('、')}`;
  }

  /* ---------- 臨時新增賓客 ---------- */

  function openWalkin() {
    const q = state.q.trim();
    // 查詢是注音或拼音首字時不能當姓名
    const name = q && !hasZhuyin(q) && !isInitialsQuery(q) ? q : '';
    walkin = { name, side: '', expectedCount: '1', tableId: '', note: '' };
    walkinErrors = {};
    const first = suggestTables(occ.rows, 1)[0];
    if (first) walkin.tableId = first.table.id;
  }

  function closeWalkin() {
    walkin = null;
    walkinErrors = {};
  }

  function walkinHtml() {
    const needed = toNumber(walkin.expectedCount) || 1;
    const sugg = suggestTables(occ.rows, needed, 4);
    const err = (k) => (walkinErrors[k] ? `<span class="field-error" id="err-w-${k}">${escapeHtml(walkinErrors[k])}</span>` : '');
    const cls = (k) => `field${walkinErrors[k] ? ' has-error' : ''}`;
    const aria = (k) => (walkinErrors[k] ? ` aria-invalid="true" aria-describedby="err-w-${k}"` : '');
    const tableOptions = [{ value: '', label: '未安排' }, ...occ.rows.map((r) => ({
      value: r.table.id,
      label: `${tableLabel(r.table.name)}（${r.free > 0 ? `空 ${r.free} 位` : r.free === 0 ? '剛好坐滿' : `超過 ${-r.free} 位`}）`,
    }))];
    return `
      <section class="card" aria-labelledby="walkinTitle">
        <div class="card-head">
          <div><h2 class="card-title" id="walkinTitle">臨時新增賓客</h2>
            <p class="card-sub">名單上沒有的人；會標示為「臨時」，婚後合併時一起帶過去。</p></div>
        </div>
        <form id="walkinForm" class="stack" novalidate>
          <div class="form-grid">
            <div class="${cls('name')} span-2"><label class="field-label" for="w-name">姓名<span class="req">*</span></label>
              <input id="w-name" maxlength="${NAME_MAX}" value="${escapeHtml(walkin.name)}" autocomplete="off"${aria('name')}>${err('name')}</div>
            <div class="${cls('side')}"><label class="field-label" for="w-side">所屬方</label>
              <select id="w-side"${aria('side')}>${optionList([{ value: '', label: '未設定' }, ...SIDES.map((s) => ({ value: s, label: s }))], walkin.side)}</select>${err('side')}</div>
            <div class="${cls('expectedCount')}"><label class="field-label" for="w-count">人數</label>
              <input id="w-count" type="number" inputmode="numeric" min="0" max="${HEADCOUNT_MAX}" value="${escapeHtml(walkin.expectedCount)}"${aria('expectedCount')}>${err('expectedCount')}</div>
            <div class="${cls('tableId')} span-2"><label class="field-label" for="w-table">桌號</label>
              <select id="w-table"${aria('tableId')}>${optionList(tableOptions, walkin.tableId)}</select>${err('tableId')}</div>
          </div>
          ${sugg.length ? `<div class="suggest-row"><span class="small muted">建議（空位多的桌）：</span>
            ${sugg.map((r) => `<button type="button" class="chip${r.table.id === walkin.tableId ? ' active' : ''}" data-suggest="${escapeHtml(r.table.id)}" aria-pressed="${r.table.id === walkin.tableId}">${escapeHtml(tableLabel(r.table.name))}・空 ${r.free}</button>`).join('')}</div>`
            : `<p class="small muted">${occ.rows.length ? `沒有空位足夠 ${needed} 位的桌，可以先選「未安排」。` : '還沒有建立桌次。'}</p>`}
          <div class="field"><label class="field-label" for="w-note">備註</label>
            <input id="w-note" value="${escapeHtml(walkin.note)}" placeholder="例如：新郎大學同學，沒回覆喜帖"></div>
          <div class="form-actions-bar">
            <button type="button" class="btn btn-secondary" data-action="walkin-cancel">取消</button>
            <button type="submit" class="btn btn-primary">${icon('check')}新增並查看座位</button>
          </div>
        </form>
      </section>`;
  }

  function readWalkin() {
    const f = page.querySelector('#walkinForm');
    if (!f || !walkin) return;
    walkin.name = f.querySelector('#w-name').value;
    walkin.side = f.querySelector('#w-side').value;
    walkin.expectedCount = f.querySelector('#w-count').value;
    walkin.tableId = f.querySelector('#w-table').value;
    walkin.note = f.querySelector('#w-note').value;
  }

  async function saveWalkin() {
    readWalkin();
    const raw = {
      name: walkin.name, side: walkin.side || null, expectedCount: walkin.expectedCount,
      tableId: walkin.tableId || null, note: walkin.note, source: 'walkin',
    };
    walkinErrors = validateGuest(normalizeGuest(raw));
    if (Object.keys(walkinErrors).length) {
      drawDetail();
      refreshIcons();
      const first = page.querySelector('#walkinForm [aria-invalid="true"]');
      first?.focus();
      return;
    }
    try {
      const g = await createGuest(raw);
      closeWalkin();
      state.q = g.name;
      state.selectedId = g.id;
      toast(`已新增臨時賓客「${g.name}」`, 'success');
      await redraw();
      page.querySelector('#deskQuery').value = state.q;
      page.querySelector('#deskDetail')?.scrollIntoView({ block: 'nearest' });
      focusForm();
    } catch (err) {
      walkinErrors = err.errors || {};
      toast(err.message, 'error');
      drawDetail();
      refreshIcons();
    }
  }

  /* ---------- 互動 ---------- */

  async function redraw() {
    await load();
    if (!page.querySelector('#deskQuery')) shell();
    drawSaved();
    drawResults();
    drawDetail();
    refreshIcons();
  }

  function select(id, { scroll = true, focus = true, record = null } = {}) {
    if (walkin) closeWalkin();
    rx.read(page);
    state.selectedId = id;
    const g = guestById.get(id);
    if (record && g) rx.open(g, null, record);
    drawResults();
    drawDetail();
    refreshIcons();
    // 窄螢幕結果在上、座位在下：選完捲到座位
    if (scroll && window.matchMedia('(max-width: 1024px)').matches) {
      page.querySelector('#deskDetail').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    if (focus) focusForm();
  }

  const onSearch = debounce(() => {
    const list = results();
    // 只有一位符合時直接顯示座位
    if (list.length === 1) state.selectedId = list[0].guest.id;
    withFocus(async () => { drawResults(); drawDetail(); refreshIcons(); });
  }, 120);

  function setQuery(q) {
    const input = page.querySelector('#deskQuery');
    input.value = q;
    state.q = q;
    onSearch();
  }

  page.addEventListener('input', (e) => {
    if (rx.onInput(e, page)) return;
    if (e.target.id === 'deskQuery') { state.q = e.target.value; onSearch(); }
    else if (e.target.id === 'w-count') {
      // 人數改變時更新建議桌次
      readWalkin();
      withFocus(async () => { drawDetail(); refreshIcons(); });
    }
  });

  page.addEventListener('change', (e) => {
    if (e.target.id === 'w-table') { readWalkin(); withFocus(async () => { drawDetail(); refreshIcons(); }); }
  });

  page.addEventListener('keydown', (e) => {
    const t = e.target;
    if (t.id === 'deskQuery') {
      if (e.key === 'Enter') {
        e.preventDefault();
        onSearch.cancel();
        const first = results()[0];
        if (first) select(first.guest.id);
        else { drawResults(); refreshIcons(); }
      } else if (e.key === 'Escape' && t.value) {
        e.preventDefault();
        e.stopPropagation();
        state.selectedId = null;
        setQuery('');
      } else if (e.key === 'ArrowDown') {
        const first = page.querySelector('.result-item');
        if (first) { e.preventDefault(); first.focus(); }
      }
    } else if (t.classList.contains('result-item') && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      const items = [...page.querySelectorAll('.result-item')];
      const i = items.indexOf(t) + (e.key === 'ArrowDown' ? 1 : -1);
      if (i < 0) page.querySelector('#deskQuery').focus();
      else items[Math.min(i, items.length - 1)].focus();
    }
  });

  page.addEventListener('click', async (e) => {
    const guestBtn = e.target.closest('[data-guest]');
    if (guestBtn) { select(guestBtn.dataset.guest); return; }
    // 最近登記／剛登記的提示：開啟那位賓客並修改那筆紀錄
    const recBtn = e.target.closest('[data-recent], [data-action="saved-edit"]');
    if (recBtn) {
      const rec = records.find((r) => r.id === (recBtn.dataset.recent || recBtn.dataset.record));
      if (rec && guestById.has(rec.guestId)) {
        state.q = guestById.get(rec.guestId).name;
        page.querySelector('#deskQuery').value = state.q;
        select(rec.guestId, { record: rec });
      }
      return;
    }
    if (e.target.closest('[data-action="saved-close"]')) { saved = null; drawSaved(); page.querySelector('#deskQuery').focus(); return; }
    const g = guestById.get(state.selectedId);
    if (g && await rx.onClick(e, page, { guest: g, guestRecords: recordsByGuest.get(g.id) || [], allRecords: records })) return;
    const key = e.target.closest('[data-key]');
    if (key) {
      const input = page.querySelector('#deskQuery');
      const k = key.dataset.key;
      setQuery(k === 'clear' ? '' : k === 'back' ? [...input.value].slice(0, -1).join('') : input.value + k);
      return;
    }
    const sugg = e.target.closest('[data-suggest]');
    if (sugg) {
      readWalkin();
      walkin.tableId = sugg.dataset.suggest;
      withFocus(async () => { drawDetail(); refreshIcons(); });
      return;
    }
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    if (btn.dataset.action === 'toggle-pad') {
      state.pad = !state.pad;
      page.querySelector('#zhuyinPad').hidden = !state.pad;
      btn.setAttribute('aria-expanded', String(state.pad));
    } else if (btn.dataset.action === 'walkin') {
      openWalkin();
      drawDetail();
      refreshIcons();
      const name = page.querySelector('#w-name');
      name.focus();
      if (window.matchMedia('(max-width: 1024px)').matches) name.scrollIntoView({ block: 'center' });
    } else if (btn.dataset.action === 'walkin-cancel') {
      closeWalkin();
      drawDetail();
      refreshIcons();
      page.querySelector('#deskQuery').focus();
    }
  });

  page.addEventListener('submit', (e) => {
    if (e.target.id === 'walkinForm') { e.preventDefault(); saveWalkin(); return; }
    const g = guestById.get(state.selectedId);
    if (e.target.id === 'receiveForm') {
      e.preventDefault();
      if (g) rx.onSubmit(e, page, { guest: g, guestRecords: recordsByGuest.get(g.id) || [], allRecords: records });
    }
  });

  shell();
  await redraw();
  // 收禮台一進來就可以直接打字
  page.querySelector('#deskQuery').focus({ preventScroll: true });

  const onChange = () => {
    // 先記下表單已輸入的值，重繪後內容與游標都不會跑掉
    readWalkin();
    rx.read(page);
    withFocus(redraw);
  };
  window.addEventListener('data:changed', onChange);
  return () => { onSearch.cancel(); window.removeEventListener('data:changed', onChange); };
}
