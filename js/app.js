/**
 * 應用程式進入點：頁面註冊、hash 路由、側欄 / 頂欄、裝置狀態。
 * 各頁面模組匯出 render(view, ctx)，可回傳清除函式（離開頁面時呼叫）。
 */
import { openDB } from './db.js';
import { counts } from './data-service.js';
import { dependencyStatus, refreshIcons } from './vendor.js';
import { icon, toast, confirmDialog } from './ui.js';
import { escapeHtml } from './utils.js';
import { APP_NAME } from './constants.js';
import { loadSettings, updateSettings, ensureDeviceId, isDeviceReady } from './settings.js';
import * as dashboard from './dashboard.js';
import * as settingsPage from './settings-page.js';
import * as lookupAdmin from './lookup-admin.js';
import * as guests from './guests.js';
import * as guestImport from './guest-import-ui.js';
import * as merge from './merge.js';
import * as desk from './desk.js';
import * as tablesPage from './tables.js';
import * as handoverPage from './handover-page.js';
import { registerServiceWorker, requestPersistentStorage, initInstallHint } from './pwa.js';

/** 頁面註冊表。navParent：不在側欄顯示的頁面，要高亮哪個選單項目。 */
const PAGES = {
  desk: { title: '收禮台', crumb: '報到、收禮、查座位', icon: 'hand-coins', render: desk.render },
  dashboard: { title: '統計看板', crumb: '禮金與出席統計', icon: 'layout-dashboard', render: dashboard.render },
  handover: { title: '點錢核對', crumb: '交班點錢、交接單', icon: 'calculator', render: handoverPage.render },
  guests: { title: '賓客名單', crumb: '名單管理與 Excel 匯入', icon: 'users', render: guests.renderList },
  'guest-new': { title: '新增賓客', crumb: '賓客名單', icon: 'user-plus', render: (v, c) => guests.renderForm(v, c, 'create'), navParent: 'guests' },
  'guest-edit': { title: '編輯賓客', crumb: '賓客名單', icon: 'pencil', render: (v, c) => guests.renderForm(v, c, 'edit'), navParent: 'guests' },
  'guests-import': { title: '匯入名單', crumb: '賓客名單', icon: 'file-spreadsheet', render: guestImport.render, navParent: 'guests' },
  tables: { title: '桌次', crumb: '桌次與座位', icon: 'armchair', render: tablesPage.render },
  lookup: { title: 'QR 自助查座位', crumb: '賓客用手機查桌號', icon: 'qr-code', render: lookupAdmin.render },
  merge: { title: '兩台合併', crumb: '名單包、禮金包與合併', icon: 'git-merge', render: merge.render },
  settings: { title: '裝置與婚禮設定', crumb: '裝置代號、經手人、婚禮資訊', icon: 'settings', render: settingsPage.render },
};

const NAV_GROUPS = [
  { label: '婚禮當天', items: ['desk', 'dashboard', 'handover'] },
  { label: '婚前準備', items: ['guests', 'tables', 'lookup'] },
  { label: '資料', items: ['merge', 'settings'] },
];

/** 首頁：收禮台（婚禮當天最常用）。 */
const DEFAULT_PAGE = 'desk';

const view = document.getElementById('view');
let cleanup = null;
/** 離開頁面前的檢查（例如表單有未儲存變更）；回傳 true 代表需要確認。 */
let leaveGuard = null;
let currentHash = location.hash;

function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [name, query = ''] = raw.split('?');
  // 尚未設定裝置代號：先到設定頁（其他頁面仍可瀏覽，但會看到提醒）
  const fallback = isDeviceReady() ? DEFAULT_PAGE : 'settings';
  return { name: PAGES[name] ? name : fallback, params: new URLSearchParams(query) };
}

export function navigate(path) {
  location.hash = path.startsWith('#') ? path : `#/${path}`;
}

function renderNav(active) {
  const current = PAGES[active].navParent || active;
  document.getElementById('sidebarNav').innerHTML = NAV_GROUPS.map((g) => `
    <div class="nav-group">
      <div class="nav-group-label">${g.label}</div>
      ${g.items.map((key) => `
        <a class="nav-link${key === current ? ' active' : ''}" href="#/${key}" data-page="${key}"${key === current ? ' aria-current="page"' : ''}>
          ${icon(PAGES[key].icon)}<span>${PAGES[key].title}</span>
        </a>`).join('')}
    </div>`).join('');
}

