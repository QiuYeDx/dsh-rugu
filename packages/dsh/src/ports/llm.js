// LLMPort（§3.3、§10.6）：自己包宿主的 ctx.llm.stream。宿主没有 purpose 字段（H4），用途、模型选择、排队、计数全在这里。
//   - D203：按逻辑请求出队时读取 DSH 的完整默认选择。用户固定的组合、用途例外和关闭状态优先。
//     自动固定记录只供旧手写规则迁移。测试和重试都不更改 DSH 默认选择。
//   - 推理强度取模型支持的最低档，temperature 0.2；超时：提炼 60 秒，评估和审视 8 秒；
//   - 别家模型（D169）：temperature 因「请求参数被拒」失败时不带它立刻重试一次，成了就记住这一对不带；关不掉思考的（输出 token 远多于正文）
//     记住这一对，之后 maxTokens 乘余量（llm.thinkingHeadroom）；两样都按 provider/model 记在内存里，和思考档缓存放在一起（顶上用的那一对也各记各的）。
//     被拒、随后不带 temperature 重试成了的那一次不算这一对的失败（D168 的健康状态只看重试的结果），被拒的那次照样报给预算；
//   - 五条队列：提炼和夜间整理（并发 1、两次至少隔 5 秒、连续失败按 1 / 4 / 16 分钟退避），第二段评估（并发 2），外发审视（单独一条），
//     第一眼（use='glance'，并发 2，D106），预取改写（D206，独立排队，避免影响分寸评估）。
//   - 用量从 usage 块取（未命中 / 命中 / 输出分开），报给 BudgetPort；失败的调用（超时、中止、报错）也报一次（D120），宿主报了用量就带上；宿主报余额用完（402：API key 提供方是 QUOTA，
//     DeepSeek 账号提供方改写成 ACCOUNT_QUOTA）时通知预算进余额保护（H5）。
//   - 健康状态（D168，llm-health.js）：每一对记成功和错误；配置类的错一次就判「不工作」，之后不再白调（直接抛 LLM_DOWN），
//     每 probeMs 拿一次真实的调用去试原来那一对；开着「不工作时用聊天模型顶上」（fallbackToChat，沿用旧固定项的设置）时，这段时间改用 DSH 当前聊天的那一对，
//     通了就换回。错误上带通用的类别 kind（'config' / 'off' / 'quota' / 'transient' / 'output' / 'refused'），核心只看它（提炼不为配置类的错计重试）；
//     恢复（不工作 → 通了、关 → 开、试一下通了）时调 onRecover，宿主叫核心把推迟的提炼提到现在补。
// 失败一律抛错（带 code），核心按 fail closed / 降级处理。
import { llmTrial } from 'rugu-core';
import { TaskQueue } from './queue.js';
import { createShortCalls } from './short-call.js';
import { anySignal, abortError } from '../host/util.js';
import { randomUUID } from 'node:crypto';
import { createLlmState, errorKind, pairKey, CONFIG_CODES, QUOTA_CODES, REFUSED_CODES } from './llm-health.js';

export { CONFIG_CODES, QUOTA_CODES, errorKind, pairKey };

// perceive（D116：她看过的媒体摘一句）和第一眼一样又小又快，排在第一眼那条队列里；test 是管理页的「试一下」（D168），不排队
const QUEUE_OF = { extract: 'bg', sleep: 'bg', summary: 'bg', appraise: 'appraise', rewrite: 'rewrite', review: 'review', glance: 'glance', perceive: 'glance' };
/** 能在「高级」里单独指定一对的用途（D168）：第一眼要快，提炼要好；别的跟着 target。 */
export const PER_USE = Object.freeze(['glance', 'extract']);
const LOW_EFFORTS = ['off', 'none', 'minimal', 'low'];
/** 宿主 finish.reason.kind → 端口的 stopReason（D141）。 */
const STOP_OF = { stop: 'end', 'max-tokens': 'length', 'tool-calls': 'other' };
/** 内置价目认识的那几对（host.budget.prices 是 DeepSeek flash 的价，附录 G）：别的对管理页不显示元（D168）。 */
const PRICED_PROVIDERS = new Set(['deepseek-account', 'deepseek-official']);
const PRICED_MODELS = new Set(['deepseek-flash']);
// 仅用于还原旧手写配置省略的字段，新配置从不以该值选模。
const LEGACY_DEFAULT = 'deepseek-flash';
function legacyRules(c) {
  return c.target == null && !!(c.provider || c.allow != null || Object.values(c.models ?? {}).some(Boolean));
}
const modeOf = (c) => c.target === 'off' ? 'off' : isPair(c.target) ? 'chosen' : legacyRules(c) ? 'legacy' : 'follow';
/** 试一下：第一眼超过这么久就算「太慢」（回话前等第一眼最多 1.5–8 秒）；提炼超过这么久算慢。 */
const SLOW_GLANCE_MS = 3000;
const SLOW_EXTRACT_MS = 45_000;

const llmError = (code, message = code, kind = undefined) => Object.assign(new Error(message), { code, ...(kind ? { kind } : {}) });
/**
 * 请求参数被拒的错误码（D169）：@deepseek-ai/dsh-llm-deepseek 和 dsh-llm-pi-ai 把服务商的 400 / 413 / invalid_request_error
 * 都归成 INVALID_REQUEST，pi-ai 不支持的选项是 UNSUPPORTED_OPTION。推理系、开着思考的模型拒收 temperature 时就是这一类。
 */
