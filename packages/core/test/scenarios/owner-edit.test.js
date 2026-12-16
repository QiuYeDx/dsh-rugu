// 主人在管理页上直接改记忆、管人物（D191）。真模块 + 替身端口 + 假平台；内容是编的。
// 看的是改完以后的样子：她想起来的是新说法、旧的留着能换回来、删掉原来那句原话不连累主人写的；两个档案合上、分开以后各归各的。
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeWorld, HOUR, MINUTE } from './recall-world.js';

const LINE = '我最近在学吹唢呐';

async function world(t, name, lines = [['smallGroup', 'friend', LINE]]) {
  const w = await makeWorld(`owner-${name}`, { extract: (req, p) => {
    const out = [];
    for (const m of p.msgs) {
      const f = lines.find(([, , s]) => m.text.includes(s));
      if (f) out.push({ type: 'fact', id: `f${out.length + 1}`, subjects: [m.who], speaker: m.who, asserter: m.who, certainty: 'stated', predicate: '爱好',
        text: `他${f[2].slice(1)}`, kind_hint: 'state', imp: 6, msgRefs: [m.code], quote: m.text, confidence: 0.7, sensitivity: 0.2 });
    }
    return out.length ? [{ type: 'narrative', text: '大家聊了聊近况。' }, ...out] : [];
  } });
  t.after(() => w.cleanup());
  for (const [where, who, s] of lines) w.say(where, who, s);
  await w.settle();
  w.mem = w.pm.admin.memory;
  w.row = (ref) => w.core.store.get('SELECT * FROM assertions WHERE id = ?', Number(ref.slice(1)));
  w.ref = (word) => `a${w.core.store.get('SELECT id FROM assertions WHERE text LIKE ? AND superseded_by IS NULL ORDER BY id DESC', `%${word}%`).id}`;
  w.heard = async (where, who, q) => { const { layers } = await w.ask(where, who, q); return layers.items.map((i) => i.rendered).join('\n'); };
  return w;
}

test('改一条：写新的一版、旧的留着；确认过、来源写明是主人在页面上写的；她想起来的是新说法', async (t) => {
  const w = await world(t, 'revise');
  const old = w.ref('唢呐');
  const r = w.mem.revise(old, '  他最近在学拉二胡  ');
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.was, old);
  assert.notEqual(r.ref, old);
  const row = w.row(r.ref);
  assert.deepEqual([row.text, row.certainty, row.superseded_by], ['他最近在学拉二胡', 'confirmed', null]);
  assert.ok(row.confidence >= 0.9);
  assert.equal(w.row(old).superseded_by, row.id, '旧的指向新的，不删');
  const d = w.pm.admin.get(r.ref);
  assert.deepEqual(d.versions.map((v) => v.text), ['他最近在学吹唢呐', '他最近在学拉二胡']);
  assert.equal(d.sources.length, 1);
  assert.deepEqual([d.sources[0].page, d.sources[0].speaker, d.sources[0].percept], [true, w.entityOf('principal'), null]);
  await w.embedAll();
  const said = await w.heard('smallGroup', 'friend', '我最近在学什么乐器来着');
  assert.match(said, /拉二胡/);
  assert.doesNotMatch(said, /他最近在学吹唢呐/);
});

test('改不了的说清楚为什么，什么都不写', async (t) => {
  const w = await world(t, 'refuse');
  const ref = w.ref('唢呐');
  const n = () => w.core.store.get('SELECT count(*) AS n FROM assertions').n;
  const before = n();
  const ep = `e${w.core.store.get('SELECT id FROM episodes ORDER BY id LIMIT 1').id}`;
  assert.equal(w.mem.revise(ep, '别的').reason, 'not-a-fact');
  assert.equal(w.mem.revise('a99999', '别的').reason, 'not-found');
  assert.equal(w.mem.revise(ref, '   ').reason, 'empty');
  assert.equal(w.mem.revise(ref, w.row(ref).text).reason, 'same');
  assert.equal(w.mem.revise(ref, '字'.repeat(w.core.config.get().extract.factTextMax + 1)).reason, 'too-long');
  assert.throws(() => w.mem.revise(ref, null), { code: 'CONTRACT' });
  assert.equal(n(), before);
  const r = w.mem.revise(ref, '他最近在学拉二胡');
  assert.equal(w.mem.revise(ref, '他最近在学弹琴').reason, 'changed-since', '旧版本不能改');
  w.pm.admin.forget(r.ref);
  for (const x of [w.mem.revise(r.ref, '他在学弹琴'), w.mem.confirm(r.ref), w.mem.useVersion(r.ref, ref)]) assert.equal(x.reason, 'forgotten');
});

