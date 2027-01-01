import test from 'node:test';
import assert from 'node:assert/strict';
import { makeWorld } from './world.js';
import { matchSync } from '../../src/discretion/told.js';
import { features, overlapScore } from '../../src/discretion/match.js';
import { JOB_TOLD_SCAN } from '../../src/discretion/index.js';
import { runJobs } from '../../src/maintenance.js';

const match = (w, g, text, facts, verdict = 'share') => matchSync(w.core, { text, setting_key: g.key },
  new Map(facts.map((mref) => [w.ref(mref), { mref, verdict }])), new Map()).matched;

test('仅叫名字、重复昵称或共同出现多人不登记，发前审查仍使用原始名字', async () => {
  const w = await makeWorld({ name: 'return-names' });
  try {
    const a = w.person('明澈'), b = w.person('小禾');
    const g = w.setting('读书群');
    const facts = Array.from({ length: 64 }, (_, i) =>
      w.assertion({ text: '明澈约小禾去东湖划船取票' + i, subjects: [a, b] }));
    for (const msg of ['明澈', '明澈，明澈', '明澈最近忙吗', '小禾和明澈你们好']) {
      assert.deepEqual(match(w, g, msg, facts), []);
    }
    const m = new Map();
    const f = (t) => features(w.core, t, { memo: m });
    assert.ok(overlapScore(w.core, f('明澈最近忙吗'), f('明澈准备出门'), { memo: m }) >= 2);
    const body = '明澈约小禾去东湖划船取票';
    assert.equal(match(w, g, body, facts)[0]?.level, 'full');
    assert.equal(match(w, g, body, facts, 'share_vague')[0]?.level, 'vague');
  } finally { await w.cleanup(); }
});

test('同一名字指向多个身份，不能凭名字讲全、扩充知情圈或结清意图', async () => {
  const w = await makeWorld({ name: 'return-ambiguous' });
  try {
    const g = w.setting('甲群');
    const ids = [w.person('阿蓝'), w.person('阿蓝'), w.person('阿蓝')];
    const guest = w.person('路人');
    const facts = ids.map((id) => w.assertion({ text: '阿蓝下周三去看花展', subjects: [id] }));
    assert.deepEqual(match(w, g, '阿蓝今天的作业写完了', facts), []);
    assert.deepEqual(match(w, g, '阿蓝下周三去看花展', facts).map((m) => m.level), ids.map(() => 'vague'));
    const db = w.core.store;
    db.run(`INSERT INTO intentions(target_entity_id,act,text,origin,state,formed_at,created_at,updated_at)
            VALUES (?,'提醒','阿蓝下周三去看花展','self-care','armed',?,?,?)`, ids[0], w.now(), w.now(), w.now());
    w.session('s', g.key, { ledger: facts.map((f) => w.ref(f)) });
    const pid = w.percept({ text: '阿蓝下周三去看花展', actor: w.me, settingKey: g.key, presence: [w.me, guest, ids[0]], sessionId: 's' });
    w.D.onSelfUtterance(w.core, db.get('SELECT * FROM percepts WHERE id=?', pid));
    await runJobs(w.core, { kinds: [JOB_TOLD_SCAN] });
    assert.equal(db.get("SELECT count(*) n FROM told_log WHERE level='full'").n, 0);
    assert.equal(db.get("SELECT count(*) n FROM known_by WHERE basis='told_by_her'").n, 0);
    assert.equal(w.calls.executions.length, 0);
  } finally { await w.cleanup(); }
});

test('数字昵称不能泄漏为内容，真实数字与别名、指代替换仍支持复述', async () => {
  const w = await makeWorld({ name: 'return-alias' });
  try {
    const id = w.person('小雪１２３４');
    const g = w.setting('社团');
    w.core.store.run('INSERT INTO entity_names(entity_id,text_raw,text_norm,first,last) VALUES (?,?,?,?,?)',
      id, '秋霜', '秋霜', w.now(), w.now());
    const f = w.assertion({ text: '小雪１２３４预约周末坐船去东湖取票', subjects: [id] });
    assert.deepEqual(match(w, g, '小雪１２３４今天睡得好吗', [f]), []);
    assert.equal(match(w, g, '秋霜预约周末坐船去东湖取票', [f])[0]?.level, 'full');
    assert.equal(match(w, g, '她预约周末坐船去东湖取票', [f])[0]?.level, 'full');
    const detail = w.assertion({ text: '秋霜的车票编号 5731 时间 1845 离开后乘坐轮船抵达东湖再买门票' });
    assert.equal(match(w, g, '秋霜 5731 1845', [detail])[0]?.level, 'vague');
  } finally { await w.cleanup(); }
});

test('异步向量和全库词法补查不能把纯人物命中重新记回去', async () => {
  const same = Float32Array.of(1, 0, 0);
  const hit = { ref: '', score: 1 };
  const w = await makeWorld({ name: 'return-async', mods: { worker: {
    embedQuery: async () => ({ vectors: [same], spaceId: 'one' }),
    storedVectors: async () => new Map([[hit.ref, same]]),
    denseSearch: async () => ({ hits: [hit] }),
    lexicalSearch: async () => ({ hits: [hit] }),
  } } });
  try {
    const g = w.setting('群'), who = w.person('阿雪');
    const fact = w.assertion({ text: '阿雪看完展览坐轮船离开', subjects: [who] });
    hit.ref = w.ref(fact);
    w.session('s', g.key, { ledger: [hit.ref] });
    const pid = w.percept({ text: '阿雪预订公园门票', actor: w.me, settingKey: g.key, sessionId: 's' });
    const db = w.core.store;
    w.D.onSelfUtterance(w.core, db.get('SELECT * FROM percepts WHERE id=?', pid));
    const ran = await runJobs(w.core, { kinds: [JOB_TOLD_SCAN] });
    assert.equal(ran.ran, 1);
    assert.equal(db.get('SELECT count(*) n FROM told_log').n, 0);
  } finally { await w.cleanup(); }
});
