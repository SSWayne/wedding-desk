/**
 * 座位與報到狀況（純函式）：每桌預計人數、已到人數、空位、狀態，以及臨時賓客的建議桌次。
 *
 * - 預計人數：賓客的 expectedCount 加總；沒填的算 1 位（另外回傳沒填的筆數，不假裝精確）。
 * - 已到人數：該賓客所有收禮／報到紀錄的實到人數（headcount）加總；headcount 為 null 的紀錄不計。
 * - 狀態：空桌（沒有安排賓客）、未到、部分到、全到（已到 ≥ 預計）。
 */
import { compareTables } from './model.js';

export const TABLE_STATUS = Object.freeze({
  empty: { label: '空桌', badge: 'badge-muted' },
  none: { label: '未到', badge: 'badge-neutral' },
  partial: { label: '部分到', badge: 'badge-warning' },
  full: { label: '全到', badge: 'badge-success' },
});

/** 每位賓客的已到人數與紀錄筆數。 */
export function arrivalsByGuest(records) {
  const map = new Map();
  for (const r of records) {
    if (!r.guestId) continue;
    const a = map.get(r.guestId) || { headcount: 0, records: 0 };
    a.records += 1;
    if (typeof r.headcount === 'number') a.headcount += r.headcount;
    map.set(r.guestId, a);
  }
  return map;
}

function expectedOf(g) {
  return g.expectedCount === null || g.expectedCount === undefined ? 1 : g.expectedCount;
}

function statusOf(guestCount, expected, arrived) {
  if (guestCount === 0) return 'empty';
  if (arrived <= 0) return 'none';
  return arrived >= expected ? 'full' : 'partial';
}

/**
 * @param {{ guests: object[], tables: object[], records?: object[] }} data
 * @returns {{ rows: object[], unassigned: object[], totals: object, arrivals: Map }}
 */
export function tableOccupancy({ guests, tables, records = [] }) {
  const arrivals = arrivalsByGuest(records);
  const byTable = new Map(tables.map((t) => [t.id, []]));
  const unassigned = [];
  for (const g of guests) {
    if (g.tableId && byTable.has(g.tableId)) byTable.get(g.tableId).push(g);
    else unassigned.push(g);
  }
  const byName = (a, b) => a.name.localeCompare(b.name, 'zh-Hant-TW');
  const rows = [...tables].sort(compareTables).map((table) => {
    const list = byTable.get(table.id).sort(byName);
    const expected = list.reduce((s, g) => s + expectedOf(g), 0);
    const arrived = list.reduce((s, g) => s + (arrivals.get(g.id)?.headcount || 0), 0);
    return {
      table,
      guests: list,
      expected,
      expectedMissing: list.filter((g) => g.expectedCount === null || g.expectedCount === undefined).length,
      arrived,
      arrivedGuests: list.filter((g) => arrivals.get(g.id)?.records).length,
      free: table.capacity - expected,
      over: expected > table.capacity,
      status: statusOf(list.length, expected, arrived),
    };
  });
  unassigned.sort(byName);
  const totals = {
    tables: rows.length,
    capacity: rows.reduce((s, r) => s + r.table.capacity, 0),
    expected: rows.reduce((s, r) => s + r.expected, 0),
    arrived: rows.reduce((s, r) => s + r.arrived, 0),
    free: rows.reduce((s, r) => s + Math.max(0, r.free), 0),
    overTables: rows.filter((r) => r.over).length,
    unassigned: unassigned.length,
    unassignedExpected: unassigned.reduce((s, g) => s + expectedOf(g), 0),
  };
  return { rows, unassigned, totals, arrivals };
}

/**
 * 臨時賓客的建議桌次：空位足夠的桌，依「空位多 → 桌次順序」，最多 limit 桌。
 * 主桌（新人與家長）不主動建議；需要時仍可在下拉選單選。
 * @param {object[]} rows tableOccupancy().rows
 * @param {number} needed 需要的座位數
 */
export function suggestTables(rows, needed = 1, limit = 3) {
  const n = Math.max(1, needed || 1);
  return rows
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => r.free >= n && !r.table.name.includes('主桌'))
    .sort((a, b) => b.r.free - a.r.free || a.i - b.i)
    .slice(0, limit)
    .map(({ r }) => r);
}
