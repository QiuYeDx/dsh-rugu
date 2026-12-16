// 印象写好之后证据又变了（D184）。真模块 + 替身端口 + 假平台；内容是编的。
// 形状：朋友在群里说了两件事，夜里写成一段公开印象；之后其中一件被隐藏 / 收紧限制 / 恢复 / 彻底删除。
// 修之前：清空印象时写空文本，entities 拒绝、错误被吞掉，旧印象一直是现在的版本，隐藏了的事从印象里照样说得出去；
// consolidate 的测试用的是会收下空文本的替身，没测出来——所以这里全用真模块，连关口和回想一起看。
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeWorld, HOUR, MINUTE } from './recall-world.js';

const A = '我最近在学吹唢呐';
const B = '我家养了两只猫';
const FACTS = [[A, '唢呐', '学乐器'], [B, '两只猫', '养宠物']];

/** batches：每一批说完就过一晚。w.model：'ok' | 'down' | 'omit'（模型这次不写这个人）。 */
async function world(t, name, batches = [[A, B]]) {
  const w = await makeWorld(`imp-${name}`, { extract: (req, p) => {
    const out = [];
    for (const m of p.msgs) {
      const f = FACTS.find((x) => m.text.includes(x[0]));
      if (f) out.push({ type: 'fact', id: `f${out.length + 1}`, subjects: [m.who], speaker: m.who, asserter: m.who, certainty: 'stated', predicate: f[2],
        text: `他${f[0].slice(1)}`, kind_hint: 'state', imp: 6, msgRefs: [m.code], quote: m.text, confidence: 0.9, sensitivity: 0.2 });
    }
    return out.length ? [{ type: 'narrative', text: '大家聊了聊近况。' }, ...out] : [];
  } });
  t.after(() => w.cleanup());
  const { core } = w;
  w.model = 'ok';
  w.calls = [];
  w.during = null;
  w.llm.fallback.sleep = (req) => {
    if (!req.system.includes('整理对几个人')) return [];
    const text = req.messages.map((m) => m.content).join('\n');
    w.calls.push({ layer: req.system.includes('私下印象') ? 'private' : 'shared', text });
    w.during?.();
    if (w.model === 'down') throw Object.assign(new Error('down'), { code: 'DOWN' });
    if (w.model === 'omit') return [];
    return [...text.matchAll(/【(P\d+)】[^\n]*\n((?:(?!【P)[\s\S])*)/g)].map((m) => ({ type: 'impression', entity: m[1],
      text: `印象标记${FACTS.filter((f) => m[2].includes(f[1])).map((f) => `，${f[1]}`).join('')}` }));
  };
  w.night = async () => { w.clock.advance(13 * HOUR); const r = await core.mods.consolidate.sleep(core, {}); w.clock.advance(HOUR); return r.steps.find((s) => s.name === 'entities'); };
  w.jobs = async (ms = 2 * MINUTE) => { w.clock.advance(ms); return w.pm.maintenance.runJobs({ kinds: ['consolidate.impressions'], maxJobs: 5 }); };
  for (const batch of batches) {
    for (const s of batch) w.say('smallGroup', 'friend', s);
    w.say('smallGroup', 'other', '哈哈厉害');
    await w.settle();
    await w.night();
  }
  w.friend = w.entityOf('friend');
  /** 这个场合走不走「功能优先」那条路（不是公开的、说出去还有机会拦）。 */
  w.open = (where) => w.fp.settings[where].descriptor.capabilities.preSendGate;
  w.ref = (word) => `a${core.store.get('SELECT id FROM assertions WHERE text LIKE ?', `%${word}%`).id}`;
  w.hide = (word) => core.mods.admin.suppress(core, w.ref(word), { state: 'hidden', by: 'owner', at: w.clock.now() });
  w.restore = (word) => core.mods.admin.restore(core, w.ref(word), { by: 'owner', at: w.clock.now() });
  w.tighten = (word, restriction) => core.mods.discretion.applyNormUpdate(core, { direction: 'tighten', target: { kind: 'memory', ref: w.ref(word) },
    change: { restriction }, quote: '这事别往外说' }, { speakerEntityId: w.friend, at: w.clock.now() });
  /** 现在的印象（每层一段）。 */
  w.now = () => Object.fromEntries(core.store.all('SELECT layer, text FROM entity_impressions WHERE entity_id = ? AND is_current = 1', w.friend).map((r) => [r.layer, r.text]));
  w.versions = () => core.store.get('SELECT COUNT(*) AS n FROM entity_impressions WHERE entity_id = ?', w.friend).n;
  w.embedded = () => core.store.all("SELECT DISTINCT e.owner_id AS id, i.is_current AS cur FROM embed_texts e JOIN entity_impressions i ON i.id = e.owner_id WHERE e.owner_kind = 'impression' AND i.entity_id = ?", w.friend).map((r) => r.cur);
  /** 有人问起他时，进到她上下文里的印象。 */
  w.seen = async (where, asker) => {
    w.say(where, 'friend', '早上好');
    const { layers } = await w.ask(where, asker, '他是个什么样的人呀');
    return [...JSON.stringify(layers).matchAll(/印象标记[^"\\（]*/g)].map((m) => m[0]).join('|');
  };
  /** 那段印象后面有没有写清是哪一点被叮嘱过（D186）。 */
  w.reminded = async (where, asker) => {
    const { layers } = await w.ask(where, asker, '他是个什么样的人呀');
    return layers.items.some((i) => /印象标记/.test(i.rendered) && /其中「他最近在学吹唢呐」，[^」]*叮嘱过别外传。别的照常/.test(i.rendered));
  };
  w.calls.length = 0;
  return w;
}

test('唯一的证据被隐藏：印象当场停用，哪个群都不再说；历史留着，不调模型', async (t) => {
  const w = await world(t, 'only', [[A]]);
  assert.match(w.now().shared, /唢呐/);
  assert.match(await w.seen('workGroup', 'stranger'), /唢呐/, '隐藏之前说得出来（不然下面的断言没有意义）');
  w.hide('唢呐');
  assert.deepEqual(w.now(), {});
  assert.equal(w.versions(), 1, '历史版本留着');
  assert.deepEqual(w.embedded(), [], '嵌入删了，搜不到');
  assert.equal(await w.seen('smallGroup', 'other'), '');
  assert.equal(await w.seen('workGroup', 'stranger'), '');
  assert.equal((await w.jobs()).failed, 0);
  await w.night();
  assert.deepEqual(w.now(), {});
  assert.equal(w.calls.length, 0, '没有可写的，不调模型');
  assert.equal((await w.night()).skipped, 'nothing-new', '不再每晚重复');
});

test('有干净的旧版：当场退回它；一分钟后只重写这一个人，连着隐藏只排一个任务', async (t) => {
  const w = await world(t, 'revert', [[B], [A]]);
  assert.match(w.now().shared, /唢呐/);
  w.hide('唢呐');
  assert.equal(w.now().shared, '印象标记，两只猫', '退回没用过那件事的旧版');
  assert.deepEqual(w.embedded(), [1], '嵌入跟着换');
  assert.equal(await w.seen('workGroup', 'stranger'), '印象标记，两只猫');
  w.hide('两只猫');
  assert.deepEqual(w.now(), {}, '旧版也不干净了就停用');
  w.restore('两只猫');
  assert.equal(w.core.store.get("SELECT COUNT(*) AS n FROM jobs WHERE kind = 'consolidate.impressions' AND status = 'queued'").n, 1);
  assert.deepEqual(await w.jobs(), { ran: 1, failed: 0 });
  assert.ok(w.calls.length >= 1 && w.calls.every((c) => !c.text.includes('唢呐')));
  assert.equal(w.now().shared, '印象标记，两只猫');
  assert.deepEqual(await w.jobs(), { ran: 0, failed: 0 }, '写好了就不再排');
});

test('没有干净的旧版：先停用，一分钟后重写好，不等夜里', async (t) => {
  const w = await world(t, 'rewrite');
  w.hide('唢呐');
  assert.deepEqual(w.now(), {});
  assert.equal((await w.jobs(30_000)).ran, 0, '等一会儿，好把连着的几条合成一次');
  assert.deepEqual(await w.jobs(), { ran: 1, failed: 0 });
  assert.equal(w.calls.length, 1);
  assert.equal(w.now().shared, '印象标记，两只猫');
  assert.equal(await w.seen('workGroup', 'stranger'), '印象标记，两只猫');
});

test('有人后来叮嘱「别外传」：印象照旧、整段都记得；原来的群照常，别的群后面写清只有哪一点别外传（D186）；不调模型', async (t) => {
  const w = await world(t, 'tighten');
  w.tighten('唢呐', 'strict');
  assert.match(w.now().shared, /唢呐/, '不撤');
  assert.match(await w.seen('smallGroup', 'other'), /唢呐/, '大家当场都听到了，照常');
  assert.equal(await w.reminded('smallGroup', 'other'), false, '都听到过的人面前不用提醒');
  if (w.open('workGroup')) {
    assert.match(await w.seen('workGroup', 'stranger'), /唢呐.*两只猫/, '整段都记得');
    assert.equal(await w.reminded('workGroup', 'stranger'), true);
  } else assert.equal(await w.seen('workGroup', 'stranger'), '', '说出去就收不回的地方：替身模型没写含糊版本，不给');
  assert.equal((await w.jobs()).ran, 0);
  assert.equal(w.calls.length, 0);
  // 解除了：提醒自动没有，不用重写
  w.core.mods.discretion.applyNormUpdate(w.core, { direction: 'relax', target: { kind: 'memory', ref: w.ref('唢呐') }, change: { restriction: 'none' } }, { speakerEntityId: w.friend, at: w.clock.now() });
  assert.equal(await w.reminded('workGroup', 'stranger'), false);
  assert.match(await w.seen('workGroup', 'stranger'), /唢呐/);
});

test('唯一的证据收紧：私下的那层写好了，公开的那层才停用', async (t) => {
  const w = await world(t, 'tighten-only', [[A]]);
  w.tighten('唢呐', 'strict');
  await w.night();
  assert.deepEqual(w.now(), { private: '印象标记，唢呐' });
  assert.equal((await w.night()).skipped, 'nothing-new');
});

test('模型不可用、模型没写这个人：旧的都不会留着；失败的下次再来', async (t) => {
  const w = await world(t, 'down');
  w.hide('唢呐');
  w.model = 'down';
  assert.deepEqual(await w.jobs(), { ran: 0, failed: 1 });
  assert.deepEqual(w.now(), {});
  await w.night();
  assert.deepEqual(w.now(), {}, '那晚也没写成');
  w.model = 'ok';
  await w.night();
  assert.equal(w.now().shared, '印象标记，两只猫', '没有新的事实也会补写');

  const o = await world(t, 'omit');
  o.hide('唢呐');
  o.model = 'omit';
  await o.jobs();
  assert.deepEqual(o.now(), {});
  assert.equal((await o.jobs()).ran, 0, '不一分钟一次地反复问');
  await o.night();
  await o.night();
  const n = o.calls.length;
  assert.equal((await o.night()).skipped, 'nothing-new');
  assert.equal(o.calls.length, n, '一共问过三次还是不写，就不再问了');

  const b = await world(t, 'omit-once');
  b.hide('唢呐');
  b.model = 'omit';
  await b.jobs();
  b.model = 'ok';
  await b.night();
  assert.equal(b.now().shared, '印象标记，两只猫', '漏写一次不会一直空着（D187）');
  const m = b.calls.length;
  assert.equal((await b.night()).skipped, 'nothing-new');
  assert.equal(b.calls.length, m, '写好了就从名单上划掉');
});

test('写印象的中间又隐藏了一条：这次的不写，接着重来', async (t) => {
  const w = await world(t, 'race');
  w.hide('唢呐');
  w.during = () => { w.during = null; w.hide('两只猫'); };
  await w.jobs();
  assert.deepEqual(w.now(), {}, '模型看到过那件事，写回来的不能用');
  w.restore('两只猫');
  await w.night();
  assert.equal(w.now().shared, '印象标记，两只猫');
});

test('恢复：还没重写就当场换回来；重写过的夜里写回去', async (t) => {
  const w = await world(t, 'restore');
  const before = w.now().shared;
  w.hide('唢呐');
  assert.deepEqual(w.now(), {});
  w.restore('唢呐');
  assert.equal(w.now().shared, before);
  assert.match(await w.seen('workGroup', 'stranger'), /唢呐/);
  w.hide('唢呐');
  await w.jobs();
  assert.equal(w.now().shared, '印象标记，两只猫');
  w.restore('唢呐');
  assert.equal(w.now().shared, '印象标记，两只猫', '不换回更旧的');
  await w.night();
  assert.match(w.now().shared, /唢呐/);
});

test('彻底删除：印象跟着删，尽快从剩下的事实重写（原来要等有了新的事实）', async (t) => {
  const w = await world(t, 'purge');
  await w.core.mods.admin.purge(w.core, [w.ref('唢呐')], { by: 'owner', at: w.clock.now() });
  assert.deepEqual(w.now(), {});
  assert.deepEqual(await w.jobs(), { ran: 1, failed: 0 });
  assert.equal(w.now().shared, '印象标记，两只猫');
});

test('升级：以前版本留下来的（隐藏、收紧时没处理，夜里还以为看过了），启动时当场处理', async (t) => {
  const w = await world(t, 'legacy');
  const { core } = w;
  const id = Number(w.ref('唢呐').slice(1));
  w.clock.advance(MINUTE);
  core.store.run("INSERT INTO suppressions(owner_kind, owner_id, state, by, at) VALUES ('assertion', ?, 'hidden', 'owner', ?)", id, w.clock.now() - 20 * HOUR);
  assert.match(w.now().shared, /唢呐/, '旧版本的样子');
  await core.reopen(async () => {});
  assert.deepEqual(w.now(), {});
  assert.deepEqual(await w.jobs(), { ran: 1, failed: 0 });
  assert.equal(w.now().shared, '印象标记，两只猫');

});
