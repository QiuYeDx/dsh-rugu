// 仅用于发言回流。发言前保护仍用原文、全部提名和原有的 overlapScore。
import { features, overlapScore } from './match.js';
import { isIndividual, selfId } from './facts.js';

// 同一段字可能命中多个同名档案，也可能同时命中长名和短名。
// 按原文坐标合并重叠区间后再分词，名字里的数字、跨名字边界的二元组都不能算内容。
function separate(core, text, settingKey, batch, memo) {
  const matcher = core.mods.entities.nameMatcher(core);
  const scope = settingKey ? { settingKey } : {};
  const hits = matcher.mentions ? matcher.mentions(text, scope, batch) : matcher.scan(text, scope);
  const spans = [];
  for (const hit of hits ?? []) {
    const { start, end, name, entityId } = hit;
    if (!name || entityId == null) continue;
    if (Number.isInteger(start) && Number.isInteger(end) && start >= 0 && end > start && end <= text.length && matcher.mentions) {
      spans.push({ start, end, entityId });
    } else {
      // 兼容只给原文名字的旧匹配器。
      for (let i = text.indexOf(name); i >= 0; i = text.indexOf(name, i + name.length)) {
        spans.push({ start: i, end: i + name.length, entityId });
      }
    }
  }
  const people = new Set();
  if (!spans.length) return { body: text, people, named: false };
  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  const me = selfId(core, memo);
  const body = [];
  let offset = 0, ambiguous = false;
  for (let i = 0; i < spans.length;) {
    const hit = spans[i++];
    let end = hit.end;
    let certain = true;
    while (i < spans.length && spans[i].start < end) {
      if (spans[i].entityId !== hit.entityId) certain = false;
      end = Math.max(end, spans[i++].end);
    }
    body.push(text.slice(offset, hit.start));
    offset = end;
    if (!certain) ambiguous = true;
    else if (hit.entityId !== me) people.add(hit.entityId);
  }
  body.push(text.slice(offset));
  return { body: body.join(' '), people, named: true, ambiguous };
}

export function retellingFeatures(core, value, { memo, settingKey, batch = { ranges: true, unordered: true }, idf } = {}) {
  let separated;
  try { separated = separate(core, String(value ?? ''), settingKey, batch, memo); }
  catch {
    // 无法分离名字时不据此写入知情圈。
    separated = { body: '', people: new Set(), named: false };
  }
  const { body, people, named, ambiguous = false } = separated;
  const f = features(core, body, { memo, idf, withoutMentions: true });
  const material = new Set();
  for (const t of f.terms) {
    if (t.length < 2 || !/[\p{L}\p{N}]/u.test(t)) continue;
    try { if (core.mods.lang?.termClass?.(core, t) === 'function') continue; }
    catch { /* 词类不可用，仍可用分词结果。 */ }
    material.add(t);
  }
  return { ...f, people, named, ambiguous, material, hasContent: material.size > 0 || f.distinct.size > 0 };
}

function intersects(left, right) {
  for (const key of left) if (right.has(key)) return true;
  return false;
}

export function contentOverlap(a, b) {
  return intersects(a.material, b.material) || intersects(a.distinct, b.distinct);
}

// 没有共同人名时保留换说法、换代词的语义比对。双方都提名时不能单凭整句向量归因。
export function vectorEvidence(a, b) {
  if (!a.hasContent || !b.hasContent) return false;
  if (a.people.size && b.people.size && !intersects(a.people, b.people)) return false;
  return !a.named || !b.named || contentOverlap(a, b);
}

export function retellingScore(core, a, b, memo) {
  if (!contentOverlap(a, b) || !vectorEvidence(a, b)) return 0;
  const score = overlapScore(core, a, b, { memo });
  // 人物只是佐证，同名、多别名、多位共同出场者合计至多加一分。
  for (const id of a.people) if (b.people.has(id) && isIndividual(core, id, memo)) return score + 1;
  return score;
}
