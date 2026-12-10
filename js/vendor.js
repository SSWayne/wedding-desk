/**
 * 第三方依賴集中檢查。依賴檔案位於 /vendor（由 npm run vendor 從 node_modules 複製），
 * 在 index.html 以 <script> 載入成全域變數。
 * 後續階段會加入：QR code 產生器。
 */

export const DEPENDENCIES = Object.freeze([
  { key: 'lucide', name: 'Lucide Icons', global: 'lucide', file: 'vendor/lucide.min.js', affects: '介面圖示（不影響功能）' },
  { key: 'xlsx', name: 'SheetJS', global: 'XLSX', file: 'vendor/xlsx.full.min.js', affects: 'Excel 匯入匯出（CSV 與貼上仍可使用）' },
]);

export function hasXLSX() {
  return typeof window.XLSX !== 'undefined';
}

export function dependencyStatus() {
  return DEPENDENCIES.map((d) => ({ ...d, loaded: typeof window[d.global] !== 'undefined' }));
}

/** 將 <i data-lucide="..."> 轉為 SVG。Lucide 未載入時保持空白，不影響操作。 */
export function refreshIcons() {
  if (typeof window.lucide === 'undefined') return;
  window.lucide.createIcons({ attrs: { 'stroke-width': 1.75 } });
}
