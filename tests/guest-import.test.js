import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseDelimited, matchField, detectHeaderRow, autoMap, validateMapping, analyzeRows,
  evaluateItem, finalizeItems, countActions, buildImportPlan, templateRows,
} from '../js/guest-import.js';

test('parseDelimited：Excel 貼上（Tab）與 CSV（引號、逗號、換行）', () => {
  assert.deepEqual(parseDelimited('姓名\t桌號\r\n王小明\t8\r\n'), [['姓名', '桌號'], ['王小明', '8']]);
  assert.deepEqual(parseDelimited('\uFEFF姓名,備註\n"李,美華","說""好""\n的"'), [['姓名', '備註'], ['李,美華', '說"好"\n的']]);
  assert.deepEqual(parseDelimited(''), []);
});

test('matchField：常見標題寫法', () => {
  assert.equal(matchField('姓名'), 'name');
  assert.equal(matchField(' 賓客姓名 '), 'name');
  assert.equal(matchField('桌次'), 'table');
  assert.equal(matchField('男方/女方'), 'side');
  assert.equal(matchField('男女方'), 'side');
  assert.equal(matchField('人數（預計）'), 'expectedCount');
  assert.equal(matchField('出席人數'), 'expectedCount');
  assert.equal(matchField('電話'), '');
  assert.equal(matchField(''), '');
});

test('detectHeaderRow：跳過最上面的標題說明列', () => {
  const rows = [['王小明 ＆ 李美華 婚宴名單'], [], ['編號', '姓名', '桌號', '人數'], ['1', '甲', '1', '2']];
  assert.equal(detectHeaderRow(rows), 2);
  assert.equal(detectHeaderRow([['甲', '1'], ['乙', '2']]), -1, '沒有標題列');
});

test('autoMap：每個欄位只對應一次；validateMapping 要求姓名', () => {
  assert.deepEqual(autoMap(['編號', '姓名', '名字', '桌號']), ['', 'name', '', 'table']);
  assert.deepEqual(validateMapping(['', 'side']), ['必須指定哪一欄是「姓名」']);
  assert.equal(validateMapping(['name', 'side', 'side']).length, 1);
  assert.deepEqual(validateMapping(['name']), []);
});

const tables = [{ id: 't8', name: '8', capacity: 10 }];
const existingGuests = [
  { id: 'e1', name: '王小明', side: '男方', group: '同事', expectedCount: 2, tableId: 't8', aliases: ['小明'], note: null },
  { id: 'e2', name: '陳大同', side: null, group: null, expectedCount: null, tableId: null, aliases: [], note: null },
  { id: 'e3', name: '陳大同', side: null, group: null, expectedCount: null, tableId: null, aliases: [], note: null },
];

test('analyzeRows：自動修正、略過空白／重複標題／合計列、錯誤、重複、更新差異', () => {
  const rows = [
    ['姓名', '男女方', '人數', '桌次', '別名'],
    ['李美華', '女', '3位', '第12桌', ''],     // 2：新增＋新桌次
    ['', '', '', '', ''],                        // 3：空白
    ['姓名', '男女方', '人數', '桌次', '別名'],   // 4：重複標題
    ['王小明', '男方', '2', '08', '阿明'],        // 5：既有，別名有新增 → 更新
    ['王 小明', '', '', '', ''],                 // 6：既有且無變動，且檔案內同名
    ['', '女方', '2', '3', ''],                   // 7：姓名空白 → 錯誤
    ['張三', '雙方', '兩位', '1', ''],            // 8：所屬方、人數看不懂 → 錯誤
    ['陳大同', '男', '', '', ''],                 // 9：名單中有兩位同名 → 新增並警告
    ['合計', '', '230', '', ''],                  // 10：合計列
    ['', '', '共 230 人', '', ''],                // 11：合計列
  ];
  const { items, skipped } = analyzeRows(rows, { headerIndex: 0, mapping: autoMap(rows[0]), existingGuests, tables });
  assert.deepEqual(skipped, { blank: 1, header: 1, total: 2 });
  const byLine = Object.fromEntries(items.map((it) => [it.line, it]));
  assert.deepEqual(Object.keys(byLine).map(Number), [2, 5, 6, 7, 8, 9]);

  const li = byLine[2];
  assert.equal(li.action, 'create');
  assert.equal(li.draft.side, '女方');
  assert.equal(li.draft.expectedCount, 3);
  assert.equal(li.tableName, '12');
  assert.ok(li.infos.some((w) => w.includes('自動新增')));
  assert.equal(li.status, 'ok', '自動建立桌次只是告知，不需要確認');

  const wang = byLine[5];
  assert.equal(wang.matchId, 'e1');
  assert.equal(wang.action, 'update');
  assert.deepEqual(wang.changes.map((c) => c.key), ['aliases'], '08 桌＝8 桌，沒有變動；只有別名新增');
  assert.deepEqual(wang.changes[0].value, ['小明', '阿明']);
  assert.ok(wang.dupInFile);

  assert.equal(byLine[6].action, 'skip', '既有且沒有變動 → 略過');
  assert.equal(byLine[7].action, 'error');
  assert.ok(byLine[7].errors.name);
  assert.equal(byLine[8].action, 'error');
  assert.ok(byLine[8].errors.side && byLine[8].errors.expectedCount);
  assert.equal(byLine[9].matchCount, 2);
  assert.equal(byLine[9].action, 'create');

  const c = countActions(items);
  assert.equal(c.create, 2);
  assert.equal(c.update, 1);
  assert.equal(c.skip, 1);
  assert.equal(c.error, 2);
});

