// 一段记忆里，有人叮嘱过别外传的是哪几点（D186）。
// 人记得整段经历，只守住其中那一点：一段经历、一段聊天、故事线、印象不因为里面有一点要保密就整段想不起来，也不整段标成「别外传」，
// 而是带着「其中『……』他叮嘱过」进来，说不说由她判断。
//   - 哪件事被叮嘱是大模型认出来的（提炼的 norm、norm_update，第一眼的 limit / applies），记在那条事实、那句话自己的规范上；这里只是
//     每次现算：从这段记忆是用哪些来的，找到其中带着叮嘱的。所以事后才叮嘱的自动带上，解除了的自动没有，不用把限制一层层往上抄。
//   - 只读、同步、零 LLM；一次判定里用 memo 缓存。
import { parseRef, refOf } from '../store/index.js';
import { clip, soft } from './util.js';
import { loadPointPercepts, memoryFacts, selfId } from './facts.js';
import { GUARD_READS, loadPointNorms, normOf, explicitLimit, plainQuote } from './norms.js';
import { glancesOf } from './glance.js';

/** 一段记忆最多看几条来源消息、最多列几点。 */
const PERCEPTS_MAX = 400;
const POINTS_MAX = 20;

/** 单独的一件事、一句话（它自己就是那一点）；其余的是「一段」。她从一片消息里归纳出来的（推断）也算一段。 */
export function isWhole(core, m, memo) {
  if (m.kind === 'percept' || m.kind === 'entity' || m.kind === 'link') return false;
  return m.kind !== 'assertion' || !!memoryFacts(core, m, memo)?.derivedSelf;
}

/** 严格到底是那个场合的规矩定的：那里说的每一件都是，不是其中一点。 */
export const strictPlace = (norm) => (norm?.settingRules ?? []).some((r) => r.restriction === 'strict');

/**
 * 这一条自己的叮嘱：核对过原话的（explicitLimit）；没有核对上原话、但记成了严格的，也提醒她别外传（不带原话）。
 * 没有原话的 soft（提炼、撤回留下的）照旧不算（D113）。
 */
export function ownLimit(core, m, g, memo) {
  const lim = explicitLimit(core, m, g, memo);
  if (lim) return lim;
  const n = normOf(core, m, memo);
  if (n.restriction !== 'strict' || strictPlace(n)) return null;
  return { kind: 'strict', quote: null, by: n.restrictedBy ?? null, deny: n.deny ?? [], source: 'norm' };
}

/** 从有严格的「不外传」规矩的场合听来的一件事（写进了别处看得到的印象、社区摘要里）。 */
function placeLimit(core, m, memo) {
  const rule = normOf(core, m, memo).settingRules?.filter((r) => r.restriction === 'strict').at(-1);
  return rule ? { kind: /** @type {const} */ ('strict'), quote: null, by: null, deny: [], place: rule.text || '别外传' } : null;
}

/** 这段记忆是用哪些消息、哪些事实来的。 */
export function sourcesOf(core, m, memo) {
  const key = `pointSources:${m.kind}:${m.id}`;
  if (memo?.has(key)) return memo.get(key);
  const percepts = new Set();
  const facts = new Set();
  const addEpisodes = (ids) => {
    const j = JSON.stringify(ids);
    for (const r of core.store.all(`SELECT id FROM percepts WHERE episode_id IN (SELECT value FROM json_each(?))
        UNION SELECT percept_id AS id FROM sources WHERE owner_kind = 'episode' AND owner_id IN (SELECT value FROM json_each(?)) AND percept_id IS NOT NULL
        ORDER BY id DESC LIMIT ?`, j, j, PERCEPTS_MAX)) percepts.add(r.id);
  };
  const addRefs = (refs) => {
    const ms = refs.map((r) => parseRef(r)).filter(Boolean);
    for (const x of ms) if (x.kind === 'assertion') facts.add(x.id); else if (x.kind === 'percept') percepts.add(x.id);
    const eps = ms.filter((x) => x.kind === 'episode').map((x) => x.id);
    if (eps.length) addEpisodes(eps);
  };
  if (m.kind === 'episode') addEpisodes([m.id]);
  else if (m.kind === 'impression') {
    const row = core.store.get('SELECT evidence_ids_json AS ev FROM entity_impressions WHERE id = ?', m.id);
    addRefs(soft(core, 'points.evidence', () => JSON.parse(row?.ev ?? '[]'), []));
  } else if (m.kind === 'storyline' || m.kind === 'community') {
    addRefs(soft(core, 'consolidate.topicEvidence', () => core.mods.consolidate.topicEvidence(core, m), []) ?? []);
  } else for (const id of (memoryFacts(core, m, memo).perceptIds ?? []).slice(0, PERCEPTS_MAX)) percepts.add(id);
  const out = { percepts: [...percepts], facts: [...facts] };
  memo?.set(key, out);
  return out;
}

/**
 * 这段记忆里有人叮嘱过别外传的那几点。单独的一件事、一句话返回 []（它自己的叮嘱看 ownLimit）。
 * 事实优先；没有提炼成事实的才用原话；原话整句就是那句叮嘱（「这事别外传」）的不算一点。
 * hidden：这一点被主人隐藏了（提醒里不写它是什么，只说有件事；别的情形见 gate.openLabel，D187）；
 * place：不是谁叮嘱的，是来源场合的规矩（「内部事务别外传」）。
 * @returns {{m: {kind: 'assertion'|'percept', id: number}, ref: string, text: string, kind: 'soft'|'strict', quote: string|null, by: number|null, deny: number[], allow: number[]|null, hidden?: boolean, place?: string}[]}
 */
