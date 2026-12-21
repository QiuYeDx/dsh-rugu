// 真文件系统上的 QQ 适配器：照桥接的写法（唯一名临时文件 + renameSync 覆盖）写 social-v2.json，
// 用真的 fs.watch 监视目录（§11.1：rename 覆盖之后仍能收到事件），确认读得到、只交一次、坏文件不崩。
// 另外：PM_QQ_BRIDGE_DIR 指向桥接目录时，逐个核对桥接 MCP 服务器里的工具都已分类（只读桥接代码）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createQqBridgeAdapter, QQ_TOOL_CLASSES, HOST_TOOL_CLASSES } from '../../src/adapters/qq-bridge.js';
import { fakeSink, rid, salt as mkSalt, inMsg, socialFile } from './helpers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const TMP = path.join(ROOT, '.tmp');

let renameRetries = 0;
function atomicWriteJson(file, obj) {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  for (let i = 0; i < 6; i++) {
    try { fs.renameSync(tmp, file); return; } catch (e) {
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(e?.code)) throw e;
      renameRetries += 1;      // 桥接的 renameWithRetry 在这里会同步忙等（H2）
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * (i + 1));
    }
  }
  fs.renameSync(tmp, file);
}
const waitFor = async (pred, ms = 4000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (pred()) return true; await new Promise((r) => setTimeout(r, 25)); }
  return pred();
};

