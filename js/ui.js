/**
 * 共用介面元件：圖示、提示訊息、對話框、空狀態、徽章、統計卡片、金額顯示。
 * 只產生 HTML 字串或操作共用節點，不含業務邏輯。
 */
import { escapeHtml, fmtMoney } from './utils.js';
import { loadSettings } from './settings.js';

export function icon(name, extraClass = '') {
  return `<i data-lucide="${name}" class="icon ${extraClass}" aria-hidden="true"></i>`;
}

/** 用來在重繪後找回「同一個」控制項的屬性（依優先順序）。 */
const FOCUS_KEYS = ['data-action', 'data-tab', 'data-scope', 'data-code', 'data-filter', 'data-row',
  'data-select', 'data-select-all', 'data-map', 'data-edit', 'data-key', 'data-action-for', 'data-toggle-edit',
  'data-guest', 'data-suggest', 'data-table', 'data-identity', 'data-choice', 'data-bulk-identity', 'data-kind', 'data-side'];

function focusSelector(el) {
  if (!el || el === document.body) return null;
  if (el.id) return `#${CSS.escape(el.id)}`;
  const parts = [];
  for (const k of FOCUS_KEYS) if (el.hasAttribute(k)) parts.push(`[${k}="${CSS.escape(el.getAttribute(k))}"]`);
  if (el.dataset.id) parts.push(`[data-id="${CSS.escape(el.dataset.id)}"]`);
  if (!parts.length && el.name) {
    parts.push(`[name="${CSS.escape(el.name)}"]`);
    if (el.type === 'radio') parts.push(`[value="${CSS.escape(el.value)}"]`);
  }
  return parts.length ? `${el.tagName.toLowerCase()}${parts.join('')}` : null;
}

/**
 * 執行會以 innerHTML 重繪的動作，完成後把鍵盤焦點還給「同一個」控制項。
 */
export async function withFocus(fn) {
  const active = document.activeElement;
  const sel = focusSelector(active);
  // 文字輸入框：一併保留游標位置（重繪時邊打字也不會跳到開頭）
  let caret = null;
  try {
    if (active && typeof active.selectionStart === 'number') caret = [active.selectionStart, active.selectionEnd];
  } catch { /* 部分 input 類型不支援 selection */ }
  await fn();
  if (!sel) return;
  const target = document.querySelector(sel);
  if (target && target !== document.activeElement && !target.disabled) {
    target.focus({ preventScroll: true });
    if (caret) { try { target.setSelectionRange(caret[0], caret[1]); } catch { /* 忽略 */ } }
  }
}

let toastTimer;
/** @param {'info'|'success'|'warning'|'error'} type */
export function toast(message, type = 'info') {
  const el = document.getElementById('toast');
  if (!el) return;
  // 常駐的 live region：只切換顯示 class，不用 hidden，螢幕報讀器才會唸出新訊息
  el.className = `toast toast-${type} is-visible`;
  el.textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.classList.remove('is-visible'); }, 3200);
}

/**
 * 確認對話框（取代 window.confirm）。Esc 或點背景＝取消。
 * @param {{ title: string, message?: string, detailHtml?: string, confirmText?: string, cancelText?: string, danger?: boolean }} opts
 * @returns {Promise<boolean>}
 */
