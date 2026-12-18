// 一段经历里只有一点要保密（D186）：人记得整段，只守住那一点。真模块 + 替身端口 + 假平台；内容是编的。
// 形状：朋友在群里约大家周六爬山、带帐篷，顺口说自己在学吹唢呐，叮嘱别往外说。之后在另一个普通群里聊到周末、聊到他。
// 改之前：叮嘱得重，整段经历、那段聊天记录在别的群都想不起来；事后才叮嘱的，反而一点提醒都没有。
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeWorld, HOUR } from './recall-world.js';
import { opaqueFrom } from '../../src/contract/ids.js';
import { guardMemo } from '../../src/discretion/norms.js';
import { limitedPoints, ownLimit, prepareGuardBatch, prepareGuardScan } from '../../src/discretion/points.js';

const REMIND = /其中「他在学吹唢呐」，[^」]*叮嘱过别外传：「这事千万别往外说」。别的照常/;

async function world(t, name, { onSpot = true, appraise } = {}) {
  const w = await makeWorld(`point-${name}`, { ...(appraise ? { appraise } : {}), extract: (req, p) => {
    const out = [];
    for (const m of p.msgs) {
      const f = (id, predicate, text, more) => out.push({ type: 'fact', id, subjects: [m.who], speaker: m.who, asserter: m.who, certainty: 'stated', predicate, text,
        kind_hint: 'state', imp: 6, msgRefs: [m.code], quote: m.text, confidence: 0.9, sensitivity: 0.2, ...more });
      if (m.text.includes('学吹唢呐')) f('f1', '学乐器', '他在学吹唢呐', onSpot ? { norm: { restriction: 'strict', quote: '这事千万别往外说' } } : {});
      if (m.text.includes('爬山')) f('f2', '约好', '他约大家周六去爬山');
    }
    return out.length ? [{ type: 'narrative', text: '大家约了周六去爬山，说好带帐篷，还聊到他在学吹唢呐。' }, ...out] : [];
  } });
  t.after(() => w.cleanup());
  const { core } = w;
  // 两个普通的群：说出去之前还有机会拦，看不全有谁
  for (const [key, label] of [['gA', '群A'], ['gB', '群B']]) {
    const d = structuredClone(w.fp.settings.smallGroup.descriptor);
    const id = opaqueFrom('point', 'setting', key);
    Object.assign(d, { id, label, capabilities: { preSendGate: true, canHold: false } });
    d.audience = { ...d.audience, size: 30, entry: 'invite', unknownObservers: true, membersKnown: 'recent-speakers' };
    d.disclosure = { ...d.disclosure, visibleTo: 'members', persistence: 'logged' };
    w.fp.settings[key] = { id, descriptor: d };
    w.fp.sink.describe(structuredClone(d));
  }
  w.say('gA', 'friend', '周六一起去爬山吧，带上帐篷');
  w.say('gA', 'other', '好呀');
  w.say('gA', 'friend', onSpot ? '我在学吹唢呐，这事千万别往外说' : '我在学吹唢呐');
  w.say('gA', 'other', '哈哈好');
  await w.settle();
  w.clock.advance(2 * HOUR);
  w.friend = w.entityOf('friend');
  w.id = (table, col, word) => core.store.get(`SELECT id FROM ${table} WHERE ${col} LIKE ? ORDER BY id LIMIT 1`, `%${word}%`).id;
  w.units = () => ({ fact: { kind: 'assertion', id: w.id('assertions', 'text', '唢呐') }, hike: { kind: 'assertion', id: w.id('assertions', 'text', '爬山') },
    episode: { kind: 'episode', id: w.id('episodes', 'narrative', '唢呐') }, window: { kind: 'window', id: w.id('raw_windows', 'text', '唢呐') } });
  /** 在某个场合，这几条各自怎么样：'—' 不给，'ok' 照常，'提醒' 带着那一点的提醒，'整条' 整条是叮嘱过的。 */
  w.look = async (where, asker = 'stranger') => {
    w.say(where, asker, '在吗');
    const target = core.mods.discretion.targetFor(core, { settingKey: w.key(where), homeSettingKey: w.key(where), sessionId: null, triggerEntityId: w.entityOf(asker), mode: 'deliberate', at: w.clock.now() });
    const out = {};
    for (const [k, mref] of Object.entries(w.units())) {
      const ref = `${{ assertion: 'a', episode: 'e', window: 'w' }[mref.kind]}${mref.id}`;
      const [g] = await core.mods.discretion.gate(core, [{ ref, mref }], target, { mode: 'deliberate', deadlineMs: 800 });
      const r = g ? core.mods.retrieve.render(core, { ref, mref, P: 1 }, { verdict: g.verdict, vagueText: g.vagueText, at: w.clock.now(), bodyChars: 300, settingKey: w.key(where), label: g.label }).rendered : '';
      out[k] = !g ? '—' : g.verdict === 'share_vague' ? `大概：${g.vagueText}` : REMIND.test(r) ? '提醒' : /叮嘱过别外传/.test(r) ? '整条' : 'ok';
    }
    return out;
  };
  w.later = (restriction = 'strict') => {
    const o = w.say('gA', 'friend', '对了刚才说的唢呐，这事千万别往外说');
    const perceptId = core.store.get('SELECT id FROM percepts WHERE text LIKE ?', '对了刚才说的唢呐%').id;
    core.mods.discretion.applyNormUpdate(core, { target: { kind: 'memory', ref: `a${w.units().fact.id}` }, direction: 'tighten', change: { restriction }, quote: '这事千万别往外说' },
      { speakerEntityId: w.friend, at: w.clock.now(), perceptId });
    return o;
  };
  return w;
}