test('隐藏着的那条改完照样隐藏；在群里不因为改了就说出去', async (t) => {
  const w = await world(t, 'hidden');
  const old = w.ref('唢呐');
  w.pm.admin.hide(old);
  const r = w.mem.revise(old, '他最近在学拉二胡');
  assert.equal(r.ok, true);
  assert.equal(w.pm.admin.get(r.ref).suppression?.state, 'hidden');
  await w.embedAll();
  assert.doesNotMatch(await w.heard('smallGroup', 'other', '他最近在学什么乐器来着'), /二胡/);
});

test('撤销和换回：撤销回到原来的文字，把握和确定程度照旧；主动换回旧说法算确认过；不是自己的旧版本不认', async (t) => {
  const w = await world(t, 'version', [['smallGroup', 'friend', LINE], ['smallGroup', 'other', '我家养了两只猫']]);
  const old = w.ref('唢呐');
  const was = w.row(old);
  const r = w.mem.revise(old, '他最近在学拉二胡');
  const u = w.mem.useVersion(r.ref, old, { undo: true });
  assert.equal(u.ok, true, u.reason);
  const back = w.row(u.ref);
  assert.deepEqual([back.text, back.certainty, back.confidence, back.confirmed_at], [was.text, was.certainty, was.confidence, was.confirmed_at]);
  const again = w.mem.useVersion(u.ref, r.ref);
  assert.equal(again.ok, true, again.reason);
  assert.deepEqual([w.row(again.ref).text, w.row(again.ref).certainty], ['他最近在学拉二胡', 'confirmed']);
  assert.equal(w.mem.useVersion(again.ref, w.ref('两只猫')).reason, 'not-a-version');
  assert.equal(w.mem.useVersion(again.ref, again.ref).reason, 'not-a-version');
  assert.equal(w.core.store.get('SELECT count(*) AS n FROM assertions WHERE superseded_by IS NULL AND text LIKE ?', '%二胡%').n, 1, '现在的版本只有一条');
});

test('「这条没错」：算确认过；再点一次不多加来源；原来那句原话删掉以后它还在', async (t) => {
  const w = await world(t, 'confirm', [['smallGroup', 'friend', LINE], ['smallGroup', 'other', '我家养了两只猫']]);
  const ref = w.ref('唢呐');
  const other = w.ref('两只猫');
  assert.equal(w.mem.confirm(ref).ok, true);
  assert.equal(w.mem.confirm(ref).ok, true);
  const row = w.row(ref);
  assert.equal(row.certainty, 'confirmed');
  assert.ok(row.confidence >= 0.9 && row.confirmed_at != null);
  const pages = w.pm.admin.get(ref).sources.filter((s) => s.page);
  assert.equal(pages.length, 1);
  const pOf = (r) => `p${w.core.store.get("SELECT percept_id AS p FROM sources WHERE owner_kind = 'assertion' AND owner_id = ? AND percept_id IS NOT NULL", Number(r.slice(1))).p}`;
  await w.pm.admin.purge([pOf(ref), pOf(other)], { confirmPhrase: undefined, alsoBackups: false }).catch(() => null);
  assert.ok(w.row(ref), '主人确认过的不跟着原话删');
  assert.equal(w.row(other), undefined, '没确认过、只靠那句原话的照旧一起删');
});

test('告诉她一件事：记成确认过、常驻；只有主人和她知道；一字不差的不写第二条；关于别人的算那个人的', async (t) => {
  const w = await world(t, 'note');
  const r = w.mem.note({ text: '我对花生过敏' });
  assert.deepEqual([r.ok, r.known], [true, false]);
  const d = w.pm.admin.get(r.ref);
  assert.equal(d.row.pinned, 1);
  assert.deepEqual(d.entities.filter((e) => e.role === 'subject').map((e) => e.entityId), [w.entityOf('principal')]);
  assert.equal(d.knownBy.filter((k) => k.whoKind === 'setting').length, 0);
  assert.equal(d.norm.originExposure.exposureRank, 0);
  const again = w.mem.note({ text: ' 我对花生过敏 ' });
  assert.deepEqual([again.ref, again.known], [r.ref, true]);
  const friend = w.entityOf('friend');
  const f = w.mem.note({ text: '他下个月过生日', about: friend, restriction: 'strict' });
  assert.equal(w.pm.admin.get(f.ref).norm.restriction, 'strict');
  assert.ok(w.pm.admin.list({ view: 'assertions', entityId: friend }).items.some((x) => x.ref === f.ref));
  assert.equal(w.mem.note({ text: ' ' }).reason, 'empty');
  assert.equal(w.mem.note({ text: '某件事', about: 99999 }).reason, 'no-such-person');
  assert.throws(() => w.mem.note({ text: '某件事', about: -1 }), { code: 'CONTRACT' });
  assert.throws(() => w.mem.note({ text: '某件事', restriction: 'x' }), { code: 'CONTRACT' });
  await w.embedAll();
  assert.match(await w.heard('ownerDm' in w.fp.settings ? 'ownerDm' : Object.keys(w.fp.settings).find((k) => w.fp.settings[k].descriptor.audience.size === 2), 'principal', '我对什么过敏来着'), /花生/);
});