/** 頂欄：裝置代號＋經手人、隱藏金額按鈕；未設定裝置時顯示提醒。 */
function renderDeviceState() {
  const s = loadSettings();
  const chip = document.getElementById('deviceChip');
  if (isDeviceReady(s)) {
    chip.className = 'device-chip';
    chip.innerHTML = `<span class="device-code">${escapeHtml(s.device.code)}</span><span class="device-op">${escapeHtml(s.device.operator || '未填經手人')}</span>`;
    chip.setAttribute('aria-label', `本機為 ${s.device.code} 機，經手人 ${s.device.operator || '未填'}，前往裝置設定`);
  } else {
    chip.className = 'device-chip is-unset';
    chip.innerHTML = `${icon('triangle-alert')}<span class="device-op">尚未設定裝置</span>`;
    chip.setAttribute('aria-label', '尚未設定裝置，前往裝置設定');
  }
  const btn = document.getElementById('hideAmountsBtn');
  // 切換按鈕：名稱固定為「隱藏金額」，狀態由 aria-pressed 表達
  btn.setAttribute('aria-pressed', String(s.ui.hideAmounts));
  btn.title = s.ui.hideAmounts ? '目前已隱藏金額，按一下顯示' : '隱藏金額（收禮台旁有人看時）';
  btn.classList.toggle('is-on', s.ui.hideAmounts);
  btn.innerHTML = icon(s.ui.hideAmounts ? 'eye-off' : 'eye');

  const notice = document.getElementById('setupNotice');
  const onSettings = parseHash().name === 'settings';
  notice.hidden = isDeviceReady(s) || onSettings;
  if (!notice.hidden) {
    notice.innerHTML = `${icon('triangle-alert')}<div class="notice-body">這台機器還沒設定<strong>裝置代號</strong>（紅包編號前綴，兩台不可相同），設定前不能登記收禮。</div>
      <div class="notice-actions"><a class="btn btn-sm btn-primary" href="#/settings">前往設定</a></div>`;
  }

  const w = s.wedding;
  const couple = [w.groomName, w.brideName].filter(Boolean).join(' ＆ ');
  document.getElementById('brandSub').textContent = couple ? `${couple} 的婚禮` : '收禮金與座位查詢';
  refreshIcons();
}

let routeSeq = 0;

async function route() {
  const { name, params } = parseHash();
  const page = PAGES[name];
  const seq = ++routeSeq; // 較慢的舊頁面載入完成時，不可覆蓋較新的頁面

  if (typeof cleanup === 'function') cleanup();
  cleanup = null;
  leaveGuard = null;
  currentHash = location.hash;

  renderNav(name);
  renderDeviceState();
  document.getElementById('pageTitle').textContent = page.title;
  document.getElementById('crumbs').innerHTML = page.navParent
    ? `<a href="#/${page.navParent}">${escapeHtml(PAGES[page.navParent].title)}</a> / ${escapeHtml(page.title)}`
    : `${APP_NAME} / ${escapeHtml(page.crumb)}`;
  document.title = `${page.title}｜${APP_NAME}`;
  closeSidebar();

  view.innerHTML = '';
  const ctx = {
    params,
    navigate,
    refreshStatus: updateStorageStatus,
    setLeaveGuard: (fn) => { leaveGuard = fn; },
  };
  try {
    const done = await page.render(view, ctx);
    if (seq !== routeSeq) {
      if (typeof done === 'function') done();
      route();
      return;
    }
    cleanup = done;
  } catch (err) {
    if (seq !== routeSeq) return;
    console.error(err);
    view.innerHTML = `<div class="card"><div class="empty-state">
      <div class="empty-icon">${icon('triangle-alert')}</div>
      <h3>頁面載入失敗</h3><p>${escapeHtml(err.message || String(err))}</p></div></div>`;
  }
  refreshIcons();
  updateStorageStatus();
  // 頁面自己把焦點放在某個欄位時（例如收禮台的搜尋框）不要搶走
  if (!view.contains(document.activeElement)) view.focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

async function updateStorageStatus() {
  const pill = document.getElementById('storageStatus');
  const txt = pill.querySelector('.txt');
  try {
    await openDB();
    const n = await counts();
    pill.className = 'storage-pill ok';
    txt.textContent = `資料庫已連線 · 賓客 ${n.guests} · 紀錄 ${n.records}`;
  } catch (err) {
    pill.className = 'storage-pill error';
    txt.textContent = '資料庫無法使用';
    console.error(err);
  }
}

/* ---- 側欄（平板 / 手機為抽屜） ---- */
const sidebar = document.getElementById('sidebar');
const scrim = document.getElementById('sidebarScrim');
const menuBtn = document.getElementById('menuBtn');
const drawerQuery = window.matchMedia('(max-width: 1024px)');

/** 抽屜模式下，收合的側欄設為 inert：看不見的連結不可被 Tab 或螢幕報讀器讀到。 */
function syncSidebarA11y() {
  const open = sidebar.classList.contains('open');
  sidebar.inert = drawerQuery.matches && !open;
  menuBtn.setAttribute('aria-expanded', String(open));
}
function openSidebar() {
  sidebar.classList.add('open');
  scrim.hidden = false;
  syncSidebarA11y();
  sidebar.querySelector('.nav-link.active, .nav-link')?.focus();
}
function closeSidebar({ returnFocus = false } = {}) {
  const wasOpen = sidebar.classList.contains('open');
  sidebar.classList.remove('open');
  scrim.hidden = true;
  syncSidebarA11y();
  if (wasOpen && returnFocus) menuBtn.focus();
}
menuBtn.addEventListener('click', openSidebar);
scrim.addEventListener('click', () => closeSidebar({ returnFocus: true }));
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSidebar({ returnFocus: true }); });
drawerQuery.addEventListener('change', syncSidebarA11y);
syncSidebarA11y();

