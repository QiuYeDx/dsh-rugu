// 短调用的宿主流和额度都由本地替身提供。
import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick, setTimeout as pause } from 'node:timers/promises';
import { createLlmPort } from '../../src/ports/llm.js';
import { HOST_DEFAULTS } from '../../src/host/config.js';

function fixture(t, ms = 70, resolveModelInfo = undefined) {
  const target = { provider: 'relay-a', model: 'slot-a' };
  const issued = [], charges = [], held = [];
  const config = { ...HOST_DEFAULTS, llm: { ...HOST_DEFAULTS.llm,
    timeoutMs: { ...HOST_DEFAULTS.llm.timeoutMs, glance: ms, rewrite: ms },
    concurrency: { ...HOST_DEFAULTS.llm.concurrency, glance: 1, rewrite: 1 } } };
  const usage = { type: 'usage', usage: { inputTokens: 60, cachedInputTokens: 4, outputTokens: 8 } };
  const service = {
    resolveModelInfo,
    stream(opts) {
      const entry = { opts, closed: 0 };
      issued.push(entry);
      if (opts.system === 'ok') return (async function* () {
        yield usage;
        yield { type: 'text-delta', text: 'complete' };
        yield { type: 'finish', reason: { kind: 'stop' } };
      })();
      const gate = Promise.withResolvers();
      held.push(gate);
      let index = 0;
      const chunks = opts.system === 'after' ? [{ type: 'text-delta', text: 'partial' }, usage] : [];
      return {
        [Symbol.asyncIterator]() { return this; },
        async next() { return index < chunks.length ? { value: chunks[index++], done: false } : gate.promise; },
        async return() {
          entry.closed++;
          if (opts.system === 'reject') throw new Error('already closed');
          if (opts.system === 'stuck') return gate.promise;
          return { done: true };
        },
      };
    },
  };
  const port = createLlmPort({ getLlm: () => service, getDefaultSelection: () => target, hostConfig: () => config,
    budget: { record: (use, u, meta) => charges.push({ use, usage: u, meta }) } });
  const ask = (system, use = 'glance', signal) => port.complete({ system, use, messages: [], signal });
  t.after(() => { port.dispose(); for (const g of held) g.resolve({ done: true }); });
  return { ask, port, target, config, issued, charges, held };
}

for (const use of ['glance', 'rewrite']) {
  test('D212 无响应的宿主流不占住下一次 ' + use + '，已收用量只报一次', { timeout: 3000 }, async t => {
    const w = fixture(t);
    const first = assert.rejects(w.ask('after', use), { code: 'TIMEOUT' });
    const second = w.ask('ok', use);
    await first;
    assert.equal((await second).text, 'complete');
    assert.equal(w.issued.length, 2);
    assert.equal(w.issued[0].closed, 1);
    assert(w.issued[0].opts.signal.aborted);
    assert.equal(w.charges[0].meta.failed, true);
    assert.equal(w.charges[0].usage.out, 8);
    assert.equal(w.port.status().shortCalls.afterText, 1);
    w.held[0].reject(Error('late'));
    await tick();
    assert.equal(w.charges.length, 2);
    assert.equal(w.port.status().shortCalls.active, 0);
  });
}
test('D212 对方连关闭都不理，额外占位有界，分用途、分路线，原调用结束后释放', { timeout: 3000 }, async t => {
  const w = fixture(t);
  for (let i = 0; i < 2; i++) await assert.rejects(w.ask('stuck'), { code: 'TIMEOUT' });
  await assert.rejects(w.ask('ok'), { code: 'LLM_BUSY' });
  assert.equal(w.charges.length, 2);
  assert(w.charges.every(x => x.meta.failed && x.usage == null));
  assert.equal(w.port.status().shortCalls.beforeText, 2);
  assert.equal(w.port.status().shortCalls.blocked, 1);
  await w.ask('ok', 'rewrite');
  w.target.model = 'slot-b';
  await w.ask('ok');
  w.target.model = 'slot-a';
  w.held[0].resolve({ done: true });
  await tick();
  await w.ask('ok');
  assert.equal(w.issued.length, 5);
});
test('D212 档位解析也受时限约束，还没发给模型不记一次，恢复后重新解析', { timeout: 3000 }, async t => {
  let calls = 0;
  const gate = Promise.withResolvers();
  t.after(() => gate.resolve({}));
  const w = fixture(t, 80, async () => ++calls === 1 ? gate.promise : { reasoning: { efforts: ['low'] } });
  await assert.rejects(w.ask('ok'), { code: 'TIMEOUT' });
  assert.equal(w.issued.length, 0);
  assert.equal(w.charges.length, 0);
  assert.equal(w.port.status().shortCalls.beforeSend, 1);
  await w.ask('ok');
  assert.equal(w.issued[0].opts.reasoningEffort, 'low');
  gate.resolve({});
  await tick();
  await w.ask('ok');
  assert.equal(w.issued[1].opts.reasoningEffort, 'low');
});
test('D212 取消、切换和释放会通知正在等待的流，关闭异常不误计费，固定的选择不受影响', { timeout: 3000 }, async t => {
  const w = fixture(t, 5000);
  const controller = new AbortController();
  const a = assert.rejects(w.ask('reject', 'rewrite', controller.signal), { code: 'ABORTED' });
  await tick();
  controller.abort();
  await a;
  const b = assert.rejects(w.ask('reject'), { code: 'ABORTED' });
  await tick();
  w.target.model = 'slot-b';
  w.port.configChanged();
  await b;
  w.config.llm = { ...w.config.llm, perUse: { glance: { provider: 'fixed', model: 'special' } } };
  const c = assert.rejects(w.ask('stuck'), { code: 'ABORTED' });
  await tick();
  w.target.model = 'slot-c';
  w.port.configChanged();
  await pause(10);
  assert.equal(w.issued[2].opts.model, 'special');
  assert.equal(w.issued[2].opts.signal.aborted, false);
  w.port.dispose();
  await c;
  assert.equal(w.issued.length, 3);
  assert(w.issued.every(x => x.closed === 1 && x.opts.signal.aborted));
  assert.equal(w.charges.length, 3);
  assert.equal(w.port.status().shortCalls.cancelled, 3);
});
