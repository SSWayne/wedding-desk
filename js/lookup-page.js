/**
 * 賓客自助查座位頁（lookup.html）：獨立的小頁面，只讀同一個網站的 seats.json。
 * 不碰 IndexedDB、不載入收禮系統的任何資料；不列名單、不做模糊搜尋、不顯示同桌賓客。
 */
import { parseSeatFile, lookupSeat } from './seat-lookup.js';
import { escapeHtml, fmtDate } from './utils.js';

const form = document.getElementById('lookupForm');
const input = document.getElementById('lookupName');
const result = document.getElementById('lookupResult');
const state = document.getElementById('lookupState');
const ASK_DESK = '請洽門口收禮台，我們會協助您。';

function showState(text) {
  state.textContent = text;
  state.hidden = false;
}

async function load() {
  try {
    const res = await fetch(`seats.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(String(res.status));
    return parseSeatFile(await res.json());
  } catch {
    return { file: null, error: 'missing' };
  }
}

function render(file) {
  if (file.title) document.getElementById('lookupTitle').textContent = file.title;
  document.title = `查詢座位｜${file.title || '婚宴'}`;
  const sub = [file.date ? fmtDate(file.date) : '', file.note].filter(Boolean).join('　');
  document.getElementById('lookupSub').textContent = sub || '歡迎蒞臨，輸入姓名即可查詢座位';
}

let busy = false;
async function onSubmit(e, file) {
  e.preventDefault();
  if (busy) return;
  const name = input.value.trim();
  if (!name) { input.focus(); return; }
  busy = true;
  form.querySelector('button').disabled = true;
  try {
    const tables = await lookupSeat(file, name);
    if (tables.length === 1) {
      result.innerHTML = `<p class="lookup-who">${escapeHtml(name)} 您好，您的座位在</p>
        <p class="lookup-table">${escapeHtml(tables[0])}</p>
        <p class="lookup-hint">祝您用餐愉快！</p>`;
      result.className = 'lookup-result is-found';
    } else if (tables.length > 1) {
      result.innerHTML = `<p class="lookup-who">找到 ${tables.length} 個座位</p>
        <p class="lookup-table is-multi">${tables.map(escapeHtml).join('、')}</p>
        <p class="lookup-hint">同名的賓客不只一位，若不確定是哪一桌，${ASK_DESK}</p>`;
      result.className = 'lookup-result is-found';
    } else {
      result.innerHTML = `<p class="lookup-who">查無「${escapeHtml(name)}」的座位</p>
        <p class="lookup-hint">請確認輸入的是完整姓名（例如：王小明）。<br>${ASK_DESK}</p>`;
      result.className = 'lookup-result is-missing';
    }
    result.hidden = false;
  } finally {
    busy = false;
    form.querySelector('button').disabled = false;
  }
}

async function main() {
  const { file, error } = await load();
  if (!file) {
    showState(error === 'version' ? `查詢頁需要更新。${ASK_DESK}` : `座位查詢尚未開放。${ASK_DESK}`);
  } else if (file.status === 'closed') {
    if (file.title) document.getElementById('lookupTitle').textContent = file.title;
    showState('婚宴已圓滿結束，座位查詢已關閉。感謝您的蒞臨！');
  } else {
    render(file);
    state.hidden = true;
    form.hidden = false;
    form.addEventListener('submit', (e) => onSubmit(e, file));
    input.addEventListener('input', () => { result.hidden = true; });
    input.focus();
  }
}

main();
