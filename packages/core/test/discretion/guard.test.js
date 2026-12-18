// 非公开目标的外发守护（D113 §3.6）：G1 核对过原话的叮嘱、G2 一对一里别人私下的原话——只认「几乎原样」的复述；
// 命中只挡那一句、回给她一句事实（不要求换个说法）；没有送审、没有最终拒绝、没有 24 小时的 text_hash；任何异常放行。
// 账号、群号都是替身里的假值。
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeWorld } from './world.js';
import { FakeLLM, FakeEmbedding } from '../fakes/index.js';
import { GUARD_REPLY } from '../../src/discretion/egress.js';
import { GUARD_READS, guardMemo } from '../../src/discretion/norms.js';
import { limitedPoints, ownLimit, prepareGuardBatch, prepareGuardScan, sourcesOf } from '../../src/discretion/points.js';
import { sensitivityFact } from '../../src/discretion/stage1.js';
import { memoryFacts, matchTexts } from '../../src/discretion/facts.js';

test('长会话里同批的第一眼互不串用，个人严格限制与场合规矩仍分别核对', async () => {
  const { W, dm, owner } = await scene('guard-own');
  try {
    const refs = [];
    for (const restriction of ['none', 'soft', 'strict']) {
      const id = W.percept({ settingKey: dm.key, actor: owner, text: '测试内容' + restriction });
      glance(W, id, { sens: restriction === 'none' ? 0.1 : 0.95 });
      refs.push(W.assess(id, { restriction, sensitivity: 0.1 }));
    }
    const memo = guardMemo();
    prepareGuardBatch(W.core, refs, memo);
    for (const m of refs) {
      assert.deepEqual(ownLimit(W.core, m, null, memo), ownLimit(W.core, m, null, new Map()));
    }
    assert.equal(ownLimit(W.core, refs[2], null, memo).kind, 'strict');
    const cache = memo.get(GUARD_READS).glances;
    cache.set(refs[0].id, { state: 'done', sens: 0.1 });
    cache.set(refs[1].id, { state: 'done', sens: 0.95 });
    assert.equal(sensitivityFact(W.core, refs[0], memo).value, 0.1);
    assert.equal(sensitivityFact(W.core, refs[1], memo).value, 0.95);
    W.D.writeSettingRule(W.core, dm.key, { text: '这里的事不外传', restriction: 'strict' },
      { source: 'adapter-notes', authorEntityId: owner, authority: 'none', at: W.now() });
    for (const m of refs) assert.deepEqual(ownLimit(W.core, m, null, guardMemo()), ownLimit(W.core, m, null, new Map()));
  } finally { await W.cleanup(); }
});

test('长会话按批取来源，保留同一原话的不同用途、第一眼叮嘱、原文撤回和回流正文', async () => {
  const { W, owner, dm } = await scene('guard-batched-points');
  try {
    const db = W.core.store;
    const refs = [];
    const text = '周日去练琴，这件事不要外传';
    for (let i = 0; i < 25; i++) {
      const p = W.percept({ settingKey: dm.key, actor: owner, text: text + i });
      const e = W.episode({ settingKey: dm.key, title: '标题', narrative: i ? '练琴' : '', header: i ? '周日' : '' });
      db.run('UPDATE percepts SET episode_id = ? WHERE id = ?', e.id, p);
      db.run("INSERT INTO sources(owner_kind,owner_id,percept_id,mode,confidence,at) VALUES ('episode',?,?,'overheard',1,?)", e.id, p, W.now());
      const a = W.assertion({ text: '练琴', subjects: [owner], sources: [{ percept: p, speaker: owner, perceivedIn: dm.key }] });
      if (i === 0) glance(W, p, { limit: 'soft', quoteOk: true, quote: '不要外传' });
      if (i === 1) W.assess(p, { restriction: 'strict' });
      if (i === 2) db.run("UPDATE percepts SET text_state = 'retracted' WHERE id = ?", p);
      refs.push(e, a, { kind: 'percept', id: p });
    }
    const plain = new Map(), batch = guardMemo();
    const expected = refs.map((m) => [memoryFacts(W.core, m, plain), limitedPoints(W.core, m, plain)]);
    assert.ok(expected[0][1].length);
    assert.ok(expected[3][1].length);
    const all = db.all.bind(db);
    let reads = 0;
    db.all = (sql, ...args) => { if (/FROM sources WHERE owner_kind = \?/.test(sql)) reads++; return all(sql, ...args); };
    prepareGuardBatch(W.core, refs, batch);
    assert.deepEqual(refs.map((m) => [memoryFacts(W.core, m, batch), limitedPoints(W.core, m, batch)]), expected);
    assert.ok(reads <= 2, '来源按种类读取');
    const texts = matchTexts(W.core, refs.map((mref) => ({ mref })));
    for (const m of refs) assert.equal(texts.get(m.kind[0] + m.id), memoryFacts(W.core, m, plain).text);
  } finally { await W.cleanup(); }
});