test('外发批读和逐条核对得到同样的叮嘱，下一次检查立刻看到收紧和解除', async (t) => {
  const w = await world(t, 'batch', { onSpot: false });
  const { fact, episode, window } = w.units();
  function check(expected) {
    const memo = guardMemo();
    prepareGuardBatch(w.core, [episode, window, fact], memo);
    const scan = guardMemo();
    prepareGuardScan(w.core, [episode, window, fact], scan);
    assert.deepEqual(ownLimit(w.core, window, null, scan), ownLimit(w.core, window, null, new Map()));
    for (const m of [episode, window]) {
      const plain = limitedPoints(w.core, m, new Map());
      assert.equal(plain.some((x) => x.ref === `a${fact.id}`), expected);
      assert.deepEqual(limitedPoints(w.core, m, memo), plain);
      assert.deepEqual(limitedPoints(w.core, m, scan), plain);
    }
  }
  check(false);
  w.later();
  check(true);
  w.core.mods.discretion.applyNormUpdate(w.core, { target: { kind: 'memory', ref: `a${fact.id}` }, direction: 'relax', change: { restriction: 'none' } }, { speakerEntityId: w.friend, at: w.clock.now() });
  check(false);
});

test('当场叮嘱得很重：别的群里整段都记得，写清只有哪一点别外传；原来的群照常、不用提醒', async (t) => {
  const w = await world(t, 'spot');
  assert.deepEqual(await w.look('gB'), { fact: '整条', hike: 'ok', episode: '提醒', window: '提醒' });
  assert.deepEqual(await w.look('gA', 'other'), { fact: 'ok', hike: 'ok', episode: 'ok', window: 'ok' });
  const { layers } = await w.ask('gB', 'stranger', '周末大家有什么安排呀，爬山的事');
  const hit = layers.items.filter((i) => /帐篷/.test(i.rendered));
  assert.ok(hit.length, '约爬山那段想得起来');
  for (const i of layers.items.filter((x) => /唢呐/.test(x.rendered))) assert.match(i.rendered, /叮嘱过别外传/, `每一条都带着提醒：${i.rendered}`);
});

test('事后才叮嘱：那段经历、那段聊天记录自动带上提醒（不用一条条改）；轻的也一样；解除了就没有', async (t) => {
  for (const r of ['strict', 'soft']) {
    const w = await world(t, `later-${r}`, { onSpot: false });
    assert.deepEqual(await w.look('gB'), { fact: 'ok', hike: 'ok', episode: 'ok', window: 'ok' });
    w.later(r);
    assert.deepEqual(await w.look('gB'), { fact: '整条', hike: 'ok', episode: '提醒', window: '提醒' }, r);
    w.core.mods.discretion.applyNormUpdate(w.core, { target: { kind: 'memory', ref: `a${w.units().fact.id}` }, direction: 'relax', change: { restriction: 'none' } }, { speakerEntityId: w.friend, at: w.clock.now() });
    assert.deepEqual(await w.look('gB'), { fact: 'ok', hike: 'ok', episode: 'ok', window: 'ok' }, `${r}：他说可以说了`);
  }
});

