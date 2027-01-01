// D212。真实临时库和可控模型，不访问外部服务。
import test from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { setTimeout as pause } from 'node:timers/promises';
import { openWorld, platformSeeds, FakeLLM, glancer, readGlanceCard } from '../scenarios/presence-world.js';
import { onPercepts, awaitAddressee, waitForGlances, disposeGlance } from '../../src/discretion/glance.js';

async function fixture(t, config = {}) {
  const calls = [];
  let fail = false, gate;
  const llm = new FakeLLM({ fallback: { glance: async req => {
    calls.push(readGlanceCard(req));
    if (gate) await gate.promise;
    if (fail) throw Error('simulated');
    return glancer()(req);
  } } });
  const w = await openWorld({ seed: platformSeeds()[0], name: 'group-short-burst',
    config: { mode: { byAttributes: { public: 'live', closed: 'live' } },
      discretion: { glance: { groupMergeMs: 800, ...config } } }, llm });
  t.after(async () => { gate?.resolve(); await w.close(); });
  const idle = () => w.core.mods.discretion.glancesIdle(w.core);
  w.say('smallGroup', 'friend', '早上好', { addressed: 'to-her', attention: 'attended' });
  w.say('smallGroup', 'her', '早上好');
  await w.flush();
  await idle();
  calls.length = 0;
  async function send(text, actor = 'friend', addressed = 'ambient', room = 'smallGroup', more = {}) {
    const v = w.say(room, actor, text, { addressed, attention: addressed === 'ambient' ? 'peripheral' : 'attended', ...more });
    await w.flush();
    return w.perceptOf(v);
  }
  return { calls, core: w.core, idle, send,
    state: row => w.core.mods.discretion.glancesOf(w.core, [row.id]).get(row.id),
    freeze: () => (gate = Promise.withResolvers()), fail: v => { fail = v; } };
}

test('D212 普通连发从首句计时，按发言人分卡片，隐私标注仍逐句核对', async t => {
  const w = await fixture(t, { groupMergeMs: 260 });
  const one = await w.send('星期一要体检，别外传');
  const held = w.core.state.discretion.glance.holds;
  const timer = held.get(one.setting_key);
  assert(timer);
  const two = await w.send('我也在', 'other');
  const three = await w.send('记住星期一');
  assert.equal(held.get(one.setting_key), timer);
  assert.equal(w.calls.length, 0);
  await w.idle();
  assert.equal(w.calls.length, 2);
  assert.deepEqual(w.calls.map(c => c.targets.length).sort(), [1, 2]);
  assert(w.calls.every(c => c.targets.every(x => x.who === '他')));
  for (const row of [one, two, three]) assert.equal(w.state(row).state, 'done');
  assert.equal(w.state(one).limit, 'strict');
  assert(w.state(one).quoteOk);
  assert.equal(held.size, 0);
  onPercepts(w.core, one.setting_key, [one, two, three]);
  await w.idle();
  assert.equal(w.calls.length, 2, '重复投递不重看');
});

test('D212 有人叫她、私聊、回想正在等时不吃合并时间', async t => {
  const w = await fixture(t);
  const a = await w.send('先聊一会儿');
  const dm = await w.send('私下问', 'principal', 'to-her', 'oneOnOne');
  assert.equal(w.calls.length, 1);
  assert(w.calls[0].oneOnOne);
  assert.equal(w.state(dm).state, 'done');
  const direct = await w.send('你怎么看', 'other', 'mentions-her');
  assert.equal(w.calls[1].targets[0].text, '你怎么看');
  await w.idle();
  assert.equal(w.state(a).state, 'done');
  assert.equal(w.state(direct).state, 'done');
  const waiting = await w.send('后面这句呢');
  assert.equal(await awaitAddressee(w.core, waiting.id, 300), 'done');
  const last = await w.send('再看一眼');
  await waitForGlances(w.core, [last.id], 300);
  assert.equal(w.state(last).state, 'done');
  assert.equal(w.core.state.discretion.glance.holds.size, 0);
});

test('D212 回填、重放、没有新感知不重试失败；有合格的新句仍带上旧失败', async t => {
  const w = await fixture(t);
  w.fail(true);
  const row = await w.send('这句还没看成', 'friend', 'to-her');
  await w.idle();
  assert.equal(w.state(row).state, 'failed');
  w.fail(false);
  for (const batch of [[], [row], [{ ...row, historical: true }]]) onPercepts(w.core, row.setting_key, batch);
  await w.idle();
  assert.equal(w.calls.length, 1);
  await w.send('有下一句了', 'friend', 'to-her');
  await w.idle();
  assert.equal(w.calls.length, 2);
  assert.equal(w.state(row).state, 'done');
});

test('D212 两个前台等待同一句，超时或撤销立即移除各自的监听，不取消另一方或后台任务', async t => {
  const w = await fixture(t);
  const gate = w.freeze();
  const row = await w.send('有后续');
  const st = w.core.state.discretion.glance;
  const ac = new AbortController();
  const first = awaitAddressee(w.core, row.id, 500, ac.signal);
  const second = awaitAddressee(w.core, row.id, 500);
  ac.abort();
  assert.equal(await first, 'timeout');
  assert.equal(getEventListeners(ac.signal, 'abort').length, 0);
  assert.equal(st.waiters.length, 1);
  assert(st.urgent.has(row.id));
  await waitForGlances(w.core, [row.id], 10);
  assert.equal(st.waiters.length, 1);
  gate.resolve();
  assert.equal(await second, 'done');
  assert.equal(w.calls.length, 1);
  assert.equal(st.waiters.length, 0);
  assert.equal(st.urgent.size + st.claims.size, 0);
});

test('D212 关闭合并及释放正在等待的批次', async t => {
  const off = await fixture(t, { groupMergeMs: 0 });
  await off.send('立刻');
  assert.equal(off.calls.length, 1);
  const w = await fixture(t, { groupMergeMs: 100 });
  const row = await w.send('这批正在等');
  const wait = w.idle();
  disposeGlance(w.core);
  await wait;
  await pause(140);
  assert.equal(w.calls.length, 0);
  assert.equal(w.state(row).state, 'pending');
});