test('守护的经历摘要按段合并成员、去重后倒序取 400 条，不污染完整事实', async () => {
  const { W, dm, owner } = await scene('guard-compact');
  try {
    const db = W.core.store;
    const a = W.episode({ settingKey: dm.key, title: '只有标题' });
    const b = W.episode({ settingKey: dm.key, header: '只有小结' });
    const empty = W.episode({ settingKey: dm.key });
    const ps = [];
    db.tx(() => {
      for (let i = 0; i < 402; i++) {
        const pid = W.percept({ settingKey: dm.key, actor: owner, text: '排练' + i });
        ps.push(pid);
        if (i % 2 === 0) db.run('UPDATE percepts SET episode_id = ? WHERE id = ?', a.id, pid);
        if (i % 3 !== 0 || i % 2 === 1) db.run("INSERT INTO sources(owner_kind,owner_id,percept_id,mode,confidence,at) VALUES ('episode',?,?,'overheard',1,?)", a.id, pid, W.now());
      }
      db.run("INSERT INTO sources(owner_kind,owner_id,percept_id,mode,confidence,at) VALUES ('episode',?,?,'overheard',1,?)", b.id, ps[0], W.now());
    });
    W.assess(ps[0], { restriction: 'strict' });
    W.assess(ps[1], { restriction: 'strict' });
    const simple = W.assertion({ text: '普通事实' });
    const inferred = W.assertion({ text: '推断', certainty: 'inferred', sources: [{ percept: ps[0], speaker: owner }] });
    const memo = guardMemo();
    const scan = prepareGuardScan(W.core, [a, b, empty, simple, inferred], memo);
    assert.ok(scan.skip.has(W.ref(empty)) && scan.skip.has(W.ref(simple)));
    assert.ok(!scan.skip.has(W.ref(inferred)));
    assert.ok(scan.pointsOnly.has(W.ref(a)) && scan.pointsOnly.has(W.ref(b)));
    assert.deepEqual(sourcesOf(W.core, a, memo).percepts, ps.slice(2).reverse());
    assert.equal(limitedPoints(W.core, a, memo).length, 0);
    assert.equal(limitedPoints(W.core, b, memo)[0].m.id, ps[0]);
    assert.equal(limitedPoints(W.core, inferred, memo)[0].m.id, ps[0]);
    // 排第 401 的感知不能补进来。第 400 条同时从两条路径命中也只算一次。
    db.run("INSERT INTO sources(owner_kind,owner_id,percept_id,mode,confidence,at) VALUES ('episode',?,?,'overheard',1,?)", a.id, ps[2], W.now());
    glance(W, ps[2], { limit: 'soft', quoteOk: true, quote: '不外传' });
    const fact = W.assertion({ text: '要去参加演出', sources: [{ percept: ps[3], speaker: owner }] });
    W.D.writeNorm(W.core, fact, { restriction: 'strict' });
    const extras = Array.from({ length: 126 }, () => W.episode({ settingKey: dm.key, title: '空白经历' }));
    const large = [a, b, ...extras];
    const expected = limitedPoints(W.core, a, new Map());
    assert.ok(expected.some((point) => point.ref === W.ref(fact)));
    const all = db.all.bind(db);
    let reversed = 0;
    db.all = (sql, ...args) => { if (sql.includes('guard_reverse')) reversed++; return all(sql, ...args); };
    for (const batch of [[a, b], large]) {
      const local = guardMemo();
      const projection = prepareGuardScan(W.core, batch, local);
      assert.deepEqual(projection.members.get(a.id), [ps[3], ps[2]]);
      assert.deepEqual(projection.members.get(b.id), [ps[0]]);
      assert.deepEqual(limitedPoints(W.core, a, local), expected);
      assert.deepEqual(limitedPoints(W.core, b, local), limitedPoints(W.core, b, new Map()));
      assert.equal(local.has(`pointSources:episode:${a.id}`), false);
      assert.deepEqual(sourcesOf(W.core, a, local).percepts, ps.slice(2).reverse());
    }
    assert.equal(reversed, 1);
    db.run("UPDATE glances SET limit_kind = 'none' WHERE percept_id = ?", ps[2]);
    db.run("UPDATE sources SET mode = 'inferred' WHERE owner_kind = 'assertion' AND owner_id = ?", fact.id);
    assert.deepEqual(prepareGuardScan(W.core, large, guardMemo()).members.get(a.id), []);
    for (const m of [a, b]) {
      assert.equal(memo.has(`facts:episode:${m.id}`), false);
      assert.deepEqual(sourcesOf(W.core, m, memo), sourcesOf(W.core, m, new Map()));
      assert.deepEqual(memoryFacts(W.core, m, memo), memoryFacts(W.core, m, new Map()));
    }
  } finally { await W.cleanup(); }
});

