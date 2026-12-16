// 故事线、社区摘要写好之后证据又变了（D185）。真模块 + 替身端口 + 假平台；内容是编的。
// 形状：朋友在群里说了两件事，夜里写进这个群的故事线和「大家最近在聊的」；之后其中一件被隐藏 / 收紧 / 恢复 / 彻底删除。
// 修之前：隐藏了的事要等夜里才从里面去掉，那晚模型不可用时故事线一直留着；限制变严完全不跟，照样在别的群说。
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeWorld, HOUR, MINUTE } from './recall-world.js';

const FACTS = [['学吹唢呐', '唢呐', '学乐器'], ['养了两只猫', '两只猫', '养宠物']];
// 替身模型听话：「不要写到」里列的不写
const words = (s) => FACTS.filter((f) => s.replace(/不要写到：.*/g, '').includes(f[1]) && !new RegExp(`不要写到：.*${f[1]}`).test(s)).map((f) => `，${f[1]}`).join('');

/** batches：每一批各是一段经历。w.model：'ok' | 'down' | 'omit'。 */
async function world(t, name, batches = [['我最近和朋友在学吹唢呐'], ['我家养了两只猫']]) {
  const w = await makeWorld(`topic-${name}`, { config: { sleep: { communities: { minMembers: 2 } } }, extract: (req, p) => {
    const out = [];
    let nar = '大家聊了聊近况。';
    const all = [...new Set(p.msgs.map((m) => m.who))];
    for (const m of p.msgs) {
      const f = FACTS.find((x) => m.text.includes(x[0]));
      if (!f) continue;
      nar += `有人说他${f[0]}。`;
      out.push({ type: 'fact', id: `f${out.length + 1}`, subjects: [m.who], mentions: all.filter((x) => x !== m.who), speaker: m.who, asserter: m.who,
        certainty: 'stated', predicate: f[2], text: `他${f[0]}`, kind_hint: 'state', imp: 6, msgRefs: [m.code], quote: m.text, confidence: 0.9, sensitivity: 0.2 });
    }
    return [{ type: 'narrative', text: nar }, ...out];
  } });
  t.after(() => w.cleanup());
  const { core } = w;
  w.model = 'ok';
  w.calls = [];
  w.during = null;
  w.llm.fallback.sleep = (req) => {
    const text = req.messages.map((m) => m.content).join('\n');
    const kind = req.system.includes('故事线') ? 'storyline' : req.system.includes('主题标签') ? 'community' : null;
    if (kind) { w.calls.push({ kind, text }); const f = w.during; w.during = null; f?.(kind); }
    if (w.model === 'down') throw Object.assign(new Error('down'), { code: 'DOWN' });
    if (w.model === 'omit' || !kind) return [];
    if (kind === 'storyline') return [...text.matchAll(/【(s\d+)】((?:(?!【s)[\s\S])*)/g)].map((m) => ({ type: 'storyline', setting: m[1], text: `故事线标记${words(m[2])}` }));
    return [...text.matchAll(/【(c\d+)】((?:(?!【c)[\s\S])*)/g)].map((m) => ({ type: 'community', id: m[1], label: '近况', summary: `主题标记${words(m[2])}` }));
  };
  w.night = async () => { w.clock.advance(13 * HOUR); const r = await core.mods.consolidate.sleep(core, {}); w.clock.advance(HOUR); return r.steps.find((s) => s.name === 'settings'); };
  w.jobs = async (ms = 2 * MINUTE) => { w.clock.advance(ms); return w.pm.maintenance.runJobs({ kinds: ['consolidate.storyline'], maxJobs: 5 }); };
  w.chat = async (batch) => {
    for (const s of batch) w.say('smallGroup', 'friend', s);
    w.say('smallGroup', 'other', '哈哈厉害');
    await w.settle();
  };
  for (const b of batches) await w.chat(b);
  await w.night();
  w.calls.length = 0;
  w.ref = (word) => `a${core.store.get('SELECT id FROM assertions WHERE text LIKE ?', `%${word}%`).id}`;
  w.episode = (word) => `e${core.store.get("SELECT id FROM episodes WHERE ep_kind = 'event' AND narrative LIKE ?", `%${word}%`).id}`;
  w.hide = (ref) => core.mods.admin.suppress(core, ref, { state: 'hidden', by: 'owner', at: w.clock.now() });
  w.restore = (ref) => core.mods.admin.restore(core, ref, { by: 'owner', at: w.clock.now() });
  w.tighten = (ref) => core.mods.discretion.applyNormUpdate(core, { direction: 'tighten', target: { kind: 'memory', ref }, change: { restriction: 'strict' }, quote: '这事别往外说' },
    { speakerEntityId: w.entityOf('friend'), at: w.clock.now() });
  w.story = () => core.store.get('SELECT text FROM storylines WHERE setting_key = ?', w.key('smallGroup'))?.text ?? null;
  w.topics = () => core.store.all('SELECT summary FROM communities WHERE is_current = 1').map((r) => r.summary);
  w.embedded = () => core.store.all("SELECT DISTINCT owner_kind AS k FROM embed_texts WHERE owner_kind IN ('storyline','community') ORDER BY 1").map((r) => r.k);
  /** 有人问起时，进到她上下文里的故事线和主题（那个群的；workGroup 自己也有一条，没有标记词）。 */
  w.seen = async (where, asker) => {
    const { layers } = await w.ask(where, asker, '大家最近在聊什么呀');
    const s = JSON.stringify(layers);
    const told = (word) => layers.items.some((i) => i.rendered.includes(`${word}，`) && /其中「他学吹唢呐」，[^」]*叮嘱过别外传。别的照常/.test(i.rendered));
    return { story: /故事线标记，/.test(s), topic: /主题标记，/.test(s), secret: /标记[^"\\]*唢呐/.test(s), storyReminded: told('故事线标记'), topicReminded: told('主题标记') };
  };
  return w;
}

test('隐藏一条事实：故事线当场清空、一分钟后重写；社区摘要当场停用、夜里重写；都不再讲它', async (t) => {
  const w = await world(t, 'hide');
  assert.equal(w.story(), '故事线标记，唢呐，两只猫');
  assert.deepEqual(w.topics(), ['主题标记，唢呐，两只猫']);
  assert.equal((await w.seen('workGroup', 'stranger')).secret, true, '隐藏之前说得出来（不然下面的断言没有意义）');
  w.hide(w.ref('唢呐'));
  assert.equal(w.story(), '');
  assert.deepEqual(w.topics(), []);
  assert.deepEqual(w.embedded(), [], '嵌入删了，搜不到');
  assert.equal((await w.seen('smallGroup', 'other')).secret, false);
  assert.equal((await w.seen('workGroup', 'stranger')).secret, false);
  w.hide(w.episode('唢呐'));
  assert.equal(w.core.store.get("SELECT COUNT(*) AS n FROM jobs WHERE kind = 'consolidate.storyline' AND status = 'queued'").n, 1, '连着隐藏只排一个');
  assert.deepEqual(await w.jobs(), { ran: 1, failed: 0 });
  assert.equal(w.calls.length, 1);
  assert.equal(w.story(), '故事线标记，两只猫');
  assert.deepEqual(await w.jobs(), { ran: 0, failed: 0 }, '写好了就不再排');
  await w.night();
  assert.deepEqual(w.topics(), ['主题标记，两只猫']);
  const n = w.calls.length;
  await w.night();
  assert.equal(w.calls.length, n, '不再每晚重复');
});

test('隐藏那条消息：一样处理；剩下没有可写的就一直空着，不调模型', async (t) => {
  const w = await world(t, 'percept', [['我最近和朋友在学吹唢呐']]);
  w.hide(`p${w.core.store.get("SELECT id FROM percepts WHERE text LIKE '%唢呐%'").id}`);
  assert.equal(w.story(), '');
  assert.deepEqual(w.topics(), []);
  await w.jobs();
  await w.night();
  assert.equal(w.story(), '');
  assert.equal(w.calls.length, 0);
});

test('模型不可用、模型没写：旧的都不会留着，之后补写', async (t) => {
  const w = await world(t, 'down');
  w.hide(w.ref('唢呐'));
  w.model = 'down';
  assert.deepEqual(await w.jobs(), { ran: 0, failed: 1 });
  await w.night();
  assert.equal(w.story(), '');
  assert.deepEqual(w.topics(), []);
  w.model = 'ok';
  await w.night();
  assert.equal(w.story(), '故事线标记，两只猫', '没有新的经历也会补写');

  const o = await world(t, 'omit');
  o.hide(o.ref('唢呐'));
  o.model = 'omit';
  await o.jobs();
  const n = o.calls.length;
  assert.equal((await o.jobs()).ran, 0, '留给夜里，不一分钟一次地反复问');
  assert.equal(o.calls.length, n);
});

test('写故事线的中间又隐藏了一条：这次的不写，接着重来', async (t) => {
  const w = await world(t, 'race');
  w.during = () => w.hide(w.ref('唢呐'));
  await w.chat(['今天天气不错']);
  await w.core.mods.consolidate.updateStoryline(w.core, w.key('smallGroup'));
  assert.equal(w.story(), '', '接着旧的写出来的里面有那件事，不能用');
  await w.jobs();
  assert.equal(w.story(), '故事线标记，两只猫');
});

test('有人后来叮嘱「别外传」：故事线、社区摘要照旧；别的群后面写清只有哪一点别外传（D186）；不调模型，之后接着写也带着', async (t) => {
  const w = await world(t, 'tighten');
  const open = w.fp.settings.workGroup.descriptor.capabilities.preSendGate;
  w.tighten(w.ref('唢呐'));
  const check = async (why) => {
    assert.match(w.story(), /唢呐，两只猫/, why);
    const home = await w.seen('smallGroup', 'other');
    assert.deepEqual([home.story, home.storyReminded], [true, false], `大家当场都听到了，照常（${why}）`);
    const away = await w.seen('workGroup', 'stranger');
    // 说出去就收不回的地方：替身模型没写含糊版本，不给
    assert.deepEqual([away.story, away.storyReminded, away.topicReminded], open ? [true, true, true] : [false, false, false], why);
  };
  await check('刚叮嘱');
  assert.equal((await w.jobs()).ran, 0);
  assert.equal(w.calls.length, 0);
  await w.chat(['今天天气不错']);
  await w.night();
  await check('接着写了一版');
});

test('恢复：社区摘要当场换回来，故事线写回去；重写过的夜里写回去', async (t) => {
  const w = await world(t, 'restore');
  const a = w.ref('唢呐');
  w.hide(a);
  w.restore(a);
  assert.deepEqual(w.topics(), ['主题标记，唢呐，两只猫']);
  await w.jobs();
  assert.equal(w.story(), '故事线标记，唢呐，两只猫');
  w.hide(a);
  await w.jobs();
  await w.night();
  assert.equal(w.story(), '故事线标记，两只猫');
  assert.deepEqual(w.topics(), ['主题标记，两只猫']);
  w.restore(a);
  assert.deepEqual(w.topics(), ['主题标记，两只猫'], '已经有新的了，不换回更旧的');
  await w.night();
  assert.equal(w.story(), '故事线标记，唢呐，两只猫');
  assert.deepEqual(w.topics(), ['主题标记，唢呐，两只猫']);
});

test('升级：以前版本写的（没记证据），隐藏时没处理的，启动时当场处理', async (t) => {
  const legacy = (w) => w.core.store.run('UPDATE storylines SET evidence_json = NULL') && w.core.store.run('UPDATE communities SET evidence_json = NULL');
  const w = await world(t, 'legacy');
  legacy(w);
  w.core.store.run("INSERT INTO suppressions(owner_kind, owner_id, state, by, at) VALUES ('assertion', ?, 'hidden', 'owner', ?)", Number(w.ref('唢呐').slice(1)), w.clock.now());
  await w.core.reopen(async () => {});
  assert.equal(w.story(), '');
  assert.deepEqual(w.topics(), []);
  await w.jobs();
  assert.equal(w.story(), '故事线标记，两只猫');

  const c = await world(t, 'legacy-clean');
  legacy(c);
  await c.core.reopen(async () => {});
  assert.equal(c.story(), '故事线标记，唢呐，两只猫', '没有要处理的就不动');
  assert.equal(c.topics().length, 1);
});
