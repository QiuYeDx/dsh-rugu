// D207：对照成员进入时间优化。只用合成记录，区分真正入场与第一次说话。
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeWorld } from './world.js';
import { firstSeen, joinedAfter, newKnowers, audienceCovered } from '../../src/discretion/knowledge.js';

test('D207 完整名单按当时的最新一份判断，同一毫秒后写的名单优先，私下在场不能改变结果', async () => {
  const w = await makeWorld({ name: 'presence-exact' });
  try {
    const { core } = w, a = w.person('甲'), alias = w.person('甲的另一身份'), b = w.person('乙');
    w.link(a, alias);
    const g = w.setting('茶会', 'exactGroup').key, at = w.now();
    w.percept({ settingKey: g, actor: a, at: at - 5 });
    w.presence(g, [w.me, a, b], at, 'exact');
    w.presence(g, [w.me, b], at, 'exact');
    w.presence(g, [w.me], at + 1, 'exact');
    w.presence(g, [w.me, alias], at + 2, 'exact');
    const memo = new Map();
    assert.equal(joinedAfter(core, a, g, at, memo), true);
    assert.equal(joinedAfter(core, b, g, at + 1, memo), false);
    assert.equal(joinedAfter(core, a, g, at + 2, memo), false);
    assert.equal(joinedAfter(core, b, g, at + 2, memo), true);
  } finally { await w.cleanup(); }
});

test('D207 不完整名单严格区分阈值、身份等价、场合和可见性，新的判断能读到新增证据', async () => {
  const w = await makeWorld({ name: 'presence-proof' });
  try {
    const { core } = w, a = w.person('甲'), x = w.person('甲的别名'), b = w.person('乙');
    const c = w.person('丙'), d = w.person('丁'), e = w.person('戊'), f = w.person('己');
    const g = w.setting('茶会', 'group').key, h = w.setting('诗社', 'group').key, at = w.now();
    w.link(a, x);
    w.link(b, c, 'maybe_same');
    w.presence(g, [x, c], at, 'recent-speakers');
    w.percept({ settingKey: h, actor: b, at: at - 5 });
    w.percept({ settingKey: g, actor: b, at: at - 1, visibleTo: 'her-only' });
    w.percept({ settingKey: g, actor: d, at, visibleTo: 'her-only', perceivedIn: h });
    w.percept({ settingKey: g, actor: f, kind: 'utterance', at: at + 10 });
    for (const person of [a, b, c, d, e]) w.percept({ settingKey: g, actor: person, at: at + 10, kind: 'presence' });
    const memo = new Map();
    assert.equal(firstSeen(core, b, g, memo), at + 10);
    assert.equal(joinedAfter(core, a, g, at, memo), false);
    assert.equal(joinedAfter(core, x, g, at - 1, memo), true);
    assert.equal(joinedAfter(core, b, g, at, memo), true);
    assert.equal(joinedAfter(core, c, g, at, memo), false);
    assert.equal(joinedAfter(core, d, g, at, memo), false);
    assert.equal(joinedAfter(core, e, g, at + 9, memo), true);
    assert.equal(joinedAfter(core, e, g, at + 10, memo), false);
    assert.equal(joinedAfter(core, f, g, at, memo), false);
    assert.equal(joinedAfter(core, e, h, at, memo), false);
    w.percept({ settingKey: g, actor: e, at: at - 10 });
    w.percept({ settingKey: g, actor: f, at: at + 2, kind: 'presence' });
    assert.equal(joinedAfter(core, e, g, at, new Map()), false);
    assert.equal(joinedAfter(core, f, g, at, new Map()), true);
  } finally { await w.cleanup(); }
});

test('D207 同一个人的多条记忆只查一次入场上下界，同时保留外发的新成员判断', async () => {
  const w = await makeWorld({ name: 'presence-bounded' });
  try {
    const { core } = w, a = w.person('甲'), b = w.person('乙'), at = w.now();
    const key = w.setting('茶会', 'group').key;
    w.presence(key, [b], at - 1, 'recent-speakers');
    w.percept({ settingKey: key, actor: a, kind: 'presence', at: at + 100 });
    const store = core.store, get = store.get.bind(store);
    const plans = [], memo = new Map();
    store.get = (sql, ...args) => {
      if (/FROM percepts\b/.test(sql) && /actor_entity_id/.test(sql)) {
        plans.push(store.all('EXPLAIN QUERY PLAN ' + sql, ...args).map((r) => r.detail).join(' '));
      }
      return get(sql, ...args);
    };
    for (let i = 0; i < 200; i++) assert.equal(joinedAfter(core, a, key, at + i, memo), i < 100);
    assert.equal(plans.length, 2);
    for (const p of plans) assert.match(p, /USING (?:COVERING )?INDEX percepts_actor\b/);
    const circle = { settings: new Map([[key, at]]), entities: new Set([b]) };
    const audience = { known: true, settingKey: key, members: [w.me, a, b], completeness: 'exact', unknownObservers: false };
    assert.deepEqual(newKnowers(core, circle, audience, new Map()).lateMembers, [a]);
    assert.equal(audienceCovered(core, circle, audience, new Map()), false);
    circle.settings.set(key, at + 100);
    assert.equal(audienceCovered(core, circle, audience, new Map()), true);
  } finally { await w.cleanup(); }
});

test('D207 活跃成员早已发言时短路，复用依据但不共用不同场合的结论', async () => {
  const w = await makeWorld({ name: 'presence-active' });
  try {
    const { core } = w, a = w.person('甲'), at = w.now();
    const g = w.setting('茶会').key, h = w.setting('诗社').key;
    w.percept({ settingKey: g, actor: a, at: at - 1 });
    w.percept({ settingKey: h, actor: a, kind: 'presence', at: at + 1 });
    const db = core.store, get = db.get.bind(db), queries = [];
    db.get = (s, ...args) => {
      if (/\bFROM percepts\b/.test(s) || s.includes('json_each(members_json)')) queries.push(s);
      return get(s, ...args);
    };
    const memo = new Map();
    for (let i = 0; i < 80; i++) assert.equal(joinedAfter(core, a, g, at + i, memo), false);
    assert.equal(queries.length, 1);
    assert.match(queries[0], /MIN\(at\)/);
    assert.equal(joinedAfter(core, a, h, at, memo), true);
    assert.equal(joinedAfter(core, a, h, at + 1, memo), false);
  } finally { await w.cleanup(); }
});
