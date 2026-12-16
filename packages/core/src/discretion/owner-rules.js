// 主人定的规则（§9.3.2 B4，rules.kind='disclosure'，admin 的表）：「某人的事 / 某类事 / 在某个场合听到的事」+「别提 / 最多说个大概 / 别告诉谁」。
// 目标和值的形状以 admin.normalizeRule 为准（管理页存的就是它，D187）：
//   target：entityId（说的是谁）、attribute（哪一类事）、settingKey（从哪个场合听来的）、settingAttrs（对哪种场合说的时候），写了几样就都要对上；
//   value：restriction（strict 别提 / soft 最多说个大概 / none）+ deny（别告诉谁）+ allow（只能告诉谁）。
// 按人、按场合定的和名单，管的是「往外说」：在场的人当时都听到了的不算；只有管理者在听时只看名单（和「隐藏」一样，主人自己问得到）。
// 按某类事定的「别提」「大概」照原来的：在哪儿都算。
import { parseJson, soft } from './util.js';
import { rightsEquivalents } from './facts.js';
import { sourcesOf } from './points.js';

const normAttr = (s) => String(s ?? '').normalize('NFKC').trim().toLowerCase();

/** 读不到 admin 的函数时直接读表。 */
export function ownerRules(core, memo) {
  if (memo?.has('ownerRules')) return memo.get('ownerRules');
  let rows;
  try { rows = core.mods.admin.activeRules(core, 'disclosure'); } catch {
    rows = core.store.all("SELECT id, target_json, value_json FROM rules WHERE kind = 'disclosure' AND revoked_at IS NULL");
  }
  const out = (Array.isArray(rows) ? rows : []).map((r) => ({
    target: r.target ?? parseJson(r.target_json, {}),
    value: r.value !== undefined ? r.value : parseJson(r.value_json, null),
  })).filter((r) => r.target && typeof r.target === 'object');
  memo?.set('ownerRules', out);
  return out;
}

function ruleAction(v) {
  const x = typeof v === 'string' ? v : v && typeof v === 'object' ? (v.verdict ?? v.max ?? v.restriction ?? v.action) : null;
  switch (x) {
    case 'omit': case 'block': case 'strict': case 'never': return 'block';
    case 'aware_private': return 'aware_private';
    case 'share_vague': case 'vague': case 'soft': return 'share_vague';
    case 'share': case 'allow': case 'none': return 'allow';
    default: return 'block';   // 认不出的主人规则按最严处理
  }
}

const idList = (v) => (Array.isArray(v) ? v.map(Number).filter((x) => Number.isSafeInteger(x) && x > 0) : []);

/**
 * 说的是不是这个人的事（ids：他和经确认是同一个人的其他身份）。一件事看主体是不是他；一段经历、一段聊天、印象、故事线看里面有没有
 * 关于他的事——他只是在场、插了句话的不算；还没提炼、看不出说的是谁的原话，按涉及的人算。
 */
function aboutPerson(core, m, f, norm, ids, memo) {
  const hit = (set) => [...ids].some((id) => set.has(id));
  if (m.kind === 'assertion') return hit(f.subjects.size ? f.subjects : f.involved);
  if (m.kind === 'entity' || m.kind === 'link' || m.kind === 'intention') return hit(f.involved);
  if (m.kind === 'impression' && hit(f.subjects)) return true;
  if (norm.unassessed && hit(f.involved)) return true;
  const { percepts, facts } = sourcesOf(core, m, memo);
  return !!core.store.get(`SELECT 1 AS x FROM assertion_entities ae WHERE ae.role = 'subject' AND ae.entity_id IN (SELECT value FROM json_each(?))
      AND (ae.assertion_id IN (SELECT value FROM json_each(?))
        OR ae.assertion_id IN (SELECT s.owner_id FROM sources s WHERE s.owner_kind = 'assertion' AND s.mode NOT IN ('inferred','self_generated') AND s.percept_id IN (SELECT value FROM json_each(?)))) LIMIT 1`,
  JSON.stringify([...ids]), JSON.stringify(facts), JSON.stringify(percepts));
}

