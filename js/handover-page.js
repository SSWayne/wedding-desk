/**
 * 點錢核對（交班）：本機從上次交班之後登記的禮金 ↔ 實際點算，顯示差額與可能原因；存成交班紀錄並列印交接單。
 *
 * - 範圍固定是「本機」（兩台各自點自己收的錢），可再依男方／女方分開交（禮金通常分別交給雙方家長）。
 * - 點鈔輸入各面額張數，自動加總；輸入到一半離開頁面不會消失（重新整理才會清掉）。
 * - 隱藏金額模式下不顯示這頁的金額，請先關掉隱藏金額。
 */
import { loadAll, listHandovers, saveHandover } from './data-service.js';
import { BILLS, countedTotal, handoverScope, compareCount, missingNumbers, envelopeRange, lastHandoverUntil } from './handover.js';
import { loadSettings, updateSettings, isDeviceReady } from './settings.js';
import { NAME_MAX } from './constants.js';
import { icon, toast, confirmDialog, kpiCard, sectionHead, sideBadge, moneyHtml, emptyState, withFocus } from './ui.js';
import { escapeHtml, fmtNumber, fmtMoney, fmtDateTime, fmtDate } from './utils.js';
import { refreshIcons } from './vendor.js';

const SIDE_OPTIONS = [
  { key: '', label: '全部' },
  { key: '男方', label: '男方' },
  { key: '女方', label: '女方' },
];

/** 點到一半離開頁面也保留。 */
const state = { side: '', fromStart: false, bills: {}, envelopes: '', receiver: '', note: '', lastSavedId: null };

