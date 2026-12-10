/**
 * 資料模型：欄位定義、正規化、驗證、紅包編號（純函式，不可觸碰 DOM）。
 *
 * 三種實體：
 *   guest  賓客（名單）
 *   table  桌次
 *   record 收禮／報到紀錄：一筆＝一次在收禮台的登記。
 *          只報到不包＝amount 為 null；只包不到（託人帶來）＝headcount 為 0。
 *          每筆紀錄帶 deviceId／deviceCode，紅包編號前綴＝裝置代號（A-001），兩台合併不會撞號。
 *
 * 規則：空值一律為 null，不可當作 0（「未登記金額」和「0 元」意義不同）。
 */
import {
  SIDES, DEVICE_CODES, ENVELOPE_DIGITS, AMOUNT_MAX, HEADCOUNT_MAX, NAME_MAX, NOTE_MAX, GROUP_MAX,
  ALIAS_MAX_COUNT, DEFAULT_TABLE_CAPACITY, TABLE_CAPACITY_MAX, TABLE_NAME_MAX, OPERATOR_MAX,
} from './constants.js';
import { cleanText, toNumber, uid, nameKey } from './utils.js';

export class ValidationError extends Error {
  /** @param {Record<string, string>} errors 欄位 → 錯誤訊息 */
  constructor(errors, message = '資料驗證失敗') {
    super(`${message}：${Object.values(errors).join('；')}`);
    this.name = 'ValidationError';
    this.errors = errors;
  }
}

export class NotFoundError extends Error {
  constructor(message = '找不到資料') {
    super(message);
    this.name = 'NotFoundError';
  }
}

/* ---------------------------------------------------------------------
   欄位值解析
   --------------------------------------------------------------------- */

/** 「男／男方／新郎」→ 男方；「女／女方／新娘」→ 女方；其他 → null。 */
export function parseSide(value) {
  const t = nameKey(value);
  if (!t) return null;
  if (['男', '男方', '新郎', '新郎方', 'groom', 'm'].includes(t)) return '男方';
  if (['女', '女方', '新娘', '新娘方', 'bride', 'f'].includes(t)) return '女方';
  return SIDES.includes(value) ? value : undefined; // undefined＝看不懂（驗證時報錯）
}

/**
 * 整數欄位：「2」「2人」「２位」→ 2；空白 → null；看不懂 → 原字串（驗證時報錯）。
 */
export function parseCount(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return value;
  const t = String(value).normalize('NFKC').trim();
  if (t === '') return null;
  const m = t.match(/^(\d+)\s*(人|位|名|個|桌)?$/);
  if (m) return Number(m[1]);
  const n = toNumber(t);
  return n === null ? t : n;
}

/** 金額：「3,600」「3600元」「NT$3600」→ 3600；空白 → null；看不懂 → 原字串。 */
export function parseAmount(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return value;
  const t = String(value).normalize('NFKC').replace(/^(nt\$|\$)/i, '').replace(/元$/, '').trim();
  if (t === '') return null;
  const n = toNumber(t);
  return n === null ? String(value) : n;
}

/** 別名：陣列，或以「、，,；;／/」分隔的字串。去空白、去重複（依比對鍵）。 */
export function parseAliases(value) {
  const list = Array.isArray(value) ? value : String(value ?? '').split(/[、，,；;／/\n]/);
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const t = cleanText(item);
    if (!t) continue;
    const k = nameKey(t);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(t);
  }
  return out;
}

/** 桌名：「第8桌」「08」「8 桌」→「8」；「主桌」等文字保留。空白 → null。 */
export function parseTableName(value) {
  const t = cleanText(value === null || value === undefined ? null : String(value).normalize('NFKC'));
  if (!t) return null;
  const m = t.match(/^第?\s*0*(\d+)\s*桌?$/);
  if (m) return m[1] === '' ? '0' : m[1];
  return t.replace(/^第\s*(.+?)\s*桌$/, '$1');
}

