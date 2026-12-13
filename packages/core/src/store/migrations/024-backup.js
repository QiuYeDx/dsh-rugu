// 024 · backup：备份登记的 location 多一种 'imported'（D180）。
// 主人从别处导入的记忆包（管理页上传、或者自己放进 <数据目录>/backup/imported/）单独算一类：
// 不参与轮转删除、不算「上次备份」、不顶替今天该做的日包、不拿来演练、不算原话到期删除前的那份备份。
// SQLite 改不了 CHECK，只能重建这张表（列和顺序不变，011 之后没有别的迁移动过它）。
export default {
  version: 24,
  name: 'backup-imported',
  owner: 'backup',
  tables: [],
  up(db) {
    db.exec(`
      CREATE TABLE backups_v24 (
        id               INTEGER PRIMARY KEY,
        kind             TEXT NOT NULL CHECK (kind IN ('daily','weekly','monthly','pre-op','manual')),
        reason           TEXT,
        location         TEXT NOT NULL CHECK (location IN ('local','offsite','imported')),
        path             TEXT NOT NULL,
        created_at       INTEGER NOT NULL,
        size             INTEGER,
        sha256           TEXT,
        schema_version   INTEGER,
        includes_vectors INTEGER NOT NULL DEFAULT 0,
        encrypted        INTEGER NOT NULL DEFAULT 0,
        manifest_json    TEXT,
        verify_status    TEXT NOT NULL DEFAULT 'pending' CHECK (verify_status IN ('pending','ok','failed')),
        verified_at      INTEGER,
        deleted_at       INTEGER
      ) STRICT;
      INSERT INTO backups_v24 (id, kind, reason, location, path, created_at, size, sha256, schema_version, includes_vectors, encrypted,
                               manifest_json, verify_status, verified_at, deleted_at)
        SELECT id, kind, reason, location, path, created_at, size, sha256, schema_version, includes_vectors, encrypted,
               manifest_json, verify_status, verified_at, deleted_at FROM backups;
      DROP TABLE backups;
      ALTER TABLE backups_v24 RENAME TO backups;
      CREATE INDEX backups_kind ON backups(kind, created_at) WHERE deleted_at IS NULL;
    `);
  },
};
