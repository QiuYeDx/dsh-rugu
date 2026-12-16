// 故事线、社区摘要写好之后证据又变了（D185，和印象的 D184 同一个规矩）：纯代码、当场处理，不等夜里，也不等模型。
//   - 用到的内容被隐藏、忘掉：故事线清空、尽快整个重写（一分钟后的后台任务，连着隐藏几条合成一次，一次模型调用）；
//     社区摘要停用，夜里重写。原来要等夜里，那晚模型不可用时故事线还一直留着旧的；
//   - 恢复：停用的社区摘要没被取代就当场换回来；故事线标成要重写，写回去。
// 故事线是从情节写的，情节又复述了同一批消息里的事实：隐藏一条事实时情节本身还看得见（D55），故事线不再讲它——情节照常当素材，
// 让模型别写那一件（D186，不因为一件事丢掉整段经历）。后来有人叮嘱「别外传」的不在这里处理：她照常记得，哪一点别外传由 discretion
// 每次现算（points.js），带着提醒给她自己判断。
import { completeJob, enqueueJob, parseRef } from '../store/index.js';
import { params } from './params.js';
import { DAY, MIN, chunksOf, errCode, metric, newRun, residentDirty, restoring, safeJson, warn } from './util.js';
import { suppressedSet } from './memory.js';
import { storylineBatch } from './storyline.js';

export const JOB_STORYLINE = 'consolidate.storyline';
/** 等一会儿再写：主人多半连着隐藏几条，合成一次。 */
const REWRITE_DELAY_MS = MIN;

/** evidence_json → 记忆引用；NULL（加这一列之前写的）→ null。 */
export function evidenceRefs(row) {
  if (row?.evidence_json == null) return null;
  const v = safeJson(row.evidence_json, []);
  return Array.isArray(v) ? v.filter((r) => parseRef(r) !== null) : [];
}
const idsOf = (refs, kind) => refs.map((r) => parseRef(r)).filter((m) => m?.kind === kind).map((m) => m.id);

/**
 * 这些情节里哪些整段不能当素材：情节自己被隐藏、忘掉、彻底删除了，或者里面有被隐藏的一段原文窗口。
 * @returns {Set<number>}
 */
export function hiddenEpisodes(core, ids) {
  if (!ids.length) return new Set();
  const out = new Set([...suppressedSet(core, ids.map((id) => `e${id}`))].map((r) => parseRef(r).id));
  for (const r of core.store.all(`SELECT DISTINCT p.episode_id AS id FROM percepts p JOIN suppressions x ON x.owner_kind = 'window' AND x.owner_id = p.window_id
      WHERE p.episode_id IN (SELECT value FROM json_each(?))`, JSON.stringify(ids))) out.add(r.id);
  return out;
}

/**
 * 这些情节讲到的、被主人隐藏了的单件事（D186）：情节照常当素材，让模型别写这几件——藏的是一件事，不是那段经历。
 * 她自己推断的事实（规律、洞见）不算：证据是一大片消息，隐藏她的一个猜测不该牵连它们。
 * @returns {{ref: string, text: string, episode: number}[]}
 */
export function hiddenFacts(core, ids) {
  if (!ids.length) return [];
  return core.store.all(`SELECT DISTINCT a.id, a.text, p.episode_id AS ep FROM percepts p
      CROSS JOIN sources s ON s.percept_id = p.id AND s.owner_kind = 'assertion' AND s.mode NOT IN ('inferred','self_generated')
      CROSS JOIN suppressions x ON x.owner_kind = 'assertion' AND x.owner_id = s.owner_id
      CROSS JOIN assertions a ON a.id = s.owner_id
      WHERE p.episode_id IN (SELECT value FROM json_each(?)) ORDER BY a.id`, JSON.stringify(ids)).map((r) => ({ ref: `a${r.id}`, text: r.text, episode: r.ep }));
}

/** 这条故事线是用哪些情节写的。没记下来的旧数据：水位线之前、写它的时候还没被隐藏的都算。 */
function storylineEpisodes(core, row) {
  const refs = evidenceRefs(row);
  const ids = refs ? idsOf(refs, 'episode')
    : core.store.all(`SELECT e.id FROM episodes e WHERE e.setting_key = ? AND e.ep_kind = 'event'
          AND (SELECT MAX(p.id) FROM percepts p WHERE p.episode_id = e.id) <= ?
          AND NOT EXISTS (SELECT 1 FROM suppressions x WHERE x.owner_kind = 'episode' AND x.owner_id = e.id AND x.at <= ?)
        ORDER BY e.t_end DESC, e.id DESC LIMIT 200`, row.setting_key, row.watermark_percept ?? 0, row.updated_at ?? 0).map((e) => e.id);
  return ids;
}

