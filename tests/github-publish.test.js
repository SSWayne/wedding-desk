import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  repoFromPagesUrl, parseRepo, liveSeatsUrl, looksLikeToken, maskToken, utf8ToBase64,
  publishFile, checkRepoAccess, waitForLive, GitHubError, SEATS_PATH,
} from '../js/github-publish.js';

const REPO = { owner: 'sswayne', repo: 'wedding-desk' };
const TOKEN = 'github_pat_11AAAAAAA0abcdefghijklmnopqrstuvwxyz';

function res(status, body = {}, hdrs = {}) {
  return {
    status, ok: status >= 200 && status < 300,
    headers: { get: (k) => hdrs[k.toLowerCase()] ?? null },
    json: async () => body,
  };
}

/** 假的 GitHub：記錄每個請求，依序回應。 */
function fakeGitHub(handler) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const call = { url, method: init.method || 'GET', headers: init.headers || {}, body: init.body ? JSON.parse(init.body) : null };
    calls.push(call);
    return handler(call, calls);
  };
  return { fetch, calls };
}

test('從 GitHub Pages 網址推出專案', () => {
  assert.deepEqual(repoFromPagesUrl('https://sswayne.github.io/wedding-desk/lookup.html'), REPO);
  assert.deepEqual(repoFromPagesUrl('https://SSWayne.github.io/wedding-desk/'), REPO);
  assert.deepEqual(repoFromPagesUrl('https://sswayne.github.io/lookup.html'), { owner: 'sswayne', repo: 'sswayne.github.io' });
  assert.equal(repoFromPagesUrl('https://example.com/wedding/lookup.html'), null);
  assert.equal(repoFromPagesUrl('不是網址'), null);
  assert.equal(liveSeatsUrl('https://sswayne.github.io/wedding-desk/lookup.html'), 'https://sswayne.github.io/wedding-desk/seats.json');
});

test('手動填的專案名稱', () => {
  assert.deepEqual(parseRepo('sswayne/wedding-desk'), REPO);
  assert.deepEqual(parseRepo(' https://github.com/sswayne/wedding-desk.git '), REPO);
  assert.deepEqual(parseRepo('https://github.com/sswayne/wedding-desk/'), REPO);
  assert.equal(parseRepo('wedding-desk'), null);
  assert.equal(parseRepo('a/b/c'), null);
  assert.equal(parseRepo(''), null);
});

test('鑰匙格式與遮罩、UTF-8 base64', () => {
  assert.equal(looksLikeToken(TOKEN), true);
  assert.equal(looksLikeToken('ghp_abcdefghijklmnopqrstuvwxyz0123'), true);
  assert.equal(looksLikeToken('我的密碼'), false);
  assert.equal(maskToken(TOKEN), 'github_pat_…wxyz');
  assert.ok(!maskToken(TOKEN).includes('abcdefghijklmnop'));
  const text = '{"title":"志明 ＆ 春嬌 婚宴"}';
  assert.equal(Buffer.from(utf8ToBase64(text), 'base64').toString('utf8'), text);
});

test('發布：覆蓋既有檔案時帶 sha，送出的內容就是查詢檔', async () => {
  const content = JSON.stringify({ format: 'wedding-desk.seats', generatedAt: 'T1', entries: { abc: ['第 1 桌'] } });
  const gh = fakeGitHub((c) => {
    if (c.method === 'GET' && c.url.endsWith('/repos/sswayne/wedding-desk')) return res(200, { default_branch: 'main', full_name: 'sswayne/wedding-desk' });
    if (c.method === 'GET') return res(200, { sha: 'old-sha' });
    return res(200, { commit: { sha: 'new-commit', html_url: 'https://github.com/x' } });
  });
  const out = await publishFile({ token: TOKEN, repo: REPO, content, message: '更新座位查詢檔', fetch: gh.fetch });
  assert.deepEqual(out, { commitSha: 'new-commit', commitUrl: 'https://github.com/x', branch: 'main' });
  const put = gh.calls.find((c) => c.method === 'PUT');
  assert.equal(put.url, `https://api.github.com/repos/sswayne/wedding-desk/contents/${SEATS_PATH}`);
  assert.equal(put.body.sha, 'old-sha');
  assert.equal(put.body.branch, 'main');
  assert.equal(Buffer.from(put.body.content, 'base64').toString('utf8'), content);
  assert.equal(put.headers.Authorization, `Bearer ${TOKEN}`);
  // 只呼叫 GitHub API，不會送到其他地方
  assert.ok(gh.calls.every((c) => c.url.startsWith('https://api.github.com/repos/sswayne/wedding-desk')));
});

