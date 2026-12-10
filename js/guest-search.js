/**
 * 賓客搜尋（純函式）：姓名任一字、別名、注音首字、拼音首字、關係、備註。
 * 收禮台查座位與賓客名單共用，排序依「多像」：姓名完全相同 > 開頭相同 > 包含 > 別名 > 首字 > 關係／備註。
 */
import { nameKey } from './utils.js';
import { cleanPhoneticQuery, isInitialsQuery, matchInitials } from './phonetic.js';

/**
 * @param {object} g 賓客
 * @param {string} query 使用者輸入
 * @returns {{ score: number, by: string }|null} 對不到回傳 null
 */
export function scoreGuest(g, query) {
  const qk = nameKey(query);
  if (!qk) return null;
  const name = nameKey(g.name);
  const aliases = (g.aliases || []).map(nameKey).filter(Boolean);
  let best = null;
  const take = (score, by) => { if (!best || score > best.score) best = { score, by }; };

  if (name === qk) take(100, 'name');
  else if (name.startsWith(qk)) take(90, 'name');
  else if (name.includes(qk)) take(80, 'name');
  for (const a of aliases) {
    if (a === qk) take(85, 'alias');
    else if (a.includes(qk)) take(70, 'alias');
  }
  // 首字：「ㄨㄒ」「wx」或混合「王ㄒ」
  const pq = cleanPhoneticQuery(query);
  const phonetic = isInitialsQuery(pq) || /[ㄅ-ㄯ]/.test(pq);
  if (phonetic && (!best || best.score < 60)) {
    const at = matchInitials(name, pq);
    if (at === 0) take(65, 'initials');
    else if (at > 0) take(55, 'initials');
    else if (aliases.some((a) => matchInitials(a, pq) >= 0)) take(45, 'initials');
  }
  if (!best) {
    if (nameKey(g.group).includes(qk)) take(25, 'group');
    else if (nameKey(g.note).includes(qk)) take(20, 'note');
  }
  return best;
}

/**
 * @param {object[]} guests
 * @param {string} query
 * @param {{ limit?: number }} opts
 * @returns {{ guest: object, score: number, by: string }[]}
 */
export function searchGuests(guests, query, { limit = Infinity } = {}) {
  const out = [];
  for (const g of guests) {
    const s = scoreGuest(g, query);
    if (s) out.push({ guest: g, ...s });
  }
  out.sort((a, b) => b.score - a.score || a.guest.name.length - b.guest.name.length || a.guest.name.localeCompare(b.guest.name, 'zh-Hant-TW'));
  return out.slice(0, limit);
}
