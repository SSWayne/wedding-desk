/**
 * 統計計算（純函式，不可觸碰 DOM）。
 *
 * 範圍：當天各台「只看本機」（各自點錢交班），合併後可看「全部」。
 * 以 deviceId 篩選收禮紀錄；賓客與桌次是兩台共用的名單，不篩選。
 */
import { SIDES } from './constants.js';
import { compareTables } from './model.js';
import { sum } from './utils.js';

const UNSET = '未設定';

/**
 * @param {{ guests: object[], tables: object[], records: object[] }} data
 * @param {{ deviceId?: string|null }} opts deviceId 有值＝只算這台裝置登記的紀錄
 */
export function summarize({ guests, tables, records }, { deviceId = null } = {}) {
  const scoped = deviceId ? records.filter((r) => r.deviceId === deviceId) : records;
  const gifts = scoped.filter((r) => typeof r.amount === 'number');
  const guestById = new Map(guests.map((g) => [g.id, g]));
  const counted = guests.filter((g) => typeof g.expectedCount === 'number');

  const sideOf = (r) => guestById.get(r.guestId)?.side || UNSET;
  const bySide = [...SIDES, UNSET].map((side) => {
    const list = gifts.filter((r) => sideOf(r) === side);
    return {
      side,
      guests: guests.filter((g) => (g.side || UNSET) === side).length,
      envelopes: list.length,
      amount: sum(list.map((r) => r.amount)),
    };
  }).filter((row) => row.side !== UNSET || row.guests > 0 || row.envelopes > 0);

  const ops = new Map();
  for (const r of gifts) {
    const key = r.operator || UNSET;
    const row = ops.get(key) || { operator: key, envelopes: 0, amount: 0 };
    row.envelopes += 1;
    row.amount += r.amount;
    ops.set(key, row);
  }

  return {
    scope: deviceId ? 'device' : 'all',
    guestCount: guests.length,
    // 預計人數：只加總有填的人；n 為實際納入的賓客數（未填不當作 0）
    expectedHeadcount: counted.length ? sum(counted.map((g) => g.expectedCount)) : null,
    expectedHeadcountN: counted.length,
    tableCount: tables.length,
    seatCapacity: tables.length ? sum(tables.map((t) => t.capacity)) : null,
    seatedGuests: guests.filter((g) => g.tableId).length,
    checkedInGuests: new Set(scoped.map((r) => r.guestId)).size,
    arrivedHeadcount: sum(scoped.map((r) => r.headcount)),
    envelopeCount: gifts.length,
    totalAmount: sum(gifts.map((r) => r.amount)),
    recordCount: scoped.length,
    // 平均每包：沒有紅包時為 null（不是 0）
    averageAmount: gifts.length ? Math.round(sum(gifts.map((r) => r.amount)) / gifts.length) : null,
    kinds: {
      both: gifts.filter((r) => r.headcount !== 0).length,
      giftOnly: gifts.filter((r) => r.headcount === 0).length,
      checkinOnly: scoped.length - gifts.length,
      delivered: scoped.filter((r) => r.deliveredBy).length,
    },
    bySide,
    byOperator: [...ops.values()].sort((a, b) => b.amount - a.amount),
  };
}

/**
 * 依關係（賓客的 group）統計：名單筆數、已報到、紅包、禮金。
 * @returns {{ group: string, guests: number, checkedIn: number, envelopes: number, amount: number }[]}
 */
export function byGroup({ guests, records }, { deviceId = null } = {}) {
  const scoped = deviceId ? records.filter((r) => r.deviceId === deviceId) : records;
  const rows = new Map();
  const row = (k) => {
    if (!rows.has(k)) rows.set(k, { group: k, guests: 0, checkedIn: 0, envelopes: 0, amount: 0 });
    return rows.get(k);
  };
  const groupOf = new Map();
  for (const g of guests) {
    const k = g.group || '未分類';
    groupOf.set(g.id, k);
    row(k).guests += 1;
  }
  const seen = new Set();
  for (const r of scoped) {
    const k = groupOf.get(r.guestId) || '未分類';
    const x = row(k);
    if (!seen.has(r.guestId)) { seen.add(r.guestId); x.checkedIn += 1; }
    if (typeof r.amount === 'number') { x.envelopes += 1; x.amount += r.amount; }
  }
  return [...rows.values()].sort((a, b) => b.amount - a.amount || b.guests - a.guests || a.group.localeCompare(b.group, 'zh-Hant-TW'));
}

/**
 * 金額分布：每種金額幾包（由多到少）。超過 limit 種時，其餘合併成「其他」。
 * @returns {{ amount: number|null, label: string, count: number, total: number }[]}
 */
export function amountDistribution(records, { deviceId = null, limit = 10 } = {}) {
  const gifts = records.filter((r) => typeof r.amount === 'number' && (!deviceId || r.deviceId === deviceId));
  const m = new Map();
  for (const r of gifts) m.set(r.amount, (m.get(r.amount) || 0) + 1);
  const rows = [...m.entries()].map(([amount, count]) => ({ amount, label: null, count, total: amount * count }))
    .sort((a, b) => b.count - a.count || b.amount - a.amount);
  if (rows.length <= limit) return rows;
  const rest = rows.slice(limit - 1);
  return [...rows.slice(0, limit - 1), {
    amount: null, label: `其他 ${rest.length} 種`, count: sum(rest.map((r) => r.count)), total: sum(rest.map((r) => r.total)),
  }];
}

/**
 * 還沒報到的賓客（這台機器上沒有任何紀錄的人）；預計 0 位的不列。依桌次、姓名排序。
 * 合併前只看得到本機的紀錄，另一台登記的人也會出現在這裡。
 */
export function notArrived({ guests, tables, records }) {
  const arrived = new Set(records.map((r) => r.guestId));
  const tableById = new Map(tables.map((t) => [t.id, t]));
  const order = new Map([...tables].sort(compareTables).map((t, i) => [t.id, i]));
  return guests
    .filter((g) => !arrived.has(g.id) && g.expectedCount !== 0)
    .map((g) => ({ guest: g, table: tableById.get(g.tableId) || null }))
    .sort((a, b) => (a.table ? order.get(a.table.id) : 1e9) - (b.table ? order.get(b.table.id) : 1e9)
      || a.guest.name.localeCompare(b.guest.name, 'zh-Hant-TW'));
}
