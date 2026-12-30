import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createConfig } from 'rugu-core';
import { createLlmPort } from '../../src/ports/llm.js';
import { createBudget } from '../../src/ports/budget.js';
import { HOST_DEFAULTS, mergeHost } from '../../src/host/config.js';
import { createLlmSetup } from '../../src/host/llm-setup.js';
import { createFakeLlm, llmOk, llmFail } from '../fakes/index.js';

const a = { provider: 'one', model: 'org/same' };
const b = { provider: 'two', model: 'org/same' };
const task = (use) => ({ use, system: 'test', messages: [{ role: 'user', content: 'test' }] });
function setup(t, patch = {}) {
  const fake = createFakeLlm({ providers: { one: { strict: true, models: [a.model], efforts: [] }, two: { strict: true, models: [b.model] } }, defaultSelection: a });
  let conf = mergeHost(HOST_DEFAULTS, { llm: { bgMinSpacingMs: 0, ...patch } });
  const hostConfig = () => conf;
  const budget = createBudget({ coreConfig: createConfig({}), hostConfig, now: Date.now, providerOf: use => port.target(use).provider });
  const port = createLlmPort({ getLlm: fake.getLlm, getDefaultSelection: fake.getDefaultSelection, hostConfig, budget });
  const admin = createLlmSetup({ llm: port, hostConfig, setConfig: p => { conf = mergeHost(conf, p.host); port.configChanged(); } });
  t.after(() => { port.dispose(); budget.dispose(); });
  return { port, budget, admin, state: fake.state, hostConfig };
}
test('无官方账号：八种用途热切换，使用每站支持的档位，不自动固定', async t => {
  const { port, state } = setup(t);
  for (const sel of [a,b,a]) {
    state.defaultSelection = sel;
    for (const use of Object.keys(HOST_DEFAULTS.llm.models)) {
      await port.complete(task(use));
      const o = state.calls.at(-1);
      assert.equal(o.provider, sel.provider);
      assert.equal(o.model, sel.model);
      assert.equal(o.reasoningEffort, sel === a ? undefined : 'off');
    }
  }
  assert.equal(new Set(state.calls.map(o => o.sessionId)).size,24);
  assert.equal(port.health().mode, 'follow');
  state.defaultSelection = null;
  await assert.rejects(port.complete(task('review')), { code: 'NO_PROVIDER' });
  assert.equal(state.calls.length,24);
});
test('明确固定、用途例外、停用可保留，一次重新跟随清除例外', async t => {
  const { port, state, admin } = setup(t,{target:a,perUse:{glance:b}});
  assert.equal(port.target('glance').provider,'two');
  state.defaultSelection = b;
  assert.equal(port.target('sleep').provider,'one');
  admin.save({target:'off'});
  assert.equal(port.ready(),false);
  admin.save({target:'follow'});
  state.defaultSelection = a;
  assert.equal(port.target('glance').provider,'one');
  assert.equal(port.health().mode,'follow');
  admin.save({target:b});
  assert.equal(port.health().fallbackToChat,false);
  assert.equal(port.target('glance').provider,'two');
});
test('额度保护只针对原站，试调不污染在用站，日预算不重置', async t => {
  const { port, state, budget } = setup(t);
  state.script=()=>llmFail('QUOTA');
  await port.test(b);
  assert.equal(budget.allow('glance',1),true);
  state.defaultSelection=b;
  assert.equal(budget.allow('glance',1),false);
  assert.equal(budget.allow('test',1,{provider:a.provider}),true);
  assert(budget.status().today.calls>=2);
  state.defaultSelection=a;
  assert.equal(budget.state().paused,false);
});
test('后台重试和临时退避按当前组合隔离', async t => {
  const { port, state } = setup(t);
  state.script=()=>llmFail('TRANSPORT');
  await assert.rejects(port.complete(task('extract')), {code:'TRANSPORT'});
  state.defaultSelection=b;
  state.script=()=>state.calls.at(-1).temperature===undefined ? llmOk('ok') : llmFail('INVALID_REQUEST');
  await port.complete(task('extract'));
  assert.equal(state.calls.at(-1).sessionId,state.calls.at(-2).sessionId);
  state.defaultSelection=a;
  await assert.rejects(port.complete(task('extract')), {code:'LLM_BACKOFF'});
});