/** 桌名排序：數字桌依數值，文字桌（主桌等）排最前面，再依 sortOrder。 */
export function compareTables(a, b) {
  const an = /^\d+$/.test(a.name) ? Number(a.name) : null;
  const bn = /^\d+$/.test(b.name) ? Number(b.name) : null;
  if ((a.sortOrder ?? 0) !== (b.sortOrder ?? 0)) return (a.sortOrder ?? 0) - (b.sortOrder ?? 0);
  if (an === null && bn !== null) return -1;
  if (an !== null && bn === null) return 1;
  if (an !== null && bn !== null) return an - bn;
  return a.name.localeCompare(b.name, 'zh-Hant-TW');
}

/** 顯示用桌名：「8」→「第 8 桌」，「主桌」→「主桌」。 */
export function tableLabel(name) {
  if (name === null || name === undefined || name === '') return '未安排';
  return /^\d+$/.test(name) ? `第 ${name} 桌` : name;
}

/* ---------------------------------------------------------------------
   紅包編號：<裝置代號>-<三位數以上流水號>，例如 A-001、B-120、A-1001
   --------------------------------------------------------------------- */

export function formatEnvelopeNo(code, n) {
  return `${code}-${String(n).padStart(ENVELOPE_DIGITS, '0')}`;
}

/** 解析紅包編號；可接受「a1」「A-1」「A001」等寫法。不合格回傳 null。 */
export function parseEnvelopeNo(value) {
  if (value === null || value === undefined) return null;
  const m = String(value).normalize('NFKC').trim().toUpperCase().match(/^([A-Z])\s*-?\s*(\d{1,6})$/);
  if (!m || !DEVICE_CODES.includes(m[1])) return null;
  const n = Number(m[2]);
  return n > 0 ? { code: m[1], n } : null;
}

/** 正規化紅包編號（「a1」→「A-001」）；空白 → null；看不懂 → 原字串（驗證時報錯）。 */
export function normalizeEnvelopeNo(value) {
  const t = cleanText(value);
  if (!t) return null;
  const p = parseEnvelopeNo(t);
  return p ? formatEnvelopeNo(p.code, p.n) : t;
}

/** 某裝置的下一個紅包流水號（已用的最大號＋1；中間的空號不回補，避免和紅包袋上已寫的號碼重複）。 */
export function nextEnvelopeNumber(records, code) {
  let max = 0;
  for (const r of records) {
    const p = parseEnvelopeNo(r.envelopeNo);
    if (p && p.code === code && p.n > max) max = p.n;
  }
  return max + 1;
}

/* ---------------------------------------------------------------------
   欄位定義（表單、驗證、匯入匯出欄位皆由此產生；新增欄位只改這裡）
   --------------------------------------------------------------------- */

/**
 * type：text｜select｜int｜aliases｜table
 * aliases：匯入時可辨識的欄位標題
 */
export const GUEST_FIELDS = Object.freeze([
  { key: 'name', label: '姓名', type: 'text', required: true, max: NAME_MAX, aliases: ['姓名', '名字', '賓客', '賓客姓名', '名稱', 'name'] },
  { key: 'side', label: '所屬方', type: 'select', options: SIDES, aliases: ['所屬方', '男方女方', '男女方', '所屬', '哪方', '方', 'side'] },
  { key: 'group', label: '關係', type: 'text', max: GROUP_MAX, aliases: ['關係', '分類', '類別', '群組', '關係分類', 'group'] },
  { key: 'expectedCount', label: '預計人數', type: 'int', min: 0, maxValue: HEADCOUNT_MAX, aliases: ['預計人數', '人數', '出席人數', '幾位', 'count'] },
  { key: 'tableId', label: '桌號', type: 'table', aliases: ['桌號', '桌次', '座位', '桌', 'table'] },
  { key: 'aliases', label: '別名', type: 'aliases', aliases: ['別名', '暱稱', '稱呼', 'alias'] },
  { key: 'note', label: '備註', type: 'text', max: NOTE_MAX, aliases: ['備註', '說明', 'note'] },
]);

/* ---------------------------------------------------------------------
   賓客
   --------------------------------------------------------------------- */

/**
 * @param {object} raw 表單或匯入的值
 * @param {object|null} existing 既有資料（編輯時）
 * @param {{ actor?: { deviceId?: string|null }, now?: string, keepTimestamps?: boolean }} opts
 */
