/**
 * 資料服務：所有頁面的唯一寫入入口。
 *
 * - 寫入前一律正規化＋驗證；失敗丟 ValidationError（含 errors 欄位）或 NotFoundError。
 * - 每次新增／修改／刪除都在「同一個 transaction」寫入異動紀錄（audit）：誰、何時、原值→新值。
 *   金額不能被無聲修改。
 * - 刪除會留下刪除紀錄（tombstones），合併時避免被刪的資料復活。
 * - 寫入完成後發出 `data:changed` 事件（detail: { type, entity, ids }）。
 */
import * as db from './db.js';
import { STORES, NAME_MAX } from './constants.js';
import {
  normalizeGuest, validateGuest, normalizeTable, validateTable, normalizeRecord, validateRecord,
  ValidationError, NotFoundError, compareTables, formatEnvelopeNo, nextEnvelopeNumber,
} from './model.js';
import { currentActor } from './settings.js';
import { uid, nameKey, cleanText } from './utils.js';
import { parseRepo } from './github-publish.js';

export { ValidationError, NotFoundError };

const S = STORES;

function emit(detail) {
  if (typeof globalThis.dispatchEvent === 'function') {
    globalThis.dispatchEvent(new CustomEvent('data:changed', { detail }));
  }
}

function auditRow({ entity, entityId, action, before = null, after = null, actor, at }) {
  return {
    id: uid(), entity, entityId, action, before, after, at,
    deviceId: actor.deviceId ?? null, deviceCode: actor.deviceCode ?? null, operator: actor.operator ?? null,
  };
}

function assertValid(errors, message) {
  if (Object.keys(errors).length) throw new ValidationError(errors, message);
}

/** 確認桌次存在後才繼續（在同一個 transaction 內）。 */
function withTable(s, tableId, step, next) {
  if (!tableId) { next(); return; }
  const req = s[S.tables].get(tableId);
  req.onsuccess = step(() => {
    if (!req.result) throw new ValidationError({ tableId: '找不到這個桌次' }, '賓客資料有誤');
    next();
  });
}

/* =====================================================================
   賓客
   ===================================================================== */

export function listGuests() {
  return db.getAll(S.guests);
}

export function getGuest(id) {
  return db.getById(S.guests, id);
}

export async function createGuest(raw, { actor = currentActor() } = {}) {
  const now = new Date().toISOString();
  const g = normalizeGuest({ ...raw, id: undefined }, null, { actor, now });
  assertValid(validateGuest(g), '賓客資料有誤');
  await db.write([S.guests, S.tables, S.audit], (s, { step }) => {
    withTable(s, g.tableId, step, () => {
      s[S.guests].add(g);
      s[S.audit].add(auditRow({ entity: 'guest', entityId: g.id, action: 'create', after: g, actor, at: now }));
    });
  });
  emit({ type: 'create', entity: 'guest', ids: [g.id] });
  return g;
}

export async function updateGuest(id, patch, { actor = currentActor() } = {}) {
  const now = new Date().toISOString();
  const out = {};
  await db.write([S.guests, S.tables, S.audit], (s, { step }) => {
    const req = s[S.guests].get(id);
    req.onsuccess = step(() => {
      const before = req.result;
      if (!before) throw new NotFoundError('找不到這位賓客，可能已被刪除');
      const g = normalizeGuest({ ...patch, id: undefined }, before, { actor, now });
      assertValid(validateGuest(g), '賓客資料有誤');
      withTable(s, g.tableId, step, () => {
        s[S.guests].put(g);
        s[S.audit].add(auditRow({ entity: 'guest', entityId: id, action: 'update', before, after: g, actor, at: now }));
        out.guest = g;
      });
    });
  });
  emit({ type: 'update', entity: 'guest', ids: [id] });
  return out.guest;
}

/** 刪除賓客。已有收禮／報到紀錄的賓客不能刪除（要先刪除紀錄），避免禮金對不到人。 */
export async function deleteGuests(ids, { actor = currentActor() } = {}) {
  const now = new Date().toISOString();
  await db.write([S.guests, S.records, S.tombstones, S.audit], (s, { step }) => {
    for (const id of ids) {
      const gReq = s[S.guests].get(id);
      gReq.onsuccess = step(() => {
        const before = gReq.result;
        if (!before) return; // 已不存在：略過
        const cReq = s[S.records].index('guestId').count(id);
        cReq.onsuccess = step(() => {
          if (cReq.result > 0) {
            throw new ValidationError({ guestId: `「${before.name}」已有 ${cReq.result} 筆收禮／報到紀錄，請先刪除紀錄` }, '無法刪除');
          }
          s[S.guests].delete(id);
          s[S.tombstones].put({ id, store: S.guests, deletedAt: now });
          s[S.audit].add(auditRow({ entity: 'guest', entityId: id, action: 'delete', before, actor, at: now }));
        });
      });
    }
  });
  emit({ type: 'delete', entity: 'guest', ids });
  return ids.length;
}

/* =====================================================================
   桌次
   ===================================================================== */

export async function listTables() {
  return (await db.getAll(S.tables)).sort(compareTables);
}

