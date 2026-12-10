/**
 * 一鍵發布座位查詢檔：用使用者自己建立的 GitHub 存取權杖（鑰匙），透過 GitHub API
 * 把 seats.json 寫進專案的 public/seats.json；推送會觸發部署 workflow，1–2 分鐘後網站更新。
 *
 * - 送出的內容只有座位查詢檔（姓名雜湊 → 桌號，seat-lookup.js），不碰任何禮金或名單資料。
 * - 純函式模組（fetch 可注入），測試直接在 Node 執行；鑰匙的存放在 settings.js。
 */

export const API_BASE = 'https://api.github.com';
export const SEATS_PATH = 'public/seats.json';
export const TOKEN_HELP_URL = 'https://github.com/settings/personal-access-tokens/new';

const NAME_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,99})$/;

export class GitHubError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.name = 'GitHubError';
    this.status = status;
  }
}

/**
 * 從 GitHub Pages 網址推出專案：
 * https://帳號.github.io/專案/lookup.html → { owner: 帳號, repo: 專案 }；
 * https://帳號.github.io/lookup.html → { owner, repo: 帳號.github.io }。其他網址回傳 null。
 */
export function repoFromPagesUrl(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  const m = u.hostname.toLowerCase().match(/^([a-z0-9-]+)\.github\.io$/);
  if (!m) return null;
  const owner = m[1];
  const parts = u.pathname.split('/').filter(Boolean);
  const first = parts[0];
  // 第一段是專案名稱，除非它就是檔名（例如 /lookup.html）
  const isFile = parts.length === 1 && !u.pathname.endsWith('/') && /\.[a-z0-9]+$/i.test(first);
  if (first && !isFile && NAME_RE.test(first)) return { owner, repo: first };
  return { owner, repo: `${owner}.github.io` };
}

/** 「帳號/專案」或 github.com 專案網址 → { owner, repo }；格式不對回傳 null。 */
export function parseRepo(text) {
  const t = String(text ?? '').trim().replace(/\.git$/, '').replace(/\/+$/, '');
  if (!t) return null;
  const m = t.match(/^(?:https?:\/\/(?:www\.)?github\.com\/)?([^/\s]+)\/([^/\s]+)$/i);
  if (!m || !NAME_RE.test(m[1]) || !NAME_RE.test(m[2])) return null;
  return { owner: m[1], repo: m[2] };
}

export function repoText(r) {
  return r ? `${r.owner}/${r.repo}` : '';
}

/** 查詢頁網址所在目錄的 seats.json（網站上實際被讀取的那個檔案）。 */
export function liveSeatsUrl(lookupUrl) {
  try { return new URL('seats.json', lookupUrl).href; } catch { return null; }
}

/** 鑰匙格式粗檢（GitHub 的權杖開頭是 github_pat_ 或 ghp_）。 */
export function looksLikeToken(token) {
  return /^(github_pat_[A-Za-z0-9_]{20,}|ghp_[A-Za-z0-9]{20,})$/.test(String(token ?? '').trim());
}

/** 顯示用：只露出最後 4 碼。 */
export function maskToken(token) {
  const t = String(token ?? '');
  return t ? `${t.startsWith('github_pat_') ? 'github_pat_' : t.slice(0, 4)}…${t.slice(-4)}` : '';
}

/** UTF-8 字串 → base64（GitHub contents API 的格式）。 */
export function utf8ToBase64(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function headers(token) {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': '2022-11-28',
  };
}

function encPath(path) {
  return path.split('/').map(encodeURIComponent).join('/');
}

/** 把 GitHub 的錯誤回應翻成使用者看得懂的說明。 */
export function explainStatus(status, { repo, rateLimited = false, write = false } = {}) {
  const name = repoText(repo);
  if (status === 401) return 'GitHub 鑰匙無效或已過期，請重新建立一把再貼上';
  if (status === 403 && rateLimited) return 'GitHub 暫時限制太頻繁的操作，請過幾分鐘再試';
  if (status === 403) return write
    ? '鑰匙沒有寫入權限：建立時「Contents」要選「Read and write」'
    : `鑰匙沒有讀取 ${name} 的權限`;
  if (status === 404) return `找不到專案 ${name}，或鑰匙沒有開放這個專案（建立時要選「Only select repositories」並勾選它）`;
  if (status === 409 || status === 422) return 'GitHub 拒絕這次更新（檔案剛好同時被改過），請再按一次';
  return `GitHub 回應錯誤（${status}）`;
}

