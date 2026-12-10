/**
 * 兩台合併頁的「婚後合併禮金」與「備份與還原」區塊（由 merge.js 組合）。
 *
 * 控制器模式同 desk-receive.js：createDataMerge 回傳 html()／onClick()／onChange()，事件由 merge.js 轉過來。
 * 合併流程：匯入禮金包 → analyzeDataPackage 預覽 → 逐項確認待確認項目 → applyDataPackage（單一 transaction，自動備份）。
 */
import {
  loadForDataPackage, applyDataPackage, restoreFromPackage, restoreLastBackup, lastBackupInfo, markExported,
} from './data-service.js';
import { buildDataPackage, parseDataPackage, analyzeDataPackage, deviceSubtotals } from './data-package.js';
import { loadSettings, currentActor } from './settings.js';
import { icon, toast, confirmDialog, sectionHead, moneyHtml } from './ui.js';
import { escapeHtml, fmtNumber, fmtDateTime, fmtMoney } from './utils.js';
import { readTextFile, pickFile, downloadText, stamp } from './excel.js';

const KIND_LABEL = { gifts: '兩台都收了禮', checkin: '兩台都報到' };

function hhmm(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function fromText(by) {
  return `${by.deviceCode ? `${escapeHtml(by.deviceCode)} 機` : '另一台'}${by.operator ? `（${escapeHtml(by.operator)}）` : ''}`;
}

export function createDataMerge({ rerender }) {
  /** 讀進來、尚未套用的禮金包 */
  let incoming = null; // { pkg, decisions: { identity, records } }
  let lastResult = null; // 剛合併完的報表

  /* ---------- 畫面 ---------- */

  function deviceTable(rows, total) {
    return `<div class="table-wrap"><table class="table">
      <thead><tr><th scope="col">機器</th><th scope="col" class="num">紅包</th><th scope="col" class="num">報到筆數</th><th scope="col" class="num">禮金</th></tr></thead>
      <tbody>${rows.map((r) => `<tr><td>${escapeHtml(r.deviceCode)} 機</td><td class="num">${fmtNumber(r.envelopes)}</td><td class="num">${fmtNumber(r.checkins)}</td><td class="num">${moneyHtml(r.amount)}</td></tr>`).join('')}
        <tr class="total-row"><th scope="row">合計</th><td class="num">${fmtNumber(total.envelopes)}</td><td class="num"></td><td class="num">${moneyHtml(total.amount)}</td></tr>
      </tbody></table></div>`;
  }

  function recordLine(r) {
    return `<span class="mono">${escapeHtml(r.envelopeNo || '—')}</span>
      <span>${r.amount === null ? '只報到' : moneyHtml(r.amount)}</span>
      <span>${r.headcount ?? 0} 人</span>
      <span class="muted">${escapeHtml(r.deviceCode || '?')} 機・${escapeHtml(r.operator || '')}・${escapeHtml(hhmm(r.receivedAt))}</span>`;
  }

  function identityHtml(list) {
    if (!list.length) return '';
    return `
      <section class="conflict-block">
        <div class="conflict-head">
          <h3 class="mini-title">${icon('users')}疑似同一人（${list.length}）</h3>
          <div class="btn-row">
            <button type="button" class="btn btn-sm btn-secondary" data-bulk-identity="same">全部是同一人</button>
            <button type="button" class="btn btn-sm btn-secondary" data-bulk-identity="different">全部是不同人</button>
          </div>
        </div>
        <p class="small muted">姓名（或別名）相同、但兩台的資料不是同一筆。選「同一人」，對方登記在他名下的禮金會移到本機這位賓客。</p>
        <ul class="conflict-list">${list.map((c) => `
          <li class="${c.choice ? '' : 'is-pending'}">
            <div class="conflict-names"><strong>${escapeHtml(c.incoming.name)}</strong>
              <span class="small muted">檔案${c.incoming.source === 'walkin' ? '（臨時新增）' : ''} ↔ 本機「${escapeHtml(c.local.name)}」${c.local.source === 'walkin' ? '（臨時新增）' : ''}</span></div>
            <div class="segmented" role="radiogroup" aria-label="${escapeHtml(c.incoming.name)}">
              <button type="button" role="radio" aria-checked="${c.choice === 'same'}" class="${c.choice === 'same' ? 'active' : ''}" data-identity="${escapeHtml(c.incoming.id)}" data-choice="same">同一人</button>
              <button type="button" role="radio" aria-checked="${c.choice === 'different'}" class="${c.choice === 'different' ? 'active' : ''}" data-identity="${escapeHtml(c.incoming.id)}" data-choice="different">不同人</button>
            </div>
          </li>`).join('')}</ul>
      </section>`;
  }

  function recordConflictHtml(list) {
    if (!list.length) return '';
    return `
      <section class="conflict-block">
        <h3 class="mini-title">${icon('triangle-alert')}同一位賓客在兩台都有紀錄（${list.length}）</h3>
        <ul class="conflict-list">${list.map((c) => {
          const opts = c.type === 'gifts'
            ? [{ v: 'both', label: '兩筆都是真的（分開包、代包）' }, ...c.records.filter((r) => r.amount !== null).map((r) => ({ v: `drop:${r.id}`, label: `${r.envelopeNo || '無編號'} 是重複登記，刪掉` }))]
            : [{ v: 'dedupe', label: '合併成一次報到（人數取較大）' }, { v: 'both', label: '兩筆都保留' }];
          return `
          <li class="${c.choice ? '' : 'is-pending'}">
            <div class="conflict-names"><strong>${escapeHtml(c.name)}</strong><span class="badge ${c.type === 'gifts' ? 'badge-warning' : 'badge-muted'}">${KIND_LABEL[c.type]}</span></div>
            <ul class="conflict-records">${c.records.map((r) => `<li>${recordLine(r)}</li>`).join('')}</ul>
            <div class="conflict-options" role="radiogroup" aria-label="${escapeHtml(c.name)} 的處理方式">
              ${opts.map((o) => `<label class="check"><input type="radio" name="rc-${escapeHtml(c.guestId)}" data-record-choice="${escapeHtml(c.guestId)}" value="${escapeHtml(o.v)}" ${c.choice === o.v ? 'checked' : ''}> ${escapeHtml(o.label)}</label>`).join('')}
            </div>
          </li>`;
        }).join('')}</ul>
      </section>`;
  }

  function incomingHtml(local) {
    const s = loadSettings();
    const { pkg } = incoming;
    const plan = analyzeDataPackage(pkg, { ...local, deviceId: s.device.id, deviceCode: s.device.code }, incoming.decisions);
    incoming.plan = plan;
    const rs = plan.stats.records;
    const gs = plan.stats.guests;
    const giftsInFile = pkg.records.filter((r) => typeof r.amount === 'number');
    const canApply = !plan.pending && !plan.blocked.length && !plan.nothing;
    return `
      <section class="card incoming-card" aria-labelledby="dataIncomingTitle">
        <div class="card-head"><div>
          <h2 class="card-title" id="dataIncomingTitle" tabindex="-1">準備合併禮金包</h2>
          <p class="card-sub">${fromText(pkg.exportedBy)}於 ${escapeHtml(fmtDateTime(pkg.exportedAt))} 匯出：${fmtNumber(giftsInFile.length)} 個紅包、${moneyHtml(giftsInFile.reduce((a, r) => a + r.amount, 0))}、${fmtNumber(pkg.guests.length)} 位賓客</p>
        </div></div>

        ${plan.blocked.length ? `<div class="callout callout-danger">${icon('octagon-x')}<ul>${plan.blocked.map((w) => `<li>${escapeHtml(w)}</li>`).join('')}</ul></div>` : ''}
        ${plan.warnings.length ? `<div class="callout callout-warning mt-2">${icon('triangle-alert')}<ul>${plan.warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join('')}</ul></div>` : ''}

        <div class="grid-2 mt-4">
          <div><h3 class="mini-title">收禮紀錄</h3>
            <div class="stat-line"><span>新增</span><strong>${fmtNumber(rs.add)}</strong></div>
            <div class="stat-line"><span>更新（對方較新、合併報到人數）</span><strong>${fmtNumber(rs.update)}</strong></div>
            <div class="stat-line"><span>相同，略過</span><strong>${fmtNumber(rs.same)}</strong></div>
            <div class="stat-line"><span>保留本機（本機較新或已刪除）</span><strong>${fmtNumber(rs.keepLocal)}</strong></div>
            <div class="stat-line"><span>刪除</span><strong>${fmtNumber(rs.remove)}</strong></div>
          </div>
          <div><h3 class="mini-title">賓客名單</h3>
            <div class="stat-line"><span>新增（例如對方臨時新增）</span><strong>${fmtNumber(gs.add)}</strong></div>
            <div class="stat-line"><span>更新</span><strong>${fmtNumber(gs.update)}</strong></div>
            <div class="stat-line"><span>相同</span><strong>${fmtNumber(gs.same)}</strong></div>
            <div class="stat-line"><span>保留本機</span><strong>${fmtNumber(gs.keepLocal)}</strong></div>
            <div class="stat-line"><span>刪除</span><strong>${fmtNumber(plan.stats.removeGuests)}</strong></div>
          </div>
        </div>

        ${identityHtml(plan.identityConflicts)}
        ${recordConflictHtml(plan.recordConflicts)}

        <h3 class="mini-title mt-4">合併後</h3>
        ${deviceTable(plan.report.byDevice, plan.report.after)}
        <p class="small muted mt-2">本機原有 ${fmtNumber(plan.report.before.envelopes)} 個紅包 → 合併後 ${fmtNumber(plan.report.after.envelopes)} 個。</p>

        <div class="form-actions-bar mt-4">
          <button type="button" class="btn btn-secondary" data-action="data-cancel">取消</button>
          <button type="button" class="btn btn-primary" data-action="data-apply" ${canApply ? '' : 'disabled'}>${icon('git-merge')}${plan.blocked.length ? '無法合併' : plan.pending ? `還有 ${plan.pending} 項待確認` : plan.nothing ? '內容相同，不需合併' : '確認合併'}</button>
        </div>
        <p class="small muted mt-2">合併前會自動備份本機資料（名單＋收禮紀錄），有問題可以在下方「備份與還原」一鍵還原。</p>
      </section>`;
  }

  function resultHtml() {
    if (!lastResult) return '';
    const { report, from } = lastResult;
    return `
      <section class="card result-card" aria-labelledby="mergeDoneTitle">
        <div class="result-head">${icon('circle-check')}<div><h2 class="card-title" id="mergeDoneTitle" tabindex="-1">合併完成</h2>
          <p class="card-sub">已合併 ${escapeHtml(from)} 的禮金包。這是給雙方家長對帳用的小計：</p></div></div>
        ${deviceTable(report.byDevice, report.after)}
        <div class="form-actions-bar mt-4">
          <a class="btn btn-secondary" href="#/dashboard?scope=all">${icon('layout-dashboard')}統計看板（全部）</a>
          <button type="button" class="btn btn-primary" data-action="data-export" data-kind="records">${icon('file-down')}匯出完整禮金包給另一台</button>
        </div>
        <p class="small muted mt-2">另一台也匯入這個禮金包後，兩台就有相同的完整禮金簿。禮金簿的 Excel 與列印在「統計看板」。</p>
      </section>`;
  }

  function historyHtml(merges) {
    if (!merges.length) return '';
    return `<details class="mt-4"><summary class="small">合併紀錄（${merges.length} 次）</summary>
      <ul class="plain-list small">${[...merges].reverse().map((m) => `<li>${escapeHtml(fmtDateTime(m.at))}：合併 ${escapeHtml(m.from?.deviceCode || '?')} 機的禮金包（新增 ${m.records.add}、更新 ${m.records.update}、刪除 ${m.records.remove}）→ 合計 ${fmtNumber(m.report.after.envelopes)} 個紅包、${moneyHtml(m.report.after.amount)}</li>`).join('')}</ul>
    </details>`;
  }

  async function html() {
    const local = await loadForDataPackage();
    const backup = await lastBackupInfo();
    const s = loadSettings();
    const mine = local.records.filter((r) => r.deviceId === s.device.id);
    const gifts = local.records.filter((r) => typeof r.amount === 'number');
    const devices = deviceSubtotals(local.records);
    return `
      <section class="card">
        ${sectionHead('婚後合併禮金', '把另一台登記的禮金併進來，變成一本完整的禮金簿')}
        <ol class="steps-list">
          <li>在<strong>另一台</strong>（例如 B 機）的這一頁按「匯出禮金包」，用 LINE、AirDrop 或 Email 傳過來。</li>
          <li>在<strong>這一台</strong>按「匯入禮金包並合併」，看預覽；有「待確認」的逐項選好。</li>
          <li>按「確認合併」。完成後可以再匯出一份給另一台，兩台就有相同的完整資料。</li>
        </ol>
        <dl class="dl mt-4">
          <div><dt>本機登記</dt><dd>${fmtNumber(mine.filter((r) => typeof r.amount === 'number').length)} 個紅包・${fmtNumber(mine.length)} 筆紀錄</dd></div>
          <div><dt>本機資料合計</dt><dd>${fmtNumber(gifts.length)} 個紅包・${moneyHtml(gifts.reduce((a, r) => a + r.amount, 0))}${devices.length > 1 ? `（${devices.map((d) => `${escapeHtml(d.deviceCode)} 機 ${d.envelopes} 包`).join('、')}）` : ''}</dd></div>
        </dl>
        <div class="form-actions-bar mt-4">
          <button type="button" class="btn btn-secondary" data-action="data-import">${icon('file-up')}匯入禮金包並合併</button>
          <button type="button" class="btn btn-primary" data-action="data-export" data-kind="records" ${local.records.length || local.guests.length ? '' : 'disabled'}>${icon('file-down')}匯出禮金包</button>
        </div>
        <p class="small muted mt-2">禮金包含名單、收禮紀錄與金額，只用來在你們兩台之間傳遞，請不要傳給其他人。</p>
        ${historyHtml(local.merges)}
      </section>

      ${incoming ? incomingHtml(local) : ''}
      ${resultHtml()}

      <section class="card">
        ${sectionHead('備份與還原', '手機壞掉、誤刪、合併錯了都救得回來')}
        <div class="grid-2">
          <div>
            <h3 class="mini-title">完整備份檔</h3>
            <p class="small secondary">包含名單、桌次、收禮紀錄、交班紀錄與異動紀錄。建議<strong>婚禮當天結束時</strong>和<strong>合併前後</strong>各下載一份，存到電腦或雲端硬碟。</p>
            <p class="small ${local.lastExport ? 'muted' : 'text-danger'}">${local.lastExport ? `上次下載：${escapeHtml(fmtDateTime(local.lastExport.at))}（${local.lastExport.kind === 'backup' ? '完整備份' : '禮金包'}）` : (local.records.length ? '這台還沒有下載過備份。' : '')}</p>
            <div class="btn-row mt-2">
              <button type="button" class="btn btn-primary" data-action="data-export" data-kind="backup" ${local.records.length || local.guests.length ? '' : 'disabled'}>${icon('download')}下載完整備份</button>
              <button type="button" class="btn btn-secondary" data-action="restore-file">${icon('upload')}從備份檔還原</button>
            </div>
          </div>
          <div>
            <h3 class="mini-title">自動備份</h3>
            ${backup ? `<p class="small secondary">${escapeHtml(fmtDateTime(backup.at))}・${escapeHtml(backup.reason)}<br>名單 ${fmtNumber(backup.guests)} 位、${fmtNumber(backup.tables)} 桌${backup.records === null ? '（只有名單）' : `、收禮紀錄 ${fmtNumber(backup.records)} 筆、${moneyHtml(backup.amount)}`}</p>
              <button type="button" class="btn btn-secondary mt-2" data-action="restore-auto">${icon('history')}還原這份自動備份</button>
              <p class="small muted mt-2">匯入名單、合併、還原之前會自動存一份（只保留最近一份）。還原時會先把目前的資料存成新的自動備份，所以按錯了可以再按一次換回來。</p>`
              : '<p class="small muted">還沒有自動備份（匯入名單、合併、還原之前會自動存一份）。</p>'}
          </div>
        </div>
      </section>`;
  }

  /* ---------- 動作 ---------- */

  async function doExport(kind) {
    const s = loadSettings();
    if (!s.device.code) { toast('請先到「裝置與婚禮設定」設定裝置代號', 'warning'); return; }
    const d = await loadForDataPackage();
    const now = new Date().toISOString();
    const pkg = buildDataPackage({ ...d, wedding: s.wedding, actor: currentActor(), kind, now });
    const name = kind === 'backup' ? '完整備份' : '禮金包';
    downloadText(`${name}-${s.device.code}機-${stamp()}.json`, JSON.stringify(pkg));
    await markExported({ at: now, kind });
    const gifts = d.records.filter((r) => typeof r.amount === 'number').length;
    toast(kind === 'backup' ? `已下載完整備份（${gifts} 個紅包），請另存到安全的地方` : `已匯出禮金包（${gifts} 個紅包），請傳給另一台合併`, 'success');
    await rerender();
  }

  async function readPackage() {
    const file = await pickFile('.json,application/json');
    if (!file) return null;
    const { text } = await readTextFile(file);
    const { pkg, errors } = parseDataPackage(text);
    if (!pkg) {
      await confirmDialog({ title: '無法讀取這個檔案', detailHtml: `<ul>${errors.map((e) => `<li>${escapeHtml(e)}</li>`).join('')}</ul>`, confirmText: '知道了' });
      return null;
    }
    return pkg;
  }

  async function doImport() {
    const pkg = await readPackage();
    if (!pkg) return;
    incoming = { pkg, decisions: { identity: {}, records: {} } };
    lastResult = null;
    await rerender();
    document.getElementById('dataIncomingTitle')?.focus();
  }

  async function doApply() {
    const { plan, pkg } = incoming;
    const ok = await confirmDialog({
      title: '確認合併？',
      message: `合併後共 ${plan.report.after.envelopes} 個紅包、${fmtMoney(plan.report.after.amount)}。合併前會自動備份本機資料。`,
      confirmText: '合併',
    });
    if (!ok) return;
    try {
      await applyDataPackage(plan, { source: { deviceCode: pkg.exportedBy.deviceCode, operator: pkg.exportedBy.operator, exportedAt: pkg.exportedAt } });
      lastResult = { report: plan.report, from: `${pkg.exportedBy.deviceCode || '另一台'} 機` };
      incoming = null;
      toast('合併完成', 'success');
      await rerender();
      document.getElementById('mergeDoneTitle')?.focus();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function doRestoreFile() {
    const pkg = await readPackage();
    if (!pkg) return;
    const s = loadSettings();
    const gifts = pkg.records.filter((r) => typeof r.amount === 'number');
    const other = pkg.exportedBy.deviceId && pkg.exportedBy.deviceId !== s.device.id;
    const ok = await confirmDialog({
      title: '用這個檔案取代本機資料？',
      detailHtml: `<p>${fromText(pkg.exportedBy)}於 ${escapeHtml(fmtDateTime(pkg.exportedAt))} 匯出：${fmtNumber(pkg.guests.length)} 位賓客、${fmtNumber(gifts.length)} 個紅包、${escapeHtml(fmtMoney(gifts.reduce((a, r) => a + r.amount, 0)))}。</p>
        <p>本機目前的名單、桌次、收禮紀錄會<strong>整個換成檔案的內容</strong>（還原前會自動備份目前的資料）。交班紀錄保留本機的，再加入檔案中的。</p>
        ${other ? '<p class="text-danger">這個檔案來自另一台機器。如果是要把另一台的禮金併進來，請取消，改用上方的「匯入禮金包並合併」。</p>' : ''}`,
      confirmText: '還原', danger: true,
    });
    if (!ok) return;
    try {
      await restoreFromPackage(pkg);
      incoming = null;
      lastResult = null;
      toast('已從備份檔還原', 'success');
      await rerender();
    } catch (err) { toast(err.message, 'error'); }
  }

  async function doRestoreAuto() {
    const b = await lastBackupInfo();
    if (!b) return;
    const ok = await confirmDialog({
      title: '還原自動備份？',
      message: `回到 ${fmtDateTime(b.at)}「${b.reason}」的狀態：名單 ${b.guests} 位${b.records === null ? '（這份只有名單，收禮紀錄維持現狀）' : `、收禮紀錄 ${b.records} 筆`}。目前的資料會先存成新的自動備份。`,
      confirmText: '還原', danger: true,
    });
    if (!ok) return;
    try {
      const out = await restoreLastBackup();
      incoming = null;
      lastResult = null;
      toast(out.keptGuests ? `已還原；另外保留 ${out.keptGuests} 位已有收禮紀錄的賓客` : '已還原自動備份', 'success');
      await rerender();
    } catch (err) { toast(err.message, 'error'); }
  }

  async function onClick(e) {
    const idBtn = e.target.closest('[data-identity]');
    if (idBtn && incoming) { incoming.decisions.identity[idBtn.dataset.identity] = idBtn.dataset.choice; await rerender(); return true; }
    const bulk = e.target.closest('[data-bulk-identity]');
    if (bulk && incoming) {
      for (const c of incoming.plan.identityConflicts) incoming.decisions.identity[c.incoming.id] = bulk.dataset.bulkIdentity;
      await rerender();
      return true;
    }
    const btn = e.target.closest('[data-action]');
    if (!btn) return false;
    const a = btn.dataset.action;
    if (a === 'data-export') await doExport(btn.dataset.kind);
    else if (a === 'data-import') await doImport();
    else if (a === 'data-cancel') { incoming = null; await rerender(); }
    else if (a === 'data-apply') {
      btn.disabled = true;
      await doApply();
      if (btn.isConnected) btn.disabled = false;
    } else if (a === 'restore-file') await doRestoreFile();
    else if (a === 'restore-auto') await doRestoreAuto();
    else return false;
    return true;
  }

  async function onChange(e) {
    const t = e.target;
    if (t.dataset.recordChoice && incoming) {
      incoming.decisions.records[t.dataset.recordChoice] = t.value;
      await rerender();
      return true;
    }
    return false;
  }

  return { html, onClick, onChange, isDirty: () => Boolean(incoming) };
}
