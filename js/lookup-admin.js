/**
 * QR 自助查座位（管理頁）：產生座位查詢檔 seats.json、試查、QR code 立牌、婚後下架。
 * 查詢檔只有「姓名雜湊 → 桌名」（seat-lookup.js）；賓客用的查詢頁是獨立的 lookup.html。
 */
import { listGuests, listTables, getLookupConfig, saveLookupConfig, ValidationError } from './data-service.js';
import { computeListVersion } from './guest-package.js';
import { seatPreview, buildSeatFile, closedSeatFile, lookupSeat, newSalt } from './seat-lookup.js';
import { encodeQR, qrSvg } from './qrcode.js';
import { loadSettings } from './settings.js';
import { icon, toast, confirmDialog, sectionHead, withFocus } from './ui.js';
import { escapeHtml, fmtNumber, fmtDate, fmtDateTime } from './utils.js';
import { downloadText } from './excel.js';
import { refreshIcons } from './vendor.js';

/** 這次產生的查詢檔（給「試查」用；換頁保留，重新整理後要重新產生）。 */
let lastFile = null;
let testResult = null; // { name, tables }
let boardSize = 'A5';

function weddingTitle(s) {
  const couple = [s.wedding.groomName, s.wedding.brideName].filter(Boolean).join(' ＆ ');
  return couple ? `${couple} 婚宴` : '婚宴';
}

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export async function render(view, ctx) {
  view.innerHTML = '<div class="page stack" id="lookupAdmin"></div>';
  const page = view.querySelector('#lookupAdmin');
  let busy = false;

  async function draw() {
    const [guests, tables, cfg] = await Promise.all([listGuests(), listTables(), getLookupConfig()]);
    const s = loadSettings();
    const pv = seatPreview(guests, tables);
    const version = guests.length || tables.length ? await computeListVersion(guests, tables) : null;
    const last = cfg.last;
    const changed = last?.status === 'open' && last.listVersion !== version;
    const afterWedding = s.wedding.date && today() > s.wedding.date;
    let qr = null;
    let qrError = '';
    if (cfg.url) {
      try { qr = encodeQR(cfg.url); } catch (err) { qrError = err.message; }
    }

    page.innerHTML = `
      <section class="card">
        ${sectionHead('賓客自助查座位', '門口立牌放 QR code，賓客用自己的手機掃描、輸入姓名就看到桌號')}
        <ol class="steps-list">
          <li>按「<strong>產生查詢檔</strong>」下載 <span class="mono">seats.json</span>，用下方「試查」確認查得到。</li>
          <li>把 <span class="mono">seats.json</span> 放進專案的 <span class="mono">public</span> 資料夾（覆蓋舊的），用 GitHub Desktop 推送，約 1–2 分鐘後網站更新。</li>
          <li>填入查詢頁網址 → 用手機掃 QR code 測試 → 列印立牌。</li>
          <li>婚禮結束後按「<strong>下載下架檔</strong>」，同樣覆蓋 <span class="mono">public/seats.json</span> 並推送。</li>
        </ol>
        ${afterWedding && last?.status === 'open' ? `<div class="callout callout-warning mt-4">${icon('triangle-alert')}<div>婚禮已經結束，網站上的座位查詢檔還開著。請按「下載下架檔」覆蓋並推送，名單就不會留在網路上。</div></div>` : ''}
      </section>

      <section class="card" aria-labelledby="seatFileTitle">
        <div class="card-head"><div>
          <h2 class="card-title" id="seatFileTitle">座位查詢檔</h2>
          <p class="card-sub">只含「姓名雜湊 → 桌號」，不含姓名原文、關係、人數、金額</p>
        </div></div>
        <dl class="dl">
          <div><dt>會放進查詢檔</dt><dd>${fmtNumber(pv.included)} 位賓客（含別名共 ${fmtNumber(pv.keys)} 個可查的名字）</dd></div>
          <div><dt>沒有安排座位</dt><dd>${pv.unassigned.length ? `${fmtNumber(pv.unassigned.length)} 位（查不到，會請他們洽收禮台）` : '無'}</dd></div>
          <div><dt>上次產生</dt><dd>${last ? `${escapeHtml(fmtDateTime(last.at))}・${last.status === 'closed' ? '<strong>下架檔</strong>' : `${fmtNumber(last.included)} 位`}` : '尚未產生'}</dd></div>
        </dl>
        ${pv.unassigned.length ? `<details class="mt-2"><summary class="small">看沒有安排座位的賓客</summary><p class="small secondary">${escapeHtml(pv.unassigned.slice(0, 60).map((g) => g.name).join('、'))}${pv.unassigned.length > 60 ? '…' : ''}</p></details>` : ''}
        ${pv.sameName.length ? `<div class="callout mt-4">${icon('info')}<div>有同名的賓客坐不同桌：${escapeHtml(pv.sameName.slice(0, 6).map((l) => l[0]).join('、'))}${pv.sameName.length > 6 ? '…' : ''}。查詢頁會列出全部桌號，請他們不確定時洽收禮台。</div></div>` : ''}
        ${changed ? `<div class="callout callout-warning mt-4">${icon('triangle-alert')}<div>名單或座位在上次產生查詢檔之後<strong>有變更</strong>，請重新產生並推送。</div></div>` : ''}
        <div class="field mt-4">
          <label class="field-label" for="lookupNote">查詢頁顯示文字（選填）</label>
          <input id="lookupNote" class="input" maxlength="60" value="${escapeHtml(cfg.note)}" placeholder="例如：歡迎蒞臨，入座請洽桌上名牌">
          <p class="field-help">標題會用新人姓名（${escapeHtml(weddingTitle(s))}）${s.wedding.date ? `與日期 ${escapeHtml(fmtDate(s.wedding.date))}` : ''}，可在「裝置與婚禮設定」修改。</p>
        </div>
        <div class="form-actions-bar mt-4">
          <button type="button" class="btn btn-secondary" data-action="closed-file">${icon('file-x')}下載下架檔</button>
          <button type="button" class="btn btn-primary" data-action="gen-file" ${pv.included ? '' : 'disabled'}>${icon('file-down')}產生查詢檔</button>
        </div>
        <p class="small muted mt-2" id="genProgress" role="status"></p>

        ${lastFile ? `<div class="lookup-test mt-4">
          <h3 class="mini-title">試查（用剛產生的查詢檔，跟賓客手機上的結果相同）</h3>
          <form class="search-row" data-form="test" novalidate>
            <input id="testName" class="input" placeholder="輸入完整姓名" maxlength="40" autocomplete="off">
            <button type="submit" class="btn btn-secondary">${icon('search')}試查</button>
          </form>
          ${testResult ? `<p class="mt-2" role="status">${escapeHtml(testResult.name)}：${testResult.tables.length ? `<strong>${escapeHtml(testResult.tables.join('、'))}</strong>` : '<span class="text-danger">查無資料</span>（賓客會看到「請洽收禮台」）'}</p>` : ''}
        </div>` : ''}
      </section>

      <section class="card" aria-labelledby="qrTitle">
        <div class="card-head"><div>
          <h2 class="card-title" id="qrTitle">QR code 立牌</h2>
          <p class="card-sub">QR code 在本機產生，不經過任何外部服務</p>
        </div></div>
        <form class="field" data-form="url" novalidate>
          <label class="field-label" for="lookupUrl">查詢頁網址</label>
          <div class="search-row">
            <input id="lookupUrl" class="input" type="url" inputmode="url" value="${escapeHtml(cfg.url)}" placeholder="https://帳號.github.io/wedding-desk/lookup.html">
            <button type="submit" class="btn btn-secondary">${icon('check')}儲存</button>
          </div>
          <p class="field-help">網站網址後面加上 <span class="mono">lookup.html</span>。</p>
        </form>
        ${qr ? `<div class="qr-preview mt-4">
            <div class="qr-box">${qrSvg(qr, { title: '查詢座位 QR code' })}</div>
            <div class="qr-side">
              <p class="small secondary">先用手機相機掃描，確認能打開查詢頁、查得到自己的座位，再列印。</p>
              <a class="small mono break-all" href="${escapeHtml(cfg.url)}" target="_blank" rel="noopener">${escapeHtml(cfg.url)}</a>
              <fieldset class="mode-choice">
                <legend class="field-label">立牌尺寸</legend>
                <label class="check"><input type="radio" name="boardSize" value="A5" ${boardSize === 'A5' ? 'checked' : ''}> A5（桌上立牌）</label>
                <label class="check"><input type="radio" name="boardSize" value="A4" ${boardSize === 'A4' ? 'checked' : ''}> A4（門口海報架）</label>
              </fieldset>
              <div class="btn-row">
                <button type="button" class="btn btn-primary" data-action="print-board">${icon('printer')}列印立牌</button>
                <button type="button" class="btn btn-secondary" data-action="download-qr">${icon('image-down')}下載 QR 圖檔</button>
              </div>
            </div>
          </div>` : `<p class="small muted mt-2">${qrError ? escapeHtml(qrError) : '填入網址並儲存後，這裡會顯示 QR code。'}</p>`}
      </section>

      <section class="card">
        ${sectionHead('隱私說明', '')}
        <ul class="plain-list small secondary">
          <li>查詢檔放在公開網站上，任何人都可能下載。所以檔案裡<strong>沒有姓名原文</strong>，只有加上這場婚禮專屬亂數的雜湊值與桌號。</li>
          <li>查詢頁必須輸入<strong>完整姓名</strong>才查得到；不列名單、不提供相近姓名、不顯示同桌的人。</li>
          <li>禮金、關係、人數、電話、備註都不會放上網站，只存在你們兩台機器裡。</li>
          <li>限制：雜湊不是加密，有心人拿常見姓名逐一試，仍可能猜出部分賓客（已刻意讓每次試算變慢）。婚禮結束請記得下架。</li>
          <li>網站已設定不讓搜尋引擎收錄。</li>
        </ul>
      </section>

      <div class="print-only" id="printArea" aria-hidden="true"></div>`;
    refreshIcons();
  }

  async function generate() {
    const [guests, tables] = await Promise.all([listGuests(), listTables()]);
    const s = loadSettings();
    let cfg = await getLookupConfig();
    const note = page.querySelector('#lookupNote')?.value ?? cfg.note;
    try {
      cfg = await saveLookupConfig({ note, ...(cfg.salt ? {} : { salt: newSalt() }) });
    } catch (err) {
      if (err instanceof ValidationError) { toast(Object.values(err.errors)[0] || err.message, 'error'); return; }
      throw err;
    }
    const progress = page.querySelector('#genProgress');
    const file = await buildSeatFile({
      guests, tables, salt: cfg.salt,
      title: weddingTitle(s), date: s.wedding.date, note: cfg.note,
      onProgress: (done, total) => { if (progress) progress.textContent = `產生中… ${done}／${total}`; },
    });
    downloadText('seats.json', JSON.stringify(file));
    const version = await computeListVersion(guests, tables);
    const pv = seatPreview(guests, tables);
    await saveLookupConfig({ last: { at: file.generatedAt, status: 'open', listVersion: version, included: pv.included } });
    lastFile = file;
    testResult = null;
    toast('已下載 seats.json，請放到 public 資料夾後推送', 'success');
    await withFocus(draw);
    page.querySelector('#testName')?.focus();
  }

  async function downloadClosed() {
    const ok = await confirmDialog({
      title: '下載下架用的查詢檔？',
      message: '這個檔案沒有任何賓客資料。覆蓋網站上的 seats.json 並推送後，查詢頁會顯示「婚宴已圓滿結束，座位查詢已關閉」。婚禮前請不要推送它。',
      confirmText: '下載',
    });
    if (!ok) return;
    const s = loadSettings();
    const file = closedSeatFile({ title: weddingTitle(s) });
    downloadText('seats.json', JSON.stringify(file));
    await saveLookupConfig({ last: { at: file.generatedAt, status: 'closed', listVersion: null, included: 0 } });
    lastFile = null;
    testResult = null;
    toast('已下載下架檔，請覆蓋 public/seats.json 後推送', 'success');
    await withFocus(draw);
  }

  async function saveUrl() {
    const input = page.querySelector('#lookupUrl');
    try {
      await saveLookupConfig({ url: input.value });
      toast('已儲存查詢頁網址', 'success');
      await withFocus(draw);
    } catch (err) {
      if (err instanceof ValidationError) { toast(err.errors.url || err.message, 'error'); input.focus(); return; }
      throw err;
    }
  }

  async function printBoard() {
    const cfg = await getLookupConfig();
    const s = loadSettings();
    const qr = encodeQR(cfg.url);
    const box = page.querySelector('#printArea');
    box.innerHTML = `
      <style>@page { size: ${boardSize} portrait; margin: 12mm; }</style>
      <div class="qr-board is-${boardSize.toLowerCase()}">
        <p class="qr-board-couple">${escapeHtml(weddingTitle(s))}</p>
        ${s.wedding.date ? `<p class="qr-board-date">${escapeHtml(fmtDate(s.wedding.date))}</p>` : ''}
        <h1 class="qr-board-title">掃描查詢您的座位</h1>
        <div class="qr-board-code">${qrSvg(qr, { title: '查詢座位 QR code' })}</div>
        <p class="qr-board-steps">用手機相機掃描 → 輸入您的姓名 → 查看桌號</p>
        <p class="qr-board-help">查不到或沒有手機，請洽收禮台</p>
        <p class="qr-board-url">${escapeHtml(cfg.url)}</p>
      </div>`;
    window.print();
  }

  async function downloadQr() {
    const cfg = await getLookupConfig();
    downloadText('查詢座位QR.svg', qrSvg(encodeQR(cfg.url), { margin: 4, title: '查詢座位 QR code' }), 'image/svg+xml');
  }

  async function runTest() {
    const name = page.querySelector('#testName')?.value.trim();
    if (!name || !lastFile) return;
    const tables = await lookupSeat({ status: 'open', kdf: lastFile.kdf, entries: lastFile.entries }, name);
    testResult = { name, tables };
    await withFocus(draw);
    const input = page.querySelector('#testName');
    if (input) { input.value = name; input.select(); }
  }

  page.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn || busy) return;
    const a = btn.dataset.action;
    busy = true;
    btn.disabled = true;
    try {
      if (a === 'gen-file') await generate();
      else if (a === 'closed-file') await downloadClosed();
      else if (a === 'print-board') await printBoard();
      else if (a === 'download-qr') await downloadQr();
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      busy = false;
      if (btn.isConnected) btn.disabled = false;
    }
  });
  page.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target.dataset.form;
    if (f === 'url') await saveUrl();
    else if (f === 'test') await runTest();
  });
  page.addEventListener('change', (e) => {
    if (e.target.name === 'boardSize') boardSize = e.target.value;
  });

  ctx?.setLeaveGuard?.(() => busy);
  await draw();
}
