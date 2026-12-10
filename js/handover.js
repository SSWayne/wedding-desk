/**
 * 交班點錢核對（純函式，可在 Node 測試）。
 *
 * 流程：選範圍（本機、所屬方、從上次交班之後）→ 點鈔（各面額張數）→ 與登記總額比對 → 存成交班紀錄、列印交接單。
 * 交班紀錄只屬於登記的那台機器（存在 meta 的 handovers），不影響收禮紀錄。
 */
import { parseEnvelopeNo } from './model.js';

/** 新台幣面額（禮金幾乎都是鈔票；硬幣合在一起輸入「零錢」）。 */
export const BILLS = Object.freeze([2000, 1000, 500, 200, 100]);

/**
 * 點鈔合計。
 * @param {Record<string, number|string|null>} counts 面額 → 張數；coins：零錢總額
 * @returns {{ total: number, bills: number, invalid: string[] }} invalid：看不懂的欄位
 */
export function countedTotal(counts = {}) {
  let total = 0;
  let bills = 0;
  const invalid = [];
  const asInt = (v) => {
    if (v === null || v === undefined || v === '') return 0;
    const n = Number(String(v).normalize('NFKC').replace(/[,\s]/g, ''));
    return Number.isInteger(n) && n >= 0 ? n : NaN;
  };
  for (const b of BILLS) {
    const n = asInt(counts[b]);
    if (Number.isNaN(n)) { invalid.push(String(b)); continue; }
    total += b * n;
    bills += n;
  }
  const coins = asInt(counts.coins);
  if (Number.isNaN(coins)) invalid.push('coins');
  else total += coins;
  return { total, bills, invalid };
}

/**
 * 這筆紀錄是否已經在某次交班點過。
 * 有 recordIds 的交班＝依當時實際點過的紅包逐筆判斷：只報到後來補上金額、賓客後來改了所屬方，都不會漏算或重算。
 * 舊格式（沒有 recordIds）才退回用時間與所屬方判斷（「全部」的交班涵蓋男方和女方）。
 */
function isCovered(r, side, handovers) {
  return handovers.some((h) => {
    if (Array.isArray(h.recordIds)) return h.recordIds.includes(r.id);
    return h.deviceId === r.deviceId
      && (!h.side || h.side === side)
      && (!h.since || r.receivedAt > h.since)
      && r.receivedAt <= h.until;
  });
}

/**
 * 這次交班要核對的紀錄：之前的交班已點過的排除（handovers 傳空陣列＝從頭重點）。
 * @param {{ records: object[], guests: object[] }} data
 * @param {{ deviceId?: string|null, side?: ''|'男方'|'女方'|'未設定', handovers?: object[], since?: string|null, until?: string }} opts
 *   since：只用來顯示與存檔（上次交班的時間）；實際排除依 handovers 逐筆判斷
 */
export function handoverScope({ records, guests }, {
  deviceId = null, side = '', handovers = [], since = null, until = new Date().toISOString(),
} = {}) {
  const guestById = new Map(guests.map((g) => [g.id, g]));
  const sideOf = (r) => guestById.get(r.guestId)?.side || '未設定';
  const list = records.filter((r) => (!deviceId || r.deviceId === deviceId)
    && (!side || sideOf(r) === side)
    && r.receivedAt <= until
    && !isCovered(r, sideOf(r), handovers));
  const gifts = list.filter((r) => typeof r.amount === 'number');
  gifts.sort(compareEnvelope);
  const byOperator = new Map();
  for (const r of gifts) {
    const k = r.operator || '未填';
    const row = byOperator.get(k) || { operator: k, envelopes: 0, amount: 0 };
    row.envelopes += 1;
    row.amount += r.amount;
    byOperator.set(k, row);
  }
  return {
    gifts: gifts.map((r) => ({ ...r, guestName: guestById.get(r.guestId)?.name ?? '（賓客已刪除）', side: sideOf(r) })),
    envelopes: gifts.length,
    amount: gifts.reduce((s, r) => s + r.amount, 0),
    checkinOnly: list.length - gifts.length,
    noNumber: gifts.filter((r) => !r.envelopeNo).length,
    byOperator: [...byOperator.values()].sort((a, b) => b.amount - a.amount),
    since,
    until,
  };
}