const omittedOf = (row) => { const v = safeJson(row?.omitted_json, []); return new Set(Array.isArray(v) ? v : []); };

/** 用这些情节、避开了 omitted 这几件写成的故事线，里面有没有不能再讲的内容。 */
export function mustRewrite(core, episodeIds, omitted) {
  return hiddenEpisodes(core, episodeIds).size > 0 || hiddenFacts(core, episodeIds).some((f) => !omitted.has(f.ref));
}

/** 故事线里有没有不能再讲的内容。 */
export function storylineTainted(core, row) {
  return !!row?.text && mustRewrite(core, storylineEpisodes(core, row), omittedOf(row));
}

/** 见 index.js 的 topicEvidence()。 */
export function topicEvidenceImpl(core, m) {
  if (m?.kind === 'storyline') {
    const row = core.store.get('SELECT * FROM storylines WHERE id = ?', m.id);
    return row ? storylineEpisodes(core, row).map((id) => `e${id}`) : [];
  }
  const row = m?.kind === 'community' ? core.store.get('SELECT * FROM communities WHERE id = ?', m.id) : null;
  return row ? communityFacts(core, row) : [];
}

/** 这份社区摘要是用哪些事实写的。没记下来的旧数据：成员的、写它的时候看得见的都算。 */
function communityFacts(core, row) {
  const refs = evidenceRefs(row);
  if (refs) return refs;
  return core.store.all(`SELECT DISTINCT a.id FROM assertions a JOIN assertion_entities ae ON ae.assertion_id = a.id
      WHERE ae.role IN ('subject','object') AND ae.entity_id IN (SELECT value FROM json_each(?)) AND a.recorded_at <= ? AND a.recorded_at >= ?
        AND NOT EXISTS (SELECT 1 FROM suppressions x WHERE x.owner_kind = 'assertion' AND x.owner_id = a.id AND x.at <= ?)`,
  row.members_json ?? '[]', row.built_at, row.built_at - params(core).communities.windowDays * DAY, row.built_at).map((a) => `a${a.id}`);
}

/** 社区摘要里有没有不能再讲的内容。 */
export const communityTainted = (core, row) => suppressedSet(core, communityFacts(core, row)).size > 0;

function dropEmbedding(core, kind, id) {
  core.store.afterCommit(() => {
    try { core.mods.worker.dropEmbeddings(core, [{ kind, id }]); } catch (e) { warn(core, 'topics.drop', { error: errCode(e) }); }
  });
}

/** 清空一条故事线：文字置空、版本 + 1、删掉它的嵌入（提交后）。stale：0 没有可写的了，1 / 2 要重写。在调用方的事务里调用。 */
export function clearStoryline(core, row, { watermark = row.watermark_percept, stale = 0, at }) {
  core.store.run("UPDATE storylines SET text = '', evidence_json = '[]', omitted_json = '[]', version = version + 1, watermark_percept = ?, stale = ?, updated_at = ? WHERE id = ?",
    watermark, stale, at, row.id);
  dropEmbedding(core, 'storyline', row.id);
  metric(core, 'storyline.cleared');
}

/** 这些记忆落在哪几段情节里（隐藏的是事实、窗口、消息时，经它们的来源消息找）。 */
function episodesTouched(core, refs) {
  const j = (kind) => JSON.stringify(idsOf(refs, kind));
  return core.store.all(`SELECT e.id, e.setting_key FROM episodes e WHERE e.ep_kind = 'event' AND (e.id IN (SELECT value FROM json_each(?))
      OR e.id IN (SELECT p.episode_id FROM percepts p WHERE p.episode_id IS NOT NULL AND (p.id IN (SELECT value FROM json_each(?))
        OR p.window_id IN (SELECT value FROM json_each(?))
        OR p.id IN (SELECT s.percept_id FROM sources s WHERE s.owner_kind = 'assertion' AND s.owner_id IN (SELECT value FROM json_each(?))))))`,
  j('episode'), j('percept'), j('window'), j('assertion'));
}