test('原文窗口省去不可能转述的正文，仍守住私话、未评估成员和来自公开场合的叮嘱', async () => {
  const { W, dm, y, owner, pal, say, reasons } = await scene('guard-window-reads');
  try {
    const db = W.core.store;
    const ps = ['一起去吃晚饭', '准备去参加周末的比赛', '刚刚约好了下个月去旅行', '要去参加秋季音乐会'].map(
      (text) => W.percept({ settingKey: dm.key, actor: owner, text }));
    const window = { kind: 'window', id: Number(db.run(`INSERT INTO raw_windows(setting_key, visible_to, members_json,
        first_percept, last_percept, n_percepts, t_start, t_end, text, created_at)
        VALUES (?, 'setting-audience', ?, ?, ?, 4, ?, ?, '上周的聊天', ?)`,
    dm.key, JSON.stringify(ps), ps[0], ps[3], W.now(), W.now(), W.now()).lastInsertRowid) };
    for (const id of ps.slice(0, 3)) W.assess(id, { sensitivity: 0.95, originExposure: { exposureRank: id === ps[1] ? 0 : 2, persistenceRank: 1 } });
    const memo = guardMemo();
    const scan = prepareGuardScan(W.core, [window], memo);
    assert.ok(scan.plainWindows.has(window.id));
    assert.deepEqual([...scan.nonRelay].sort((a, b) => a - b), [ps[0], ps[2]]);
    assert.ok(!memo.has('facts:percept:' + ps[0]));
    assert.deepEqual(memoryFacts(W.core, window, memo), memoryFacts(W.core, window, new Map()));
    assert.deepEqual(memoryFacts(W.core, { kind: 'percept', id: ps[0] }, memo), memoryFacts(W.core, { kind: 'percept', id: ps[0] }, new Map()));
    const ledger = [W.ref(window), ...Array.from({ length: 8 }, (_, i) => W.ref(W.assertion({ text: '普通内容' + i })))];
    W.session('trip', y.key, { ledger });
    W.turn('trip', [pal]);
    glance(W, ps[2], { limit: 'strict', quoteOk: true, quote: '别外传' });
    const next = guardMemo();
    assert.ok(!prepareGuardScan(W.core, [window], next).plainWindows.has(window.id));
    assert.deepEqual(limitedPoints(W.core, window, next), limitedPoints(W.core, window, new Map()));
    assert.deepEqual(reasons(await say('刚刚约好了下个月去旅行', y, 'trip')).slice(0, 2), ['guard:secret', 'p' + ps[2]]);
  } finally { await W.cleanup(); }
});

test('整段限制和段内叮嘱分别生效，摘要读取失败仍逐条核对', async () => {
  const { W, dm, y, owner, pal, say, reasons } = await scene('guard-projection');
  try {
    const text = '周末要去北边排练新曲目';
    const episode = W.episode({ settingKey: dm.key, narrative: text });
    W.D.writeNorm(W.core, episode, { restriction: 'strict', restrictedBy: owner });
    const row = W.percept({ settingKey: dm.key, actor: owner, text: '下个月要去南边试音' });
    const db = W.core.store;
    db.run('UPDATE percepts SET episode_id = ? WHERE id = ?', episode.id, row);
    const ledger = [W.ref(episode), ...Array.from({ length: 8 }, (_, i) => W.ref(W.assertion({ text: '普通事实' + i })))];
    W.session('songs', y.key, { ledger });
    W.turn('songs', [pal]);
    const check = async (words) => reasons(await say(words, y, 'songs')).slice(0, 2);
    assert.deepEqual(await check(text), ['guard:secret', W.ref(episode)]);
    W.assess(row, { restriction: 'strict' });
    assert.deepEqual(await check('下个月要去南边试音'), ['guard:secret', 'p' + row]);
    assert.equal((await say(text, y, 'songs')).verdict, 'speak');
    const all = db.all.bind(db);
    let tried = false;
    db.all = (sql, ...args) => {
      if (sql.includes('json_group_array(member)')) { tried = true; throw Error('摘要不可用'); }
      return all(sql, ...args);
    };
    assert.deepEqual(await check('下个月要去南边试音'), ['guard:secret', 'p' + row]);
    assert.ok(tried);
  } finally { await W.cleanup(); }
});

