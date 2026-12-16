// 主人在管理页上直接改记忆（D191）：改一条事实、说「这条没错」、换回以前的说法、直接告诉她一件事。
//   - 和聊天里说的（tools.js 的 fix / note）结果一样：改 = 写新的一版、旧的留着（修改写历史），确定程度是「确认过的」。
//     不一样的只有来源：没有原话，写成 percept_id 为空、说话人是主人、extract_ver = OWNER_PAGE 的一条来源。
//     它算独立的证据：原来那句原话以后被删，主人在页面上确认过、写过的这条不跟着删（derivedFrom 和 admin/derive.js 认这个记号）。
//   - 只改事实（含经验）。经历、打算是从当时的原话来的，这里不改；能隐藏、忘掉、删。
//   - 已经被取代的旧版本不能改（'changed-since'）：让主人去改现在这一版。被隐藏的那条，改完的新版本照样隐藏着。
//   - 「谁知道」不因为主人在页面上写了什么而变宽：新的一版继承旧版本的规范；新写的一件事按「只有主人和她知道」。
// 调用方（api.js）保证是主人、库能写。日志只记数字和错误类型，不记内容。
import { parseRef } from '../store/refs.js';
import { bumpMetric } from '../store/kv.js';
import { param, clip, rstr } from './util.js';
import { writeAssertion, addSource, applyCorrection, noteConfirmed, assertionRow, assertionSubjects, selfIdOf, OWNER_PAGE } from './write.js';
import { reconcileSync } from './reconcile.js';
import { LESSON_KIND, confirmLesson, correctedLessonValue } from './lessons.js';

const fail = (reason) => ({ ok: false, reason });
const ownerId = (core) => core.mods.entities.principals(core)[0] ?? null;

/** 来源：主人在管理页上写的（没有原话）。 */
function pageSource(owner, subjects, at) {
  return { perceptId: null, snapshotId: null, perceivedIn: null, speaker: owner, asserter: owner, mode: 'told_to_her',
    hop: owner != null && subjects.includes(owner) ? 0 : 1, quote: null, confidence: 0.95, at, extractVer: OWNER_PAGE };
}
/** 这条引用是不是一条现在还算数的事实；不是就说为什么。 */
function target(core, ref) {
  const m = parseRef(ref);
  if (!m || m.kind !== 'assertion') return fail('not-a-fact');
  const row = assertionRow(core, m.id);
  if (!row) return fail('not-found');
  if (row.superseded_by != null) return fail('changed-since');
  return { ok: true, id: m.id, row };
}
/** 旧版本是隐藏着的，新的一版照样隐藏；是忘掉的不让改（先恢复）。 */
const stateOf = (core, id) => core.store.get("SELECT state FROM suppressions WHERE owner_kind = 'assertion' AND owner_id = ?", id)?.state ?? null;

/** 对一个人的印象用到了这条旧说法的，一两分钟内重写（D184 的那条路；没用到的不动、不花钱）。 */
function rewriteImpressions(core, oldRef) {
  const ids = core.store.all(`SELECT DISTINCT i.entity_id AS id FROM entity_impressions i WHERE i.is_current = 1
      AND EXISTS (SELECT 1 FROM json_each(i.evidence_ids_json) j WHERE j.value = ?)`, oldRef).map((r) => r.id);
  if (!ids.length) return;
  try { core.mods.consolidate.queueImpressions(core, ids, { soon: true }); } catch (e) { core.log.warn('encode.owner.impressions', { error: e?.code ?? e?.name ?? 'Error' }); }
}

/** 换成新的一版以后：隐藏照旧、印象跟着重写。 */
function settle(core, oldId, newId, state, at) {
  const nref = rstr('assertion', newId);
  if (state === 'hidden') core.mods.admin.suppress(core, nref, { state: 'hidden', by: 'owner', reason: 'owner-edit', at });
  rewriteImpressions(core, rstr('assertion', oldId));
  return nref;
}

/** 实现 encode.ownerRevise。 */
export function ownerRevise(core, ref, text, { at = core.now() } = {}) {
  const t = target(core, ref);
  if (!t.ok) return t;
  const next = String(text ?? '').trim();
  if (!next) return fail('empty');
  if ([...next].length > core.config.get().extract.factTextMax) return fail('too-long');
  if (next === String(t.row.text ?? '').trim()) return fail('same');
  const state = stateOf(core, t.id);
  if (state === 'forgotten') return fail('forgotten');
  return core.store.tx(() => {
    const subjects = assertionSubjects(core, t.id);
    const nid = applyCorrection(core, t.id, {
      op: 'owner', text: next, value: t.row.kind_hint === LESSON_KIND ? correctedLessonValue(t.row) : null, source: pageSource(ownerId(core), subjects, at),
    }, { at });
    if (nid == null) return fail('changed-since');
    const nref = settle(core, t.id, nid, state, at);
    bumpMetric(core.store, 'encode.owner.revise');
    return { ok: true, ref: nref, was: rstr('assertion', t.id) };
  });
}

