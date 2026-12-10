/**
 * 收禮登記的純邏輯（可在 Node 測試）：金額複誦、金額提醒、重複報到資訊、預設人數、下一個紅包編號。
 */
import { formatEnvelopeNo, nextEnvelopeNumber } from './model.js';

const DIGITS = '零一二三四五六七八九';
const UNITS = ['', '十', '百', '千'];

/** 四位以內：3600 →「三千六百」、1005 →「一千零五」。 */
function fourDigits(n) {
  let out = '';
  let zero = false;
  for (let i = 3; i >= 0; i--) {
    const d = Math.floor(n / 10 ** i) % 10;
    if (d === 0) {
      if (out) zero = true;
      continue;
    }
    if (zero) { out += '零'; zero = false; }
    out += DIGITS[d] + UNITS[i];
  }
  return out;
}

/**
 * 金額轉中文唸法（複誦用，避免多打或少打一個 0）。
 * 3600 →「三千六百元」、12000 →「一萬二千元」、10 →「十元」、105000 →「十萬五千元」。
 * 不是正整數回傳空字串。
 */
export function chineseAmount(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) return '';
  const wan = Math.floor(n / 10000);
  const rest = n % 10000;
  let out = '';
  if (wan) out += `${fourDigits(wan)}萬`;
  if (rest) out += (wan && rest < 1000 ? '零' : '') + fourDigits(rest);
  // 「一十」開頭唸成「十」（10 → 十、15 萬 → 十五萬）
  out = out.replace(/^一十/, '十');
  return `${out}元`;
}

/**
 * 金額提醒（不擋登記，只請經手人再看一次）。
 * @returns {string[]}
 */
export function amountWarnings(amount) {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return [];
  const out = [];
  if (amount >= 20000) out.push('金額較大，請確認沒有多打一個 0');
  else if (amount < 600) out.push('金額偏少，請確認沒有少打一個 0');
  if (amount % 100 !== 0) out.push('金額不是整百，請再確認');
  return out;
}

/** 金額是否需要在登記前再跳出確認（大到可能多打 0）。 */
export function needsAmountConfirm(amount) {
  return typeof amount === 'number' && amount >= 20000;
}

/**
 * 這位賓客之前的紀錄摘要（重複報到提醒用）。
 * @param {object[]} records 這位賓客的所有紀錄
 */
export function priorSummary(records) {
  const list = [...records].sort((a, b) => (a.receivedAt < b.receivedAt ? -1 : 1));
  return {
    count: list.length,
    envelopes: list.filter((r) => r.amount !== null).length,
    headcount: list.reduce((s, r) => s + (typeof r.headcount === 'number' ? r.headcount : 0), 0),
    amount: list.reduce((s, r) => s + (typeof r.amount === 'number' ? r.amount : 0), 0),
    records: list,
    last: list[list.length - 1] || null,
  };
}

/**
 * 預設實到人數：第一次登記＝預計人數（沒填算 1）；之前已有人到過＝剩下還沒到的人數（至少 0）。
 * 例：預計 3 位、已到 2 位 → 預設 1；已到滿 → 預設 0（通常是同一家多包一包）。
 */
export function defaultHeadcount(guest, prior) {
  const expected = guest.expectedCount ?? 1;
  if (!prior || !prior.count) return expected;
  return Math.max(0, expected - prior.headcount);
}

/** 下一個紅包編號（畫面預覽用；實際號碼在寫入的 transaction 內決定）。 */
export function previewEnvelope(records, code, high = {}) {
  return code ? formatEnvelopeNo(code, Math.max(nextEnvelopeNumber(records, code), (high[code] || 0) + 1)) : null;
}

/** 一筆紀錄的種類（顯示用）。 */
export function recordKind(r) {
  if (r.amount === null) return '只報到';
  if (r.headcount === 0) return '只收禮（人沒到）';
  return '報到＋收禮';
}