export function confirmDialog({ title, message = '', detailHtml = '', confirmText = '確定', cancelText = '取消', danger = false }) {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'dialog';
    dlg.setAttribute('aria-labelledby', 'dlgTitle');
    if (message || detailHtml) dlg.setAttribute('aria-describedby', 'dlgDesc');
    dlg.innerHTML = `
      <form method="dialog" class="dialog-inner">
        <div class="dialog-head">
          <span class="dialog-icon${danger ? ' danger' : ''}">${icon(danger ? 'triangle-alert' : 'circle-help')}</span>
          <div>
            <h2 id="dlgTitle">${escapeHtml(title)}</h2>
            <div id="dlgDesc">${message ? `<p>${escapeHtml(message)}</p>` : ''}${detailHtml ? `<div class="dialog-detail">${detailHtml}</div>` : ''}</div>
          </div>
        </div>
        <div class="dialog-actions">
          <button type="submit" value="cancel" class="btn btn-secondary">${escapeHtml(cancelText)}</button>
          <button type="submit" value="ok" class="btn ${danger ? 'btn-danger' : 'btn-primary'}">${escapeHtml(confirmText)}</button>
        </div>
      </form>`;
    document.body.appendChild(dlg);
    window.lucide?.createIcons({ attrs: { 'stroke-width': 1.75 } });

    let done = false;
    const opener = document.activeElement;
    const finish = (ok) => {
      if (done) return;
      done = true;
      if (dlg.open) dlg.close();
      dlg.remove();
      if (opener?.isConnected) opener.focus({ preventScroll: true });
      resolve(ok);
    };
    dlg.querySelector('form').addEventListener('submit', (e) => {
      e.preventDefault();
      finish(e.submitter?.value === 'ok');
    });
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); finish(false); });
    dlg.addEventListener('click', (e) => { if (e.target === dlg) finish(false); });
    dlg.addEventListener('close', () => finish(dlg.returnValue === 'ok'));
    dlg.showModal();
    dlg.querySelector('button[value="cancel"]').focus();
  });
}

export function emptyState({ iconName = 'inbox', title, text = '', actionHtml = '' }) {
  return `
    <div class="empty-state">
      <div class="empty-icon">${icon(iconName)}</div>
      <h3>${escapeHtml(title)}</h3>
      ${text ? `<p>${escapeHtml(text)}</p>` : ''}
      ${actionHtml ? `<div class="empty-actions">${actionHtml}</div>` : ''}
    </div>`;
}

/** 統計卡片。value 為已格式化（已跳脫）的 HTML；foot 為輔助說明（已跳脫）。 */
export function kpiCard({ id = '', label, value = '—', foot = '', iconName = '', accent = false }) {
  return `
    <div class="kpi${accent ? ' kpi-accent' : ''}"${id ? ` data-kpi="${id}"` : ''}>
      <div class="kpi-top">
        <span class="kpi-label">${escapeHtml(label)}</span>
        ${iconName ? `<span class="kpi-icon">${icon(iconName)}</span>` : ''}
      </div>
      <div class="kpi-value">${value}</div>
      <div class="kpi-foot">${foot}</div>
    </div>`;
}

/** 頁面內的區塊標題列。 */
export function sectionHead(title, sub = '', actionsHtml = '') {
  return `
    <div class="card-head">
      <div>
        <h2 class="card-title">${escapeHtml(title)}</h2>
        ${sub ? `<p class="card-sub">${escapeHtml(sub)}</p>` : ''}
      </div>
      ${actionsHtml ? `<div class="card-actions">${actionsHtml}</div>` : ''}
    </div>`;
}

/** 男方／女方徽章（顏色＋文字，不只靠顏色區分）。 */
export function sideBadge(side) {
  if (side === '男方') return '<span class="badge badge-groom">男方</span>';
  if (side === '女方') return '<span class="badge badge-bride">女方</span>';
  return '<span class="badge badge-muted">未設定</span>';
}

/**
 * 金額顯示。隱藏金額模式時顯示「＊＊＊＊」（螢幕報讀器唸「已隱藏」）。
 * 所有畫面上的禮金金額都要經過這裡。
 */
export function moneyHtml(value) {
  if (loadSettings().ui.hideAmounts && value !== null && value !== undefined) {
    return '<span class="money-hidden" aria-label="金額已隱藏">＊＊＊＊</span>';
  }
  return `<span class="num">${escapeHtml(fmtMoney(value))}</span>`;
}

/** 尚未提供的功能：明確標示，不假裝已完成。 */
export function pendingNotice(stage, what) {
  return `<div class="callout callout-gold">${icon('hammer')}<div><strong>尚未提供：</strong>${escapeHtml(what)}，預計在第 ${escapeHtml(stage)} 階段完成。</div></div>`;
}

export function optionList(values, selected = '', placeholder = null) {
  const opts = values.map((v) => {
    const value = typeof v === 'object' ? v.value : v;
    const label = typeof v === 'object' ? v.label : v;
    return `<option value="${escapeHtml(value)}"${String(value) === String(selected ?? '') ? ' selected' : ''}>${escapeHtml(label)}</option>`;
  }).join('');
  return placeholder !== null ? `<option value="">${escapeHtml(placeholder)}</option>${opts}` : opts;
}
