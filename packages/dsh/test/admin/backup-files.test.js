// 备份这一页和本机文件打交道的部分（D180）：在文件夹中显示、分块上传导入、一次性下载票、删除手动 / 导入的包、每种留几份。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { setup, ORIGIN } from './helpers.js';
import { ROUTES } from '../../src/admin/index.js';
import { revealCommand, reveal, createUploads, createTickets, CHUNK_MAX, UPLOAD_IDLE_MS } from '../../src/admin/files.js';

const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `rugu-${n}-`));

test('revealCommand：macOS 选中文件 / 打开目录；Windows explorer /select；其他系统 xdg-open 打开所在目录', () => {
  assert.deepEqual(revealCommand('/a/b.pmpack', { isFile: true, platform: 'darwin' }), { cmd: 'open', args: ['-R', '/a/b.pmpack'], verbatim: false });
  assert.deepEqual(revealCommand('/a', { isFile: false, platform: 'darwin' }), { cmd: 'open', args: ['/a'], verbatim: false });
  assert.deepEqual(revealCommand('C:\\x y\\b.pmpack', { isFile: true, platform: 'win32' }), { cmd: 'explorer.exe', args: ['/select,"C:\\x y\\b.pmpack"'], verbatim: true });
  assert.deepEqual(revealCommand('/a/b.pmpack', { isFile: true, platform: 'linux' }), { cmd: 'xdg-open', args: ['/a'], verbatim: false });
});

