/**
 * 使用者設定（localStorage）。賓客與禮金資料不放這裡，存在 IndexedDB（db.js）。
 * 讀寫都包在 try/catch：無痕模式或停用儲存時仍能以預設值運作。
 * 所有讀寫都經過 sanitizeSettings()，頁面可以信任設定值的型別。
 */
import { SETTINGS_KEY, DEVICE_CODES, OPERATOR_MAX, NAME_MAX } from './constants.js';
import { uid } from './utils.js';

export const DEFAULT_SETTINGS = Object.freeze({
  /** 本機裝置：合併時用來分辨是哪台登記的。 */
  device: {
    id: null,       // 自動產生的唯一識別碼（UUID），不需手動設定
    code: null,     // 裝置代號 A–Z（紅包編號前綴），兩台不可相同
    operator: '',   // 經手人（例如「Wayne」「妹妹」）
  },
  wedding: {
    groomName: '',
    brideName: '',
    date: null,     // 'YYYY-MM-DD'
    venue: '',
  },
  ui: {
    hideAmounts: false, // 隱藏金額模式（收禮台旁有人看時）
  },
});

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

/** 以預設值為底，深層合併已儲存的設定（新增欄位時舊資料也能正常讀取）。 */
function merge(base, saved) {
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return base;
  const out = { ...base };
  for (const key of Object.keys(base)) {
    const b = base[key];
    const s = saved[key];
    if (s === undefined) continue;
    out[key] = b && typeof b === 'object' && !Array.isArray(b) ? merge(b, s) : s;
  }
  return out;
}

const UUID_RE = /^[0-9a-z-]{8,64}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 字串欄位：非字串改為空字串，去頭尾空白，超過長度截斷。 */
function str(v, max) {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

/**
 * 型別與範圍檢查：任何不合格的值（型別錯誤、超出範圍、被竄改的備份檔等）一律改回預設值。
 */
export function sanitizeSettings(raw) {
  const s = merge(clone(DEFAULT_SETTINGS), raw);
  const date = typeof s.wedding.date === 'string' && DATE_RE.test(s.wedding.date)
    && !Number.isNaN(new Date(`${s.wedding.date}T00:00:00`).getTime()) ? s.wedding.date : null;
  return {
    device: {
      id: typeof s.device.id === 'string' && UUID_RE.test(s.device.id) ? s.device.id : null,
      code: DEVICE_CODES.includes(s.device.code) ? s.device.code : null,
      operator: str(s.device.operator, OPERATOR_MAX),
    },
    wedding: {
      groomName: str(s.wedding.groomName, NAME_MAX),
      brideName: str(s.wedding.brideName, NAME_MAX),
      date,
      venue: str(s.wedding.venue, 60),
    },
    ui: { hideAmounts: s.ui.hideAmounts === true },
  };
}

let cache = null;

export function loadSettings() {
  if (cache) return cache;
  let saved = null;
  try {
    saved = JSON.parse(globalThis.localStorage?.getItem(SETTINGS_KEY) || 'null');
  } catch {
    saved = null;
  }
  cache = sanitizeSettings(saved);
  return cache;
}

export function saveSettings(next) {
  cache = sanitizeSettings(next);
  try {
    globalThis.localStorage?.setItem(SETTINGS_KEY, JSON.stringify(cache));
    globalThis.dispatchEvent?.(new CustomEvent('settings:changed', { detail: cache }));
    return true;
  } catch {
    return false;
  }
}

export function updateSettings(mutator) {
  const draft = clone(loadSettings());
  mutator(draft);
  return saveSettings(draft);
}

/** 第一次開啟時產生裝置識別碼（之後不再改變）。 */
export function ensureDeviceId() {
  const s = loadSettings();
  if (s.device.id) return s.device.id;
  updateSettings((d) => { d.device.id = uid(); });
  return loadSettings().device.id;
}

/** 本機裝置是否已設定完成（有裝置代號才能登記收禮）。 */
export function isDeviceReady(s = loadSettings()) {
  return Boolean(s.device.id && s.device.code);
}

/** 寫入資料時記錄「是誰」：裝置識別碼、代號、經手人。 */
export function currentActor() {
  const s = loadSettings();
  return { deviceId: s.device.id, deviceCode: s.device.code, operator: s.device.operator || null };
}

/* GitHub 鑰匙（一鍵發布座位查詢檔用）：獨立的 key，不放進設定物件，
   也不進任何備份、禮金包、名單包；換電腦要重新貼上。 */
const GITHUB_TOKEN_KEY = 'wedding-desk:github-token';

export function loadGithubToken() {
  try { return globalThis.localStorage?.getItem(GITHUB_TOKEN_KEY) || ''; } catch { return ''; }
}

export function saveGithubToken(token) {
  try {
    const t = String(token ?? '').trim();
    if (t) globalThis.localStorage?.setItem(GITHUB_TOKEN_KEY, t);
    else globalThis.localStorage?.removeItem(GITHUB_TOKEN_KEY);
    return true;
  } catch {
    return false;
  }
}

/** 測試用：清除快取。 */
export function _resetSettingsCache() {
  cache = null;
}
