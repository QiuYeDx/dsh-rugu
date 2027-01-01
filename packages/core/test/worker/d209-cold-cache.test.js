import test from 'node:test';
import assert from 'node:assert/strict';
import { Engine } from '../../src/worker/engine.js';
import { ThreadClient } from '../../src/worker/client.js';
import { wallNow } from '../../src/worker/vindex.js';
import { workerCore, addText, drainQueue, owner } from './_helpers.js';

// 两个空间故意复用编号，数值方向相反。部分驻留和磁盘回读都用同一份测试行。
const dim = 32;
const makeRow = (id, sign = 1) => ({
  id, owner_id: id, owner_kind: 'assertion', chunk_no: 0, layer: 'memory',
  q8: new Uint8Array(dim).fill(sign > 0 ? 1 : 255), q8_scale: 1 / Math.sqrt(dim), bin: new Uint8Array(4),
});
const query = (spaceId, extra = {}) => ({
  vectors: [new Float32Array(dim).fill(1)], spaceId, includeCold: true, topK: { memory: 12 },
  layers: ['memory'], deadlineAt: Infinity, ...extra,
});
function fixture(bytes) {
  const data = { a: [makeRow(1), makeRow(2), makeRow(3)], b: [makeRow(1, -1), makeRow(2, -1)] };
  const cold = new Set([1, 2, 3]), reads = [];
  const engine = new Engine({
    main: {
      all: () => [...cold].map((owner_id) => ({ owner_kind: 'assertion', owner_id })),
      get: (_s, _k, id) => ({ dim, tier: cold.has(id) ? 'cold' : 'hot' }),
    },
    vec: { all(sql, space, ...args) {
      if (sql.includes('embed_text_id > ?')) return data[space].filter((row) => row.id > args[0]);
      reads.push({ space, ids: args });
      return data[space].filter((row) => args.includes(row.id));
    } },
    coldCacheMiB: bytes / 1048576, chunkRows: 64,
  });
  const load = (id) => engine.loadSpace({ spaceId: id, dim });
  load('a'); load('b');
  const usage = () => [...engine.spaces.values()].reduce((s, v) => s + v.coldBytes, 0);
  return { engine, data, cold, reads, usage, load };
}

test('跨空间共享容量，冷层只在主动查询比较，部分命中精排等价且不越过范围', () => {
  const disk = fixture(0);
  for (const slots of [0, 1, 2, 3, 4, 5]) {
    const { engine, usage, reads } = fixture(slots * dim);
    assert.equal(usage(), slots * dim);
    assert.deepEqual(engine.dense(query('a', { includeCold: false })).hits, []);
    assert.equal(reads.length, 0);
    for (const space of ['a', 'b']) {
      for (const opt of [{}, { only: ['a2'] }, { exclude: ['a1'] }, { only: [] }, { only: ['a2'], exclude: ['a2'] }]) {
        assert.deepEqual(engine.dense(query(space, opt)), disk.engine.dense(query(space, opt)));
      }
    }
    if (slots === 5) assert.equal(reads.length, 0);
    if (slots === 2) assert.deepEqual(reads.find((r) => r.space === 'a').ids, [3]);
    assert.ok(engine.dense(query('a')).hits[0].score > 0 && engine.dense(query('b')).hits[0].score < 0);
    engine.reload();
    assert.equal(usage(), slots * dim);
    engine.close();
    assert.equal(usage(), 0);
  }
});