test('用到旧说法的印象排着尽快重写；没用到的不动', async (t) => {
  const w = await world(t, 'impression');
  const friend = w.entityOf('friend');
  w.llm.fallback.sleep = (req) => {
    if (!req.system.includes('整理对几个人')) return [];
    const text = req.messages.map((m) => m.content).join('\n');
    return [...text.matchAll(/【(P\d+)】/g)].map((m) => ({ type: 'impression', entity: m[1], text: text.includes('二胡') ? '印象标记，二胡' : '印象标记，唢呐' }));
  };
  w.clock.advance(13 * HOUR);
  await w.core.mods.consolidate.sleep(w.core, {});
  const now = () => w.core.store.all('SELECT text FROM entity_impressions WHERE entity_id = ? AND is_current = 1', friend).map((x) => x.text).join('|');
  assert.match(now(), /唢呐/);
  const jobs = () => w.core.store.get("SELECT count(*) AS n FROM jobs WHERE kind = 'consolidate.impressions' AND status = 'queued'").n;
  w.mem.note({ text: '我对花生过敏' });
  assert.equal(jobs(), 0);
  assert.equal(w.mem.revise(w.ref('唢呐'), '他最近在学拉二胡').ok, true);
  assert.equal(jobs(), 1);
  w.clock.advance(2 * MINUTE);
  await w.pm.maintenance.runJobs({ kinds: ['consolidate.impressions'], maxJobs: 5 });
  assert.match(now(), /二胡/);
  assert.doesNotMatch(now(), /唢呐/);
});

test('人物：主人定的名字盖过别的、原来的名字照样认得；她自己、场合、不存在的不能改', async (t) => {
  const w = await world(t, 'rename');
  const { person } = w.pm.admin;
  const id = w.entityOf('friend');
  const old = w.core.store.get('SELECT display_name AS n FROM entities WHERE id = ?', id).n;
  assert.equal(person.rename(id, '  老同学  '), true);
  const p = () => w.pm.admin.people({ id });
  assert.equal(p().items[0].name, '老同学');
  assert.ok(p().detail.names.some((n) => n.text === old), '原来的名字还在');
  // 平台上又报了一次原来的名字：不盖过主人定的
  w.say('smallGroup', 'friend', '早');
  assert.equal(p().items[0].name, '老同学');
  assert.equal(person.rename(w.entityOf('her'), '别的'), false);
  assert.equal(person.rename(99999, '别的'), false);
  assert.throws(() => person.rename(id, ' '), { code: 'CONTRACT' });
  assert.throws(() => person.rename(id, '字'.repeat(200)), { code: 'CONTRACT' });
});

test('人物：两个档案合成一个人、再分开；等着问的那条一起结案；靠它连着的另外两个不跟着散', async (t) => {
  const w = await world(t, 'merge', [['smallGroup', 'friend', LINE], ['smallGroup', 'other', '我家养了两只猫'], ['smallGroup', 'stranger', '我在练长跑']]);
  const { person } = w.pm.admin;
  const [a, b, c] = ['friend', 'other', 'stranger'].map(w.entityOf);
  const members = (id) => w.pm.admin.people({ id }).items[0].members;
  w.core.mods.admin.enqueueReview(w.core, { kind: 'merge', payload: { a, b, confidence: 0.6 }, reason: 'maybe-same-uncertain' });
  assert.deepEqual(person.merge(a, b), { ok: true });
  assert.deepEqual(members(a), [a, b].sort((x, y) => x - y));
  assert.equal(w.pm.admin.review.list().filter((r) => r.kind === 'merge').length, 0);
  assert.equal(person.merge(b, a).reason, 'already-same');
  assert.equal(person.merge(a, a).reason, 'not-found');
  assert.equal(person.merge(a, w.entityOf('her')).reason, 'not-found');
  // a–b–c 这样连着，把中间的 b 分出去：a 和 c 还是一个人
  assert.equal(person.merge(b, c).ok, true);
  assert.equal(members(a).length, 3);
  assert.deepEqual(person.split(a, b), { ok: true });
  assert.deepEqual(members(a), [a, c].sort((x, y) => x - y));
  assert.deepEqual(members(b), [b]);
  assert.equal(person.split(b, b).reason, 'only-one');
  assert.equal(person.split(a, b).reason, 'not-found');
  // 又说是同一个人：能合回来
  assert.equal(person.merge(a, b).ok, true);
  assert.equal(members(a).length, 3);
});
