import test from 'node:test';
import assert from 'node:assert/strict';
import { makeWorld } from './world.js';
import { writeTold } from '../../src/discretion/told.js';

test('同一发言只失效一次相关主体，保留场合、到期和直接记忆边界', async () => {
  const W = await makeWorld({ name: 'told-cache' });
  const db = W.core.store, at = W.now();
  try {
    const a = W.setting('甲'), b = W.setting('乙');
    const who = W.person('河狸'), other = W.person('鹭鸟');
    const what = (person) => W.assertion({ text: '在家种菜', subjects: [person] });
    const rows = Array.from({ length: 48 }, () => ({ mref: what(who), level: 'vague' }));
    const related = what(who);
    const tag = W.assertion({ text: '接到一个来电', subjects: [other], mentions: [who] });
    const impression = db.run("INSERT INTO entity_impressions(entity_id,layer,text,version,built_at) VALUES (?,'shared','印象',1,?)", who, at);
    const seed = (kind, id, setting = a, expires = at + 100, cache = 'key') =>
      Number(db.run(`INSERT INTO appraisals(stage,memory_kind,memory_id,setting_key,cache_key,expires_at,at,verdict)
                    VALUES (2,?,?,?,?,?,?,'share')`, kind, id, setting.key, cache, expires, at).lastInsertRowid);
    const yes = [
      seed('assertion', related.id), seed('entity', who, a, null), seed('impression', Number(impression.lastInsertRowid)),
      seed('assertion', rows[0].mref.id, b), // 直接记忆仍跨场合失效
    ];
    const no = [
      seed('entity', who, b), seed('assertion', related.id, b), seed('assertion', tag.id),
      seed('entity', other), seed('entity', who, a, at + 100, null),
    ];
    const expired = seed('entity', who, a, at - 10);
    const expiry = (id) => db.get('SELECT expires_at FROM appraisals WHERE id=?', id).expires_at;
    const pid = W.percept({ settingKey: a.key, actor: W.me, text: '刚看过菜地' });
    const p = db.get('SELECT * FROM percepts WHERE id=?', pid);
    const run = db.run.bind(db);
    let updates = 0;
    db.run = (sql, ...args) => {
      if (sql.includes('UPDATE appraisals') && sql.includes('assertion_entities')) {
        updates++;
        assert.ok(db.inTransaction);
        assert.ok(db.all('EXPLAIN QUERY PLAN ' + sql, ...args).some((r) => r.detail.includes('appraisals_cache')));
      }
      return run(sql, ...args);
    };
    assert.equal(writeTold(W.core, p, [...rows, rows[0]]), rows.length);
    assert.equal(writeTold(W.core, p, rows), 0);
    assert.equal(updates, 1);
    for (const id of yes) assert.equal(expiry(id), at);
    for (const id of no) assert.equal(expiry(id), at + 100);
    assert.equal(expiry(expired), at - 10);
  } finally { await W.cleanup(); }
});

test('主体失效失败时整批讲述记录和知情圈一起回滚', async () => {
  const W = await makeWorld({ name: 'told-rollback' });
  try {
    const { core } = W, db = core.store, g = W.setting('测试'), a = W.person('甲乙');
    const p = db.get('SELECT * FROM percepts WHERE id=?', W.percept({ settingKey: g.key, actor: W.me, text: '周五去公园' }));
    const mref = W.assertion({ text: p.text, subjects: [a] });
    const run = db.run.bind(db);
    db.run = (sql, ...args) => {
      if (sql.includes('UPDATE appraisals') && sql.includes('assertion_entities')) throw new Error('模拟失效失败');
      return run(sql, ...args);
    };
    assert.throws(() => writeTold(core, p, [{ mref, level: 'full' }]), /模拟失效失败/);
    assert.equal(db.get('SELECT count(*) n FROM told_log').n, 0);
    assert.equal(db.get("SELECT count(*) n FROM known_by WHERE basis='told_by_her'").n, 0);
  } finally { await W.cleanup(); }
});
