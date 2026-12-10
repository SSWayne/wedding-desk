/**
 * 共用常數。純資料，不可觸碰 DOM。
 */

export const APP_NAME = '婚禮收禮台';

/* ---- 資料庫（IndexedDB） ---- */
export const DB_NAME = 'wedding-desk';
export const DB_VERSION = 1;
export const STORES = Object.freeze({
  guests: 'guests',         // 賓客名單
  tables: 'tables',         // 桌次
  records: 'records',       // 收禮／報到紀錄（每台裝置各自產生，合併時以 id 對應）
  audit: 'audit',           // 異動紀錄（誰、何時、原值→新值）
  tombstones: 'tombstones', // 刪除紀錄 { id, store, deletedAt }：合併時避免被刪的資料復活
  meta: 'meta',             // 其他資訊 { key, value }，例如名單版本
});
/** 有實體資料、會參與合併的資料表。 */
export const ENTITY_STORES = Object.freeze(['guests', 'tables', 'records']);

/* ---- 設定（localStorage） ---- */
export const SETTINGS_KEY = 'wedding-desk:settings';

/* ---- 賓客 ---- */
export const SIDES = Object.freeze(['男方', '女方']);
/** 關係分類建議值（也可以自行輸入其他文字）。 */
export const GUEST_GROUPS = Object.freeze(['家人', '親戚', '長輩友人', '同事', '朋友', '同學', '其他']);
export const NAME_MAX = 40;
export const ALIAS_MAX_COUNT = 5;
export const NOTE_MAX = 200;
export const GROUP_MAX = 20;
export const HEADCOUNT_MAX = 30;

/* ---- 桌次 ---- */
export const DEFAULT_TABLE_CAPACITY = 10;
export const TABLE_CAPACITY_MAX = 30;
export const TABLE_NAME_MAX = 20;

/* ---- 收禮 ---- */
/**
 * 裝置代號：紅包編號前綴（A-001）。略過 I、O，避免和數字 1、0 混淆。
 */
export const DEVICE_CODES = Object.freeze('ABCDEFGHJKLMNPQRSTUVWXYZ'.split(''));
export const ENVELOPE_DIGITS = 3;
/** 金額快速鍵（台灣婚宴常見吉祥數字）。 */
export const AMOUNT_PRESETS = Object.freeze([1200, 1600, 2000, 2200, 2600, 3200, 3600, 6000, 6600]);
export const AMOUNT_MAX = 1_000_000;
export const OPERATOR_MAX = 20;
