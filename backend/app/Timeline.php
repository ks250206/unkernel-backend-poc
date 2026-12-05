<?php

namespace App;

use PDO;

class Timeline
{
    private PDO $db;

    public function __construct()
    {
        $this->db = new PDO('sqlite:/data/kodama/timeline.sqlite', options: [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        ]);
        $this->db->exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000');
    }

    public function boot(): void
    {
        $this->db->exec(<<<'SQL'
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
            UPDATE messages SET state = 'error', error = 'interrupted'
                WHERE state IN ('queued', 'running');
            SQL);
    }

    private function query(string $sql, array $args = []): \PDOStatement
    {
        $query = $this->db->prepare($sql);
        $query->execute($args);
        return $query;
    }

    public function all(): array
    {
        return $this->query('SELECT * FROM messages ORDER BY id DESC')->fetchAll();
    }

    public function find(int $id): array
    {
        $row = $this->query('SELECT * FROM messages WHERE id = ?', [$id])->fetch();
        abort_unless($row, 404, '投稿が見つかりません。');
        return $row;
    }

    public function create(string $clientId, ?int $parent, string $body): array
    {
        $existing = $this->query('SELECT * FROM messages WHERE client_id = ?', [$clientId])->fetch();
        if ($existing) {
            abort_if($existing['body'] !== $body || $existing['parent_id'] !== $parent, 409, '投稿が競合しました。');
            return $existing;
        }
        if ($parent !== null) {
            abort_unless($this->find($parent)['parent_id'] === null, 422, 'コメントは元の投稿に追加してください。');
        }
        $provider = AgentSession::status()['provider'] ?? null;
        $now = gmdate('Y-m-d\TH:i:s\Z');
        return $this->query(
            'INSERT INTO messages(client_id, parent_id, body, created_at, updated_at, provider, state)
             VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *',
            [$clientId, $parent, $body, $now, $now, $provider, $provider ? 'queued' : 'off']
        )->fetch();
    }

    public function edit(int $id, int $version, string $body): array
    {
        $this->find($id);
        $provider = AgentSession::status()['provider'] ?? null;
        $row = $this->query(
            'UPDATE messages SET body = ?, updated_at = ?, version = version + 1,
             provider = ?, state = ?, reply = NULL, error = NULL WHERE id = ? AND version = ? RETURNING *',
            [$body, gmdate('Y-m-d\TH:i:s\Z'), $provider, $provider ? 'queued' : 'off', $id, $version]
        )->fetch();
        abort_unless($row, 409, '投稿が更新されました。一覧を確認してください。');
        return $row;
    }

    public function delete(int $id): void
    {
        abort_unless($this->query('DELETE FROM messages WHERE id = ?', [$id])->rowCount(), 404, '投稿が見つかりません。');
    }

    public function enqueue(int $id): array
    {
        $provider = AgentSession::status()['provider'] ?? null;
        abort_unless($provider, 409, '先に AI を接続してください。');
        $this->find($id);
        $row = $this->query(
            "UPDATE messages SET provider = ?, state = 'queued', error = NULL
             WHERE id = ? AND state IN ('off', 'error') RETURNING *", [$provider, $id]
        )->fetch();
        return $row ?: $this->find($id);
    }

    public function cancelPending(): void
    {
        $this->db->exec("UPDATE messages SET state = 'error', error = 'disconnected' WHERE state IN ('queued', 'running')");
    }

    public function claim(): ?array
    {
        return $this->query(
            "UPDATE messages SET state = 'running'
             WHERE id = (SELECT id FROM messages WHERE state = 'queued' ORDER BY id LIMIT 1) RETURNING *"
        )->fetch() ?: null;
    }

    public function finish(array $job, ?string $reply, ?string $error): void
    {
        // A reply that finishes after its source was edited or deleted is discarded.
        $this->query(
            "UPDATE messages SET state = ?, reply = ?, error = ? WHERE id = ? AND version = ? AND state = 'running'",
            [$error ? 'error' : 'ready', $reply, $error, $job['id'], $job['version']]
        );
    }
}
