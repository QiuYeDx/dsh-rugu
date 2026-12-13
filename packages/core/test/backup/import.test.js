// 导入、移除（D180）：主人从别处拿来的记忆包收进 <备份目录>/imported/，登记成 location = 'imported'：
// 不参与轮转、不算「上次备份」、不顶替今天的日包、不拿来演练；加密的包缺恢复码时不标红；只有手动备份和导入的能移除。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createBackupCore, quietMods, seedSetting, seedEntity, seedPercept } from './harness.js';
import { openDatabase, migrate, MIGRATIONS } from '../../src/store/index.js';
import { HOUR, DAY } from '../fakes/index.js';
import { tmpDir, rmDir } from '../helpers.js';

const FAST = { backup: { scrypt: { N: 1024, r: 8, p: 1 } } };
const run = (name, fn, opt = {}) => async () => {
  const h = await createBackupCore({ name, mods: quietMods(), config: { ...FAST, ...(opt.config ?? {}) } });
  try { await fn(h.core, h); } finally { await h.cleanup(); }
};
function seed(core) {
  const sk = seedSetting(core);
  const a = seedEntity(core, { name: '阿明' });
  seedPercept(core, { settingKey: sk, actor: a, text: '我表哥开网约车' });
}

/** 在另一台「电脑」上做一份包，拷到 dest（模拟下载下来的文件）。 */
async function packFromElsewhere(name, { kind = 'daily', encrypted = false, at } = {}) {
  const off = encrypted ? tmpDir(`${name}-off`) : null;
  const h = await createBackupCore({ name, mods: quietMods(), config: { backup: { ...FAST.backup, ...(off ? { offsiteDir: off } : {}) } } });
  try {
    if (at != null) h.ports.clock.set?.(at);
    seed(h.core);
    let code = null;
    if (encrypted) code = (await h.core.mods.backup.setupEncryption(h.core)).recoveryCode;
    const packs = await h.core.mods.backup.createPack(h.core, { kind });
    const p = encrypted ? packs.find((x) => x.location === 'offsite') : packs[0];
    const dest = path.join(tmpDir(`${name}-dl`), `downloaded-${kind}.pmpack`);
    fs.copyFileSync(p.path, dest);
    return { file: dest, code, createdAt: p.createdAt };
  } finally { await h.cleanup(); if (off) rmDir(off); }
}

test('importPack：收进导入目录（文件名不带原名），登记成 imported，验证通过；原文件 move 时删掉、不 move 时留着', run('imp-basic', async (core) => {
  seed(core);
  const src = await packFromElsewhere('imp-basic-src');
  const r = await core.mods.backup.importPack(core, src.file, {});
  assert.equal(r.duplicate, false);
  assert.equal(r.needsCode, false);
  assert.equal(r.verify.ok, true);
  assert.equal(r.pack.location, 'imported');
  assert.equal(r.pack.verifyStatus, 'ok');
  const dirs = core.mods.backup.dirs(core);
  assert.equal(path.dirname(r.pack.path), dirs.imported);
  assert.ok(!path.basename(r.pack.path).includes('downloaded'), '文件名由核心起');
  assert.ok(fs.existsSync(src.file), '不 move 就留着原文件');
  assert.equal(dirs.incoming, path.join(dirs.imported, '.incoming'));
  assert.equal(dirs.offsite, null);

  // 同一个文件再导入：不再存一份，返回原来那份；move 时临时文件删掉
  const again = await core.mods.backup.importPack(core, src.file, { move: true });
  assert.equal(again.duplicate, true);
  assert.equal(again.pack.id, r.pack.id);
  assert.ok(!fs.existsSync(src.file));
  assert.equal(core.store.get("SELECT count(*) AS n FROM backups WHERE location = 'imported' AND deleted_at IS NULL").n, 1);
  rmDir(path.dirname(src.file));
}));

