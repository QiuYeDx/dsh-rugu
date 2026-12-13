// 管理页和本机文件打交道的三件事（D180）：在文件夹中显示、分块上传（导入记忆包）、一次性的下载链接。
// 路径一律由服务端从核心的登记、核心给的目录或宿主的 paths 里查，页面只给 id、文件名或「哪个目录」，不收路径。
//   - reveal：在跑 DSH 的这台电脑上打开文件管理器并选中（macOS `open -R`、Windows `explorer /select,`、其他 `xdg-open` 打开所在目录）。
//     不经 shell；启动不了（没有图形界面、没有 xdg-open）抛 UNAVAILABLE，页面上照样能复制路径。
//   - uploads：管理接口的请求体由 DSH 整个读进内存（requestBody: 'buffered'），大文件只能分块传：先 start 拿一个上传号，
//     再按顺序一块一块追加（每块 ≤ CHUNK_MAX，offset 必须接得上），最后 finish 交给核心收进导入目录。临时文件在核心的
//     <备份目录>/imported/.incoming/ 里；半小时没动静的上传作废删掉（进程退出时没清的，核心夜里清超过一天的）。
//   - tickets：下载大文件不走 fetch + Blob（整个包读进页面内存），换一个 60 秒内有效、只能用一次的随机票，让浏览器自己下载。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn as spawnDefault } from 'node:child_process';

/** 一块最多多大（字节）。DSH 把请求体整个读进内存，块不能太大。 */
export const CHUNK_MAX = 8 * 1024 * 1024;
/** 页面默认按多大分块（服务端在 start 时告诉页面）。 */
export const CHUNK_DEFAULT = 4 * 1024 * 1024;
/** 一个记忆包最多多大（字节）：带向量库的周包、月包也远小于它。 */
export const UPLOAD_MAX = 64 * 1024 ** 3;
/** 上传多久没动静就作废。 */
export const UPLOAD_IDLE_MS = 30 * 60_000;
/** 同时最多几个上传。 */
const UPLOADS_MAX = 3;
/** 下载票的有效期。 */
export const TICKET_TTL_MS = 60_000;

const unavailable = (message) => Object.assign(new Error(message), { code: 'UNAVAILABLE' });
const notFound = (message) => Object.assign(new Error(message), { code: 'NOT_FOUND' });
const badInput = (message) => Object.assign(new Error(message), { code: 'BAD_UPLOAD' });

/**
 * 「在文件夹中显示」用的命令（纯函数，测试用）。是文件就选中它；是目录就打开它。
 * @param {string} p   绝对路径
 * @param {{isFile: boolean, platform?: string}} o
 * @returns {{cmd: string, args: string[], verbatim: boolean}}
 */
export function revealCommand(p, { isFile, platform = process.platform }) {
  if (platform === 'darwin') return { cmd: 'open', args: isFile ? ['-R', p] : [p], verbatim: false };
  // explorer 自己解析 /select,"路径"，不能让 Node 再给整个参数加一层引号
  if (platform === 'win32') return { cmd: 'explorer.exe', args: isFile ? [`/select,"${p}"`] : [`"${p}"`], verbatim: true };
  return { cmd: 'xdg-open', args: [isFile ? path.dirname(p) : p], verbatim: false };
}

/**
 * 在文件夹中显示一个路径。目录不存在且 create 时先建好（备份目录、导入目录这些是插件自己的）；不存在又不让建，就显示它的上一层。
 * @param {string} p
 * @param {{create?: boolean, platform?: string, spawn?: typeof spawnDefault}} [o]
 * @returns {Promise<{shown: string}>}
 */
export async function reveal(p, { create = false, platform = process.platform, spawn = spawnDefault } = {}) {
  if (typeof p !== 'string' || !path.isAbsolute(p)) throw unavailable('这个位置还没有定下来');
  let target = p;
  let st = null;
  try { st = fs.statSync(target); } catch { st = null; }
  if (!st && create) { try { fs.mkdirSync(target, { recursive: true }); st = fs.statSync(target); } catch { st = null; } }
  if (!st) {
    const up = path.dirname(target);
    try { st = fs.statSync(up); target = up; } catch { throw notFound('这个文件夹不在了（可能是移动硬盘没插上）'); }
  }
  const c = revealCommand(target, { isFile: st.isFile(), platform });
  await new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(c.cmd, c.args, { detached: true, stdio: 'ignore', windowsHide: false, windowsVerbatimArguments: c.verbatim });
    } catch { reject(unavailable('这台电脑上打不开文件夹窗口：复制路径自己打开吧')); return; }
    child.once('error', () => reject(unavailable('这台电脑上打不开文件夹窗口（可能没有图形界面）：复制路径自己打开吧')));
    child.once('spawn', () => { child.unref(); resolve(); });
  });
  return { shown: target };
}

/**
 * 分块上传。
 * @param {{dir: () => string|null, now?: () => number}} o   dir：临时文件放哪儿（核心的导入目录下的 .incoming）
 */
