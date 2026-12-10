/**
 * 名單包：婚前把賓客名單＋桌次從一台機器帶到另一台，讓兩台的賓客 ID 完全相同（純函式）。
 *
 * - 名單包只有名單與桌次（與婚禮資訊），不含任何收禮紀錄與金額。
 * - 名單版本（listVersion）由內容計算（id＋更新時間的雜湊），內容相同版本就相同；
 *   匯出與匯入時都記在 meta，第 6 階段合併時用來確認兩台是否從同一份名單開始。
 * - 合併規則（同房子系統）：同 ID 保留較新的版本；本機刪除紀錄較新時擋住舊資料復活；
 *   對方刪除、且本機刪除後沒再修改才刪除；已有收禮紀錄的賓客不刪除。
 */
import { normalizeGuest, validateGuest, normalizeTable, validateTable } from './model.js';
import { nameKey } from './utils.js';

export const PACKAGE_FORMAT = 'wedding-desk.guest-list';
export const PACKAGE_VERSION = 1;

/** 名單版本：依 guests／tables 的 id 與 updatedAt 計算 SHA-256，取前 12 碼。 */
export async function computeListVersion(guests, tables) {
  const parts = [
    ...tables.map((t) => `t:${t.id}:${t.updatedAt}`),
    ...guests.map((g) => `g:${g.id}:${g.updatedAt}`),
  ].sort();
  const bytes = new TextEncoder().encode(parts.join('\n'));
  const hash = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(hash)].slice(0, 6).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function buildGuestPackage({ guests, tables, tombstones = [], wedding = null, listVersion, actor = {}, now = new Date().toISOString() }) {
  return {
    format: PACKAGE_FORMAT,
    version: PACKAGE_VERSION,
    listVersion,
    exportedAt: now,
    exportedBy: { deviceId: actor.deviceId ?? null, deviceCode: actor.deviceCode ?? null, operator: actor.operator ?? null },
    wedding,
    tables,
    guests,
    deleted: tombstones.filter((t) => t.store === 'guests' || t.store === 'tables'),
  };
}

const ISO_RE = /^\d{4}-\d{2}-\d{2}T/;

/**
 * 讀取並檢查名單包。每筆資料都重新正規化＋驗證（防止被竄改或格式錯誤的檔案）。
 * @returns {{ pkg: object|null, errors: string[] }}
 */
export function parseGuestPackage(text) {
  let data;
  try {
    data = JSON.parse(String(text).replace(/^\uFEFF/, ''));
  } catch {
    return { pkg: null, errors: ['檔案不是有效的 JSON'] };
  }
  if (!data || typeof data !== 'object' || data.format !== PACKAGE_FORMAT) {
    return { pkg: null, errors: ['這不是本系統匯出的「名單包」檔案'] };
  }
  if (data.version !== PACKAGE_VERSION) {
    return { pkg: null, errors: [`名單包格式版本 ${data.version} 不支援，請兩台都更新到相同版本的系統`] };
  }
  if (!Array.isArray(data.guests) || !Array.isArray(data.tables)) {
    return { pkg: null, errors: ['名單包缺少賓客或桌次資料'] };
  }
  const errors = [];
  const tables = [];
  const tableIds = new Set();
  data.tables.forEach((raw, i) => {
    if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !ISO_RE.test(raw.updatedAt || '')) {
      errors.push(`第 ${i + 1} 個桌次缺少識別碼或更新時間`);
      return;
    }
    const t = normalizeTable(raw, null, { keepTimestamps: true });
    const e = validateTable(t);
    if (Object.keys(e).length) errors.push(`桌次「${t.name ?? '?'}」：${Object.values(e).join('；')}`);
    else { tables.push(t); tableIds.add(t.id); }
  });
  const guests = [];
  data.guests.forEach((raw, i) => {
    if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !ISO_RE.test(raw.updatedAt || '')) {
      errors.push(`第 ${i + 1} 位賓客缺少識別碼或更新時間`);
      return;
    }
    const g = normalizeGuest(raw, null, { keepTimestamps: true });
    const e = validateGuest(g);
    if (g.tableId && !tableIds.has(g.tableId)) g.tableId = null; // 指向不存在的桌次：改為未安排
    if (Object.keys(e).length) errors.push(`賓客「${g.name ?? '?'}」：${Object.values(e).join('；')}`);
    else guests.push(g);
  });
  if (errors.length) return { pkg: null, errors: errors.slice(0, 20) };
  const deleted = Array.isArray(data.deleted)
    ? data.deleted.filter((d) => d && typeof d.id === 'string' && ['guests', 'tables'].includes(d.store) && ISO_RE.test(d.deletedAt || ''))
      .map((d) => ({ id: d.id, store: d.store, deletedAt: d.deletedAt }))
    : [];
  const wedding = data.wedding && typeof data.wedding === 'object' ? data.wedding : null;
  return {
    pkg: {
      listVersion: typeof data.listVersion === 'string' ? data.listVersion.slice(0, 32) : null,
      exportedAt: typeof data.exportedAt === 'string' && ISO_RE.test(data.exportedAt) ? data.exportedAt : null,
      exportedBy: {
        deviceCode: typeof data.exportedBy?.deviceCode === 'string' ? data.exportedBy.deviceCode.slice(0, 2) : null,
        operator: typeof data.exportedBy?.operator === 'string' ? data.exportedBy.operator.slice(0, 20) : null,
      },
      wedding, tables, guests, deleted,
    },
    errors: [],
  };
}

