/**
 * 注音首字／拼音首字比對（純函式，可在 Node 測試）。
 *
 * 不需要字典檔：利用瀏覽器內建的「注音排序」（Intl.Collator zh-TW-u-co-zhuyin）。
 * CLDR 的注音排序在每個聲母群組前放了索引標記「U+FDD0＋注音符號」，
 * 一個字排在哪兩個標記之間，就知道它的注音第一個符號。拼音首字母由注音換算（台灣讀音）。
 *
 * 多音字只會得到排序用的那個讀音，所以姓氏常見的另一讀音另外補在 EXTRA_READINGS。
 */

/** 注音第一個符號（聲母，零聲母時為韻母／介音），依注音順序。 */
export const ZHUYIN_INITIALS = 'ㄅㄆㄇㄈㄉㄊㄋㄌㄍㄎㄏㄐㄑㄒㄓㄔㄕㄖㄗㄘㄙㄚㄛㄜㄝㄞㄟㄠㄡㄢㄣㄤㄥㄦㄧㄨㄩ';

/** 注音第一個符號 → 漢語拼音第一個字母（ㄓㄔㄕ 取 z、c、s；ㄧ、ㄩ 開頭的拼音寫成 y，ㄨ 寫成 w）。 */
const PINYIN_OF = {
  ㄅ: 'b', ㄆ: 'p', ㄇ: 'm', ㄈ: 'f', ㄉ: 'd', ㄊ: 't', ㄋ: 'n', ㄌ: 'l', ㄍ: 'g', ㄎ: 'k', ㄏ: 'h',
  ㄐ: 'j', ㄑ: 'q', ㄒ: 'x', ㄓ: 'z', ㄔ: 'c', ㄕ: 's', ㄖ: 'r', ㄗ: 'z', ㄘ: 'c', ㄙ: 's',
  ㄚ: 'a', ㄛ: 'o', ㄜ: 'e', ㄝ: 'e', ㄞ: 'a', ㄟ: 'e', ㄠ: 'a', ㄡ: 'o', ㄢ: 'a', ㄣ: 'e', ㄤ: 'a', ㄥ: 'e', ㄦ: 'e',
  ㄧ: 'y', ㄨ: 'w', ㄩ: 'y',
};

/**
 * 多音字（主要是姓氏與名字常用的另一個讀音）：補上排序讀音以外的注音第一個符號。
 * 例如「曾」排序用 ㄘㄥˊ（曾經），姓氏讀 ㄗㄥ。
 */
export const EXTRA_READINGS = {
  曾: 'ㄗ', 單: 'ㄕ', 區: 'ㄡ', 仇: 'ㄑㄔ', 解: 'ㄒㄐ', 查: 'ㄓㄔ', 樂: 'ㄩㄌㄧ', 尉: 'ㄩㄨ', 繆: 'ㄇ',
  朴: 'ㄆ', 樸: 'ㄆ', 長: 'ㄔㄓ', 重: 'ㄔㄓ', 沈: 'ㄕㄔ', 覃: 'ㄑㄊ', 宿: 'ㄙ', 柏: 'ㄅㄆ', 藏: 'ㄗㄘ',
  參: 'ㄕㄘ', 員: 'ㄩ', 賁: 'ㄅ', 蓋: 'ㄍ', 万: 'ㄨㄇ', 召: 'ㄕㄓ', 秘: 'ㄅㄇ', 費: 'ㄈㄅ', 傳: 'ㄔㄓ',
  行: 'ㄒㄏ', 和: 'ㄏ', 茜: 'ㄑㄒ', 莘: 'ㄕㄒ', 芸: 'ㄩ', 薇: 'ㄨ', 婕: 'ㄐ', 妤: 'ㄩ', 翊: 'ㄧ',
  吳: 'ㄨ', 隆: 'ㄌ', 弘: 'ㄏ', 瑩: 'ㄧ', 嵐: 'ㄌ', 蔚: 'ㄨㄩ', 俞: 'ㄩ', 郁: 'ㄩ', 華: 'ㄏ', 屏: 'ㄆㄅ',
  省: 'ㄒㄕ', 降: 'ㄐㄒ', 說: 'ㄕㄩ', 祭: 'ㄓㄐ', 番: 'ㄆㄈ', 盛: 'ㄕㄔ', 調: 'ㄉㄊ', 都: 'ㄉ', 角: 'ㄐ',
};