test('importPack：不是记忆包、找不到文件 → ImportError，什么都不登记', run('imp-bad', async (core) => {
  const dir = tmpDir('imp-bad-files');
  try {
    const junk = path.join(dir, 'junk.pmpack');
    fs.writeFileSync(junk, 'not a pack at all');
    await assert.rejects(core.mods.backup.importPack(core, junk, {}), (e) => e.name === 'ImportError' && e.code === 'NOT_A_PACK');
    await assert.rejects(core.mods.backup.importPack(core, path.join(dir, 'missing.pmpack'), {}), (e) => e.name === 'ImportError' && e.code === 'NOT_FOUND');
    assert.equal(core.store.get('SELECT count(*) AS n FROM backups').n, 0);
    assert.ok(fs.existsSync(junk), '不是记忆包的文件不动');
  } finally { rmDir(dir); }
}));

test('导入的包：不参与轮转、不算上次备份、不顶替今天的日包、不拿来演练', run('imp-rotate', async (core, h) => {
  seed(core);
  // 别处的日包比这里的都新
  h.ports.clock.advance(2 * HOUR);
  const src = await packFromElsewhere('imp-rotate-src', { at: h.ports.clock.now() + 3 * DAY });
  const before = core.mods.backup.duePacks(core, core.now());
  assert.ok(before.includes('daily'));
  const r = await core.mods.backup.importPack(core, src.file, { move: true });
  assert.equal(r.verify.ok, true);
  assert.deepEqual(core.mods.backup.duePacks(core, core.now()), before, '导入的日包不顶替今天该做的');
  assert.equal(core.mods.backup.overview(core).last, null, '「上次备份」只看这台电脑自己做的');
  const own = (await core.mods.backup.createPack(core, { kind: 'daily' }))[0];
  assert.equal(core.mods.backup.overview(core).last.path, own.path);
  core.config.update({ backup: { retention: { daily: 1 } } });
  for (let i = 0; i < 2; i++) { h.ports.clock.advance(HOUR); await core.mods.backup.createPack(core, { kind: 'daily' }); }
  await core.mods.backup.rotate(core);
  assert.ok(fs.existsSync(r.pack.path), '导入的不被轮转删掉');
  assert.equal(core.store.get("SELECT count(*) AS n FROM backups WHERE location = 'local' AND kind = 'daily' AND deleted_at IS NULL").n, 1);
  const drill = await core.mods.backup.restoreDrill(core);
  const d = core.store.get('SELECT backup_id FROM restore_drills ORDER BY id DESC LIMIT 1');
  assert.notEqual(d.backup_id, r.pack.id, '演练的是自己的包');
  assert.ok(drill);
  rmDir(path.dirname(src.file));
}));

test('加密的包：本机没有钥匙 → needsCode，不标红；恢复码不对也不标红；对的恢复码验证通过', run('imp-enc', async (core) => {
  seed(core);
  const src = await packFromElsewhere('imp-enc-src', { encrypted: true });
  const r = await core.mods.backup.importPack(core, src.file, { move: true });
  assert.equal(r.needsCode, true);
  assert.equal(r.verify, null);
  assert.equal(r.pack.verifyStatus, 'pending');
  assert.equal(r.pack.encrypted, true);
  const wrong = await core.mods.backup.verifyPack(core, r.pack.path, { recoveryCode: 'AAAA-BBBB-CCCC-DDDD-EEEE-FFFF' });
  assert.equal(wrong.ok, false);
  assert.equal(wrong.needsCode, true);
  assert.equal(core.mods.backup.packInfo(core, r.pack.path).verifyStatus, 'pending', '钥匙不对不等于包坏了');
  const noCode = await core.mods.backup.verifyPack(core, r.pack.path);
  assert.equal(noCode.needsCode, true);
  const good = await core.mods.backup.verifyPack(core, r.pack.path, { recoveryCode: src.code });
  assert.equal(good.ok, true);
  assert.equal(core.mods.backup.packInfo(core, r.pack.path).verifyStatus, 'ok');

  // 导入时直接给对的恢复码：马上验证
  const src2 = await packFromElsewhere('imp-enc-src2', { encrypted: true });
  const r2 = await core.mods.backup.importPack(core, src2.file, { move: true, recoveryCode: src2.code });
  assert.equal(r2.needsCode, false);
  assert.equal(r2.verify.ok, true);
  rmDir(path.dirname(src.file)); rmDir(path.dirname(src2.file));
}));