test('真文件系统：rename 覆盖写入后 fs.watch 收到事件、防抖读一次；坏文件不崩；停掉后不再读', async (t) => {
  fs.mkdirSync(TMP, { recursive: true });
  const bridgeDir = fs.mkdtempSync(path.join(TMP, 'qq-bridge-'));
  t.after(() => fs.rmSync(bridgeDir, { recursive: true, force: true }));
  const state = path.join(bridgeDir, 'state');
  fs.mkdirSync(state);
  const friend = rid('u');
  const key = `group:${rid('g')}`;
  fs.writeFileSync(path.join(bridgeDir, 'config.json'), JSON.stringify({ allowAllWhenEmpty: true }));
  fs.writeFileSync(path.join(state, 'mode.json'), JSON.stringify({ mode: 'reserved2' }));
  const file = path.join(state, 'social-v2.json');
  let reads = 0;
  const adapter = createQqBridgeAdapter({
    paths: { bridgeDir }, salt: mkSalt(),
    readFile: (p) => { if (p === file) reads += 1; return fs.readFileSync(p, 'utf8'); },
    config: { timing: { quietMs: 60, maxWaitMs: 300, pollMs: 400 } },
  });
  const sink = fakeSink();
  const stop = adapter.start(sink);
  const T = Date.now();
  const recent = [];
  const wrote = [];
  for (let i = 1; i <= 10; i++) {
    recent.push(inMsg({ seq: i, userId: friend, sender: '阿明', text: `第${i}条`, time: T + i }));
    atomicWriteJson(file, socialFile({ [key]: { recent: [...recent] } }));
    wrote.push(Date.now());
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.ok(await waitFor(() => sink.all().length === 10), `收到了 ${sink.all().length} 条`);
  // 防抖把一阵写合成一次读：机器忙的时候 10 毫秒的间隔会被拉长到超过 quietMs，那几次本来就该各读一次（全量测试时偶发，评审）——
  // 上限按真实的写入间隔算：间隔超过 quietMs 的才算新的一阵
  const bursts = 1 + wrote.slice(1).filter((x, i) => x - wrote[i] >= 60).length;
  assert.ok(reads <= Math.max(4, bursts + 3), `10 次写（${bursts} 阵）只读了 ${reads} 次`);
  t.diagnostic(`rename 重试 ${renameRetries} 次，读 ${reads} 次`);
  assert.ok(renameRetries <= 2, `写的一方被读拖累：rename 重试 ${renameRetries} 次`);
  assert.equal(new Set(sink.all().map((o) => o.text)).size, 10);
  // 半截文件：不崩，什么都不交
  fs.writeFileSync(file, '{"conversations": {');
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(sink.all().length, 10);
  atomicWriteJson(file, socialFile({ [key]: { recent: [...recent, inMsg({ seq: 11, userId: friend, sender: '阿明', text: '好了', time: T + 20 })] } }));
  assert.ok(await waitFor(() => sink.all().length === 11));
  assert.equal(sink.all().at(-1).text, '好了');
  stop();
  const r0 = reads;
  atomicWriteJson(file, socialFile({ [key]: { recent: [] } }));
  await new Promise((r) => setTimeout(r, 600));
  assert.equal(reads, r0, '停掉后不再读');
});

// 参考名单取自桥接源码，独立于如故分类表。适配新工具时对照上游更新，在没有本机桥接的 CI 里也能查漏项和多余项。
const BASE_QQ = `
  qq_ask_group_session qq_collect_sticker qq_cross_group_query qq_get_active_members qq_get_forward_msg
  qq_get_group_history qq_get_group_members qq_get_message_detail qq_get_message_images qq_get_my_recent_messages
  qq_get_person qq_get_prompt qq_get_recent_messages qq_get_self_image qq_get_sticker_image qq_get_unread_messages
  qq_list_groups qq_list_stickers qq_list_voices qq_mark_read qq_memory_append qq_memory_clear qq_memory_query
  qq_memory_remove qq_note_person qq_owner_group_rule qq_owner_peek_group qq_preview_image qq_reply qq_report_feedback
  qq_request_mode_change qq_schedule_create qq_schedule_delete qq_schedule_list qq_schedule_update qq_search_images
  qq_send_burst qq_send_group_message qq_send_message qq_send_poke qq_send_private_message qq_send_sticker qq_send_voice
  qq_send_web_image qq_set_sticker_remark qq_set_wake_config qq_slang_query qq_slang_submit qq_social_state qq_status
  qq_sticker_note qq_wait_for_messages
`.trim().split(/\s+/); // dsh-qq 20cb7fd、e113f07
const ACCOUNT_QQ = `
  qq_my_profile qq_qzone_comment qq_qzone_delete qq_qzone_feeds qq_qzone_like qq_qzone_list qq_qzone_post qq_recall
  qq_set_input_status qq_set_nickname qq_set_online_status qq_set_signature qq_speak
`.trim().split(/\s+/); // 6f288a6 加入，170c027 核对

test('桥接 MCP 参考名单：分类表覆盖已适配版本的全部声明，不能漏项或多出拼错的名字', () => {
  assert.deepEqual(Object.keys(QQ_TOOL_CLASSES).sort(), [...BASE_QQ, ...ACCOUNT_QQ].sort());
  assert.deepEqual(Object.keys(HOST_TOOL_CLASSES), ['snowluma_status']);
});

// 只读声明，不加载或执行桥接。实际安装的版本只需要它声明过的工具都有分类。
function checkTools(src, classes, file) {
  const names = new Set();
  for (const call of src.matchAll(/\bserver\s*\.\s*(?:tool|registerTool)\s*\(\s*/g)) {
    if (src.slice(src.lastIndexOf('\n', call.index) + 1, call.index).trimStart().startsWith('//')) continue;
    const name = /^(['"`])([\w.-]+)\1\s*,/.exec(src.slice(call.index + call[0].length))?.[2];
    assert.ok(name, `${file} 有无法识别的工具声明，请核对注册方式`);
    names.add(name);
  }
  assert.ok(names.size, `${file} 未识别到工具声明`);
  const missing = [...names].filter((n) => !Object.hasOwn(classes, n) || !classes[n]);
  assert.deepEqual(missing, [], `${file} 没分类的工具：${missing.join(', ')}`);
  return names;
}

test('桥接 MCP 兼容性：旧版和扩展版都能用，新增未分类工具或无法解析声明仍报错', () => {
  const declarations = (tools) => tools.map((n) => `server.tool(\n  '${n}', schema)`).join('\n');
  const old = declarations(BASE_QQ);
  assert.equal(checkTools(old + '\n// server.tool("unused", schema)', QQ_TOOL_CLASSES, 'qq').size, 52);
  assert.equal(checkTools(declarations([...BASE_QQ, ...ACCOUNT_QQ]), QQ_TOOL_CLASSES, 'qq').size, 65);
  assert.throws(() => checkTools(old + '\nserver.tool("qq_new", schema)', QQ_TOOL_CLASSES, 'qq'), /没分类.*qq_new/);
  assert.throws(() => checkTools('server.registerTool("host_new", schema)', HOST_TOOL_CLASSES, 'host'), /没分类.*host_new/);
  assert.throws(() => checkTools(old + '\nserver.tool(dynamicName, schema)', QQ_TOOL_CLASSES, 'qq'), /无法识别/);
  assert.throws(() => checkTools('', HOST_TOOL_CLASSES, 'host'), /未识别到/);
});

const BRIDGE = process.env.PM_QQ_BRIDGE_DIR;
test('桥接 MCP 服务器里的工具全部已分类（PM_QQ_BRIDGE_DIR 指向桥接目录时才跑；只读桥接代码）', { skip: !BRIDGE && '没设 PM_QQ_BRIDGE_DIR' }, (t) => {
  const check = (file, classes) => checkTools(fs.readFileSync(path.join(BRIDGE, 'src', file), 'utf8'), classes, file);
  const qq = check('mcp-snowluma-safe.js', QQ_TOOL_CLASSES);
  assert.ok(qq.size > 10 && qq.has('qq_send_message'), 'QQ 工具声明异常，请核对桥接版本和注册方式');
  const host = check('mcp-host-server.js', HOST_TOOL_CLASSES);
  t.diagnostic(`桥接源码声明 QQ 工具 ${qq.size} 个、宿主工具 ${host.size} 个，均已分类`);
});
