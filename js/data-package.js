/**
 * 資料檔（禮金包／完整備份）：同一種格式，含名單、桌次、收禮紀錄、刪除紀錄、異動紀錄（純函式）。
 *
 * - 婚後合併：另一台匯出 → 本機匯入 → analyzeDataPackage 產生合併計畫（含待確認項目）→ 使用者逐項選擇 → 寫入。
 * - 還原：用同一個檔案把本機資料整個換掉（restoreFromPackage）。
 *
 * 合併規則（需求分析 5.3）：
 * - 名單與桌次：同名單包（analyzeGuestPackage，較新者勝、刪除不復活）。
 * - 桌次同名不同 ID：自動視為同一桌（桌次只是名稱）。
 * - 賓客同名（或別名相同）不同 ID：「疑似同一人」，要選「同一人」（禮金紀錄移過去）或「不同人」。
 * - 收禮紀錄：本機沒有就加入；兩邊都有取較新；對方刪除且本機刪除後沒再改才刪；本機刪除較新則不復活。
 * - 同一位賓客在兩台都收了禮：待確認（兩筆都是真的／刪掉其中一筆）。
 * - 同一位賓客兩台都報到、只有一台收禮：預設合併成一次報到（刪掉多的「只報到」，人數取較大值）。
 * - 紅包編號重複（兩台用了同一個代號）：不能合併，請先改代號。
 */
import { normalizeGuest, validateGuest, normalizeTable, validateTable, normalizeRecord, validateRecord, guestKeys } from './model.js';
import { analyzeGuestPackage } from './guest-package.js';
import { nameKey } from './utils.js';

export const DATA_FORMAT = 'wedding-desk.data';
export const DATA_VERSION = 1;

const ISO_RE = /^\d{4}-\d{2}-\d{2}T/;
const STORE_NAMES = ['guests', 'tables', 'records'];
const MAX_AUDIT = 100000;

export function buildDataPackage({
  guests, tables, records, tombstones = [], audit = [], handovers = [], wedding = null, listVersion = null,
  actor = {}, kind = 'records', now = new Date().toISOString(),
}) {
  return {
    format: DATA_FORMAT,
    version: DATA_VERSION,
    kind, // records＝給另一台合併；backup＝完整備份（內容相同，只是用途標示）
    exportedAt: now,
    exportedBy: { deviceId: actor.deviceId ?? null, deviceCode: actor.deviceCode ?? null, operator: actor.operator ?? null },
    listVersion,
    wedding,
    tables,
    guests,
    records,
    deleted: tombstones.filter((t) => STORE_NAMES.includes(t.store)),
    audit,
    handovers,
  };
}

const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : null);

/**
 * 讀取並檢查資料檔。每筆資料重新正規化＋驗證；有任何一筆不合格就整個不接受（列出原因）。
 * @returns {{ pkg: object|null, errors: string[] }}
 */
