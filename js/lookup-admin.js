/**
 * QR 自助查座位（管理頁）：產生座位查詢檔 seats.json、一鍵發布到網站、試查、QR code 立牌、婚後下架。
 * 查詢檔只有「姓名雜湊 → 桌名」（seat-lookup.js）；賓客用的查詢頁是獨立的 lookup.html。
 * 一鍵發布用使用者自己的 GitHub 鑰匙（github-publish.js），鑰匙只存在本機（settings.js）。
 */
import { listGuests, listTables, getLookupConfig, saveLookupConfig, ValidationError } from './data-service.js';
import { computeListVersion } from './guest-package.js';
import { seatPreview, buildSeatFile, closedSeatFile, lookupSeat, newSalt } from './seat-lookup.js';
import {
  publishFile, checkRepoAccess, waitForLive, repoFromPagesUrl, parseRepo, repoText,
  liveSeatsUrl, looksLikeToken, maskToken, TOKEN_HELP_URL,
} from './github-publish.js';
import { encodeQR, qrSvg } from './qrcode.js';
import { loadSettings, loadGithubToken, saveGithubToken } from './settings.js';
import { icon, toast, confirmDialog, sectionHead, withFocus } from './ui.js';
import { escapeHtml, fmtNumber, fmtDate, fmtDateTime } from './utils.js';
import { downloadText } from './excel.js';
import { refreshIcons } from './vendor.js';

/** 這次產生的查詢檔（給「試查」用；換頁保留，重新整理後要重新產生）。 */
let lastFile = null;
let testResult = null; // { name, tables }
let boardSize = 'A5';
/** 發布狀態（換頁保留；回到這頁時接著顯示）：{ kind: 'open'|'closed', phase: 'sending'|'waiting'|'live'|'late'|'error', at, message } */
let pub = null;
let pubRun = 0;
/** 目前畫面的重繪函式（等網站更新完成時通知；離開頁面後是 null）。 */
let redraw = null;

function weddingTitle(s) {
  const couple = [s.wedding.groomName, s.wedding.brideName].filter(Boolean).join(' ＆ ');
  return couple ? `${couple} 婚宴` : '婚宴';
}

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** 在 GitHub Pages 上開啟時，查詢頁網址可以直接推出來（換電腦不用重填）。 */
function autoLookupUrl() {
  const { hostname, href } = globalThis.location || {};
  if (!hostname || !hostname.endsWith('.github.io')) return '';
  try { return new URL('lookup.html', href.split('#')[0]).href; } catch { return ''; }
}

function targetRepo(cfg) {
  return (cfg.repo && parseRepo(cfg.repo)) || repoFromPagesUrl(cfg.url);
}

function publishStatusHtml() {
  if (!pub) return '';
  const what = pub.kind === 'closed' ? '下架檔' : '查詢檔';
  if (pub.phase === 'sending') return `<div class="callout mt-4">${icon('loader-circle')}<div>正在把${what}送到 GitHub…</div></div>`;
  if (pub.phase === 'waiting') return `<div class="callout mt-4">${icon('loader-circle')}<div>GitHub 已收到${what}，網站更新中（約 1–2 分鐘），可以先做別的事。</div></div>`;
  if (pub.phase === 'live') {
    return pub.kind === 'closed'
      ? `<div class="callout callout-success mt-4">${icon('circle-check')}<div>網站已下架（${escapeHtml(fmtDateTime(pub.at))}）。現在掃 QR code 會看到「座位查詢已關閉」，網路上不再有名單。</div></div>`
      : `<div class="callout callout-success mt-4">${icon('circle-check')}<div>網站已更新（${escapeHtml(fmtDateTime(pub.at))}），手機現在掃 QR code 就查得到。</div></div>`;
  }
  if (pub.phase === 'late') return `<div class="callout callout-warning mt-4">${icon('triangle-alert')}<div>GitHub 已收到${what}，但等了 5 分鐘網站還沒更新。請到 GitHub 專案的「Actions」分頁看部署是否失敗（紅色叉叉），或過幾分鐘用手機再試。</div></div>`;
  return `<div class="callout callout-danger mt-4">${icon('triangle-alert')}<div>發布失敗：${escapeHtml(pub.message || '')}</div></div>`;
}