function assertUniqueTableName(all, t) {
  const k = nameKey(t.name);
  if (all.some((x) => x.id !== t.id && nameKey(x.name) === k)) {
    throw new ValidationError({ name: `桌名「${t.name}」已經存在` }, '桌次資料有誤');
  }
}

export async function createTable(raw, { actor = currentActor() } = {}) {
  const now = new Date().toISOString();
  const t = normalizeTable({ ...raw, id: undefined }, null, { now });
  assertValid(validateTable(t), '桌次資料有誤');
  await db.write([S.tables, S.audit], (s, { step }) => {
    const req = s[S.tables].getAll();
    req.onsuccess = step(() => {
      assertUniqueTableName(req.result, t);
      s[S.tables].add(t);
      s[S.audit].add(auditRow({ entity: 'table', entityId: t.id, action: 'create', after: t, actor, at: now }));
    });
  });
  emit({ type: 'create', entity: 'table', ids: [t.id] });
  return t;
}

/**
 * 一次建立多桌（例如 1–30 桌）。已存在的桌名略過；單一 transaction，全部成功才寫入。
 * @returns {{ created: object[], skipped: string[] }}
 */
export async function createTables(raws, { actor = currentActor() } = {}) {
  const now = new Date().toISOString();
  const list = raws.map((raw) => normalizeTable({ ...raw, id: undefined }, null, { now }));
  for (const t of list) assertValid(validateTable(t), '桌次資料有誤');
  const out = { created: [], skipped: [] };
  await db.write([S.tables, S.audit], (s, { step }) => {
    const req = s[S.tables].getAll();
    req.onsuccess = step(() => {
      const used = new Set(req.result.map((x) => nameKey(x.name)));
      for (const t of list) {
        const k = nameKey(t.name);
        if (used.has(k)) { out.skipped.push(t.name); continue; }
        used.add(k);
        s[S.tables].add(t);
        s[S.audit].add(auditRow({ entity: 'table', entityId: t.id, action: 'create', after: t, actor, at: now }));
        out.created.push(t);
      }
    });
  });
  if (out.created.length) emit({ type: 'create', entity: 'table', ids: out.created.map((t) => t.id) });
  return out;
}

export async function updateTable(id, patch, { actor = currentActor() } = {}) {
  const now = new Date().toISOString();
  const out = {};
  await db.write([S.tables, S.audit], (s, { step }) => {
    const req = s[S.tables].getAll();
    req.onsuccess = step(() => {
      const before = req.result.find((x) => x.id === id);
      if (!before) throw new NotFoundError('找不到這個桌次，可能已被刪除');
      const t = normalizeTable({ ...patch, id: undefined }, before, { now });
      assertValid(validateTable(t), '桌次資料有誤');
      assertUniqueTableName(req.result, t);
      s[S.tables].put(t);
      s[S.audit].add(auditRow({ entity: 'table', entityId: id, action: 'update', before, after: t, actor, at: now }));
      out.table = t;
    });
  });
  emit({ type: 'update', entity: 'table', ids: [id] });
  return out.table;
}

/** 刪除桌次；坐這桌的賓客改為「未安排」（同一個 transaction）。回傳受影響的賓客數。 */
export async function deleteTable(id, { actor = currentActor() } = {}) {
  const now = new Date().toISOString();
  const out = { unassigned: 0 };
  await db.write([S.tables, S.guests, S.tombstones, S.audit], (s, { step }) => {
    const tReq = s[S.tables].get(id);
    tReq.onsuccess = step(() => {
      const before = tReq.result;
      if (!before) throw new NotFoundError('找不到這個桌次，可能已被刪除');
      const gReq = s[S.guests].index('tableId').getAll(id);
      gReq.onsuccess = step(() => {
        for (const g of gReq.result) {
          const after = { ...g, tableId: null, updatedAt: now };
          s[S.guests].put(after);
          s[S.audit].add(auditRow({ entity: 'guest', entityId: g.id, action: 'update', before: g, after, actor, at: now }));
        }
        out.unassigned = gReq.result.length;
        s[S.tables].delete(id);
        s[S.tombstones].put({ id, store: S.tables, deletedAt: now });
        s[S.audit].add(auditRow({ entity: 'table', entityId: id, action: 'delete', before, actor, at: now }));
      });
    });
  });
  emit({ type: 'delete', entity: 'table', ids: [id] });
  return out.unassigned;
}

/* =====================================================================
   收禮／報到紀錄
   ===================================================================== */

export function listRecords() {
  return db.getAll(S.records);
}

export function listRecordsByGuest(guestId) {
  return db.getAllByIndex(S.records, 'guestId', guestId);
}

/**
 * 紅包編號「已發出的最大號」（meta envelopeHigh，依代號）：刪掉最後一筆、或還原到較舊的備份後，
 * 已經寫在紅包袋上的號碼不會再被發一次（不回補空號）。在呼叫者的 transaction 內讀寫。
 */