export function normalizeGuest(raw, existing = null, { actor = {}, now = new Date().toISOString(), keepTimestamps = false } = {}) {
  const base = existing ? { ...existing } : {};
  const has = (k) => Object.prototype.hasOwnProperty.call(raw, k);
  const pick = (k, fn, fallback = null) => (has(k) ? fn(raw[k]) : (k in base ? base[k] : fallback));
  const g = {
    id: base.id || raw.id || uid(),
    name: pick('name', cleanText),
    side: pick('side', (v) => (v === null || v === '' ? null : parseSide(v))),
    group: pick('group', cleanText),
    expectedCount: pick('expectedCount', parseCount),
    tableId: pick('tableId', (v) => cleanText(v)),
    aliases: pick('aliases', parseAliases, []),
    note: pick('note', cleanText),
    source: base.source || (raw.source === 'walkin' ? 'walkin' : 'list'),
    createdBy: base.createdBy || raw.createdBy || actor.deviceId || null,
    createdAt: base.createdAt || (keepTimestamps && raw.createdAt) || now,
    updatedAt: keepTimestamps && raw.updatedAt ? raw.updatedAt : now,
  };
  return g;
}

function checkText(errors, key, label, value, { required = false, max = Infinity } = {}) {
  if (value === null || value === undefined || value === '') {
    if (required) errors[key] = `${label}不可空白`;
    return;
  }
  if (typeof value !== 'string') errors[key] = `${label}格式不正確`;
  else if (value.length > max) errors[key] = `${label}最多 ${max} 個字`;
}

function checkInt(errors, key, label, value, { min = 0, max = Infinity, required = false } = {}) {
  if (value === null || value === undefined) {
    if (required) errors[key] = `${label}不可空白`;
    return;
  }
  if (typeof value !== 'number' || !Number.isInteger(value)) errors[key] = `${label}必須是整數`;
  else if (value < min || value > max) errors[key] = `${label}必須介於 ${min}–${max}`;
}

/** @returns {Record<string, string>} 欄位 → 錯誤訊息；空物件＝通過 */
export function validateGuest(g) {
  const errors = {};
  checkText(errors, 'name', '姓名', g.name, { required: true, max: NAME_MAX });
  if (g.side === undefined) errors.side = '所屬方只能是「男方」或「女方」';
  else if (g.side !== null && !SIDES.includes(g.side)) errors.side = '所屬方只能是「男方」或「女方」';
  checkText(errors, 'group', '關係', g.group, { max: GROUP_MAX });
  checkInt(errors, 'expectedCount', '預計人數', g.expectedCount, { min: 0, max: HEADCOUNT_MAX });
  if (g.tableId !== null && typeof g.tableId !== 'string') errors.tableId = '桌號格式不正確';
  if (!Array.isArray(g.aliases)) errors.aliases = '別名格式不正確';
  else if (g.aliases.length > ALIAS_MAX_COUNT) errors.aliases = `別名最多 ${ALIAS_MAX_COUNT} 個`;
  else if (g.aliases.some((a) => typeof a !== 'string' || a.length > NAME_MAX)) errors.aliases = `每個別名最多 ${NAME_MAX} 個字`;
  checkText(errors, 'note', '備註', g.note, { max: NOTE_MAX });
  return errors;
}

/** 搜尋／比對用的鍵：姓名＋所有別名。 */
export function guestKeys(g) {
  return [g.name, ...(g.aliases || [])].map(nameKey).filter(Boolean);
}

/* ---------------------------------------------------------------------
   桌次
   --------------------------------------------------------------------- */

