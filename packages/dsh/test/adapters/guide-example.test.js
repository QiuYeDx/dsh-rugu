// docs/写适配器.md 里的示例代码要一直能跑（D192）：从文档里抽出来，原样接在真的记忆核心和服务外壳上。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createPersonaMemory } from 'rugu-core';
import { fakePorts } from 'rugu-core/testing';
import { validatePerceptionAdapter, validateSettingDescriptor, settingIdLeaksAccount } from 'rugu-core/contract';
import { createServiceFacade } from '../../src/host/service.js';
import { validateBinding } from '../../src/binding/index.js';
import { tmpDir, rmDir } from '../fakes/index.js';

const DOC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../docs/写适配器.md');
const blocks = () => [...fs.readFileSync(DOC, 'utf8').replace(/\r\n/g, '\n').matchAll(/```js\n([\s\S]*?)```/g)].map((m) => m[1]);
async function load(dir, name, marker) {
  const code = blocks().find((b) => b.includes(marker));
  assert.ok(code, `文档里有 ${marker}`);
  const file = path.join(dir, name);
  fs.writeFileSync(file, code);
  return import(pathToFileURL(file).href);
}
const until = async (fn) => { for (let i = 0; i < 300; i += 1) { if (fn()) return true; await new Promise((r) => setTimeout(r, 10)); } return false; };

test('写适配器.md：示例适配器经 personaMemory 服务注册，消息入库、认得出主人和她自己；重开从游标接着读、不重复；坏行不影响别的', async () => {
  const dir = tmpDir('guide-adapter');
  let off = () => {};
  let pm = null;
  try {
    const { createMyAdapter } = await load(dir, 'adapter.mjs', 'export function createMyAdapter');
    const { createMyBinding } = await load(dir, 'binding.mjs', 'export function createMyBinding');
    const file = path.join(dir, 'messages.jsonl');
    const t0 = fakePorts().clock.now() - 60_000;
    const line = (seq, user, text, extra = {}) => `${JSON.stringify({ seq, id: `m${seq}`, group: 'group-0001', user, name: `n-${user}`, text, time: t0 + seq * 1000, atBot: false, ...extra })}\n`;
    const mk = () => createMyAdapter({ file, salt: 'test-salt', selfId: 'user-her1', ownerId: 'user-own1', groups: [{ id: 'group-0001', name: '爬山群', size: 8 }], pollMs: 10 });

    const a = mk();
    assert.equal(validatePerceptionAdapter(a).ok, true);
    a.start({ cursor: () => null, observe() { assert.fail('还没有文件，不该有消息'); }, describe() {} })();   // 桥还没写过文件：不出错
    fs.writeFileSync(file, line(1, 'user-aaa1', '周六去爬山吗') + line(2, 'user-own1', '她去不去', { atBot: true }) + line(3, 'user-her1', '去呀') + line(4, 'user-aaa1', '别的群的', { group: 'group-9999' }) + '{"seq": 5, "id": "m5", "gro');

    const open = () => createPersonaMemory({ dataDir: path.join(dir, 'data'), ports: fakePorts(), startWorker: false });
    const rows = () => { const d = new DatabaseSync(path.join(dir, 'data', 'persona-memory.db'), { readOnly: true }); try { return d.prepare('SELECT text, actor_self, addressed, attention, actor_entity_id, setting_key FROM percepts ORDER BY id').all(); } finally { d.close(); } };
    const bindings = [];
    const svc = createServiceFacade({ log: { warn() {} }, onBinding: (b) => { bindings.push(b); return () => {}; }, validateBinding });
    const binding = createMyBinding({ adapterId: 'my-bridge', presets: ['my-chat'], groupOfSession: (id) => (id === 's1' ? 'group-0001' : null), settingOf: (g) => `set-${g}` });
    off = svc.facade.registerAdapter(a, { binding });   // 核心还没开：先排队
    assert.equal(bindings.length, 1, '绑定合格');
    pm = await open();
    svc.attach(pm);
    assert.ok(await until(() => rows().length === 3));
    let r = rows();
    assert.deepEqual(r.map((x) => [x.text, x.actor_self, x.addressed, x.attention]), [['周六去爬山吗', 0, 'ambient', 'peripheral'], ['她去不去', 0, 'to-her', 'attended'], ['去呀', 1, 'by-her', 'attended']]);
    const owner = new DatabaseSync(path.join(dir, 'data', 'persona-memory.db'), { readOnly: true });
    assert.equal(owner.prepare('SELECT authority FROM entities WHERE id = ?').get(r[1].actor_entity_id)?.authority, 'principal', '主人认得出');
    assert.equal(owner.prepare('SELECT count(*) AS n FROM settings WHERE label = ?').get('爬山群').n, 1);
    owner.close();

    // 关掉再开：从游标接着读（那条写了一半的补齐了），已经记过的不重复
    svc.detach();
    await pm.close();
    fs.writeFileSync(file, line(1, 'user-aaa1', '周六去爬山吗') + line(2, 'user-own1', '她去不去', { atBot: true }) + line(3, 'user-her1', '去呀') + line(4, 'user-aaa1', '别的群的', { group: 'group-9999' }) + line(5, 'user-aaa1', '那八点见'));
    pm = await open();
    svc.attach(pm);
    assert.ok(await until(() => rows().length === 4));
    r = rows();
    assert.equal(r[3].text, '那八点见');
    off();
    await pm.close();
    pm = null;

    // 场合描述合格，id 里没有群号、账号
    const seen = [];
    const stop = mk().start({ cursor: () => null, observe: (o) => seen.push(...o), describe() {} });
    stop();
    const sid = seen[0].settingId;
    assert.equal(validateSettingDescriptor(mk().describeSetting(sid)).ok, true);
    assert.equal(settingIdLeaksAccount(sid, [...seen.flatMap((o) => o.actor.claims), { kind: 'account', id: 'group-0001' }]), false);

    // 绑定：认得出的会话、说话的工具说清楚说给哪儿
    assert.deepEqual(binding.claimSession({ id: 's1' }), { settingId: 'set-group-0001', confidence: 'specific' });
    assert.equal(binding.claimSession({ id: 'other' }), null);
    const u = binding.tools[0].resolve({ group: 'group-0001', text: '好' }, { sessionId: 's1', callId: 'c1', homeSettingId: 'x' });
    assert.deepEqual([u.channel.targetSettingId, u.text], ['set-group-0001', ['好']]);
  } finally {
    // 断言没过也要停掉定时器、关库，不然测试进程退不出来
    off();
    try { await pm?.close(); } catch { /* 已经关了 */ }
    rmDir(dir);
  }
});
