/**
 * 收禮台的「報到＋收禮」表單（新增與修改紀錄）。由 desk.js 呼叫：
 * html() 產生表單，事件由 desk.js 轉給 onInput／onClick／onSubmit。
 *
 * - 種類：報到＋收禮／只報到（沒包，不佔紅包號）／只收禮（人沒到，實到 0）。
 * - 金額快速鍵＋自訂；輸入時大字複誦（3,600 元・三千六百元）與金額提醒，2 萬以上登記前再確認一次。
 * - 紅包編號預設自動（寫入時在 transaction 內決定），也可以自己填。
 * - 這位賓客已有紀錄時顯示提醒，再登記一筆要確認（一人多包、家人分開到）。
 */
import { createRecord, updateRecord, deleteRecord } from './data-service.js';
import { normalizeRecord, validateRecord, parseAmount, parseCount } from './model.js';
import { AMOUNT_PRESETS, HEADCOUNT_MAX, NAME_MAX, NOTE_MAX } from './constants.js';
import { chineseAmount, amountWarnings, needsAmountConfirm, priorSummary, defaultHeadcount, previewEnvelope, recordKind } from './receive.js';
import { loadSettings, isDeviceReady, currentActor } from './settings.js';
import { icon, toast, confirmDialog, moneyHtml } from './ui.js';
import { escapeHtml, fmtNumber, fmtMoney, fmtDateTime } from './utils.js';

const KINDS = [
  { key: 'both', label: '報到＋收禮' },
  { key: 'checkin', label: '只報到（沒包）' },
  { key: 'gift', label: '只收禮（人沒到）' },
];

function kindOf(r) {
  if (r.amount === null) return 'checkin';
  return r.headcount === 0 ? 'gift' : 'both';
}

