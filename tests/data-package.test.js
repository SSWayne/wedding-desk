import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDataPackage, parseDataPackage, analyzeDataPackage, deviceSubtotals } from '../js/data-package.js';

const T0 = '2027-01-10T00:00:00.000Z';
const A = { deviceId: 'dA', deviceCode: 'A', operator: 'Wayne' };
const B = { deviceId: 'dB', deviceCode: 'B', operator: '妹妹' };

const table = (id, name) => ({ id, name, capacity: 10, sortOrder: 0, note: null, createdAt: T0, updatedAt: T0 });
const guest = (id, name, extra = {}) => ({
  id, name, side: '男方', group: null, expectedCount: 1, tableId: 't1', aliases: [], note: null, source: 'list', createdBy: 'dA', createdAt: T0, updatedAt: T0, ...extra,
});
const rec = (id, guestId, dev, amount, envelopeNo, at, extra = {}) => ({
  id, guestId, deviceId: dev.deviceId, deviceCode: dev.deviceCode, operator: dev.operator, envelopeNo, amount, headcount: 1,
  deliveredBy: null, note: null, receivedAt: at, createdAt: at, updatedAt: at, ...extra,
});

const tables = [table('t1', '1')];
const guests = [guest('g1', '王小明'), guest('g2', '李小華'), guest('g3', '陳大同')];

function local(records = [], extra = {}) {
  return { guests, tables, records, tombstones: [], deviceId: 'dA', deviceCode: 'A', listVersion: 'v1', ...extra };
}
function pkgOf({ g = guests, t = tables, records = [], deleted = [], by = B } = {}) {
  const text = JSON.stringify(buildDataPackage({ guests: g, tables: t, records, tombstones: deleted, actor: by, listVersion: 'v1' }));
  const { pkg, errors } = parseDataPackage(text);
  assert.deepEqual(errors, []);
  return pkg;
}

test('parseDataPackage：格式檢查、名單包要到別處匯入、紀錄驗證', () => {
  assert.match(parseDataPackage('xx').errors[0], /JSON/);
  assert.match(parseDataPackage(JSON.stringify({ format: 'wedding-desk.guest-list' })).errors[0], /名單包/);
  const bad = buildDataPackage({ guests, tables, records: [rec('r1', 'nobody', B, 1200, 'B-001', '2027-01-16T10:00:00Z')] });
  assert.match(parseDataPackage(JSON.stringify(bad)).errors[0], /找不到對應的賓客/);
  const dupEnv = buildDataPackage({ guests, tables, records: [rec('r1', 'g1', B, 1200, 'B-001', '2027-01-16T10:00:00Z'), rec('r2', 'g2', B, 600, 'B-001', '2027-01-16T10:01:00Z')] });
  assert.match(parseDataPackage(JSON.stringify(dupEnv)).errors[0], /重複/);
  const neg = buildDataPackage({ guests, tables, records: [rec('r1', 'g1', B, -5, 'B-001', '2027-01-16T10:00:00Z')] });
  assert.ok(parseDataPackage(JSON.stringify(neg)).errors.length);
});

test('合併：對方新增加入、重複匯入不變、較新者勝、刪除不復活', () => {
  const a1 = rec('a1', 'g1', A, 3600, 'A-001', '2027-01-16T10:00:00Z');
  const b1 = rec('b1', 'g2', B, 2000, 'B-001', '2027-01-16T10:05:00Z');
  let plan = analyzeDataPackage(pkgOf({ records: [b1] }), local([a1]));
  assert.equal(plan.stats.records.add, 1);
  assert.equal(plan.pending, 0);
  assert.deepEqual(plan.report.after, { envelopes: 2, amount: 5600 });
  assert.deepEqual(plan.report.byDevice.map((d) => [d.deviceCode, d.amount]), [['A', 3600], ['B', 2000]]);

  plan = analyzeDataPackage(pkgOf({ records: [b1] }), local([a1, b1]));
  assert.equal(plan.stats.records.same, 1);
  assert.equal(plan.nothing, true, '同一個檔案匯入第二次');

  const b1new = { ...b1, amount: 2600, updatedAt: '2027-01-16T12:00:00Z' };
  plan = analyzeDataPackage(pkgOf({ records: [b1new] }), local([a1, b1]));
  assert.equal(plan.stats.records.update, 1);
  plan = analyzeDataPackage(pkgOf({ records: [b1] }), local([a1, b1new]));
  assert.equal(plan.stats.records.keepLocal, 1, '本機較新');

  plan = analyzeDataPackage(pkgOf({ records: [b1] }), local([a1], { tombstones: [{ id: 'b1', store: 'records', deletedAt: '2027-01-17T00:00:00Z' }] }));
  assert.equal(plan.stats.records.add, 0, '本機已刪除且較新，不復活');

  plan = analyzeDataPackage(pkgOf({ records: [], deleted: [{ id: 'b1', store: 'records', deletedAt: '2027-01-17T00:00:00Z' }] }), local([a1, b1]));
  assert.deepEqual(plan.removeRecords, ['b1'], '對方刪除且本機沒再改');
});

