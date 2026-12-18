// 在已安装好的独立目录运行，拒绝解析回开发检出的 workspace 链接。
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync, realpathSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';

const [, , dir, version] = process.argv;
assert.ok(dir && version, '用法：node smoke.mjs <独立安装目录> <目标版本>');
const root = realpathSync(dir);
const local = createRequire(join(root, 'package.json'));
function resolveFrom(req, name) {
  const file = realpathSync(req.resolve(name));
  const rel = relative(root, file);
  assert.ok(!isAbsolute(rel) && !rel.startsWith('..'), name + ' 未从独立目录加载');
  return file;
}
const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const pluginJson = resolveFrom(local, 'dsh-rugu/package.json');
const plugin = read(pluginJson);
const fromPlugin = createRequire(pluginJson);
assert.equal(plugin.version, version);
assert.equal(plugin.dependencies['rugu-core'], version);
assert.equal(read(resolveFrom(fromPlugin, 'rugu-core/package.json')).version, version);
assert.equal(read(resolveFrom(fromPlugin, './dsh.plugin.json')).version, version);
const dsh = await import(pathToFileURL(resolveFrom(local, 'dsh-rugu')));
const core = await import(pathToFileURL(resolveFrom(fromPlugin, 'rugu-core')));
assert.equal(dsh.name, 'dsh-rugu');
assert.equal(typeof dsh.apply, 'function');
await import(pathToFileURL(resolveFrom(fromPlugin, 'rugu-core/testing/memory-eval')));

const scratch = mkdtempSync(join(tmpdir(), 'rugu-release-'));
try {
  const pm = await core.createPersonaMemory({ dataDir: scratch, keyFile: join(scratch, 'test.key'), startWorker: false });
  try {
    assert.equal(pm._core.store.readOnly, false);
    assert.equal(pm._core.store.pragma('user_version'), core.SCHEMA_VERSION);
    assert.equal(pm._core.store.pragma('quick_check'), 'ok');
    assert.ok(await pm.admin.starmap({}));
    console.log('dsh-rugu / rugu-core', version, 'schema', core.SCHEMA_VERSION, 'OK');
  } finally { await pm.close(); }
} finally {
  // 仅清除本次创建的一次性空库。
  rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
}
