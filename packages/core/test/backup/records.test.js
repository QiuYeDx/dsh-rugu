// 能编辑的记录（D181）：现在有效的事实和经历，一行一条 ImportRecord（导入记忆认的格式），第一行是 header。
// 被取代的、被藏起来的、只关于她自己的、「今天到目前为止」的小结不导；人写名字；规范里的「只能告诉谁」也写名字；只留最近三份。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createBackupCore, quietMods, seedSetting, seedEntity, seedAssertion, seedEpisode } from './harness.js';
import { validateImportRecords } from '../../src/contract/validate.js';
import { exportDir } from '../../src/backup/util.js';
import { HOUR } from '../fakes/index.js';

const run = (name, fn) => async () => {
  const h = await createBackupCore({ name, mods: quietMods() });
  try { await fn(h.core, h); } finally { await h.cleanup(); }
};
const readLines = (file) => fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

test('exportRecords：header + 现在有效的事实和经历；被取代、被藏、只关于她自己的不导；每条都过 ImportRecord 契约', run('records-export', async (core) => {
  const sk = seedSetting(core, { label: '旧同学群' });
  const ming = seedEntity(core, { name: '阿明' });
  const jie = seedEntity(core, { name: '阿杰' });
  const self = seedEntity(core, { name: '她', isSelf: 1 });
  const keep = seedAssertion(core, { text: '阿明在杭州读研', subjects: [ming], speaker: jie, settingKey: sk });
  const newer = seedAssertion(core, { text: '阿明毕业了', subjects: [ming] });
  seedAssertion(core, { text: '阿明还在读书', subjects: [ming], supersededBy: newer });
  const hidden = seedAssertion(core, { text: '阿明欠了钱', subjects: [ming] });
  core.store.run("INSERT INTO suppressions(owner_kind, owner_id, state, by, at) VALUES ('assertion', ?, 'hidden', 'owner', ?)", hidden, core.now());
  seedAssertion(core, { text: '她喜欢下雨天', subjects: [self] });
  core.store.run("UPDATE flow_norms SET restriction = 'strict', allow_json = ? WHERE owner_kind = 'assertion' AND owner_id = ?", JSON.stringify([jie]), keep);
  seedEpisode(core, { settingKey: sk, narrative: '阿明和阿杰一起去爬山', participants: [ming, jie, self] });
  const sum = seedEpisode(core, { settingKey: sk, narrative: '今天大家在聊游戏', participants: [ming] });
  core.store.run("UPDATE episodes SET ep_kind = 'summary' WHERE id = ?", sum);

  const r = await core.mods.backup.exportRecords(core, {});
  assert.match(path.basename(r.path), /^pm-records-\d{8}T\d{6}Z\.jsonl$/);
  assert.equal(path.dirname(r.path), exportDir(core));
  const lines = readLines(r.path);
  assert.equal(lines[0].type, 'header');
  assert.equal(lines[0].format, 'rugu-records');
  const recs = lines.slice(1);
  assert.deepEqual(r.counts, { facts: 2, episodes: 1, skipped: 2 });
  assert.deepEqual(recs.map((x) => x.text).sort(), ['阿明和阿杰一起去爬山', '阿明在杭州读研', '阿明毕业了'].sort());
  const k = recs.find((x) => x.text === '阿明在杭州读研');
  assert.deepEqual(k.subjects, ['阿明']);
  assert.equal(k.sourceMeta.speaker, '阿杰');
  assert.equal(k.sourceMeta.settingLabel, '旧同学群');
  assert.deepEqual(k.norm, { restriction: 'strict', scope: { allow: ['阿杰'] } }, '只能告诉谁写名字');
  assert.deepEqual(recs.find((x) => x.text.includes('爬山')).subjects, ['阿明', '阿杰'], '她自己不写进主体');
  assert.ok(!JSON.stringify(recs).includes(`"id"`), '不带内部编号');
  assert.equal(validateImportRecords(recs).ok, true);
}));

test('exportRecords：空库只有 header；轮转只留最近三份，不动每月的 JSONL', run('records-rotate', async (core, h) => {
  const first = await core.mods.backup.exportRecords(core, {});
  assert.equal(readLines(first.path).length, 1);
  const month = path.join(exportDir(core), 'pm-export-20200101T000000Z.jsonl');
  fs.writeFileSync(month, '{}\n');
  for (let i = 0; i < 4; i += 1) { h.ports.clock.advance?.(HOUR); await core.mods.backup.exportRecords(core, {}); }
  await core.mods.backup.rotate(core);
  const left = fs.readdirSync(exportDir(core));
  assert.equal(left.filter((f) => f.startsWith('pm-records-')).length, 3);
  assert.ok(left.includes(path.basename(month)));
  assert.ok(!left.includes(path.basename(first.path)), '最早的那份删了');
}));