const ENVELOPE_HIGH_KEY = 'envelopeHigh';
/** 各代號已發出的最大號（收禮台預覽下一號用）。 */
export async function getEnvelopeHigh() {
  return (await db.getMeta(ENVELOPE_HIGH_KEY)) || {};
}
function withEnvelopeHigh(s, step, fn) {
  const req = s[S.meta].get(ENVELOPE_HIGH_KEY);
  req.onsuccess = step(() => {
    const high = { ...(req.result?.value || {}) };
    const issue = (records, code) => {
      const n = Math.max(nextEnvelopeNumber(records, code), (high[code] || 0) + 1);
      high[code] = n;
      return formatEnvelopeNo(code, n);
    };
    fn(issue);
    s[S.meta].put({ key: ENVELOPE_HIGH_KEY, value: high });
  });
}

function assertUniqueEnvelope(all, r) {
  if (!r.envelopeNo) return;
  const dup = all.find((x) => x.id !== r.id && x.envelopeNo === r.envelopeNo);
  if (dup) throw new ValidationError({ envelopeNo: `紅包編號 ${r.envelopeNo} 已經使用過` }, '收禮資料有誤');
}

/**
 * 新增收禮／報到紀錄。
 * 有金額、且 raw 沒有給 envelopeNo 時，自動編下一個紅包號碼（在同一個 transaction 內計算，連按兩次也不會重複）。
 * 只報到沒有金額時不佔用紅包編號。
 */
export async function createRecord(raw, { actor = currentActor() } = {}) {
  const now = new Date().toISOString();
  const auto = !Object.prototype.hasOwnProperty.call(raw, 'envelopeNo');
  const r = normalizeRecord({ ...raw, id: undefined }, null, { actor, now });
  assertValid(validateRecord(r), '收禮資料有誤');
  await db.write([S.records, S.guests, S.audit, S.meta], (s, { step }) => {
    const gReq = s[S.guests].get(r.guestId);
    gReq.onsuccess = step(() => {
      if (!gReq.result) throw new NotFoundError('找不到這位賓客，可能已被刪除');
      const all = s[S.records].getAll();
      all.onsuccess = step(() => withEnvelopeHigh(s, step, (issue) => {
        if (auto && r.amount !== null) r.envelopeNo = issue(all.result, r.deviceCode);
        assertValid(validateRecord(r), '收禮資料有誤');
        assertUniqueEnvelope(all.result, r);
        s[S.records].add(r);
        s[S.audit].add(auditRow({ entity: 'record', entityId: r.id, action: 'create', after: r, actor, at: now }));
      }));
    });
  });
  emit({ type: 'create', entity: 'record', ids: [r.id] });
  return r;
}

export async function updateRecord(id, patch, { actor = currentActor() } = {}) {
  const now = new Date().toISOString();
  const out = {};
  await db.write([S.records, S.guests, S.audit, S.meta], (s, { step }) => {
    const all = s[S.records].getAll();
    all.onsuccess = step(() => withEnvelopeHigh(s, step, (issue) => {
      const before = all.result.find((x) => x.id === id);
      if (!before) throw new NotFoundError('找不到這筆紀錄，可能已被刪除');
      const r = normalizeRecord({ ...patch, id: undefined }, before, { actor, now });
      // 原本只報到、後來補上金額：在登記的那台機器上補編紅包號碼（別台不知道原機器用到幾號，不代編）
      if (before.amount === null && r.amount !== null && !r.envelopeNo
        && !Object.prototype.hasOwnProperty.call(patch, 'envelopeNo') && r.deviceCode === actor.deviceCode) {
        r.envelopeNo = issue(all.result, r.deviceCode);
      }
      assertValid(validateRecord(r), '收禮資料有誤');
      assertUniqueEnvelope(all.result, r);
      const gReq = s[S.guests].get(r.guestId);
      gReq.onsuccess = step(() => {
        if (!gReq.result) throw new NotFoundError('找不到這位賓客，可能已被刪除');
        s[S.records].put(r);
        s[S.audit].add(auditRow({ entity: 'record', entityId: id, action: 'update', before, after: r, actor, at: now }));
        out.record = r;
      });
    }));
  });
  emit({ type: 'update', entity: 'record', ids: [id] });
  return out.record;
}

export async function deleteRecord(id, { actor = currentActor() } = {}) {
  const now = new Date().toISOString();
  await db.write([S.records, S.tombstones, S.audit], (s, { step }) => {
    const req = s[S.records].get(id);
    req.onsuccess = step(() => {
      const before = req.result;
      if (!before) throw new NotFoundError('找不到這筆紀錄，可能已被刪除');
      s[S.records].delete(id);
      s[S.tombstones].put({ id, store: S.records, deletedAt: now });
      s[S.audit].add(auditRow({ entity: 'record', entityId: id, action: 'delete', before, actor, at: now }));
    });
  });
  emit({ type: 'delete', entity: 'record', ids: [id] });
  return id;
}

/* =====================================================================
   批次操作、匯入、名單包
   ===================================================================== */

/** 依桌名找桌次，沒有就新增（「第8桌」「08」都視為「8」）。 */
export async function ensureTable(name, { actor = currentActor() } = {}) {
  const t = normalizeTable({ name });
  const found = (await listTables()).find((x) => nameKey(x.name) === nameKey(t.name));
  return found || createTable({ name }, { actor });
}

