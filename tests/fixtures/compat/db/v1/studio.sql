CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
  global_pos  INTEGER PRIMARY KEY AUTOINCREMENT,
  stream_id   TEXT    NOT NULL,
  seq         INTEGER NOT NULL,
  event_id    TEXT    NOT NULL UNIQUE,
  type        TEXT    NOT NULL,
  schema_v    INTEGER NOT NULL,
  occurred_at INTEGER NOT NULL,
  payload     TEXT    NOT NULL,
  UNIQUE (stream_id, seq)
);

CREATE TABLE IF NOT EXISTS streams (
  stream_id  TEXT PRIMARY KEY,
  kind       TEXT    NOT NULL,
  last_seq   INTEGER NOT NULL,
  terminal   INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS streams_live ON streams (kind) WHERE terminal = 0;

CREATE TABLE IF NOT EXISTS snapshots (
  stream_id TEXT    NOT NULL,
  seq       INTEGER NOT NULL,
  state_v   INTEGER NOT NULL,
  state     TEXT    NOT NULL,
  PRIMARY KEY (stream_id, seq)
);

CREATE TABLE IF NOT EXISTS work_index (
  work_id           TEXT PRIMARY KEY,
  title             TEXT NOT NULL,
  status            TEXT NOT NULL,
  active_node_names TEXT,
  last_seq          INTEGER NOT NULL,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS work_index_status ON work_index (status, updated_at DESC);

CREATE TABLE IF NOT EXISTS turn_logs (
  turn_id     TEXT PRIMARY KEY,
  run_id      TEXT,
  path        TEXT    NOT NULL,
  frame_count INTEGER NOT NULL,
  byte_size   INTEGER NOT NULL,
  closed_at   INTEGER
);

CREATE TABLE IF NOT EXISTS turn_log_index (
  turn_id  TEXT    NOT NULL,
  offset   INTEGER NOT NULL,
  byte_pos INTEGER NOT NULL,
  PRIMARY KEY (turn_id, offset)
);

CREATE TABLE IF NOT EXISTS processes (
  turn_id       TEXT PRIMARY KEY,
  run_id        TEXT,
  pid           INTEGER NOT NULL,
  proc_start_at INTEGER NOT NULL,
  command       TEXT    NOT NULL,
  registered_at INTEGER NOT NULL
);

INSERT INTO meta(key,value) VALUES('schema_version','1');
INSERT INTO streams(stream_id,kind,last_seq,terminal,created_at,updated_at)
VALUES('work:w1','work',1,0,1000,1000);
INSERT INTO events(stream_id,seq,event_id,type,schema_v,occurred_at,payload)
VALUES('work:w1',1,'ev1','work.created',1,1000,'{"title":"Demo","goal":"G"}');
