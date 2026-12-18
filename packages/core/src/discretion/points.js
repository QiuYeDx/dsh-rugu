// 一段记忆里，有人叮嘱过别外传的是哪几点（D186）。
// 人记得整段经历，只守住其中那一点：一段经历、一段聊天、故事线、印象不因为里面有一点要保密就整段想不起来，也不整段标成「别外传」，
// 而是带着「其中『……』他叮嘱过」进来，说不说由她判断。
//   - 哪件事被叮嘱是大模型认出来的（提炼的 norm、norm_update，第一眼的 limit / applies），记在那条事实、那句话自己的规范上；这里只是
//     每次现算：从这段记忆是用哪些来的，找到其中带着叮嘱的。所以事后才叮嘱的自动带上，解除了的自动没有，不用把限制一层层往上抄。
//   - 只读、同步、零 LLM；一次判定里用 memo 缓存。
import { parseRef, refOf } from '../store/index.js';
import { clip, soft } from './util.js';
import { loadFacts, loadGuardActors, loadPointPercepts, memoryFacts, selfId } from './facts.js';
import { GUARD_READS, loadPointNorms, mayHaveOwnStrict, normOf, explicitLimit, plainQuote } from './norms.js';
import { glancesOf } from './glance.js';
import { loadKnowledge } from './knowledge.js';

/** 一段记忆最多看几条来源消息、最多列几点。 */
const PERCEPTS_MAX = 400;
const POINTS_MAX = 20;

// 批读和单条核对共用这一段条件。每段内部按重要程度和 id 排，不能把不同段的名额混在一起。
const POINT_JOIN = `CROSS JOIN flow_norms n ON n.owner_kind = 'assertion' AND n.owner_id = x.id AND (n.restriction <> 'none' OR n.allow_json IS NOT NULL OR n.deny_json IS NOT NULL
          OR EXISTS (SELECT 1 FROM setting_rules sr WHERE sr.setting_key = n.setting_rule_ref AND sr.status = 'active' AND json_extract(sr.rule_json, '$.restriction') = 'strict'))
      CROSS JOIN assertions a ON a.id = x.id`;

// 经历的成员取直接归属和来源的并集。每段独立去重、倒序、截断，和单条查询共用一套条件。
const episodeMembers = (ids) => `SELECT id FROM percepts WHERE episode_id IN (${ids})
    UNION SELECT percept_id AS id FROM sources WHERE owner_kind = 'episode' AND owner_id IN (${ids}) AND +percept_id IS NOT NULL
    ORDER BY id DESC LIMIT ?`;

// 只有这三类成员可能命中 findPoints。事实暂不判断限制，后面仍会核对场合规矩、时点和全部来源。
// 和迁移 026 的部分索引条件一致。INDEXED BY 避免 SQLite 改走宽表主键逐条取正文。
const MEMBER_INPUTS = [
  ['percept_id', "glances INDEXED BY guard_glances WHERE state = 'done' AND quote_ok <> 0 AND limit_kind IN ('soft','strict')"],
  ['owner_id', "flow_norms INDEXED BY guard_limits WHERE owner_kind = 'percept' AND (restriction <> 'none' OR allow_json IS NOT NULL OR deny_json IS NOT NULL)"],
  ['percept_id', "sources INDEXED BY guard_fact WHERE owner_kind = 'assertion' AND +percept_id IS NOT NULL AND mode NOT IN ('inferred','self_generated')"],
];
const memberCandidates = MEMBER_INPUTS.map(([key, src]) => `SELECT ${key} AS pid FROM ${src}`).join(' UNION ALL ');
const memberTest = MEMBER_INPUTS.map(([key, src]) => `EXISTS (SELECT 1 FROM ${src} AND ${key} = member)`).join(' OR ');
const episodeSummary = `SELECT e.id,
    (e.header <> '' OR e.narrative <> '' OR e.title <> '') AS has_text,
    (n.owner_id IS NOT NULL AND (n.restriction IS NOT 'none' OR n.allow_json IS NOT NULL OR n.deny_json IS NOT NULL)) AS restricted`;
