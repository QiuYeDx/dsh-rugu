// 管理页的本地预览（不是测试文件）：不启动 DSH，用假 pm / 假 host 跑真的路由处理函数，给无头 Chrome 截图审稿用。
//   node packages/dsh/test/admin/preview-server.mjs [--port 3471]
//   http://127.0.0.1:3471/s/<normal|empty|errors|big|old>/api/rugu/admin    单独打开的管理页（big：星图 2 万颗星；old：老核心，没有星图）
//   …/api/rugu/admin?theme=dark#/home    管理页（D176 起只有这一版）；场景另有 llmdown / fallback / readonly / off（首页的几种状态）
//     截图：node packages/dsh/test/admin/ui-shots.mjs（按去处 / 状态 / 主题 / 宽度批量截，用法见那个文件）
//     星图的调试开关：页面地址加 ?starmap=2d 强制走 2D 退路
//   http://127.0.0.1:3471/shell/<normal|empty|errors|big|old>?theme=dark                       仿 DSH 设置面板，经 client.js 用 iframe 打开
// 只监听 127.0.0.1；数据全是 fixtures.js 里编的。
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { createAdminHandlers, ROUTES } from '../../src/admin/index.js';
import { makeFakePm, makeFakeHost, SETTINGS_VARIANTS, WIZARD_VARIANTS } from './fixtures.js';

process.env.PM_ADMIN_PAGE_NOCACHE = '1';   // 改了 ui/ 下的文件刷新就能看到
const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLIENT = path.join(HERE, '..', '..', 'src', 'admin', 'client.js');
const i = process.argv.indexOf('--port');
const port = (i > 0 && Number(process.argv[i + 1])) || 3471;
const exportDir = fs.mkdtempSync(path.join(process.env.PM_PREVIEW_TMP ?? os.tmpdir(), 'pm-preview-export-'));
fs.writeFileSync(path.join(exportDir, 'pm-export-20261104T063000Z.jsonl'), '{"type":"header"}\n');

// PM_PREVIEW_NOW=<毫秒>：假数据以这一刻为「现在」（看「今天」「昨天」这类相对时间时用真的现在）；不给用 fixtures 的固定时刻
const previewNow = Number(process.env.PM_PREVIEW_NOW) || undefined;
const scenarios = {};
// 首页（D170）的几种状态：llmdown 后台模型不工作、fallback 在用聊天模型顶着、readonly 只读、off 总开关关着（数据同 normal）
const SCENARIOS = ['normal', 'empty', 'errors', 'big', 'old', 'llmdown', 'fallback', 'readonly', 'off', 'many'];
// D173：「设置」的几种状态（llmthink / llmoff / noqq / qqgen1）和首次设置模式（wiz / wiz-step2…5 / wiz-noollama；分步场景的草稿见 fixtures.wizardPreviewDraft），见 fixtures.js
SCENARIOS.push(...SETTINGS_VARIANTS, ...WIZARD_VARIANTS);
const SC = SCENARIOS.join('|');
// 星图的「现在」跟着真的时间往前走（从假数据的那一刻起），实时增量才看得到新的想起
const started = Date.now();
const skyClock = () => (previewNow ?? Date.UTC(2026, 10, 4, 6, 30)) + (Date.now() - started);
for (const s of SCENARIOS) {
  // 「在文件夹中显示」（D180）：假数据的路径不在这台电脑上，预览里只打一行日志，不真的开窗口
  const reveal = async (p) => { console.log(`[preview] 在文件夹中显示：${p}`); return { shown: p }; };
  const pm = makeFakePm({ scenario: s, now: previewNow, clock: skyClock });
  // D181：「导出成能编辑的记录」真的写一个文件，好让下载能走通
  pm.admin.backup.exportRecords = async () => {
    const file = path.join(exportDir, 'pm-records-20261104T063000Z.jsonl');
    fs.writeFileSync(file, '{"type":"header","format":"rugu-records","version":1}\n{"subjects":["阿明"],"text":"阿明在杭州读研","sourceMeta":{"at":1700000000000}}\n');
    return { path: file, counts: { facts: 1, episodes: 0, skipped: 0 } };
  };
  const h = createAdminHandlers({ pm, host: makeFakeHost({ scenario: s, now: previewNow }), exportDir, now: skyClock, log: { info() {}, warn() {}, error() {} }, reveal });
  scenarios[s] = { [ROUTES.page]: h.page, [ROUTES.data]: h.data, [ROUTES.act]: h.act, [ROUTES.file]: h.file, [ROUTES.upload]: h.upload };
}
// 首次设置模式（还没有核心）：和真的一样只开设置模式的路由（打开就是向导）
for (const s of WIZARD_VARIANTS) {
  const h = createAdminHandlers({ pm: null, setupMode: true, host: makeFakeHost({ scenario: s, now: previewNow }), exportDir, now: skyClock, log: { info() {}, warn() {}, error() {} } });
  scenarios[s] = { [ROUTES.page]: h.page, [ROUTES.data]: h.data, [ROUTES.act]: h.act, [ROUTES.file]: h.file };
}

async function toRequest(req, url) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const headers = Object.fromEntries(Object.entries(req.headers).filter(([, v]) => typeof v === 'string'));
  return new Request(new URL(url, 'http://dsh.internal'), { method: req.method, headers, ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) });
}
async function send(res, response) {
  res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
  if (!response.body) return res.end();
  Readable.fromWeb(response.body).pipe(res);
}

