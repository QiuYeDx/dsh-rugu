// 导入记忆（D181）：记录文件（一行一条 ImportRecord）上传 → records.inspect 预览 → records.import 导入（先做一份备份）；
// 「给人看的完整记录」认出来、不当记录导；records.export 导出能编辑的记录。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setup, ORIGIN } from './helpers.js';
import { ROUTES } from '../../src/admin/index.js';
import { parseRecords, parseAt, normalizeRecord, summarize, createStage, STAGE_TTL_MS } from '../../src/admin/records.js';

const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `rugu-${n}-`));

test('parseAt：毫秒原样、秒乘 1000、日期字符串按本地零点、认不出是 NaN、空是 undefined', () => {
  assert.equal(parseAt(1700000000000), 1700000000000);
  assert.equal(parseAt(1700000000), 1700000000000);
  assert.equal(parseAt('2023-05-01'), new Date(2023, 4, 1).getTime());
  assert.equal(parseAt('2023/5/1'), new Date(2023, 4, 1).getTime());
  assert.equal(parseAt('2023-05-01T08:00:00Z'), Date.UTC(2023, 4, 1, 8));
  assert.ok(Number.isNaN(parseAt('去年夏天')));
  assert.equal(parseAt(''), undefined);
  assert.equal(parseAt(null), undefined);
});

test('normalizeRecord：标准写法原样；subjects 写成字符串、speaker / at / settingLabel 写在外面也认；缺字段给出能看懂的原因', () => {
  assert.deepEqual(normalizeRecord({ subjects: ['阿明'], text: '阿明在杭州读研', sourceMeta: { speaker: '阿杰', at: 5, settingLabel: '同学群' } }).record,
    { subjects: ['阿明'], text: '阿明在杭州读研', sourceMeta: { speaker: '阿杰', at: 5000, settingLabel: '同学群' } });
  assert.deepEqual(normalizeRecord({ subject: ' 阿明 ', text: ' 阿明养了猫 ', at: '2024-01-02', speaker: '阿明', extra: 1 }).record,
    { subjects: ['阿明'], text: '阿明养了猫', sourceMeta: { speaker: '阿明', at: new Date(2024, 0, 2).getTime() } });
  assert.match(normalizeRecord({ text: 'x' }).error, /subjects/);
  assert.match(normalizeRecord({ subjects: [], text: 'x' }).error, /空/);
  assert.match(normalizeRecord({ subjects: ['a'] }).error, /text/);
  assert.match(normalizeRecord({ subjects: ['a'], text: 'x'.repeat(4001) }).error, /太长/);
  assert.match(normalizeRecord({ subjects: ['a'], text: 'x', sourceMeta: { at: '某天' } }).error, /at/);
  assert.match(normalizeRecord({ subjects: ['a'], text: 'x', norm: { restriction: 'maybe' } }).error, /restriction/);
  assert.match(normalizeRecord([1]).error, /对象/);
});

test('parseRecords：一行一条，跳过 header、空行、# 和 // 注释、代码块围栏；坏行记行号；JSON 数组也认；完整记录整份认出来', () => {
  const text = [
    '{"type":"header","format":"rugu-records","version":1}',
    '```jsonl',
    '# 大学同学',
    '{"subjects":["阿明"],"text":"阿明在杭州读研","sourceMeta":{"at":"2023-05-01"}},',
    '',
    '{"subjects":["阿明"],"text":"阿明喜欢',
    '// 下面这条缺主体',
    '{"text":"没写是谁"}',
    '{"subjects":["阿杰","阿明"],"text":"阿杰和阿明一起爬山"}',
    '```',
  ].join('\r\n');
  const r = parseRecords(`﻿${text}`);
  assert.equal(r.kind, 'records');
  assert.equal(r.total, 4);
  assert.deepEqual(r.items.map((x) => x.line), [4, 9]);
  assert.deepEqual(r.invalid.map((x) => x.line), [6, 8]);
  assert.match(r.invalid[0].reason, /完整的 JSON/);
  const arr = parseRecords(JSON.stringify([{ subjects: ['a'], text: 'x' }, { subjects: ['b'] }]));
  assert.deepEqual([arr.items.length, arr.invalid[0].line], [1, 2]);
  assert.equal(parseRecords('{"type":"header","format":"persona-memory-export","version":1}\n{"type":"entity","id":1}').kind, 'dump');
  assert.equal(parseRecords('{"type":"assertion","id":3,"text":"x"}').kind, 'dump');
  assert.equal(parseRecords('  \n# 只有注释\n').kind, 'empty');
  assert.equal(parseRecords('').kind, 'empty');
});

