/**
 * 賓客名單匯入：解析、欄位對應、逐列檢查、重複偵測、產生寫入計畫（純函式，不可觸碰 DOM）。
 *
 * 流程：表格列（二維字串陣列）→ 找標題列 → 自動對應欄位（可手動改）→ analyzeRows 逐列檢查
 *      → 使用者在預覽調整（修改內容、選擇處理方式）→ buildImportPlan → data-service.importGuests 寫入。
 *
 * 讀檔（Excel／CSV）在 excel.js；這裡只處理已經讀出來的表格列，方便在 Node 測試。
 */
import { GUEST_FIELDS, normalizeGuest, validateGuest, parseTableName, tableLabel } from './model.js';
import { TABLE_NAME_MAX } from './constants.js';
import { nameKey, cleanText } from './utils.js';

/** 匯入可對應的欄位（桌號用桌名，寫入時再轉成桌次 id）。 */
export const IMPORT_FIELDS = Object.freeze(GUEST_FIELDS.map((f) => ({
  key: f.key === 'tableId' ? 'table' : f.key,
  label: f.label,
  aliases: f.aliases,
  required: Boolean(f.required),
})));

const FIELD_LABEL = Object.fromEntries(IMPORT_FIELDS.map((f) => [f.key, f.label]));
const NAME_HEADER_KEYS = new Set(IMPORT_FIELDS.find((f) => f.key === 'name').aliases.map(nameKey));

/* ---------------------------------------------------------------------
   貼上的文字（Excel 複製＝Tab 分隔）或 CSV 文字 → 表格列
   --------------------------------------------------------------------- */

/**
 * 解析分隔文字。第一行有 Tab 就用 Tab，否則用逗號。支援雙引號包住的欄位（含換行、"" 跳脫）。
 * @returns {string[][]}
 */