export function limitedPoints(core, m, memo = new Map()) {
  const key = `points:${m.kind}:${m.id}`;
  if (memo.has(key)) return memo.get(key);
  let out = [];
  try { out = isWhole(core, m, memo) ? findPoints(core, m, memo) : []; } catch (e) { soft(core, 'points', () => { throw e; }, null); }
  memo.set(key, out);
  return out;
}

function findPoints(core, m, memo) {
  const { percepts, facts } = sourcesOf(core, m, memo);
  if (!percepts.length && !facts.length) return [];
  const j = JSON.stringify(percepts);
  const me = selfId(core, memo);
  const out = [];
  const said = new Set();   // 已经由事实代表的原话
  const texts = new Set();
  const guard = memo.get(GUARD_READS);
  let hidden = guard?.hidden;
  if (!hidden) {
    hidden = new Set(core.store.all(`SELECT owner_kind || ':' || owner_id AS k FROM suppressions WHERE owner_kind IN ('assertion','percept')`).map((r) => r.k));
    if (guard) guard.hidden = hidden;
  }
  const add = (x, text, lim, n) => {
    const t = plainQuote(text);
    if (!t || texts.has(t) || out.length >= POINTS_MAX) return;
    texts.add(t);
    out.push({ m: x, ref: refOf(x.kind, x.id), text: String(text), kind: lim.kind, quote: lim.quote ?? null, by: lim.by ?? null, deny: lim.deny ?? n.deny ?? [], allow: n.allow ?? null,
      ...(lim.place ? { place: lim.place } : {}), ...(hidden.has(`${x.kind}:${x.id}`) ? { hidden: true } : {}) });
  };
  // CROSS JOIN：固定从这些消息往外找（SQLite 自己会选成先扫全部规范）
  const rows = core.store.all(`SELECT DISTINCT a.id, a.text FROM (
        SELECT s.owner_id AS id FROM json_each(?) v CROSS JOIN sources s ON s.percept_id = v.value AND s.owner_kind = 'assertion' AND s.mode NOT IN ('inferred','self_generated')
        UNION SELECT value AS id FROM json_each(?)) x
      CROSS JOIN flow_norms n ON n.owner_kind = 'assertion' AND n.owner_id = x.id AND (n.restriction <> 'none' OR n.allow_json IS NOT NULL OR n.deny_json IS NOT NULL
          OR EXISTS (SELECT 1 FROM setting_rules sr WHERE sr.setting_key = n.setting_rule_ref AND sr.status = 'active' AND json_extract(sr.rule_json, '$.restriction') = 'strict'))
      CROSS JOIN assertions a ON a.id = x.id ORDER BY a.imp DESC, a.id DESC`, j, JSON.stringify(facts));
  for (const r of rows) {
    const x = { kind: /** @type {const} */ ('assertion'), id: r.id };
    const lim = ownLimit(core, x, null, memo) ?? placeLimit(core, x, memo);
    if (!lim) continue;
    add(x, r.text, lim, normOf(core, x, memo));
    for (const s of core.store.all("SELECT percept_id AS id FROM sources WHERE owner_kind = 'assertion' AND owner_id = ? AND percept_id IS NOT NULL", r.id)) said.add(s.id);
  }
  if (!percepts.length) return out;
  // 批量预读出错时仍沿用原来的逐条核对，不让预读故障跳过一段里的叮嘱。
  const batch = guard ? soft(core, 'points.percepts', () => loadPointPercepts(core, percepts, memo), null) : null;
  const ps = batch ?? core.store.all(`SELECT p.id, p.text, p.actor_entity_id FROM json_each(?) v CROSS JOIN percepts p ON p.id = v.value
      WHERE p.actor_self = 0 AND p.text IS NOT NULL ORDER BY p.id`, j);
  const remaining = ps.filter((p) => !said.has(p.id) && p.actor_entity_id !== me);
  if (!remaining.length) return out;
  const ids = remaining.map((p) => p.id);
  if (guard) soft(core, 'points.norms', () => loadPointNorms(core, ids, memo), null);
  const glances = glancesOf(core, ids);
  for (const p of remaining) {
    const x = { kind: /** @type {const} */ ('percept'), id: p.id };
    const lim = ownLimit(core, x, glances.get(p.id) ?? null, memo);
    if (!lim) continue;
    if (lim.quote && plainQuote(p.text).length - plainQuote(lim.quote).length < 4) continue;
    add(x, clip(p.text, 120), lim, normOf(core, x, memo));
  }
  return out;
}

// 比对时不算数的字：代词、虚词、到处都有的字
const COMMON = /[他她它我你您们的了在是和有说这那就也都还很不一个去来要会没过着到给把被跟吗呢吧啊呀]/gu;
const pairsOf = (s) => {
  const out = new Set();
  for (const run of plainQuote(s).replace(COMMON, ' ').split(' ')) {
    const cs = [...run];
    for (let i = 0; i + 1 < cs.length; i++) out.add(cs[i] + cs[i + 1]);
  }
  return out;
};

/**
 * 这段记忆的文字里有没有讲到那一点（D187）。只看字面，宁可多算：有一对挨着的字一样就算讲到了；那一点短得凑不出一对的也算。
 * 换了说法、认不出来的算没讲到——提醒里照样说「有件事」，只是不写是什么。
 */
export function mentions(body, point) {
  const want = pairsOf(point);
  if (!want.size) return true;
  const have = pairsOf(body);
  for (const x of want) if (have.has(x)) return true;
  return false;
}