test('点名不让知道的人就在这里：照旧不进来（代码留的底线）', async (t) => {
  const w = await world(t, 'deny', { onSpot: false });
  w.say('gB', 'other', '我也在');
  w.core.mods.discretion.applyNormUpdate(w.core, { target: { kind: 'memory', ref: `a${w.units().fact.id}` }, direction: 'tighten', change: { restriction: 'strict', deny: [w.entityOf('other')] }, quote: '别告诉他' },
    { speakerEntityId: w.friend, at: w.clock.now() });
  assert.deepEqual(await w.look('gB'), { fact: '—', hike: 'ok', episode: '—', window: '—' });
});

test('任何人都看得到的地方：那件事照旧不提；整段经历交给模型，卡片上写着是哪一点，写一个不带它的大概', async (t) => {
  const cards = [];
  const w = await world(t, 'public', { appraise: (req) => req.messages[0].content.split(/(?=卡片 c\d+)/).filter((c) => /^卡片/.test(c)).map((c, i) => {
    cards.push(c);
    return { id: `c${i + 1}`, flow: '…', judgement: '…', verdict: /其中有人叮嘱过别外传的/.test(c) ? 'share_vague' : 'share', vague: '周末有人约着去爬山', hint: false, sens: 0.1, limit: 'none', reason: '测试' };
  }) });
  const got = await w.look('publicSpace');
  assert.equal(got.fact, '—');
  assert.equal(got.episode, '大概：周末有人约着去爬山');
  const card = cards.find((c) => /带帐篷/.test(c));
  assert.match(card, /其中有人叮嘱过别外传的（只有这几点，别的不用避开）：「他在学吹唢呐」（原话「这事千万别往外说」）/);
});

test('说出去就收不回的地方，叮嘱得轻、评估的模型说能说：照样带着提醒', async (t) => {
  const w = await world(t, 'final', { onSpot: false });
  const d = structuredClone(w.fp.settings.gB.descriptor);
  const id = opaqueFrom('point', 'setting', 'gC');
  Object.assign(d, { id, label: '群C', capabilities: { preSendGate: false, canHold: false } });
  w.fp.settings.gC = { id, descriptor: d };
  w.fp.sink.describe(structuredClone(d));
  w.later('soft');
  assert.deepEqual(await w.look('gC'), { fact: '整条', hike: 'ok', episode: '提醒', window: '提醒' });
});

test('发出去之前的检查只盯那一点：聊爬山不拦，几乎原样说出那件事才拦', async (t) => {
  const w = await world(t, 'guard');
  const sid = 's-point';
  w.pm.sessions.bind({ sessionId: sid, settingId: w.sid('gB'), adapterId: w.fp.namespace, confidence: 'specific' });
  w.say('gB', 'stranger', '周末大家有什么安排呀，爬山的事');
  const ep = w.units().episode;
  // 她的上下文里只有那段经历（照集成层的做法登记注入）
  const target = w.core.mods.discretion.targetFor(w.core, { settingKey: w.key('gB'), homeSettingKey: w.key('gB'), sessionId: sid, triggerEntityId: w.entityOf('stranger'), mode: 'deliberate', at: w.clock.now() });
  const [g] = await w.core.mods.discretion.gate(w.core, [{ ref: `e${ep.id}`, mref: ep }], target, { mode: 'deliberate', deadlineMs: 800 });
  w.pm.sessions.injected({ sessionId: sid, nonce: 'n1', layer: 'recalled', items: [{ id: g.ref, layer: 'recalled', verdict: g.verdict, appraisalRef: g.appraisalRef }], chars: 60, mode: 'live' });
  w.pm.sessions.confirm(sid, 'n1');
  const say = (text) => w.pm.expression.appraise({ channel: { targetSettingId: w.sid('gB'), persistence: 'once' }, text: [text], origin: { path: 'tool', sessionId: sid, homeSettingId: w.sid('gB') } });
  assert.equal((await say('大家约了周六去爬山，说好带帐篷')).verdict, 'speak');
  const hit = await say('他在学吹唢呐');
  assert.equal(hit.verdict, 'reconsider');
  assert.match(hit.reflection, /叮嘱过别外传/);
});