async function call(fetchImpl, url, init, ctx) {
  let res;
  try {
    res = await fetchImpl(url, init);
  } catch {
    throw new GitHubError('連不上 GitHub，請確認這台電腦有網路', 0);
  }
  if (res.ok) return res;
  if (res.status === 404 && ctx.allow404) return res;
  const rateLimited = res.headers?.get?.('x-ratelimit-remaining') === '0';
  throw new GitHubError(explainStatus(res.status, { ...ctx, rateLimited }), res.status);
}

/**
 * 確認鑰匙能讀到這個專案。回傳 { defaultBranch, fullName }。
 * （寫入權限要到真正發布時才知道；GitHub 沒有不寫入就能確認的方法。）
 */
export async function checkRepoAccess({ token, repo, fetch: fetchImpl = globalThis.fetch }) {
  if (!token) throw new GitHubError('還沒設定 GitHub 鑰匙');
  if (!repo) throw new GitHubError('不知道要發布到哪個 GitHub 專案');
  const res = await call(fetchImpl, `${API_BASE}/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}`,
    { headers: headers(token) }, { repo });
  const data = await res.json();
  return { defaultBranch: data.default_branch || 'main', fullName: data.full_name || repoText(repo) };
}

/**
 * 寫入（新增或覆蓋）一個檔案。檔案剛好被別人改過（409／422）時重讀一次再寫。
 * @returns {Promise<{ commitSha: string|null, commitUrl: string|null, branch: string }>}
 */
export async function publishFile({ token, repo, path = SEATS_PATH, content, message, branch = null, fetch: fetchImpl = globalThis.fetch }) {
  const access = await checkRepoAccess({ token, repo, fetch: fetchImpl });
  const ref = branch || access.defaultBranch;
  const url = `${API_BASE}/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}/contents/${encPath(path)}`;
  const body = { message, content: utf8ToBase64(content), branch: ref };

  for (let attempt = 0; ; attempt += 1) {
    const cur = await call(fetchImpl, `${url}?ref=${encodeURIComponent(ref)}`, { headers: headers(token), cache: 'no-store' }, { repo, allow404: true });
    const sha = cur.status === 404 ? null : (await cur.json())?.sha || null;
    try {
      const res = await call(fetchImpl, url, {
        method: 'PUT',
        headers: { ...headers(token), 'Content-Type': 'application/json' },
        body: JSON.stringify(sha ? { ...body, sha } : body),
      }, { repo, write: true });
      const data = await res.json();
      return { commitSha: data?.commit?.sha || null, commitUrl: data?.commit?.html_url || null, branch: ref };
    } catch (err) {
      if (attempt === 0 && (err.status === 409 || err.status === 422)) continue;
      throw err;
    }
  }
}

/**
 * 等網站上的 seats.json 換成剛發布的版本（比對 generatedAt）。
 * @returns {Promise<boolean>} true＝已生效；false＝逾時（GitHub 已收到，但部署還沒完成或失敗）
 */
export async function waitForLive({
  url, generatedAt, fetch: fetchImpl = globalThis.fetch,
  timeoutMs = 5 * 60 * 1000, intervalMs = 10 * 1000,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  now = () => Date.now(), isCancelled = () => false,
}) {
  const start = now();
  for (;;) {
    if (isCancelled()) return false;
    try {
      const res = await fetchImpl(`${url}?t=${now()}`, { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        if (data?.generatedAt === generatedAt) return true;
      }
    } catch { /* 部署中或暫時連不上，繼續等 */ }
    if (now() - start + intervalMs > timeoutMs) return false;
    await sleep(intervalMs);
  }
}