test('預覽中修改內容後重新檢查；使用者選擇的處理方式', () => {
  const rows = [['姓名', '人數'], ['', '2'], ['王小明', '5']];
  let { items } = analyzeRows(rows, { headerIndex: 0, mapping: ['name', 'expectedCount'], existingGuests, tables });
  assert.equal(items[0].status, 'error');
  // 修正姓名
  const fixed = evaluateItem({ line: items[0].line, values: { ...items[0].values, name: '林小芳' }, userAction: null }, { existingGuests, tables });
  items = finalizeItems([fixed, items[1]]);
  assert.equal(items[0].action, 'create');
  // 王小明：預設更新人數，使用者改成「當成不同人」新增
  assert.equal(items[1].action, 'update');
  items = finalizeItems(items.map((it, i) => (i === 1 ? { ...it, userAction: 'create' } : it)));
  assert.equal(items[1].action, 'create');
  // 有錯誤時不理會使用者選擇
  const errItem = evaluateItem({ line: 9, values: { name: '甲', expectedCount: '很多' }, userAction: 'create' }, { existingGuests: [], tables: [] });
  const [bad] = finalizeItems([errItem]);
  assert.equal(bad.action, 'error');
  assert.deepEqual(bad.allowed, ['error']);
});

test('檔案內同名：其中一列略過後，另一列不再標示重複', () => {
  const rows = [['姓名'], ['新人甲'], ['新人甲']];
  let { items } = analyzeRows(rows, { headerIndex: 0, mapping: ['name'], existingGuests: [], tables: [] });
  assert.ok(items.every((it) => it.dupInFile && it.status === 'warn'));
  items = finalizeItems(items.map((it, i) => (i === 1 ? { ...it, userAction: 'skip' } : it)));
  assert.equal(items[0].dupInFile, false);
  assert.equal(items[0].status, 'ok');
  // 重複呼叫不會累加訊息
  const again = finalizeItems(finalizeItems(items));
  assert.deepEqual(again[0].warnings, items[0].warnings);
  assert.deepEqual(again[0].infos, items[0].infos);
});

test('buildImportPlan：新增帶桌名；更新只含變動欄位', () => {
  const rows = [['姓名', '所屬方', '桌號', '備註'], ['新朋友', '女方', '主桌', '素食'], ['王小明', '', '10', '']];
  const { items } = analyzeRows(rows, { headerIndex: 0, mapping: autoMap(rows[0]), existingGuests, tables });
  const plan = buildImportPlan(items);
  assert.equal(plan.creates.length, 1);
  assert.equal(plan.creates[0].raw.name, '新朋友');
  assert.equal(plan.creates[0].raw.side, '女方');
  assert.equal(plan.creates[0].tableName, '主桌');
  assert.deepEqual(plan.updates, [{ id: 'e1', patch: {}, tableName: '10' }], '空白的所屬方不會清掉既有資料');
});

test('範本可以被自己的匯入正確辨識', () => {
  const rows = templateRows().map((r) => r.map(String));
  const header = detectHeaderRow(rows);
  assert.equal(header, 0);
  const { items } = analyzeRows(rows, { headerIndex: header, mapping: autoMap(rows[0]), existingGuests: [], tables: [] });
  assert.equal(items.length, 2);
  assert.ok(items.every((it) => it.status !== 'error'));
  assert.deepEqual(items[0].draft.aliases, ['小明', '阿明']);
});