const SHELL = (scenario, theme) => `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>DSH 设置（预览）</title>
<style>
  body{margin:0;font-family:-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
    --dsw-alias-label-primary:#0f1115;--dsw-alias-label-secondary:#61666b;--dsw-alias-label-tertiary:#81858c;--dsw-alias-bg-base:#fff;--dsw-alias-bg-layer-1:#fff;
    --dsw-alias-bg-module-platform:#f5f6f7;--dsw-alias-border-l1:#0000000a;--dsw-alias-border-l2:#0000001a;--dsw-alias-brand-primary:#0f1115;--dsw-alias-label-primary-foreground:#fff;
    --dsw-alias-link:#4176e6;--dsw-alias-state-error-primary:#ec1313;--dsw-alias-interactive-bg-hover:#2631480f;--dsw-alias-bg-mask-1:#0000003d;background:#e9ecf2}
  body[data-ds-dark-theme]{--dsw-alias-label-primary:#f9fafb;--dsw-alias-label-secondary:#cfd3d6;--dsw-alias-label-tertiary:#adb2b8;--dsw-alias-bg-base:#151517;--dsw-alias-bg-layer-1:#232324;
    --dsw-alias-bg-module-platform:#2c2c2e;--dsw-alias-border-l1:#ffffff0f;--dsw-alias-border-l2:#ffffff1f;--dsw-alias-brand-primary:#f9fafb;--dsw-alias-label-primary-foreground:#0f1115;
    --dsw-alias-link:#7aaaff;--dsw-alias-state-error-primary:#f25a5a;--dsw-alias-interactive-bg-hover:#ffffff14;--dsw-alias-bg-mask-1:#00000080;background:#0b0b0c}
  .panel{position:fixed;inset:32px;margin:auto;max-width:1080px;max-height:760px;display:grid;grid-template-columns:200px 1fr;border-radius:16px;overflow:hidden;
    background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l2);box-shadow:0 20px 60px rgba(0,0,0,.25)}
  nav{padding:16px 10px;border-right:1px solid var(--dsw-alias-border-l2);font-size:13px;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-module-platform)}
  nav div{padding:7px 10px;border-radius:8px}nav .on{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);font-weight:600}
  .content{display:flex;flex-direction:column;min-width:0;min-height:0}
  .header{height:44px;flex:none}
  .options{flex:1;min-height:0;overflow-y:auto;padding:0 28px 20px}
</style></head>
<body ${theme === 'dark' ? 'data-ds-dark-theme' : ''}>
<div class="panel"><nav><div>通用</div><div>模型</div><div>插件</div><div>B站伙伴</div><div class="on">如故</div></nav>
<div class="content"><div class="header"></div><div class="options" id="root"></div></div></div>
<script>
  // 一个只够 client.js 用的小 React：createElement 直接建 DOM，hook 只跑一次（预览不需要协调）
  const React = (() => {
    let hooks = []; let idx = 0; const effects = []; let root = null; let comp = null;
    const px = new Set(['height','width','gap','fontSize','minWidth']);
    function createElement(type, props, ...kids) {
      if (typeof type === 'function') return type(props ?? {});
      const el = document.createElement(type);
      for (const [k, v] of Object.entries(props ?? {})) {
        if (v == null || v === false) continue;
        if (k === 'ref') v.current = el;
        else if (k === 'style') for (const [sk, sv] of Object.entries(v)) el.style[sk] = typeof sv === 'number' && px.has(sk) ? sv + 'px' : sv;
        else el.setAttribute(k, v);
      }
      for (const c of kids.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
      return el;
    }
    function render() { idx = 0; const out = comp(); root.replaceChildren(out); while (effects.length) effects.shift()(); }
    return {
      createElement,
      useRef: (v) => { const i = idx++; return hooks[i] ??= { current: v ?? null }; },
      useState: (v) => { const i = idx++; if (!(i in hooks)) hooks[i] = { v: typeof v === 'function' ? v() : v }; const slot = hooks[i]; return [slot.v, (nv) => { if (nv !== slot.v) { slot.v = nv; render(); } }]; },
      useEffect: (fn) => { const i = idx++; if (!(i in hooks)) { hooks[i] = true; effects.push(fn); } },
      mount: (c, el) => { comp = c; root = el; render(); },
    };
  })();
  window.__ModuleLoader__ = { load({ factory }) {
    const mod = factory((n) => { if (n === 'react') return React; throw new Error('预览里没有 ' + n); });
    mod.apply({ slots: { inject: (_n, fn) => fn(), register: (_def, Comp) => React.mount(Comp, document.getElementById('root')) } });
  } };
</script>
<base href="/s/${scenario}/">
<script src="/client.js"></script>
</body></html>`;

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://local');
    const m = url.pathname.match(new RegExp(`^/s/(${SC})(/api/rugu/[A-Za-z.]+)$`));
    if (m) {
      const fn = scenarios[m[1]][m[2]];
      if (!fn) { res.writeHead(404); return res.end(); }
      return send(res, await fn(await toRequest(req, `${m[2]}${url.search}`)));
    }
    const s = url.pathname.match(new RegExp(`^/shell/(${SC})$`));
    if (s) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(SHELL(s[1], url.searchParams.get('theme')));
    }
    if (url.pathname === '/client.js') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(fs.readFileSync(CLIENT));
    }
    res.writeHead(404); res.end();
  } catch (e) {
    res.writeHead(500); res.end(String(e?.stack ?? e));
  }
}).listen(port, '127.0.0.1', () => console.log(`管理页预览：http://127.0.0.1:${port}/s/normal/api/rugu/admin  ·  http://127.0.0.1:${port}/shell/normal`));