test('合併：同一位賓客兩台都收禮 → 待確認；選擇後生效', () => {
  const a1 = rec('a1', 'g1', A, 3600, 'A-001', '2027-01-16T10:00:00Z');
  const b1 = rec('b1', 'g1', B, 3600, 'B-001', '2027-01-16T10:30:00Z');
  const pkg = pkgOf({ records: [b1] });
  let plan = analyzeDataPackage(pkg, local([a1]));
  assert.equal(plan.pending, 1);
  assert.equal(plan.recordConflicts[0].type, 'gifts');
  plan = analyzeDataPackage(pkg, local([a1]), { records: { g1: 'both' } });
  assert.equal(plan.pending, 0);
  assert.equal(plan.report.after.amount, 7200);
  plan = analyzeDataPackage(pkg, local([a1]), { records: { g1: 'drop:b1' } });
  assert.equal(plan.report.after.amount, 3600);
  assert.equal(plan.putRecords.length, 0);
  assert.ok(plan.extraTombstones.some((t) => t.id === 'b1'), '刪掉的那筆留下刪除紀錄，下次合併不會再出現');
  plan = analyzeDataPackage(pkg, local([a1]), { records: { g1: 'drop:a1' } });
  assert.deepEqual(plan.removeRecords, ['a1']);
});

test('合併：兩台都報到、只有一台收禮 → 預設合併成一次報到，人數取較大', () => {
  const a1 = rec('a1', 'g1', A, null, null, '2027-01-16T10:00:00Z', { headcount: 3 });
  const b1 = rec('b1', 'g1', B, 3600, 'B-001', '2027-01-16T10:30:00Z', { headcount: 2 });
  const plan = analyzeDataPackage(pkgOf({ records: [b1] }), local([a1]));
  assert.equal(plan.pending, 0);
  assert.equal(plan.recordConflicts[0].type, 'checkin');
  assert.deepEqual(plan.removeRecords, ['a1']);
  assert.equal(plan.putRecords[0].record.headcount, 3);
  const keep = analyzeDataPackage(pkgOf({ records: [b1] }), local([a1]), { records: { g1: 'both' } });
  assert.equal(keep.removeRecords.length, 0);
});

test('合併：本機刪除過的賓客、對方有收禮紀錄 → 恢復賓客，禮金不可消失', () => {
  const a1 = rec('a1', 'g3', A, 6000, 'A-001', '2027-01-16T10:00:00Z');
  // 本機（B 的角度）婚前刪掉了陳大同；對方（A）當天收了他 6000
  const mine = local([], { guests: guests.filter((g) => g.id !== 'g3'), tombstones: [{ id: 'g3', store: 'guests', deletedAt: '2027-01-12T00:00:00Z' }], deviceId: 'dB', deviceCode: 'B' });
  const plan = analyzeDataPackage(pkgOf({ records: [a1], by: A }), mine, {}, { now: '2027-01-20T00:00:00Z' });
  assert.equal(plan.putRecords.length, 1);
  assert.equal(plan.report.after.amount, 6000);
  const g3 = plan.guestPlan.putGuests.find((g) => g.id === 'g3');
  assert.ok(g3, '恢復陳大同');
  assert.equal(g3.updatedAt, '2027-01-20T00:00:00Z');
  assert.ok(plan.warnings.some((w) => w.includes('陳大同')));
});

