/**
 * Excel／CSV 讀寫（瀏覽器端，使用 SheetJS 的全域 XLSX）。檔案只在瀏覽器內處理，不會上傳。
 * 純邏輯（欄位對應、檢查）在 guest-import.js。
 */
import { hasXLSX } from './vendor.js';
import { parseDelimited } from './guest-import.js';

/** 讀取文字檔：先以 UTF-8 嚴格解碼，失敗改用 Big5（Excel 在繁中 Windows 另存 CSV 的預設編碼）。 */
export async function readTextFile(file) {
  const buf = await file.arrayBuffer();
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(buf), encoding: 'UTF-8' };
  } catch {
    return { text: new TextDecoder('big5').decode(buf), encoding: 'Big5' };
  }
}

/** 合併儲存格：把左上角的值填到整個合併範圍（例如桌號欄合併了好幾列）。 */
function fillMerges(ws) {
  for (const m of ws['!merges'] || []) {
    const src = ws[XLSX.utils.encode_cell(m.s)];
    if (!src) continue;
    for (let r = m.s.r; r <= m.e.r; r++) {
      for (let c = m.s.c; c <= m.e.c; c++) {
        if (r === m.s.r && c === m.s.c) continue;
        ws[XLSX.utils.encode_cell({ r, c })] = { ...src };
      }
    }
  }
}

function sheetToRows(ws) {
  fillMerges(ws);
  const range = ws['!ref'] ? XLSX.utils.decode_range(ws['!ref']) : { s: { r: 0 } };
  // raw:false：取「畫面上看到的文字」（例如 08 不會變成 8、日期維持原格式）
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: '', blankrows: true });
  return { rows: rows.map((r) => r.map((c) => String(c ?? ''))), firstLine: range.s.r + 1 };
}

/**
 * 讀取上傳的檔案，回傳所有工作表。
 * @returns {Promise<{ fileName: string, encoding?: string, sheets: { name: string, rows: string[][], firstLine: number }[] }>}
 */
export async function readSpreadsheet(file) {
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.csv') || lower.endsWith('.tsv') || lower.endsWith('.txt')) {
    const { text, encoding } = await readTextFile(file);
    return { fileName: file.name, encoding, sheets: [{ name: file.name, rows: parseDelimited(text), firstLine: 1 }] };
  }
  if (!hasXLSX()) throw new Error('Excel 元件（SheetJS）未載入，請改用 CSV 或直接貼上，或執行 npm install 後重新整理');
  const buf = await file.arrayBuffer();
  let wb;
  try {
    wb = XLSX.read(buf, { type: 'array', cellDates: false, dense: false });
  } catch {
    throw new Error('無法讀取這個檔案，請確認是 Excel（.xlsx／.xls）或 CSV 檔');
  }
  const sheets = wb.SheetNames
    .filter((name) => (wb.Sheets[name] && wb.Sheets[name]['!ref']))
    .map((name) => ({ name, ...sheetToRows(wb.Sheets[name]) }));
  if (!sheets.length) throw new Error('這個檔案裡沒有任何資料');
  return { fileName: file.name, sheets };
}

/**
 * 寫出 .xlsx。文字一律存成「文字」儲存格（不會被當成公式執行）。
 * @param {string} fileName
 * @param {{ name: string, rows: (string|number|null)[][], widths?: number[] }[]} sheets
 */
export function writeWorkbook(fileName, sheets) {
  if (!hasXLSX()) throw new Error('Excel 元件（SheetJS）未載入，請執行 npm install 後重新整理');
  const wb = XLSX.utils.book_new();
  for (const sh of sheets) {
    const ws = XLSX.utils.aoa_to_sheet(sh.rows.map((r) => r.map((v) => (v === null || v === undefined ? '' : v))));
    if (sh.widths) ws['!cols'] = sh.widths.map((wch) => ({ wch }));
    XLSX.utils.book_append_sheet(wb, ws, sh.name);
  }
  XLSX.writeFile(wb, fileName, { compression: true });
}

/** 開啟檔案選擇視窗，回傳選到的檔案（取消時為 null）。 */
export function pickFile(accept) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.addEventListener('change', () => resolve(input.files?.[0] || null), { once: true });
    input.addEventListener('cancel', () => resolve(null), { once: true });
    input.click();
  });
}

/** 觸發瀏覽器下載文字檔。 */
export function downloadText(filename, content, mime = 'application/json') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** 檔名用的時間戳記：20261210-1430 */
export function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}