const episodeTable = `FROM episodes e LEFT JOIN flow_norms n ON n.owner_kind = 'episode' AND n.owner_id = e.id`;

// 反查只展开命中的经历。第 400 个编号取自未筛选的完整并集，不能把原本排在界外的叮嘱补进来。
// 一元 + 让 SQLite 先按原话编号查覆盖索引，再用本批经历集合过滤，避免两组编号做笛卡尔积。
const reverseMembers = `WITH wanted AS (SELECT value FROM json_each(?)),
    candidates AS MATERIALIZED (SELECT DISTINCT pid FROM (${memberCandidates})),
    hits AS MATERIALIZED (
      SELECT p.episode_id AS ep, c.pid FROM candidates c CROSS JOIN percepts p INDEXED BY guard_direct
        ON p.id = c.pid AND +p.episode_id IS NOT NULL AND +p.episode_id IN wanted
      UNION
      SELECT s.owner_id, c.pid FROM candidates c CROSS JOIN sources s INDEXED BY guard_reverse
        ON s.percept_id = c.pid AND s.owner_kind = 'episode' AND +s.percept_id IS NOT NULL AND +s.owner_id IN wanted
    ), bounds AS MATERIALIZED (
      SELECT e.id, (SELECT id FROM (${episodeMembers('e.id')}) LIMIT 1 OFFSET ?) AS cutoff
      FROM (SELECT DISTINCT ep AS id FROM hits) e
    ), selected AS (
      SELECT h.ep, json_group_array(h.pid ORDER BY h.pid DESC) AS members FROM hits h JOIN bounds b ON b.id = h.ep
      WHERE b.cutoff IS NULL OR h.pid >= b.cutoff GROUP BY h.ep
    )
    ${episodeSummary}, s.members ${episodeTable} LEFT JOIN selected s ON s.ep = e.id WHERE e.id IN wanted`;

function episodeSummaries(db, episodes) {
  const arg = JSON.stringify(episodes);
  const indexed = db.migration?.to >= 26;
  // 小批次或全库候选很多时，逐段走索引更省。探测有界，阈值只选读法，不截断结果。
  if (indexed && episodes.length >= 128 &&
      !db.get(`SELECT 1 FROM (${memberCandidates}) LIMIT 1 OFFSET ?`, episodes.length * 32)) {
    return db.all(reverseMembers, arg, PERCEPTS_MAX, PERCEPTS_MAX - 1);
  }
  // 旧版只读库没有这些索引，仍按段返回所有成员。
  const filter = indexed ? `WHERE ${memberTest}` : '';
  return db.all(`${episodeSummary}, (SELECT json_group_array(member) FROM
      (SELECT id AS member FROM (${episodeMembers('e.id')})) ${filter}) AS members
      ${episodeTable} WHERE e.id IN (SELECT value FROM json_each(?))`, PERCEPTS_MAX, arg);
}

// 只给外发守护用。摘要不能放进 memoryFacts，后面核对原话、受众或撤回时间时仍要有完整的来源。
export function prepareGuardScan(core, refs, memo) {
  const skip = new Set(), pointsOnly = new Set();
  const assertions = [], episodes = [];
  for (const m of refs) {
    if (m.kind === 'assertion') assertions.push(m.id);
    if (m.kind === 'episode') episodes.push(m.id);
  }
  // 普通事实没有段内成员，也不走原话转述。推断、名单、限制（含异常值）仍交给原来的判断。
  if (assertions.length) {
    const rows = core.store.all(`SELECT a.id FROM assertions a
        LEFT JOIN flow_norms n ON n.owner_kind = 'assertion' AND n.owner_id = a.id
        WHERE a.id IN (SELECT value FROM json_each(?)) AND a.certainty IS NOT 'inferred'
        AND (n.owner_id IS NULL OR (n.restriction = 'none' AND n.allow_json IS NULL AND n.deny_json IS NULL))`, JSON.stringify(assertions));
    for (const r of rows) skip.add(refOf('assertion', r.id));
  }
  const restricted = [];
  const members = new Map();
  if (episodes.length) {
    for (const r of episodeSummaries(core.store, episodes)) {
      const key = refOf('episode', r.id);
      if (!r.has_text) { skip.add(key); continue; }
      members.set(r.id, JSON.parse(r.members ?? '[]'));
      pointsOnly.add(key);
      if (r.restricted) restricted.push(r.id);
    }
  }
  const scan = { skip, pointsOnly, members, plainWindows: new Set(), nonRelay: new Set() };
  prepareGuardBatch(core, refs.filter((m) => !skip.has(refOf(m.kind, m.id))), memo, scan);
  // 段内有叮嘱时守那几点。只有还要核对整段自身限制时，才展开原文、完整来源与知情依据。
  const whole = restricted.filter((id) => !limitedPoints(core, { kind: 'episode', id }, memo).length);
  if (whole.length) {
    loadFacts(core, 'episode', whole, memo);
    loadPointNorms(core, whole, memo, 'episode');
    loadKnowledge(core, 'episode', whole, memo);
    loadSourceStates(core, [], whole, memo);
    for (const id of whole) pointsOnly.delete(refOf('episode', id));
  }
  return scan;
}