/* ---- 隱藏金額 ---- */
document.getElementById('hideAmountsBtn').addEventListener('click', () => {
  updateSettings((d) => { d.ui.hideAmounts = !d.ui.hideAmounts; });
  toast(loadSettings().ui.hideAmounts ? '已隱藏金額' : '已顯示金額');
});

/* ---- 依賴檢查 ---- */
function checkDependencies() {
  const missing = dependencyStatus().filter((d) => !d.loaded);
  const box = document.getElementById('vendorNotice');
  if (!missing.length) { box.hidden = true; return; }
  box.innerHTML = `${icon('triangle-alert')}<div>以下外部元件未載入：${missing
    .map((d) => `<strong>${escapeHtml(d.name)}</strong>（影響：${escapeHtml(d.affects)}）`)
    .join('、')}。請執行 <code>npm install</code> 後重新整理。</div>`;
  box.hidden = false;
}

function confirmLeave() {
  return confirmDialog({
    title: '放棄未儲存的變更？',
    message: '表單內容尚未儲存，離開後將會遺失。',
    confirmText: '放棄並離開',
    cancelText: '繼續編輯',
    danger: true,
  });
}

// 點擊站內連結：在網址改變「之前」就先確認，取消時歷史紀錄完全不受影響
document.addEventListener('click', async (e) => {
  const a = e.target.closest('a[href^="#/"]');
  if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || a.target === '_blank') return;
  if (!(leaveGuard && leaveGuard())) return;
  e.preventDefault();
  if (!(await confirmLeave())) return;
  leaveGuard = null;
  location.hash = a.getAttribute('href');
}, true);

// 瀏覽器上一頁／下一頁或手動改網址：網址已改變，取消時以 pushState 回到表單網址
async function onHashChange() {
  if (leaveGuard && leaveGuard()) {
    const target = location.hash;
    history.pushState(null, '', currentHash || `#/${DEFAULT_PAGE}`);
    if (!(await confirmLeave())) return;
    leaveGuard = null;
    if (location.hash !== target) { history.back(); return; }
  }
  route();
}

window.addEventListener('hashchange', onHashChange);
window.addEventListener('beforeunload', (e) => {
  if (leaveGuard && leaveGuard()) { e.preventDefault(); e.returnValue = ''; }
});
// 第一次寫入資料時申請永久儲存（瀏覽器空間不足時比較不會清掉禮金資料）
let persistRequested = false;
window.addEventListener('data:changed', () => {
  updateStorageStatus();
  if (!persistRequested) { persistRequested = true; requestPersistentStorage(); }
});
// 隱藏金額、裝置代號等設定改變：更新頂欄；隱藏金額要重繪目前頁面上的金額
let lastHide = loadSettings().ui.hideAmounts;
window.addEventListener('settings:changed', (e) => {
  renderDeviceState();
  if (e.detail.ui.hideAmounts !== lastHide) {
    lastHide = e.detail.ui.hideAmounts;
    if (!(leaveGuard && leaveGuard())) route();
  }
});
window.addEventListener('unhandledrejection', (e) => {
  console.error(e.reason);
  toast(`發生錯誤：${e.reason?.message || e.reason}`, 'error');
});

ensureDeviceId();
checkDependencies();
route();
registerServiceWorker();
initInstallHint(document.getElementById('installHint'));
