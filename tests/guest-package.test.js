import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildGuestPackage, parseGuestPackage, analyzeGuestPackage, computeListVersion } from '../js/guest-package.js';

const T0 = '2026-12-01T10:00:00.000Z';
const T1 = '2026-12-02T10:00:00.000Z';
const T2 = '2026-12-03T10:00:00.000Z';

const table = (id, name, updatedAt = T0) => ({ id, name, capacity: 10, sortOrder: 0, note: null, createdAt: T0, updatedAt });
const guest = (id, name, updatedAt = T0, extra = {}) => ({
  id, name, side: '男方', group: null, expectedCount: 1, tableId: null, aliases: [], note: null,
  source: 'list', createdBy: 'dev-a', createdAt: T0, updatedAt, ...extra,
});

function roundTrip(obj) {
  return parseGuestPackage(JSON.stringify(obj));
}

test('computeListVersion：內容相同版本相同，順序無關；任何修改都會改變版本', async () => {
  const a = await computeListVersion([guest('g1', '甲'), guest('g2', '乙')], [table('t1', '1')]);
  const b = await computeListVersion([guest('g2', '乙'), guest('g1', '甲')], [table('t1', '1')]);
  const c = await computeListVersion([guest('g1', '甲', T1), guest('g2', '乙')], [table('t1', '1')]);
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.match(a, /^[0-9a-f]{12}$/);
});

test('buildGuestPackage → parseGuestPackage 來回一致，且不含收禮紀錄', () => {
  const pkg = buildGuestPackage({
    guests: [guest('g1', '甲', T0, { tableId: 't1' })], tables: [table('t1', '1')],
    tombstones: [{ id: 'x', store: 'guests', deletedAt: T1 }, { id: 'r', store: 'records', deletedAt: T1 }],
    wedding: { groomName: '王', brideName: '李', date: '2027-01-01', venue: '' },
    listVersion: 'abc', actor: { deviceId: 'dev-a', deviceCode: 'A', operator: 'Wayne' }, now: T2,
  });
  assert.equal(pkg.deleted.length, 1, '只帶賓客與桌次的刪除紀錄');
  assert.equal('records' in pkg, false);
  const { pkg: p, errors } = roundTrip(pkg);
  assert.deepEqual(errors, []);
  assert.equal(p.guests[0].id, 'g1');
  assert.equal(p.guests[0].updatedAt, T0, '保留原本的更新時間');
  assert.equal(p.guests[0].tableId, 't1');
  assert.equal(p.exportedBy.deviceCode, 'A');
  assert.equal(p.listVersion, 'abc');
});

test('parseGuestPackage：拒絕錯誤或被竄改的檔案', () => {
  assert.deepEqual(parseGuestPackage('not json').errors, ['檔案不是有效的 JSON']);
  assert.match(parseGuestPackage('{"format":"other"}').errors[0], /不是本系統/);
  assert.match(roundTrip({ format: 'wedding-desk.guest-list', version: 99, guests: [], tables: [] }).errors[0], /不支援/);
  const bad = roundTrip({ format: 'wedding-desk.guest-list', version: 1, tables: [], guests: [guest('g1', ''), { name: '沒有ID' }] });
  assert.equal(bad.pkg, null);
  assert.equal(bad.errors.length, 2);
  // 指向不存在的桌次 → 改為未安排
  const fix = roundTrip({ format: 'wedding-desk.guest-list', version: 1, tables: [], guests: [guest('g1', '甲', T0, { tableId: 'ghost' })] });
  assert.equal(fix.pkg.guests[0].tableId, null);
});

const emptyLocal = { guests: [], tables: [], tombstones: [], records: [] };

test('analyzeGuestPackage：本機空白 → 全部新增', () => {
  const pkg = roundTrip(buildGuestPackage({ guests: [guest('g1', '甲'), guest('g2', '乙')], tables: [table('t1', '1')], listVersion: 'v' })).pkg;
  const plan = analyzeGuestPackage(pkg, emptyLocal);
  assert.equal(plan.stats.guests.add, 2);
  assert.equal(plan.stats.tables.add, 1);
  assert.equal(plan.putGuests.length, 2);
  assert.deepEqual(plan.remove, []);
});

test('analyzeGuestPackage：合併規則（較新者勝、本機刪除擋住復活、對方刪除、有紀錄不刪、同名不同 ID）', () => {
  const pkg = roundTrip(buildGuestPackage({
    guests: [
      guest('g1', '甲', T2),          // 名單包較新 → 更新
      guest('g2', '乙', T0),          // 本機較新 → 保留本機
      guest('g3', '丙', T0),          // 相同
      guest('g4', '丁', T0),          // 本機已刪除（T1）且較新 → 不復活
      guest('g5', '戊', T0),          // 新增
    ],
    tables: [],
    tombstones: [
      { id: 'g6', store: 'guests', deletedAt: T1 }, // 對方刪除，本機沒再改 → 刪
      { id: 'g7', store: 'guests', deletedAt: T1 }, // 對方刪除，但本機有收禮紀錄 → 保留
      { id: 'g8', store: 'guests', deletedAt: T0 }, // 對方刪除，但本機之後又修改（T2）→ 保留
    ],
    listVersion: 'v',
  })).pkg;
  const local = {
    guests: [guest('g1', '甲', T1), guest('g2', '乙', T2), guest('g3', '丙', T0), guest('g6', '己', T0), guest('g7', '庚', T0), guest('g8', '辛', T2), guest('local-1', '甲')],
    tables: [],
    tombstones: [{ id: 'g4', store: 'guests', deletedAt: T1 }],
    records: [{ id: 'r1', guestId: 'g7' }],
  };
  const plan = analyzeGuestPackage(pkg, local);
  assert.deepEqual(plan.putGuests.map((g) => g.id).sort(), ['g1', 'g5']);
  assert.deepEqual(plan.stats.guests, { add: 1, update: 1, same: 1, keepLocal: 2 });
  assert.deepEqual(plan.remove, [{ id: 'g6', store: 'guests' }]);
  assert.deepEqual(plan.stats.blockedRemovals, ['庚']);
  assert.equal(plan.canReplace, false, '本機有收禮紀錄不能取代');
  assert.deepEqual(plan.nameConflicts, ['甲'], '本機另一位「甲」和名單包同名但 ID 不同');
});

test('analyzeGuestPackage：取代模式', () => {
  const pkg = roundTrip(buildGuestPackage({ guests: [guest('g1', '甲')], tables: [table('t1', '1')], listVersion: 'v' })).pkg;
  const local = { guests: [guest('x1', '甲'), guest('x2', '乙')], tables: [table('tx', '1')], tombstones: [], records: [] };
  const plan = analyzeGuestPackage(pkg, local, { mode: 'replace' });
  assert.equal(plan.canReplace, true);
  assert.equal(plan.stats.removeGuests, 2);
  assert.equal(plan.stats.removeTables, 1);
  assert.equal(plan.putGuests.length, 1);
});