export const PARAM_REJECT_CODES = Object.freeze(['INVALID_REQUEST', 'UNSUPPORTED_OPTION']);
/** 关不掉思考的检测和余量的默认值（host 配置 llm.thinkingHeadroom 可改）：输出 token ≥ minTokens 且 > ratio × 正文字数 → 之后 maxTokens × factor。 */
const HEADROOM = Object.freeze({ ratio: 3, factor: 3, minTokens: 64 });
const isPair = (v) => !!v && typeof v === 'object' && typeof v.provider === 'string' && v.provider !== '' && typeof v.model === 'string' && v.model !== '';
const samePair = (a, b) => isPair(a) && isPair(b) && a.provider === b.provider && a.model === b.model;
/** 这几类错和模型通不通没关系，后台队列不为它们退避：配置类等健康状态管；请求本身的问题只是那一段的事，别的段照常（D192）。 */
const NO_BACKOFF = new Set(['config', 'output', 'refused']);
const codeOf = (e) => e?.code ?? e?.name ?? 'Error';
// 宿主抛出的对象可以是只读的，kind 也可能有自己的含义。用插件自己的错误承载用量和分类。
function withFailureInfo(e, fields) {
  return Object.assign(new Error(e.message ?? String(codeOf(e)), { cause: e }), {
    name: e.name ?? 'Error', code: codeOf(e), ...(e.usage ? { usage: e.usage } : {}), ...fields,
  });
}
/** 一对的定价认不认得（D168：不认得的管理页不显示元，只记用量）。 */
export const pricedPair = (p) => isPair(p) && PRICED_PROVIDERS.has(p.provider) && PRICED_MODELS.has(p.model);
/** 服务商的类型（诊断摘要里用：别的服务商的 id 可能是主人自己起的名字，只说是别的）。 */
export const providerKind = (id) => (id === 'deepseek-account' ? 'deepseek-account' : id === 'deepseek-official' ? 'deepseek-api-key' : id ? 'other' : null);

/** 核心给的消息（{role, content: string}）→ 宿主的消息格式。 */
function toHostMessages(messages, target) {
  return (messages ?? []).map((m) => (m.role === 'assistant'
    ? { role: 'assistant', content: [{ type: 'text', text: String(m.content ?? '') }], source: { kind: 'model', provider: target.provider, model: target.model } }
    : { role: 'user', content: [{ type: 'text', text: String(m.content ?? '') }] }));
}
/** 等一个 Promise，最多 ms（宿主的目录查询可能要联网）。 */
async function within(ms, fn) {
  let t;
  try {
    return await Promise.race([Promise.resolve().then(fn), new Promise((_, rej) => { t = setTimeout(() => rej(llmError('TIMEOUT')), ms); t.unref?.(); })]);
  } finally { clearTimeout(t); }
}

/**
 * @param {{getLlm: () => any, getDefaultSelection?: () => ({provider?: string, model?: string, reasoningEffort?: string}|null), hostConfig: () => object,
 *          budget?: {record?: Function, notifyQuota?: Function, allow?: Function}, log?: object, now?: () => number,
 *          stateFile?: string|null, onRecover?: (why: string) => void}} opt
 *   stateFile：健康状态和旧版选择记录存在哪（host-llm.json；null = 只在内存里）；onRecover：后台模型恢复了（宿主叫核心补积压）
 */
