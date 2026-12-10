/**
 * 禮金簿（純函式）：婚後給雙方家長看、以後回禮查詢用。
 *
 * - ledgerByGuest：每位有包禮金的賓客一列（同一人多包合計），依男方／女方 → 關係 → 姓名（注音）排列。
 * - ledgerRecords：每個紅包一列，依紅包編號排列（對照紅包袋用）。
 * - ledgerSummary：依所屬方、關係小計。
 * 範圍同統計看板：deviceId 有值＝只算這台登記的。
 */
import { compareEnvelope } from './handover.js';
import { compareZhuyin } from './phonetic.js';
import { tableLabel } from './model.js';
import { SIDES } from './constants.js';
import { fmtDateTime } from './utils.js';

const SIDE_ORDER = [...SIDES, null];

function scoped(records, deviceId) {
  return records.filter((r) => typeof r.amount === 'number' && (!deviceId || r.deviceId === deviceId));
}

function lookups({ guests, tables }) {
  return { guestById: new Map(guests.map((g) => [g.id, g])), tableById: new Map(tables.map((t) => [t.id, t])) };
}

export function ledgerByGuest(data, { deviceId = null } = {}) {
  const { guestById, tableById } = lookups(data);
  const rows = new Map();
  for (const r of scoped(data.records, deviceId).sort(compareEnvelope)) {
    const g = guestById.get(r.guestId);
    if (!rows.has(r.guestId)) {
      rows.set(r.guestId, {
        guestId: r.guestId,
        name: g?.name ?? '（賓客已刪除）',
        side: g?.side ?? null,
        group: g?.group ?? null,
        table: g?.tableId && tableById.get(g.tableId) ? tableLabel(tableById.get(g.tableId).name) : '',
        envelopes: [],
        amount: 0,
        deliveredBy: [],
        notes: [],
      });
    }
    const row = rows.get(r.guestId);
    row.envelopes.push(r.envelopeNo || '無編號');
    row.amount += r.amount;
    if (r.deliveredBy) row.deliveredBy.push(r.deliveredBy);
    if (r.note) row.notes.push(r.note);
  }
  return [...rows.values()].sort((a, b) => SIDE_ORDER.indexOf(a.side) - SIDE_ORDER.indexOf(b.side)
    || (a.group ? 0 : 1) - (b.group ? 0 : 1)
    || (a.group || '').localeCompare(b.group || '', 'zh-Hant-TW')
    || compareZhuyin(a.name, b.name));
}

export function ledgerRecords(data, { deviceId = null } = {}) {
  const { guestById } = lookups(data);
  return scoped(data.records, deviceId).sort(compareEnvelope).map((r) => {
    const g = guestById.get(r.guestId);
    return { ...r, name: g?.name ?? '（賓客已刪除）', side: g?.side ?? null, group: g?.group ?? null };
  });
}

/** 依所屬方 → 關係小計（列印與 Excel 的「小計」）。 */
export function ledgerSummary(byGuest) {
  const sides = new Map();
  for (const row of byGuest) {
    const sk = row.side || '未設定';
    if (!sides.has(sk)) sides.set(sk, { side: sk, guests: 0, envelopes: 0, amount: 0, groups: new Map() });
    const s = sides.get(sk);
    s.guests += 1;
    s.envelopes += row.envelopes.length;
    s.amount += row.amount;
    const gk = row.group || '未分類';
    const g = s.groups.get(gk) || { group: gk, guests: 0, envelopes: 0, amount: 0 };
    g.guests += 1;
    g.envelopes += row.envelopes.length;
    g.amount += row.amount;
    s.groups.set(gk, g);
  }
  return [...sides.values()].map((s) => ({ ...s, groups: [...s.groups.values()] }));
}

/** Excel 工作表（文字＋數字儲存格）。 */
export function ledgerSheets(data, opts = {}) {
  const byGuest = ledgerByGuest(data, opts);
  const recs = ledgerRecords(data, opts);
  const summary = ledgerSummary(byGuest);
  const total = byGuest.reduce((a, r) => a + r.amount, 0);
  return [
    {
      name: '禮金簿',
      rows: [['所屬方', '關係', '姓名', '桌次', '紅包數', '禮金', '紅包編號', '代包人', '備註'],
        ...byGuest.map((r) => [r.side || '', r.group || '', r.name, r.table, r.envelopes.length, r.amount, r.envelopes.join('、'), r.deliveredBy.join('、'), r.notes.join('；')]),
        ['', '', '合計', '', byGuest.reduce((a, r) => a + r.envelopes.length, 0), total, '', '', '']],
      widths: [8, 12, 14, 10, 8, 10, 20, 12, 30],
    },
    {
      name: '依紅包編號',
      rows: [['紅包編號', '姓名', '所屬方', '關係', '禮金', '實到人數', '代包人', '經手人', '機器', '登記時間', '備註'],
        ...recs.map((r) => [r.envelopeNo || '', r.name, r.side || '', r.group || '', r.amount, r.headcount ?? '', r.deliveredBy || '', r.operator || '', r.deviceCode || '', fmtDateTime(r.receivedAt), r.note || ''])],
      widths: [10, 14, 8, 12, 10, 9, 12, 12, 6, 22, 30],
    },
    {
      name: '小計',
      rows: [['所屬方', '關係', '人數', '紅包數', '禮金'],
        ...summary.flatMap((s) => [
          ...s.groups.map((g) => [s.side, g.group, g.guests, g.envelopes, g.amount]),
          [s.side, '小計', s.guests, s.envelopes, s.amount],
        ]),
        ['合計', '', byGuest.length, recs.length, total]],
      widths: [8, 14, 8, 8, 12],
    },
  ];
}
