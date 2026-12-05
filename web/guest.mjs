const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function api(vm, path, method = 'GET', body) {
  const response = await vm.fetch('http://127.0.0.1:8787/api/' + path, {
    method,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (response.status === 204) return null;
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = Object.values(data.errors || {}).flat()[0] || data.message || 'HTTP ' + response.status;
    throw Object.assign(new Error(message), { status: response.status });
  }
  return data;
}

export async function startGuest(vm, onExit, log = () => {}) {
  const key = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
  const server = await vm.spawn('/usr/local/bin/kodama-server', [], {
    pty: false, cwd: '/run/kodama/work',
    env: { APP_URL: 'http://127.0.0.1:8787', APP_KEY: 'base64:' + key, LOG_CHANNEL: 'stderr' },
  });
  void server.stdin.close();
  let exited = false;
  const handleExit = () => { exited = true; onExit('Laravel for Rust'); };
  server.ended.then(handleExit, handleExit);
  for (const stream of [server.stdout, server.stderr]) {
    stream.pipeThrough(new TextDecoderStream()).pipeTo(new WritableStream({ write: log })).catch(() => {});
  }
  for (let i = 0; i < 100; i++) {
    if (exited) throw new Error('Alpine 内の Laravel for Rust が終了しました。');
    try { return await api(vm, 'status'); }
    catch (error) {
      if (error.status || i === 99) throw error;
      await sleep(100);
    }
  }
}
