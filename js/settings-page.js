/**
 * 裝置與婚禮設定：裝置代號（紅包編號前綴）、經手人、婚禮資訊。
 * 第一次開啟、尚未設定裝置代號時，路由會先帶到這一頁。
 */
import { DEVICE_CODES, OPERATOR_MAX, NAME_MAX } from './constants.js';
import { loadSettings, updateSettings, isDeviceReady } from './settings.js';
import { listRecords, counts, clearPracticeRecords } from './data-service.js';
import { icon, toast, confirmDialog, optionList, sectionHead } from './ui.js';
import { escapeHtml, fmtNumber } from './utils.js';
import { formatEnvelopeNo } from './model.js';

export async function render(view, ctx) {
  const s = loadSettings();
  const firstRun = !isDeviceReady(s);
  const n = await counts();

  view.innerHTML = `
    <div class="page stack">
      ${firstRun ? `<div class="callout callout-gold setup-welcome">${icon('sparkles')}<div>
        <strong>歡迎使用婚禮收禮台！</strong>先替這台機器設定<strong>裝置代號</strong>與<strong>經手人</strong>。
        你和妹妹的機器要用<strong>不同的代號</strong>（例如你用 A、妹妹用 B），紅包編號會變成 A-001、B-001，婚後兩台合併時才不會撞號。
      </div></div>` : ''}

      <form id="settingsForm" class="stack" novalidate>
        <section class="card">
          ${sectionHead('本機裝置', '每台機器各自設定，不會被合併覆蓋')}
          <div class="form-grid">
            <div class="field">
              <label class="field-label" for="deviceCode">裝置代號<span class="req" aria-hidden="true">*</span></label>
              <select id="deviceCode" name="code" required aria-describedby="deviceCodeHelp">
                ${optionList(DEVICE_CODES.map((c) => ({ value: c, label: `${c} 機` })), s.device.code, '請選擇')}
              </select>
              <span class="field-help" id="deviceCodeHelp">紅包編號前綴，兩台不可相同（沒有 I、O，避免和 1、0 混淆）</span>
              <span class="field-error" id="deviceCodeError">請選擇裝置代號</span>
            </div>
            <div class="field">
              <label class="field-label" for="operator">經手人</label>
              <input type="text" id="operator" name="operator" maxlength="${OPERATOR_MAX}" value="${escapeHtml(s.device.operator)}" placeholder="例如：Wayne、妹妹" autocomplete="off">
              <span class="field-help">每筆收禮紀錄會記下經手人，交班點錢時可分開核對</span>
            </div>
            <div class="field">
              <span class="field-label">紅包編號預覽</span>
              <div class="envelope-preview" id="envelopePreview" aria-live="polite"></div>
            </div>
          </div>
        </section>

        <section class="card">
          ${sectionHead('婚禮資訊', '顯示在側欄、QR 查詢頁與列印的報表上')}
          <div class="form-grid">
            <div class="field">
              <label class="field-label" for="groomName">新郎</label>
              <input type="text" id="groomName" name="groomName" maxlength="${NAME_MAX}" value="${escapeHtml(s.wedding.groomName)}" autocomplete="off">
            </div>
            <div class="field">
              <label class="field-label" for="brideName">新娘</label>
              <input type="text" id="brideName" name="brideName" maxlength="${NAME_MAX}" value="${escapeHtml(s.wedding.brideName)}" autocomplete="off">
            </div>
            <div class="field">
              <label class="field-label" for="weddingDate">婚禮日期</label>
              <input type="date" id="weddingDate" name="date" value="${escapeHtml(s.wedding.date || '')}">
            </div>
            <div class="field span-3">
              <label class="field-label" for="venue">宴客地點</label>
              <input type="text" id="venue" name="venue" maxlength="60" value="${escapeHtml(s.wedding.venue)}" placeholder="例如：○○飯店 3 樓宴會廳" autocomplete="off">
            </div>
          </div>
        </section>

        <div class="form-actions-bar">
          <button type="submit" class="btn btn-primary">${icon('check')}儲存設定</button>
        </div>
      </form>

      <section class="card">
        ${sectionHead('本機資料', '資料只存在這個瀏覽器中，不會上傳')}
        <dl class="dl">
          <div><dt>賓客名單</dt><dd>${fmtNumber(n.guests)} 筆</dd></div>
          <div><dt>桌次</dt><dd>${fmtNumber(n.tables)} 桌</dd></div>
          <div><dt>收禮／報到紀錄</dt><dd>${fmtNumber(n.records)} 筆</dd></div>
          <div class="span-all"><dt>裝置識別碼（自動產生，合併時辨識用）</dt><dd class="mono small">${escapeHtml(s.device.id || '—')}</dd></div>
        </dl>
        <p class="muted small mt-4">請固定使用同一個瀏覽器開啟；清除瀏覽器網站資料會一併刪除名單與禮金紀錄（備份請到「兩台合併」頁下載完整備份）。</p>
      </section>

      <section class="card" aria-labelledby="practiceTitle">
        <div class="card-head"><div>
          <h2 class="card-title" id="practiceTitle">練習完畢，開始正式登記</h2>
          <p class="card-sub">婚禮前用練習資料試用過收禮台的話，正式開始前按這裡</p>
        </div></div>
        <p class="small secondary">會刪除這台機器的<strong>全部收禮／報到紀錄與交班紀錄</strong>，紅包編號從 ${escapeHtml(formatEnvelopeNo(s.device.code || 'A', 1))} 重新開始。賓客名單與桌次不會動。刪除前會自動備份，按錯可以到「兩台合併」頁還原自動備份。</p>
        <div class="form-actions-bar mt-4">
          <button type="button" class="btn btn-danger" id="clearPractice" ${n.records ? '' : 'disabled'}>${icon('eraser')}清除練習紀錄</button>
        </div>
      </section>
    </div>`;

  view.querySelector('#clearPractice')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const recs = await listRecords();
    const gifts = recs.filter((r) => typeof r.amount === 'number');
    const ok = await confirmDialog({
      title: '清除練習紀錄，開始正式登記？',
      message: `將刪除 ${recs.length} 筆收禮／報到紀錄（${gifts.length} 個紅包）與全部交班紀錄，紅包編號從 001 重新開始。婚禮當天已經開始收禮後，請不要按這個。`,
      confirmText: '清除並重新開始',
      danger: true,
    });
    if (!ok) return;
    btn.disabled = true;
    try {
      const out = await clearPracticeRecords();
      toast(`已清除 ${out.records} 筆練習紀錄，紅包編號從 001 開始`, 'success');
      await render(view, ctx);
    } catch (err) {
      toast(err.message, 'error');
      btn.disabled = false;
    }
  });

  const form = view.querySelector('#settingsForm');
  const codeSel = form.elements.code;
  const preview = view.querySelector('#envelopePreview');

  const snapshot = () => JSON.stringify(Object.fromEntries(new FormData(form)));
  let saved = snapshot();
  ctx.setLeaveGuard(() => snapshot() !== saved);

  function updatePreview() {
    const c = codeSel.value;
    preview.innerHTML = c
      ? [1, 2, 3].map((i) => `<span class="envelope-tag">${escapeHtml(formatEnvelopeNo(c, i))}</span>`).join('') + '<span class="muted small">…</span>'
      : '<span class="muted small">選擇代號後顯示</span>';
  }
  codeSel.addEventListener('change', () => {
    codeSel.closest('.field').classList.remove('has-error');
    updatePreview();
  });
  updatePreview();

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(form));
    if (!fd.code) {
      codeSel.closest('.field').classList.add('has-error');
      codeSel.setAttribute('aria-invalid', 'true');
      codeSel.setAttribute('aria-describedby', 'deviceCodeError');
      codeSel.focus();
      return;
    }
    codeSel.removeAttribute('aria-invalid');
    codeSel.setAttribute('aria-describedby', 'deviceCodeHelp');

    const cur = loadSettings();
    // 已經用舊代號登記過紅包：改代號後，新紅包會用新前綴，舊紀錄維持原編號
    if (cur.device.code && fd.code !== cur.device.code) {
      const mine = (await listRecords()).filter((r) => r.deviceId === cur.device.id);
      if (mine.length) {
        const ok = await confirmDialog({
          title: `把裝置代號從 ${cur.device.code} 改成 ${fd.code}？`,
          message: `這台機器已登記 ${mine.length} 筆紀錄，舊紀錄的紅包編號（${cur.device.code}-xxx）不會改變，之後的新紅包會從 ${fd.code}-001 開始編號。請確認另一台沒有使用 ${fd.code}。`,
          confirmText: '確定修改',
          danger: true,
        });
        if (!ok) return;
      }
    }

    const okSave = updateSettings((d) => {
      d.device.code = fd.code;
      d.device.operator = fd.operator;
      d.wedding.groomName = fd.groomName;
      d.wedding.brideName = fd.brideName;
      d.wedding.date = fd.date || null;
      d.wedding.venue = fd.venue;
    });
    if (!okSave) {
      toast('設定無法儲存（瀏覽器可能停用了本機儲存空間）', 'error');
      return;
    }
    saved = snapshot();
    toast('設定已儲存', 'success');
    if (firstRun) ctx.navigate('desk');
  });
}