/** 批次修改多位賓客的同一組欄位（例如指定桌次、所屬方），同一個 transaction。 */
export async function bulkUpdateGuests(ids, patch, { actor = currentActor() } = {}) {
  const now = new Date().toISOString();
  await db.write([S.guests, S.tables, S.audit], (s, { step }) => {
    withTable(s, patch.tableId, step, () => {
      for (const id of ids) {
        const req = s[S.guests].get(id);
        req.onsuccess = step(() => {
          const before = req.result;
          if (!before) throw new NotFoundError('有賓客已被刪除，請重新整理');
          const g = normalizeGuest({ ...patch, id: undefined }, before, { actor, now });
          assertValid(validateGuest(g), `「${before.name}」資料有誤`);
          s[S.guests].put(g);
          s[S.audit].add(auditRow({ entity: 'guest', entityId: id, action: 'update', before, after: g, actor, at: now }));
        });
      }
    });
  });
  emit({ type: 'update', entity: 'guest', ids });
  return ids.length;
}

/**
 * 寫入前的自動備份：把目前的名單與桌次存到 meta（只保留最近一份）。
 * 在呼叫者的 transaction 內執行，與寫入同時成功或同時取消。
 */
function snapshotInTx(s, step, reason, at, next) {
  const gReq = s[S.guests].getAll();
  gReq.onsuccess = step(() => {
    const tReq = s[S.tables].getAll();
    tReq.onsuccess = step(() => {
      // 有開 records／tombstones 的 transaction 一併備份（合併、還原前）；名單匯入只備份名單
      if (!s[S.records] || !s[S.tombstones]) {
        s[S.meta].put({ key: 'backup:last', value: { at, reason, guests: gReq.result, tables: tReq.result } });
        next(gReq.result, tReq.result, null, null);
        return;
      }
      const rReq = s[S.records].getAll();
      rReq.onsuccess = step(() => {
        const xReq = s[S.tombstones].getAll();
        xReq.onsuccess = step(() => {
          // 交班紀錄也一起備份（還原備份檔會動到它）
          const hReq = s[S.meta].get(HANDOVER_KEY);
          hReq.onsuccess = step(() => {
            const handovers = hReq.result?.value || [];
            s[S.meta].put({ key: 'backup:last', value: { at, reason, guests: gReq.result, tables: tReq.result, records: rReq.result, tombstones: xReq.result, handovers } });
            next(gReq.result, tReq.result, rReq.result, xReq.result, handovers);
          });
        });
      });
    });
  });
}

/** 最近一次自動備份的時間與原因。records 為 null＝只備份了名單（匯入名單前）。 */
export async function lastBackupInfo() {
  const b = await db.getMeta('backup:last');
  if (!b) return null;
  const gifts = b.records ? b.records.filter((r) => typeof r.amount === 'number') : null;
  return {
    at: b.at, reason: b.reason, guests: b.guests.length, tables: b.tables.length,
    records: b.records ? b.records.length : null,
    amount: gifts ? gifts.reduce((sum, r) => sum + r.amount, 0) : null,
  };
}

/**
 * 匯入名單（Excel／CSV／貼上），全部在同一個 transaction：自動備份 → 建立缺少的桌次 → 新增／更新賓客。
 * 任何一筆驗證失敗，整批不寫入。
 * @param {{ creates: { raw: object, tableName: string|null }[], updates: { id: string, patch: object, tableName?: string|null }[] }} plan
 */
export async function importGuests({ creates = [], updates = [] }, { actor = currentActor() } = {}) {
  const now = new Date().toISOString();
  const out = { created: 0, updated: 0, tablesCreated: [] };
  const ids = [];
  await db.write([S.guests, S.tables, S.audit, S.meta], (s, { step }) => {
    snapshotInTx(s, step, '匯入名單前', now, (guests, tables) => {
      const tableByKey = new Map(tables.map((t) => [nameKey(t.name), t]));
      const resolveTable = (name) => {
        if (!name) return null;
        const t0 = normalizeTable({ name }, null, { now });
        const k = nameKey(t0.name);
        if (tableByKey.has(k)) return tableByKey.get(k).id;
        assertValid(validateTable(t0), `桌次「${name}」有誤`);
        s[S.tables].add(t0);
        s[S.audit].add(auditRow({ entity: 'table', entityId: t0.id, action: 'create', after: t0, actor, at: now }));
        tableByKey.set(k, t0);
        out.tablesCreated.push(t0.name);
        return t0.id;
      };
      for (const c of creates) {
        const g = normalizeGuest({ ...c.raw, id: undefined, tableId: resolveTable(c.tableName) }, null, { actor, now });
        assertValid(validateGuest(g), `「${c.raw.name ?? ''}」資料有誤`);
        s[S.guests].add(g);
        s[S.audit].add(auditRow({ entity: 'guest', entityId: g.id, action: 'create', after: g, actor, at: now }));
        ids.push(g.id);
        out.created++;
      }
      const guestById = new Map(guests.map((g) => [g.id, g]));
      for (const u of updates) {
        const before = guestById.get(u.id);
        if (!before) throw new NotFoundError('要更新的賓客已不存在，請重新匯入');
        const patch = { ...u.patch, id: undefined };
        if (u.tableName !== undefined) patch.tableId = resolveTable(u.tableName);
        const g = normalizeGuest(patch, before, { actor, now });
        assertValid(validateGuest(g), `「${before.name}」資料有誤`);
        s[S.guests].put(g);
        s[S.audit].add(auditRow({ entity: 'guest', entityId: g.id, action: 'update', before, after: g, actor, at: now }));
        ids.push(g.id);
        out.updated++;
      }
    });
  });
  emit({ type: 'import', entity: 'guest', ids });
  return out;
}

