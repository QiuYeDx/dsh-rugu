import test from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.js';

test('手动补整理需要确认，令牌绑定批量并且只能用一次。不给页面选聊天、模型或原文', async () => {
  const s = setup();
  const name = 'extract.retryBadOutput';
  const calls = [];
  s.pm.maintenance = { retryBadOutput({ limit }) { calls.push(limit); return { advanced: Math.min(3, limit) }; } };
  for (const input of [{}, { limit: 0 }, { limit: 2 }, { limit: '5' }, { limit: 100 }, { limit: 1, settingKey: 'other' },
    { limit: 5, model: 'other' }, { limit: 1, text: 'other' }]) {
    assert.equal((await s.act(name, input)).status, 400);
  }
  assert.equal((await s.act(name, { limit: 1 })).status, 428);
  const { token } = await s.prepare(name, { limit: 1 });
  assert.notEqual((await s.act(name, { limit: 5, confirm: { token } })).status, 200);
  assert.deepEqual(calls, []);
  const one = await s.confirmAct(name, { limit: 1 });
  assert.equal(one.status, 200);
  assert.deepEqual(one.body.result, { advanced: 1 });
  assert.notEqual((await s.act(name, { limit: 1, confirm: { token: one.pr.token } })).status, 200);
  const batch = await s.confirmAct(name, { limit: 5 });
  assert.equal(batch.status, 200);
  assert.deepEqual(batch.body.result, { advanced: 3 });
  assert.deepEqual(calls, [1, 5]);
});

test('旧核心不支持时，不会回落到恢复所有推迟任务', async () => {
  const s = setup();
  let calls = 0;
  s.pm.maintenance = { resumeExtraction() { calls++; } };
  const result = await s.confirmAct('extract.retryBadOutput', { limit: 1 });
  assert.equal(result.status, 503);
  assert.equal(calls, 0);
});