/** 依紅包編號排序（A-002 在 A-010 前面；沒有編號的排最後）。 */
export function compareEnvelope(a, b) {
  const pa = parseEnvelopeNo(a.envelopeNo);
  const pb = parseEnvelopeNo(b.envelopeNo);
  if (!pa && !pb) return String(a.receivedAt).localeCompare(String(b.receivedAt));
  if (!pa) return 1;
  if (!pb) return -1;
  return pa.code.localeCompare(pb.code) || pa.n - pb.n;
}

/**
 * 某代號在 [from, to] 之間沒有對應紀錄的號碼（多半是登記後刪除），點紅包數時提醒「這些號碼本來就沒有」。
 * @param {object[]} records 全部紀錄（含其他範圍，判斷號碼是否存在）
 */
export function missingNumbers(records, code, from, to) {
  if (!code || !(to >= from)) return [];
  const used = new Set();
  for (const r of records) {
    const p = parseEnvelopeNo(r.envelopeNo);
    if (p && p.code === code) used.add(p.n);
  }
  const out = [];
  for (let n = from; n <= to && out.length < 50; n++) if (!used.has(n)) out.push(n);
  return out;
}

/** 範圍內紅包編號的最小、最大號（同一代號）。 */
export function envelopeRange(gifts, code) {
  const ns = gifts.map((r) => parseEnvelopeNo(r.envelopeNo)).filter((p) => p && p.code === code).map((p) => p.n);
  return ns.length ? { from: Math.min(...ns), to: Math.max(...ns) } : null;
}

/**
 * 比對點算結果與登記。
 * @param {{ amount: number, envelopes: number }} expected
 * @param {{ amount: number|null, envelopes: number|null }} counted null＝還沒點
 */
export function compareCount(expected, counted) {
  if (counted.amount === null || counted.amount === undefined) return { status: 'pending', diff: null, envelopeDiff: null, hints: [] };
  const diff = counted.amount - expected.amount;
  const envelopeDiff = typeof counted.envelopes === 'number' ? counted.envelopes - expected.envelopes : null;
  const hints = [];
  if (envelopeDiff !== null && envelopeDiff > 0) hints.push(`紅包多了 ${envelopeDiff} 個：可能有紅包還沒登記，或登記在別台機器`);
  if (envelopeDiff !== null && envelopeDiff < 0) hints.push(`紅包少了 ${-envelopeDiff} 個：核對下方清單，看哪個編號找不到`);
  if (diff !== 0 && envelopeDiff === 0) {
    hints.push('紅包數相符但金額不同：多半是某一包金額登記錯，或袋裡金額和寫的不同');
    // 金額 x 打成 10x（或反過來）差 9x，所以差額是 9 的倍數
    if (Math.abs(diff) % 9 === 0) hints.push('差額是 9 的倍數：常見原因是多打或少打一個 0（例如 3,600 打成 360）');
  }
  return { status: diff === 0 ? 'match' : diff > 0 ? 'over' : 'short', diff, envelopeDiff, hints };
}

/**
 * 這台機器上一次「與這個範圍有關」的交班時間（顯示用）；沒有就 null。
 * 點男方時，男方與全部的交班都算；點全部時，任何交班都算。
 */
export function lastHandoverUntil(handovers, deviceId, side = '') {
  const mine = handovers.filter((h) => h.deviceId === deviceId && (!side || !h.side || h.side === side));
  if (!mine.length) return null;
  return mine.reduce((m, h) => (h.until > m ? h.until : m), mine[0].until);
}