export function createUploads({ dir, now = () => Date.now() }) {
  /** @type {Map<string, {id: string, file: string, size: number, got: number, touched: number, busy: boolean}>} */
  const live = new Map();

  function sweep() {
    for (const u of [...live.values()]) if (!u.busy && now() - u.touched > UPLOAD_IDLE_MS) drop(u.id);
  }
  function drop(id) {
    const u = live.get(id);
    if (!u) return;
    live.delete(id);
    try { fs.rmSync(u.file, { force: true }); } catch { /* 夜里清 */ }
  }
  function get(id) {
    sweep();
    const u = typeof id === 'string' ? live.get(id) : null;
    if (!u) throw notFound('这次上传已经作废了（太久没动静，或者 DSH 重启过），请重新选文件');
    return u;
  }

  return {
    /**
     * @param {number} size
     * @returns {{id: string, chunk: number}}
     */
    start(size) {
      sweep();
      if (!Number.isSafeInteger(size) || size <= 0) throw badInput('文件是空的');
      if (size > UPLOAD_MAX) throw badInput('文件太大了，不像是记忆包');
      if (live.size >= UPLOADS_MAX) throw Object.assign(new Error('已经有几个文件在上传了，等它们传完再试'), { code: 'BUSY' });
      const d = dir();
      if (!d) throw unavailable('备份目录还没有定下来');
      fs.mkdirSync(d, { recursive: true });
      try {
        const s = fs.statfsSync(d);
        const free = Number(s.bavail) * Number(s.bsize);
        if (Number.isFinite(free) && free < size + 512 * 1024 ** 2) throw unavailable(`备份所在的盘空间不够（还剩 ${(free / 1e9).toFixed(1)} GB）`);
      } catch (e) { if (e?.code === 'UNAVAILABLE') throw e; }
      const id = crypto.randomBytes(12).toString('base64url');
      const file = path.join(d, `upload-${id}.partial`);
      fs.writeFileSync(file, '', { flag: 'wx', mode: 0o600 });
      live.set(id, { id, file, size, got: 0, touched: now(), busy: false });
      return { id, chunk: CHUNK_DEFAULT };
    },
    /**
     * 追加一块。offset 必须正好接在已经收到的后面（重发上一块会被拒，页面按返回的 got 接着传）。
     * @param {string} id
     * @param {number} offset
     * @param {Uint8Array} buf
     * @returns {Promise<{got: number, size: number}>}
     */
    async append(id, offset, buf) {
      const u = get(id);
      if (u.busy) throw Object.assign(new Error('上一块还没写完'), { code: 'BUSY' });
      if (offset !== u.got) throw Object.assign(badInput('分块的位置接不上'), { got: u.got });
      if (!buf?.byteLength) throw badInput('这一块是空的');
      if (buf.byteLength > CHUNK_MAX) throw badInput('这一块太大了');
      if (u.got + buf.byteLength > u.size) throw badInput('传来的比文件大小多');
      u.busy = true;
      try {
        await fs.promises.appendFile(u.file, buf);
        u.got += buf.byteLength;
        u.touched = now();
      } catch (e) {
        drop(id);
        throw unavailable(e?.code === 'ENOSPC' ? '盘满了，写不下' : '写临时文件出错了');
      } finally { u.busy = false; }
      return { got: u.got, size: u.size };
    },
    /**
     * 传完了：交出临时文件的路径（之后归调用方处理），不再跟踪。
     * @param {string} id
     * @returns {string}
     */
    take(id) {
      const u = get(id);
      if (u.busy) throw Object.assign(new Error('最后一块还没写完'), { code: 'BUSY' });
      if (u.got !== u.size) throw badInput(`还没传完（${u.got} / ${u.size}）`);
      live.delete(id);
      return u.file;
    },
    cancel(id) { drop(id); },
    clear() { for (const id of [...live.keys()]) drop(id); },
    get size() { return live.size; },
  };
}

/**
 * 一次性下载票。
 * @param {{now?: () => number}} [o]
 */
export function createTickets({ now = () => Date.now() } = {}) {
  /** @type {Map<string, {file: string, name: string, type: string, exp: number}>} */
  const live = new Map();
  const sweep = () => { for (const [t, v] of live) if (v.exp <= now()) live.delete(t); };
  return {
    /** @param {{file: string, name: string, type?: string}} f */
    issue(f) {
      sweep();
      if (live.size > 50) live.delete(live.keys().next().value);
      const t = crypto.randomBytes(24).toString('base64url');
      live.set(t, { file: f.file, name: f.name, type: f.type ?? 'application/octet-stream', exp: now() + TICKET_TTL_MS });
      return { ticket: t, expiresAt: now() + TICKET_TTL_MS };
    },
    /** 用掉一张票（只能用一次）；过期、用过、不认识的都返回 null。 */
    redeem(t) {
      sweep();
      if (typeof t !== 'string' || !/^[A-Za-z0-9_-]{32}$/.test(t)) return null;
      const v = live.get(t);
      if (!v) return null;
      live.delete(t);
      return v;
    },
    clear() { live.clear(); },
  };
}