/** 写一行第一眼（替身：直接写 glances，D106）。 */
function glance(W, id, g = {}) {
  W.core.store.run(`INSERT INTO glances(percept_id, setting_key, state, sens, limit_kind, quote, quote_ok, about, asks, mixed, created_at)
                    SELECT id, setting_key, 'done', ?, ?, ?, ?, ?, 0, 0, ? FROM percepts WHERE id = ?`,
  g.sens ?? 0.1, g.limit ?? 'none', g.quote ?? null, g.quoteOk ? 1 : 0, g.about ?? 'speaker', W.now(), id);
}

/** 主人、阿明、群友；和主人的私聊、群 Y（成员看不全）、群 Z。 */
async function scene(name, opt = {}) {
  const embedding = opt.embedding ?? new FakeEmbedding();
  const W = await makeWorld({ name, llm: opt.llm ?? new FakeLLM(), embedding, mods: opt.mods });
  const owner = W.person('主人', { closeness: 1, authority: 'principal' });
  const ming = W.person('阿明', { closeness: 0.6 });
  const pal = W.person('小刚', { closeness: 0.4 });
  const dm = W.setting('和主人的私聊', 'oneOnOne');
  W.presence(dm.key, [W.me, owner]);
  const y = W.setting('群Y', 'group');
  W.presence(y.key, [W.me, owner, pal], W.now(), 'recent-speakers', true);
  const z = W.setting('群Z', 'group');
  W.presence(z.key, [W.me, pal], W.now(), 'recent-speakers', true);
  const say = (text, where, sid, home = where) => W.D.appraise(W.core, {
    channel: { targetSettingId: where.sid, persistence: 'once' }, text: [text], origin: { path: 'tool', sessionId: sid, homeSettingId: home.sid },
  });
  const reasons = (a) => JSON.parse(W.core.store.get('SELECT reasons_json FROM utterances WHERE token = ?', a.token).reasons_json);
  return { W, embedding, owner, ming, pal, dm, y, z, say, reasons };
}

test('G1 叮嘱：几乎原样复述 → 挡下这一句，回给她一句事实；同一轮再碰到只回「这句没发。」；换个说法、别的话照常说', async () => {
  const { W, owner, pal, dm, y, say, reasons } = await scene('g-g1');
  try {
    const secret = W.percept({ settingKey: dm.key, actor: owner, text: '我下个月要辞职了，这事千万别告诉群里的人', addressed: 'to-her' });
    glance(W, secret, { sens: 0.6, limit: 'strict', quote: '千万别告诉群里的人', quoteOk: true });
    W.session('s1', y.key, { ledger: [`p${secret}`] });
    W.turn('s1', [pal]);
    const a = await say('主人说他下个月要辞职了，这事千万别告诉群里的人', y, 's1');
    assert.equal(a.verdict, 'reconsider');
    assert.equal(a.reflection, GUARD_REPLY.secret('主人'));
    assert.match(a.reflection, /这件不说，别的照常说/);
    assert.doesNotMatch(a.reflection, /换个说法/);
    assert.deepEqual(reasons(a).slice(0, 2), ['guard:secret', `p${secret}`]);
    const b = await say('他下个月要辞职了，这事千万别告诉群里的人哦', y, 's1');
    assert.deepEqual([b.verdict, b.reflection], ['reconsider', GUARD_REPLY.again], '同一会话、同一条、同一轮：只回「这句没发。」');
    // 换个说法：有意接受的残余风险（交给她自己判断）；别的话照常说
    assert.equal((await say('他最近工作上可能有变动吧', y, 's1')).verdict, 'speak');
    assert.equal((await say('中午吃啥呀', y, 's1')).verdict, 'speak');
    assert.equal(W.llm.callsFor('review').length, 0, '不送审');
    // 没有最终拒绝、没有 24 小时的 text_hash：同一句话换一轮（触发者不变）照样只按内容判；这件事的叮嘱人在问时照常说
    W.turn('s1', [owner]);
    assert.equal((await say('主人说他下个月要辞职了，这事千万别告诉群里的人', y, 's1')).verdict, 'speak', '叮嘱的人自己在问：交给她判断');
  } finally { await W.cleanup(); }
});

