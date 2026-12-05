use crate::api::{ApiError, Connection};
use rusqlite::{Connection as Database, OptionalExtension, Row, params};
use serde::Serialize;
use std::sync::{Arc, Mutex, MutexGuard};

#[derive(Serialize)]
pub struct Message {
    pub id: i64,
    client_id: String,
    pub parent_id: Option<i64>,
    pub body: String,
    created_at: String,
    updated_at: String,
    pub version: i64,
    provider: Option<String>,
    state: String,
    reply: Option<String>,
    error: Option<String>,
}

impl Message {
    fn read(row: &Row) -> rusqlite::Result<Self> {
        Ok(Self {
            id: row.get("id")?,
            client_id: row.get("client_id")?,
            parent_id: row.get("parent_id")?,
            body: row.get("body")?,
            created_at: row.get("created_at")?,
            updated_at: row.get("updated_at")?,
            version: row.get("version")?,
            provider: row.get("provider")?,
            state: row.get("state")?,
            reply: row.get("reply")?,
            error: row.get("error")?,
        })
    }
}

#[derive(Clone)]
pub struct Timeline(Arc<Mutex<Store>>);
pub struct Store {
    db: Database,
    pub session: Option<Connection>,
    generation: u64,
}
pub struct Job {
    pub id: i64,
    pub version: i64,
    pub prompt: String,
    pub session: Connection,
    generation: u64,
}

impl Timeline {
    pub fn open(path: &str) -> rusqlite::Result<Self> {
        let db = Database::open(path)?;
        db.execute_batch(include_str!("schema.sql"))?;
        Ok(Self(Arc::new(Mutex::new(Store {
            db,
            session: None,
            generation: 0,
        }))))
    }
    pub fn lock(&self) -> MutexGuard<'_, Store> {
        self.0.lock().expect("timeline lock")
    }
}

impl Store {
    pub fn set_session(&mut self, session: Option<Connection>) -> rusqlite::Result<()> {
        self.db.execute("UPDATE messages SET state='error', error='disconnected' WHERE state IN ('queued','running')", [])?;
        self.session = session;
        self.generation += 1;
        Ok(())
    }

    fn provider(&self) -> (Option<&'static str>, &'static str) {
        match &self.session {
            Some(conn) => (Some(conn.provider.name()), "queued"),
            None => (None, "off"),
        }
    }

    pub fn all(&self) -> rusqlite::Result<Vec<Message>> {
        self.db
            .prepare("SELECT * FROM messages ORDER BY id DESC")?
            .query_map([], Message::read)?
            .collect()
    }

    pub fn find(&self, id: i64) -> Result<Message, ApiError> {
        self.db
            .query_row("SELECT * FROM messages WHERE id=?", [id], Message::read)
            .optional()?
            .ok_or_else(ApiError::not_found)
    }

    pub fn create(
        &self,
        client_id: &str,
        parent_id: Option<i64>,
        body: &str,
    ) -> Result<Message, ApiError> {
        let existing = self
            .db
            .query_row(
                "SELECT * FROM messages WHERE client_id=?",
                [client_id],
                Message::read,
            )
            .optional()?;
        if let Some(row) = existing {
            return if row.parent_id == parent_id && row.body == body {
                Ok(row)
            } else {
                Err(ApiError::conflict("投稿が競合しました。"))
            };
        }
        if let Some(id) = parent_id
            && self.find(id)?.parent_id.is_some()
        {
            return Err(ApiError::invalid("コメントは元の投稿に追加してください。"));
        }
        let (provider, state) = self.provider();
        Ok(self.db.query_row(
            "INSERT INTO messages(client_id,parent_id,body,created_at,updated_at,provider,state)
             VALUES (?1,?2,?3,strftime('%Y-%m-%dT%H:%M:%SZ','now'),strftime('%Y-%m-%dT%H:%M:%SZ','now'),?4,?5) RETURNING *",
            params![client_id,parent_id,body,provider,state], Message::read)?)
    }

    pub fn edit(&self, id: i64, version: i64, body: &str) -> Result<Message, ApiError> {
        self.find(id)?;
        let (provider, state) = self.provider();
        self.db.query_row(
            "UPDATE messages SET body=?, updated_at=strftime('%Y-%m-%dT%H:%M:%SZ','now'), version=version+1,
             provider=?, state=?, reply=NULL, error=NULL WHERE id=? AND version=? RETURNING *",
            params![body,provider,state,id,version], Message::read).optional()?
            .ok_or_else(|| ApiError::conflict("投稿が更新されました。一覧を確認してください。"))
    }

    pub fn delete(&self, id: i64) -> Result<(), ApiError> {
        if self.db.execute("DELETE FROM messages WHERE id=?", [id])? == 0 {
            return Err(ApiError::not_found());
        }
        Ok(())
    }

    pub fn enqueue(&self, id: i64) -> Result<Message, ApiError> {
        let provider = self
            .provider()
            .0
            .ok_or_else(|| ApiError::conflict("先に AI を接続してください。"))?;
        self.db.execute("UPDATE messages SET provider=?,state='queued',error=NULL WHERE id=? AND state IN ('off','error')",
            params![provider,id])?;
        self.find(id)
    }

    pub fn claim(&self) -> rusqlite::Result<Option<Job>> {
        let Some(session) = &self.session else {
            return Ok(None);
        };
        let message = self.db.query_row("UPDATE messages SET state='running'
            WHERE id=(SELECT id FROM messages WHERE state='queued' ORDER BY id LIMIT 1) RETURNING *",
            [], Message::read).optional()?;
        let Some(message) = message else {
            return Ok(None);
        };
        let prompt = if let Some(parent) = message.parent_id {
            let body: String =
                self.db
                    .query_row("SELECT body FROM messages WHERE id=?", [parent], |row| {
                        row.get(0)
                    })?;
            format!(
                "元の投稿:\n{body}\n\nこのコメントに返信してください:\n{}",
                message.body
            )
        } else {
            message.body
        };
        Ok(Some(Job {
            id: message.id,
            version: message.version,
            prompt,
            session: session.clone(),
            generation: self.generation,
        }))
    }

    pub fn finish(&self, job: &Job, result: Result<String, &'static str>) -> rusqlite::Result<()> {
        if self.generation != job.generation {
            return Ok(());
        }
        let (state, reply, error) = match result {
            Ok(text) => ("ready", Some(text), None),
            Err(error) => ("error", None, Some(error)),
        };
        self.db.execute(
            "UPDATE messages SET state=?, reply=?, error=?
            WHERE id=? AND version=? AND state='running'",
            params![state, reply, error, job.id, job.version],
        )?;
        Ok(())
    }
}
