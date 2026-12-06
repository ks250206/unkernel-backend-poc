use crate::{
    gateway,
    timeline::{Message, Timeline},
};
use laravel::prelude::*;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{fs, os::unix::fs::PermissionsExt, path::Path};

pub fn routes(route: &mut Router) {
    route.get("/status", status);
    route.put("/connection", connect);
    route.delete("/connection", disconnect);
    route.get("/messages", index);
    route.get("/messages/{id}", show);
    route.post("/messages", store);
    route.patch("/messages/{id}", update);
    route.delete("/messages/{id}", destroy);
    route.post("/messages/{id}/reply", reply);
    gateway::routes(route);
}

pub struct ApiError(StatusCode, &'static str);
type Result<T> = std::result::Result<T, ApiError>;

impl ApiError {
    pub fn not_found() -> Self {
        Self(StatusCode::NOT_FOUND, "投稿が見つかりません。")
    }
    pub fn invalid(message: &'static str) -> Self {
        Self(StatusCode::UNPROCESSABLE_ENTITY, message)
    }
    pub fn conflict(message: &'static str) -> Self {
        Self(StatusCode::CONFLICT, message)
    }
}

impl From<rusqlite::Error> for ApiError {
    fn from(error: rusqlite::Error) -> Self {
        eprintln!("SQLite: {error}");
        Self(
            StatusCode::INTERNAL_SERVER_ERROR,
            "データベースの操作に失敗しました。",
        )
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.0, Json(json!({"message": self.1}))).into_response()
    }
}

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    Codex,
    Claude,
}

impl Provider {
    pub fn name(self) -> &'static str {
        match self {
            Self::Codex => "codex",
            Self::Claude => "claude",
        }
    }
}
#[derive(Clone, Copy, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Direct,
    Api,
    Subscription,
}

impl Mode {
    pub fn name(self) -> &'static str {
        match self {
            Self::Direct => "direct",
            Self::Api => "api",
            Self::Subscription => "subscription",
        }
    }
}

#[derive(Clone, Deserialize, Serialize)]
pub struct Connection {
    pub provider: Provider,
    pub mode: Mode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing)]
    pub secret: Option<String>,
}

const CODEX_AUTH: &str = "/run/kodama/home/.codex/auth.json";

async fn status(timeline: Inject<Timeline>) -> Json<Value> {
    Json(json!({
        "os": format!("Alpine {}", fs::read_to_string("/etc/alpine-release").unwrap_or_default().trim()),
        "arch": std::env::consts::ARCH,
        "kernel": fs::read_to_string("/proc/sys/kernel/osrelease").unwrap_or_default().trim(),
        "framework": "Laravel for Rust", "laravel": laravel::VERSION,
        "session": timeline.lock().session
    }))
}

async fn connect(
    timeline: Inject<Timeline>,
    laravel::axum::Json(conn): laravel::axum::Json<Connection>,
) -> Result<Json<Connection>> {
    if let Some(model) = &conn.model
        && (model.is_empty()
            || model.len() > 100
            || !model.as_bytes()[0].is_ascii_alphanumeric()
            || !model
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c)))
    {
        return Err(ApiError::invalid("モデル名を確認してください。"));
    }
    let cli = format!("/opt/agents/{}", conn.provider.name());
    if !fs::metadata(cli).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0) {
        return Err(ApiError::conflict("先に公式 CLI を読み込んでください。"));
    }
    if conn
        .secret
        .as_deref()
        .is_some_and(|s| s.chars().count() > 8192)
    {
        return Err(ApiError::invalid("認証情報が長すぎます。"));
    }
    if conn.provider == Provider::Codex && conn.mode == Mode::Subscription {
        if !Path::new(CODEX_AUTH).is_file() {
            return Err(ApiError::conflict("ChatGPT へのログインが必要です。"));
        }
    } else if conn.secret.as_deref().unwrap_or_default().trim().is_empty() {
        return Err(ApiError::invalid("認証情報を入力してください。"));
    }
    timeline.lock().set_session(Some(conn.clone()))?;
    Ok(Json(conn))
}

async fn disconnect(timeline: Inject<Timeline>) -> Result<StatusCode> {
    match fs::remove_file(CODEX_AUTH) {
        Ok(()) => (),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
        Err(_) => {
            return Err(ApiError(
                StatusCode::INTERNAL_SERVER_ERROR,
                "ログイン情報を消去できませんでした。",
            ));
        }
    }
    timeline.lock().set_session(None)?;
    Ok(StatusCode::NO_CONTENT)
}

#[laravel::input]
#[validate(anyone)]
pub struct NewMessage {
    #[validate(required, uuid)]
    client_id: String,
    #[validate(min_value(1))]
    parent_id: Option<i64>,
    #[validate(required, max_length(280))]
    body: String,
}

#[laravel::input]
#[validate(anyone)]
pub struct EditMessage {
    #[validate(required, min_value(1))]
    version: i64,
    #[validate(required, max_length(280))]
    body: String,
}

async fn index(timeline: Inject<Timeline>) -> Result<Json<Vec<Message>>> {
    Ok(Json(timeline.lock().all()?))
}
async fn show(timeline: Inject<Timeline>, Params(id): Params<i64>) -> Result<Json<Message>> {
    Ok(Json(timeline.lock().find(id)?))
}
async fn store(
    timeline: Inject<Timeline>,
    Valid(input): Valid<NewMessage>,
) -> Result<(StatusCode, Json<Message>)> {
    let row = timeline
        .lock()
        .create(&input.client_id, input.parent_id, input.body.trim())?;
    Ok((StatusCode::CREATED, Json(row)))
}
async fn update(
    timeline: Inject<Timeline>,
    Params(id): Params<i64>,
    Valid(input): Valid<EditMessage>,
) -> Result<Json<Message>> {
    Ok(Json(timeline.lock().edit(
        id,
        input.version,
        input.body.trim(),
    )?))
}
async fn destroy(timeline: Inject<Timeline>, Params(id): Params<i64>) -> Result<StatusCode> {
    timeline.lock().delete(id)?;
    Ok(StatusCode::NO_CONTENT)
}
async fn reply(timeline: Inject<Timeline>, Params(id): Params<i64>) -> Result<Json<Message>> {
    Ok(Json(timeline.lock().enqueue(id)?))
}
