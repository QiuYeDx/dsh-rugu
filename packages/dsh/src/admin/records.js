// 导入记忆（D181）：从别处整理来的记录（一行一条 JSON，或者一个 JSON 数组）→ 先解析、预览，主人看过再导入（核心 ingest.import）。
//   - 格式就是核心的 ImportRecord：{"subjects":["名字"],"text":"……","sourceMeta":{"speaker":"名字","at":时间,"settingLabel":"在哪儿"}}；
//     「导出成能编辑的记录」导出的就是这个格式（第一行是 header，跳过）。
//   - 为了让主人的 AI 整理出来的文件少出错，宽容几处写法：subjects 写成一个字符串、speaker / at / settingLabel 写在外面、
//     at 写成日期字符串或秒；空行、# 和 // 开头的行、``` 围栏跳过。别的不认的字段忽略。
//   - 「给人看的完整记录」（pm-export-….jsonl，format persona-memory-export）不是这个格式：整份认出来，告诉主人该用什么。
//   - 解析结果放在内存里（stage），30 分钟不用就丢；同一时间最多两份。文件本身解析完就删。
import crypto from 'node:crypto';
import { validateImportRecords, LIMITS } from 'rugu-core';

/** 一份记录文件最大多少字节、最多多少条。 */
export const RECORDS_FILE_MAX = 32 * 1024 * 1024;
export const RECORDS_MAX = 50_000;
export const STAGE_TTL_MS = 30 * 60_000;
const STAGE_MAX = 2;
const DUMP_TYPES = new Set(['entity', 'identity', 'link', 'assertion', 'episode', 'intention', 'window', 'storyline', 'self', 'setting', 'footer']);
const MAX_TIME = 8.64e15;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v) => (typeof v === 'string' ? v.trim() : v);

/** 时间：毫秒数原样；看着像秒的（< 1e11）乘 1000；日期字符串按 Date.parse（只写日期的按本地零点）。认不出返回 NaN。 */
export function parseAt(v) {
  if (v == null || v === '') return undefined;
  if (typeof v === 'number') return Number.isFinite(v) ? (Math.abs(v) < 1e11 ? Math.round(v * 1000) : Math.round(v)) : NaN;
  if (typeof v !== 'string') return NaN;
  const s = v.trim();
  if (/^\d+(\.\d+)?$/.test(s)) return parseAt(Number(s));
  const day = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s);
  if (day) return new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])).getTime();
  const t = Date.parse(s.replace(/^(\d{4})\/(\d{1,2})\/(\d{1,2})/, '$1-$2-$3'));
  return Number.isFinite(t) ? t : NaN;
}

/** 一个对象 → ImportRecord（宽容几种写法）；不合格返回 {error}。 */
export function normalizeRecord(o) {
  if (!isObj(o)) return { error: '不是一个对象（每行应该是 {…}）' };
  const meta = isObj(o.sourceMeta) ? { ...o.sourceMeta } : {};
  for (const k of ['speaker', 'at', 'settingLabel']) if (meta[k] == null && o[k] != null) meta[k] = o[k];
  let subjects = o.subjects ?? o.subject;
  if (typeof subjects === 'string') subjects = [subjects];
  if (!Array.isArray(subjects)) return { error: '缺少 subjects（这条记的是谁）' };
  subjects = [...new Set(subjects.map(str).filter((x) => typeof x === 'string' && x))];
  if (!subjects.length) return { error: 'subjects 是空的（至少写一个人的名字）' };
  if (subjects.length > LIMITS.listMax) return { error: `subjects 最多 ${LIMITS.listMax} 个` };
  if (subjects.some((x) => x.length > LIMITS.labelMax)) return { error: `名字太长（最多 ${LIMITS.labelMax} 字）` };
  const text = str(o.text);
  if (typeof text !== 'string' || !text) return { error: '缺少 text（记的是什么）' };
  if (text.length > LIMITS.noteTextMax) return { error: `text 太长（最多 ${LIMITS.noteTextMax} 字，长的经历拆成几条）` };
  const sourceMeta = {};
  if (meta.speaker != null && meta.speaker !== '') {
    if (typeof meta.speaker !== 'string' || meta.speaker.trim().length > LIMITS.labelMax) return { error: 'speaker 应该是一个名字' };
    sourceMeta.speaker = meta.speaker.trim();
  }
  const at = parseAt(meta.at);
  if (Number.isNaN(at) || (at !== undefined && (at < 0 || at > MAX_TIME))) return { error: 'at 认不出来（写成 2023-05-01 这样的日期）' };
  if (at !== undefined) sourceMeta.at = at;
  if (meta.settingLabel != null && meta.settingLabel !== '') {
    if (typeof meta.settingLabel !== 'string' || meta.settingLabel.trim().length > LIMITS.labelMax) return { error: 'settingLabel 应该是一小段文字' };
    sourceMeta.settingLabel = meta.settingLabel.trim();
  }
  const record = { subjects, text, sourceMeta };
  if (isObj(o.norm)) record.norm = o.norm;
  const v = validateImportRecords([record]);
  if (!v.ok) {
    const e = v.errors[0];
    return { error: `${String(e?.path ?? '').replace(/^records\[0\]\.?/, '') || '这一条'}：${e?.message ?? '不合格式'}` };
  }
  return { record: v.value[0] };
}