test('旧站迟到的文字不交付，只记实际用量，排队中的下一件使用新站', async t => {
  const {port,budget,state}=setup(t);
  let started;
  const ready=new Promise(resolve=>{started=resolve;});
  state.script=()=>{ started();return ['wait',...llmOk('old')]; };
  const first=port.complete(task('extract'));
  await ready;
  const second=port.complete(task('extract'));
  state.defaultSelection=b;
  state.script=()=>llmOk('new');
  await assert.rejects(first,e=>e.name==='AbortError'||e.code==='ABORTED');
  assert.equal((await second).text,'new');
  const summary=budget.status();
  assert.deepEqual(summary.today.providers,['one','two']);
  assert.equal(summary.today.byUse.extract.calls,2);
  assert.equal(summary.today.byUse.extract.failed,1);
  assert.equal(summary.today.bgYuan,0);
  assert.equal(summary.priceKnown,false);
  assert.equal(state.calls.at(-1).provider,b.provider);
});
test('第三方同名模型没有官方价格，换回与跨天都不补扣', t => {
  let at=new Date(2026,4,3,20).getTime();
  const price={provider:'deepseek-account',model:'deepseek-flash'};
  const budget=createBudget({coreConfig:createConfig({}),hostConfig:()=>HOST_DEFAULTS,now:()=>at,
    providerOf:()=>price.provider,pricing:()=>({known:true})});
  t.after(()=>budget.dispose());
  budget.record('glance',{in:1000000},{...price,provider:'two'});
  budget.record('glance',{in:1000000},price);
  const before=budget.status();
  assert.equal(before.today.uncachedTokens,2000000);
  assert.equal(before.today.bgYuan,1);
  assert.equal(before.priceKnown,false);
  at+=86400000;
  const after=budget.status();
  assert.equal(after.today.bgYuan,0);
  assert.equal(after.history.at(-1).priceKnown,false);
  assert.deepEqual(after.history.at(-1).providers,['two',price.provider]);
  assert.equal(after.priceKnown,true);
});

test('有缺价记录的历史只显示次数，不能按零元混入平均值',async()=>{
  const {budgetSummary}=await import('../../src/admin/views.js');
  const {recentAverage}=await import('../../src/admin/settings-views.js');
  const view=budgetSummary({today:{day:'2026-01-08'},priceKnown:true,
    history:[{day:'2026-01-07',bgYuan:0,priceKnown:false,calls:4},{day:'2026-01-06',bgYuan:20,calls:6}]});
  assert.equal(view.recent.total.bgYuan,null);
  assert.equal(view.history[0].priceKnown,false);
  assert.deepEqual(recentAverage(view),{days:2,yuan:null,calls:5});
});
test('配置的余额文件不会在重启或切换提供商后串用',async t=>{
  const {default:fs}=await import('node:fs');
  const {default:os}=await import('node:os');
  const {default:path}=await import('node:path');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rugu-balance-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const bal={file:path.join(dir,'balance.json'),path:'balance',provider:''};
  fs.writeFileSync(bal.file,'{"balance":1}');
  let route=a;
  const create=()=>createBudget({file:path.join(dir,'usage.json'),now:Date.now,providerOf:()=>route.provider,
    coreConfig:createConfig({}),hostConfig:()=>({...HOST_DEFAULTS,budget:{...HOST_DEFAULTS.budget,balance:bal}})});
  const first=create();
  first.refreshBalance();assert(first.status().balance.known);
  first.dispose();
  route=b;
  const second=create();
  second.refreshBalance();assert(!second.status().balance.known);
  route=a;assert(second.status().balance.known);
  bal.provider=b.provider;
  second.refreshBalance();assert(!second.status().balance.known);
  route=b;assert(second.status().balance.known);second.dispose();
});