/**
 * 比對名單包與本機資料，產生合併計畫（不寫入）。
 * @param {object} pkg parseGuestPackage 的結果
 * @param {{ guests: object[], tables: object[], tombstones: object[], records: object[] }} local
 * @param {{ mode?: 'merge'|'replace' }} opts replace＝以名單包取代本機名單（本機沒有任何收禮紀錄時才可用）
 */
export function analyzeGuestPackage(pkg, local, { mode = 'merge' } = {}) {
  const tomb = new Map(local.tombstones.map((t) => [t.id, t]));
  const guestHasRecords = new Set(local.records.map((r) => r.guestId));
  const result = {
    mode,
    canReplace: local.records.length === 0,
    putTables: [], putGuests: [], remove: [], tombstones: pkg.deleted,
    stats: {
      tables: { add: 0, update: 0, same: 0, keepLocal: 0 },
      guests: { add: 0, update: 0, same: 0, keepLocal: 0 },
      removeGuests: 0, removeTables: 0, blockedRemovals: [],
    },
    localOnlyGuests: [], nameConflicts: [],
  };

  if (mode === 'replace') {
    result.putTables = pkg.tables;
    result.putGuests = pkg.guests;
    result.stats.tables.add = pkg.tables.length;
    result.stats.guests.add = pkg.guests.length;
    const pkgIds = new Set([...pkg.guests.map((g) => g.id), ...pkg.tables.map((t) => t.id)]);
    result.remove = [
      ...local.guests.filter((g) => !pkgIds.has(g.id)).map((g) => ({ id: g.id, store: 'guests' })),
      ...local.tables.filter((t) => !pkgIds.has(t.id)).map((t) => ({ id: t.id, store: 'tables' })),
    ];
    result.stats.removeGuests = result.remove.filter((x) => x.store === 'guests').length;
    result.stats.removeTables = result.remove.filter((x) => x.store === 'tables').length;
    return result;
  }

  const mergeList = (incoming, localList, stats, out) => {
    const byId = new Map(localList.map((x) => [x.id, x]));
    for (const item of incoming) {
      const cur = byId.get(item.id);
      const t = tomb.get(item.id);
      if (!cur && t && t.deletedAt >= item.updatedAt) { stats.keepLocal++; continue; } // 本機已刪除且較新
      if (!cur) { out.push(item); stats.add++; continue; }
      if (cur.updatedAt === item.updatedAt) { stats.same++; continue; }
      if (item.updatedAt > cur.updatedAt) { out.push(item); stats.update++; } else stats.keepLocal++;
    }
  };
  mergeList(pkg.tables, local.tables, result.stats.tables, result.putTables);
  mergeList(pkg.guests, local.guests, result.stats.guests, result.putGuests);

  // 對方刪除：本機刪除後沒再修改才刪；有收禮紀錄的賓客不刪
  const localById = new Map([...local.guests, ...local.tables].map((x) => [x.id, x]));
  for (const d of pkg.deleted) {
    const cur = localById.get(d.id);
    if (!cur || cur.updatedAt > d.deletedAt) continue;
    if (d.store === 'guests' && guestHasRecords.has(d.id)) { result.stats.blockedRemovals.push(cur.name); continue; }
    result.remove.push({ id: d.id, store: d.store });
    if (d.store === 'guests') result.stats.removeGuests++; else result.stats.removeTables++;
  }

  // 本機有、名單包沒有（例如本機臨時新增的賓客）：保留，提示
  const pkgGuestIds = new Set(pkg.guests.map((g) => g.id));
  const removed = new Set(result.remove.map((r) => r.id));
  result.localOnlyGuests = local.guests.filter((g) => !pkgGuestIds.has(g.id) && !removed.has(g.id));
  // 同名但 ID 不同：通常是兩台各自匯入 Excel，合併時會對不起來
  const pkgKeys = new Map(pkg.guests.map((g) => [nameKey(g.name), g]));
  result.nameConflicts = result.localOnlyGuests.filter((g) => pkgKeys.has(nameKey(g.name))).map((g) => g.name);
  return result;
}