function hhmm(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function periodText(since, until) {
  return `${since ? `${fmtDateTime(since)}（上次交班）` : '一開始'} ～ ${fmtDateTime(until)}`;
}

function parseEnvelopes(v) {
  const t = String(v ?? '').normalize('NFKC').trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isInteger(n) && n >= 0 ? n : NaN;
}

export async function render(view) {
  view.innerHTML = '<div class="page stack" id="handoverPage"></div>';
  const page = view.querySelector('#handoverPage');
  let data = null;
  let handovers = [];
  let scope = null;
  let range = null;
  let missing = [];

  async function load() {
    [data, handovers] = await Promise.all([loadAll(), listHandovers()]);
  }

  function compute() {
    const s = loadSettings();
    const deviceId = s.device.id;
    const since = state.fromStart ? null : lastHandoverUntil(handovers, deviceId, state.side);
    scope = handoverScope(data, {
      deviceId, side: state.side, since, handovers: state.fromStart ? [] : handovers, until: new Date().toISOString(),
    });
    range = envelopeRange(scope.gifts, s.device.code);
    missing = range ? missingNumbers(data.records, s.device.code, range.from, range.to) : [];
  }

  function counted() {
    const c = countedTotal(state.bills);
    const env = parseEnvelopes(state.envelopes);
    return { ...c, envelopes: Number.isNaN(env) ? null : env, envelopesInvalid: Number.isNaN(env) };
  }

  /* ---------- 畫面 ---------- */

  function resultHtml() {
    const c = counted();
    const touched = Object.values(state.bills).some((v) => String(v ?? '').trim() !== '');
    const cmp = compareCount(scope, { amount: touched ? c.total : null, envelopes: c.envelopes });
    const cls = { pending: 'is-pending', match: 'is-match', over: 'is-over', short: 'is-short' }[cmp.status];
    const head = {
      pending: '輸入各面額張數後，這裡會顯示和登記金額的差額',
      match: '金額相符',
      over: `點到的錢比登記多 ${fmtMoney(cmp.diff)}`,
      short: `點到的錢比登記少 ${fmtMoney(-cmp.diff)}`,
    }[cmp.status];
    return `
      <div class="count-result ${cls}" role="status">
        <div class="count-result-head">${icon(cmp.status === 'match' ? 'circle-check' : cmp.status === 'pending' ? 'calculator' : 'triangle-alert')}<strong>${escapeHtml(head)}</strong></div>
        <div class="count-compare">
          <div><span>登記</span><strong>${escapeHtml(fmtMoney(scope.amount))}</strong><small>${fmtNumber(scope.envelopes)} 個紅包</small></div>
          <div><span>點算</span><strong>${touched ? escapeHtml(fmtMoney(c.total)) : '—'}</strong><small>${c.envelopes === null ? '紅包袋數未填' : `${fmtNumber(c.envelopes)} 個紅包袋`}</small></div>
          <div><span>差額</span><strong>${cmp.diff === null ? '—' : `${cmp.diff > 0 ? '+' : ''}${escapeHtml(fmtMoney(cmp.diff))}`}</strong><small>${cmp.envelopeDiff ? `紅包差 ${cmp.envelopeDiff > 0 ? '+' : ''}${cmp.envelopeDiff}` : ''}</small></div>
        </div>
        ${c.invalid.length || c.envelopesInvalid ? '<p class="small text-danger">有欄位不是整數，請修正（沒有就留空）。</p>' : ''}
        ${cmp.hints.length ? `<ul class="count-hints">${cmp.hints.map((h) => `<li>${escapeHtml(h)}</li>`).join('')}</ul>` : ''}
      </div>`;
  }

  function billsHtml() {
    const row = (key, label, unit) => {
      const v = state.bills[key] ?? '';
      const n = Number(v);
      const sub = key === 'coins' ? (Number.isInteger(n) && n > 0 ? n : 0) : (Number.isInteger(n) && n > 0 ? n * Number(key) : 0);
      return `<div class="bill-row">
        <label for="bill-${key}">${label}</label>
        <input id="bill-${key}" data-bill="${key}" inputmode="numeric" autocomplete="off" value="${escapeHtml(v)}" placeholder="0">
        <span class="bill-unit">${unit}</span>
        <span class="bill-sub" data-sub="${key}">${sub ? escapeHtml(fmtMoney(sub)) : ''}</span>
      </div>`;
    };
    return `
      <div class="bill-grid">
        ${BILLS.map((b) => row(String(b), `${fmtNumber(b)} 元`, '張')).join('')}
        ${row('coins', '零錢', '元')}
      </div>
      <div class="bill-total">點算合計 <strong id="billTotal">${escapeHtml(fmtMoney(countedTotal(state.bills).total))}</strong></div>`;
  }

  function giftListHtml() {
    if (!scope.gifts.length) return '<p class="muted small">這段時間沒有收禮紀錄。</p>';
    return `
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th scope="col">紅包編號</th><th scope="col">賓客</th><th scope="col">所屬方</th><th scope="col">經手人</th><th scope="col">時間</th><th scope="col" class="num">金額</th></tr></thead>
          <tbody>${scope.gifts.map((r) => `<tr>
            <td class="mono">${escapeHtml(r.envelopeNo || '（無編號）')}</td>
            <td>${escapeHtml(r.guestName)}${r.deliveredBy ? `<span class="muted small">（${escapeHtml(r.deliveredBy)} 代包）</span>` : ''}</td>
            <td>${sideBadge(r.side === '未設定' ? null : r.side)}</td>
            <td>${escapeHtml(r.operator || '')}</td>
            <td>${escapeHtml(hhmm(r.receivedAt))}</td>
            <td class="num">${moneyHtml(r.amount)}</td></tr>`).join('')}</tbody>
        </table>
      </div>`;
  }

  function historyHtml() {
    const mine = handovers.filter((h) => h.deviceId === loadSettings().device.id);
    if (!mine.length) return '<p class="muted small card-pad">還沒有交班紀錄。</p>';
    return `
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th scope="col">交班時間</th><th scope="col">範圍</th><th scope="col" class="num">登記</th><th scope="col" class="num">點算</th><th scope="col" class="num">差額</th><th scope="col">經手人 → 收款人</th><th scope="col"><span class="sr-only">動作</span></th></tr></thead>
          <tbody>${mine.map((h) => `<tr${h.id === state.lastSavedId ? ' class="selected"' : ''}>
            <td>${escapeHtml(fmtDateTime(h.at))}</td>
            <td>${h.side ? sideBadge(h.side) : '全部'}<div class="small muted">${escapeHtml(h.since ? `${hhmm(h.since)} 之後` : '從頭')}</div></td>
            <td class="num">${moneyHtml(h.expected.amount)}<div class="small muted">${fmtNumber(h.expected.envelopes)} 包</div></td>
            <td class="num">${moneyHtml(h.counted.amount)}</td>
            <td class="num ${h.diff === 0 ? 'text-success' : 'text-danger'}">${h.diff === 0 ? '相符' : `${h.diff > 0 ? '+' : ''}${escapeHtml(fmtNumber(h.diff))}`}</td>
            <td>${escapeHtml(h.operator || '')} → ${escapeHtml(h.receiver || '未填')}</td>
            <td><button type="button" class="btn btn-sm btn-ghost" data-print="${escapeHtml(h.id)}">${icon('printer')}交接單</button></td>
          </tr>`).join('')}</tbody>
        </table>
      </div>`;
  }

  function draw() {
    const s = loadSettings();
    if (!isDeviceReady(s)) {
      page.innerHTML = `<div class="card">${emptyState({
        iconName: 'smartphone', title: '這台機器還沒設定裝置代號', text: '點錢核對只算本機登記的紀錄，請先設定裝置代號。',
        actionHtml: `<a class="btn btn-primary" href="#/settings">${icon('settings')}前往設定</a>`,
      })}</div>`;
      refreshIcons();
      return;
    }
    if (s.ui.hideAmounts) {
      page.innerHTML = `<div class="card">${emptyState({
        iconName: 'eye-off', title: '目前是隱藏金額模式', text: '點錢核對需要看到金額。請確認旁邊沒有其他人，再顯示金額。',
        actionHtml: `<button type="button" class="btn btn-primary" data-action="show-amounts">${icon('eye')}顯示金額</button>`,
      })}</div>`;
      refreshIcons();
      return;
    }
    compute();
    const last = lastHandoverUntil(handovers, s.device.id, state.side);
    page.innerHTML = `
      <div class="page-intro">
        <p>只算<strong>本機（${escapeHtml(s.device.code)} 機）</strong>登記的禮金。兩台各自點各自收的錢；禮金要分開交給雙方家長時，可以只點男方或女方。</p>
        <div class="segmented" role="group" aria-label="所屬方">
          ${SIDE_OPTIONS.map((o) => `<button type="button" data-side="${o.key}" class="${state.side === o.key ? 'active' : ''}" aria-pressed="${state.side === o.key}">${o.label}</button>`).join('')}
        </div>
      </div>

      <section class="card">
        ${sectionHead('這次要核對的範圍', periodText(scope.since, scope.until))}
        ${last ? `<label class="check"><input type="checkbox" id="fromStart" ${state.fromStart ? 'checked' : ''}> 從頭開始算（不管上次交班，例如要重新點一次全部）</label>` : ''}
        <div class="kpi-grid mt-4">
          ${kpiCard({ label: '登記禮金', value: moneyHtml(scope.amount), foot: `${fmtNumber(scope.envelopes)} 個紅包`, iconName: 'hand-coins', accent: true })}
          ${kpiCard({ label: '紅包編號', value: range ? `<span class="mono-num">${escapeHtml(s.device.code)}-${String(range.from).padStart(3, '0')}～${String(range.to).padStart(3, '0')}</span>` : '—', foot: missing.length ? `其中 ${missing.length} 個號碼已刪除` : '號碼連續', iconName: 'mail' })}
          ${kpiCard({ label: '只報到（沒包）', value: `${fmtNumber(scope.checkinOnly)}<span class="unit">筆</span>`, foot: '不含禮金，不用點', iconName: 'user-check' })}
          ${kpiCard({ label: '經手人', value: `${fmtNumber(scope.byOperator.length)}<span class="unit">位</span>`, foot: scope.byOperator.map((o) => `${o.operator} ${o.envelopes} 包`).join('、') || '—', iconName: 'users' })}
        </div>
        ${missing.length ? `<p class="small muted mt-2">${icon('info')} 這些號碼登記後被刪除，本來就沒有紅包：${missing.map((n) => `${escapeHtml(s.device.code)}-${String(n).padStart(3, '0')}`).join('、')}</p>` : ''}
        ${scope.noNumber ? `<p class="small text-danger mt-2">有 ${scope.noNumber} 包沒有紅包編號（別台補登的），請在清單中核對。</p>` : ''}
      </section>

      <div class="grid-2">
        <section class="card">
          ${sectionHead('點鈔', '輸入各面額的張數')}
          <form id="countForm" class="stack" novalidate>
            ${billsHtml()}
            <div class="form-grid two">
              <div class="field"><label class="field-label" for="countEnvelopes">紅包袋數</label>
                <input id="countEnvelopes" inputmode="numeric" autocomplete="off" value="${escapeHtml(state.envelopes)}" placeholder="${scope.envelopes}">
                <span class="field-help">數一下紅包袋，可以找出漏登記的</span></div>
              <div class="field"><label class="field-label" for="receiver">交給誰（收款人）</label>
                <input id="receiver" maxlength="${NAME_MAX}" autocomplete="off" value="${escapeHtml(state.receiver)}" placeholder="例如：男方爸爸"></div>
            </div>
            <div class="field"><label class="field-label" for="handoverNote">備註</label>
              <input id="handoverNote" maxlength="200" autocomplete="off" value="${escapeHtml(state.note)}" placeholder="例如：差 100 元，是 A-012 袋裡少放"></div>
            <div class="form-actions-bar">
              <button type="button" class="btn btn-secondary" data-action="clear-count">清除點鈔</button>
              <button type="submit" class="btn btn-primary">${icon('check')}完成交班並存檔</button>
            </div>
          </form>
        </section>
        <section class="card" aria-label="核對結果">
          ${sectionHead('核對結果')}
          <div id="countResult">${resultHtml()}</div>
          ${scope.byOperator.length > 1 ? `<h3 class="mini-title mt-4">依經手人</h3>
            <ul class="stat-list">${scope.byOperator.map((o) => `<li class="stat-line"><span>${escapeHtml(o.operator)}（${o.envelopes} 包）</span><strong>${moneyHtml(o.amount)}</strong></li>`).join('')}</ul>` : ''}
        </section>
      </div>

      <section class="card flush">
        <details class="gift-details">
          <summary>${icon('list')}紅包清單（${fmtNumber(scope.envelopes)} 包，依編號排序）</summary>
          ${giftListHtml()}
        </details>
      </section>

      <section class="card flush">
        ${sectionHead('交班紀錄', '只存在這台機器')}
        ${historyHtml()}
      </section>
      <div class="print-only" id="printArea" aria-hidden="true"></div>`;
    refreshIcons();
  }

  /** 打字時只更新數字，不重繪輸入框。 */
  function refreshNumbers() {
    for (const el of page.querySelectorAll('[data-sub]')) {
      const key = el.dataset.sub;
      const n = Number(state.bills[key]);
      const sub = Number.isInteger(n) && n > 0 ? (key === 'coins' ? n : n * Number(key)) : 0;
      el.textContent = sub ? fmtMoney(sub) : '';
    }
    page.querySelector('#billTotal').textContent = fmtMoney(countedTotal(state.bills).total);
    page.querySelector('#countResult').innerHTML = resultHtml();
    refreshIcons();
  }

  /* ---------- 交接單 ---------- */

  function printSlip(h) {
    const s = loadSettings();
    const w = s.wedding;
    const couple = [w.groomName, w.brideName].filter(Boolean).join(' ＆ ');
    const ids = new Set(h.recordIds || []);
    const sc = handoverScope({ records: data.records.filter((r) => ids.has(r.id)), guests: data.guests }, { until: h.until });
    const gone = ids.size - sc.gifts.length;
    const bills = h.counted.bills || {};
    const box = page.querySelector('#printArea');
    box.innerHTML = `
      <h1>${escapeHtml(couple ? `${couple} 婚宴` : '婚宴')}${w.date ? `　${escapeHtml(fmtDate(w.date))}` : ''}・禮金交接單</h1>
      <table class="slip-table">
        <tr><th>機器／經手人</th><td>${escapeHtml(h.deviceCode)} 機・${escapeHtml(h.operator || '')}</td><th>範圍</th><td>${escapeHtml(h.side || '男方＋女方')}</td></tr>
        <tr><th>時間</th><td colspan="3">${escapeHtml(periodText(h.since, h.until))}</td></tr>
        <tr><th>登記禮金</th><td>${escapeHtml(fmtMoney(h.expected.amount))}（${h.expected.envelopes} 包）</td><th>點算金額</th><td>${escapeHtml(fmtMoney(h.counted.amount))}${h.counted.envelopes === null ? '' : `（${h.counted.envelopes} 袋）`}</td></tr>
        <tr><th>差額</th><td colspan="3">${h.diff === 0 ? '相符' : `${h.diff > 0 ? '多' : '少'} ${escapeHtml(fmtMoney(Math.abs(h.diff)))}`}${h.note ? `　備註：${escapeHtml(h.note)}` : ''}</td></tr>
        <tr><th>點鈔</th><td colspan="3">${BILLS.filter((b) => Number(bills[b]) > 0).map((b) => `${fmtNumber(b)} 元 × ${bills[b]}`).join('、')}${Number(bills.coins) > 0 ? `、零錢 ${fmtNumber(Number(bills.coins))} 元` : ''}</td></tr>
      </table>
      <div class="slip-sign"><span>交出人：＿＿＿＿＿＿＿＿</span><span>收款人${h.receiver ? `（${escapeHtml(h.receiver)}）` : ''}：＿＿＿＿＿＿＿＿</span><span>時間：${escapeHtml(fmtDateTime(h.at))}</span></div>
      <h2>紅包清單（${sc.gifts.length} 包）${gone ? `　另有 ${gone} 包在交班後被刪除或改為只報到` : ''}</h2>
      <ol class="slip-list">${sc.gifts.map((r) => `<li><span>${escapeHtml(r.envelopeNo || '（無編號）')}</span><span>${escapeHtml(r.guestName)}</span><span>${escapeHtml(r.side)}</span><span>${escapeHtml(fmtMoney(r.amount))}</span></li>`).join('')}</ol>`;
    window.print();
  }

  /* ---------- 事件 ---------- */

  async function submit() {
    const c = counted();
    const touched = Object.values(state.bills).some((v) => String(v ?? '').trim() !== '');
    if (!touched) { toast('請先輸入點鈔張數', 'warning'); page.querySelector('#bill-1000')?.focus(); return; }
    if (c.invalid.length || c.envelopesInvalid) { toast('有欄位不是整數，請修正', 'error'); return; }
    const cmp = compareCount(scope, { amount: c.total, envelopes: c.envelopes });
    const ok = await confirmDialog({
      title: cmp.status === 'match' ? '完成交班？' : `差額 ${fmtMoney(cmp.diff)}，仍要存檔？`,
      message: `登記 ${fmtMoney(scope.amount)}（${scope.envelopes} 包），點算 ${fmtMoney(c.total)}。存檔後，下次點錢會從現在開始算。`,
      confirmText: '存檔', danger: cmp.status !== 'match',
    });
    if (!ok) return;
    try {
      const h = await saveHandover({
        side: state.side, since: scope.since, until: scope.until,
        expected: { amount: scope.amount, envelopes: scope.envelopes },
        recordIds: scope.gifts.map((r) => r.id),
        counted: { amount: c.total, envelopes: c.envelopes, bills: { ...state.bills } },
        receiver: state.receiver, note: state.note,
      });
      Object.assign(state, { bills: {}, envelopes: '', note: '', fromStart: false, lastSavedId: h.id });
      toast('已存檔，可以列印交接單', 'success');
      await load();
      draw();
      page.querySelector(`[data-print="${CSS.escape(h.id)}"]`)?.focus();
    } catch (err) { toast(err.message, 'error'); }
  }

  page.addEventListener('input', (e) => {
    const t = e.target;
    if (t.dataset.bill) { state.bills[t.dataset.bill] = t.value; refreshNumbers(); }
    else if (t.id === 'countEnvelopes') { state.envelopes = t.value; page.querySelector('#countResult').innerHTML = resultHtml(); refreshIcons(); }
    else if (t.id === 'receiver') state.receiver = t.value;
    else if (t.id === 'handoverNote') state.note = t.value;
  });

  page.addEventListener('change', (e) => {
    if (e.target.id === 'fromStart') { state.fromStart = e.target.checked; withFocus(async () => draw()); }
  });

  page.addEventListener('click', async (e) => {
    const sideBtn = e.target.closest('[data-side]');
    if (sideBtn) { state.side = sideBtn.dataset.side; state.fromStart = false; withFocus(async () => draw()); return; }
    const printBtn = e.target.closest('[data-print]');
    if (printBtn) { const h = handovers.find((x) => x.id === printBtn.dataset.print); if (h) printSlip(h); return; }
    const act = e.target.closest('[data-action]')?.dataset.action;
    if (act === 'clear-count') {
      if (!(await confirmDialog({ title: '清除點鈔？', message: '已輸入的張數會清空。', confirmText: '清除', danger: true }))) return;
      state.bills = {};
      state.envelopes = '';
      draw();
    } else if (act === 'show-amounts') {
      updateSettings((d) => { d.ui.hideAmounts = false; });
    }
  });

  page.addEventListener('submit', (e) => {
    if (e.target.id === 'countForm') { e.preventDefault(); submit(); }
  });

  await load();
  draw();
  // 別台合併、收禮台新登記：重新計算（點鈔輸入保留在 state）
  const onChange = () => { load().then(() => withFocus(async () => draw())); };
  window.addEventListener('data:changed', onChange);
  return () => window.removeEventListener('data:changed', onChange);
}