export function createLlmPort({ getLlm, getDefaultSelection = () => null, hostConfig, budget = {}, log = { warn() {}, info() {} }, now = () => Date.now(),
  stateFile = null, onRecover = () => {} }) {
  const cfg = () => hostConfig().llm;
  const queues = {
    bg: new TaskQueue({ concurrency: cfg().concurrency?.bg ?? 1, minSpacingMs: cfg().bgMinSpacingMs ?? 5000, now }),
    appraise: new TaskQueue({ concurrency: cfg().concurrency?.appraise ?? 2, now }),
    // 预取任务排在自己的队列，不能占着两个评估名额等慢回复。
    rewrite: new TaskQueue({ concurrency: Math.max(1, Math.floor(cfg().concurrency?.rewrite ?? 2)), now }),
    review: new TaskQueue({ concurrency: cfg().concurrency?.review ?? 1, now }),
    // 第一眼（D106）：单独一条，不和第二段、提炼抢；它只让分寸更准，排不上、失败了她照样知道
    glance: new TaskQueue({ concurrency: cfg().concurrency?.glance ?? 2, now }),
  };
  const short = createShortCalls();
  const efforts = new Map();       // provider/model → 档位（undefined = 不传）
  // D169：别家模型的参数和能力差异，和思考档一样按 provider/model 记在内存里（重启后重新探）；顶上用的那一对按它自己的键记
  const noTemp = new Map();        // provider/model → true：不带 temperature 才成；false：不带也被拒，不再试
  const thinkHeavy = new Set();    // provider/model：关不掉思考（输出 token 远多于正文），之后 maxTokens 乘余量
  const headroom = () => ({ ...HEADROOM, ...(cfg().thinkingHeadroom ?? {}) });
  const stats = { calls: 0, failures: 0, byUse: {}, lastError: null };
  const delays = new Map(); // 退避按本次失败的实际路线隔离
  const retryAt = (key) => delays.get(key)?.until ?? 0;
  const health = createLlmState({ file: stateFile, now, log });
  let closed = false;
  /** 一对都选不出来（NO_PROVIDER 这类，没有对可以记在名下）：最近一次的错误。 */
  let resolveError = null;
  let lastMode = cfg().target === 'off' ? 'off' : 'on';

  const probeMs = () => (Number(cfg().probeMs) > 0 ? Number(cfg().probeMs) : 30 * 60_000);
  const defaultSel = () => { try { const s = getDefaultSelection(); return s && typeof s === 'object' ? s : null; } catch { return null; } };
  function selection(use) {
    const c = cfg();
    if (c.target === 'off') return { off: true, source: 'off' };
    if (c.target != null && c.target !== 'follow' && !isPair(c.target)) throw llmError('NO_MODEL', '模型配置不完整', 'config');
    const per = PER_USE.includes(use) ? c.perUse?.[use] : null;
    if (isPair(per)) return { pair: { provider: per.provider, model: per.model }, source: 'perUse' };
    if (isPair(c.target)) return { pair: { provider: c.target.provider, model: c.target.model }, source: 'target' };
    const sel = defaultSel();
    if (legacyRules(c)) {
      const model = c.models?.[use] || LEGACY_DEFAULT;
      if (!(c.allow ?? [LEGACY_DEFAULT]).includes(model)) throw llmError('MODEL_NOT_ALLOWED', '旧配置不允许此用途的模型', 'config');
      const provider = c.provider || health.pinned()?.provider || sel?.provider;
      if (!provider) throw llmError('NO_PROVIDER', '旧规则缺少提供商', 'config');
      return { pair: { provider, model }, source: 'config' };
    }
    if (!isPair(sel)) throw llmError(sel?.provider ? 'NO_MODEL' : 'NO_PROVIDER', '请先在 DSH 选择模型', 'config');
    return { pair: { provider: sel.provider, model: sel.model }, source: 'follow' };
  }
  const allowFallback = () => cfg().fallbackToChat !== false && modeOf(cfg()) !== 'follow';
  /** 顶上用的那一对：DSH 当前聊天的那一对（服务商和模型一起）。开关关着、拿不到、就是出问题的那一对、它自己也不工作，都不顶。 */
  function fallbackFor(orig) {
    if (!allowFallback()) return null;
    const s = defaultSel();
    if (!isPair(s) || samePair(s, orig)) return null;
    const p = { provider: s.provider, model: s.model };
    const v = health.view(pairKey(p));
    if (v.state === 'down' && now() < v.nextProbeAt) return null;
    return p;
  }
  /**
   * 这一次按什么顺序试：正常 → 选定的那一对；不工作 → 到点了先试原来那一对（不通再顶上），没到点直接顶上；都不行抛 LLM_DOWN。
   * @returns {{pair: {provider: string, model: string}, via: 'target'|'probe'|'fallback'}[]}
   */
  function route(use) {
    let sel;
    try { sel = selection(use); resolveError = null; } catch (e) {
      resolveError = { code: codeOf(e), at: now() };
      health.setWaiting(true);
      throw e;
    }
    if (sel.off) { health.setWaiting(true); throw llmError('LLM_OFF', '主人选了不用后台模型', 'off'); }
    const key = pairKey(sel.pair);
    const v = health.view(key);
    if (v.state !== 'down') return [{ pair: sel.pair, via: 'target' }];
    const fb = fallbackFor(sel.pair);
    if (now() >= v.nextProbeAt) { health.probing(key, probeMs()); return [{ pair: sel.pair, via: 'probe' }, ...(fb ? [{ pair: fb, via: 'fallback' }] : [])]; }
    if (fb) return [{ pair: fb, via: 'fallback' }];
    health.setWaiting(true);
    throw llmError('LLM_DOWN', `后台模型不工作（${v.code ?? '配置有问题'}）`, 'config');
  }

  async function effortFor(llm, target, signal) {
    const want = cfg().effort ?? 'lowest';
    if (want && want !== 'lowest') return want;
    const k = pairKey(target);
    if (efforts.has(k)) return efforts.get(k);
    let e;
    try {
      const info = await llm.resolveModelInfo?.(target.provider, target.model, signal);
      const ids = (info?.reasoning?.efforts ?? []).map((x) => x?.id ?? x);
      e = LOW_EFFORTS.find((x) => ids.includes(x));
      if (!e && ids.length === 0 && info) e = undefined;
    } catch { e = undefined; }
    if (!signal?.aborted) efforts.set(k, e);
    return e;
  }

  /** 宿主的 usage 块 → {in, cached, out}。in 是未命中缓存的输入（DSH 的 inputTokens 不含命中的那部分）；写缓存的也按未命中算。 */
  const usageOf = (usage) => ({
    in: (Number(usage?.inputTokens ?? usage?.input ?? 0) || 0) + (Number(usage?.cacheWriteTokens ?? 0) || 0),
    cached: Number(usage?.cacheReadTokens ?? usage?.cached ?? 0) || 0,
    out: Number(usage?.outputTokens ?? usage?.output ?? 0) || 0,
  });

  /**
   * 对一对发一次。
   * @param {object} req
   * @param {{provider: string, model: string}} target
   * @param {number} timeoutMs
   * @param {AbortSignal|undefined} signal
   * @param {{sent: boolean}} state  真正发给宿主了就置 true（失败的调用也要报给预算：钱可能已经花了）
   */
  async function callOnce(req, target, timeoutMs, signal, state) {
    const use = req.use;
    if (use !== 'glance' && use !== 'rewrite') return runOnce(req, target, timeoutMs, signal, state);
    if (signal?.aborted || closed) throw abortError();
    const deadline = performance.now() + timeoutMs;
    const timer = new AbortController();
    const handle = setTimeout(() => timer.abort(), timeoutMs);
    const guard = short.open(use, pairKey(target), queues[use].concurrency, anySignal([signal, timer.signal]), state.current);
    let code;
    function check() {
      if (closed || (state.current && !state.current())) return abortError();
      if (signal?.aborted) return signal.reason?.name === 'TimeoutError' ? llmError('TIMEOUT') : abortError();
      if (timer.signal.aborted || performance.now() >= deadline) return llmError('TIMEOUT');
      return guard.signal.aborted ? abortError() : null;
    }
    try {
      return await runOnce(req, target, timeoutMs, signal, state, { ...guard, check, expire: () => {
        if (performance.now() >= deadline && !timer.signal.aborted) timer.abort();
      } });
    } catch (e) {
      const reason = check();
      code = reason?.code ?? e?.code;
      if (!reason) throw e;
      throw e?.usage ? withFailureInfo(reason, { usage: e.usage }) : reason;
    } finally {
      clearTimeout(handle);
      guard.finish(code, state.sent, state.hadText);
    }
  }

  async function runOnce(req, target, timeoutMs, signal, state, guard) {
    const llm = getLlm();
    if (!llm?.stream) throw llmError('NO_LLM', '宿主没有模型服务');
    const k = pairKey(target);
    const effort = guard ? await guard.bounded(() => effortFor(llm, target, guard.signal)) : await effortFor(llm, target);
    if (state.current && !state.current()) throw abortError();
    if (signal?.aborted || closed) throw abortError();
    const stoppedEarly = guard?.check();
    if (stoppedEarly) throw stoppedEarly;
    const deadline = performance.now() + timeoutMs;
    const timeout = guard ? null : AbortSignal.timeout(timeoutMs);
    const sig = guard?.signal ?? anySignal([signal, timeout]);
    // D169：拒收 temperature 的不带；关不掉思考的 maxTokens 乘余量（思考也算在输出上限里，短输出的用途会被吃光）
    state.withTemp = !state.dropTemp && noTemp.get(k) !== true;
    const baseMax = req.maxTokens ?? 2000;
    const opts = {
      sessionId: state.sessionId, provider: target.provider, model: target.model, system: String(req.system ?? ''), messages: toHostMessages(req.messages, target),
      maxTokens: thinkHeavy.has(k) ? Math.ceil(baseMax * headroom().factor) : baseMax,
      ...(state.withTemp ? { temperature: cfg().temperature ?? 0.2 } : {}), signal: sig, ...(effort ? { reasoningEffort: effort } : {}),
    };
    let text = '';
    let usage = null;
    let finish = null;
    // 事件循环繁忙时，正常结束块也可能在超时回调之前晚到。交付前按单调时钟再核对一次。
    const interrupted = guard?.check ?? (() => {
      if (signal?.aborted || (state.current && !state.current())) return abortError();
      if (timeout.aborted || performance.now() >= deadline) return llmError('TIMEOUT');
      return null;
    });
    // 失败时宿主报过用量就带上（结果丢了，钱照样花了）
    const fail = (e) => (usage ? withFailureInfo(e, { usage: usageOf(usage) }) : e);
    const start = () => { state.sent = true; return llm.stream(opts); };
    const accept = (ch) => {
      if (ch?.type === 'text-delta' && typeof ch.text === 'string') {
        if (ch.text) state.hadText = true;
        if (!sig.aborted) text += ch.text;
      }
      else if (ch?.type === 'usage') usage = ch.usage;
      else if (ch?.type === 'finish') finish = ch;
      guard?.expire();
    };
    try {
      if (guard) await guard.read(start, accept);
      else for await (const ch of start()) accept(ch);
    } catch (e) {
      throw fail(interrupted() ?? (e && typeof e === 'object' ? e : llmError('LLM_ERROR')));
    }
    const stopped = interrupted();
    if (stopped) throw fail(stopped);
    const kind = finish?.reason?.kind;
    if (kind === 'error' || kind === 'aborted') {
      const code = finish.reason.failure?.code ?? (kind === 'aborted' ? 'ABORTED' : 'LLM_ERROR');
      throw fail(llmError(code));
    }
    const u = usageOf(usage);
    // 宿主没报用量：按字数估（约 1.5 字一个 token），预算里单独记成 estimated
    if (!usage) { u.in = Math.round((String(req.system ?? '').length + JSON.stringify(req.messages ?? []).length) / 1.5); u.out = Math.round(text.length / 1.5); }
    // 关不掉思考（D169）：宿主报的输出 token 远多于正文的字数——多出来的是思考。DeepSeek flash 思考关时输出 token 不超过正文字数，不会触发
    else if (!thinkHeavy.has(k)) {
      const h = headroom();
      if (u.out >= h.minTokens && u.out > h.ratio * Math.max(1, [...text].length)) {
        thinkHeavy.add(k);
        log.info('llm.thinkingHeavy', { provider: target.provider, model: target.model });
      }
    }
    // 为什么停下（D141）：宿主的 finish 块给 stop / max-tokens / tool-calls（各家供应商的 length、max_tokens 都翻成 max-tokens）；
    // 没有 finish 块、或者是不认识的，就不带（核心有退路）
    const stopReason = STOP_OF[kind];
    return { text, usage: u, model: target.model, estimated: !usage, reported: !!usage, ...(stopReason ? { stopReason } : {}) };
  }

  /**
   * 调一次；带着 temperature 因为「请求参数被拒」失败了（PARAM_REJECT_CODES），立刻不带 temperature 再试一次（D169）：成了就记住这一对不带，
   * 不带也被拒就记住不再试。别的错不重试。被拒的那一次照样报给预算（失败的调用，D120），但不报给健康状态（D168）：
   * 抛出去的只有重试的结果，调用方据它记一次成功或失败——INVALID_REQUEST 连着两次判「不工作」的计数不会被这一次被拒打乱。
   * state.sent 最后是重试那一次的（重试失败时调用方据它记那一次的失败）。
   */
  async function callCompat(req, target, timeoutMs, signal, state, use) {
    state.sessionId = 'rugu-' + randomUUID();
    try { return await callOnce(req, target, timeoutMs, signal, state); } catch (e) {
      const k = pairKey(target);
      if (!state.withTemp || noTemp.has(k) || !PARAM_REJECT_CODES.includes(e?.code) || signal?.aborted) throw e;
      if (state.sent) { try { budget.record?.(use, e?.usage ?? null, { ...target, sourceKey: req.meta?.sourceKey, failed: true }); } catch { /* 忽略 */ } }
      const retry = { sent: false, dropTemp: true, sessionId: state.sessionId, current: state.current };
      try {
        const r = await callOnce(req, target, timeoutMs, signal, retry);
        noTemp.set(k, true);
        log.info('llm.noTemperature', { provider: target.provider, model: target.model });
        return r;
      } catch (e2) {
        if (PARAM_REJECT_CODES.includes(e2?.code)) noTemp.set(k, false);
        throw e2;
      } finally { state.sent = retry.sent; }
    }
  }
  /** 学到的兼容开关（D169）：provider/model → {noTemp, thinkHeavy}（只有学到了东西的那几对）。 */
  function compatOf() {
    const out = {};
    for (const [k, v] of noTemp) out[k] = { ...(out[k] ?? {}), noTemp: v === true ? 'dropped' : 'rejected-both' };
    for (const k of thinkHeavy) out[k] = { ...(out[k] ?? {}), thinkHeavy: true };
    return out;
  }

  /**
   * 健康状态（D168，管理页、自检、提醒）：选定的那一对 / 各单独指定的那几对现在怎样、是不是在顶着、最近 24 小时按错误码的计数。
   */
  function healthView() {
    const c = cfg();
    if (c.target === 'off') return { state: 'off', mode: 'off', pairs: [], fallback: null, fallbackToChat: allowFallback(), waiting: health.waiting() };
    const rows = [];
    for (const use of ['extract', ...PER_USE.filter((u) => u !== 'extract')]) {
      let s;
      try { s = selection(use); } catch (e) { rows.push({ use, error: codeOf(e) }); continue; }
      if (rows.some((r) => r.pair && samePair(r.pair, s.pair))) continue;
      const k = pairKey(s.pair);
      // D169 学到的：这一对关不掉思考（会慢一些、贵一些）、拒收 temperature（之后不带）
      rows.push({ use, pair: s.pair, source: s.source, ...health.view(k), thinkHeavy: thinkHeavy.has(k), noTemp: noTemp.get(k) === true });
    }
    const fb = health.fallback();
    const down = rows.find((r) => r.error || r.state === 'down');
    const flaky = rows.find((r) => r.state === 'flaky');
    const fallback = allowFallback() && isPair(fb) && down?.pair && pairKey(down.pair) === fb.from ? { provider: fb.provider, model: fb.model, since: fb.since } : null;
    const state = down ? 'down' : flaky ? 'flaky' : rows.every((r) => r.state === 'unknown') ? 'unknown' : 'ok';
    return {
      state, mode: modeOf(c),
      code: down ? (down.error ?? down.code ?? null) : flaky ? flaky.code ?? null : null,
      since: down?.since ?? null,
      pair: down?.pair ?? rows.find((r) => r.pair)?.pair ?? null,
      pairs: rows, fallback, fallbackToChat: allowFallback(), waiting: health.waiting(),
      pinned: legacyRules(c) ? health.pinned() : null, lastTest: health.lastTest(), resolveError,
    };
  }

  /** 现在会用哪个提供方和模型。 */
  function targetOf(use) {
    try {
      const s = selection(use);
      if (s.off) return { provider: null, model: null, allowed: false, off: true, source: 'off' };
      return { provider: s.pair.provider, model: s.pair.model, allowed: true, source: s.source };
    } catch (e) { return { provider: null, model: null, allowed: false, error: codeOf(e) }; }
  }

  /** 恢复了（D168）：叫宿主补积压。 */
  function recovered(why) {
    health.setWaiting(false);
    log.info('llm.recovered', { why });
    try { onRecover(why); } catch { /* 宿主的事，出错不影响这次调用 */ }
  }
  /** 一对成功了：记健康；原来不工作的（或者有提炼在等）→ 恢复。 */
  function succeeded(pair, via) {
    const was = health.ok(pairKey(pair));
    if (via === 'fallback') return;
    if (health.fallback()?.from === pairKey(pair) || via === 'probe') health.setFallback(null);
    if (was || health.waiting()) recovered(was ? 'healthy' : 'first-ok');
  }

  return {
    /**
     * @param {{use: string, system: string, messages: {role: string, content: string}[], maxTokens?: number, signal?: AbortSignal, meta?: {sourceKey?: string}}} req
     * @returns {Promise<{text: string, usage: {in: number, cached: number, out: number}, model: string, stopReason?: 'end'|'length'|'other'}>}
     */
    async complete(req) {
      if (closed) throw llmError('CLOSED');
      const use = req?.use;
      const qn = QUEUE_OF[use];
      if (!qn) throw llmError('BAD_USE', `不认识的用途 ${use}`);
      const q = queues[qn];
      return q.run(async (signal) => {
        if (signal?.aborted) throw abortError();
        stats.calls += 1;
        stats.byUse[use] = (stats.byUse[use] ?? 0) + 1;
        let plan;
        let origKey = null;
        try {
          const s = selection(use);
          origKey = s.pair ? pairKey(s.pair) : null;
          plan = route(use);
        } catch (e) {
          stats.failures += 1;
          stats.lastError = codeOf(e);
          log.warn('llm.failed', { use, error: stats.lastError });
          throw e;
        }
        const timeoutMs = cfg().timeoutMs?.[use] ?? 20_000;
        let lastErr = null;
        for (let i = 0; i < plan.length; i++) {
          const { pair, via } = plan[i];
          const key = pairKey(pair);
          if (qn === 'bg' && retryAt(key) > now()) throw llmError('LLM_BACKOFF', 'LLM_BACKOFF', 'transient');
          if (use !== 'review' && budget.routePaused?.(pair.provider)) throw llmError('BUDGET', '余额保护');
          const state = { sent: false, current() {
            const current = targetOf(use);
            return current.allowed && pairKey(current) === origKey && (via !== 'fallback' || samePair(pair, defaultSel()));
          } };
          try {
            const { estimated, reported, ...r } = await callCompat(req, pair, timeoutMs, signal, state, use);
            if (!state.current()) throw withFailureInfo(abortError(), { usage:r.usage });
            if (qn === 'bg') delays.delete(key);
            if (via === 'fallback' && origKey) health.setFallback({ from: origKey, ...pair });
            succeeded(pair, via);
            try { budget.record?.(use, r.usage, { ...pair, sourceKey: req.meta?.sourceKey, ...(estimated ? { estimated: true } : {}), ...(via === 'fallback' ? { fallback: true } : {}) }); } catch { /* 计数失败不影响结果 */ }
            return r;
          } catch (e0) {
            const e = e0 && typeof e0 === 'object' ? e0 : llmError('LLM_ERROR');
            const code = codeOf(e);
            const stale = !state.current();
            const kind = stale ? null : health.fail(pairKey(pair), code, probeMs());
            // 真正发出去了的才算一次调用（没有模型服务这类没发出去的不算）；宿主报了用量就照记
            if (state.sent) { try { budget.record?.(use, e?.usage ?? null, { ...pair, sourceKey: req.meta?.sourceKey, failed: true }); } catch { /* 忽略 */ } }
            if (stale) throw abortError();
            if (QUOTA_CODES.includes(code)) { try { budget.notifyQuota?.(pair.provider); } catch { /* 忽略 */ } }
            lastErr = kind ? withFailureInfo(e, { kind: REFUSED_CODES.includes(code) ? 'refused' : kind }) : e;
            // 试原来那一对没通（配置类）、后面还有顶上的那一对：接着用它，这一次不白等
            if (kind === 'config' && i + 1 < plan.length) continue;
            break;
          }
        }
        const e = lastErr;
        stats.failures += 1;
        stats.lastError = codeOf(e);
        if (e?.kind === 'config') health.setWaiting(true);
        // 配置类的错不进退避（它不是一时的：不工作期间不再白调，到点再试由健康状态管）；一段内容被拒、请求不合格也不进（D192）：
        // 原来一段被拒，后面正常的段也跟着停 1 / 4 / 16 分钟
        if (qn === 'bg' && e?.code !== 'ABORTED' && e?.name !== 'AbortError' && !NO_BACKOFF.has(e?.kind)) {
          const steps = cfg().backoffMin ?? [1, 4, 16];
          const key = pairKey(plan.at(-1).pair);
          const failures = delays.get(key)?.failures ?? 0;
          const m = steps[Math.min(failures, steps.length - 1)] ?? 1;
          delays.set(key, { failures: failures + 1, until: now() + m * 60_000 });
        }
        log.warn('llm.failed', { use, error: stats.lastError });
        throw e;
      }, { priority: use === 'review' ? 0 : use === 'appraise' ? 1 : 5, signal: req.signal });
    },

    /**
     * 现在调了会不会一定失败（D168，核心的可选接口）：主人关了后台模型、一对都选不出来、选定的那一对不工作又没有可以顶上的（也没到再试的时候）→ false。
     * @param {string} [use]
     */
    ready(use = 'extract') {
      let sel;
      try { sel = selection(use); } catch { health.setWaiting(true); return false; }
      if (sel.off) { health.setWaiting(true); return false; }
      const v = health.view(pairKey(sel.pair));
      if (v.state !== 'down') return true;
      const ok = now() >= v.nextProbeAt || !!fallbackFor(sel.pair);
      if (!ok) health.setWaiting(true);
      return ok;
    },

    /** 现在会用哪个提供方和模型（自检、管理页、预算）。 */
    target: (use = 'extract') => targetOf(use),

    /** 正在用的各对（各用途选定的、正在顶着的）的价目认不认得（D168：不认得的管理页不显示元）。 */
    pricing() {
      const pairs = [];
      for (const use of Object.keys(QUEUE_OF)) { try { const s = selection(use); if (s.pair && !pairs.some((p) => samePair(p, s.pair))) pairs.push(s.pair); } catch { /* 没选出来 */ } }
      // 正在顶着的（顶的是现在选的、还不工作的那一对；换过选择以后旧的顶上不算）
      const fb = healthView().fallback;
      if (isPair(fb) && !pairs.some((p) => samePair(p, fb))) pairs.push({ provider: fb.provider, model: fb.model });
      return { known: pairs.length > 0 && pairs.every(pricedPair), pairs };
    },

    /**
     * 健康状态（D168，管理页、自检、提醒）：选定的那一对 / 各单独指定的那几对现在怎样、是不是在顶着、最近 24 小时按错误码的计数。
     * @returns {object}
     */
    health: () => healthView(),

    /**
     * DSH 里有哪些服务商和模型（管理页「换一个」的两个下拉、首次设置的建议值）。宿主的目录查询可能要联网：每个服务商最多等 8 秒。
     * @returns {Promise<{available: boolean, providers: {id: string, name: string, models: {id: string, name: string}[], error?: string}[],
     *   current: object, suggest: {provider: string, model: string, why: string}|null, defaultSelection: {provider: string, model: string}|null}>}
     */
    async list() {
      const llm = getLlm();
      const c = cfg();
      const current = { mode: modeOf(c), target: c.target ?? null, perUse: { ...(c.perUse ?? {}) }, effective: targetOf('summary'), fallbackToChat: allowFallback() };
      const sel = defaultSel();
      const defaultSelection = isPair(sel) ? { provider: sel.provider, model: sel.model } : null;
      if (typeof llm?.listProviders !== 'function') return { available: false, providers: [], current, suggest: defaultSelection ? { ...defaultSelection, why: 'chat' } : null, defaultSelection };
      let raw = [];
      try { raw = (await within(8000, () => llm.listProviders())) ?? []; } catch { raw = []; }
      const providers = await Promise.all((Array.isArray(raw) ? raw : []).slice(0, 40).filter((p) => typeof p?.id === 'string' && p.id).map(async (p) => {
        const out = { id: p.id, name: typeof p.name === 'string' && p.name ? p.name.slice(0, 80) : p.id, models: [] };
        try {
          const ms = (await within(8000, () => llm.listModels?.(p.id))) ?? [];
          out.models = (Array.isArray(ms) ? ms : []).filter((m) => typeof m?.id === 'string' && m.id).slice(0, 200)
            .map((m) => ({ id: m.id, name: typeof m.name === 'string' && m.name ? m.name.slice(0, 80) : m.id }));
        } catch (e) { out.error = codeOf(e); }
        return out;
      }));
      return { available: true, providers, current, suggest: suggestFrom(providers, defaultSelection), defaultSelection };
    },

    /**
     * 这一对在 DSH 里认不认得（不花钱，自检用）：服务商在不在 listProviders() 里、resolveModelInfo 认不认这个模型；
     * 模型目录（只是参考，DSH 不按它拦）有内容却没有这个模型时 inCatalog = false。
     * @param {{provider: string, model: string}} pair
     * @returns {Promise<{ok: boolean, code?: string, inCatalog?: boolean|null}>}
     */
    async recognize(pair) {
      const llm = getLlm();
      if (!isPair(pair)) return { ok: false, code: 'NO_PROVIDER' };
      if (typeof llm?.listProviders !== 'function') return { ok: true, inCatalog: null, code: 'NO_DIRECTORY' };
      let providers = [];
      try { providers = (await within(8000, () => llm.listProviders())) ?? []; } catch (e) { return { ok: true, inCatalog: null, code: codeOf(e) }; }
      if (!providers.some((p) => p?.id === pair.provider)) return { ok: false, code: 'NO_ADAPTER' };
      try { await within(8000, () => llm.resolveModelInfo?.(pair.provider, pair.model)); } catch (e) {
        const code = codeOf(e);
        if (errorKind(code) === 'config') return { ok: false, code };
      }
      let inCatalog = null;
      try {
        const ms = (await within(8000, () => llm.listModels?.(pair.provider))) ?? [];
        if (Array.isArray(ms) && ms.length) inCatalog = ms.some((m) => m?.id === pair.model);
      } catch { inCatalog = null; }
      return { ok: true, inCatalog };
    },

    /**
     * 「试一下」（D168）：对一对发两次很小的真实请求——第一眼的形状、提炼的形状（真实的提示词，内容是编的），用真实的解析器解析。
     * 不给就试当前选定的那一对（提炼用的那一对）。过预算（用途 test），不绕过上限；结果记进健康状态（试通了也算恢复）。
     * @param {{provider: string, model: string}} [pairIn]
     */
    async test(pairIn) {
      let pair = isPair(pairIn) ? { provider: pairIn.provider, model: pairIn.model } : null;
      if (!pair) {
        try { const s = selection('extract'); if (s.off) return testResult(now(), null, { verdict: '现在选的是「不用后台模型」，没有可以试的', level: 'warn', code: 'LLM_OFF' }); pair = s.pair; } catch (e) {
          return testResult(now(), null, { verdict: verdictOf(codeOf(e), null), level: 'bad', code: codeOf(e) });
        }
      }
      const steps = {};
      const run = async (name, trial, timeoutMs) => {
        const reqd = trial.request();
        const est = Math.ceil((reqd.system.length + reqd.messages[0].content.length) / 2);
        let ok = false;
        try { ok = budget.allow ? budget.allow('test', est, { provider: pair.provider }) !== false : true; } catch { ok = false; }
        if (!ok) { steps[name] = { ok: false, code: 'BUDGET' }; return false; }
        const state = { sent: false, current: () => isPair(pairIn) || samePair(pair, targetOf('extract')) };
        const t0 = now();
        const w0 = Date.now();
        try {
          const r = await callCompat({ ...reqd }, pair, timeoutMs, undefined, state, 'test');
          const ms = Math.max(now() - t0, Date.now() - w0);
          const parsed = trial.parse(r.text);
          // 输出 token 远多于正文（按约 1.5 字一个 token 估）：多半是关不掉的思考也算进了输出
          const textTokens = Math.ceil(r.text.length / 1.5);
          const thinking = r.reported && r.usage.out > Math.max(200, textTokens * 3);
          steps[name] = { ok: true, ms, reported: r.reported, usage: r.usage, valid: parsed.valid, bad: parsed.bad, ...(parsed.expected ? { expected: parsed.expected } : {}), thinking };
          health.ok(pairKey(pair));
          try { budget.record?.('test', r.usage, { ...pair, estimated: r.estimated }); } catch { /* 忽略 */ }
          return true;
        } catch (e) {
          const code = codeOf(e);
          const kind = health.fail(pairKey(pair), code, probeMs());
          steps[name] = { ok: false, code, kind, ms: Math.max(now() - t0, Date.now() - w0) };
          if (state.sent) { try { budget.record?.('test', e?.usage ?? null, { ...pair, failed: true }); } catch { /* 忽略 */ } }
          if (QUOTA_CODES.includes(code)) { try { budget.notifyQuota?.(pair.provider); } catch { /* 忽略 */ } }
          return false;
        }
      };
      const t = cfg().timeoutMs ?? {};
      // D204 第一眼默认单次请求最多 10 秒，核心任务共 12 秒。手动试调至少给 15 秒，用来诊断慢模型。
      const g = await run('glance', llmTrial.glance, Math.max(15_000, Number(t.glance) || 0));
      if (g || steps.glance?.kind !== 'config') await run('extract', llmTrial.extract, Number(t.extract) || 60_000);
      const r = judge(pair, steps);
      const out = testResult(now(), pair, r, steps);
      health.setLastTest({ at: out.at, provider: pair.provider, model: pair.model, ok: out.ok, level: out.level, code: out.code ?? null,
        glanceMs: steps.glance?.ms ?? null, extractMs: steps.extract?.ms ?? null, thinking: !!(steps.glance?.thinking || steps.extract?.thinking) });
      // 试通了（两步都通、格式对）：如果这一对就是现在选定的，原来不工作 / 有提炼在等 → 恢复
      if (out.ok) {
        let cur = null;
        try { cur = selection('extract'); } catch { cur = null; }
        if (cur?.pair && samePair(cur.pair, pair)) { health.setFallback(null); if (health.waiting()) recovered('test'); }
      }
      health.flush();
      return out;
    },

    /** 配置改了（D168）：从「不用」切回来 → 恢复；选定的那一对换了 → 新的一对马上可以试。 */
    configChanged() {
      short.changed();
      const mode = cfg().target === 'off' ? 'off' : 'on';
      const was = lastMode;
      lastMode = mode;
      for (const use of PER_USE) { try { const s = selection(use); if (s.pair) health.resetProbe(pairKey(s.pair)); } catch { /* 没选出来 */ } }
      if (was === 'off' && mode === 'on') recovered('on');
      else if (mode === 'off') health.setWaiting(true);
    },

    /** 诊断里「复制后台模型状态」（D168）：不含任何聊天内容、地址、Key。 */
    summary() {
      const h = healthView();
      const p = h.pair;
      const lt = health.lastTest();
      const byCode = {};
      for (const r of h.pairs ?? []) for (const [k, n] of Object.entries(r.byCode ?? {})) byCode[k] = (byCode[k] ?? 0) + n;
      return {
        state: h.state, mode: h.mode, providerKind: providerKind(p?.provider), model: p?.model ?? null,
        effort: p ? efforts.get(pairKey(p)) ?? null : null,
        perUse: Object.fromEntries(PER_USE.map((u) => [u, isPair(cfg().perUse?.[u]) ? { providerKind: providerKind(cfg().perUse[u].provider), model: cfg().perUse[u].model } : null])),
        fallback: h.fallback ? { providerKind: providerKind(h.fallback.provider), model: h.fallback.model } : null, fallbackToChat: h.fallbackToChat,
        lastTest: lt ? { at: lt.at, ok: lt.ok, code: lt.code, glanceMs: lt.glanceMs, extractMs: lt.extractMs, thinking: lt.thinking, providerKind: providerKind(lt.provider), model: lt.model } : null,
        errors24h: byCode, code: h.code ?? null,
        // 学到的兼容开关（D169，按「服务商类型 / 模型」）：noTemp 'dropped' = 拒收 temperature、之后不带；'rejected-both' = 不带也被拒；thinkHeavy = 关不掉思考、输出上限加了余量
        compat: Object.entries(compatOf()).map(([k, v]) => { const i = k.indexOf('/'); return { providerKind: providerKind(k.slice(0, i)), model: k.slice(i + 1), ...v }; }),
      };
    },

    status() {
      return { shortCalls: short.status(), calls: stats.calls, failures: stats.failures, byUse: { ...stats.byUse }, lastError: stats.lastError,
        backoffUntil: retryAt(pairKey(targetOf('extract'))) || null, queued: { bg: queues.bg.size, appraise: queues.appraise.size, rewrite: queues.rewrite.size, review: queues.review.size, glance: queues.glance.size },
        health: healthView() };
    },
    dispose() { closed = true; short.changed(true); for (const q of Object.values(queues)) q.clear(); health.dispose(); },
  };
}

