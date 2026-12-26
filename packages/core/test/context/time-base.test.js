// D198：记录生成时刻、跨日缓存与晚到的常驻区。强制过截止点，不依赖真实机器的速度。
import test from 'node:test';
import assert from 'node:assert/strict';
import { validateRecallLayers } from '../../src/contract/index.js';
import { cutGroup } from '../../src/intake/windows.js';
import { render } from '../../src/retrieve/render.js';
import { needsRefresh, refreshResident, swapStaged } from '../../src/context/resident.js';
import { withWorld, percept, episode, GROUP, M } from './world.js';

const sit = { settingId: GROUP, trigger: 'message' };
const recall = (core) => core.mods.context.recall(core, sit, { mode: 'involuntary', deadlineMs: 800, budgetChars: 900 });

test('同一原文窗口跨日重取，日期钟点保持明确，原话中的相对时间原样保留', () => withWorld(async ({ core, w, clock }) => {
  clock.set('2026-12-20T19:13:00+08:00');
  percept(core, w, { actor: w.ids.ming, text: '今晚放纸船' });
  cutGroup(core, w.key(GROUP), 'setting-audience', { at: clock.now(), force: true });
  w.candidates = [{ ref: 'w1', P: 0.95 }];
  for (const iso of ['2026-12-20T20:15:00+08:00', '2026-12-21T18:49:00+08:00']) {
    clock.set(iso);
    percept(core, w, { actor: w.ids.ming, addressed: 'to-her', text: '纸船呢' });
    const r = await recall(core);
    const row = r.items.find((i) => i.id === 'w1');
    assert.match(row.rendered, /^（12\/20 19:13，在这里看到的）\[12-20 19:13\].*今晚放纸船/);
    assert.deepEqual(r.timeBase, { at: Date.parse(iso), tzOffsetMin: 480 });
    assert.deepEqual(validateRecallLayers(r).value.timeBase, r.timeBase);
    const opened = await core.mods.context.look(core, sit, { open: 'w1', deadlineMs: 800 });
    assert.ok(opened.items.some((i) => i.id === 'w1'));
    assert.deepEqual(opened.timeBase, r.timeBase);
  }
}, { mods: { retrieve: { render }, worker: { enqueueEmbed() {} } } }));

test('同日缓存与召回失败退路按原始时刻标注，跨过配置时区的午夜后不复用', () => withWorld(async ({ core, w, clock }) => {
  clock.set('2026-12-31T23:56:00-03:30');
  const at = clock.now();
  percept(core, w, { actor: w.ids.ming, addressed: 'to-her' });
  w.candidates = ['a1'];
  w.texts.set('a1', '今天试纸船');
  const r = await recall(core);
  const cached = () => core.mods.context.recallCached(core, sit);
  clock.minutes(2);
  w.throws['discretion.targetFor'] = true;
  for (const hit of [cached(), await recall(core)]) {
    assert.deepEqual(hit.items, r.items);
    assert.deepEqual(hit.timeBase, { at, tzOffsetMin: -210 });
  }
  clock.minutes(2);
  assert.deepEqual(cached().items, []);
  assert.deepEqual((await recall(core)).items, []);
}, { config: { time: { tzOffsetMin: -210 } } }));

test('过午夜后即使缓存仍在十分钟内，精确命中也不能返回旧文案', () => withWorld(async ({ core, w, clock }) => {
  clock.set('2026-12-20T23:58:00+08:00');
  percept(core, w, { actor: w.ids.ming, addressed: 'to-her' });
  w.candidates = ['a1'];
  await recall(core);
  assert.ok(core.mods.context.recallCached(core, sit).items.length);
  clock.minutes(4);
  assert.deepEqual(core.mods.context.recallCached(core, sit).items, []);
}));