test('發布：檔案還不存在就新增（不帶 sha）；使用專案的預設分支', async () => {
  const gh = fakeGitHub((c) => {
    if (c.url.endsWith('/wedding-desk')) return res(200, { default_branch: 'master' });
    if (c.method === 'GET') return res(404, { message: 'Not Found' });
    return res(201, { commit: { sha: 'c1' } });
  });
  const out = await publishFile({ token: TOKEN, repo: REPO, content: '{}', message: 'm', fetch: gh.fetch });
  assert.equal(out.branch, 'master');
  const put = gh.calls.find((c) => c.method === 'PUT');
  assert.equal('sha' in put.body, false);
  assert.ok(gh.calls.find((c) => c.method === 'GET' && c.url.includes('?ref=master')));
});

test('發布：sha 衝突時重讀一次再寫', async () => {
  let puts = 0;
  const gh = fakeGitHub((c) => {
    if (c.url.endsWith('/wedding-desk')) return res(200, { default_branch: 'main' });
    if (c.method === 'GET') return res(200, { sha: puts ? 'sha-2' : 'sha-1' });
    puts += 1;
    return puts === 1 ? res(409, {}) : res(200, { commit: { sha: 'ok' } });
  });
  const out = await publishFile({ token: TOKEN, repo: REPO, content: '{}', message: 'm', fetch: gh.fetch });
  assert.equal(out.commitSha, 'ok');
  const shas = gh.calls.filter((c) => c.method === 'PUT').map((c) => c.body.sha);
  assert.deepEqual(shas, ['sha-1', 'sha-2']);
});

test('錯誤訊息看得懂', async () => {
  const fail = (status, hdrs) => fakeGitHub(() => res(status, {}, hdrs)).fetch;
  await assert.rejects(checkRepoAccess({ token: TOKEN, repo: REPO, fetch: fail(401) }), /鑰匙無效或已過期/);
  await assert.rejects(checkRepoAccess({ token: TOKEN, repo: REPO, fetch: fail(404) }), /找不到專案 sswayne\/wedding-desk/);
  await assert.rejects(checkRepoAccess({ token: TOKEN, repo: REPO, fetch: fail(403, { 'x-ratelimit-remaining': '0' }) }), /太頻繁/);
  await assert.rejects(checkRepoAccess({ token: '', repo: REPO, fetch: fail(200) }), /還沒設定/);
  await assert.rejects(checkRepoAccess({ token: TOKEN, repo: REPO, fetch: async () => { throw new TypeError('x'); } }), /連不上 GitHub/);
  // 能讀不能寫
  const gh = fakeGitHub((c) => {
    if (c.url.endsWith('/wedding-desk')) return res(200, { default_branch: 'main' });
    if (c.method === 'GET') return res(404);
    return res(403, { message: 'Resource not accessible by personal access token' });
  });
  await assert.rejects(publishFile({ token: TOKEN, repo: REPO, content: '{}', message: 'm', fetch: gh.fetch }), (err) => {
    assert.ok(err instanceof GitHubError);
    assert.match(err.message, /Read and write/);
    return true;
  });
});

test('等網站更新：generatedAt 對上才算生效，逾時回傳 false', async () => {
  let t = 0;
  let n = 0;
  const fetch = async () => { n += 1; return n < 3 ? res(200, { generatedAt: 'OLD' }) : res(200, { generatedAt: 'NEW' }); };
  const ok = await waitForLive({ url: 'https://x/seats.json', generatedAt: 'NEW', fetch, sleep: async (ms) => { t += ms; }, now: () => t, intervalMs: 10, timeoutMs: 1000 });
  assert.equal(ok, true);
  assert.equal(n, 3);

  t = 0;
  const never = async () => res(404);
  const late = await waitForLive({ url: 'https://x/seats.json', generatedAt: 'NEW', fetch: never, sleep: async (ms) => { t += ms; }, now: () => t, intervalMs: 10, timeoutMs: 100 });
  assert.equal(late, false);

  const cancelled = await waitForLive({ url: 'u', generatedAt: 'NEW', fetch: never, isCancelled: () => true });
  assert.equal(cancelled, false);
});