// 外发守护的一小批候选。只预取原始行，限制、听众、例外、去重和截断仍在原来的遍历中判断。
export function prepareGuardBatch(core, refs, memo, scan) {
  const guard = memo.get(GUARD_READS);
  const groups = new Map();
  const load = (kind, ids) => {
    loadFacts(core, kind, ids, memo, kind === 'window' ? scan?.nonRelay : undefined);
    loadPointNorms(core, ids, memo, kind);
  };
  for (const m of refs) {
    if (m.kind === 'episode' && scan?.members.has(m.id)) continue;
    if (!['assertion', 'episode', 'window', 'percept', 'entity', 'impression'].includes(m.kind)) continue;
    if (!groups.has(m.kind)) groups.set(m.kind, []);
    groups.get(m.kind).push(m.id);
  }
  for (const [kind, ids] of groups) load(kind, ids);

  // 经历的成员是 episode_id 与来源的并集。每段分别去重、倒序，沿用单段的上限。
  const episodes = groups.get('episode');
  if (episodes) {
    const sets = new Map(episodes.map((id) => [id, new Set(memoryFacts(core, { kind: 'episode', id }, memo).perceptIds)]));
    for (const r of core.store.all('SELECT episode_id, id FROM percepts WHERE episode_id IN (SELECT value FROM json_each(?))', JSON.stringify(episodes))) {
      sets.get(r.episode_id).add(r.id);
    }
    for (const [id, set] of sets) memo.set(`pointSources:episode:${id}`, { percepts: [...set].sort((a, b) => b - a).slice(0, PERCEPTS_MAX), facts: [] });
  }

  const parts = [];
  const rawIds = new Set(groups.get('percept') ?? []);
  const actors = [];
  const own = (kind) => (groups.get(kind) ?? []).filter((id) => {
    const r = guard.norms.get(refOf(kind, id));
    return r && (r.restriction !== 'none' || r.allow_json != null || r.deny_json != null);
  });
  const ownEpisodes = own('episode');
  loadKnowledge(core, 'episode', ownEpisodes, memo);
  const ownAssertions = own('assertion');
  const toCheck = new Set(ownAssertions);
  for (const m of refs) {
    if (!isWhole(core, m, memo)) continue;
    // 局部候选不写入 sourcesOf 的完整来源缓存。空集也是一次成功的检查。
    const projected = m.kind === 'episode' && scan?.members.get(m.id);
    const { percepts, facts } = projected ? { percepts: projected, facts: [] } : sourcesOf(core, m, memo);
    const key = refOf(m.kind, m.id);
    if (percepts.length || facts.length) parts.push({ key, percepts, facts, rows: [] });
    else if (projected) guard.points.set(key, { rows: [], ids: [] });
  }
  if (parts.length) {
    const indexed = core.store.migration?.to >= 26;
    const rows = core.store.all(`SELECT DISTINCT x.part, a.id, a.imp FROM (
        SELECT j.key AS part, s.owner_id AS id FROM json_each(?) j CROSS JOIN json_each(j.value) v
        CROSS JOIN sources s ${indexed ? 'INDEXED BY guard_fact' : ''} ON s.percept_id = v.value AND +s.percept_id IS NOT NULL AND s.owner_kind = 'assertion' AND s.mode NOT IN ('inferred','self_generated')
        UNION ALL SELECT j.key AS part, v.value AS id FROM json_each(?) j CROSS JOIN json_each(j.value) v
      ) x ${POINT_JOIN} ORDER BY x.part, a.imp DESC, a.id DESC`,
    JSON.stringify(parts.map((x) => x.percepts)), JSON.stringify(parts.map((x) => x.facts)));
    for (const r of rows) {
      parts[r.part].rows.push(r);
      toCheck.add(r.id);
    }
    load('assertion', [...toCheck]);
    const ids = [...new Set(parts.flatMap((x) => x.percepts))];
    // 只筛「段里哪句原话有自己的叮嘱」。ownLimit 对感知只可能来自第一眼、限制或名单。
    // 仅由场合规矩变严的原话在 ownLimit 里本来就被 strictPlace 排除。
    // 事实那一路已在上面查过。窗口的成员限制和 G2 转述分别核对。
    const arg = JSON.stringify(ids);
    const possible = new Set(core.store.all(`SELECT g.percept_id AS id FROM json_each(?) j CROSS JOIN glances g ${indexed ? 'INDEXED BY guard_glances' : ''} ON g.percept_id = j.value
        WHERE g.state = 'done' AND g.quote_ok <> 0 AND g.limit_kind IN ('soft','strict')
        UNION ALL SELECT n.owner_id AS id FROM json_each(?) j CROSS JOIN flow_norms n ON n.owner_kind = 'percept' AND n.owner_id = j.value
        WHERE n.restriction <> 'none' OR n.allow_json IS NOT NULL OR n.deny_json IS NOT NULL`,
      arg, arg).map((r) => r.id));
    const need = new Set(possible);
    const ownWindows = new Set(own('window'));
    for (const id of groups.get('window') ?? []) {
      const window = memoryFacts(core, { kind: 'window', id }, memo);
      const pids = window.perceptIds;
      // 即使不用读正文，判断叮嘱是否只回答了本人时仍可用到这些身份。
      for (const speaker of window.speakers) actors.push(speaker);
      // 只在所有成员都已筛过、窗口和成员均无自身限制时省去整窗规范合并。
      // 仍保留上面的段内事实，原文转述也仍按原来的顺序与上限遍历。
      const plain = scan && !ownWindows.has(id) && pids.length <= PERCEPTS_MAX && !pids.some((pid) => possible.has(pid));
      if (plain) scan.plainWindows.add(id);
      for (const pid of pids) {
        if (plain && scan.nonRelay.has(pid)) continue;
        need.add(pid);
        rawIds.add(pid);
      }
    }
    load('percept', [...need]);
    const missing = [...possible].filter((id) => !guard.glances.has(id));
    const gs = glancesOf(core, missing, { strict: true });
    for (const id of missing) guard.glances.set(id, gs.get(id) ?? null);
    for (const part of parts) guard.points.set(part.key, { rows: part.rows, ids: part.percepts.filter((id) => possible.has(id)) });
  }
  for (const id of rawIds) {
    const p = memoryFacts(core, { kind: 'percept', id }, memo).percept;
    if (p && !p.actor_self && p.actor_entity_id != null) actors.push(p.actor_entity_id);
  }
  loadGuardActors(core, actors, memo);
  loadSourceStates(core, toCheck, ownEpisodes, memo);
  loadKnowledge(core, 'assertion', [...toCheck], memo);
}