/** 实现 encode.ownerConfirm。 */
export function ownerConfirm(core, ref, { at = core.now() } = {}) {
  const t = target(core, ref);
  if (!t.ok) return t;
  if (stateOf(core, t.id) === 'forgotten') return fail('forgotten');
  return core.store.tx(() => {
    confirmRow(core, t.id, t.row, at);
    bumpMetric(core.store, 'encode.owner.confirm');
    return { ok: true, ref: rstr('assertion', t.id) };
  });
}
function confirmRow(core, id, row, at) {
  core.store.run('UPDATE assertions SET certainty = ?, confidence = MAX(confidence, 0.9), change_known = 0, needs_review = 0, updated_at = ? WHERE id = ?', 'confirmed', core.now(), id);
  noteConfirmed(core, id, at);
  if (row.kind_hint === LESSON_KIND) confirmLesson(core, id, { at });
  // 确认过的再点一次只更新时间，不再加一条来源
  if (core.store.get("SELECT 1 AS x FROM sources WHERE owner_kind = 'assertion' AND owner_id = ? AND extract_ver = ?", id, OWNER_PAGE)) return;
  const owner = ownerId(core);
  const closeness = core.store.get('SELECT closeness FROM entities WHERE id = ?', owner)?.closeness ?? 0;
  const w = core.mods.dynamics.encodingWeight(core, { wAtt: core.config.get().activation.attention.toHer, imp: row.imp, closeness });
  addSource(core, { kind: 'assertion', id }, pageSource(owner, assertionSubjects(core, id), at), { w, reason: 'confirm' });
}

/** 实现 encode.ownerUseVersion。 */
export function ownerUseVersion(core, ref, from, { at = core.now(), undo = false } = {}) {
  const t = target(core, ref);
  if (!t.ok) return t;
  const f = parseRef(from);
  if (!f || f.kind !== 'assertion' || f.id === t.id) return fail('not-a-version');
  if (stateOf(core, t.id) === 'forgotten') return fail('forgotten');
  // 只认这条自己的旧版本：沿 supersedes 往回找
  let cur = t.row;
  for (let i = 0; i < 200 && cur && cur.id !== f.id; i++) cur = cur.supersedes != null ? assertionRow(core, cur.supersedes) : null;
  if (!cur) return fail('not-a-version');
  const state = stateOf(core, t.id);
  return core.store.tx(() => {
    const nid = applyCorrection(core, t.id, { op: 'restore', from: f.id, keep: undo }, { at });
    if (nid == null) return fail('changed-since');
    if (!undo) noteConfirmed(core, nid, at);
    const nref = settle(core, t.id, nid, state, at);
    bumpMetric(core.store, 'encode.owner.version');
    return { ok: true, ref: nref, was: rstr('assertion', t.id) };
  });
}

/** 实现 encode.ownerNote。 */
export function ownerNote(core, { text, about = null, restriction = 'none' }, { at = core.now() } = {}) {
  const cfg = core.config.get();
  const body = String(text ?? '').trim();
  if (!body) return fail('empty');
  if ([...body].length > cfg.extract.factTextMax) return fail('too-long');
  const owner = ownerId(core);
  const subject = about ?? owner;
  if (subject == null) return fail('no-owner');
  const who = core.store.get('SELECT id, status FROM entities WHERE id = ?', subject);
  if (!who || who.status === 'retracted') return fail('no-such-person');
  return core.store.tx(() => {
    const own = subject === owner || subject === selfIdOf(core);
    const fact = { subjects: [subject], predicate: '记住的事', text: clip(body, cfg.extract.factTextMax), kindHint: 'fact', certainty: own ? 'stated' : 'confirmed' };
    const d = reconcileSync(core, fact);
    // 一字不差已经记着：当成又确认了一次，不写第二条
    const same = d.op === 'dup' && d.targetId != null ? assertionRow(core, d.targetId) : null;
    if (same && same.superseded_by == null && String(same.text ?? '').trim() === fact.text && !stateOf(core, same.id)) {
      confirmRow(core, same.id, same, at);
      return { ok: true, ref: rstr('assertion', same.id), known: true };
    }
    const imp = param(core, 'tools.noteImp');
    const closeness = core.store.get('SELECT closeness FROM entities WHERE id = ?', owner)?.closeness ?? 0;
    const id = writeAssertion(core, {
      ...fact, value: null, confidence: 0.9, imp, pinned: true, sources: [pageSource(owner, [subject], at)], norm: { restriction },
      // 和已有的可能是同一件事、或者对不上：照常排进对账，夜里比一遍
      needsReconcile: d.op !== 'new' || !!d.needsReconcile,
      w: core.mods.dynamics.encodingWeight(core, { wAtt: cfg.activation.attention.toHer, imp, closeness }),
    });
    noteConfirmed(core, id, at);
    bumpMetric(core.store, 'encode.owner.note');
    return { ok: true, ref: rstr('assertion', id), known: false };
  });
}