/** 名單包需要的本機資料。 */
export async function loadForPackage() {
  const [guests, tables, records, tombstones, listVersion, listSource] = await Promise.all([
    listGuests(), listTables(), listRecords(), db.getAll(S.tombstones), db.getMeta('listVersion'), db.getMeta('listSource'),
  ]);
  return { guests, tables, records, tombstones, listVersion, listSource };
}

/** 記錄目前名單的版本（匯出名單包時呼叫）。 */
export function setListVersion(version, source) {
  return db.write([S.meta], (s) => {
    s[S.meta].put({ key: 'listVersion', value: version });
    s[S.meta].put({ key: 'listSource', value: source });
  });
}

/**
 * 套用名單包的合併計畫（guest-package.js 的 analyzeGuestPackage），同一個 transaction：
 * 自動備份 → 寫入桌次與賓客（保留原 ID 與時間）→ 刪除 → 合併刪除紀錄 → 記錄名單版本。
 */
export async function applyGuestPackage(plan, { listVersion, source }, { actor = currentActor() } = {}) {
  const now = new Date().toISOString();
  const allStores = [S.guests, S.tables, S.records, S.tombstones, S.audit, S.meta];
  await db.write(allStores, (s, { step }) => {
    snapshotInTx(s, step, '匯入名單包前', now, (guests, tables, records) => {
      if (plan.mode === 'replace' && records.length > 0) {
        throw new ValidationError({ mode: '本機已有收禮紀錄，不能取代名單，請改用合併' }, '無法匯入');
      }
      writeGuestPlan(s, plan, { guests, tables, actor, now });
      s[S.meta].put({ key: 'listVersion', value: listVersion });
      s[S.meta].put({ key: 'listSource', value: source });
    });
  });
  emit({ type: 'import', entity: 'guest', ids: plan.putGuests.map((g) => g.id) });
  return true;
}

/** 在 transaction 內寫入名單／桌次的合併計畫（名單包與禮金包共用）。 */
function writeGuestPlan(s, plan, { guests, tables, actor, now, auditAction = null }) {
  const removeIds = new Set(plan.remove.map((r) => r.id));
  const finalTables = new Set([...tables.map((t) => t.id), ...plan.putTables.map((t) => t.id)].filter((id) => !removeIds.has(id)));
  const before = new Map([...guests, ...tables].map((x) => [x.id, x]));
  for (const t of plan.putTables) {
    s[S.tables].put(t);
    s[S.tombstones].delete(t.id);
    s[S.audit].add(auditRow({ entity: 'table', entityId: t.id, action: auditAction || (before.has(t.id) ? 'update' : 'create'), before: before.get(t.id) || null, after: t, actor, at: now }));
  }
  for (const g0 of plan.putGuests) {
    const g = g0.tableId && !finalTables.has(g0.tableId) ? { ...g0, tableId: null } : g0;
    s[S.guests].put(g);
    s[S.tombstones].delete(g.id);
    s[S.audit].add(auditRow({ entity: 'guest', entityId: g.id, action: auditAction || (before.has(g.id) ? 'update' : 'create'), before: before.get(g.id) || null, after: g, actor, at: now }));
  }
  // 被移除的桌次：本機坐那桌、且不在這次寫入中的賓客改為未安排
  const putGuestIds = new Set(plan.putGuests.map((g) => g.id));
  for (const g of guests) {
    if (g.tableId && removeIds.has(g.tableId) && !putGuestIds.has(g.id) && !removeIds.has(g.id)) {
      s[S.guests].put({ ...g, tableId: null, updatedAt: now });
    }
  }
  for (const r of plan.remove) {
    s[r.store].delete(r.id);
    s[S.tombstones].put({ id: r.id, store: r.store, deletedAt: now });
    s[S.audit].add(auditRow({ entity: r.store === 'guests' ? 'guest' : 'table', entityId: r.id, action: 'delete', before: before.get(r.id) || null, actor, at: now }));
  }
  for (const t of plan.tombstones) {
    if (!plan.putGuests.some((g) => g.id === t.id) && !plan.putTables.some((x) => x.id === t.id)) s[S.tombstones].put(t);
  }
}

/* =====================================================================
   禮金包合併、完整備份、還原（第 6 階段）
   ===================================================================== */

const MERGES_KEY = 'merges';

/** 匯出禮金包／完整備份需要的本機資料。 */
export async function loadForDataPackage() {
  const [guests, tables, records, tombstones, audit, handovers, listVersion, merges, lastExport] = await Promise.all([
    listGuests(), listTables(), listRecords(), db.getAll(S.tombstones), db.getAll(S.audit),
    db.getMeta(HANDOVER_KEY), db.getMeta('listVersion'), db.getMeta(MERGES_KEY), db.getMeta('lastExport'),
  ]);
  return { guests, tables, records, tombstones, audit, handovers: handovers || [], listVersion, merges: merges || [], lastExport };
}