// 同一条来源可能出现在多段记忆中，已核过的状态不重复读。
function loadSourceStates(core, assertions, episodes, memo) {
  const guard = memo.get(GUARD_READS);
  const src = new Set();
  // 只有要合并派生规范的条目才预取来源评估状态。其余需要时仍由 hasUnassessedSource 查库。
  for (const id of assertions) {
    for (const pid of memoryFacts(core, { kind: 'assertion', id }, memo).perceptIds.slice(0, 500)) src.add(pid);
  }
  for (const id of episodes) {
    for (const pid of memoryFacts(core, { kind: 'episode', id }, memo).perceptIds.slice(0, 500)) src.add(pid);
  }
  const missing = [...src].filter((id) => !guard.assessed.has(id));
  if (missing.length) {
    const pending = core.store.all("SELECT id FROM percepts WHERE norm_state = 'unassessed' AND id IN (SELECT value FROM json_each(?))", JSON.stringify(missing));
    for (const id of missing) guard.assessed.set(id, true);
    for (const r of pending) guard.assessed.set(r.id, false);
  }
}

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
  if (!mayHaveOwnStrict(core, m, memo)) return null;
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
    for (const r of core.store.all(episodeMembers('SELECT value FROM json_each(?)'), j, j, PERCEPTS_MAX)) percepts.add(r.id);
  };
  const addRefs = (refs) => {
    const ms = refs.map((r) => parseRef(r)).filter(Boolean);
    for (const x of ms) if (x.kind === 'assertion') facts.add(x.id); else if (x.kind === 'percept') percepts.add(x.id);
    const eps = ms.filter((x) => x.kind === 'episode').map((x) => x.id);
    if (eps.length) addEpisodes(eps);
  };
  if (m.kind === 'episode') addEpisodes([m.id]);
  else if (m.kind === 'impression') {
    const ev = memo?.get(`evidence:impression:${m.id}`) ?? core.store.get('SELECT evidence_ids_json AS ev FROM entity_impressions WHERE id = ?', m.id)?.ev;
    addRefs(soft(core, 'points.evidence', () => JSON.parse(ev ?? '[]'), []));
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
  const batchPoints = memo.get(GUARD_READS)?.points.get(refOf(m.kind, m.id));
  if (batchPoints && !batchPoints.rows.length && !batchPoints.ids.length) return [];
  const { percepts, facts } = batchPoints ? { percepts: batchPoints.ids, facts: [] } : sourcesOf(core, m, memo);
  if (!batchPoints && !percepts.length && !facts.length) return [];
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
  const rows = batchPoints?.rows ?? core.store.all(`SELECT DISTINCT a.id, a.text FROM (
        SELECT s.owner_id AS id FROM json_each(?) v CROSS JOIN sources s ON s.percept_id = v.value AND s.owner_kind = 'assertion' AND s.mode NOT IN ('inferred','self_generated')
        UNION SELECT value AS id FROM json_each(?)) x
      ${POINT_JOIN} ORDER BY a.imp DESC, a.id DESC`, JSON.stringify(percepts), JSON.stringify(facts));
  for (const r of rows) {
    const x = { kind: /** @type {const} */ ('assertion'), id: r.id };
    const lim = ownLimit(core, x, null, memo) ?? placeLimit(core, x, memo);
    if (!lim) continue;
    const f = memoryFacts(core, x, memo);
    add(x, batchPoints ? f.text : r.text, lim, normOf(core, x, memo));
    for (const pid of f.perceptIds) said.add(pid);
  }
  const candidates = batchPoints?.ids ?? percepts;
  if (!candidates.length) return out;
  // 批量预读出错时仍沿用原来的逐条核对，不让预读故障跳过一段里的叮嘱。
  const batch = guard ? soft(core, 'points.percepts', () => loadPointPercepts(core, candidates, memo), null) : null;
  const ps = batch ?? core.store.all(`SELECT p.id, p.text, p.actor_entity_id FROM json_each(?) v CROSS JOIN percepts p ON p.id = v.value
      WHERE p.actor_self = 0 AND p.text IS NOT NULL ORDER BY p.id`, JSON.stringify(percepts));
  const remaining = ps.filter((p) => !said.has(p.id) && p.actor_entity_id !== me);
  if (!remaining.length) return out;
  const ids = remaining.map((p) => p.id);
  if (guard) soft(core, 'points.norms', () => loadPointNorms(core, ids, memo), null);
  const glances = guard && ids.every((id) => guard.glances.has(id)) ? guard.glances : glancesOf(core, ids);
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
