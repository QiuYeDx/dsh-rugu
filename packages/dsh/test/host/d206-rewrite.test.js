// D206：调用走原有宿主端口，临时预算文件不含聊天。
import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import path from 'node:path';
import { createConfig } from 'rugu-core';
import { createBudget } from '../../src/ports/budget.js';
import { createLlmPort } from '../../src/ports/llm.js';
import { HOST_DEFAULTS } from '../../src/host/config.js';
import { budgetSummary } from '../../src/admin/views.js';
import { tmpDir, rmDir } from '../fakes/index.js';

function fixture(t, cfg = {}) {
  const dir = tmpDir('d206');
  const file = path.join(dir, 'host-budget.json');
  const target = { provider: 'relay-a', model: 'slot-a' };
  const fixed = { provider: 'relay-b', model: 'slot-b' };
  let at = new Date(2026, 10, 8, 13).getTime();
  const clock = () => at;
  const host = { ...HOST_DEFAULTS, llm: { ...HOST_DEFAULTS.llm,
    concurrency: { ...HOST_DEFAULTS.llm.concurrency, rewrite: 1 }, ...cfg } };
  const budgetOpts = { coreConfig: createConfig({}), hostConfig: () => host, file, now: clock };
  const budget = createBudget(budgetOpts);
  const primary = Promise.withResolvers(), issued = [];
  const service = {
    async *stream(opts) {
      issued.push({ model: opts.model, provider: opts.provider, system: opts.system });
      if (opts.system === 'busy') await primary.promise;
      if (opts.system === 'cancel') await new Promise((_, reject) => {
        opts.signal.addEventListener('abort', () => reject(opts.signal.reason), { once: true });
      });
      yield { type: 'usage', usage: { inputTokens: 87, outputTokens: 23 } };
      if (opts.system === 'late') throw Object.assign(Error('closed'), { code: 'TRANSPORT' });
      yield { type: 'text-delta', text: '{}' };
      yield { type: 'finish', reason: { kind: 'stop' } };
    },
  };
  const llm = createLlmPort({ getLlm: () => service, getDefaultSelection: () => target, hostConfig: () => host, budget });
  t.after(() => { primary.resolve(); llm.dispose(); budget.dispose(); rmDir(dir); });
  const ask = (system, use = 'rewrite', signal) => llm.complete({ use, system, signal, messages: [] });
  return { ask, issued, target, fixed, host, llm, budget, primary, budgetOpts, tomorrow() { at += 86400000; } };
}

test('D206 改写不阻塞第二段和第一眼，取消排队不算一次模型调用', { timeout: 5000 }, async (t) => {
  const w = fixture(t);
  const first = w.ask('busy');
  const ac = new AbortController();
  const queued = w.ask('cancel', 'rewrite', ac.signal);
  await tick();
  assert.equal(w.llm.status().queued.rewrite, 1);
  await Promise.all([w.ask('second', 'appraise'), w.ask('first', 'glance')]);
  assert.deepEqual(w.issued.map(x => x.system).sort(), ['busy', 'first', 'second']);
  ac.abort();
  await assert.rejects(queued, { name: 'AbortError' });
  w.primary.resolve();
  await first;
  assert.equal(w.llm.status().queued.rewrite, 0);
  assert.equal(w.budget.status().today.byUse.rewrite.calls, 1);
});

test('D206 等待中跟随切换，在途旧结果不采纳。固定模型和关闭仍生效', async (t) => {
  const w = fixture(t);
  const a = w.ask('busy');
  await tick();
  const b = w.ask('next');
  const stale = assert.rejects(a, { name: 'AbortError' });
  Object.assign(w.target, w.fixed);
  w.primary.resolve();
  await stale;
  await b;
  assert.deepEqual(w.issued.map(x => x.model), ['slot-a', 'slot-b']);
  w.host.llm.target = { provider: 'fixed', model: 'fixed-only' };
  await w.ask('fixed');
  assert.equal(w.issued.at(-1).model, 'fixed-only');
  w.host.llm.target = 'off';
  assert.equal(w.llm.ready('rewrite'), false);
  await assert.rejects(w.ask('off'), { code: 'LLM_OFF' });
  assert.equal(w.issued.length, 3);
});

test('D206 未确认用量只计入已交给宿主却没有有效用量的失败，跨重启、跨日及管理页保留', async (t) => {
  const w = fixture(t);
  const ctrl = new AbortController();
  const p = w.ask('cancel', 'rewrite', ctrl.signal);
  await tick();
  ctrl.abort();
  await assert.rejects(p);
  await assert.rejects(w.ask('late'), { code: 'TRANSPORT' });
  const status = w.budget.status();
  assert.equal(status.today.priceKnown, false);
  const entry = status.today.byUse.rewrite;
  assert.deepEqual([entry.calls, entry.failed, entry.unconfirmed, entry.in, entry.out], [2, 2, 1, 87, 23]);
  assert.equal(budgetSummary(status).today.byUse.rewrite.unconfirmed, 1);
  w.budget.flush();
  const next = createBudget(w.budgetOpts);
  try {
    assert.equal(next.status().today.byUse.rewrite.unconfirmed, 1);
    w.tomorrow();
    const tomorrow = next.status();
    assert.equal(tomorrow.history.at(-1).byUse.rewrite.unconfirmed, 1);
    assert.equal(budgetSummary(tomorrow).history.at(-1).byUse.rewrite.unconfirmed, 1);
    assert.equal(tomorrow.today.byUse.rewrite, undefined);
  } finally { next.dispose(); }
});

test('D206 只发生没有用量回执的失败，第三方价格仍未知，不预估 token 或元', async (t) => {
  const { budget } = fixture(t);
  budget.record('rewrite', null, { provider: 'relay', model: 'slot', failed: true });
  budget.record('rewrite', { in: 0, out: 0 }, { provider: 'relay', model: 'slot', failed: true });
  const today = budget.status().today;
  assert.equal(today.priceKnown, false);
  assert.equal(today.byUse.rewrite.unconfirmed, 2);
  assert.equal(today.uncachedTokens, 0);
  assert.equal(today.byUse.rewrite.yuan, 0);
});