/** 記錄最近一次匯出（提醒備份用）。 */
export function markExported(info) {
  return db.setMeta('lastExport', info);
}

/**
 * 套用禮金包的合併計畫（data-package.js 的 analyzeDataPackage），同一個 transaction：
 * 自動備份（名單＋紀錄）→ 名單與桌次 → 收禮紀錄 → 刪除紀錄 → 對方的異動紀錄 → 合併紀錄。
 * 寫入前在 transaction 內再檢查一次紅包編號與賓客是否存在。
 */
export async function applyDataPackage(plan, { source }, { actor = currentActor() } = {}) {
  if (plan.pending > 0) throw new ValidationError({ pending: `還有 ${plan.pending} 項待確認` }, '無法合併');
  if (plan.blocked.length) throw new ValidationError({ blocked: plan.blocked[0] }, '無法合併');
  const now = new Date().toISOString();
  const allStores = [S.guests, S.tables, S.records, S.tombstones, S.audit, S.meta];
  await db.write(allStores, (s, { step }) => {
    snapshotInTx(s, step, `合併 ${source.deviceCode || '另一台'} 機的禮金包前`, now, (guests, tables, records) => {
      writeGuestPlan(s, plan.guestPlan, { guests, tables, actor, now, auditAction: null });
      const removeIds = new Set(plan.removeRecords);
      const final = new Map(records.filter((r) => !removeIds.has(r.id)).map((r) => [r.id, r]));
      const beforeRec = new Map(records.map((r) => [r.id, r]));
      for (const { record } of plan.putRecords) final.set(record.id, record);
      // 最終檢查：賓客存在、紅包編號不重複
      const removedGuests = new Set(plan.guestPlan.remove.map((x) => x.id));
      const guestIds = new Set([...guests.map((g) => g.id).filter((id) => !removedGuests.has(id)), ...plan.guestPlan.putGuests.map((g) => g.id)]);
      const envelopes = new Set();
      for (const r of final.values()) {
        if (!guestIds.has(r.guestId)) throw new ValidationError({ guestId: '有紀錄找不到賓客' }, '合併資料不一致，請重新選擇檔案');
        if (r.envelopeNo) {
          if (envelopes.has(r.envelopeNo)) throw new ValidationError({ envelopeNo: `紅包編號 ${r.envelopeNo} 重複` }, '無法合併');
          envelopes.add(r.envelopeNo);
        }
      }
      for (const { record, action } of plan.putRecords) {
        s[S.records].put(record);
        s[S.tombstones].delete(record.id);
        s[S.audit].add(auditRow({ entity: 'record', entityId: record.id, action: action === 'add' ? 'merge-add' : 'merge-update', before: beforeRec.get(record.id) || null, after: record, actor, at: now }));
      }
      for (const id of plan.removeRecords) {
        s[S.records].delete(id);
        s[S.tombstones].put({ id, store: S.records, deletedAt: now });
        s[S.audit].add(auditRow({ entity: 'record', entityId: id, action: 'merge-delete', before: beforeRec.get(id) || null, actor, at: now }));
      }
      const putIds = new Set(plan.putRecords.map((x) => x.record.id));
      for (const t of [...plan.recordTombstones, ...plan.extraTombstones]) {
        if (!putIds.has(t.id) && !plan.guestPlan.putGuests.some((g) => g.id === t.id) && !plan.guestPlan.putTables.some((x) => x.id === t.id)) {
          s[S.tombstones].put(t);
        }
      }
      for (const a of plan.audit) s[S.audit].put(a); // 對方的異動紀錄（ID 相同會覆蓋成同一筆，可重複匯入）
      const mReq = s[S.meta].get(MERGES_KEY);
      mReq.onsuccess = step(() => {
        const list = mReq.result?.value || [];
        s[S.meta].put({
          key: MERGES_KEY,
          value: [...list, {
            at: now, operator: actor.operator ?? null, from: source,
            records: plan.stats.records, guests: plan.stats.guests,
            identity: plan.identityConflicts.map((c) => ({ name: c.incoming.name, choice: c.choice })),
            conflicts: plan.recordConflicts.map((c) => ({ name: c.name, type: c.type, choice: c.choice })),
            report: plan.report,
          }],
        });
      });
    });
  });
  emit({ type: 'merge', entity: 'record', ids: plan.putRecords.map((x) => x.record.id) });
  return true;
}

/**
 * 用資料檔把本機的名單、桌次、收禮紀錄、刪除紀錄、交班紀錄整個換掉（還原備份）。
 * 先自動備份目前的資料（還原錯了可以再還原回來）；異動紀錄保留本機的，再加入檔案中的。
 */