/**
 * 解析整份文件的文字。
 * @returns {{kind: 'records'|'dump'|'empty', items: {line: number, record: object}[], invalid: {line: number, reason: string}[], total: number}}
 */
export function parseRecords(text) {
  const items = [];
  const invalid = [];
  let total = 0;
  const s = String(text ?? '').replace(/^﻿/, '');
  const take = (o, line) => {
    if (isObj(o) && typeof o.type === 'string') {
      if (o.type === 'header' && o.format === 'persona-memory-export') return 'dump';
      if (o.type === 'header') return null;   // 能编辑的记录的第一行
      if (DUMP_TYPES.has(o.type)) return 'dump';
    }
    total += 1;
    if (total > RECORDS_MAX) return 'too-many';
    const r = normalizeRecord(o);
    if (r.error) invalid.push({ line, reason: r.error });
    else items.push({ line, record: r.record });
    return null;
  };
  const trimmed = s.trim();
  if (!trimmed) return { kind: 'empty', items, invalid, total };
  if (trimmed.startsWith('[')) {
    let arr = null;
    try { arr = JSON.parse(trimmed); } catch { arr = null; }
    if (Array.isArray(arr)) {
      for (let i = 0; i < arr.length; i++) {
        const k = take(arr[i], i + 1);
        if (k === 'dump') return { kind: 'dump', items: [], invalid: [], total: 0 };
        if (k === 'too-many') throw tooMany();
      }
      return { kind: items.length || invalid.length ? 'records' : 'empty', items, invalid, total };
    }
  }
  const lines = s.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim().replace(/,$/, '');
    if (!l || l.startsWith('#') || l.startsWith('//') || l.startsWith('```') || l === '[' || l === ']') continue;
    let o;
    try { o = JSON.parse(l); } catch {
      total += 1;
      if (total > RECORDS_MAX) throw tooMany();
      invalid.push({ line: i + 1, reason: '这一行不是完整的 JSON（一条记录要写在同一行里）' });
      continue;
    }
    const k = take(o, i + 1);
    if (k === 'dump') return { kind: 'dump', items: [], invalid: [], total: 0 };
    if (k === 'too-many') throw tooMany();
  }
  return { kind: items.length || invalid.length ? 'records' : 'empty', items, invalid, total };
}
const tooMany = () => Object.assign(new Error(`一次最多导入 ${RECORDS_MAX} 条，拆成几个文件分开导`), { code: 'BAD_RECORDS' });

/** 预览：一共多少条、能导的、不合格的（前 20 条和原因）、涉及哪些人、时间范围、抽几条看看。 */
export function summarize(parsed) {
  const people = new Map();
  let from = null;
  let to = null;
  for (const { record } of parsed.items) {
    for (const n of record.subjects) people.set(n, (people.get(n) ?? 0) + 1);
    const at = record.sourceMeta?.at;
    if (typeof at === 'number') { from = from == null ? at : Math.min(from, at); to = to == null ? at : Math.max(to, at); }
  }
  const pick = parsed.items.length <= 5 ? parsed.items : [0, 1, 2].map((i) => parsed.items[i]).concat(parsed.items.slice(-2));
  return {
    total: parsed.total,
    valid: parsed.items.length,
    invalidCount: parsed.invalid.length,
    invalid: parsed.invalid.slice(0, 20),
    people: [...people].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([name, count]) => ({ name, count })),
    peopleCount: people.size,
    range: from == null ? null : { from, to },
    samples: pick.map(({ line, record }) => ({ line, subjects: record.subjects, text: record.text.slice(0, 200),
      speaker: record.sourceMeta?.speaker ?? null, at: record.sourceMeta?.at ?? null, settingLabel: record.sourceMeta?.settingLabel ?? null })),
  };
}

/** 解析好的记录暂存在内存里，等主人看过预览再导；过期或导完就丢。 */
export function createStage({ now = () => Date.now() } = {}) {
  const map = new Map();
  const sweep = () => { for (const [k, v] of map) if (now() - v.at > STAGE_TTL_MS) map.delete(k); };
  return {
    put(items, meta = {}) {
      sweep();
      while (map.size >= STAGE_MAX) map.delete(map.keys().next().value);
      const id = crypto.randomBytes(12).toString('base64url').slice(0, 16);
      map.set(id, { items, meta, at: now() });
      return id;
    },
    take(id) {
      sweep();
      const v = map.get(id);
      if (!v) throw Object.assign(new Error('这份预览已经过期了（超过 30 分钟），请重新选文件'), { code: 'NOT_FOUND' });
      map.delete(id);
      return v;
    },
    drop(id) { map.delete(id); },
    clear() { map.clear(); },
    get size() { sweep(); return map.size; },
  };
}