test('summarize：能导的、写错的（前 20 条）、涉及的人按次数排、时间范围、抽几条', () => {
  const lines = [];
  for (let i = 0; i < 30; i++) lines.push(JSON.stringify({ subjects: [i % 3 ? '阿明' : '阿杰'], text: `第 ${i} 件事`, sourceMeta: { at: 1.7e12 + i } }));
  for (let i = 0; i < 25; i++) lines.push('{坏的');
  const s = summarize(parseRecords(lines.join('\n')));
  assert.deepEqual([s.total, s.valid, s.invalidCount, s.invalid.length], [55, 30, 25, 20]);
  assert.deepEqual(s.people, [{ name: '阿明', count: 20 }, { name: '阿杰', count: 10 }]);
  assert.deepEqual(s.range, { from: 1.7e12, to: 1.7e12 + 29 });
  assert.equal(s.samples.length, 5);
  assert.equal(s.samples[0].line, 1);
});

test('stage：取一次就没了；超过 30 分钟作废；最多留两份', () => {
  let t = 0;
  const st = createStage({ now: () => t });
  const a = st.put([1]);
  assert.deepEqual(st.take(a).items, [1]);
  assert.throws(() => st.take(a), (e) => e.code === 'NOT_FOUND');
  const b = st.put([2]);
  t += STAGE_TTL_MS + 1;
  assert.throws(() => st.take(b), (e) => e.code === 'NOT_FOUND');
  const c = st.put([3]); st.put([4]); st.put([5]);
  assert.equal(st.size, 2);
  assert.throws(() => st.take(c), (e) => e.code === 'NOT_FOUND', '最早的那份让位');
});

/** 走一遍上传：importStart → admin.upload → records.inspect。 */
async function uploadRecords(s, text) {
  const data = Buffer.from(text);
  const { id } = (await s.act('backup.importStart', { size: data.length })).body.result;
  const r = await s.h.upload(new Request(`${ORIGIN}${ROUTES.upload}?id=${id}&offset=0`, { method: 'POST', headers: s.headers({ 'content-type': 'application/octet-stream' }), body: data }));
  assert.equal(r.status, 200);
  return s.act('records.inspect', { id });
}

test('导入记忆（HTTP）：上传 → 预览（不碰记忆）→ 导入：先做一份备份，再分批交给 ingest.import（来源 imported），错误对回原来的行号；预览只能用一次', async () => {
  const inc = tmp('records');
  try {
    const s = setup();
    s.pm.admin.backup.dirs = () => ({ root: path.dirname(inc), imported: inc, incoming: inc, export: path.join(inc, 'export'), offsite: null });
    const lines = ['{"type":"header","format":"rugu-records","version":1}'];
    for (let i = 0; i < 1200; i++) lines.push(JSON.stringify({ subjects: [i === 1100 ? '认不出' : '阿明'], text: i === 5 ? '已经有了' : `阿明的第 ${i} 件事`, sourceMeta: { at: '2024-01-02' } }));
    lines.push('{"subjects":["阿明"]}');
    const pv = await uploadRecords(s, lines.join('\n'));
    assert.equal(pv.status, 200);
    const p = pv.body.result;
    assert.deepEqual([p.total, p.valid, p.invalidCount], [1201, 1200, 1]);
    assert.equal(p.invalid[0].line, 1202);
    assert.ok(p.stageId);
    assert.equal(s.callsOf('ingest.import').length, 0, '预览不导入');
    assert.equal(fs.readdirSync(inc).length, 0, '上传的临时文件读完就删');

    const r = await s.act('records.import', { stageId: p.stageId });
    assert.equal(r.status, 200);
    const res = r.body.result;
    assert.equal(s.callsOf('admin.backup.now').length, 1, '导入前先做一份备份');
    const calls = s.callsOf('ingest.import');
    assert.deepEqual(calls.map((c) => c.args[0].length), [1000, 200], '一批最多 1000 条');
    assert.equal(calls[0].args[1].provenance, 'imported');
    assert.match(calls[0].args[1].source, /^records:/);
    assert.equal(typeof calls[0].args[0][0].sourceMeta.at, 'number', '日期已经换成毫秒');
    assert.deepEqual([res.accepted, res.skipped, res.errorCount], [1198, 2, 1]);
    assert.deepEqual(res.errors, [{ line: 1102, reason: 'subjects-unresolved' }], '第 1100 条在文件第 1102 行');
    assert.equal((await s.act('records.import', { stageId: p.stageId })).status, 404, '同一份预览只能导一次');

    const pv2 = await uploadRecords(s, '{"subjects":["阿明"],"text":"阿明养猫"}');
    assert.equal((await s.act('records.import', { stageId: pv2.body.result.stageId, backupFirst: false })).status, 200);
    assert.equal(s.callsOf('admin.backup.now').length, 1, '不勾就不备份');
  } finally { fs.rmSync(inc, { recursive: true, force: true }); }
});

