use crate::{
    api::{Mode, Provider},
    timeline::{Job, Timeline},
};
use std::{process::Stdio, time::Duration};
use tokio::{io::AsyncWriteExt, process::Command, time};

pub async fn run(timeline: Timeline) {
    loop {
        let job = timeline.lock().claim();
        match job {
            Ok(Some(job)) => {
                let reply = generate(&job).await;
                if let Err(e) = timeline.lock().finish(&job, reply) {
                    eprintln!("save reply: {e}");
                }
            }
            Ok(None) => time::sleep(Duration::from_millis(500)).await,
            Err(e) => {
                eprintln!("claim reply: {e}");
                time::sleep(Duration::from_secs(1)).await;
            }
        }
    }
}

async fn generate(job: &Job) -> Result<String, &'static str> {
    let session = &job.session;
    let mut cmd = Command::new("/usr/local/bin/kodama-reply");
    cmd.args([session.provider.name(), session.mode.name()])
        .args(session.model.as_deref())
        .current_dir("/run/kodama/work")
        .process_group(0)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    if let Some(secret) = &session.secret {
        match (session.provider, session.mode) {
            (Provider::Claude, Mode::Subscription) => {
                cmd.env("CLAUDE_CODE_OAUTH_TOKEN", secret);
            }
            (Provider::Claude, _) => {
                cmd.env("ANTHROPIC_API_KEY", secret);
            }
            (Provider::Codex, Mode::Direct | Mode::Api) => {
                cmd.env("CODEX_API_KEY", secret)
                    .env("OPENAI_API_KEY", secret);
            }
            (Provider::Codex, Mode::Subscription) => (),
        }
    }
    let mut child = cmd.spawn().map_err(|_| "provider_failed")?;
    let pid = child.id().ok_or("provider_failed")?;
    let operation = async {
        child
            .stdin
            .take()
            .ok_or("provider_failed")?
            .write_all(job.prompt.as_bytes())
            .await
            .map_err(|_| "provider_failed")?;
        let output = child
            .wait_with_output()
            .await
            .map_err(|_| "provider_failed")?;
        if !output.status.success() {
            return Err("provider_failed");
        }
        let reply = String::from_utf8(output.stdout).map_err(|_| "provider_failed")?;
        Ok(reply.trim().to_owned())
    };
    match time::timeout(Duration::from_secs(240), operation).await {
        Ok(result) => result,
        Err(_) => {
            // The worker and its CLI descendants share the new process group.
            unsafe {
                libc::kill(-(pid as libc::pid_t), libc::SIGKILL);
            }
            Err("timeout")
        }
    }
}