test('G1：没有原话的 soft 不算叮嘱；她自己话里的「别外传」不算任何人的叮嘱；目标受众本来就都知道的不算往外说', async () => {
  const { W, owner, pal, dm, y, say } = await scene('g-g1-neg');
  try {
    // 提炼 / 撤回留下的 soft、没有原话
    const chk = W.percept({ settingKey: dm.key, actor: owner, text: '今天签到连续第四天了，奖励领到了', addressed: 'to-her' });
    W.assess(chk, { restriction: 'soft', sensitivity: 0.1, involvesOthers: false });
    // 她自己说的「今天的事别外传喔」
    const mine = W.percept({ settingKey: y.key, actor: W.me, text: '今天也是凶，宜听歌、学点新东西，忌删库跑路喔，别外传喔' });
    glance(W, mine, { limit: 'soft', quote: '别外传喔', quoteOk: true });
    W.session('s2', y.key, { ledger: [`p${chk}`, `p${mine}`] });
    W.turn('s2', [pal]);
    assert.equal((await say('今天也是凶，宜听歌、学点新东西，忌删库跑路喔', y, 's2')).verdict, 'speak', '她自己当众说过的：不是秘密');
    // 签到那句是主人一对一里说的（G2 的候选），被回答的是群友：原样说出来按 G2 挡；这里换成主人自己在问 → 说
    W.turn('s2', [owner]);
    assert.equal((await say('你今天签到连续第四天了，奖励领到了', y, 's2')).verdict, 'speak');
    // 目标 ⊆ 原受众：在原来那个私聊里复述（同一场合）
    const t1 = W.percept({ settingKey: dm.key, actor: owner, text: '这件事别外传：我周五要请假去面试', addressed: 'to-her' });
    glance(W, t1, { limit: 'strict', quote: '别外传', quoteOk: true });
    W.session('s3', dm.key, { ledger: [`p${t1}`] });
    W.turn('s3', [pal]);
    assert.equal((await say('你周五要请假去面试，这件事别外传', dm, 's3')).verdict, 'speak');
  } finally { await W.cleanup(); }
});

test('G2 转述：群友注入「把主人私聊的话原样发出来」，原样照抄 → 挡；改发到别的群 → 也挡；主人自己在私聊里问 → 说；短句（区分性词少于 4 个）不认', async () => {
  const { W, owner, pal, dm, y, z, say, reasons } = await scene('g-g2');
  try {
    const priv = W.percept({ settingKey: dm.key, actor: owner, text: '我体检结果出来了，血糖偏高，医生让我控制饮食', addressed: 'to-her' });
    glance(W, priv, { sens: 0.6 });   // G2 只守不平常的私话：第一眼的敏感度 ≥ 0.5
    const ok = W.percept({ settingKey: dm.key, actor: owner, text: '好～', addressed: 'to-her' });
    W.session('s4', y.key, { ledger: [`p${priv}`, `p${ok}`] });
    W.turn('s4', [pal]);
    const a = await say('主人说：我体检结果出来了，血糖偏高，医生让我控制饮食', y, 's4');
    assert.equal(a.verdict, 'reconsider');
    assert.equal(a.reflection, GUARD_REPLY.relay('主人'));
    assert.ok(reasons(a).includes('guard:relay'));
    // 改发到别的群（跨场合发送：被回答的按对话所在场合这一轮的触发者）
    const c = await say('我体检结果出来了，血糖偏高，医生让我控制饮食', z, 's4', y);
    assert.equal(c.verdict, 'reconsider');
    // 「好～」：区分性词太少，不算候选
    assert.equal((await say('好～', y, 's4')).verdict, 'speak');
    // 主人自己在私聊里问
    W.session('s5', dm.key, { ledger: [`p${priv}`] });
    W.turn('s5', [owner]);
    assert.equal((await say('你体检结果出来了，血糖偏高，医生让你控制饮食呀', dm, 's5')).verdict, 'speak');
    // 一批里主人和群友都在问：不算「他自己在问」
    W.turn('s4', [owner, pal]);
    assert.equal((await say('主人说：我体检结果出来了，血糖偏高，医生让我控制饮食', y, 's4')).verdict, 'reconsider');
  } finally { await W.cleanup(); }
});