test('导入记忆（HTTP）：完整记录、空文件给 422 和该怎么做；全是坏行的不给 stageId；丢掉预览；只读时导不了', async () => {
  const inc = tmp('records-bad');
  try {
    const s = setup();
    s.pm.admin.backup.dirs = () => ({ root: path.dirname(inc), imported: inc, incoming: inc, export: path.join(inc, 'export'), offsite: null });
    const dump = await uploadRecords(s, '{"type":"header","format":"persona-memory-export","version":1}\n{"type":"entity","id":1}\n');
    assert.equal(dump.status, 422);
    assert.equal(dump.body.code, 'NOT_RECORDS');
    assert.match(dump.body.error, /备份包/);
    assert.equal((await uploadRecords(s, '\n\n# 空的\n')).status, 422);
    const bad = await uploadRecords(s, '{"text":"没主体"}');
    assert.equal(bad.status, 200);
    assert.equal(bad.body.result.stageId, null);
    const ok = await uploadRecords(s, '{"subjects":["阿明"],"text":"x"}');
    assert.equal((await s.act('records.discard', { stageId: ok.body.result.stageId })).status, 200);
    assert.equal((await s.act('records.import', { stageId: ok.body.result.stageId })).status, 404);
    const again = await uploadRecords(s, '{"subjects":["阿明"],"text":"y"}');
    s.pm.setReadOnly(true);
    assert.equal((await s.act('records.import', { stageId: again.body.result.stageId, backupFirst: false })).status, 409);
    assert.equal((await s.act('records.import', { stageId: 'x', extra: 1 })).status, 400);
  } finally { fs.rmSync(inc, { recursive: true, force: true }); }
});

test('records.export：交给核心导出，回给页面文件名和条数（不带路径）；文件名能拿去下载 / 在文件夹中显示', async () => {
  const dir = tmp('records-export');
  try {
    const s = setup({ exportDir: dir });
    const r = await s.act('records.export');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.result, { name: 'pm-records-20261104T063000Z.jsonl', counts: { facts: 128, episodes: 41, skipped: 3 } });
    assert.equal(s.callsOf('admin.backup.exportRecords').length, 1);
    fs.writeFileSync(path.join(dir, r.body.result.name), '{"type":"header"}\n');
    const t = await s.act('files.ticket', { name: r.body.result.name });
    assert.equal(t.status, 200);
    assert.equal((await s.act('files.reveal', { name: r.body.result.name })).status, 200);
    assert.equal((await s.act('files.ticket', { name: 'pm-recordsx.jsonl' })).status, 400);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('backups 视图（D182）：选人名单每项带 principal（给 AI 的提示词里「我」写成谁），另给她怎么称呼主人', async () => {
  const s = setup();
  const v = await s.view('backups');
  assert.equal(v.status, 200);
  const me = v.body.data.pickable.filter((p) => p.principal);
  assert.deepEqual(me.map((p) => p.name), ['主人']);
  assert.ok(v.body.data.pickable.some((p) => !p.principal && !p.isSelf));
  assert.equal(typeof v.body.data.principalLabel, 'string');
});