test('rescan：自己拷进导入目录的包也认，登记成 imported', run('imp-rescan', async (core) => {
  seed(core);
  const src = await packFromElsewhere('imp-rescan-src', { kind: 'weekly' });
  const dir = core.mods.backup.dirs(core).imported;
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(src.file, path.join(dir, 'copied-by-hand.pmpack'));
  const r = await core.mods.backup.rescan(core);
  assert.equal(r.found, 1);
  const row = core.store.get('SELECT kind, location FROM backups WHERE deleted_at IS NULL');
  assert.deepEqual({ ...row }, { kind: 'weekly', location: 'imported' });
  rmDir(path.dirname(src.file));
}));

test('removePack：手动备份和导入的能删（文件和验证结果一起删）；自动备份不行', run('imp-remove', async (core) => {
  seed(core);
  const src = await packFromElsewhere('imp-remove-src');
  const imp = (await core.mods.backup.importPack(core, src.file, { move: true })).pack;
  const [manual] = await core.mods.backup.createPack(core, { kind: 'manual' });
  const [daily] = await core.mods.backup.createPack(core, { kind: 'daily' });
  assert.deepEqual(await core.mods.backup.removePack(core, imp.path), { removed: true });
  assert.ok(!fs.existsSync(imp.path) && !fs.existsSync(`${imp.path}.verified.json`));
  assert.deepEqual(await core.mods.backup.removePack(core, manual.path), { removed: true });
  await assert.rejects(core.mods.backup.removePack(core, daily.path), (e) => e.name === 'ImportError' && e.code === 'NOT_REMOVABLE');
  assert.ok(fs.existsSync(daily.path));
  await assert.rejects(core.mods.backup.removePack(core, imp.path), (e) => e.code === 'NOT_FOUND');
  rmDir(path.dirname(src.file));
}));

test('sweepStaging：上传到一半、超过一天没动的临时文件清掉，新的留着', run('imp-sweep', async (core) => {
  const inc = core.mods.backup.dirs(core).incoming;
  fs.mkdirSync(inc, { recursive: true });
  const old = path.join(inc, 'upload-old.partial');
  const fresh = path.join(inc, 'upload-new.partial');
  fs.writeFileSync(old, 'x'); fs.writeFileSync(fresh, 'y');
  const t = (Date.now() - 2 * DAY) / 1000;
  fs.utimesSync(old, t, t);
  await core.mods.backup.rotate(core);
  assert.ok(!fs.existsSync(old));
  assert.ok(fs.existsSync(fresh));
}));

test('迁移 024：备份登记的旧行原样搬过去，location 多一种 imported', async () => {
  const dir = tmpDir('imp-mig');
  try {
    const file = path.join(dir, 'm.db');
    const db = openDatabase({ file, lock: false });
    await migrate(db, MIGRATIONS, { target: 23 });
    db.run("INSERT INTO backups(kind, location, path, created_at, size, verify_status) VALUES ('daily', 'local', '/x/a.pmpack', 5, 10, 'ok')");
    assert.throws(() => db.run("INSERT INTO backups(kind, location, path, created_at) VALUES ('daily', 'imported', '/x/b.pmpack', 6)"));
    await migrate(db, MIGRATIONS);
    const row = db.get('SELECT kind, location, path, created_at, size, verify_status FROM backups');
    assert.deepEqual({ ...row }, { kind: 'daily', location: 'local', path: '/x/a.pmpack', created_at: 5, size: 10, verify_status: 'ok' });
    db.run("INSERT INTO backups(kind, location, path, created_at) VALUES ('daily', 'imported', '/x/b.pmpack', 6)");
    assert.ok(db.get("SELECT 1 FROM sqlite_schema WHERE type = 'index' AND name = 'backups_kind'"));
    db.close();
    const raw = new DatabaseSync(file);
    assert.equal(raw.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    raw.close();
  } finally { rmDir(dir); }
});