/** 停用掉的社区摘要又能用了（恢复了那条事实）：证据都干净、没有别的摘要在讲这些人、里面的事也没过时，就换回来。 */
function bringBack(core, refs, at) {
  let n = 0;
  const rows = core.store.all(`SELECT * FROM communities c WHERE c.is_current = 0 AND c.built_at >= ? AND c.evidence_json IS NOT NULL
      AND EXISTS (SELECT 1 FROM json_each(c.evidence_json) j WHERE j.value IN (SELECT value FROM json_each(?))) ORDER BY c.id DESC`,
  at - params(core).communities.windowDays * DAY, JSON.stringify(refs));
  for (const c of rows) {
    const ev = evidenceRefs(c);
    if (suppressedSet(core, [`c${c.id}`, ...ev]).size) continue;
    if (core.store.get(`SELECT 1 AS x FROM communities k, json_each(k.members_json) m WHERE k.is_current = 1 AND m.value IN (SELECT value FROM json_each(?)) LIMIT 1`, c.members_json)) continue;
    if (core.store.get(`SELECT 1 AS x FROM assertions a WHERE a.id IN (SELECT value FROM json_each(?)) AND a.superseded_by IS NOT NULL LIMIT 1`, JSON.stringify(idsOf(ev, 'assertion')))) continue;
    const ref = { kind: /** @type {const} */ ('community'), id: c.id };
    core.store.run('UPDATE communities SET is_current = 1 WHERE id = ?', c.id);
    core.mods.discretion.inheritNorm(core, ref, ev.map((r) => parseRef(r)), { derivation: 'quote', at });
    core.mods.worker.enqueueEmbed(core, ref, chunksOf([c.label, c.summary].filter(Boolean).join('：'), params(core).chunk), { layer: 'memory', priority: 2 });
    n += 1;
  }
  return n;
}

/** 见 index.js 的 refreshTopics()。 */
export function refreshTopicsImpl(core, opt = {}) {
  const at = Number.isFinite(opt.at) ? opt.at : core.now();
  const refs = Array.isArray(opt.refs) ? opt.refs : null;
  const out = { storylinesCleared: 0, communitiesRetired: 0, restored: 0 };
  if (refs && !refs.length) return out;
  let soon = false;
  // 一份处理不了不连累别的；启动时和夜里还会再查一遍
  const each = (rows, kind, fn) => {
    for (const row of rows) {
      try { core.store.tx(() => fn(row)); } catch (e) { metric(core, 'topics.refreshError'); warn(core, 'topics.refresh', { kind, id: row.id, error: errCode(e) }); }
    }
  };
  core.store.tx(() => {
    const touched = refs ? episodesTouched(core, refs) : null;
    const lines = touched && !touched.length ? [] : core.store.all(`SELECT * FROM storylines ${touched ? 'WHERE setting_key IN (SELECT value FROM json_each(?))' : ''} ORDER BY id`,
      ...(touched ? [JSON.stringify([...new Set(touched.map((e) => e.setting_key))])] : []));
    if (opt.restored && refs) {
      each(lines, 'storyline', (row) => {
        // 还在整体重写会用到的那几段里、现在的故事线没写它：写回去。空着的尽快写，有文字的等夜里
        const last = new Set(core.store.all(`SELECT id FROM episodes WHERE setting_key = ? AND ep_kind = 'event' ORDER BY t_end DESC, id DESC LIMIT ?`,
          row.setting_key, params(core).storyline.rebuildEpisodes).map((e) => e.id));
        const have = new Set(storylineEpisodes(core, row));
        const omitted = omittedOf(row);
        const missing = refs.some((r) => omitted.has(r));   // 写的时候特意避开了它
        const back = touched.filter((e) => e.setting_key === row.setting_key && last.has(e.id) && (missing || !have.has(e.id))).map((e) => e.id);
        if (!back.length || hiddenEpisodes(core, back).size === back.length) return;
        const want = row.text ? 1 : 2;
        core.store.run('UPDATE storylines SET stale = MAX(stale, ?) WHERE id = ?', want, row.id);
        if (want === 2) soon = true;
        out.restored += 1;
      });
      try { out.restored += core.store.tx(() => bringBack(core, refs, at)); } catch (e) { warn(core, 'topics.restore', { error: errCode(e) }); }
      // 已经重写过、没写它的社区摘要：夜里重写
      core.store.run(`UPDATE communities SET stale = 1 WHERE is_current = 1 AND EXISTS (SELECT 1 FROM json_each(communities.members_json) m
          JOIN assertion_entities ae ON ae.entity_id = m.value AND ae.role IN ('subject','object') WHERE ae.assertion_id IN (SELECT value FROM json_each(?)))
        AND NOT EXISTS (SELECT 1 FROM json_each(COALESCE(communities.evidence_json, '[]')) j WHERE j.value IN (SELECT value FROM json_each(?)))`,
      JSON.stringify(idsOf(refs, 'assertion')), JSON.stringify(refs));
      return;
    }
    each(lines.filter((r) => r.text), 'storyline', (row) => {
      if (storylineTainted(core, row)) {
        clearStoryline(core, row, { stale: opt.rewrite === 'night' ? 1 : 2, at });
        out.storylinesCleared += 1;
        if (opt.rewrite !== 'night') soon = true;
      }
    });
    const facts = refs ? idsOf(refs, 'assertion') : null;
    const groups = facts && !facts.length ? [] : core.store.all(`SELECT * FROM communities c WHERE c.is_current = 1 ${facts ? `AND (
        EXISTS (SELECT 1 FROM json_each(c.evidence_json) j WHERE j.value IN (SELECT value FROM json_each(?)))
        OR (c.evidence_json IS NULL AND EXISTS (SELECT 1 FROM json_each(c.members_json) m JOIN assertion_entities ae ON ae.entity_id = m.value
              WHERE ae.assertion_id IN (SELECT value FROM json_each(?)))))` : ''} ORDER BY c.id`, ...(facts ? [JSON.stringify(refs), JSON.stringify(facts)] : []));
    each(groups, 'community', (row) => {
      const ev = communityFacts(core, row);
      if (suppressedSet(core, ev).size) {
        core.store.run('UPDATE communities SET is_current = 0 WHERE id = ?', row.id);
        dropEmbedding(core, 'community', row.id);
        metric(core, 'communities.hidden');
        out.communitiesRetired += 1;
      }
    });
  });
  if (soon) {
    try { scheduleRewrite(core); } catch (e) { warn(core, 'topics.queue', { error: errCode(e) }); }   // 排不上就等夜里（stale 还在）
  }
  return out;
}

