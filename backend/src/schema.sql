PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id TEXT NOT NULL UNIQUE,
    parent_id INTEGER REFERENCES messages(id) ON DELETE CASCADE,
    body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 280),
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    provider TEXT, state TEXT NOT NULL, reply TEXT, error TEXT
);
CREATE INDEX IF NOT EXISTS messages_parent ON messages(parent_id, id);
CREATE INDEX IF NOT EXISTS messages_queue ON messages(state, id);
UPDATE messages SET state='error', error='interrupted' WHERE state IN ('queued', 'running');