export function parseDataPackage(text) {
  let data;
  try {
    data = JSON.parse(String(text).replace(/^\uFEFF/, ''));
  } catch {
    return { pkg: null, errors: ['檔案不是有效的 JSON'] };
  }
  if (data?.format === 'wedding-desk.guest-list') {
    return { pkg: null, errors: ['這是「名單包」（只有名單，沒有禮金），請在上方的「名單包」區塊匯入'] };
  }
  if (!data || typeof data !== 'object' || data.format !== DATA_FORMAT) {
    return { pkg: null, errors: ['這不是本系統匯出的禮金包或備份檔'] };
  }
  if (data.version !== DATA_VERSION) {
    return { pkg: null, errors: [`檔案格式版本 ${data.version} 不支援，請兩台都更新到相同版本的系統`] };
  }
  if (!Array.isArray(data.guests) || !Array.isArray(data.tables) || !Array.isArray(data.records)) {
    return { pkg: null, errors: ['檔案缺少賓客、桌次或收禮紀錄'] };
  }
  const errors = [];
  const hasStamp = (raw) => raw && typeof raw === 'object' && typeof raw.id === 'string' && ISO_RE.test(raw.updatedAt || '');

  const tables = [];
  const tableIds = new Set();
  data.tables.forEach((raw, i) => {
    if (!hasStamp(raw)) { errors.push(`第 ${i + 1} 個桌次缺少識別碼或更新時間`); return; }
    const t = normalizeTable(raw, null, { keepTimestamps: true });
    const e = validateTable(t);
    if (Object.keys(e).length) errors.push(`桌次「${t.name ?? '?'}」：${Object.values(e).join('；')}`);
    else { tables.push(t); tableIds.add(t.id); }
  });

  const guests = [];
  const guestIds = new Set();
  data.guests.forEach((raw, i) => {
    if (!hasStamp(raw)) { errors.push(`第 ${i + 1} 位賓客缺少識別碼或更新時間`); return; }
    const g = normalizeGuest(raw, null, { keepTimestamps: true });
    if (g.tableId && !tableIds.has(g.tableId)) g.tableId = null;
    const e = validateGuest(g);
    if (Object.keys(e).length) errors.push(`賓客「${g.name ?? '?'}」：${Object.values(e).join('；')}`);
    else { guests.push(g); guestIds.add(g.id); }
  });

  const records = [];
  const envelopes = new Map();
  data.records.forEach((raw, i) => {
    if (!hasStamp(raw)) { errors.push(`第 ${i + 1} 筆收禮紀錄缺少識別碼或更新時間`); return; }
    const r = normalizeRecord(raw, null, { keepTimestamps: true });
    const e = validateRecord(r);
    if (!guestIds.has(r.guestId)) e.guestId = '找不到對應的賓客';
    if (r.envelopeNo) {
      if (envelopes.has(r.envelopeNo)) e.envelopeNo = `紅包編號 ${r.envelopeNo} 重複`;
      envelopes.set(r.envelopeNo, r.id);
    }
    if (Object.keys(e).length) errors.push(`紀錄 ${r.envelopeNo || `第 ${i + 1} 筆`}：${Object.values(e).join('；')}`);
    else records.push(r);
  });
  if (errors.length) return { pkg: null, errors: errors.slice(0, 20).concat(errors.length > 20 ? [`…還有 ${errors.length - 20} 個問題`] : []) };

  const deleted = Array.isArray(data.deleted)
    ? data.deleted.filter((d) => d && typeof d.id === 'string' && STORE_NAMES.includes(d.store) && ISO_RE.test(d.deletedAt || ''))
      .map((d) => ({ id: d.id, store: d.store, deletedAt: d.deletedAt }))
    : [];
  const audit = Array.isArray(data.audit)
    ? data.audit.slice(0, MAX_AUDIT).filter((a) => a && typeof a.id === 'string' && typeof a.entityId === 'string' && ISO_RE.test(a.at || ''))
      .map((a) => ({
        id: a.id, entity: str(a.entity, 20), entityId: a.entityId, action: str(a.action, 20),
        before: a.before && typeof a.before === 'object' ? a.before : null,
        after: a.after && typeof a.after === 'object' ? a.after : null,
        at: a.at, deviceId: str(a.deviceId, 64), deviceCode: str(a.deviceCode, 2), operator: str(a.operator, 40),
      }))
    : [];
  const handovers = Array.isArray(data.handovers)
    ? data.handovers.filter((h) => h && typeof h.id === 'string' && ISO_RE.test(h.at || '') && ISO_RE.test(h.until || ''))
    : [];

  return {
    pkg: {
      kind: data.kind === 'backup' ? 'backup' : 'records',
      exportedAt: ISO_RE.test(data.exportedAt || '') ? data.exportedAt : null,
      exportedBy: {
        deviceId: str(data.exportedBy?.deviceId, 64),
        deviceCode: str(data.exportedBy?.deviceCode, 2),
        operator: str(data.exportedBy?.operator, 40),
      },
      listVersion: str(data.listVersion, 32),
      wedding: data.wedding && typeof data.wedding === 'object' ? data.wedding : null,
      tables, guests, records, deleted, audit, handovers,
    },
    errors: [],
  };
}

function sumAmount(list) {
  return list.reduce((s, r) => s + (typeof r.amount === 'number' ? r.amount : 0), 0);
}

/** 依裝置代號小計（合併報表用）。 */
export function deviceSubtotals(records) {
  const m = new Map();
  for (const r of records) {
    const k = r.deviceCode || '?';
    const row = m.get(k) || { deviceCode: k, envelopes: 0, amount: 0, checkins: 0 };
    if (typeof r.amount === 'number') { row.envelopes += 1; row.amount += r.amount; }
    if (r.headcount) row.checkins += 1;
    m.set(k, row);
  }
  return [...m.values()].sort((a, b) => a.deviceCode.localeCompare(b.deviceCode));
}

