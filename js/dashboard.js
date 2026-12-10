/**
 * 統計看板：禮金總額、紅包數、報到與出席、男方／女方、經手人。
 * 範圍可切換「本機」（當天各自點錢）與「全部」（合併後）。
 */
import { loadAll } from './data-service.js';
import { summarize, byGroup, amountDistribution, notArrived } from './stats.js';
import { tableLabel } from './model.js';
import { loadSettings } from './settings.js';
import { ledgerByGuest, ledgerSummary, ledgerSheets } from './ledger.js';
import { writeWorkbook, stamp } from './excel.js';
import { kpiCard, sectionHead, sideBadge, moneyHtml, emptyState, icon, withFocus, toast } from './ui.js';
import { escapeHtml, fmtNumber, fmtMoney, fmtDate, fmtDateTime } from './utils.js';
import { refreshIcons } from './vendor.js';

const NOT_ARRIVED_SHOWN = 120;

function pct(n, total) {
  return total ? `${Math.round((n / total) * 100)}%` : '—';
}

/** 金額分布（隱藏金額時整塊不顯示，因為金額本身就是分類）。 */
function distributionHtml(rows, total, hidden) {
  if (hidden) return '<p class="card-pad muted small">目前隱藏金額，不顯示金額分布。</p>';
  if (!rows.length) return '<p class="card-pad muted small">尚無收禮紀錄。</p>';
  return `<div class="table-wrap"><table class="table">
    <thead><tr><th scope="col">金額</th><th scope="col" class="num">包數</th><th scope="col" class="num">佔比</th><th scope="col" class="num">小計</th></tr></thead>
    <tbody>${rows.map((r) => `<tr>
      <td>${r.amount === null ? escapeHtml(r.label) : moneyHtml(r.amount)}</td>
      <td class="num">${fmtNumber(r.count)}</td>
      <td class="num">${pct(r.count, total)}</td>
      <td class="num">${moneyHtml(r.total)}</td></tr>`).join('')}</tbody>
  </table></div>`;
}

function groupHtml(rows) {
  if (!rows.length) return '<p class="card-pad muted small">名單是空的。</p>';
  return `<div class="table-wrap"><table class="table">
    <thead><tr><th scope="col">關係</th><th scope="col" class="num">名單</th><th scope="col" class="num">已報到</th><th scope="col" class="num">紅包</th><th scope="col" class="num">禮金</th></tr></thead>
    <tbody>${rows.map((r) => `<tr>
      <td>${escapeHtml(r.group)}</td>
      <td class="num">${fmtNumber(r.guests)}</td>
      <td class="num">${fmtNumber(r.checkedIn)}<span class="muted small">（${pct(r.checkedIn, r.guests)}）</span></td>
      <td class="num">${fmtNumber(r.envelopes)}</td>
      <td class="num">${moneyHtml(r.amount)}</td></tr>`).join('')}</tbody>
  </table></div>`;
}

function notArrivedHtml(list, scopeIsDevice) {
  if (!list.length) return '<p class="card-pad muted small">名單上的賓客都已報到。</p>';
  const shown = list.slice(0, NOT_ARRIVED_SHOWN);
  return `
    ${scopeIsDevice ? '<p class="card-pad small muted">合併前只看得到這台登記的紀錄；在另一台報到的賓客，合併後才會從這裡消失。</p>' : ''}
    <ul class="not-arrived">${shown.map(({ guest: g, table: t }) => `
      <li><span class="na-table">${escapeHtml(t ? tableLabel(t.name) : '未安排')}</span>
        <span class="na-name">${escapeHtml(g.name)}${g.expectedCount > 1 ? `<span class="muted"> ×${g.expectedCount}</span>` : ''}</span>
        ${sideBadge(g.side)}</li>`).join('')}</ul>
    ${list.length > NOT_ARRIVED_SHOWN ? `<p class="card-pad small muted">…還有 ${fmtNumber(list.length - NOT_ARRIVED_SHOWN)} 位</p>` : ''}`;
}

/** 本頁的範圍選擇（離開頁面後保留，直到重新整理）。 */
let scope = 'device';

function weddingTitle(s) {
  const couple = [s.wedding.groomName, s.wedding.brideName].filter(Boolean).join(' ＆ ');
  return `${couple ? `${couple} ` : ''}婚宴${s.wedding.date ? `　${fmtDate(s.wedding.date)}` : ''}`;
}