/** 排一个重写故事线的任务；已经有一个在等的就合进去。 */
function scheduleRewrite(core, delay = REWRITE_DELAY_MS) {
  if (core.store.get("SELECT 1 AS ok FROM jobs WHERE kind = ? AND status = 'queued' LIMIT 1", JOB_STORYLINE)) return;
  enqueueJob(core.store, { kind: JOB_STORYLINE, use: 'sleep', runAfter: core.now() + delay });
}

/**
 * 后台任务：重写要尽快写的故事线（一次模型调用，最多 storyline.perCall 个场合；多的再排一个）。
 * 模型失败就抛出去，由队列按 1 / 4 / 16 分钟重试；没有模型、预算不够不重试，留给夜里。
 */
export async function runStorylineJob(core, job, opt = {}) {
  if (core.state.consolidate?.running || restoring(core)) {
    completeJob(core.store, job.id, () => enqueueJob(core.store, { kind: JOB_STORYLINE, use: 'sleep', runAfter: core.now() + 10 * MIN }));
    return { skipped: 'busy' };
  }
  const due = () => core.store.all('SELECT id, setting_key, version FROM storylines WHERE stale = 2 ORDER BY updated_at, id');
  const todo = due().slice(0, Math.max(1, params(core).storyline.perCall));
  if (!todo.length) { completeJob(core.store, job.id, () => 0); return { updated: [] }; }
  const r = await storylineBatch(core, todo.map((s) => s.setting_key), { run: newRun(1), signal: opt.signal, at: core.now(), learnRules: false });
  if (r.updated.length) residentDirty(core);
  if (r.skipped === 'llm-failed' || r.skipped === 'aborted') throw Object.assign(new Error(r.skipped), { code: r.skipped });
  completeJob(core.store, job.id, () => {
    // 轮到了却没写成的（没有模型、预算不够、模型没写）：留给夜里，不一分钟一次地反复调模型；写的中间又变了的接着来
    for (const s of todo) core.store.run('UPDATE storylines SET stale = 1 WHERE id = ? AND stale = 2 AND version = ?', s.id, s.version);
    if (due().length) scheduleRewrite(core);
  });
  return r;
}
