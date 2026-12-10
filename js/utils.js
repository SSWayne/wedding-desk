/**
 * 通用工具：數字解析、格式化、字串處理、姓名正規化。
 * 純函式模組，不可觸碰 DOM（測試直接在 Node 載入）。
 */

/** 將表單或匯入檔的值轉為數字；空字串、null、非數字回傳 null（代表「未填」而不是 0）。 */
export function toNumber(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const text = String(value).normalize('NFKC').trim().replace(/[,，\s]/g, '');
  if (text === '') return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

export function isBlank(value) {
  return value === null || value === undefined || (typeof value === 'string' && value.trim() === '');
}

export function sum(list) {
  return list.filter((v) => typeof v === 'number' && Number.isFinite(v)).reduce((a, b) => a + b, 0);
}

const EMPTY = '—';

/** 千分位數字，null 顯示「—」。 */
export function fmtNumber(value, digits = 0) {
  if (value === null || value === undefined || !Number.isFinite(value)) return EMPTY;
  return value.toLocaleString('zh-TW', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** 金額（新台幣元），例如「3,600 元」。null 顯示「—」。 */
export function fmtMoney(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return EMPTY;
  return `${fmtNumber(Math.round(value))} 元`;
}

const pad2 = (n) => String(n).padStart(2, '0');

export function fmtDate(iso) {
  if (!iso) return EMPTY;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return EMPTY;
  return `${d.getFullYear()}/${pad2(d.getMonth() + 1)}/${pad2(d.getDate())}`;
}

export function fmtDateTime(iso) {
  if (!iso) return EMPTY;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return EMPTY;
  return `${fmtDate(iso)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function uid() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** 延遲執行；回傳的函式附 cancel()，離開頁面時務必呼叫。 */
export function debounce(fn, wait = 200) {
  let t;
  const debounced = (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), wait);
  };
  debounced.cancel = () => clearTimeout(t);
  return debounced;
}

/* ---------------------------------------------------------------------
   姓名處理
   - cleanText：儲存與顯示用。去頭尾空白、全形空白與連續空白合併為一個半形空白。
   - nameKey：比對用（搜尋、重複檢查、合併、QR 查詢雜湊）。
     NFKC（全形英數→半形）、「臺→台」、移除中文字旁的空白、英文轉小寫。
   --------------------------------------------------------------------- */

/** 儲存前清理文字；空字串回傳 null。 */
export function cleanText(value) {
  if (value === null || value === undefined) return null;
  const t = String(value).replace(/\s+/g, ' ').trim(); // \s 已包含全形空白 U+3000
  return t === '' ? null : t;
}

const CJK = '\\u3400-\\u9fff\\uf900-\\ufaff';
const SPACE_NEAR_CJK = new RegExp(`(?<=[${CJK}])\\s+|\\s+(?=[${CJK}])`, 'g');

/** 常見異體字（只用於比對，不改變顯示）。 */
const VARIANTS = [['臺', '台'], ['峯', '峰'], ['羣', '群'], ['綫', '線']];

export function nameKey(value) {
  if (value === null || value === undefined) return '';
  let t = String(value).normalize('NFKC').replace(/\s+/g, ' ').trim();
  for (const [from, to] of VARIANTS) t = t.replaceAll(from, to);
  return t.replace(SPACE_NEAR_CJK, '').toLowerCase();
}