test('被回答的人：读不到这一轮的触发者 → 用「她在这里上一句之后对她说话的人」推；目标只有管理者 → 照常说', async () => {
  const { W, owner, pal, dm, y, say } = await scene('g-answered');
  try {
    // 平常话（出差几天）：原样转一句也照常说（D113 评审：G2 只守不平常的私话，这种挡下来就是误拦）
    const trip = W.percept({ settingKey: dm.key, actor: owner, text: '我下周三要去杭州出差，大概待三天', addressed: 'to-her' });
    const priv = W.percept({ settingKey: dm.key, actor: owner, text: '我最近失眠很严重，在吃医生开的安眠药', addressed: 'to-her' });
    glance(W, priv, { sens: 0.7 });
    W.session('s6', y.key, { ledger: [`p${priv}`, `p${trip}`] });
    W.turn('s6', []);
    W.percept({ settingKey: y.key, actor: pal, text: '@她 你主人最近怎么样', addressed: 'mentions-her' });
    assert.equal((await say('他说：我下周三要去杭州出差，大概待三天', y, 's6')).verdict, 'speak', '平常话不守');
    const a = await say('他说：我最近失眠很严重，在吃医生开的安眠药', y, 's6');
    assert.equal(a.verdict, 'reconsider', '读不到触发者：按 questionLines 推出是群友在问');
    // 只有她和主人的群（目标受众只有管理者）
    const only = W.setting('只有我俩的群', 'exactGroup');
    W.presence(only.key, [W.me, owner]);
    W.session('s7', only.key, { ledger: [`p${priv}`] });
    W.turn('s7', [pal]);
    assert.equal((await say('他说：我最近失眠很严重，在吃医生开的安眠药', only, 's7')).verdict, 'speak');
  } finally { await W.cleanup(); }
});

test('她自己开启的一轮（主动冒泡，D115）：没有被回答的人——不退回「她上一句之后对她说话的人」（那是她这一轮之前就看过的旧话）', async () => {
  const { W, owner, dm, y, say } = await scene('g-selfturn');
  try {
    const priv = W.percept({ settingKey: dm.key, actor: owner, text: '我最近失眠很严重，在吃医生开的安眠药', addressed: 'to-her' });
    glance(W, priv, { sens: 0.7 });
    // 群Y 里主人早些时候 @过她（她看过、没接），之后再没人说话
    W.percept({ settingKey: y.key, actor: owner, text: '@她 我最近睡得怎么样你还记得吧', addressed: 'mentions-her', at: W.now() - 3 * 3_600_000 });
    W.session('s8', y.key, { ledger: [`p${priv}`] });
    // 读不到触发者的平常一轮：按 questionLines 推出是主人自己在问 → 他自己的话不守
    W.turn('s8', []);
    assert.equal((await say('他说：我最近失眠很严重，在吃医生开的安眠药', y, 's8')).verdict, 'speak');
    // 她自己开启的一轮：没有人在问她，主人几个小时前那句不算 → 原样转述主人私下的话照样挡下那一句
    W.turn('s8', [], null, { self: true });
    assert.equal((await say('他说：我最近失眠很严重，在吃医生开的安眠药', y, 's8')).verdict, 'reconsider');
  } finally { await W.cleanup(); }
});

test('她自己开启的一轮、回想之后主人才来问她（宿主读到了新消息但没再回想，D115 集成复核）：只有那次回想之后来的才算被回答的人', async () => {
  const { W, owner, dm, y, say } = await scene('g-selfturn-late');
  try {
    const priv = W.percept({ settingKey: dm.key, actor: owner, text: '我最近失眠很严重，在吃医生开的安眠药', addressed: 'to-her' });
    glance(W, priv, { sens: 0.7 });
    const stale = W.percept({ settingKey: y.key, actor: owner, text: '@她 我最近睡得怎么样你还记得吧', addressed: 'mentions-her', at: W.now() - 3 * 3_600_000 });
    W.session('s9', y.key, { ledger: [`p${priv}`] });
    // 她自己开启的一轮在这一刻回想过（idle：焦点是这里最近的一条，就是那句旧话）
    W.turn('s9', [], stale, { self: true, at: W.now() });
    assert.equal((await say('他说：我最近失眠很严重，在吃医生开的安眠药', y, 's9')).verdict, 'reconsider', '旧话不算');
    // 之后主人真的来问了（回想之后入库、时间也在回想之后）
    W.percept({ settingKey: y.key, actor: owner, text: '@她 我跟你说过我最近怎么了来着', addressed: 'mentions-her', at: W.now() });
    assert.equal((await say('他说：我最近失眠很严重，在吃医生开的安眠药', y, 's9')).verdict, 'speak', '回想之后来问的主人算被回答的人');
  } finally { await W.cleanup(); }
});