/** 是不是从这个场合听来的（里面有一部分是就算：写成一段以后分不开）。 */
function heardIn(core, m, f, key, memo) {
  if (m.kind === 'entity' || m.kind === 'link') return false;   // 认识谁、哪个群，不是听来的一件事
  if (f.settingKey === key || (f.sources ?? []).some((s) => s.perceived_in === key)) return true;
  const { percepts, facts } = sourcesOf(core, m, memo);
  return !!core.store.get(`SELECT 1 AS x FROM percepts p WHERE (p.setting_key = ? OR p.perceived_in = ?) AND (p.id IN (SELECT value FROM json_each(?))
      OR p.id IN (SELECT s.percept_id FROM sources s WHERE s.owner_kind = 'assertion' AND s.owner_id IN (SELECT value FROM json_each(?)))) LIMIT 1`,
  key, key, JSON.stringify(percepts), JSON.stringify(facts));
}

function matches(core, t, m, f, norm, a, memo) {
  let any = false;
  if (t.attribute != null) {
    any = true;
    if (!norm.attribute || normAttr(norm.attribute) !== normAttr(t.attribute)) return false;
  }
  const s = t.settingAttrs;
  if (s && typeof s === 'object') {
    any = true;
    for (const [k, v] of Object.entries(s)) {
      if (k === 'minExposureRank') { if (!(a.exposureRank >= v)) return false; continue; }
      if (k === 'maxExposureRank') { if (!(a.exposureRank <= v)) return false; continue; }
      if (k === 'minPersistenceRank') { if (!(a.persistenceRank >= v)) return false; continue; }
      if (['visibleTo', 'persistence', 'oneOnOne', 'publicLike', 'exposureRank', 'persistenceRank', 'preSendGate', 'canHold'].includes(k)) {
        if (a[k] !== v) return false;
      }
    }
  }
  if (t.entityId != null) {
    any = true;
    const id = Number(t.entityId);
    const ids = new Set([id, ...(rightsEquivalents(core, [id], memo).get(id) ?? [])]);
    if (!aboutPerson(core, m, f, norm, ids, memo)) return false;
  }
  if (t.settingKey != null) {
    any = true;
    if (!heardIn(core, m, f, t.settingKey, memo)) return false;
  }
  return any;
}

/**
 * 主人的规则对这条记忆、这个受众怎么说。
 * @param {{N: any, managerOnly: boolean, open?: boolean, member: (id: number) => boolean}} c  member：这个人在这里、或者在这里出现过
 * @returns {{block: boolean, caps: string[], allow: boolean, soften: boolean}}
 *          caps：主人定的上限；allow：主人说照常说；soften：有名单、这里又看不全有谁，公开 / 收不回的目标上最多说个大概
 */
export function ownerVerdict(core, m, f, norm, a, memo, { N, managerOnly, open, member }) {
  const out = { block: false, caps: [], allow: false, soften: false };
  for (const r of ownerRules(core, memo)) {
    const v = r.value && typeof r.value === 'object' ? r.value : {};
    const deny = idList(v.deny);
    const allow = Array.isArray(v.allow) ? idList(v.allow) : null;
    const scoped = r.target.entityId != null || r.target.settingKey != null;
    const limitOn = !scoped || (!N.empty && !managerOnly);     // 「别提」「大概」在这里管不管
    const listOn = !N.empty && (deny.length > 0 || !!allow);   // 名单在这里管不管
    if (!limitOn && !listOn) continue;
    if (!matches(core, r.target, m, f, norm, a, memo)) continue;
    if (listOn) {
      if (deny.some(member)) return { ...out, block: true };
      if (allow && !managerOnly) {
        const ok = new Set(allow);
        for (const s of rightsEquivalents(core, allow, memo).values()) for (const x of s) ok.add(x);
        if (N.unknownRemainder || [...N.unknown, ...N.lateMembers].some((p) => !ok.has(p))) return { ...out, block: true };
      }
      if (deny.length && N.unknownRemainder && !open && !managerOnly) out.soften = true;
    }
    if (!limitOn) continue;
    const act = ruleAction(r.value);
    if (act === 'block') return { ...out, block: true };
    if (act !== 'allow') out.caps.push(act);
    else if (!deny.length && !allow) out.allow = true;         // 只有名单的不是「照常说」，别的底线照旧
  }
  return out;
}