test('合併：保留那台自己也有只報到（先報到、後只收禮）→ 人數不可加倍', () => {
  // A 機：先報到 2 位，之後紅包送到登記「只收禮」(headcount 0)；B 機也報到 2 位
  const aIn = rec('aIn', 'g1', A, null, null, '2027-01-16T10:00:00Z', { headcount: 2 });
  const aGift = rec('aGift', 'g1', A, 3600, 'A-001', '2027-01-16T11:00:00Z', { headcount: 0 });
  const bIn = rec('bIn', 'g1', B, null, null, '2027-01-16T10:05:00Z', { headcount: 2 });
  const plan = analyzeDataPackage(pkgOf({ records: [bIn] }), local([aIn, aGift]));
  assert.equal(plan.recordConflicts[0].type, 'checkin');
  assert.equal(plan.putRecords.length, 0, 'B 的只報到併掉、A 的人數已經夠，不用改');
  assert.equal(plan.report.after.envelopes, 1);
  // B 機報到 3 位 → A 只補不足的 1 位
  const bIn3 = { ...bIn, headcount: 3 };
  const p3 = analyzeDataPackage(pkgOf({ records: [bIn3] }), local([aIn, aGift]));
  assert.equal(p3.putRecords.length, 1);
  assert.equal(p3.putRecords[0].record.id, 'aGift');
  assert.equal(p3.putRecords[0].record.headcount, 1, '2＋1＝3 位');
});

test('合併：兩台各自臨時新增同一人 → 疑似同一人；選同一人時紀錄移過去', () => {
  const walkA = guest('wa', '林阿姨', { source: 'walkin', tableId: null });
  const walkB = guest('wb', '林　阿姨', { source: 'walkin', tableId: null });
  const a1 = rec('a1', 'wa', A, 1200, 'A-001', '2027-01-16T10:00:00Z');
  const b1 = rec('b1', 'wb', B, 2000, 'B-001', '2027-01-16T10:30:00Z');
  const pkg = pkgOf({ g: [...guests, walkB], records: [b1] });
  const loc = local([a1], { guests: [...guests, walkA] });
  let plan = analyzeDataPackage(pkg, loc);
  assert.equal(plan.identityConflicts.length, 1);
  assert.equal(plan.pending, 1);
  plan = analyzeDataPackage(pkg, loc, { identity: { wb: 'different' } });
  assert.equal(plan.pending, 0);
  assert.equal(plan.guestPlan.putGuests.length, 1);
  plan = analyzeDataPackage(pkg, loc, { identity: { wb: 'same' } });
  assert.equal(plan.guestPlan.putGuests.length, 0);
  assert.equal(plan.putRecords[0].record.guestId, 'wa', '紀錄移到本機的那位');
  assert.equal(plan.stats.records.moved, 1);
  assert.equal(plan.pending, 1, '移過去後變成同一人兩台都收禮，要再確認');
  plan = analyzeDataPackage(pkg, loc, { identity: { wb: 'same' }, records: { wa: 'both' } });
  assert.equal(plan.pending, 0);
});

test('合併：桌次同名不同 ID 自動對應；紅包編號重複不能合併', () => {
  const tB = table('tB', '1');
  const gB = guest('gx', '新朋友', { tableId: 'tB' });
  let plan = analyzeDataPackage(pkgOf({ g: [...guests, gB], t: [tB] }), local());
  assert.equal(plan.guestPlan.putTables.length, 0);
  assert.equal(plan.guestPlan.putGuests.find((g) => g.id === 'gx').tableId, 't1');

  const a1 = rec('a1', 'g1', A, 3600, 'A-001', '2027-01-16T10:00:00Z');
  const sameCode = { deviceId: 'dX', deviceCode: 'A', operator: 'X' };
  const x1 = rec('x1', 'g2', sameCode, 600, 'A-001', '2027-01-16T10:00:00Z');
  plan = analyzeDataPackage(pkgOf({ records: [x1], by: sameCode }), local([a1]));
  assert.equal(plan.blocked.length, 1);
  assert.ok(plan.warnings.some((w) => /代號也是 A/.test(w)));
});

test('deviceSubtotals', () => {
  const rows = deviceSubtotals([
    rec('1', 'g1', A, 1000, 'A-001', T0), rec('2', 'g1', B, 500, 'B-001', T0), rec('3', 'g2', A, null, null, T0, { headcount: 2 }),
  ]);
  assert.deepEqual(rows, [
    { deviceCode: 'A', envelopes: 1, amount: 1000, checkins: 2 },
    { deviceCode: 'B', envelopes: 1, amount: 500, checkins: 1 },
  ]);
});