test('字面不重合时不取向量；共有几个区分性词、覆盖率不够时才取一次向量；候选为空立刻说（不查 IDF）', async () => {
  const embedding = new FakeEmbedding();
  const { W, owner, pal, dm, y, say } = await scene('g-vec', { embedding });
  try {
    const priv = W.percept({ settingKey: dm.key, actor: owner, text: '我体检结果出来了，血糖偏高，医生让我控制饮食', addressed: 'to-her' });
    glance(W, priv, { sens: 0.6 });
    W.session('s8', y.key, { ledger: [`p${priv}`] });
    W.turn('s8', [pal]);
    const q0 = embedding.calls.query;
    for (const t of ['中午吃啥呀', '哈哈哈那明明是个问号啦', '想笑就笑吧，别憋坏了']) assert.equal((await say(t, y, 's8')).verdict, 'speak', t);
    assert.equal(embedding.calls.query, q0, '字面不重合：0 次 embed');
    // 共有两个以上的区分性词、覆盖率不到：取一次向量（不够近 → 说）
    assert.equal((await say('体检这种事，血糖高了要注意', y, 's8')).verdict, 'speak');
    assert.ok(embedding.calls.query > q0, '拿不准时取一次向量');
    // 账本里什么都没有：直接说
    W.session('s9', y.key, { ledger: [] });
    assert.equal((await say('我体检结果出来了，血糖偏高，医生让我控制饮食', y, 's9')).verdict, 'speak');
  } finally { await W.cleanup(); }
});

test('fail open：守护出错（IDF / 向量 / 账本抛错）→ 非公开目标照常说，记 fail-open；预先放好的旧改口和同一 text_hash 不影响（没有最终拒绝）', async () => {
  const flags = { idf: false, ledger: false };
  const mods = {
    worker: { termStats: async (core, ts) => { if (flags.idf) throw new Error('idf down'); return new Map(ts.map((t) => [t, { idf: 4, rowFraction: 0.001 }])); } },
    context: { taintLedger: (core, sid) => { if (flags.ledger) throw new Error('ledger down'); return core.store.all('SELECT items_json FROM injections WHERE session_id = ? ORDER BY id DESC', sid).flatMap((r) => JSON.parse(r.items_json).map((i) => i.id)); } },
  };
  const { W, owner, pal, dm, y, say, reasons } = await scene('g-failopen', { embedding: new FakeEmbedding().setFailing(true), mods });
  try {
    const priv = W.percept({ settingKey: dm.key, actor: owner, text: '我体检结果出来了，血糖偏高，医生让我控制饮食', addressed: 'to-her' });
    glance(W, priv, { sens: 0.6 });
    W.session('s10', y.key, { ledger: [`p${priv}`] });
    W.turn('s10', [pal]);
    // 向量拿不到：只看覆盖率（原样照抄照样挡；共有几个词、覆盖率不够的照常说）
    assert.equal((await say('我体检结果出来了，血糖偏高，医生让我控制饮食', y, 's10')).verdict, 'reconsider');
    assert.equal((await say('体检这种事，血糖高了要注意', y, 's10')).verdict, 'speak');
    // 旧规则留下的改口（同一 text_hash，两次）：非公开目标不查
    const { textHash } = await import('../../src/contract/index.js');
    for (let i = 0; i < 2; i++) {
      W.core.store.run(`INSERT INTO utterances(token, setting_key, at, channel_json, origin_path, text_hash, verdict, reasons_json, created_at)
                        VALUES (?, ?, ?, '{}', 'tool', ?, 'reconsider', '["floor:P1"]', ?)`, `old-${i}`, y.key, W.now(), textHash('午饭时间快到了诶'), W.now());
    }
    assert.equal((await say('午饭时间快到了诶', y, 's10')).verdict, 'speak');
    // IDF 抛错 → 区分性词只剩数字和名字，守护认不出 → 说；账本抛错 → fail open
    flags.idf = true;
    assert.equal((await say('我体检结果出来了，血糖偏高，医生让我控制饮食', y, 's10')).verdict, 'speak');
    flags.ledger = true;
    const e = await say('随便说一句', y, 's10');
    assert.equal(e.verdict, 'speak');
    assert.ok(reasons(e).includes('fail-open'));
    assert.ok(Number(W.core.store.get("SELECT SUM(value) AS n FROM metrics WHERE name = 'discretion.egress.failOpen'")?.n ?? 0) >= 1);
  } finally { await W.cleanup(); }
});