test('reveal：插件自己的目录不在就建；别的不在就显示上一层；启动不了文件管理器 → UNAVAILABLE；不收相对路径', async () => {
  const dir = tmp('reveal');
  try {
    const spawned = [];
    const fakeSpawn = (fail) => (cmd, args, opt) => {
      spawned.push({ cmd, args, opt });
      const c = new EventEmitter();
      c.unref = () => { c.unrefed = true; };
      setImmediate(() => c.emit(fail ? 'error' : 'spawn', fail ? Object.assign(new Error('x'), { code: 'ENOENT' }) : undefined));
      return c;
    };
    const want = path.join(dir, 'backup', 'imported');
    assert.deepEqual(await reveal(want, { create: true, platform: 'darwin', spawn: fakeSpawn(false) }), { shown: want });
    assert.ok(fs.statSync(want).isDirectory());
    assert.deepEqual(spawned.at(-1).args, [want]);
    assert.equal(spawned.at(-1).opt.detached, true);
    const gone = path.join(dir, 'nope', 'x.pmpack');
    await assert.rejects(reveal(gone, { platform: 'darwin', spawn: fakeSpawn(false) }), (e) => e.code === 'NOT_FOUND');
    const f = path.join(dir, 'a.pmpack');
    fs.writeFileSync(f, 'x');
    const missing = path.join(dir, 'b.pmpack');
    assert.deepEqual(await reveal(missing, { platform: 'darwin', spawn: fakeSpawn(false) }), { shown: dir }, '文件不在了就显示它所在的目录');
    await reveal(f, { platform: 'darwin', spawn: fakeSpawn(false) });
    assert.deepEqual(spawned.at(-1).args, ['-R', f]);
    await assert.rejects(reveal(f, { platform: 'linux', spawn: fakeSpawn(true) }), (e) => e.code === 'UNAVAILABLE');
    await assert.rejects(reveal('relative/dir', { spawn: fakeSpawn(false) }), (e) => e.code === 'UNAVAILABLE');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('uploads：按顺序追加、接不上的位置拒绝并告诉已收到多少、超出大小拒绝、没传完不能交、半小时没动静作废', async () => {
  const dir = tmp('uploads');
  try {
    let t = 0;
    const u = createUploads({ dir: () => dir, now: () => t });
    assert.throws(() => u.start(0), (e) => e.code === 'BAD_UPLOAD');
    const { id, chunk } = u.start(10);
    assert.ok(chunk > 0 && chunk <= CHUNK_MAX);
    assert.deepEqual(await u.append(id, 0, Buffer.from('hello')), { got: 5, size: 10 });
    await assert.rejects(u.append(id, 0, Buffer.from('hello')), (e) => e.code === 'BAD_UPLOAD' && e.got === 5);
    assert.throws(() => u.take(id), (e) => e.code === 'BAD_UPLOAD');
    await assert.rejects(u.append(id, 5, Buffer.from('world!')), (e) => e.code === 'BAD_UPLOAD');
    await u.append(id, 5, Buffer.from('world'));
    const file = u.take(id);
    assert.equal(fs.readFileSync(file, 'utf8'), 'helloworld');
    assert.throws(() => u.take(id), (e) => e.code === 'NOT_FOUND', '交出去以后不再跟踪');
    const b = u.start(3);
    t += UPLOAD_IDLE_MS + 1;
    await assert.rejects(u.append(b.id, 0, Buffer.from('abc')), (e) => e.code === 'NOT_FOUND');
    assert.equal(fs.readdirSync(dir).filter((f) => f.endsWith('.partial')).length, 1, '作废的临时文件删了，交出去的那个归调用方');
    const c = u.start(3);
    u.cancel(c.id);
    assert.equal(u.size, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('tickets：60 秒内有效、只能用一次、不认识的拒绝', () => {
  let t = 0;
  const k = createTickets({ now: () => t });
  const a = k.issue({ file: '/x/a.pmpack', name: 'a.pmpack' });
  assert.equal(k.redeem(a.ticket).file, '/x/a.pmpack');
  assert.equal(k.redeem(a.ticket), null);
  const b = k.issue({ file: '/x/b', name: 'b' });
  t += 61_000;
  assert.equal(k.redeem(b.ticket), null);
  assert.equal(k.redeem('../../etc/passwd'), null);
});

test('导入（HTTP）：importStart → 分块 POST admin.upload → importFinish 把临时文件交给核心（move），结果不带路径', async () => {
  const inc = tmp('incoming');
  try {
    const s = setup();
    s.pm.admin.backup.dirs = () => ({ root: path.dirname(inc), imported: inc, incoming: inc, export: path.join(inc, 'export'), offsite: null });
    const data = Buffer.from('PMPACK\0\x01 pretend this is a pack');
    const st = await s.act('backup.importStart', { size: data.length });
    assert.equal(st.status, 200);
    const { id } = st.body.result;
    const post = (offset, body, headers = {}) => s.h.upload(new Request(`${ORIGIN}${ROUTES.upload}?id=${id}&offset=${offset}`, {
      method: 'POST', headers: s.headers({ 'content-type': 'application/octet-stream', ...headers }), body }));
    let r = await post(0, data.subarray(0, 10));
    assert.equal(r.status, 200);
    assert.deepEqual((await r.json()).result, { got: 10, size: data.length });
    r = await post(0, data.subarray(0, 10));
    assert.equal(r.status, 400);
    assert.equal((await r.json()).got, 10, '接不上的时候告诉页面从哪儿接着传');
    assert.equal((await post(10, data.subarray(10), { 'content-type': 'application/json' })).status, 415);
    assert.equal((await s.h.upload(new Request(`${ORIGIN}${ROUTES.upload}?id=${id}&offset=10`, { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'sec-fetch-site': 'same-origin' }, body: data.subarray(10) }))).status, 403, '要令牌');
    assert.equal((await post(10, Buffer.alloc(CHUNK_MAX + 1))).status, 413);
    r = await post(10, data.subarray(10));
    assert.equal(r.status, 200);
    let handed = null;
    const real = s.pm.admin.backup.importPack;
    s.pm.admin.backup.importPack = async (file, o) => { handed = { file, bytes: fs.readFileSync(file), o }; fs.rmSync(file); return real(file, o); };
    const fin = await s.act('backup.importFinish', { id });
    assert.equal(fin.status, 200);
    assert.deepEqual(handed.bytes, data);
    assert.equal(handed.o.move, true);
    assert.ok(handed.file.startsWith(inc));
    assert.equal(fin.body.result.pack.location, 'imported');
    assert.equal(fin.body.result.pack.removable, true);
    assert.ok(!JSON.stringify(fin.body).includes('E:\\\\data'), '不把完整路径给页面');
    assert.equal(fin.body.result.verify.ok, true);
    assert.equal((await s.act('backup.importFinish', { id })).status, 404, '交过一次就没有了');
    assert.deepEqual(fs.readdirSync(inc).filter((f) => f.endsWith('.partial')), []);
    // 取消：临时文件删掉
    const c = (await s.act('backup.importStart', { size: 5 })).body.result;
    assert.equal((await s.act('backup.importCancel', { id: c.id })).status, 200);
    assert.deepEqual(fs.readdirSync(inc).filter((f) => f.endsWith('.partial')), []);
    // 核心说不是记忆包：422，临时文件也删掉
    s.pm.admin.backup.importPack = async () => { throw Object.assign(new Error('这不是如故的记忆包（.pmpack），或者文件不完整'), { name: 'ImportError', code: 'NOT_A_PACK' }); };
    const d = (await s.act('backup.importStart', { size: 3 })).body.result;
    await s.h.upload(new Request(`${ORIGIN}${ROUTES.upload}?id=${d.id}&offset=0`, { method: 'POST', headers: s.headers({ 'content-type': 'application/octet-stream' }), body: Buffer.from('abc') }));
    const bad = await s.act('backup.importFinish', { id: d.id });
    assert.equal(bad.status, 422);
    assert.equal(bad.body.code, 'NOT_A_PACK');
    assert.deepEqual(fs.readdirSync(inc).filter((f) => f.endsWith('.partial')), []);
    assert.equal((await s.act('backup.importStart', { size: 0 })).status, 400);
  } finally { fs.rmSync(inc, { recursive: true, force: true }); }
});

test('下载票：files.ticket 给一次性的地址，不带令牌也能下载一次；第二次、过期的 404；跨站 403', async () => {
  const dir = tmp('dl');
  try {
    fs.writeFileSync(path.join(dir, 'pm-export-20261104T063000Z.jsonl'), '{"type":"header"}\n');
    const s = setup({ exportDir: dir });
    const r = await s.act('files.ticket', { name: 'pm-export-20261104T063000Z.jsonl' });
    assert.equal(r.status, 200);
    assert.match(r.body.result.url, /^admin\.export\?t=[A-Za-z0-9_-]{32}$/);
    assert.equal(r.body.result.size, 18);
    const get = (headers = {}) => s.h.file(new Request(`${ORIGIN}${ROUTES.file}?${r.body.result.url.split('?')[1]}`, { headers }));
    assert.equal((await get({ 'sec-fetch-site': 'cross-site' })).status, 403);
    const ok = await get({ 'sec-fetch-site': 'same-origin' });
    assert.equal(ok.status, 200);
    assert.equal(await ok.text(), '{"type":"header"}\n');
    assert.match(ok.headers.get('content-disposition'), /^attachment; filename="pm-export-20261104T063000Z\.jsonl"$/);
    assert.equal((await get({ 'sec-fetch-site': 'same-origin' })).status, 404, '只能用一次');
    const r2 = await s.act('files.ticket', { name: 'pm-export-20261104T063000Z.jsonl' });
    s.clock.t += 61_000;
    assert.equal((await s.h.file(new Request(`${ORIGIN}${ROUTES.file}?${r2.body.result.url.split('?')[1]}`))).status, 404, '过期了');
    assert.equal((await s.act('files.ticket', { name: 'pm-export-missing.jsonl' })).status, 404);
    assert.equal((await s.act('files.ticket', { id: 1 })).status, 404, '登记里的包文件不在这台电脑上');
    assert.equal((await s.act('files.ticket', { what: 'backup' })).status, 400, '目录不能下载');
    assert.equal((await s.act('files.ticket', { id: 1, name: 'pm-export-x.jsonl' })).status, 400, '只能指一个');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('files.reveal：路径由服务端查（备份目录、导入目录、某一份包、数据目录）；不收路径；异地没设 → 503', async () => {
  const s = setup();
  for (const [body, want, create] of [
    [{ what: 'backup' }, 'E:\\data\\memory\\backup', true],
    [{ what: 'imported' }, 'E:\\data\\memory\\backup\\imported', true],
    [{ what: 'offsite' }, 'D:\\备份\\记忆', false],
    [{ what: 'data' }, 'E:\\data\\memory', false],
    [{ id: 101 }, 'E:\\data\\memory\\backup\\imported\\weekly-20260924T043000Z-a1b2c3.pmpack', false],
  ]) {
    const r = await s.act('files.reveal', body);
    assert.equal(r.status, 200, JSON.stringify(body));
    assert.deepEqual(s.reveals.at(-1), { path: want, create }, JSON.stringify(body));
  }
  assert.equal((await s.act('files.reveal', { path: 'C:\\Windows' })).status, 400);
  assert.equal((await s.act('files.reveal', { what: 'system' })).status, 400);
  assert.equal((await s.act('files.reveal', {})).status, 400);
  assert.equal((await s.act('files.reveal', { id: 9999 })).status, 404);
  const e = setup({ scenario: 'empty' });
  assert.equal((await e.act('files.reveal', { what: 'offsite' })).status, 503);
  const down = setup({ reveal: async () => { throw Object.assign(new Error('这台电脑上打不开文件夹窗口'), { code: 'UNAVAILABLE' }); } });
  const r = await down.act('files.reveal', { what: 'backup' });
  assert.equal(r.status, 503);
  assert.match(r.body.error, /打不开文件夹窗口/);
});

test('backup.remove：只有手动备份和导入的能删（要确认）；自动备份 prepare 就拒绝', async () => {
  const s = setup();
  const daily = await s.prepare('backup.remove', { id: 1 });
  assert.match(daily.refuse, /轮转/);
  assert.equal((await s.act('backup.remove', { id: 101 })).status, 428);
  const r = await s.confirmAct('backup.remove', { id: 101 });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.result, { removed: true });
  assert.equal(s.callsOf('admin.backup.remove')[0].args[0], 'E:\\data\\memory\\backup\\imported\\weekly-20260924T043000Z-a1b2c3.pmpack');
  assert.equal(r.pr.preview.pack.location, 'imported');
  const manual = (await s.view('backups')).body.data.packs.items.find((b) => b.kind === 'manual');
  assert.equal(manual.removable, true);
  assert.equal((await s.confirmAct('backup.remove', { id: manual.id })).status, 200);
  const ro = setup({ scenario: 'errors' });
  assert.notEqual((await ro.act('backup.remove', { id: 101 })).status, 200);
});

test('backup.keep：每种留几份经宿主写配置；范围之外、没给、多给的键都拒绝', async () => {
  const s = setup();
  const r = await s.act('backup.keep', { daily: 14, monthly: 6 });
  assert.equal(r.status, 200);
  const set = s.hostCallsOf('config.set').at(-1);
  assert.deepEqual(set.args[0], { backup: { retention: { daily: 14, monthly: 6 } } });
  for (const bad of [{ daily: 0 }, { weekly: 53 }, {}, { export: 3 }, { daily: 1.5 }]) assert.equal((await s.act('backup.keep', bad)).status, 400, JSON.stringify(bad));
});

test('backup.verify：加密的包缺恢复码 → needsCode（不算验证失败）；给对了就通过', async () => {
  const s = setup();
  const a = await s.act('backup.verify', { id: 101 });
  assert.equal(a.status, 200);
  assert.deepEqual(a.body.result, { ok: false, errors: ['no-key'], needsCode: true });
  const b = await s.act('backup.verify', { id: 101, recoveryCode: 'PM7Q-4KX2-9WZD-HT3M-8RBV-C6NE' });
  assert.equal(b.body.result.ok, true);
  assert.equal(b.body.result.needsCode, false);
});

test('backups 视图：带「存在哪儿」的目录、每种留几份；每份带能不能删；导入的标 location = imported', async () => {
  const s = setup();
  const d = (await s.view('backups')).body.data;
  assert.deepEqual(d.dirs, { root: 'E:\\data\\memory\\backup', imported: 'E:\\data\\memory\\backup\\imported', export: 'E:\\data\\memory\\backup\\export', offsite: 'D:\\备份\\记忆' });
  assert.deepEqual(d.keep, { daily: 7, weekly: 4, monthly: 12, preOp: 10 });
  const imp = d.packs.items.find((b) => b.id === 101);
  assert.equal(imp.location, 'imported');
  assert.equal(imp.removable, true);
  assert.equal(d.packs.items.find((b) => b.kind === 'daily').removable, false);
  // 老的核心没有 dirs()：从导出目录倒推
  const old = setup({ exportDir: path.join(os.tmpdir(), 'x', 'backup', 'export') });
  delete old.pm.admin.backup.dirs;
  const o = (await old.view('backups')).body.data.dirs;
  assert.equal(o.root, path.join(os.tmpdir(), 'x', 'backup'));
  assert.equal(o.imported, path.join(os.tmpdir(), 'x', 'backup', 'imported'));
});