function timeOf(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** 一筆紀錄的簡短說明（不含金額；金額另外用 moneyHtml）。 */
export function recordMetaText(r) {
  return [
    r.envelopeNo,
    r.headcount === null ? null : `${r.headcount} 人`,
    r.deliveredBy ? `${r.deliveredBy} 代包` : null,
    timeOf(r.receivedAt),
    [r.deviceCode ? `${r.deviceCode} 機` : null, r.operator].filter(Boolean).join('・'),
  ].filter(Boolean).join('・');
}

/**
 * @param {{ onSaved: (record: object, mode: 'create'|'edit') => void, onDeleted: (id: string) => void, rerender: () => void }} opts
 */
export function createReceive({ onSaved, onDeleted, rerender, envelopeHigh = () => ({}) }) {
  /** 目前表單；null＝還沒開（選到賓客時才開） */
  let f = null;
  let saving = false;

  function open(guest, prior, record = null) {
    if (record) {
      f = {
        guestId: guest.id, mode: 'edit', recordId: record.id, kind: kindOf(record),
        amount: record.amount === null ? '' : String(record.amount),
        headcount: record.headcount === null ? '' : String(record.headcount),
        // 沒有編號的紀錄（原本只報到）在原登記機器上補金額時自動編號；別台登記的只能自己填
        envelopeManual: Boolean(record.envelopeNo) || record.deviceCode !== loadSettings().device.code,
        envelopeNo: record.envelopeNo || '',
        deliveredBy: record.deliveredBy || '', note: record.note || '',
        more: Boolean(record.deliveredBy || record.note), errors: {},
        original: record,
      };
    } else {
      const count = defaultHeadcount(guest, prior || priorSummary([]));
      f = {
        // 預計的人都已經到了：多半是同一家再補一包 → 預設「只收禮」
        guestId: guest.id, mode: 'create', recordId: null, kind: count === 0 ? 'gift' : 'both', amount: '',
        headcount: String(count), envelopeManual: false, envelopeNo: '',
        deliveredBy: '', note: '', more: false, errors: {},
      };
    }
  }

  /** 選到另一位賓客時重開；同一位賓客保留已輸入的內容。 */
  function ensureFor(guest, prior) {
    if (!f || f.guestId !== guest.id) open(guest, prior);
  }

  function close() { f = null; }

  /** 有沒有輸入到一半的內容（離開頁面要確認）。 */
  function dirty() {
    if (!f) return false;
    if (f.mode === 'edit') return true;
    return Boolean(f.amount || f.deliveredBy || f.note || f.envelopeNo);
  }

  /* ---------- 畫面 ---------- */

  function echoHtml() {
    if (f.kind === 'checkin') return '<p class="small muted">只報到不收禮金，不會佔用紅包編號。</p>';
    const amt = parseAmount(f.amount);
    if (typeof amt !== 'number' || !Number.isInteger(amt) || amt <= 0) {
      return f.amount ? '<p class="amount-echo-hint text-danger">金額要是正整數</p>' : '<p class="amount-echo-hint muted">按快速鍵或輸入金額</p>';
    }
    const warn = amountWarnings(amt);
    // 複誦是經手人自己核對用：輸入中一律顯示（隱藏金額模式只遮已登記的金額）
    return `<p class="amount-echo-num">${escapeHtml(fmtMoney(amt))}</p>
      <p class="amount-echo-words">${escapeHtml(chineseAmount(amt))}</p>
      ${warn.map((w) => `<p class="amount-warn">${icon('triangle-alert')}${escapeHtml(w)}</p>`).join('')}`;
  }

  function envelopeHtml(allRecords) {
    if (f.kind === 'checkin') return '<span class="muted small">只報到不編號</span>';
    if (f.envelopeManual) {
      return `<input id="r-envelope" class="envelope-input" value="${escapeHtml(f.envelopeNo)}" autocomplete="off" placeholder="例如 ${escapeHtml(loadSettings().device.code || 'A')}-015"
        aria-label="紅包編號"${f.errors.envelopeNo ? ' aria-invalid="true" aria-describedby="err-r-envelope"' : ''}>
        ${f.mode === 'create' ? '<button type="button" class="btn btn-sm btn-ghost" data-action="envelope-auto">改回自動</button>' : ''}`;
    }
    const next = previewEnvelope(allRecords, loadSettings().device.code, envelopeHigh());
    return `<span class="envelope-tag">${escapeHtml(next || '—')}</span><span class="small muted">自動</span>
      <button type="button" class="btn btn-sm btn-ghost" data-action="envelope-manual">自己填</button>`;
  }

  function errHtml(k, id) {
    return f.errors[k] ? `<span class="field-error" id="${id}">${escapeHtml(f.errors[k])}</span>` : '';
  }

  function priorHtml(prior) {
    if (!prior.count) return '';
    const others = prior.records.filter((r) => r.id !== f.recordId);
    if (!others.length && f.mode === 'edit') return '';
    return `
      <div class="callout callout-warning prior-box">${icon('triangle-alert')}
        <div class="grow">
          <strong>這位賓客已經登記過 ${prior.count} 次</strong>（已到 ${fmtNumber(prior.headcount)} 人、${fmtNumber(prior.envelopes)} 包）
          ${f.mode === 'create' ? '<div class="small">一人多包、家人分開到才需要再登記一筆；登記錯了請按「修改」。</div>' : ''}
          <ul class="prior-list">${prior.records.map((r) => `
            <li class="${r.id === f.recordId ? 'is-editing' : ''}">
              <span class="prior-main">${r.amount === null ? '<span class="badge badge-neutral">只報到</span>' : moneyHtml(r.amount)}
                <span class="small muted">${escapeHtml(recordMetaText(r))}</span></span>
              ${r.id === f.recordId ? '<span class="badge badge-wine">修改中</span>' : `
              <span class="prior-actions">
                <button type="button" class="btn btn-sm btn-ghost" data-record-edit="${escapeHtml(r.id)}">修改</button>
                <button type="button" class="btn btn-sm btn-ghost text-danger" data-record-delete="${escapeHtml(r.id)}" aria-label="刪除這筆紀錄">${icon('trash-2')}</button>
              </span>`}
            </li>`).join('')}</ul>
        </div>
      </div>`;
  }

  /**
   * @param {object} guest
   * @param {object[]} guestRecords 這位賓客的紀錄
   * @param {object[]} allRecords 全部紀錄（預覽紅包編號）
   */
  function html(guest, guestRecords, allRecords) {
    const prior = priorSummary(guestRecords);
    if (!isDeviceReady()) {
      return `${priorHtml(prior)}<div class="callout callout-warning">${icon('triangle-alert')}<div>這台機器還沒設定<strong>裝置代號</strong>，設定後才能登記收禮。<a href="#/settings">前往設定</a></div></div>`;
    }
    ensureFor(guest, prior);
    const e = f.errors;
    const showAmount = f.kind !== 'checkin';
    const showCount = f.kind !== 'gift';
    const amt = parseAmount(f.amount);
    const label = f.mode === 'edit' ? '儲存修改'
      : f.kind === 'checkin' ? '登記報到'
        : `登記${typeof amt === 'number' && amt > 0 ? ` ${fmtMoney(amt)}` : ''}`;
    return `
      ${priorHtml(prior)}
      <form id="receiveForm" class="receive-form${f.mode === 'edit' ? ' is-edit' : ''}" novalidate aria-labelledby="receiveTitle">
        <div class="receive-head">
          <h3 class="mini-title" id="receiveTitle">${f.mode === 'edit' ? `修改紀錄${f.original?.envelopeNo ? `（${escapeHtml(f.original.envelopeNo)}）` : ''}` : '報到＋收禮'}</h3>
          <div class="segmented wrap" role="group" aria-label="登記種類">
            ${KINDS.map((k) => `<button type="button" data-kind="${k.key}" class="${f.kind === k.key ? 'active' : ''}" aria-pressed="${f.kind === k.key}">${k.label}</button>`).join('')}
          </div>
        </div>
        ${showAmount ? `
        <div class="field${e.amount ? ' has-error' : ''}">
          <label class="field-label" for="r-amount">禮金金額<span class="req">*</span></label>
          <div class="amount-row">
            <input id="r-amount" class="amount-input" inputmode="numeric" autocomplete="off" enterkeyhint="done" value="${escapeHtml(f.amount)}"
              placeholder="0"${e.amount ? ' aria-invalid="true" aria-describedby="err-r-amount"' : ' aria-describedby="amountEcho"'}>
            <span class="amount-unit">元</span>
          </div>
          ${errHtml('amount', 'err-r-amount')}
          <div class="amount-presets" role="group" aria-label="金額快速鍵">
            ${AMOUNT_PRESETS.map((a) => `<button type="button" class="chip${String(a) === f.amount ? ' active' : ''}" data-amount="${a}" aria-pressed="${String(a) === f.amount}">${fmtNumber(a)}</button>`).join('')}
          </div>
        </div>
        <div class="amount-echo" id="amountEcho" aria-live="polite">${echoHtml()}</div>` : ''}
        <div class="receive-grid">
          ${showCount ? `
          <div class="field${e.headcount ? ' has-error' : ''}">
            <label class="field-label" for="r-headcount">實到人數</label>
            <div class="stepper">
              <button type="button" class="btn btn-secondary" data-step="-1" aria-label="少一位">${icon('minus')}</button>
              <input id="r-headcount" inputmode="numeric" value="${escapeHtml(f.headcount)}" autocomplete="off"${e.headcount ? ' aria-invalid="true" aria-describedby="err-r-headcount"' : ''}>
              <button type="button" class="btn btn-secondary" data-step="1" aria-label="多一位">${icon('plus')}</button>
            </div>
            ${errHtml('headcount', 'err-r-headcount')}
          </div>` : `<div class="field"><span class="field-label">實到人數</span><p class="small muted">0 位（人沒到，託人帶來）</p></div>`}
          <div class="field${e.envelopeNo ? ' has-error' : ''}">
            <span class="field-label">紅包編號</span>
            <div class="envelope-preview" id="envelopeBox">${envelopeHtml(allRecords)}</div>
            ${errHtml('envelopeNo', 'err-r-envelope')}
          </div>
        </div>
        ${f.more || f.kind === 'gift' ? `
        <div class="receive-grid">
          <div class="field${e.deliveredBy ? ' has-error' : ''}">
            <label class="field-label" for="r-delivered">代包人<span class="unit-hint">（誰幫忙帶來的）</span></label>
            <input id="r-delivered" maxlength="${NAME_MAX}" value="${escapeHtml(f.deliveredBy)}" autocomplete="off" placeholder="例如：王媽媽">
            ${errHtml('deliveredBy', 'err-r-delivered')}
          </div>
          <div class="field${e.note ? ' has-error' : ''}">
            <label class="field-label" for="r-note">備註</label>
            <input id="r-note" maxlength="${NOTE_MAX}" value="${escapeHtml(f.note)}" autocomplete="off" placeholder="例如：一包是爸媽的">
            ${errHtml('note', 'err-r-note')}
          </div>
        </div>` : '<button type="button" class="btn btn-sm btn-ghost more-btn" data-action="receive-more">代包人、備註…</button>'}
        <div class="form-actions-bar">
          ${f.mode === 'edit' ? '<button type="button" class="btn btn-secondary" data-action="receive-cancel-edit">取消修改</button>' : ''}
          <button type="submit" class="btn btn-primary btn-lg" ${saving ? 'disabled' : ''}>${icon('check')}<span class="btn-label">${escapeHtml(label)}</span></button>
        </div>
        <p class="small muted receive-foot">經手人：${escapeHtml(loadSettings().device.operator || '未填')}（${escapeHtml(loadSettings().device.code)} 機）・時間自動記錄・每次修改都會留下異動紀錄</p>
      </form>`;
  }

  /* ---------- 讀取／更新局部 ---------- */

  /** 把畫面上的值存回 f（重繪前呼叫，輸入到一半不會被洗掉）。 */
  function read(root) {
    const form = root.querySelector('#receiveForm');
    if (!form || !f) return;
    const v = (id) => form.querySelector(id)?.value;
    if (form.querySelector('#r-amount')) f.amount = v('#r-amount');
    if (form.querySelector('#r-headcount')) f.headcount = v('#r-headcount');
    if (form.querySelector('#r-envelope')) f.envelopeNo = v('#r-envelope');
    if (form.querySelector('#r-delivered')) f.deliveredBy = v('#r-delivered');
    if (form.querySelector('#r-note')) f.note = v('#r-note');
  }

  /** 只更新複誦、快速鍵與按鈕文字，不重繪輸入框（打字不會跳焦點）。 */
  function refreshEcho(root) {
    const echo = root.querySelector('#amountEcho');
    if (echo) echo.innerHTML = echoHtml();
    for (const b of root.querySelectorAll('[data-amount]')) {
      const on = b.dataset.amount === f.amount;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    }
    const amt = parseAmount(f.amount);
    const btnLabel = root.querySelector('#receiveForm button[type="submit"] .btn-label');
    if (btnLabel && f.mode === 'create' && f.kind !== 'checkin') {
      btnLabel.textContent = `登記${typeof amt === 'number' && amt > 0 ? ` ${fmtMoney(amt)}` : ''}`;
    }
    window.lucide?.createIcons({ attrs: { 'stroke-width': 1.75 } });
  }

  /* ---------- 事件 ---------- */

  function onInput(e, root) {
    if (!f || !e.target.closest('#receiveForm')) return false;
    read(root);
    if (e.target.id === 'r-amount') {
      if (f.errors.amount) { delete f.errors.amount; e.target.removeAttribute('aria-invalid'); e.target.closest('.field').classList.remove('has-error'); }
      refreshEcho(root);
    }
    return true;
  }

  /** @returns {Promise<boolean>} 是否已處理 */
  async function onClick(e, root, data) {
    if (!f && !e.target.closest('[data-record-edit],[data-record-delete]')) return false;
    const t = e.target;
    const amountBtn = t.closest('[data-amount]');
    if (amountBtn) {
      read(root);
      f.amount = amountBtn.dataset.amount;
      delete f.errors.amount;
      const input = root.querySelector('#r-amount');
      input.value = f.amount;
      input.removeAttribute('aria-invalid');
      input.closest('.field').classList.remove('has-error');
      refreshEcho(root);
      // 按完快速鍵直接按 Enter 就能登記
      root.querySelector('#receiveForm button[type="submit"]').focus();
      return true;
    }
    const kindBtn = t.closest('[data-kind]');
    if (kindBtn) {
      read(root);
      f.kind = kindBtn.dataset.kind;
      f.errors = {};
      // 從「只收禮（0 人）」切回有人到的種類：人數改為 1
      if (f.kind !== 'gift' && (parseCount(f.headcount) === 0 || f.headcount === '')) f.headcount = '1';
      rerender();
      return true;
    }
    const step = t.closest('[data-step]');
    if (step) {
      read(root);
      const n = parseCount(f.headcount);
      const next = Math.min(HEADCOUNT_MAX, Math.max(0, (typeof n === 'number' ? n : 0) + Number(step.dataset.step)));
      f.headcount = String(next);
      root.querySelector('#r-headcount').value = f.headcount;
      return true;
    }
    const act = t.closest('[data-action]')?.dataset.action;
    if (act === 'envelope-manual' || act === 'envelope-auto') {
      read(root);
      f.envelopeManual = act === 'envelope-manual';
      if (f.envelopeManual && !f.envelopeNo) f.envelopeNo = previewEnvelope(data.allRecords, loadSettings().device.code, envelopeHigh()) || '';
      delete f.errors.envelopeNo;
      rerender();
      if (f.envelopeManual) root.querySelector('#r-envelope')?.select();
      return true;
    }
    if (act === 'receive-more') {
      read(root);
      f.more = true;
      rerender();
      root.querySelector('#r-delivered')?.focus();
      return true;
    }
    if (act === 'receive-cancel-edit') {
      const guest = data.guest;
      open(guest, priorSummary(data.guestRecords));
      rerender();
      return true;
    }
    const editBtn = t.closest('[data-record-edit]');
    if (editBtn) {
      const r = data.guestRecords.find((x) => x.id === editBtn.dataset.recordEdit);
      if (!r) return true;
      if (dirty() && f.mode === 'create' && !(await confirmDialog({ title: '放棄輸入到一半的登記？', message: '改為修改舊紀錄，剛剛輸入的金額會清掉。', confirmText: '放棄並修改舊紀錄', danger: true }))) return true;
      open(data.guest, null, r);
      rerender();
      root.querySelector('#receiveForm')?.scrollIntoView({ block: 'nearest' });
      return true;
    }
    const delBtn = t.closest('[data-record-delete]');
    if (delBtn) {
      const r = data.guestRecords.find((x) => x.id === delBtn.dataset.recordDelete);
      if (r) await remove(r, data.guest);
      return true;
    }
    return false;
  }

  async function remove(r, guest) {
    const ok = await confirmDialog({
      title: '刪除這筆紀錄？',
      message: `${guest.name}：${r.amount === null ? '只報到' : (loadSettings().ui.hideAmounts ? '（金額已隱藏）' : fmtMoney(r.amount))}${r.envelopeNo ? `，紅包 ${r.envelopeNo}` : ''}。刪除會留下異動紀錄；紅包編號不會被重新使用。`,
      confirmText: '刪除', danger: true,
    });
    if (!ok) return;
    try {
      await deleteRecord(r.id);
      if (f?.recordId === r.id) open(guest, null);
      toast('已刪除這筆紀錄', 'success');
      onDeleted(r.id);
    } catch (err) { toast(err.message, 'error'); }
  }

  /** 組出要寫入的資料；回傳 { raw, errors }。 */
  function build() {
    const raw = { guestId: f.guestId, deliveredBy: f.deliveredBy, note: f.note };
    raw.amount = f.kind === 'checkin' ? null : f.amount;
    raw.headcount = f.kind === 'gift' ? 0 : f.headcount;
    if (f.kind === 'checkin') {
      if (f.mode === 'create') raw.envelopeNo = null;
    } else if (f.envelopeManual) {
      raw.envelopeNo = f.envelopeNo;
    }
    const actor = currentActor();
    const preview = normalizeRecord({ ...raw }, f.mode === 'edit' ? f.original : null, { actor });
    const errors = validateRecord(preview);
    delete errors.guestId;
    if (f.kind !== 'checkin' && preview.amount === null) errors.amount = '請輸入金額，或按上面的快速鍵';
    if (f.kind === 'checkin' && preview.headcount === 0) errors.headcount = '只報到時人數至少 1 位';
    if (f.kind === 'both' && preview.headcount === 0) errors.headcount = '人沒到請選「只收禮（人沒到）」';
    return { raw, errors, preview };
  }

  async function onSubmit(e, root, data) {
    if (e.target.id !== 'receiveForm' || !f) return false;
    e.preventDefault();
    if (saving) return true;
    read(root);
    const { raw, errors, preview } = build();
    f.errors = errors;
    if (Object.keys(errors).length) {
      rerender();
      root.querySelector('#receiveForm [aria-invalid="true"]')?.focus();
      return true;
    }
    if (needsAmountConfirm(preview.amount) && !(await confirmDialog({
      title: `確認金額 ${fmtMoney(preview.amount)}？`,
      message: `${chineseAmount(preview.amount)}。金額較大，請確認沒有多打一個 0。`,
      confirmText: '金額正確', cancelText: '回去修改',
    }))) { root.querySelector('#r-amount')?.focus(); return true; }
    if (f.mode === 'create' && data.guestRecords.length) {
      const last = priorSummary(data.guestRecords).last;
      const ok = await confirmDialog({
        title: `${data.guest.name} 已經登記過，再登記一筆？`,
        message: `上一筆：${last.amount === null ? '只報到' : (loadSettings().ui.hideAmounts ? '金額已隱藏' : fmtMoney(last.amount))}・${recordMetaText(last)}。一人多包或家人分開到才需要再登記；登記錯了請取消後按「修改」。`,
        confirmText: '再登記一筆',
      });
      if (!ok) return true;
    }
    saving = true;
    try {
      const mode = f.mode;
      const rec = mode === 'edit' ? await updateRecord(f.recordId, raw) : await createRecord(raw);
      saving = false;
      f = null;
      onSaved(rec, mode);
    } catch (err) {
      saving = false;
      if (err.errors) {
        f.errors = err.errors;
        if (err.errors.envelopeNo && !f.envelopeManual) f.envelopeManual = true;
        rerender();
        root.querySelector('#receiveForm [aria-invalid="true"]')?.focus();
      }
      toast(err.message, 'error');
    }
    return true;
  }

  return { html, read, open, close, dirty, onInput, onClick, onSubmit, isEditing: () => f?.mode === 'edit' };
}

/** 收禮台待命時顯示的「本機最近登記」。 */
export function recentHtml(records, guestById, deviceId, limit = 8) {
  const mine = records.filter((r) => r.deviceId === deviceId).sort((a, b) => (a.receivedAt < b.receivedAt ? 1 : -1));
  if (!mine.length) return '';
  const total = mine.reduce((s, r) => s + (r.amount || 0), 0);
  const envelopes = mine.filter((r) => r.amount !== null).length;
  const people = mine.reduce((s, r) => s + (r.headcount || 0), 0);
  return `
    <div class="recent-box">
      <div class="recent-sum">本機已登記 <strong>${fmtNumber(envelopes)}</strong> 包・${moneyHtml(total)}・報到 <strong>${fmtNumber(people)}</strong> 人</div>
      <h3 class="mini-title">最近登記</h3>
      <ul class="recent-list">${mine.slice(0, limit).map((r) => {
        const g = guestById.get(r.guestId);
        return `<li><button type="button" class="recent-item" data-recent="${escapeHtml(r.id)}" data-guest-of="${escapeHtml(r.guestId)}">
          <span class="recent-time">${escapeHtml(timeOf(r.receivedAt))}</span>
          <span class="recent-name">${escapeHtml(g?.name || '（賓客已刪除）')}</span>
          <span class="recent-env">${escapeHtml(r.envelopeNo || recordKind(r))}</span>
          <span class="recent-amt">${r.amount === null ? '' : moneyHtml(r.amount)}</span>
        </button></li>`;
      }).join('')}</ul>
    </div>`;
}

/** 剛登記完的提示（請經手人把編號寫在紅包袋上）。 */
export function savedBannerHtml(rec, guest, tableText, mode) {
  return `
    <div class="saved-banner" role="status">
      ${icon('circle-check')}
      <div class="grow">
        <div><strong>${escapeHtml(guest?.name || '')}</strong> ${mode === 'edit' ? '已更新' : '已登記'}・${escapeHtml(tableText)}
          ${rec.amount === null ? '・只報到' : `・${moneyHtml(rec.amount)}`}${rec.headcount ? `・${rec.headcount} 人` : ''}</div>
        ${rec.envelopeNo ? `<div class="saved-env">請在紅包袋寫上 <span class="envelope-tag big">${escapeHtml(rec.envelopeNo)}</span></div>` : ''}
        <div class="small muted">${escapeHtml(fmtDateTime(rec.receivedAt))}</div>
      </div>
      <button type="button" class="btn btn-sm btn-secondary" data-action="saved-edit" data-record="${escapeHtml(rec.id)}" data-guest-of="${escapeHtml(rec.guestId)}">修改</button>
      <button type="button" class="icon-btn" data-action="saved-close" aria-label="關閉提示">${icon('x')}</button>
    </div>`;
}