export async function restoreFromPackage(pkg, { actor = currentActor() } = {}) {
  const now = new Date().toISOString();
  const allStores = [S.guests, S.tables, S.records, S.tombstones, S.audit, S.meta];
  await db.write(allStores, (s, { step }) => {
    snapshotInTx(s, step, '從備份檔還原前', now, (_g, _t, _r, _x, localHandovers) => {
      for (const n of [S.guests, S.tables, S.records, S.tombstones]) s[n].clear();
      pkg.tables.forEach((t) => s[S.tables].put(t));
      pkg.guests.forEach((g) => s[S.guests].put(g));
      pkg.records.forEach((r) => s[S.records].put(r));
      pkg.deleted.forEach((t) => s[S.tombstones].put(t));
      pkg.audit.forEach((a) => s[S.audit].put(a));
      // 交班紀錄：本機的保留，再加入檔案中的（同 ID 以檔案為準），不會因為還原錯檔案而遺失
      const handovers = new Map(localHandovers.map((h) => [h.id, h]));
      pkg.handovers.forEach((h) => handovers.set(h.id, h));
      s[S.meta].put({ key: HANDOVER_KEY, value: [...handovers.values()] });
      if (pkg.listVersion) s[S.meta].put({ key: 'listVersion', value: pkg.listVersion });
      s[S.audit].add(auditRow({
        entity: 'database', entityId: 'restore', action: 'restore', actor, at: now,
        after: { exportedAt: pkg.exportedAt, from: pkg.exportedBy.deviceCode, guests: pkg.guests.length, records: pkg.records.length },
      }));
    });
  });
  emit({ type: 'restore', entity: 'all', ids: [] });
  return true;
}

/**
 * 還原最近一次自動備份（合併、還原、匯入名單前自動存的那份）。
 * 還原前把目前資料存成新的自動備份，所以再按一次就能復原。
 * 只備份名單的那種（匯入名單前）：保留目前的收禮紀錄，並保留有紀錄的賓客。
 */
export async function restoreLastBackup({ actor = currentActor() } = {}) {
  const b = await db.getMeta('backup:last');
  if (!b) throw new NotFoundError('沒有自動備份');
  const now = new Date().toISOString();
  const allStores = [S.guests, S.tables, S.records, S.tombstones, S.audit, S.meta];
  const out = { keptGuests: 0 };
  await db.write(allStores, (s, { step }) => {
    snapshotInTx(s, step, '還原自動備份前', now, (guests, tables, records) => {
      const withRecords = Boolean(b.records);
      const finalRecords = withRecords ? b.records : records;
      const backupGuestIds = new Set(b.guests.map((g) => g.id));
      const needed = new Set(finalRecords.map((r) => r.guestId));
      const kept = guests.filter((g) => needed.has(g.id) && !backupGuestIds.has(g.id));
      out.keptGuests = kept.length;
      const tableIds = new Set(b.tables.map((t) => t.id));
      s[S.guests].clear();
      s[S.tables].clear();
      b.tables.forEach((t) => s[S.tables].put(t));
      [...b.guests, ...kept].forEach((g) => s[S.guests].put(g.tableId && !tableIds.has(g.tableId) ? { ...g, tableId: null, updatedAt: now } : g));
      if (withRecords) {
        s[S.records].clear();
        s[S.tombstones].clear();
        b.records.forEach((r) => s[S.records].put(r));
        (b.tombstones || []).forEach((t) => s[S.tombstones].put(t));
      }
      if (Array.isArray(b.handovers)) s[S.meta].put({ key: HANDOVER_KEY, value: b.handovers });
      s[S.audit].add(auditRow({ entity: 'database', entityId: 'restore', action: 'restore-backup', actor, at: now, after: { reason: b.reason, at: b.at } }));
    });
  });
  emit({ type: 'restore', entity: 'all', ids: [] });
  return out;
}

/**
 * 練習完、開始正式登記：刪除本機全部收禮／報到紀錄與交班紀錄，紅包編號從 001 重新開始。
 * 名單、桌次、異動紀錄保留；刪除的紀錄留下刪除紀錄（舊的練習禮金包再合併也不會復活）。
 * 先自動備份（含紀錄與交班），按錯可以「還原自動備份」。
 * @returns {Promise<{ records: number, handovers: number }>}
 */
export async function clearPracticeRecords({ actor = currentActor() } = {}) {
  const now = new Date().toISOString();
  const out = { records: 0, handovers: 0 };
  await db.write([S.guests, S.tables, S.records, S.tombstones, S.audit, S.meta], (s, { step }) => {
    snapshotInTx(s, step, '開始正式登記（清除練習紀錄）前', now, (_g, _t, records, _x, handovers) => {
      for (const r of records) s[S.tombstones].put({ id: r.id, store: S.records, deletedAt: now });
      s[S.records].clear();
      s[S.meta].put({ key: HANDOVER_KEY, value: [] });
      s[S.meta].put({ key: ENVELOPE_HIGH_KEY, value: {} });
      out.records = records.length;
      out.handovers = handovers.length;
      s[S.audit].add(auditRow({ entity: 'database', entityId: 'practice', action: 'clear-records', actor, at: now, after: { ...out } }));
    });
  });
  emit({ type: 'delete', entity: 'record', ids: [] });
  return out;
}

/* =====================================================================
   其他
   ===================================================================== */

/* =====================================================================
   交班點錢紀錄（只屬於這台機器，存在 meta 的 handovers；不進合併）
   ===================================================================== */

const HANDOVER_KEY = 'handovers';
const HANDOVER_NOTE_MAX = 200;