const TONE_MARKS = /[ˊˇˋ˙ˉ]/g;
const ZHUYIN_SET = new Set(ZHUYIN_INITIALS);
const ALL_ZHUYIN = /^[ㄅ-ㄯㆠ-ㆿ]$/; // 注音符號（含擴充）
const HAN = /\p{Script=Han}/u;

let collator = null;
let supported = null;
const cache = new Map();

function getCollator() {
  if (collator === null) {
    try {
      collator = new Intl.Collator('zh-TW-u-co-zhuyin');
    } catch {
      collator = false;
    }
  }
  return collator;
}

/** 這個瀏覽器支不支援注音排序（不支援時注音／拼音首字搜尋停用，打字搜尋仍可用）。 */
export function phoneticSupported() {
  if (supported === null) {
    const c = getCollator();
    supported = Boolean(c) && c.resolvedOptions().collation === 'zhuyin' && sortInitial('王') === 'ㄨ' && sortInitial('陳') === 'ㄔ';
  }
  return supported;
}

/** 排序讀音的注音第一個符號（二分搜尋 37 個索引標記）；不是漢字或判斷不出來回傳 null。 */
function sortInitial(ch) {
  const c = getCollator();
  if (!c) return null;
  let lo = 0;
  let hi = ZHUYIN_INITIALS.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (c.compare(`﷐${ZHUYIN_INITIALS[mid]}`, ch) <= 0) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return found >= 0 ? ZHUYIN_INITIALS[found] : null;
}

/**
 * 一個字可能的「首字」代號：注音第一個符號＋拼音第一個字母（多音字會有多個）。
 * 例：「陳」→ 'ㄔc'；「曾」→ 'ㄘcㄗz'。不是漢字 → ''。
 */
export function charInitials(ch) {
  if (cache.has(ch)) return cache.get(ch);
  let out = '';
  if (HAN.test(ch) && phoneticSupported()) {
    const zs = new Set();
    const s = sortInitial(ch);
    if (s) zs.add(s);
    for (const z of EXTRA_READINGS[ch] || '') zs.add(z);
    for (const z of zs) out += z + PINYIN_OF[z];
  }
  cache.set(ch, out);
  return out;
}

/** 整理查詢字串：去掉聲調、空白，英文轉小寫，全形轉半形。 */
export function cleanPhoneticQuery(q) {
  return String(q ?? '').normalize('NFKC').replace(TONE_MARKS, '').replace(/\s+/g, '').toLowerCase();
}

/** 查詢是不是「首字」形式（全部是注音符號或英文字母），例如「ㄨㄒ」「wxm」。 */
export function isInitialsQuery(q) {
  const s = cleanPhoneticQuery(q);
  return s.length > 0 && [...s].every((c) => ZHUYIN_SET.has(c) || /[a-z]/.test(c));
}

/** 查詢中有沒有注音符號（用來決定找不到人時要不要把查詢字當成姓名）。 */
export function hasZhuyin(q) {
  return [...String(q ?? '')].some((c) => ALL_ZHUYIN.test(c));
}

/**
 * 首字比對：查詢的每個字依序對到姓名中「連續」的字。
 * 查詢字可以是：相同的字、注音第一個符號、拼音第一個字母（英文姓名則比對英文字母）。
 * 例：「ㄨㄒ」「wx」「王ㄒ」都對得到「王小明」；「ㄒㄇ」對得到其中的「小明」。
 *
 * @param {string} key 已經 nameKey 過的姓名
 * @param {string} query 已經 cleanPhoneticQuery 過的查詢
 * @returns {number} 對到的起始位置；對不到回傳 -1
 */
export function matchInitials(key, query) {
  const name = [...key];
  const q = [...query];
  if (!q.length || q.length > name.length) return -1;
  for (let start = 0; start + q.length <= name.length; start++) {
    let ok = true;
    for (let i = 0; i < q.length && ok; i++) {
      const n = name[start + i];
      const c = q[i];
      ok = n === c || ((ZHUYIN_SET.has(c) || /[a-z]/.test(c)) && charInitials(n).includes(c));
    }
    if (ok) return start;
  }
  return -1;
}

/** 依注音排序的比較函式（列印座位表用）；不支援時依一般中文排序。 */
export function compareZhuyin(a, b) {
  const c = getCollator();
  return c ? c.compare(a, b) : String(a).localeCompare(String(b), 'zh-Hant-TW');
}
