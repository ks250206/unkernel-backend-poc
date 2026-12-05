import { BaseDisk, checkSupport, createKernel, policyBackend, wispBackend } from './sdk/web.mjs';
import { api, startGuest } from './guest.mjs';
import { agentFiles } from './agents.mjs';

const report = (type, value) => self.postMessage({ type, value });
const progress = value => report('progress', value);
const agents = agentFiles();
const allowed = /^(?:[a-z0-9-]+\.)*(?:openai\.com|chatgpt\.com|anthropic\.com|claude\.ai|claude\.com)$/;
let vm, relay, mounted = false, configuring = false, login;
const endpoints = {
  openai: 'https://api.openai.com/v1/responses',
  anthropic: 'https://api.anthropic.com/v1/messages',
  count_tokens: 'https://api.anthropic.com/v1/messages/count_tokens',
};

async function modelFetch(command) {
  const { target, body, headers } = await new Response(command.stdin).json();
  if (!Object.hasOwn(endpoints, target)) throw new Error('unsupported endpoint');
  const h = new Headers({ 'Content-Type': 'application/json' });
  for (const key of ['authorization', 'x-api-key', 'anthropic-version', 'anthropic-beta', 'content-encoding']) {
    if (headers[key]) h.set(key, headers[key]);
  }
  if (target !== 'openai') h.set('anthropic-dangerous-direct-browser-access', 'true');
  const result = await fetch(endpoints[target], {
    method: 'POST', headers: h, body: Uint8Array.from(atob(body), c => c.charCodeAt(0)),
    credentials: 'omit', redirect: 'error', signal: command.signal,
  });
  return JSON.stringify({ status: result.status, type: result.headers.get('Content-Type') || 'application/json', body: await result.text() });
}

async function boot() {
  const support = await checkSupport();
  if (!support.ok) throw new Error('このブラウザでは unkernel を起動できません。WebAssembly JSPI 対応の Chrome または Edge 137 以降などで開いてください。');
  progress('Alpine を読み込み中…');
  const response = await fetch(new URL('./alpine.erofs.gz', import.meta.url));
  if (!response.ok) throw new Error('Alpine イメージを読み込めませんでした。');
  const image = await new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).bytes();
  progress('unkernel を起動中…');
  // A dedicated Worker keeps guest execution off the UI thread on static Pages.
  // No SharedArrayBuffer, service worker, COOP or COEP response header is needed.
  const net = {
    lookup: name => relay ? relay.lookup(name) : Promise.resolve([]),
    connect(addr, events) {
      if (relay) return relay.connect(addr, events);
      queueMicrotask(() => events.onClose(new Error('offline')));
      return { write() {}, end() {}, destroy() {}, pause() {}, resume() {}, buffered: 0 };
    },
  };
  vm = await createKernel({
    distro: new BaseDisk({ size: image.length, read: (off, len) => image.subarray(off, off + len) }),
    disks: [{ kind: 'data', template: 'bundled', backend: 'idb', name: 'kodama-timeline' }],
    memoryMiB: 1536, memoryFallbackMiB: [1024, 768, 512],
    log: message => console.debug(message),
    onDiskError: () => report('fatal', '投稿用ディスクに保存できません。ブラウザの空き容量を確認してください。'),
    net, commands: { 'kodama-api': modelFetch },
  });
  vm.exited.then(() => report('fatal', 'unkernel が停止しました。ページを再読み込みしてください。'));
  progress('Laravel for Rust と SQLite を起動中…');
  return startGuest(vm, label => report('fatal', label + ' が停止しました。ページを再読み込みしてください。'));
}

async function connectRelay(value) {
  const url = new URL(value);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password || (url.protocol !== 'wss:' && !(local && url.protocol === 'ws:'))) {
    throw new Error('wss:// またはループバックの ws:// URL を入力してください。');
  }
  progress('Wisp リレーに接続中…');
  await new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    socket.binaryType = 'arraybuffer';
    const timer = setTimeout(fail, 8000);
    function finish(error) {
      socket.onclose = socket.onerror = socket.onmessage = null;
      clearTimeout(timer);
      socket.close();
      if (error) reject(error); else resolve();
    }
    function fail() { finish(new Error('リレーに接続できません。npm run relay を起動するか、Wisp URL を確認してください。')); }
    socket.onerror = socket.onclose = fail;
    socket.onmessage = e => (new Uint8Array(e.data)[0] === 3 ? finish() : fail());
  });
  relay?.close();
  relay = policyBackend(wispBackend(url.href), ({ name, port }) => port === 443 && allowed.test(name || ''), { connectByName: true });
}

async function deviceLogin() {
  progress('ChatGPT のデバイスコードを取得中…');
  login = await vm.spawn('/opt/agents/codex', ['login', '--device-auth'], {
    pty: false, cwd: '/run/kodama/work', env: { HOME: '/run/kodama/home', CODEX_HOME: '/run/kodama/home/.codex', NO_COLOR: '1' },
  });
  void login.stdin.close();
  let output = '';
  function show(chunk) {
    output = (output + chunk).slice(-8192).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
    const url = output.match(/https:\/\/(?:auth\.openai\.com|chatgpt\.com|openai\.com)\/[^\s\x1b]+/i)?.[0];
    const code = output.match(/\b[A-Z0-9]{4,6}-[A-Z0-9]{4,6}\b/)?.[0];
    if (url && code) report('device', { url, code });
  }
  try {
    await Promise.all([login.stdout, login.stderr].map(s => s.pipeThrough(new TextDecoderStream()).pipeTo(new WritableStream({ write: show }))));
    if ((await login.ended).code !== 0) throw new Error('デバイス認証が完了しませんでした。ChatGPT のセキュリティ設定とリレーを確認してください。');
  } finally { login = null; }
}

async function configure({ provider, mode, secret, relayUrl }) {
  if (configuring) throw new Error('接続処理中です。');
  configuring = true;
  try {
    if (mode !== 'direct') await connectRelay(relayUrl);
    await agents.load(provider, progress);
    if (!mounted) {
      await vm.mount('/opt/agents', agents.fs, { readOnly: true });
      mounted = true;
    }
    if (provider === 'codex' && mode === 'subscription') await deviceLogin();
    return await api(vm, 'connection', 'PUT', { provider, mode, secret });
  } finally {
    configuring = false;
  }
}

self.onmessage = async ({ data: { id, action, args } }) => {
  try {
    let value;
    if (action === 'boot') value = await boot();
    else if (action === 'configure') value = await configure(args);
    else if (action === 'cancel-login') login?.kill('TERM');
    else if (action === 'api') {
      value = await api(vm, args.path, args.method, args.body);
      if (args.method && args.method !== 'GET') await vm.sync();
      if (args.path === 'connection' && args.method === 'DELETE') { relay?.close(); relay = null; }
    } else throw new Error('unknown request');
    self.postMessage({ id, value });
  } catch (error) {
    self.postMessage({ id, error: error.message || String(error) });
  }
};