export async function listHandovers() {
  const list = (await db.getMeta(HANDOVER_KEY)) || [];
  return [...list].sort((a, b) => (a.at < b.at ? 1 : -1));
}

/**
 * 儲存一次交班（同一個 transaction 寫入異動紀錄）。
 * @param {{ side: string, since: string|null, until: string, expected: { amount: number, envelopes: number },
 *   counted: { amount: number, envelopes: number|null, bills: object }, receiver?: string, note?: string }} raw
 */
export async function saveHandover(raw, { actor = currentActor() } = {}) {
  const now = new Date().toISOString();
  const h = {
    id: uid(),
    at: now,
    deviceId: actor.deviceId ?? null,
    deviceCode: actor.deviceCode ?? null,
    operator: actor.operator ?? null,
    side: raw.side || '',
    since: raw.since || null,
    until: raw.until,
    expected: { amount: raw.expected.amount, envelopes: raw.expected.envelopes },
    counted: { amount: raw.counted.amount, envelopes: raw.counted.envelopes ?? null, bills: raw.counted.bills || {} },
    diff: raw.counted.amount - raw.expected.amount,
    // 這次點過的紅包（交接單照這份清單印；之後紀錄被修改或刪除也查得到當時點了哪些）
    recordIds: Array.isArray(raw.recordIds) ? raw.recordIds.map(String) : [],
    receiver: cleanText(raw.receiver),
    note: cleanText(raw.note),
  };
  const errors = {};
  if (!h.deviceCode) errors.deviceCode = '尚未設定裝置代號';
  if (!Number.isInteger(h.counted.amount) || h.counted.amount < 0) errors.counted = '點算金額必須是 0 以上的整數';
  if (!h.until || Number.isNaN(new Date(h.until).getTime())) errors.until = '時間格式不正確';
  if (h.receiver && h.receiver.length > NAME_MAX) errors.receiver = `收款人最多 ${NAME_MAX} 個字`;
  if (h.note && h.note.length > HANDOVER_NOTE_MAX) errors.note = `備註最多 ${HANDOVER_NOTE_MAX} 個字`;
  assertValid(errors, '交班資料有誤');
  await db.write([S.meta, S.audit], (s, { step }) => {
    const req = s[S.meta].get(HANDOVER_KEY);
    req.onsuccess = step(() => {
      const list = req.result?.value || [];
      s[S.meta].put({ key: HANDOVER_KEY, value: [...list, h] });
      s[S.audit].add(auditRow({ entity: 'handover', entityId: h.id, action: 'create', after: h, actor, at: now }));
    });
  });
  emit({ type: 'create', entity: 'handover', ids: [h.id] });
  return h;
}

/* =====================================================================
   QR 自助查座位設定（meta 的 lookup：查詢頁網址、顯示文字、鹽值、上次產生）
   ===================================================================== */

const LOOKUP_KEY = 'lookup';
const LOOKUP_DEFAULT = Object.freeze({ url: '', note: '', salt: null, last: null, repo: '' });

export async function getLookupConfig() {
  return { ...LOOKUP_DEFAULT, ...((await db.getMeta(LOOKUP_KEY)) || {}) };
}

/**
 * 更新查詢設定（只接受 url、note、salt、last、repo）。repo 空白＝由查詢頁網址推出。網址必須是 http(s)。
 * @returns {Promise<object>} 更新後的設定
 */
export async function saveLookupConfig(patch) {
  const cur = await getLookupConfig();
  const next = { ...cur };
  const errors = {};
  if ('url' in patch) {
    next.url = cleanText(patch.url) || '';
    if (next.url) {
      let u = null;
      try { u = new URL(next.url); } catch { /* 下面處理 */ }
      if (!u || !/^https?:$/.test(u.protocol)) errors.url = '請輸入完整網址，例如 https://帳號.github.io/wedding-desk/lookup.html';
      else if (next.url.length > 200) errors.url = '網址太長（最多 200 個字）';
    }
  }
  if ('note' in patch) {
    next.note = cleanText(patch.note) || '';
    if (next.note.length > 60) errors.note = '顯示文字最多 60 個字';
  }
  if ('repo' in patch) {
    const t = cleanText(patch.repo) || '';
    const r = t ? parseRepo(t) : null;
    if (t && !r) errors.repo = 'GitHub 專案請填「帳號/專案名稱」，例如 sswayne/wedding-desk';
    next.repo = r ? `${r.owner}/${r.repo}` : '';
  }
  if ('salt' in patch) next.salt = patch.salt;
  if ('last' in patch) next.last = patch.last;
  assertValid(errors, '查詢設定有誤');
  await db.setMeta(LOOKUP_KEY, next);
  return next;
}

/** 某筆資料的異動紀錄（新到舊）。 */
export async function listAudit(entityId) {
  const rows = await db.getAllByIndex(S.audit, 'entityId', entityId);
  return rows.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}

/** 一次讀出統計需要的資料。 */
export async function loadAll() {
  const [guests, tables, records] = await Promise.all([listGuests(), listTables(), listRecords()]);
  return { guests, tables, records };
}

export async function counts() {
  const [guests, tables, records] = await Promise.all([db.count(S.guests), db.count(S.tables), db.count(S.records)]);
  return { guests, tables, records };
}