export async function render(view, ctx) {
  view.innerHTML = '<div class="page stack" id="lookupAdmin"></div>';
  const page = view.querySelector('#lookupAdmin');
  let busy = false;

  async function draw() {
    const [guests, tables] = await Promise.all([listGuests(), listTables()]);
    let cfg = await getLookupConfig();
    const auto = autoLookupUrl();
    if (!cfg.url && auto) cfg = await saveLookupConfig({ url: auto });
    const s = loadSettings();
    const token = loadGithubToken();
    const repo = targetRepo(cfg);
    const pv = seatPreview(guests, tables);
    const version = guests.length || tables.length ? await computeListVersion(guests, tables) : null;
    const last = cfg.last;
    const changed = last?.status === 'open' && last.listVersion !== version;
    const afterWedding = s.wedding.date && today() > s.wedding.date;
    const canPublish = Boolean(token && repo && cfg.url);
    const sending = pub?.phase === 'sending';
    let qr = null;
    let qrError = '';
    if (cfg.url) {
      try { qr = encodeQR(cfg.url); } catch (err) { qrError = err.message; }
    }
    if (!page.isConnected) return;

    page.innerHTML = `
      <section class="card">
        ${sectionHead('賓客自助查座位', '門口立牌放 QR code，賓客用自己的手機掃描、輸入姓名就看到桌號')}
        <ol class="steps-list">
          <li>第一次使用：在下方「<strong>一鍵發布設定</strong>」貼上 GitHub 鑰匙（只要設定一次）。</li>
          <li>排好座位後按「<strong>發布到網站</strong>」，約 1–2 分鐘後手機就查得到；可先用「試查」確認。名單或座位改了就再按一次。</li>
          <li>用手機掃下方的 QR code 測試 → 列印立牌。</li>
          <li>婚禮結束後按「<strong>下架</strong>」，網路上就不會留著座位資料。</li>
        </ol>
        ${afterWedding && last?.status === 'open' ? `<div class="callout callout-warning mt-4">${icon('triangle-alert')}<div>婚禮已經結束，網站上的座位查詢檔還開著。請按下方的「${canPublish ? '下架' : '下載下架檔'}」，名單就不會留在網路上。</div></div>` : ''}
      </section>

      <section class="card" aria-labelledby="seatFileTitle">
        <div class="card-head"><div>
          <h2 class="card-title" id="seatFileTitle">座位查詢檔</h2>
          <p class="card-sub">只含「姓名雜湊 → 桌號」，不含姓名原文、關係、人數、金額</p>
        </div></div>
        <dl class="dl">
          <div><dt>會放進查詢檔</dt><dd>${fmtNumber(pv.included)} 位賓客（含別名共 ${fmtNumber(pv.keys)} 個可查的名字）</dd></div>
          <div><dt>沒有安排座位</dt><dd>${pv.unassigned.length ? `${fmtNumber(pv.unassigned.length)} 位（查不到，會請他們洽收禮台）` : '無'}</dd></div>
          <div><dt>上次產生</dt><dd>${last ? `${escapeHtml(fmtDateTime(last.at))}・${last.status === 'closed' ? '<strong>下架檔</strong>' : `${fmtNumber(last.included)} 位`}${last.published ? '・已發布到網站' : '・已下載'}` : '尚未產生'}</dd></div>
        </dl>
        ${pv.unassigned.length ? `<details class="mt-2"><summary class="small">看沒有安排座位的賓客</summary><p class="small secondary">${escapeHtml(pv.unassigned.slice(0, 60).map((g) => g.name).join('、'))}${pv.unassigned.length > 60 ? '…' : ''}</p></details>` : ''}
        ${pv.sameName.length ? `<div class="callout mt-4">${icon('info')}<div>有同名的賓客坐不同桌：${escapeHtml(pv.sameName.slice(0, 6).map((l) => l[0]).join('、'))}${pv.sameName.length > 6 ? '…' : ''}。查詢頁會列出全部桌號，請他們不確定時洽收禮台。</div></div>` : ''}
        ${changed ? `<div class="callout callout-warning mt-4">${icon('triangle-alert')}<div>名單或座位在上次產生查詢檔之後<strong>有變更</strong>，請重新${canPublish ? '發布' : '產生並上傳'}。</div></div>` : ''}
        <div class="field mt-4">
          <label class="field-label" for="lookupNote">查詢頁顯示文字（選填）</label>
          <input id="lookupNote" class="input" maxlength="60" value="${escapeHtml(cfg.note)}" placeholder="例如：歡迎蒞臨，入座請洽桌上名牌">
          <p class="field-help">標題會用新人姓名（${escapeHtml(weddingTitle(s))}）${s.wedding.date ? `與日期 ${escapeHtml(fmtDate(s.wedding.date))}` : ''}，可在「裝置與婚禮設定」修改。</p>
        </div>
        ${canPublish ? `
          <div class="form-actions-bar mt-4">
            <button type="button" class="btn btn-secondary" data-action="publish-closed" ${sending ? 'disabled' : ''}>${icon('cloud-off')}下架</button>
            <button type="button" class="btn btn-primary" data-action="publish-open" ${pv.included && !sending ? '' : 'disabled'}>${icon('cloud-upload')}發布到網站</button>
          </div>
          <details class="mt-2"><summary class="small">沒有網路或鑰匙失效時：下載檔案自己上傳</summary>
            <p class="small secondary mt-2">下載後到 GitHub 專案點進 <span class="mono">public</span> 資料夾 → Add file → Upload files，上傳 <span class="mono">seats.json</span>（同名會覆蓋）。</p>
            <div class="btn-row mt-2">
              <button type="button" class="btn btn-secondary btn-sm" data-action="gen-file" ${pv.included ? '' : 'disabled'}>${icon('file-down')}下載查詢檔</button>
              <button type="button" class="btn btn-secondary btn-sm" data-action="closed-file">${icon('file-x')}下載下架檔</button>
            </div>
          </details>`
        : `
          <div class="form-actions-bar mt-4">
            <button type="button" class="btn btn-secondary" data-action="closed-file">${icon('file-x')}下載下架檔</button>
            <button type="button" class="btn btn-primary" data-action="gen-file" ${pv.included ? '' : 'disabled'}>${icon('file-down')}產生查詢檔</button>
          </div>
          <p class="small muted mt-2">還沒設定 GitHub 鑰匙：下載後要自己到 GitHub 專案的 <span class="mono">public</span> 資料夾上傳。設定鑰匙後就能一鍵發布。</p>`}
        <p class="small muted mt-2" id="genProgress" role="status"></p>
        <div id="publishStatus" role="status">${publishStatusHtml()}</div>

        ${lastFile ? `<div class="lookup-test mt-4">
          <h3 class="mini-title">試查（用剛產生的查詢檔，跟賓客手機上的結果相同）</h3>
          <form class="search-row" data-form="test" novalidate>
            <input id="testName" class="input" placeholder="輸入完整姓名" maxlength="40" autocomplete="off">
            <button type="submit" class="btn btn-secondary">${icon('search')}試查</button>
          </form>
          ${testResult ? `<p class="mt-2" role="status">${escapeHtml(testResult.name)}：${testResult.tables.length ? `<strong>${escapeHtml(testResult.tables.join('、'))}</strong>` : '<span class="text-danger">查無資料</span>（賓客會看到「請洽收禮台」）'}</p>` : ''}
        </div>` : ''}
      </section>

      <section class="card" aria-labelledby="ghTitle">
        <div class="card-head"><div>
          <h2 class="card-title" id="ghTitle">一鍵發布設定（GitHub 鑰匙）</h2>
          <p class="card-sub">只要設定一次。鑰匙只存在這台電腦的瀏覽器，不會放進任何備份、禮金包或名單包</p>
        </div></div>
        <dl class="dl">
          <div><dt>發布到</dt><dd>${repo ? `<span class="mono">${escapeHtml(repoText(repo))}</span>（<span class="mono">public/seats.json</span>）` : '<span class="text-danger">不知道是哪個 GitHub 專案</span>，請在下方「進階」填寫'}</dd></div>
          <div><dt>鑰匙</dt><dd>${token ? `已設定（<span class="mono">${escapeHtml(maskToken(token))}</span>）` : '尚未設定'}</dd></div>
        </dl>
        ${token ? `
          <div class="btn-row mt-4">
            <button type="button" class="btn btn-secondary btn-sm" data-action="test-token">${icon('plug')}測試連線</button>
            <button type="button" class="btn btn-secondary btn-sm" data-action="remove-token">${icon('trash-2')}移除鑰匙</button>
          </div>
          <p class="small muted mt-2">換電腦時要在新電腦重新貼上鑰匙；忘了就照步驟重建一把。只有負責發布的那台需要設定。</p>`
        : `
          <ol class="steps-list mt-4">
            <li>登入 GitHub 後打開 <a href="${TOKEN_HELP_URL}" target="_blank" rel="noopener noreferrer">建立鑰匙頁面 ${icon('external-link')}</a>。</li>
            <li><strong>Token name</strong> 填「婚禮收禮台」；<strong>Expiration</strong> 選 Custom，設在婚禮後一個月（之後自動失效）。</li>
            <li><strong>Repository access</strong> 選「Only select repositories」，只勾 <span class="mono">${escapeHtml(repo?.repo || 'wedding-desk')}</span>。</li>
            <li><strong>Permissions</strong> → 加入「<strong>Contents</strong>」，選「<strong>Read and write</strong>」（Metadata 會自動加上，維持 Read-only）。其他都不用開。</li>
            <li>按 <strong>Generate token</strong>，複製 <span class="mono">github_pat_</span> 開頭的那串，貼到下面。</li>
          </ol>
          <form class="field mt-4" data-form="token" novalidate>
            <label class="field-label" for="ghToken">GitHub 鑰匙</label>
            <div class="search-row">
              <input id="ghToken" class="input mono" type="password" autocomplete="off" spellcheck="false" placeholder="github_pat_…">
              <button type="submit" class="btn btn-primary">${icon('key-round')}儲存並測試</button>
            </div>
            <p class="field-help">這把鑰匙只能改這個專案的檔案。GitHub 只會顯示一次，可以另外存在密碼管理器，換電腦時貼上。</p>
          </form>`}
        <details class="mt-4"${repo ? '' : ' open'}><summary class="small">進階：指定 GitHub 專案</summary>
          <form class="field mt-2" data-form="repo" novalidate>
            <label class="field-label" for="ghRepo">GitHub 專案（帳號/專案名稱）</label>
            <div class="search-row">
              <input id="ghRepo" class="input mono" value="${escapeHtml(cfg.repo)}" placeholder="${escapeHtml(repoText(repoFromPagesUrl(cfg.url)) || 'sswayne/wedding-desk')}" autocomplete="off" spellcheck="false">
              <button type="submit" class="btn btn-secondary">${icon('check')}儲存</button>
            </div>
            <p class="field-help">留白＝依查詢頁網址自動判斷。只有網站不是放在 GitHub Pages 預設網址時才需要填。</p>
          </form>
        </details>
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
          <p class="field-help">網站網址後面加上 <span class="mono">lookup.html</span>。${auto ? '從網站開啟時會自動帶入。' : ''}</p>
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
          <li>「發布到網站」只把這個查詢檔送到 GitHub；禮金、關係、人數、電話、備註都不會離開這台機器。</li>
          <li>查詢頁必須輸入<strong>完整姓名</strong>才查得到；不列名單、不提供相近姓名、不顯示同桌的人。</li>
          <li>限制：雜湊不是加密，有心人拿常見姓名逐一試，仍可能猜出部分賓客（已刻意讓每次試算變慢）。婚禮結束請記得下架。</li>
          <li>網站已設定不讓搜尋引擎收錄。</li>
        </ul>
      </section>

      <div class="print-only" id="printArea" aria-hidden="true"></div>`;
    refreshIcons();
  }
  redraw = () => withFocus(draw);

  /** 依目前名單產生查詢檔（不下載、不發布）。 */
  async function makeFile() {
    const [guests, tables] = await Promise.all([listGuests(), listTables()]);
    const s = loadSettings();
    let cfg = await getLookupConfig();
    const note = page.querySelector('#lookupNote')?.value ?? cfg.note;
    cfg = await saveLookupConfig({ note, ...(cfg.salt ? {} : { salt: newSalt() }) });
    const progress = page.querySelector('#genProgress');
    const file = await buildSeatFile({
      guests, tables, salt: cfg.salt,
      title: weddingTitle(s), date: s.wedding.date, note: cfg.note,
      onProgress: (done, total) => { if (progress) progress.textContent = `產生中… ${done}／${total}`; },
    });
    if (progress) progress.textContent = '';
    const version = await computeListVersion(guests, tables);
    const pv = seatPreview(guests, tables);
    return { file, last: { at: file.generatedAt, status: 'open', listVersion: version, included: pv.included } };
  }

  async function generate() {
    const { file, last } = await makeFile();
    downloadText('seats.json', JSON.stringify(file));
    await saveLookupConfig({ last: { ...last, published: false } });
    lastFile = file;
    testResult = null;
    toast('已下載 seats.json，請上傳到 GitHub 專案的 public 資料夾', 'success');
    await withFocus(draw);
    page.querySelector('#testName')?.focus();
  }

  async function downloadClosed() {
    const ok = await confirmDialog({
      title: '下載下架用的查詢檔？',
      message: '這個檔案沒有任何賓客資料。上傳覆蓋網站上的 seats.json 後，查詢頁會顯示「婚宴已圓滿結束，座位查詢已關閉」。婚禮前請不要上傳它。',
      confirmText: '下載',
    });
    if (!ok) return;
    const s = loadSettings();
    const file = closedSeatFile({ title: weddingTitle(s) });
    downloadText('seats.json', JSON.stringify(file));
    await saveLookupConfig({ last: { at: file.generatedAt, status: 'closed', listVersion: null, included: 0, published: false } });
    lastFile = null;
    testResult = null;
    toast('已下載下架檔，請上傳覆蓋 public/seats.json', 'success');
    await withFocus(draw);
  }

  /** 送到 GitHub，然後在背景等網站更新（換頁也繼續等）。 */
  async function publish(kind, file, last) {
    const cfg = await getLookupConfig();
    const repo = targetRepo(cfg);
    const run = ++pubRun;
    pub = { kind, phase: 'sending', at: file.generatedAt };
    await withFocus(draw);
    try {
      await publishFile({
        token: loadGithubToken(), repo, content: JSON.stringify(file),
        message: kind === 'closed' ? '下架座位查詢檔' : '更新座位查詢檔',
      });
    } catch (err) {
      pub = { kind, phase: 'error', at: file.generatedAt, message: err.message };
      await withFocus(draw);
      return;
    }
    await saveLookupConfig({ last: { ...last, published: true } });
    pub = { kind, phase: 'waiting', at: file.generatedAt };
    toast(kind === 'closed' ? '已送出下架檔，網站更新中' : '已送出查詢檔，網站更新中（約 1–2 分鐘）', 'success');
    await withFocus(draw);
    const url = liveSeatsUrl(cfg.url);
    waitForLive({ url, generatedAt: file.generatedAt, isCancelled: () => run !== pubRun }).then((live) => {
      if (run !== pubRun) return;
      pub = { ...pub, phase: live ? 'live' : 'late' };
      if (live) toast(kind === 'closed' ? '網站已下架座位查詢' : '網站已更新，手機查得到座位了', 'success');
      redraw?.();
    });
  }

  async function publishOpen() {
    const { file, last } = await makeFile();
    lastFile = file;
    testResult = null;
    await publish('open', file, last);
  }

  async function publishClosed() {
    const ok = await confirmDialog({
      title: '下架座位查詢？',
      message: '網站上的查詢檔會換成沒有任何賓客資料的下架檔，賓客掃 QR code 會看到「婚宴已圓滿結束，座位查詢已關閉」。婚禮前請不要按。之後要再開放，按「發布到網站」即可。',
      confirmText: '下架',
      danger: true,
    });
    if (!ok) return;
    const s = loadSettings();
    const file = closedSeatFile({ title: weddingTitle(s) });
    lastFile = null;
    testResult = null;
    await publish('closed', file, { at: file.generatedAt, status: 'closed', listVersion: null, included: 0 });
  }

  async function saveToken() {
    const input = page.querySelector('#ghToken');
    const token = input.value.trim();
    if (!looksLikeToken(token)) {
      toast('這看起來不是 GitHub 鑰匙（應該是 github_pat_ 開頭的一長串）', 'error');
      input.focus();
      return;
    }
    const cfg = await getLookupConfig();
    const repo = targetRepo(cfg);
    try {
      const info = await checkRepoAccess({ token, repo });
      saveGithubToken(token);
      toast(`已連上 ${info.fullName}，可以一鍵發布了`, 'success');
      await withFocus(draw);
    } catch (err) {
      toast(err.message, 'error');
      input.focus();
    }
  }

  async function testToken() {
    const cfg = await getLookupConfig();
    const info = await checkRepoAccess({ token: loadGithubToken(), repo: targetRepo(cfg) });
    toast(`連線正常：${info.fullName}`, 'success');
  }

  async function removeToken() {
    const ok = await confirmDialog({
      title: '移除這台電腦的 GitHub 鑰匙？',
      message: '移除後就不能一鍵發布，要再貼上鑰匙才行。鑰匙本身仍然有效；要讓它完全失效，請到 GitHub 的 Settings → Developer settings → Personal access tokens 刪除。',
      confirmText: '移除',
      danger: true,
    });
    if (!ok) return;
    saveGithubToken('');
    toast('已移除鑰匙', 'success');
    await withFocus(draw);
  }

  async function saveRepo() {
    const input = page.querySelector('#ghRepo');
    try {
      await saveLookupConfig({ repo: input.value });
      toast('已儲存 GitHub 專案', 'success');
      await withFocus(draw);
    } catch (err) {
      if (err instanceof ValidationError) { toast(err.errors.repo || err.message, 'error'); input.focus(); return; }
      throw err;
    }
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

  /** 按鈕／表單共用：同時只做一件事，錯誤用 toast 顯示。 */
  async function guarded(fn, btn = null) {
    if (busy) return;
    busy = true;
    if (btn) btn.disabled = true;
    try {
      await fn();
    } catch (err) {
      toast(err instanceof ValidationError ? (Object.values(err.errors)[0] || err.message) : err.message, 'error');
    } finally {
      busy = false;
      if (btn?.isConnected) btn.disabled = false;
    }
  }

  const ACTIONS = {
    'gen-file': generate,
    'closed-file': downloadClosed,
    'publish-open': publishOpen,
    'publish-closed': publishClosed,
    'test-token': testToken,
    'remove-token': removeToken,
    'print-board': printBoard,
    'download-qr': downloadQr,
  };
  const FORMS = { url: saveUrl, test: runTest, token: saveToken, repo: saveRepo };

  page.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]');
    const fn = btn && ACTIONS[btn.dataset.action];
    if (fn) guarded(fn, btn);
  });
  page.addEventListener('submit', (e) => {
    e.preventDefault();
    const fn = FORMS[e.target.dataset.form];
    if (fn) guarded(fn, e.target.querySelector('[type="submit"]'));
  });
  page.addEventListener('change', (e) => {
    if (e.target.name === 'boardSize') boardSize = e.target.value;
  });

  ctx?.setLeaveGuard?.(() => busy);
  await draw();
  const mine = redraw;
  return () => { if (redraw === mine) redraw = null; };
}