test('提醒一个字都不省：放不下就整条不给，不会只给内容', async (t) => {
  const w = await world(t, 'room');
  const { episode } = w.units();
  const label = { points: [{ text: '他在学吹唢呐', quote: '这事千万别往外说', by: w.friend }] };
  const render = (o) => w.core.mods.retrieve.render(w.core, { ref: `e${episode.id}`, mref: episode, P: 1 }, { verdict: 'share', at: w.clock.now(), label, ...o }).rendered;
  for (const itemChars of [20, 40, 60, 80, 120, 300]) { const r = render({ itemChars }); assert.ok(r === '' || REMIND.test(r), `${itemChars}：${r}`); }
  for (const bodyChars of [4, 20, 300]) assert.match(render({ bodyChars }), REMIND);
  assert.match(render({ bodyChars: 60, outline: true }), REMIND, '「那段时间的经过」里的一行也带');
});

// ── 提醒自己不能把秘密带进来（D187）────────────────────────────────────────
const gateIn = async (w, where, mref, extra = {}) => {
  w.say(where, 'stranger', '在吗');
  const target = { ...w.core.mods.discretion.targetFor(w.core, { settingKey: w.key(where), homeSettingKey: w.key(where), sessionId: null, triggerEntityId: w.entityOf('stranger'), mode: 'deliberate', at: w.clock.now() }), ...extra };
  const ref = `${{ assertion: 'a', episode: 'e', window: 'w', storyline: 's' }[mref.kind]}${mref.id}`;
  const [g] = await w.core.mods.discretion.gate(w.core, [{ ref, mref }], target, { mode: 'deliberate', deadlineMs: 800 });
  return g ? w.core.mods.retrieve.render(w.core, { ref, mref, P: 1 }, { verdict: g.verdict, vagueText: g.vagueText, at: w.clock.now(), bodyChars: 300, settingKey: w.key(where), label: g.label }).rendered : null;
};
/** 给这个群写一条故事线，素材就是那段经历。 */
const storyline = async (w, text) => {
  w.llm.fallback.sleep = (req) => (req.system.includes('故事线') ? [...req.messages[0].content.matchAll(/【(s\d+)】/g)].map((m) => ({ type: 'storyline', setting: m[1], text })) : []);
  await w.core.mods.consolidate.updateStoryline(w.core, w.key('gA'), {});
  return { kind: 'storyline', id: w.core.store.get('SELECT id FROM storylines WHERE setting_key = ?', w.key('gA')).id };
};
const sensitive = (w, sens) => w.core.store.run(`INSERT INTO glances(percept_id, setting_key, state, sens, created_at) SELECT id, setting_key, 'done', ?, ? FROM percepts WHERE text LIKE '%唢呐%'
  ON CONFLICT(percept_id) DO UPDATE SET state = 'done', sens = excluded.sens`, sens, w.clock.now());

test('正文没讲到的那件事，提醒里也不写是什么，只说有件事', async (t) => {
  const w = await world(t, 'unsaid');
  const r = await gateIn(w, 'gB', await storyline(w, '大家约了周六去爬山'));
  assert.match(r, /周六去爬山（其中有件事，[^」]*叮嘱过别外传。别的照常）/);
  assert.doesNotMatch(r, /唢呐/);
});

test('单独拿来都不给的高敏感私事：不会从故事线的提醒里绕出去；正文讲到了就整条不给', async (t) => {
  for (const [text, want] of [['大家约了周六去爬山', /有件事/], ['大家约了爬山，有人在学吹唢呐', null]]) {
    const w = await world(t, `sens-${want ? 'unsaid' : 'said'}`);
    const line = await storyline(w, text);
    assert.ok(await gateIn(w, 'gB', line));
    sensitive(w, 0.9);
    assert.equal(await gateIn(w, 'gB', w.units().fact), null, '那件事自己不给');
    const r = await gateIn(w, 'gB', line);
    if (want) { assert.match(r, want); assert.doesNotMatch(r, /唢呐/); } else assert.equal(r, null);
  }
});

test('一次发到原来的群和公开的地方：卡片上照样写着是哪一点', async (t) => {
  const cards = [];
  const w = await world(t, 'batch', { onSpot: false, appraise: (req) => { cards.push(req.messages[0].content); return [{ id: 'c1', flow: '…', judgement: '…', verdict: 'share_vague', vague: '周末有人约着去爬山', hint: false, sens: 0.1, limit: 'none', reason: '测试' }]; } });
  w.later('strict');
  w.say('gA', 'friend', '嗯');
  await gateIn(w, 'gA', w.units().episode, { batchTargets: [w.core.mods.discretion.audienceOf(w.core, w.key('publicSpace'), w.clock.now())] });
  assert.match(cards.join(''), /其中有人叮嘱过别外传的[^\n]*他在学吹唢呐/);
});
