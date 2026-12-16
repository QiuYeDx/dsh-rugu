// 帮助（D183）：页面里每个「去某页」的链接都指向真的去处和分段；问题的键不重复；外部链接由视图给；
// 帮助页源文件里不放群号、账号这类数字串（公开交流群号只写在 README 里）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { setup } from './helpers.js';
import { renderNextPage } from '../../src/admin/page.js';

const HELP = fs.readFileSync(new URL('../../src/admin/ui/help.js', import.meta.url), 'utf8');
const BASE = fs.readFileSync(new URL('../../src/admin/ui/base.js', import.meta.url), 'utf8');

function loadBase() {
  const ctx = { console, URLSearchParams, setTimeout, clearTimeout };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(BASE, ctx, { filename: 'base.js' });
  return ctx.Rugu;
}

test('帮助页：链接都指向真的去处 / 分段；问题的键不重复；主导航多了「帮助」；拼进了整页', () => {
  const R = loadBase();
  const dests = new Set(R.DESTS.map(([k]) => k));
  assert.ok(dests.has('help'));
  const routes = [...HELP.matchAll(/go\('[^']+', '([^']+)'\)/g)].map((m) => m[1]);
  assert.ok(routes.length >= 20, `只找到 ${routes.length} 个链接`);
  for (const r of routes) {
    const [route, query] = r.split('?');
    if (query) { assert.match(query, /^open=/, r); assert.ok(HELP.includes(`{ id: '${query.slice(5)}'`), `${r}：没有这个问题`); }
    const [d, s] = route.split('/');
    assert.ok(dests.has(d), `${r}：没有这个去处`);
    if (s) assert.ok((R.SUBS[d] ?? []).some(([k]) => k === s), `${r}：没有这个分段`);
  }
  const ids = [...HELP.matchAll(/\{ id: '([a-z0-9-]+)'/g)].map((m) => m[1]);
  assert.ok(ids.length >= 15);
  assert.equal(new Set(ids).size, ids.length, '问题的键不能重复');
  assert.ok(ids.includes('import-old-chats') && ids.includes('move-computer'));
  const settings = fs.readFileSync(new URL('../../src/admin/ui/settings.js', import.meta.url), 'utf8');
  for (const m of settings.matchAll(/path: 'help', params: \{ open: '([a-z0-9-]+)' \}/g)) assert.ok(ids.includes(m[1]), `设置页链到的 ${m[1]} 不存在`);
  for (const f of ['home', 'places', 'settings', 'wizard']) {
    const src = fs.readFileSync(new URL(`../../src/admin/ui/${f}.js`, import.meta.url), 'utf8');
    for (const m of src.matchAll(/(?:help\?open=|path: 'help', params: \{ open: '|R\.go\('help', \{ params: \{ open: ')([a-z0-9-]+)/g)) assert.ok(ids.includes(m[1]), `${f} 链到的 ${m[1]} 不存在`);
  }
  assert.ok(!/\d{6,}/.test(HELP), '帮助页里不放群号、账号这类长数字');
  assert.ok(renderNextPage({ nonce: 'n', token: 't' }).includes("Rugu.define('help'"));
});

test('help 视图：两个外部链接（提 Issue、README 里的交流与反馈）和预设现在的名字', async () => {
  const s = setup();
  const v = await s.view('help');
  assert.equal(v.status, 200);
  assert.deepEqual(Object.keys(v.body.data.links).sort(), ['feedback', 'issues']);
  assert.match(v.body.data.links.issues, /^https:\/\/github\.com\/.+\/issues$/);
  assert.match(v.body.data.links.feedback, /^https:\/\/github\.com\/.+#/);
});

test('预设改了名字，各页说的都是新名字，不是默认的「人设聊天」（D188）', async () => {
  for (const [name, want] of [['', '人设聊天'], ['和小满聊', '和小满聊']]) {
    const s = setup({ scenario: 'empty' });
    await s.host.config.set({ host: { preset: { name } } });
    for (const v of ['help', 'wizard', 'home', 'places']) assert.equal((await s.view(v)).body.data.presetName, want, v);
    assert.ok((await s.view('home')).body.data.headline.text.includes(`「${want}」`));
  }
});
