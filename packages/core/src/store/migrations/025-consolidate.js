// 025 · consolidate：故事线、社区摘要记下是用哪些记忆写的（D185）。
//   - evidence_json：写这一版用到的记忆引用（故事线是情节、社区是事实），和印象的 evidence_ids_json 一个意思：之后其中一条被隐藏、
//     有人叮嘱别外传了，才知道是哪一份。NULL = 加这一列之前写的，用不用到不知道，按「那段时间里能用的都算」。
//   - omitted_json：写故事线时让模型别写的那几件事（主人隐藏了的事实，情节本身还留着）。之后又隐藏了别的、恢复了其中的，才知道要重写。
//   - stale：要整个重写（1 = 等夜里，2 = 尽快）。重写成功才清零，模型不可用也不会忘。
export default {
  version: 25,
  name: 'consolidate-evidence',
  owner: 'consolidate',
  tables: [],
  up(db) {
    db.exec(`
      ALTER TABLE storylines ADD COLUMN evidence_json TEXT;
      ALTER TABLE storylines ADD COLUMN omitted_json TEXT;
      ALTER TABLE storylines ADD COLUMN stale INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE communities ADD COLUMN evidence_json TEXT;
      ALTER TABLE communities ADD COLUMN stale INTEGER NOT NULL DEFAULT 0;
    `);
  },
};
