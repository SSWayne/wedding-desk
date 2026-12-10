/**
 * IndexedDB 資料存取層。所有資料只透過這個模組讀寫。
 *
 * 這一層只負責存取，不做驗證；驗證、正規化與異動紀錄由 data-service.js 處理，
 * 頁面不可直接呼叫這裡的寫入函式。
 * 寫入都等待 transaction 完成（oncomplete）才回傳，確保資料已實際寫入。
 *
 * 資料表（見 constants.js 的 STORES）：
 *   guests      賓客（主鍵 id；索引 tableId、updatedAt）
 *   tables      桌次（主鍵 id）
 *   records     收禮／報到紀錄（主鍵 id；索引 guestId、deviceId、updatedAt）
 *   audit       異動紀錄（主鍵 id；索引 entityId、at）
 *   tombstones  刪除紀錄 { id, store, deletedAt }
 *   meta        其他資訊 { key, value }
 *
 * 升版規則：onupgradeneeded 只能「新增」，不可動到既有資料。
 */
import { DB_NAME, DB_VERSION, STORES, APP_NAME } from './constants.js';

let dbPromise = null;

export function isIndexedDBAvailable() {
  return typeof indexedDB !== 'undefined';
}

export function openDB() {
  if (!isIndexedDBAvailable()) return Promise.reject(new Error('此瀏覽器不支援 IndexedDB'));
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = (event) => {
      const db = req.result;
      if (event.oldVersion < 1) {
        const guests = db.createObjectStore(STORES.guests, { keyPath: 'id' });
        guests.createIndex('tableId', 'tableId');
        guests.createIndex('updatedAt', 'updatedAt');

        db.createObjectStore(STORES.tables, { keyPath: 'id' });

        const records = db.createObjectStore(STORES.records, { keyPath: 'id' });
        records.createIndex('guestId', 'guestId');
        records.createIndex('deviceId', 'deviceId');
        records.createIndex('updatedAt', 'updatedAt');

        const audit = db.createObjectStore(STORES.audit, { keyPath: 'id' });
        audit.createIndex('entityId', 'entityId');
        audit.createIndex('at', 'at');

        db.createObjectStore(STORES.tombstones, { keyPath: 'id' });
        db.createObjectStore(STORES.meta, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      // 其他分頁升級資料庫版本時，關閉舊連線避免卡住
      db.onversionchange = () => { db.close(); dbPromise = null; };
      resolve(db);
    };
    req.onerror = () => { dbPromise = null; reject(req.error); };
    req.onblocked = () => reject(new Error(`資料庫被其他分頁占用，請關閉其他「${APP_NAME}」分頁後重試`));
  });
  return dbPromise;
}

function requestToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function readStore(name) {
  const db = await openDB();
  return db.transaction(name, 'readonly').objectStore(name);
}

export async function getAll(name) {
  return requestToPromise((await readStore(name)).getAll());
}

export async function getById(name, id) {
  return requestToPromise((await readStore(name)).get(id));
}

export async function count(name) {
  return requestToPromise((await readStore(name)).count());
}

/** 依索引查詢，例如某位賓客的所有收禮紀錄。 */
export async function getAllByIndex(name, index, value) {
  return requestToPromise((await readStore(name)).index(index).getAll(value));
}

export async function getMeta(key) {
  const row = await getById(STORES.meta, key);
  return row ? row.value : null;
}

/**
 * 在單一 transaction 中執行寫入（可跨多個資料表），transaction 完成後才 resolve。
 * work 可以發出讀取請求並在回呼中繼續寫入（同一個 transaction 內）。
 * work 拋出錯誤或任何請求失敗時，整個 transaction 取消，資料不受影響。
 *
 * 在請求的 onsuccess 回呼中發現錯誤時，呼叫 ctx.step(fn) 包住回呼：fn 拋錯會取消整個 transaction。
 * 回傳值：work 的回傳值；若需要等回呼算出結果，可回傳一個物件並在回呼中填值。
 *
 * @param {string[]} storeNames
 * @param {(stores: Record<string, IDBObjectStore>, ctx: { tx: IDBTransaction, step: (fn: Function) => Function }) => any} work
 */
export async function write(storeNames, work) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeNames, 'readwrite');
    const stores = Object.fromEntries(storeNames.map((n) => [n, tx.objectStore(n)]));
    let result;
    let failure = null;
    const fail = (err) => {
      if (failure) return;
      failure = err;
      try { tx.abort(); } catch { /* 已結束 */ }
    };
    const step = (fn) => (...args) => {
      if (failure) return;
      try { fn(...args); } catch (err) { fail(err); }
    };
    try {
      result = work(stores, { tx, step });
    } catch (err) {
      fail(err);
    }
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(failure || tx.error);
    tx.onabort = () => reject(failure || tx.error || new Error('寫入已取消'));
  });
}

export function setMeta(key, value) {
  return write([STORES.meta], (s) => { s[STORES.meta].put({ key, value }); return value; });
}

/** 清空所有資料表（測試與「清除全部資料」用）。 */
export function clearAll() {
  const names = Object.values(STORES);
  return write(names, (s) => { names.forEach((n) => s[n].clear()); return true; });
}

/** 測試用：關閉連線並重設快取。 */
export async function closeDB() {
  if (!dbPromise) return;
  const db = await dbPromise.catch(() => null);
  db?.close();
  dbPromise = null;
}
