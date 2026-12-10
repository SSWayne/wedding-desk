/**
 * QR 自助查座位的查詢檔（純函式；收禮系統產生、查詢頁讀取，兩邊共用）。
 *
 * 隱私設計（需求分析第六節）：
 * - 檔案只有「姓名雜湊 → 桌名」，沒有姓名原文、男女方、關係、人數、金額。
 * - 雜湊：PBKDF2-SHA256（每場婚禮專屬隨機鹽值、反覆 ITERATIONS 次），取前 16 個十六進位字元。
 *   反覆運算讓「用常見姓名逐一猜」變慢很多，但雜湊不是加密，無法完全防止（說明見管理頁）。
 * - 姓名先用 nameKey 正規化（全形半形、臺／台、中文旁的空白、大小寫），賓客怎麼打都對得上。
 * - 別名也會產生雜湊；同名多人時同一個雜湊對到多個桌名。
 * - 沒有安排座位的賓客不放進檔案（查不到 → 請洽收禮台）。
 */
import { nameKey } from './utils.js';
import { guestKeys, tableLabel, compareTables } from './model.js';

export const SEATS_FORMAT = 'wedding-desk.seats';
export const SEATS_VERSION = 1;
export const ITERATIONS = 20000;
const HASH_HEX = 16;

function toBase64(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function fromBase64(text) {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

export function newSalt() {
  return toBase64(globalThis.crypto.getRandomValues(new Uint8Array(16)));
}

/** 一個姓名 → 雜湊（十六進位）。空白姓名回傳 null。 */
export async function hashName(name, { salt, iterations = ITERATIONS }) {
  const key = nameKey(name);
  if (!key) return null;
  const subtle = globalThis.crypto.subtle;
  const base = await subtle.importKey('raw', new TextEncoder().encode(key), 'PBKDF2', false, ['deriveBits']);
  const bits = await subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: fromBase64(salt), iterations }, base, 64);
  return [...new Uint8Array(bits)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, HASH_HEX);
}

/**
 * 產生查詢檔前的統計（不需雜湊，畫面即時顯示用）。
 * @returns {{ included: number, keys: number, unassigned: object[], sameName: string[][] }}
 */
export function seatPreview(guests, tables) {
  const tableById = new Map(tables.map((t) => [t.id, t]));
  const seated = guests.filter((g) => g.tableId && tableById.has(g.tableId));
  const byKey = new Map();
  for (const g of seated) {
    for (const k of new Set(guestKeys(g))) {
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k).push(g);
    }
  }
  const sameName = [...byKey.values()].filter((list) => new Set(list.map((g) => g.tableId)).size > 1).map((list) => list.map((g) => g.name));
  return {
    included: seated.length,
    keys: byKey.size,
    unassigned: guests.filter((g) => !g.tableId || !tableById.has(g.tableId)),
    sameName,
  };
}

/**
 * 產生查詢檔（seats.json 的內容）。
 * @param {{ guests: object[], tables: object[], salt: string, title?: string, date?: string|null, note?: string, iterations?: number,
 *   onProgress?: (done: number, total: number) => void }} opts
 */
export async function buildSeatFile({ guests, tables, salt, title = '', date = null, note = '', iterations = ITERATIONS, onProgress = null, now = new Date().toISOString() }) {
  const tableById = new Map(tables.map((t) => [t.id, t]));
  const byKey = new Map();
  for (const g of guests) {
    const t = g.tableId ? tableById.get(g.tableId) : null;
    if (!t) continue;
    for (const k of new Set(guestKeys(g))) {
      if (!byKey.has(k)) byKey.set(k, new Set());
      byKey.get(k).add(t);
    }
  }
  const keys = [...byKey.keys()];
  const entries = {};
  for (let i = 0; i < keys.length; i++) {
    const h = await hashName(keys[i], { salt, iterations });
    entries[h] = [...byKey.get(keys[i])].sort(compareTables).map((t) => tableLabel(t.name));
    if (onProgress && (i % 20 === 0 || i === keys.length - 1)) onProgress(i + 1, keys.length);
  }
  // 依雜湊排序：檔案裡的順序看不出原本名單的順序
  const sorted = Object.fromEntries(Object.keys(entries).sort().map((h) => [h, entries[h]]));
  return {
    format: SEATS_FORMAT,
    version: SEATS_VERSION,
    status: 'open',
    generatedAt: now,
    title, date, note,
    kdf: { name: 'PBKDF2-SHA256', iterations, salt, length: HASH_HEX },
    entries: sorted,
  };
}

/** 婚後下架用的空檔案：查詢頁顯示「查詢已關閉」。 */
export function closedSeatFile({ title = '', now = new Date().toISOString() } = {}) {
  return { format: SEATS_FORMAT, version: SEATS_VERSION, status: 'closed', generatedAt: now, title, entries: {} };
}

/**
 * 檢查查詢檔（查詢頁讀到的 JSON）。
 * @returns {{ file: object|null, error: string|null }}
 */
export function parseSeatFile(data) {
  if (!data || data.format !== SEATS_FORMAT) return { file: null, error: 'invalid' };
  if (data.version !== SEATS_VERSION) return { file: null, error: 'version' };
  if (data.status === 'closed') return { file: { status: 'closed', title: String(data.title || '') }, error: null };
  const kdf = data.kdf;
  if (!kdf || typeof kdf.salt !== 'string' || !Number.isInteger(kdf.iterations) || kdf.iterations < 1 || kdf.iterations > 1e6) {
    return { file: null, error: 'invalid' };
  }
  const entries = data.entries && typeof data.entries === 'object' ? data.entries : {};
  return {
    file: {
      status: 'open',
      title: String(data.title || '').slice(0, 80),
      date: typeof data.date === 'string' ? data.date.slice(0, 10) : null,
      note: String(data.note || '').slice(0, 200),
      kdf: { salt: kdf.salt, iterations: kdf.iterations },
      entries,
    },
    error: null,
  };
}

/**
 * 查詢：回傳桌名陣列（找不到＝空陣列）。只做完整比對，不提供相近姓名。
 */
export async function lookupSeat(file, name) {
  if (!file || file.status !== 'open') return [];
  const h = await hashName(name, file.kdf);
  if (!h) return [];
  const v = file.entries[h];
  return Array.isArray(v) ? v.filter((x) => typeof x === 'string').map((x) => x.slice(0, 40)) : [];
}