/** 列表顺序、是否安装某家适配器都不应改变后台模型。 */
export function suggestFrom(_providers, defaultSelection) {
  return isPair(defaultSelection) ? { provider: defaultSelection.provider, model: defaultSelection.model, why: 'chat' } : null;
}

/** 错误码 → 一句人话（试一下、总览提醒）。 */
export function verdictOf(code, pair) {
  const p = pair?.provider ?? '这个服务商';
  const m = pair?.model ?? '这个模型';
  switch (code) {
    case 'UNKNOWN_MODEL': return `连不上：「${p}」没有叫 ${m} 的模型`;
    case 'NO_ADAPTER': return `连不上：DSH 里没有「${p}」这个服务商（被删掉了，或者它的插件没装）`;
    case 'NO_PROVIDER': return '还没选后台模型，DSH 里也没有默认的模型';
    case 'NO_MODEL': case 'MODEL_NOT_ALLOWED': return '配置文件里的后台模型写得不对';
    case 'MISSING_CREDENTIAL': case 'NO_CREDENTIAL_STORE': case 'ACCOUNT_SIGN_IN_REQUIRED': return `连不上：「${p}」还没登录或者没填 Key（在 DSH 的模型设置里补上）`;
    case 'AUTH': case 'INVALID_CREDENTIAL': case 'ACCOUNT_TOKEN_INVALID': return `连不上：「${p}」的 Key 或登录失效了（在 DSH 的模型设置里重新填）`;
    case 'MODEL_UNSUPPORTED': case 'CLIENT_UPGRADE_REQUIRED': return `${m} 要更新 DSH 才能用`;
    case 'UNSUPPORTED_REASONING_EFFORT': case 'UNSUPPORTED_OPTION': case 'INVALID_REQUEST': return `连上了，但 ${m} 不接受插件发的参数`;
    case 'INVALID_CONFIG': return `DSH 里「${p}」的设置有问题`;
    case 'QUOTA': case 'ACCOUNT_QUOTA': return '连上了，但余额用完了';
    case 'TIMEOUT': return '太慢：等到时间还没回';
    case 'RATE_LIMIT': return '服务商说请求太多（限流），过一会儿再试';
    case 'SERVER': case 'TRANSPORT': case 'MESSAGES_IDLE': case 'STREAM_CLOSED': return '暂时连不上（服务端忙或者网络问题），过一会儿再试';
    case 'CONTENT_REFUSED': return '连上了，但服务商不肯处理试的那段话，过一会儿再试或者换一个模型';
    case 'BUDGET': return '今天的后台花费到上限了，这次没有试';
    case 'LLM_DOWN': return '后台模型不工作';
    case 'LLM_OFF': return '现在选的是「不用后台模型」';
    case 'NO_LLM': return 'DSH 现在没有模型服务';
    default: return `连不上（${code ?? '原因不明'}）`;
  }
}