export function normalizeTable(raw, existing = null, { now = new Date().toISOString(), keepTimestamps = false } = {}) {
  const base = existing ? { ...existing } : {};
  const has = (k) => Object.prototype.hasOwnProperty.call(raw, k);
  const pick = (k, fn, fallback = null) => (has(k) ? fn(raw[k]) : (k in base ? base[k] : fallback));
  return {
    id: base.id || raw.id || uid(),
    name: pick('name', parseTableName),
    capacity: pick('capacity', parseCount, DEFAULT_TABLE_CAPACITY),
    sortOrder: pick('sortOrder', (v) => toNumber(v) ?? 0, 0),
    note: pick('note', cleanText),
    createdAt: base.createdAt || (keepTimestamps && raw.createdAt) || now,
    updatedAt: keepTimestamps && raw.updatedAt ? raw.updatedAt : now,
  };
}

export function validateTable(t) {
  const errors = {};
  checkText(errors, 'name', '桌名', t.name, { required: true, max: TABLE_NAME_MAX });
  checkInt(errors, 'capacity', '座位數', t.capacity, { min: 1, max: TABLE_CAPACITY_MAX, required: true });
  if (typeof t.sortOrder !== 'number' || !Number.isFinite(t.sortOrder)) errors.sortOrder = '排序必須是數字';
  checkText(errors, 'note', '備註', t.note, { max: NOTE_MAX });
  return errors;
}

/* ---------------------------------------------------------------------
   收禮／報到紀錄
   --------------------------------------------------------------------- */

/**
 * @param {{ actor?: { deviceId?: string|null, deviceCode?: string|null, operator?: string|null } }} opts
 *   新紀錄的裝置資訊取自 actor；既有紀錄保留原本的裝置（合併後仍看得出是哪台登記的）。
 */
export function normalizeRecord(raw, existing = null, { actor = {}, now = new Date().toISOString(), keepTimestamps = false } = {}) {
  const base = existing ? { ...existing } : {};
  const has = (k) => Object.prototype.hasOwnProperty.call(raw, k);
  const pick = (k, fn, fallback = null) => (has(k) ? fn(raw[k]) : (k in base ? base[k] : fallback));
  return {
    id: base.id || raw.id || uid(),
    guestId: pick('guestId', cleanText),
    deviceId: base.deviceId || raw.deviceId || actor.deviceId || null,
    deviceCode: base.deviceCode || raw.deviceCode || actor.deviceCode || null,
    operator: pick('operator', cleanText, cleanText(actor.operator)),
    envelopeNo: pick('envelopeNo', normalizeEnvelopeNo),
    amount: pick('amount', parseAmount),
    headcount: pick('headcount', parseCount),
    deliveredBy: pick('deliveredBy', cleanText), // 代包／代送的人（例如「A 幫 B 包」時填 A）
    note: pick('note', cleanText),
    receivedAt: pick('receivedAt', (v) => cleanText(v), now),
    createdAt: base.createdAt || (keepTimestamps && raw.createdAt) || now,
    updatedAt: keepTimestamps && raw.updatedAt ? raw.updatedAt : now,
  };
}

export function validateRecord(r) {
  const errors = {};
  if (!r.guestId) errors.guestId = '必須指定賓客';
  if (!DEVICE_CODES.includes(r.deviceCode)) errors.deviceCode = '尚未設定裝置代號';
  checkText(errors, 'operator', '經手人', r.operator, { max: OPERATOR_MAX });
  if (r.envelopeNo !== null) {
    const p = parseEnvelopeNo(r.envelopeNo);
    if (!p) errors.envelopeNo = '紅包編號格式應為「A-001」';
    else if (p.code !== r.deviceCode) errors.envelopeNo = `紅包編號前綴應為本機代號「${r.deviceCode}」`;
  }
  checkInt(errors, 'amount', '金額', r.amount, { min: 1, max: AMOUNT_MAX });
  checkInt(errors, 'headcount', '實到人數', r.headcount, { min: 0, max: HEADCOUNT_MAX });
  if (r.amount === null && r.headcount === null && !errors.amount && !errors.headcount) {
    errors.amount = '請填寫金額或實到人數';
  }
  checkText(errors, 'deliveredBy', '代包人', r.deliveredBy, { max: NAME_MAX });
  checkText(errors, 'note', '備註', r.note, { max: NOTE_MAX });
  if (!r.receivedAt || Number.isNaN(new Date(r.receivedAt).getTime())) errors.receivedAt = '登記時間格式不正確';
  return errors;
}