export async function render(view, ctx) {
  if (ctx?.params?.get('scope') === 'all') scope = 'all';
  view.innerHTML = '<div class="page stack" id="dashPage"></div>';
  const page = view.querySelector('#dashPage');
  let data = null;

  /** 禮金簿：Excel 與列印（隱藏金額時不提供）。 */
  function ledgerAllowed() {
    if (!loadSettings().ui.hideAmounts) return true;
    toast('目前是隱藏金額模式，請先按右上角的眼睛顯示金額', 'warning');
    return false;
  }

  function exportLedger() {
    if (!ledgerAllowed()) return;
    const s = loadSettings();
    const deviceId = scope === 'device' ? s.device.id : null;
    try {
      writeWorkbook(`禮金簿-${scope === 'device' ? `${s.device.code || ''}機` : '全部'}-${stamp()}.xlsx`, ledgerSheets(data, { deviceId }));
    } catch (err) { toast(err.message, 'error'); }
  }

  function printLedger() {
    if (!ledgerAllowed()) return;
    const s = loadSettings();
    const deviceId = scope === 'device' ? s.device.id : null;
    const rows = ledgerByGuest(data, { deviceId });
    const summary = ledgerSummary(rows);
    const total = rows.reduce((a, r) => a + r.amount, 0);
    const box = page.querySelector('#printArea');
    box.innerHTML = `
      <h1>${escapeHtml(weddingTitle(s))}・禮金簿${scope === 'device' ? `（${escapeHtml(s.device.code || '')} 機）` : ''}</h1>
      <p class="print-meta">共 ${fmtNumber(rows.length)} 位、${fmtNumber(rows.reduce((a, r) => a + r.envelopes.length, 0))} 個紅包、${escapeHtml(fmtMoney(total))}　列印時間：${escapeHtml(fmtDateTime(new Date().toISOString()))}</p>
      ${summary.map((sd) => `
        <section class="ledger-side">
          <h2>${escapeHtml(sd.side)}　<small>${fmtNumber(sd.guests)} 位・${fmtNumber(sd.envelopes)} 包・${escapeHtml(fmtMoney(sd.amount))}</small></h2>
          <table class="ledger-table">
            <thead><tr><th>關係</th><th>姓名</th><th>桌次</th><th>紅包編號</th><th class="num">禮金</th><th>備註</th></tr></thead>
            <tbody>${rows.filter((r) => (r.side || '未設定') === sd.side).map((r) => `<tr>
              <td>${escapeHtml(r.group || '')}</td><td>${escapeHtml(r.name)}</td><td>${escapeHtml(r.table)}</td>
              <td>${escapeHtml(r.envelopes.join('、'))}</td><td class="num">${escapeHtml(fmtMoney(r.amount))}</td>
              <td>${escapeHtml([...r.deliveredBy.map((d) => `${d} 代包`), ...r.notes].join('；'))}</td></tr>`).join('')}</tbody>
          </table>
          <p class="ledger-sub">${sd.groups.map((g) => `${escapeHtml(g.group)} ${escapeHtml(fmtMoney(g.amount))}`).join('　')}</p>
        </section>`).join('')}`;
    window.print();
  }

  async function draw() {
    data = await loadAll();
    const s = loadSettings();
    const deviceId = scope === 'device' ? s.device.id : null;
    const st = summarize(data, { deviceId });
    const hasAny = data.guests.length || data.records.length || data.tables.length;
    const code = s.device.code;
    const dist = amountDistribution(data.records, { deviceId });
    const groups = byGroup(data, { deviceId });
    const missing = notArrived(data);

    page.innerHTML = `
      <div class="page-intro">
        <div>
          <p>${scope === 'device'
            ? `只統計<strong>本機${code ? `（${escapeHtml(code)} 機）` : ''}</strong>登記的紀錄，交班點錢時用這個數字核對。`
            : '統計<strong>這台機器上的全部紀錄</strong>（合併其他機器的資料後，就是完整的禮金簿）。'}</p>
        </div>
        <div class="btn-row">
          <div class="segmented" role="group" aria-label="統計範圍">
            <button type="button" data-scope="device" class="${scope === 'device' ? 'active' : ''}" aria-pressed="${scope === 'device'}">${icon('smartphone')}本機</button>
            <button type="button" data-scope="all" class="${scope === 'all' ? 'active' : ''}" aria-pressed="${scope === 'all'}">${icon('layers')}全部</button>
          </div>
          <button type="button" class="btn btn-secondary" data-action="ledger-print" ${st.envelopeCount ? '' : 'disabled'}>${icon('printer')}列印禮金簿</button>
          <button type="button" class="btn btn-secondary" data-action="ledger-excel" ${st.envelopeCount ? '' : 'disabled'}>${icon('file-spreadsheet')}禮金簿 Excel</button>
        </div>
      </div>

      <div class="kpi-grid">
        ${kpiCard({ id: 'amount', label: '禮金總額', value: moneyHtml(st.totalAmount), foot: st.averageAmount === null ? '尚無紅包' : `平均每包 ${moneyHtml(st.averageAmount)}`, iconName: 'hand-coins', accent: true })}
        ${kpiCard({ id: 'envelopes', label: '紅包數', value: `${fmtNumber(st.envelopeCount)}<span class="unit">個</span>`,
          foot: `只收禮 ${fmtNumber(st.kinds.giftOnly)}・只報到 ${fmtNumber(st.kinds.checkinOnly)}・代包 ${fmtNumber(st.kinds.delivered)}`, iconName: 'mail' })}
        ${kpiCard({ id: 'checkin', label: '已報到賓客', value: `${fmtNumber(st.checkedInGuests)}<span class="unit">/ ${fmtNumber(st.guestCount)} 位</span>`, foot: '依名單筆數計算', iconName: 'user-check' })}
        ${kpiCard({ id: 'headcount', label: '實到人數', value: `${fmtNumber(st.arrivedHeadcount)}<span class="unit">人</span>`,
          foot: st.expectedHeadcount === null ? '名單尚未填預計人數' : `預計 ${fmtNumber(st.expectedHeadcount)} 人（${fmtNumber(st.expectedHeadcountN)} 筆有填）`, iconName: 'users' })}
      </div>

      ${hasAny ? '' : `<div class="card">${emptyState({
        iconName: 'users',
        title: '還沒有任何資料',
        text: '先到「賓客名單」匯入 Excel、到「桌次」建立桌次；婚禮當天在收禮台登記後，這裡會即時顯示統計。',
      })}</div>`}

      <div class="grid-2">
        <section class="card flush">
          ${sectionHead('男方／女方', '禮金通常分別交給雙方家長')}
          <div class="table-wrap">
            <table class="table">
              <thead><tr><th scope="col">所屬方</th><th scope="col" class="num">名單筆數</th><th scope="col" class="num">紅包數</th><th scope="col" class="num">禮金</th></tr></thead>
              <tbody>
                ${st.bySide.map((r) => `<tr>
                  <td>${sideBadge(r.side === '未設定' ? null : r.side)}</td>
                  <td class="num">${fmtNumber(r.guests)}</td>
                  <td class="num">${fmtNumber(r.envelopes)}</td>
                  <td class="num">${moneyHtml(r.amount)}</td>
                </tr>`).join('')}
              </tbody>
            </table>
          </div>
        </section>

        <section class="card flush">
          ${sectionHead('依經手人', '交班點錢時核對', `<a class="btn btn-sm btn-secondary" href="#/handover">${icon('calculator')}點錢核對</a>`)}
          ${st.byOperator.length ? `<div class="table-wrap">
            <table class="table">
              <thead><tr><th scope="col">經手人</th><th scope="col" class="num">紅包數</th><th scope="col" class="num">禮金</th></tr></thead>
              <tbody>
                ${st.byOperator.map((r) => `<tr>
                  <td>${escapeHtml(r.operator)}</td>
                  <td class="num">${fmtNumber(r.envelopes)}</td>
                  <td class="num">${moneyHtml(r.amount)}</td>
                </tr>`).join('')}
              </tbody>
            </table>
          </div>` : `<div class="card-pad muted small">尚無收禮紀錄。</div>`}
        </section>
      </div>

      <div class="grid-2">
        <section class="card flush">
          ${sectionHead('金額分布', '每種金額各幾包')}
          ${distributionHtml(dist, st.envelopeCount, s.ui.hideAmounts)}
        </section>
        <section class="card flush">
          ${sectionHead('依關係', '名單上的「關係」欄位')}
          ${groupHtml(groups)}
        </section>
      </div>

      ${data.guests.length ? `<section class="card flush">
        ${sectionHead(`還沒報到（${fmtNumber(missing.length)} 位）`, '依桌次排列；預計 0 位（只包不到）的不列')}
        ${notArrivedHtml(missing, scope === 'device')}
      </section>` : ''}

      <section class="card">
        ${sectionHead('名單與座位', '兩台機器共用同一份名單')}
        <dl class="dl">
          <div><dt>名單筆數</dt><dd>${fmtNumber(st.guestCount)} 筆</dd></div>
          <div><dt>已安排座位</dt><dd>${fmtNumber(st.seatedGuests)} 筆</dd></div>
          <div><dt>桌數</dt><dd>${fmtNumber(st.tableCount)} 桌</dd></div>
          <div><dt>座位數</dt><dd>${st.seatCapacity === null ? '—' : `${fmtNumber(st.seatCapacity)} 位`}</dd></div>
          <div><dt>預計人數</dt><dd>${st.expectedHeadcount === null ? '—' : `${fmtNumber(st.expectedHeadcount)} 人`}</dd></div>
        </dl>
      </section>
      <div class="print-only" id="printArea" aria-hidden="true"></div>`;
    refreshIcons();
  }

  page.addEventListener('click', (e) => {
    const act = e.target.closest('[data-action]')?.dataset.action;
    if (act === 'ledger-excel') { exportLedger(); return; }
    if (act === 'ledger-print') { printLedger(); return; }
    const btn = e.target.closest('[data-scope]');
    if (!btn || btn.dataset.scope === scope) return;
    scope = btn.dataset.scope;
    withFocus(draw);
  });

  await draw();
  const onChange = () => { withFocus(draw); };
  window.addEventListener('data:changed', onChange);
  return () => window.removeEventListener('data:changed', onChange);
}
