/**
 * 兩台合併頁。
 * - 名單包（婚前讓兩台的名單與桌次完全一致）：本檔。
 * - 婚後合併禮金、備份與還原：merge-data.js。
 */
import { loadForPackage, setListVersion, applyGuestPackage } from './data-service.js';
import { buildGuestPackage, parseGuestPackage, analyzeGuestPackage, computeListVersion } from './guest-package.js';
import { createDataMerge } from './merge-data.js';
import { loadSettings, updateSettings, currentActor } from './settings.js';
import { icon, toast, confirmDialog, sectionHead, withFocus } from './ui.js';
import { escapeHtml, fmtNumber, fmtDateTime } from './utils.js';
import { readTextFile, pickFile, downloadText, stamp } from './excel.js';
import { refreshIcons } from './vendor.js';

function sourceText(src) {
  if (!src) return '';
  const who = src.deviceCode ? `${src.deviceCode} 機` : '另一台';
  return src.type === 'export'
    ? `${fmtDateTime(src.at)} 由本機（${who}）匯出`
    : `${fmtDateTime(src.at)} 匯入自 ${who}${src.exportedAt ? `（${fmtDateTime(src.exportedAt)} 匯出）` : ''}`;
}

export async function render(view, ctx) {
  view.innerHTML = '<div class="page stack" id="mergePage"></div>';
  const page = view.querySelector('#mergePage');
  /** 讀進來、尚未套用的名單包 */
  let incoming = null; // { pkg, mode, applyWedding }
  const dataMerge = createDataMerge({ rerender: () => withFocus(draw) });

  async function draw() {
    const local = await loadForPackage();
    const current = await computeListVersion(local.guests, local.tables);
    const dataHtml = await dataMerge.html();
    const s = loadSettings();
    const synced = local.listVersion && local.listVersion === current;

    page.innerHTML = `
      <section class="card">
        ${sectionHead('名單包', '婚前：在一台建好名單 → 匯出名單包 → 另一台匯入，兩台的賓客就完全相同（合併時才對得起來）')}
        <ol class="steps-list">
          <li>在<strong>建名單的那台</strong>（例如 A 機）按「匯出名單包」，得到一個 .json 檔。</li>
          <li>用 LINE、AirDrop 或 Email 傳給<strong>另一台</strong>（例如 B 機）。</li>
          <li>在另一台的這一頁按「匯入名單包」選擇那個檔案。</li>
          <li>之後如果改了名單，再重新匯出、匯入一次即可（已登記的禮金不受影響）。</li>
        </ol>
        <dl class="dl mt-4">
          <div><dt>本機名單</dt><dd>${fmtNumber(local.guests.length)} 位・${fmtNumber(local.tables.length)} 桌</dd></div>
          <div><dt>目前名單版本</dt><dd class="mono">${local.guests.length || local.tables.length ? escapeHtml(current) : '—'}</dd></div>
          <div><dt>上次名單包</dt><dd>${local.listSource ? escapeHtml(sourceText(local.listSource)) : '尚未匯出或匯入'}</dd></div>
        </dl>
        ${local.listVersion ? (synced
          ? `<div class="callout mt-4">${icon('circle-check')}<div>名單在上次名單包之後<strong>沒有變更</strong>。</div></div>`
          : `<div class="callout callout-warning mt-4">${icon('triangle-alert')}<div>名單在上次名單包之後<strong>有變更</strong>，另一台若要使用，請重新匯出名單包給它。</div></div>`) : ''}
        <div class="form-actions-bar mt-4">
          <button type="button" class="btn btn-secondary" data-action="import">${icon('file-up')}匯入名單包</button>
          <button type="button" class="btn btn-primary" data-action="export" ${local.guests.length ? '' : 'disabled'}>${icon('file-down')}匯出名單包</button>
        </div>
        <p class="small muted mt-2">名單包只有賓客名單、桌次與婚禮資訊，<strong>不含任何禮金紀錄</strong>。${s.device.code ? `本機為 ${escapeHtml(s.device.code)} 機。` : ''}</p>
      </section>

      ${incoming ? incomingHtml(local) : ''}

      ${dataHtml}`;
    refreshIcons();
  }

  function incomingHtml(local) {
    const { pkg, mode, applyWedding } = incoming;
    const plan = analyzeGuestPackage(pkg, local, { mode });
    incoming.plan = plan;
    const g = plan.stats.guests;
    const t = plan.stats.tables;
    const s = loadSettings();
    const warnings = [];
    if (pkg.exportedBy.deviceCode && pkg.exportedBy.deviceCode === s.device.code) {
      warnings.push(`這個名單包來自 <strong>${escapeHtml(pkg.exportedBy.deviceCode)} 機</strong>，和本機代號相同。若是另一台機器匯出的，請先把其中一台改成不同代號，否則紅包編號會撞號。`);
    }
    if (pkg.listVersion && pkg.listVersion === local.listVersion) warnings.push('本機已經匯入過這個版本的名單包。');
    const conflicts = mode === 'merge' ? plan.nameConflicts : analyzeGuestPackage(pkg, local, { mode: 'merge' }).nameConflicts;
    if (mode === 'replace' && conflicts.length) {
      warnings.push(`本機有 ${conflicts.length} 位賓客和名單包<strong>同名但不是同一筆資料</strong>（可能兩台各自匯入過 Excel），所以預設「以名單包取代本機名單」，兩台的賓客才會完全一致。`);
    } else if (mode === 'merge' && plan.nameConflicts.length) {
      warnings.push(`本機有 ${plan.nameConflicts.length} 位賓客和名單包<strong>同名但不是同一筆資料</strong>（例如兩台各自匯入過 Excel）：${escapeHtml(plan.nameConflicts.slice(0, 8).join('、'))}${plan.nameConflicts.length > 8 ? '…' : ''}。${plan.canReplace ? '建議改選「以名單包取代本機名單」。' : '本機已有收禮紀錄，合併後請到賓客名單手動整理重複的人。'}`);
    } else if (mode === 'merge' && plan.localOnlyGuests.length) {
      warnings.push(`本機有 ${plan.localOnlyGuests.length} 位賓客不在名單包中（例如本機臨時新增的），會保留。`);
    }
    if (plan.stats.blockedRemovals.length) warnings.push(`名單包刪除了 ${plan.stats.blockedRemovals.length} 位賓客，但本機已有他們的收禮紀錄，所以保留：${escapeHtml(plan.stats.blockedRemovals.join('、'))}`);
    const weddingDiff = pkg.wedding && ['groomName', 'brideName', 'date', 'venue'].some((k) => (pkg.wedding[k] || '') !== (s.wedding[k] || ''));
    const nothing = g.add + g.update + t.add + t.update + plan.remove.length === 0;

    return `
      <section class="card incoming-card" aria-labelledby="incomingTitle">
        <div class="card-head"><div>
          <h2 class="card-title" id="incomingTitle">準備匯入名單包</h2>
          <p class="card-sub">${escapeHtml(pkg.exportedBy.deviceCode ? `${pkg.exportedBy.deviceCode} 機` : '另一台')}${pkg.exportedBy.operator ? `（${escapeHtml(pkg.exportedBy.operator)}）` : ''}於 ${escapeHtml(fmtDateTime(pkg.exportedAt))} 匯出：${fmtNumber(pkg.guests.length)} 位賓客、${fmtNumber(pkg.tables.length)} 桌</p>
        </div></div>

        ${local.guests.length && plan.canReplace ? `<fieldset class="mode-choice">
          <legend class="field-label">匯入方式</legend>
          <label class="check"><input type="radio" name="pkgMode" value="merge" ${mode === 'merge' ? 'checked' : ''}> 合併（保留本機較新的修改與本機新增的賓客）</label>
          <label class="check"><input type="radio" name="pkgMode" value="replace" ${mode === 'replace' ? 'checked' : ''}> 以名單包取代本機名單（本機名單與桌次會被換掉）</label>
        </fieldset>` : ''}

        <div class="grid-2 mt-4">
          <div><h3 class="mini-title">賓客</h3>
            <div class="stat-line"><span>新增</span><strong>${fmtNumber(g.add)}</strong></div>
            <div class="stat-line"><span>更新（名單包較新）</span><strong>${fmtNumber(g.update)}</strong></div>
            <div class="stat-line"><span>相同，不變</span><strong>${fmtNumber(g.same)}</strong></div>
            <div class="stat-line"><span>保留本機（本機較新）</span><strong>${fmtNumber(g.keepLocal)}</strong></div>
            <div class="stat-line"><span>刪除</span><strong>${fmtNumber(plan.stats.removeGuests)}</strong></div>
          </div>
          <div><h3 class="mini-title">桌次</h3>
            <div class="stat-line"><span>新增</span><strong>${fmtNumber(t.add)}</strong></div>
            <div class="stat-line"><span>更新</span><strong>${fmtNumber(t.update)}</strong></div>
            <div class="stat-line"><span>相同，不變</span><strong>${fmtNumber(t.same)}</strong></div>
            <div class="stat-line"><span>保留本機</span><strong>${fmtNumber(t.keepLocal)}</strong></div>
            <div class="stat-line"><span>刪除</span><strong>${fmtNumber(plan.stats.removeTables)}</strong></div>
          </div>
        </div>

        ${warnings.length ? `<div class="callout callout-warning mt-4">${icon('triangle-alert')}<ul>${warnings.map((w) => `<li>${w}</li>`).join('')}</ul></div>` : ''}
        ${weddingDiff ? `<label class="check mt-4"><input type="checkbox" id="applyWedding" ${applyWedding ? 'checked' : ''}> 一併套用名單包的婚禮資訊（${escapeHtml([pkg.wedding.groomName, pkg.wedding.brideName].filter(Boolean).join(' ＆ ') || '未填新人姓名')}${pkg.wedding.date ? `・${escapeHtml(pkg.wedding.date)}` : ''}）</label>` : ''}

        <div class="form-actions-bar mt-4">
          <button type="button" class="btn btn-secondary" data-action="cancel-import">取消</button>
          <button type="button" class="btn btn-primary" data-action="apply-import">${icon('check')}${nothing ? '記錄名單版本（內容相同）' : '確認匯入'}</button>
        </div>
        <p class="small muted mt-2">匯入前會自動備份本機名單；不會動到本機的收禮紀錄。</p>
      </section>`;
  }

  async function doExport() {
    const local = await loadForPackage();
    const s = loadSettings();
    if (!s.device.code) { toast('請先到「裝置與婚禮設定」設定裝置代號', 'warning'); return; }
    const version = await computeListVersion(local.guests, local.tables);
    const now = new Date().toISOString();
    const pkg = buildGuestPackage({
      guests: local.guests, tables: local.tables, tombstones: local.tombstones,
      wedding: s.wedding, listVersion: version, actor: currentActor(), now,
    });
    downloadText(`名單包-${s.device.code}機-${stamp()}.json`, JSON.stringify(pkg, null, 2));
    await setListVersion(version, { type: 'export', at: now, deviceCode: s.device.code });
    toast(`已匯出名單包（${local.guests.length} 位、${local.tables.length} 桌），請傳給另一台匯入`, 'success');
    await draw();
  }

  async function doPick() {
    const file = await pickFile('.json,application/json');
    if (!file) return;
    const { text } = await readTextFile(file);
    const { pkg, errors } = parseGuestPackage(text);
    if (!pkg) {
      await confirmDialog({ title: '無法讀取名單包', detailHtml: `<ul>${errors.map((e) => `<li>${escapeHtml(e)}</li>`).join('')}</ul>`, confirmText: '知道了' });
      return;
    }
    const local = await loadForPackage();
    const s = loadSettings();
    const weddingEmpty = !s.wedding.groomName && !s.wedding.brideName && !s.wedding.date && !s.wedding.venue;
    incoming = { pkg, mode: 'merge', applyWedding: weddingEmpty };
    // 本機沒有名單，或兩台各自匯入過 Excel（同名不同 ID）且沒有收禮紀錄：預設取代
    const probe = analyzeGuestPackage(pkg, local, { mode: 'merge' });
    if (local.guests.length && probe.canReplace && probe.nameConflicts.length) incoming.mode = 'replace';
    await draw();
    page.querySelector('.incoming-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    page.querySelector('#incomingTitle')?.focus?.();
  }

  async function doApply() {
    const { pkg, plan, mode } = incoming;
    const applyWedding = page.querySelector('#applyWedding')?.checked ?? false;
    if (mode === 'replace') {
      const ok = await confirmDialog({
        title: '以名單包取代本機名單？',
        message: `本機的 ${plan.stats.removeGuests} 位賓客與 ${plan.stats.removeTables} 桌不在名單包中，會被刪除；匯入前會自動備份。`,
        confirmText: '確定取代', danger: true,
      });
      if (!ok) return;
    }
    try {
      await applyGuestPackage(plan, {
        listVersion: pkg.listVersion,
        source: { type: 'import', at: new Date().toISOString(), deviceCode: pkg.exportedBy.deviceCode, exportedAt: pkg.exportedAt },
      });
      if (applyWedding && pkg.wedding) {
        updateSettings((d) => {
          for (const k of ['groomName', 'brideName', 'date', 'venue']) d.wedding[k] = pkg.wedding[k] ?? d.wedding[k];
        });
      }
      incoming = null;
      toast('名單包已匯入', 'success');
      await draw();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  page.addEventListener('click', async (e) => {
    if (await dataMerge.onClick(e)) return;
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const a = btn.dataset.action;
    if (a === 'export') await doExport();
    else if (a === 'import') await doPick();
    else if (a === 'cancel-import') { incoming = null; await draw(); }
    else if (a === 'apply-import') {
      btn.disabled = true;
      await doApply();
      if (btn.isConnected) btn.disabled = false; // 失敗時可以再按一次
    }
  });
  page.addEventListener('change', async (e) => {
    if (await dataMerge.onChange(e)) return;
    if (e.target.name === 'pkgMode' && incoming) { incoming.mode = e.target.value; await draw(); }
    if (e.target.id === 'applyWedding' && incoming) incoming.applyWedding = e.target.checked;
  });

  // 待確認項目選到一半離開會遺失選擇
  ctx.setLeaveGuard(() => dataMerge.isDirty());
  await draw();
}
