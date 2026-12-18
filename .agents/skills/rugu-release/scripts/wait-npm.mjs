// 仅查询公共 npm，不读取登录凭据，不执行发布或改标签。
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const [, , name, version, dir, tag] = process.argv;
if (!['rugu-core', 'dsh-rugu'].includes(name) || !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version) || !dir || !tag) {
  throw new Error('用法：node wait-npm.mjs <rugu-core|dsh-rugu> <版本> <打包目录> <通道>');
}
const digest = bytes => 'sha512-' + createHash('sha512').update(bytes).digest('base64');
const file = `${name}-${version}.tgz`;
const expected = digest(readFileSync(join(dir, file)));
const registry = `https://registry.npmjs.org/${name}`;
const tarball = `${registry}/-/${file}`;
const deadline = Date.now() + 10 * 60_000;

async function get(url) {
  const response = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(20_000),
    headers: { 'Cache-Control': 'no-cache' },
  });
  if (response.status === 200) return response;
  await response.body?.cancel();
  if (response.status === 404 || response.status === 429 || response.status >= 500) {
    const ttl = Number(response.headers.get('cache-control')?.match(/\bmax-age=(\d+)/i)?.[1]);
    const age = Number(response.headers.get('age'));
    const retry = Number(response.headers.get('retry-after'));
    const seconds = response.status === 404 && Number.isFinite(ttl) ? ttl - age : retry;
    return { pending: `${url === tarball ? '标准下载地址' : '包元数据'} HTTP ${response.status}`, seconds };
  }
  throw new Error(`npm 查询失败，HTTP ${response.status}`);
}

async function check() {
  const metadata = await get(`${registry}?check=${Date.now()}`);
  if (metadata.pending) return metadata;
  const data = await metadata.json();
  const pkg = data.versions?.[version];
  if (!pkg) return { pending: '目标版本尚不可见' };
  if (pkg.name !== name || pkg.version !== version || pkg.dist?.integrity !== expected || pkg.dist.tarball !== tarball) {
    throw new Error('远端包名、版本、摘要或下载地址不符，请停止发布并核对封版包');
  }
  if (name === 'dsh-rugu' && pkg.dependencies?.['rugu-core'] !== version) {
    throw new Error('插件没有精确依赖同版本的核心包');
  }
  if (data['dist-tags']?.[tag] !== version) return { pending: `版本已可见，等待通道 ${tag} 同步` };
  const archive = await get(tarball);
  if (archive.pending) return archive;
  if (digest(new Uint8Array(await archive.arrayBuffer())) !== expected) {
    throw new Error('标准地址下载的 tgz 与本地封版包 SHA-512 不一致');
  }
  return { ok: true };
}

while (Date.now() < deadline) {
  const result = await check();
  if (result.ok) {
    console.log(`${name}@${version} 已通过 ${tag}、标准下载及 SHA-512 检查`);
    process.exit(0);
  }
  const seconds = Math.max(15, result.seconds || 0);
  console.log(`${name}@${version} 等待中，${result.pending}`);
  await delay(Math.max(0, Math.min(seconds * 1000, deadline - Date.now())));
}
console.error('等待超时。请核对 npm 处理状态和缓存，勿自动重新发布。');
process.exitCode = 2;