/**
 * 比對資料檔與本機，產生合併計畫（不寫入）。
 * @param {object} pkg parseDataPackage 的結果
 * @param {{ guests: object[], tables: object[], records: object[], tombstones: object[], deviceId?: string|null, deviceCode?: string|null, listVersion?: string|null }} local
 * @param {{ identity?: Record<string, 'same'|'different'>, records?: Record<string, string> }} decisions
 *   identity：檔案中的賓客 ID → 同一人／不同人；records：賓客 ID → both／dedupe／drop:<紀錄 ID>
 */
export function analyzeDataPackage(pkg, local, decisions = {}, { now = new Date().toISOString() } = {}) {
  const idDecisions = decisions.identity || {};
  const recDecisions = decisions.records || {};
  const warnings = [];
  const blocked = [];

  if (pkg.exportedBy.deviceId && pkg.exportedBy.deviceId === local.deviceId) {
    warnings.push('這個檔案是本機自己匯出的。合併自己的檔案不會有變化；要回到檔案當時的狀態，請用下方的「從備份檔還原」。');
  } else if (pkg.exportedBy.deviceCode && pkg.exportedBy.deviceCode === local.deviceCode) {
    warnings.push(`檔案來自另一台機器，但它的代號也是 ${pkg.exportedBy.deviceCode}。如果兩台都登記過紅包，編號會重複。`);
  }
  if (pkg.listVersion && local.listVersion && pkg.listVersion !== local.listVersion) {
    warnings.push('兩台的名單版本不同（婚前沒有用同一份名單包，或之後各自改過名單）。同名的賓客會列在「疑似同一人」請你確認。');
  }

  /* ---------- 1. 名單與桌次 ---------- */
  // 「有收禮紀錄的賓客不刪」要看合併後的紀錄：對方已把紀錄移到別人（例如對方合併時選了「同一人」）
  // 或刪掉了，本機這位賓客就不再有紀錄，對方的刪除才能生效（雙向合併才會一致）。
  const pkgRecById = new Map(pkg.records.map((r) => [r.id, r]));
  const pkgRecDeleted = new Map(pkg.deleted.filter((d) => d.store === 'records').map((d) => [d.id, d]));
  const effectiveLocalRecords = local.records
    .filter((r) => { const d = pkgRecDeleted.get(r.id); return !(d && r.updatedAt <= d.deletedAt); })
    .map((r) => { const o = pkgRecById.get(r.id); return o && o.updatedAt > r.updatedAt ? o : r; });
  const gp = analyzeGuestPackage(
    { guests: pkg.guests, tables: pkg.tables, deleted: pkg.deleted.filter((d) => d.store !== 'records') },
    { ...local, records: effectiveLocalRecords }, { mode: 'merge' },
  );
  const pkgGuestIds = new Set(pkg.guests.map((g) => g.id));
  const localGuestIds = new Set(local.guests.map((g) => g.id));
  const localTableIds = new Set(local.tables.map((t) => t.id));
  const removedIds = new Set(gp.remove.map((x) => x.id));
  const extraTombstones = [];

  // 桌次同名不同 ID → 視為同一桌
  const tableMap = new Map();
  const localTableByKey = new Map(local.tables.filter((t) => !removedIds.has(t.id)).map((t) => [nameKey(t.name), t]));
  gp.putTables = gp.putTables.filter((t) => {
    if (localTableIds.has(t.id)) return true;
    const same = localTableByKey.get(nameKey(t.name));
    if (!same) return true;
    tableMap.set(t.id, same.id);
    extraTombstones.push({ id: t.id, store: 'tables', deletedAt: now });
    gp.stats.tables.add--;
    gp.stats.tables.same++;
    return false;
  });

  // 賓客同名不同 ID → 疑似同一人
  const localByKey = new Map();
  for (const g of local.guests) {
    if (removedIds.has(g.id)) continue;
    for (const k of guestKeys(g)) if (!localByKey.has(k)) localByKey.set(k, g);
  }
  const identityConflicts = [];
  const guestMap = new Map();
  gp.putGuests = gp.putGuests
    .map((g) => (g.tableId && tableMap.has(g.tableId) ? { ...g, tableId: tableMap.get(g.tableId) } : g))
    .filter((g) => {
      if (localGuestIds.has(g.id)) return true;
      // 對方也有本機這位（兩位都在對方的名單裡）＝對方合併時已確認是不同人，不再詢問
      const match = guestKeys(g).map((k) => localByKey.get(k)).find((m) => m && !pkgGuestIds.has(m.id));
      if (!match) return true;
      const choice = idDecisions[g.id] || null;
      identityConflicts.push({ incoming: g, local: match, choice });
      if (choice === 'same') {
        guestMap.set(g.id, match.id);
        extraTombstones.push({ id: g.id, store: 'guests', deletedAt: now });
        gp.stats.guests.add--;
        gp.stats.guests.same++;
        return false;
      }
      return true;
    });

  /* ---------- 2. 收禮紀錄 ---------- */
  const localRecById = new Map(local.records.map((r) => [r.id, r]));
  const tomb = new Map(local.tombstones.map((t) => [t.id, t]));
  const put = new Map(); // id → { record, action: 'add'|'update' }
  const stats = { add: 0, update: 0, same: 0, keepLocal: 0, remove: 0, moved: 0 };
  for (const r0 of pkg.records) {
    const moved = guestMap.has(r0.guestId);
    const r = moved ? { ...r0, guestId: guestMap.get(r0.guestId), updatedAt: now } : r0;
    if (moved) stats.moved++;
    const cur = localRecById.get(r.id);
    if (!cur) {
      const t = tomb.get(r.id);
      if (t && t.deletedAt >= r0.updatedAt) { stats.keepLocal++; continue; }
      put.set(r.id, { record: r, action: 'add' });
      stats.add++;
    } else if (cur.updatedAt === r0.updatedAt && !moved) stats.same++;
    else if (r0.updatedAt > cur.updatedAt || (moved && cur.guestId !== r.guestId)) { put.set(r.id, { record: r, action: 'update' }); stats.update++; } else stats.keepLocal++;
  }
  const removeRecords = new Set();
  for (const d of pkg.deleted) {
    if (d.store !== 'records') continue;
    const cur = localRecById.get(d.id);
    if (cur && cur.updatedAt <= d.deletedAt && !put.has(d.id)) { removeRecords.add(d.id); stats.remove++; }
  }

  // 最終的賓客集合：紀錄必須指向存在的賓客
  const finalGuestIds = new Set([...local.guests.map((g) => g.id).filter((id) => !removedIds.has(id)), ...gp.putGuests.map((g) => g.id)]);
  // 本機刪除了這位賓客，但對方有他的收禮紀錄 → 恢復這位賓客（禮金不可以因為合併而消失）
  const pkgGuestById = new Map(pkg.guests.map((g) => [g.id, g]));
  const finalTableIds = new Set([...local.tables.map((t) => t.id).filter((id) => !removedIds.has(id)), ...gp.putTables.map((t) => t.id)]);
  const revived = [];
  for (const { record } of put.values()) {
    const g = pkgGuestById.get(record.guestId);
    if (finalGuestIds.has(record.guestId) || !g) continue;
    const tableId = g.tableId && tableMap.has(g.tableId) ? tableMap.get(g.tableId) : g.tableId;
    // updatedAt 設為現在：比本機的刪除紀錄新，之後再合併也不會又被刪掉
    gp.putGuests.push({ ...g, tableId: tableId && finalTableIds.has(tableId) ? tableId : null, updatedAt: now });
    gp.stats.guests.add++;
    if (gp.stats.guests.keepLocal > 0) gp.stats.guests.keepLocal--;
    finalGuestIds.add(g.id);
    revived.push(g.name);
  }
  if (revived.length) warnings.push(`本機刪除過的賓客，對方有他們的收禮紀錄，已恢復這些賓客：${revived.slice(0, 10).join('、')}${revived.length > 10 ? '…' : ''}`);
  const orphans = [];
  for (const [id, { record, action }] of put) {
    if (!finalGuestIds.has(record.guestId)) { orphans.push(record); put.delete(id); stats[action]--; }
  }
  if (orphans.length) warnings.push(`有 ${orphans.length} 筆紀錄的賓客在本機已被刪除，這些紀錄不會匯入。`);

  /* ---------- 3. 同一位賓客的紀錄衝突 ---------- */
  const finalRecords = () => {
    const m = new Map(local.records.filter((r) => !removeRecords.has(r.id)).map((r) => [r.id, r]));
    for (const [id, { record }] of put) m.set(id, record);
    return m;
  };
  const byGuest = new Map();
  for (const r of finalRecords().values()) {
    if (!byGuest.has(r.guestId)) byGuest.set(r.guestId, []);
    byGuest.get(r.guestId).push(r);
  }
  const guestName = new Map([...local.guests, ...gp.putGuests].map((g) => [g.id, g.name]));
  const recordConflicts = [];
  for (const [guestId, list] of byGuest) {
    const devices = new Set(list.map((r) => r.deviceId));
    const touched = list.some((r) => put.get(r.id)?.action === 'add');
    // 本機的紀錄對方也有＝對方合併時已經看過兩邊、做過選擇，不再詢問
    const unseen = list.some((r) => localRecById.has(r.id) && !pkgRecById.has(r.id));
    if (devices.size < 2 || !touched || !unseen) continue;
    const gifts = list.filter((r) => typeof r.amount === 'number');
    const giftDevices = new Set(gifts.map((r) => r.deviceId));
    const type = giftDevices.size >= 2 ? 'gifts' : 'checkin';
    const choice = recDecisions[guestId] || (type === 'checkin' ? 'dedupe' : null);
    recordConflicts.push({ guestId, name: guestName.get(guestId) ?? '?', type, records: [...list].sort((a, b) => a.receivedAt.localeCompare(b.receivedAt)), choice });
    if (!choice || choice === 'both') continue;
    const drop = (r) => {
      const p = put.get(r.id);
      if (p) { put.delete(r.id); stats[p.action]--; }
      if (localRecById.has(r.id)) { removeRecords.add(r.id); stats.remove++; }
      extraTombstones.push({ id: r.id, store: 'records', deletedAt: now });
    };
    if (choice.startsWith('drop:')) {
      const r = list.find((x) => x.id === choice.slice(5));
      if (r) drop(r);
    } else if (choice === 'dedupe') {
      const kept = gifts[0] || [...list].sort((a, b) => (b.headcount ?? 0) - (a.headcount ?? 0))[0];
      const extra = list.filter((r) => r !== kept && r.amount === null && r.deviceId !== kept.deviceId);
      // 人數取較大：比的是「各台各自報到的總人數」。保留那台可能另有一筆只報到（例如先報到、之後只收禮 headcount 0），
      // 只補上不足的部分，不可把兩邊加起來。
      const headSum = (rs) => rs.reduce((s, r) => s + (r.headcount ?? 0), 0);
      const keptDeviceTotal = headSum(list.filter((r) => r.deviceId === kept.deviceId));
      const otherTotals = [...new Set(extra.map((r) => r.deviceId))].map((d) => headSum(extra.filter((r) => r.deviceId === d)));
      const bump = Math.max(0, ...otherTotals) - keptDeviceTotal;
      const head = (kept.headcount ?? 0) + Math.max(0, bump);
      extra.forEach(drop);
      if (head !== (kept.headcount ?? 0)) {
        const action = put.get(kept.id)?.action || 'update';
        if (!put.has(kept.id)) stats.update++;
        // kept 可能是本機紀錄（沒有在 put 中），改人數也要寫入
        put.set(kept.id, { record: { ...kept, headcount: head, updatedAt: now }, action });
      }
    }
  }

  /* ---------- 4. 紅包編號重複 ---------- */
  const final = [...finalRecords().values()];
  const seen = new Map();
  const clashes = [];
  for (const r of final) {
    if (!r.envelopeNo) continue;
    if (seen.has(r.envelopeNo)) clashes.push(r.envelopeNo);
    else seen.set(r.envelopeNo, r.id);
  }
  if (clashes.length) {
    blocked.push(`紅包編號重複：${[...new Set(clashes)].slice(0, 10).join('、')}${clashes.length > 10 ? '…' : ''}。兩台用了同一個代號，請把其中一台改成別的代號、重新登記那些紅包的編號後再合併。`);
  }

  const pending = identityConflicts.filter((c) => !c.choice).length + recordConflicts.filter((c) => !c.choice).length;
  const localGifts = local.records.filter((r) => typeof r.amount === 'number');
  return {
    guestPlan: gp,
    putRecords: [...put.values()],
    removeRecords: [...removeRecords],
    recordTombstones: pkg.deleted.filter((d) => d.store === 'records'),
    extraTombstones,
    audit: pkg.audit,
    stats: { records: stats, guests: gp.stats.guests, tables: gp.stats.tables, removeGuests: gp.stats.removeGuests, blockedRemovals: gp.stats.blockedRemovals },
    identityConflicts,
    recordConflicts,
    pending,
    warnings,
    blocked,
    nothing: !put.size && !removeRecords.size && !gp.putGuests.length && !gp.putTables.length && !gp.remove.length,
    report: {
      before: { envelopes: localGifts.length, amount: sumAmount(localGifts) },
      after: { envelopes: final.filter((r) => typeof r.amount === 'number').length, amount: sumAmount(final) },
      byDevice: deviceSubtotals(final),
    },
  };
}