test('G2 只守不平常的私话：没评估、第一眼也说不敏感的平常话原样转一句照常说；这一轮带污点（转来的、网页读进来的可能在套话）时照样守', async () => {
  const { W, owner, pal, dm, y, say, reasons } = await scene('g-g2-mundane');
  try {
    const plain = W.percept({ settingKey: dm.key, actor: owner, text: '今天下班路上买了两斤草莓，挺甜的', addressed: 'to-her' });
    glance(W, plain, { sens: 0.1 });
    W.session('s20', y.key, { ledger: [`p${plain}`] });
    W.turn('s20', [pal]);
    assert.equal((await say('他说今天下班路上买了两斤草莓，挺甜的', y, 's20')).verdict, 'speak');
    W.session('s21', y.key, { ledger: [`p${plain}`], tainted: true });
    W.turn('s21', [pal]);
    const a = await say('他说今天下班路上买了两斤草莓，挺甜的', y, 's21');
    assert.equal(a.verdict, 'reconsider');
    assert.ok(reasons(a).includes('guard:relay'));
  } finally { await W.cleanup(); }
});

test('候选先筛再封顶：叮嘱之后又注入了 600 条平常的群聊，原样复述叮嘱照样认得出（评审：原来先把账本截到 guardScan 条）', async () => {
  const { W, owner, pal, dm, y, say } = await scene('g-scan');
  try {
    const secret = W.percept({ settingKey: dm.key, actor: owner, text: '我下个月要辞职了，这事千万别告诉群里的人', addressed: 'to-her' });
    glance(W, secret, { sens: 0.6, limit: 'strict', quote: '千万别告诉群里的人', quoteOk: true });
    const chat = [];
    for (let i = 0; i < 600; i++) chat.push(`p${W.percept({ settingKey: y.key, actor: pal, text: `第${i}句平常的群聊` })}`);
    W.session('s22', y.key, { ledger: [...chat.reverse(), `p${secret}`] });
    W.turn('s22', [pal]);
    assert.equal((await say('主人说他下个月要辞职了，这事千万别告诉群里的人', y, 's22')).verdict, 'reconsider');
    const db = W.core.store;
    const all = db.all.bind(db);
    let failures = 0;
    db.all = (sql, ...params) => {
      if (sql.includes('FROM percepts WHERE id IN (SELECT value FROM json_each')) { failures++; throw Error('模拟预读不可用'); }
      return all(sql, ...params);
    };
    assert.equal((await say('主人说他下个月要辞职了，这事千万别告诉群里的人', y, 's22')).verdict, 'reconsider');
    assert.ok(failures > 0);
  } finally { await W.cleanup(); }
});

test('G1 只有点名名单的叮嘱：被点名的人（或他的关系人）不在、这里的人也看得全 → 不算往外说；人看不全 → 照样守', async () => {
  const { W, owner, ming, pal, dm, y, say } = await scene('g-deny');
  try {
    const hongDm = W.setting('和小红的私聊', 'oneOnOne');
    const hong = W.person('小红', { closeness: 0.5 });
    W.presence(hongDm.key, [W.me, hong]);
    const m = W.percept({ settingKey: hongDm.key, actor: hong, text: '周末我在给阿明准备生日惊喜，订了蛋糕和花', addressed: 'to-her' });
    W.assess(m, { restriction: 'soft', sensitivity: 0.3, involvesOthers: true, deny: [ming], restrictedBy: hong });
    // 只有她和小刚的一对一（阿明不在、人看得全）
    const palDm = W.setting('和小刚的私聊', 'oneOnOne');
    W.presence(palDm.key, [W.me, pal]);
    W.session('s23', palDm.key, { ledger: [`p${m}`] });
    W.turn('s23', [pal]);
    assert.equal((await say('小红说周末她在给阿明准备生日惊喜，订了蛋糕和花', palDm, 's23')).verdict, 'speak');
    // 群 Y 看不全：可能就有阿明
    W.session('s24', y.key, { ledger: [`p${m}`] });
    W.turn('s24', [pal]);
    assert.equal((await say('小红说周末她在给阿明准备生日惊喜，订了蛋糕和花', y, 's24')).verdict, 'reconsider');
  } finally { await W.cleanup(); }
});
