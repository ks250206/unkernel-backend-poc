const app = '/opt/kodama';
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
  const init = await vm.exec('php84', [app + '/init.php']);
  if (init.exitCode !== 0) throw new Error(init.stderr || 'SQLite の初期化に失敗しました。');
  async function start(label, args) {
    const process = await vm.spawn('php84', args, { pty: false, cwd: app });
    void process.stdin.close();
    for (const stream of [process.stdout, process.stderr]) {
      stream.pipeThrough(new TextDecoderStream()).pipeTo(new WritableStream({ write: log })).catch(() => {});
    }
    process.ended.then(() => onExit(label), () => onExit(label));
  }
  await start('Laravel', ['-d', 'opcache.enable_cli=1', '-d', 'opcache.validate_timestamps=0',
    '-S', '127.0.0.1:8787', '-t', app + '/public', app + '/public/index.php']);
  await start('API 通信', ['-S', '127.0.0.1:8788', app + '/gateway.php']);
  await start('返信ワーカー', [app + '/worker.php']);
  for (let i = 0; i < 50; i++) {
    try { return await api(vm, 'status'); }
    catch (error) {
      if (error.status || i === 49) throw error;
      await sleep(100);
    }
  }
}