test('前晚超时暂存的常驻区，次日真实消息按当天重新渲染', () => withWorld(async ({ core, w, clock }) => {
  const key = w.key(GROUP);
  clock.set('2026-12-20T20:15:00+08:00');
  episode(core, w, { kind: 'diary', at: clock.now() - 52 * M, title: '纸船' });
  await refreshResident(core, key);
  core.mods.context.markResidentDirty(core, key);
  await refreshResident(core, key, { stageAfter: -1 });
  assert.ok(core.state.context.staged.has(key));
  clock.set('2026-12-21T18:49:00+08:00');
  percept(core, w, { actor: w.ids.ming, addressed: 'to-her' });
  await recall(core);
  assert.match(core.mods.context.resident(core, GROUP).text, /昨天晚上 19:13/);
  assert.equal(core.state.context.staged.has(key), false);
}, { mods: { retrieve: { render } } }));

test('次日第一条消息刷新出错时只给基础内容，不把前晚的相对时间再次送出', () => withWorld(async ({ core, w, clock }) => {
  const key = w.key(GROUP);
  clock.set('2026-12-20T20:15:00+08:00');
  episode(core, w, { kind: 'diary', at: clock.now() - 52 * M, title: '纸船' });
  await refreshResident(core, key);
  const resident = () => core.mods.context.resident(core, GROUP);
  assert.ok(resident().itemIds.length);
  clock.set('2026-12-21T00:02:00+08:00');
  percept(core, w, { actor: w.ids.ming, addressed: 'to-her' });
  w.throws['discretion.targetFor'] = true;
  await recall(core);
  assert.deepEqual(resident().itemIds, []);
  assert.doesNotMatch(resident().text, /纸船/);
  assert.ok(needsRefresh(core, key));
  w.throws['discretion.targetFor'] = false;
  await recall(core);
  assert.match(resident().text, /昨天晚上 19:13/);
}, { mods: { retrieve: { render } } }));

test('渲染途中跨过午夜，晚到的常驻区不能直接换入，也不能留到下一次', () => withWorld(async ({ core, w, clock }) => {
  const key = w.key(GROUP);
  for (const [day, opt] of [[20, {}], [21, { stageAfter: -1 }]]) {
    core.state.context.resident.delete(key);
    clock.set(`2026-12-${day}T23:59:59+08:00`);
    const pending = refreshResident(core, key, opt);
    clock.set(`2026-12-${day + 1}T00:00:01+08:00`);
    await pending;
    assert.equal(core.state.context.resident.has(key), false);
    assert.equal(core.state.context.staged.has(key), false);
    assert.ok(needsRefresh(core, key));
    await refreshResident(core, key);
    assert.equal(needsRefresh(core, key), false);
  }
}));

test('同日暂存仍能换上，年龄从生成时算，已过期的版本不覆盖当前内容', () => withWorld(async ({ core, w, clock }) => {
  const key = w.key(GROUP);
  const st = core.state.context;
  await refreshResident(core, key);
  const before = st.resident.get(key);
  clock.minutes(1);
  const at = clock.now();
  await refreshResident(core, key, { stageAfter: -1 });
  clock.minutes(5);
  swapStaged(core, key);
  assert.notEqual(st.resident.get(key), before);
  assert.equal(st.resident.get(key).at, at);
  assert.equal(needsRefresh(core, key), false);
  const now = st.resident.get(key);
  await refreshResident(core, key, { stageAfter: -1 });
  clock.minutes(61);
  swapStaged(core, key);
  assert.equal(st.resident.get(key), now);
  assert.ok(needsRefresh(core, key));
}));

test('首次同步读取只给基础内容，不会让正在渲染的完整版本失效', () => withWorld(async ({ core, w }) => {
  const key = w.key(GROUP);
  const p = refreshResident(core, key);
  core.mods.context.resident(core, GROUP);
  assert.equal(core.state.context.resident.get(key).partial, true);
  await p;
  assert.equal(needsRefresh(core, key), false);
}));

test('渲染中或暂存后发生的新修改不会被换入旧版本清除', () => withWorld(async ({ core, w }) => {
  const key = w.key(GROUP);
  const ctx = core.mods.context;
  await refreshResident(core, key);
  for (const during of [true, false]) {
    const p = refreshResident(core, key, { stageAfter: -1 });
    if (during) ctx.markResidentDirty(core, key);
    await p;
    if (!during) ctx.markResidentDirty(core);
    swapStaged(core, key);
    assert.ok(needsRefresh(core, key));
    await refreshResident(core, key);
    assert.equal(needsRefresh(core, key), false);
  }
}));
