use base64::prelude::*;
use laravel::axum::body::Bytes;
use laravel::http::{HeaderMap, header};
use laravel::prelude::*;
use serde::Deserialize;
use serde_json::json;
use std::{collections::BTreeMap, process::Stdio, time::Duration};
use tokio::{io::AsyncWriteExt, process::Command, time};

pub fn routes(route: &mut Router) {
    route.post("/openai/v1/responses", async |h: HeaderMap, b: Bytes| {
        forward("openai", h, b).await
    });
    route.post("/anthropic/v1/messages", async |h: HeaderMap, b: Bytes| {
        forward("anthropic", h, b).await
    });
    route.post(
        "/anthropic/v1/messages/count_tokens",
        async |h: HeaderMap, b: Bytes| forward("count_tokens", h, b).await,
    );
}

#[derive(Deserialize)]
struct ModelResponse {
    status: u16,
    #[serde(rename = "type")]
    content_type: String,
    body: String,
}

async fn forward(target: &str, headers: HeaderMap, body: Bytes) -> Response {
    let headers: BTreeMap<_, _> = [
        "authorization",
        "x-api-key",
        "anthropic-version",
        "anthropic-beta",
        "content-encoding",
    ]
    .into_iter()
    .filter_map(|key| Some((key, headers.get(key)?.to_str().ok()?)))
    .collect();
    let packet = json!({"target":target, "headers":headers, "body":BASE64_STANDARD.encode(body)});
    let exchange = async {
        let mut child = Command::new("/run/kw/bin/kodama-api")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .ok()?;
        child
            .stdin
            .take()?
            .write_all(packet.to_string().as_bytes())
            .await
            .ok()?;
        let output = child.wait_with_output().await.ok()?;
        if !output.status.success() {
            return None;
        }
        let result: ModelResponse = serde_json::from_slice(&output.stdout).ok()?;
        let status = StatusCode::from_u16(result.status).ok()?;
        Some(
            (
                status,
                [(header::CONTENT_TYPE, result.content_type)],
                result.body,
            )
                .into_response(),
        )
    };
    if let Ok(Some(response)) = time::timeout(Duration::from_secs(210), exchange).await {
        return response;
    }
    (
        StatusCode::BAD_GATEWAY,
        Json(json!({"error":{"message":"The browser could not reach the AI provider."}})),
    )
        .into_response()
}