/** 两步的结果 → {ok, level, verdict, code}。 */
function judge(pair, steps) {
  const g = steps.glance;
  const e = steps.extract;
  const failed = [g, e].find((x) => x && !x.ok);
  if (failed) return { ok: false, level: failed.code === 'BUDGET' || failed.kind === 'transient' ? 'warn' : 'bad', verdict: verdictOf(failed.code, pair), code: failed.code };
  const s = (ms) => (ms / 1000).toFixed(ms < 10_000 ? 1 : 0);
  if (!(g.valid > 0) || !(e.valid > 0)) return { ok: false, level: 'bad', verdict: '通了，但输出不是要的格式（插件读不懂它的回答）', code: 'BAD_OUTPUT' };
  const think = g.thinking || e.thinking ? '；输出的 token 比正文多很多，像是关不掉的思考：会慢一些、贵一些' : '';
  if (g.ms > SLOW_GLANCE_MS) return { ok: true, level: 'warn', verdict: `能用，但太慢：第一眼 ${s(g.ms)} 秒（回话前等不了这么久，会让回想变少），提炼 ${s(e.ms)} 秒${think}`, code: 'SLOW' };
  if (e.ms > SLOW_EXTRACT_MS) return { ok: true, level: 'warn', verdict: `能用，第一眼 ${s(g.ms)} 秒；提炼很慢（${s(e.ms)} 秒），整理新记忆会跟不上${think}`, code: 'SLOW' };
  return { ok: true, level: think ? 'warn' : 'ok', verdict: `能用，第一眼 ${s(g.ms)} 秒，提炼 ${s(e.ms)} 秒${think}` };
}
function testResult(at, pair, r, steps = {}) {
  return { at, pair, ok: !!r.ok, level: r.level, verdict: r.verdict, ...(r.code ? { code: r.code } : {}), steps };
}