test('增量覆盖、删条目、按主体删、升降温、重建与卸载均释放旧量化副本', () => {
  const { engine, usage, data, cold, load } = fixture(5 * dim);
  const hit = () => engine.dense(query('a', { only: ['a1'] })).hits[0];
  const add = (r) => engine.add({ spaceId: 'a', rows: [r] });
  assert.ok(hit().score > 0);
  const next = makeRow(1, -1);
  add(next); add(next); next.q8.fill(1);
  assert.ok(hit().score < 0, '不保留外部可变缓冲');
  assert.equal(usage(), 5 * dim);
  cold.delete(1); add(data.a[0]);
  assert.equal(usage(), 4 * dim);
  assert.ok(engine.dense(query('a', { includeCold: false })).hits.some((x) => x.ref === 'a1'));
  cold.add(1); add(data.a[0]);
  assert.equal(usage(), 5 * dim);
  assert.equal(engine.dense(query('a', { includeCold: false })).hits.length, 0);
  assert.equal(engine.remove({ ids: [1] }).removed, 2);
  assert.equal(hit(), undefined);
  assert.equal(usage(), 3 * dim);
  assert.equal(engine.removeOwners({ refs: ['a2'] }).removed, 2);
  assert.equal(usage(), dim);
  engine.unloadSpace({ spaceId: 'a' });
  assert.equal(usage(), 0);
  data.a[0] = makeRow(1, -1);
  load('a'); assert.ok(hit().score < 0);
  data.a[0] = makeRow(1);
  engine.reload(); assert.ok(hit().score > 0);
  assert.equal(usage(), 5 * dim);
});

test('取消位可在排队时或扫描中终止本次请求，不影响同一空间下一次查询', () => {
  const { engine, reads } = fixture(0);
  const stop = new Int32Array(new SharedArrayBuffer(4));
  Atomics.store(stop, 0, 1);
  assert.ok(engine.dense(query('a', { stop })).timedOut);
  assert.equal(reads.length, 0);
  Atomics.store(stop, 0, 0);
  const sp = engine.spaces.get('a');
  const coarse = sp.memory.coarse.bind(sp.memory);
  sp.memory.coarse = (...args) => { const result = coarse(...args); Atomics.store(stop, 0, 1); return result; };
  assert.ok(engine.dense(query('a', { stop })).timedOut);
  assert.equal(reads.length, 0);
  assert.equal(engine.dense(query('a')).hits.length, 3);
});

test('不同会话排队取消互不影响，超时后的检索也会通知 worker 让路', async () => {
  const { core, cleanup } = await workerCore({ name: 'worker-stop' });
  const client = new ThreadClient({ role: 'search', workerData: { mainFile: core.store.file, vecFile: core.vectors.file } });
  try {
    await client.ready;
    const waiting = [];
    const native = client.worker.postMessage.bind(client.worker);
    client.worker.postMessage = (m) => { waiting.push(m); };
    const ac = new AbortController();
    const abandoned = client.request('dense', query('a'), { signal: ac.signal });
    const other = client.request('dense', query('b'));
    const expired = client.request('dense', query('a'), { deadlineAt: wallNow(), graceMs: 0 });
    ac.abort();
    assert.equal((await abandoned).aborted, true);
    assert.ok((await expired).timedOut);
    assert.deepEqual(waiting.map((m) => Atomics.load(m.args.stop, 0)), [1, 0, 1]);
    for (const m of waiting) native(m);
    assert.ok(!(await other).timedOut);
    assert.equal(client.pending.size, 0);
  } finally { await client.terminate(); await cleanup(); }
});

test('真线程与磁盘模式的低频记忆结果相同，删除后不可再命中', async () => {
  for (const budget of [0, 64]) {
    const { core, cleanup } = await workerCore({ name: 'worker-evict-' + budget, config: { worker: { coldCacheMiB: budget } } });
    const w = core.mods.worker;
    try {
      owner(core, 'assertion', 1);
      addText(core, 'assertion', 1, '春天去湖边放风筝');
      await drainQueue(core);
      core.store.run("INSERT INTO activation(owner_kind, owner_id, tier) VALUES ('assertion', 1, 'cold')");
      const q = await w.embedQuery(core, ['湖边放风筝'], { deadlineMs: 2000 });
      assert.ok((await w.start(core)).ok);
      const search = () => w.denseSearch(core, { ...q, includeCold: true, layers: ['memory'] }, { deadlineMs: 3000 });
      assert.equal((await search()).hits[0].ref, 'a1');
      core.store.tx(() => w.dropEmbeddings(core, ['a1']));
      assert.equal((await search()).hits.length, 0);
    } finally { await cleanup(); }
  }
});
