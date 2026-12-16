// 主人在管理页定的规则真的管用（D187）。真模块 + 替身端口 + 假平台；内容是编的。规则一律走 admin.rules.add，用管理页表单提交的那种形状：
// 以前的测试直接写表、用的是另一种字段名，所以「某人的事别提」「别告诉谁」从来没生效也没测出来。
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeWorld, HOUR, appraiseReply } from './recall-world.js';
import { opaqueFrom } from '../../src/contract/ids.js';

const VAGUE = '他最近有点变动';

async function world(t, name) {
  const w = await makeWorld(`rule-${name}`, { appraise: appraiseReply({ verdict: 'share', vague: VAGUE, sens: 0.1, limit: 'none' }), extract: (req, p) => {
    const m = p.msgs.find((x) => x.text.includes('换工作'));
    return m ? [{ type: 'narrative', text: '有人说他准备换工作。' }, { type: 'fact', id: 'f1', subjects: [m.who], speaker: m.who, asserter: m.who, certainty: 'stated', predicate: '工作',
      text: '他准备换工作', kind_hint: 'state', imp: 6, msgRefs: [m.code], quote: m.text, confidence: 0.9, sensitivity: 0.3, norm: { attribute: '工作' } }] : [{ type: 'narrative', text: '大家聊了聊天气。' }];
  } });
  t.after(() => w.cleanup());
  const { core } = w;
  for (const [key, label] of [['gA', '群A'], ['gB', '群B'], ['gC', '群C']]) {
    const d = structuredClone(w.fp.settings.smallGroup.descriptor);
    const id = opaqueFrom('rule', 'setting', key);
    Object.assign(d, { id, label, capabilities: { preSendGate: true, canHold: false } });
    d.audience = { ...d.audience, size: 30, entry: 'invite', unknownObservers: true, membersKnown: 'recent-speakers' };
    d.disclosure = { ...d.disclosure, visibleTo: 'members', persistence: 'logged' };
    w.fp.settings[key] = { id, descriptor: d };
    w.fp.sink.describe(structuredClone(d));
  }
  w.say('gA', 'friend', '我准备换工作');
  w.say('gA', 'stranger', '好呀');
  await w.settle();
  // 另一段：他也在，只是插了句话，聊的不是他的事
  w.clock.advance(2 * HOUR);
  w.say('gA', 'stranger', '今天天气真好');
  w.say('gA', 'friend', '是啊');
  await w.settle();
  w.say('gB', 'other', '我也在');          // other 在群 B，不在群 C
  w.clock.advance(HOUR);
  const [fact] = core.store.all('SELECT id FROM assertions ORDER BY id').map((r) => r.id);
  core.store.run("UPDATE flow_norms SET attribute = '工作' WHERE owner_kind = 'assertion' AND owner_id = ?", fact);
  const eps = core.store.all("SELECT id FROM episodes WHERE ep_kind = 'event' ORDER BY id").map((r) => r.id);
  const units = { fact: ['a', 'assertion', fact], episode: ['e', 'episode', eps[0]], weather: ['e', 'episode', eps[1]] };
  w.look = async (where, asker = 'stranger') => {
    const target = core.mods.discretion.targetFor(core, { settingKey: w.key(where), homeSettingKey: w.key(where), sessionId: null, triggerEntityId: w.entityOf(asker), mode: 'deliberate', at: w.clock.now() });
    const out = {};
    for (const [k, [p, kind, id]] of Object.entries(units)) {
      const [g] = await core.mods.discretion.gate(core, [{ ref: `${p}${id}`, mref: { kind, id } }], target, { mode: 'deliberate', deadlineMs: 800 });
      out[k] = !g ? '—' : g.verdict === 'share_vague' ? '大概' : 'ok';
    }
    return out;
  };
  w.rule = (target, value) => w.pm.admin.rules.add({ kind: 'disclosure', target, value, createdBy: 'owner', at: w.clock.now() });
  for (const g of ['gB', 'gC']) w.say(g, 'stranger', '在吗');
  assert.deepEqual(await w.look('gB'), { fact: 'ok', episode: 'ok', weather: 'ok' }, '没有规则时都说得出来（不然下面的断言没有意义）');
  return w;
}

test('「某人的事别提」：别的群里不提他的事，他只是插了句话的那段照常；当时在场的人面前、主人自己问起照常；撤了就恢复', async (t) => {
  const w = await world(t, 'person');
  const id = w.rule({ entityId: w.entityOf('friend') }, { restriction: 'strict' });
  assert.deepEqual(await w.look('gB'), { fact: '—', episode: '—', weather: 'ok' });
  assert.deepEqual(await w.look('gA'), { fact: 'ok', episode: 'ok', weather: 'ok' }, '那里的人当时都听到了，不算往外说');
  w.say('oneOnOne', 'principal', '在吗');
  assert.equal((await w.look('oneOnOne', 'principal')).fact, 'ok', '和「隐藏」一样，主人自己问得到');
  w.core.mods.admin.revokeRule(w.core, id, { at: w.clock.now() });
  assert.equal((await w.look('gB')).fact, 'ok');
});

test('「某人的事最多说个大概」', async (t) => {
  const w = await world(t, 'soft');
  w.rule({ entityId: w.entityOf('friend') }, { restriction: 'soft' });
  assert.deepEqual(await w.look('gB'), { fact: '大概', episode: '大概', weather: 'ok' });
});

test('「别告诉谁」：他在的地方不说，他不在的照常；按某人、按某类事都一样，不会反过来变成放行', async (t) => {
  for (const by of ['entity', 'attribute']) {
    const w = await world(t, `deny-${by}`);
    w.rule(by === 'entity' ? { entityId: w.entityOf('friend') } : { attribute: '工作' }, { restriction: 'none', deny: [w.entityOf('other')] });
    assert.equal((await w.look('gB')).fact, '—', by);
    assert.equal((await w.look('gC')).fact, 'ok', by);
    const ev = w.core.mods.discretion.stage1(w.core, { kind: 'assertion', id: w.core.store.get('SELECT id FROM assertions').id },
      w.core.mods.discretion.targetFor(w.core, { settingKey: w.key('gC'), homeSettingKey: w.key('gC'), sessionId: null, triggerEntityId: null, at: w.clock.now() }));
    assert.notDeepEqual([ev.decision, ev.rule], ['pass', 'B4'], '只有名单的规则不是「照常说」');
  }
});

test('「在某个场合听到的事别提」：管的是从那里听来的，不是在那里说的', async (t) => {
  const w = await world(t, 'place');
  w.rule({ settingKey: w.key('gA') }, { restriction: 'strict' });
  assert.deepEqual(await w.look('gB'), { fact: '—', episode: '—', weather: '—' });
  assert.deepEqual(await w.look('gA'), { fact: 'ok', episode: 'ok', weather: 'ok' });
});

test('「某类事别提」照旧：在哪儿都不提', async (t) => {
  const w = await world(t, 'kind');
  w.rule({ attribute: '工作' }, { restriction: 'strict' });
  assert.equal((await w.look('gB')).fact, '—');
  assert.equal((await w.look('gA')).fact, '—');
});