export function parseDelimited(text) {
  const src = String(text ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const firstLine = src.split('\n', 1)[0];
  const sep = firstLine.includes('\t') ? '\t' : ',';
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += ch;
    } else if (ch === '"' && cell === '') {
      quoted = true;
    } else if (ch === sep) {
      row.push(cell); cell = '';
    } else if (ch === '\n') {
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

/* ---------------------------------------------------------------------
   標題列與欄位對應
   --------------------------------------------------------------------- */

/** 標題文字 → 欄位 key（完全相同優先，其次「包含」別名，取最長的別名）；對不到回傳 ''。 */
export function matchField(header) {
  const k = nameKey(header).replace(/[()（）[\]【】:：*＊/／、\\|_\-\s]/g, '');
  if (!k) return '';
  let best = '';
  let bestLen = 0;
  for (const f of IMPORT_FIELDS) {
    for (const a of f.aliases) {
      const ak = nameKey(a);
      if (k === ak) return f.key;
      if (ak.length >= 2 && k.includes(ak) && ak.length > bestLen) { best = f.key; bestLen = ak.length; }
    }
  }
  return best;
}

/**
 * 找標題列：前 10 列中，能對應到最多欄位的那一列（至少 2 個，或包含「姓名」）。找不到回傳 -1。
 */
export function detectHeaderRow(rows) {
  let bestIdx = -1;
  let bestScore = 0;
  for (let i = 0; i < Math.min(10, rows.length); i++) {
    const keys = rows[i].map(matchField).filter(Boolean);
    const score = new Set(keys).size;
    const hasName = keys.includes('name');
    if ((score >= 2 || hasName) && score > bestScore) { bestIdx = i; bestScore = score; }
  }
  return bestIdx;
}

/** 依標題自動對應欄位；每個欄位只對應到第一個符合的欄。 */
export function autoMap(headers) {
  const used = new Set();
  return headers.map((h) => {
    const key = matchField(h);
    if (!key || used.has(key)) return '';
    used.add(key);
    return key;
  });
}

/** 標題簽章：同格式的檔案可以沿用上次手動調整過的欄位對應。 */
export function headerSignature(headers) {
  return headers.map((h) => nameKey(h)).join('|');
}

/** 欄位對應檢查：姓名必須對應，且同一欄位不可對應兩次。 */
export function validateMapping(mapping) {
  const errors = [];
  const seen = new Map();
  mapping.forEach((key, col) => {
    if (!key) return;
    if (seen.has(key)) errors.push(`「${FIELD_LABEL[key]}」同時對應到第 ${seen.get(key) + 1} 欄和第 ${col + 1} 欄`);
    else seen.set(key, col);
  });
  if (!seen.has('name')) errors.push('必須指定哪一欄是「姓名」');
  return errors;
}

/* ---------------------------------------------------------------------
   逐列檢查
   --------------------------------------------------------------------- */

const TOTAL_RE = /^(合計|總計|小計|共計|總人數|總數|共\s*\d+\s*(人|位|桌|筆)?)/;

function isTotalRow(cells, nameValue) {
  const nameText = cleanText(nameValue) || '';
  if (nameText && TOTAL_RE.test(nameText)) return true;
  if (nameText) return false;
  return cells.some((c) => TOTAL_RE.test(cleanText(c) || ''));
}

/**
 * 把一列表格資料依對應轉成「可編輯的原始值」。
 * @returns {Record<string, string>} 只含有對應的欄位
 */
function rowValues(cells, mapping) {
  const values = {};
  mapping.forEach((key, col) => {
    if (key) values[key] = cells[col] === null || cells[col] === undefined ? '' : String(cells[col]);
  });
  return values;
}

/**
 * 依目前的原始值重新計算一列的檢查結果（預覽中修改內容後也呼叫這個）。
 * @param {{ line: number, values: Record<string,string> }} base
 * @param {{ existingGuests: object[], tables: object[] }} ctx
 */
export function evaluateItem(base, { existingGuests, tables }) {
  const v = base.values;
  const has = (k) => Object.prototype.hasOwnProperty.call(v, k);
  const raw = {};
  for (const k of ['name', 'side', 'group', 'expectedCount', 'aliases', 'note']) if (has(k)) raw[k] = v[k];
  const draft = normalizeGuest(raw, null, { now: '' });
  const errors = validateGuest(draft);
  const tableName = has('table') ? parseTableName(v.table) : null;
  if (tableName && tableName.length > TABLE_NAME_MAX) errors.table = `桌名最多 ${TABLE_NAME_MAX} 個字`;

  const warnings = [];
  const infos = []; // 只是告知、不需要確認的事（不影響狀態）
  const nk = nameKey(draft.name);
  const matches = nk ? existingGuests.filter((g) => nameKey(g.name) === nk) : [];
  const tableById = new Map(tables.map((t) => [t.id, t]));

  let matchId = null;
  let changes = [];
  if (matches.length === 1) {
    const ex = matches[0];
    matchId = ex.id;
    changes = diffGuest(ex, draft, raw, tableName, has('table'), tableById);
  } else if (matches.length > 1) {
    warnings.push(`名單中已有 ${matches.length} 位同名賓客，無法判斷要更新哪一位`);
  }
  if (tableName && !tables.some((t) => nameKey(t.name) === nameKey(tableName))) {
    infos.push(`${tableLabel(tableName)}尚未建立，匯入時會自動新增`);
  }
  // baseWarnings／baseInfos：這一列本身的訊息；finalizeItems 再加上跨列的訊息（可重複呼叫，不會累加）
  return { ...base, draft, tableName, errors, baseWarnings: warnings, baseInfos: infos, warnings, infos, matchId, matchCount: matches.length, changes };
}

/** 與既有賓客比較：只列出檔案中「有填」且「不同」的欄位（空白不會清掉既有資料）。 */
function diffGuest(ex, draft, raw, tableName, tableMapped, tableById) {
  const out = [];
  for (const key of ['side', 'group', 'expectedCount', 'note']) {
    if (!(key in raw) || draft[key] === null) continue;
    if (draft[key] !== ex[key]) out.push({ key, label: FIELD_LABEL[key], from: ex[key], to: draft[key] });
  }
  if ('aliases' in raw && draft.aliases.length) {
    const merged = [...ex.aliases];
    for (const a of draft.aliases) if (!merged.some((m) => nameKey(m) === nameKey(a))) merged.push(a);
    if (merged.length !== ex.aliases.length) out.push({ key: 'aliases', label: FIELD_LABEL.aliases, from: ex.aliases.join('、') || null, to: merged.join('、'), value: merged });
  }
  if (tableMapped && tableName) {
    const cur = ex.tableId ? tableById.get(ex.tableId)?.name ?? null : null;
    if (nameKey(cur) !== nameKey(tableName)) out.push({ key: 'table', label: FIELD_LABEL.table, from: cur ? tableLabel(cur) : null, to: tableLabel(tableName), value: tableName });
  }
  return out;
}

/**
 * 決定每列的預設處理方式，並標示檔案內的同名列。
 * action：create 新增｜update 更新既有｜skip 略過｜error 有錯誤不匯入
 * 使用者選過的（userAction）優先，但有錯誤時一律不匯入。
 */
export function finalizeItems(items) {
  // 檔案內同名：只算會匯入的列（使用者已略過或有錯誤的列不算）
  const byKey = new Map();
  for (const it of items) {
    const k = nameKey(it.draft.name);
    if (!k || it.userAction === 'skip' || Object.keys(it.errors).length) continue;
    byKey.set(k, (byKey.get(k) || 0) + 1);
  }
  return items.map((it) => {
    const dupInFile = (byKey.get(nameKey(it.draft.name)) || 0) > 1;
    const hasError = Object.keys(it.errors).length > 0;
    let defaultAction;
    if (hasError) defaultAction = 'error';
    else if (it.matchId) defaultAction = it.changes.length ? 'update' : 'skip';
    else defaultAction = 'create';
    const allowed = hasError ? ['error'] : it.matchId ? ['update', 'skip', 'create'] : ['create', 'skip'];
    const action = it.userAction && allowed.includes(it.userAction) ? it.userAction : defaultAction;
    const warnings = [...it.baseWarnings];
    const infos = [...it.baseInfos];
    if (dupInFile) warnings.push('檔案中有同名的列（同名同姓請在備註區分，重複的請略過）');
    // 已有此人且沒有變動：自動略過，只是告知；有變動：請確認要更新的內容
    if (it.matchId && !it.changes.length) infos.unshift('名單中已有此人，資料沒有變動');
    else if (it.matchId) warnings.push('名單中已有此人');
    const status = hasError ? 'error' : warnings.length ? 'warn' : 'ok';
    return { ...it, dupInFile, warnings, infos, allowed, action, status };
  });
}

/**
 * 逐列檢查整份表格。
 * @param {string[][]} rows
 * @param {{ headerIndex: number, mapping: string[], firstLine?: number, existingGuests: object[], tables: object[] }} opts
 *   firstLine：rows[0] 在 Excel 中的列號（預設 1），用來顯示「第幾列」
 */
export function analyzeRows(rows, { headerIndex, mapping, firstLine = 1, existingGuests = [], tables = [] }) {
  const skipped = { blank: 0, header: 0, total: 0 };
  const items = [];
  for (let i = headerIndex + 1; i < rows.length; i++) {
    const cells = rows[i] || [];
    const values = rowValues(cells, mapping);
    const mappedCells = Object.values(values);
    if (mappedCells.every((c) => !cleanText(c))) { skipped.blank++; continue; }
    if (NAME_HEADER_KEYS.has(nameKey(values.name))) { skipped.header++; continue; }
    if (isTotalRow(cells, values.name)) { skipped.total++; continue; }
    items.push(evaluateItem({ line: firstLine + i, values, userAction: null }, { existingGuests, tables }));
  }
  return { items: finalizeItems(items), skipped };
}

/** 預覽統計：各處理方式的筆數。 */
export function countActions(items) {
  const c = { create: 0, update: 0, skip: 0, error: 0, warn: 0 };
  for (const it of items) {
    c[it.action]++;
    if (it.status === 'warn' && it.action !== 'skip') c.warn++;
  }
  return c;
}

/**
 * 產生寫入計畫，交給 data-service.importGuests。
 * creates：新賓客原始值＋桌名；updates：只含有變動的欄位。
 */
export function buildImportPlan(items) {
  const creates = [];
  const updates = [];
  for (const it of items) {
    if (it.action === 'create') {
      const { draft } = it;
      creates.push({
        raw: { name: draft.name, side: draft.side, group: draft.group, expectedCount: draft.expectedCount, aliases: draft.aliases, note: draft.note },
        tableName: it.tableName,
      });
    } else if (it.action === 'update') {
      const patch = {};
      let tableName;
      for (const ch of it.changes) {
        if (ch.key === 'table') tableName = ch.value;
        else if (ch.key === 'aliases') patch.aliases = ch.value;
        else patch[ch.key] = ch.to;
      }
      updates.push({ id: it.matchId, patch, tableName });
    }
  }
  return { creates, updates };
}

/** 範本內容（標題＋範例列）。 */
export function templateRows() {
  return [
    ['姓名', '所屬方', '關係', '預計人數', '桌號', '別名', '備註'],
    ['王小明', '男方', '同事', 2, 8, '小明、阿明', '素食'],
    ['李美華', '女方', '親戚', 3, '主桌', '美華阿姨', ''],
  ];
}
