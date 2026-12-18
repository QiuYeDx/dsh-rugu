// 026 · discretion：从可能带有叮嘱的原话和事实来源反查经历。只索引编号，不另存正文或判断结果。
export default {
  version: 26,
  name: 'discretion-episode-members',
  owner: 'discretion',
  tables: [],
  up(db) {
    db.exec(`
      CREATE INDEX guard_glances ON glances(percept_id)
        WHERE state = 'done' AND quote_ok <> 0 AND limit_kind IN ('soft','strict');
      CREATE INDEX guard_limits ON flow_norms(owner_id)
        WHERE owner_kind = 'percept' AND (restriction <> 'none' OR allow_json IS NOT NULL OR deny_json IS NOT NULL);
      -- 一元 + 不改变编号或空值，只让显式使用相同表达式的守护查询匹配这些部分索引。
      -- 普通的来源查询（含隐式排除空值的连接）不能因此改变遍历顺序。
      CREATE INDEX guard_fact ON sources(percept_id, owner_id)
        WHERE owner_kind = 'assertion' AND +percept_id IS NOT NULL AND mode NOT IN ('inferred','self_generated');

      -- 沿两条归属路径按原话找经历，按经历找第 400 个成员时复用已有的 percepts_episode。
      CREATE INDEX guard_direct ON percepts(id, episode_id) WHERE +episode_id IS NOT NULL;
      CREATE INDEX guard_reverse ON sources(percept_id, owner_id)
        WHERE owner_kind = 'episode' AND +percept_id IS NOT NULL;
      CREATE INDEX guard_members ON sources(owner_id, percept_id DESC)
        WHERE owner_kind = 'episode' AND +percept_id IS NOT NULL;
    `);
  },
};
