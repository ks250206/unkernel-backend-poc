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

let previousTailStatus = '';
function tailEvent(event) {
  if (event.type === 'state') return; // This tab uses an ephemeral node. Its private keys stay in the SDK.
  if (event.type === 'authurl') { report('tail-login', event.url); return; }
  const { state, exitNodes, exitNode, authURL, error, peers } = event.status;
  const snapshot = { state, nodes: exitNodes, exit: exitNode, url: authURL, error };
  if (state === 'running' && !exitNodes.length) {
    snapshot.peers = peers.map(peer => peer.name || peer.addresses[0]).filter(Boolean).sort();
  }
  const serialized = JSON.stringify(snapshot);
  if (serialized !== previousTailStatus) report('tail-status', snapshot);
  previousTailStatus = serialized;
}

async function boot({ tailscale = false } = {}) {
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
    log: message => { if (!tailscale) console.debug(message); },
    onDiskError: () => report('fatal', '投稿用ディスクに保存できません。ブラウザの空き容量を確認してください。'),
    // The SDK requires a backend spec. Empty servers leave no Wisp fallback.
    net: tailscale ? { kind: 'net', backend: { kind: 'wisp', servers: [] },
      tailscale: { hostname: 'kodama', ephemeral: true } } : net,
    onTailscale: tailEvent, commands: { 'kodama-api': modelFetch },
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
    if ((await login.ended).code !== 0) throw new Error('デバイス認証が完了しませんでした。ChatGPT のセキュリティ設定と通信経路を確認してください。');
  } finally { login = null; }
}

async function claudeLogin() {
  progress('Claude の認証リンクを取得中…');
  const pty = await vm.spawn('/opt/agents/claude', ['setup-token'], {
    pty: true, cols: 2000, rows: 30, cwd: '/run/kodama/work',
    env: { HOME: '/run/kodama/home', BROWSER: 'true', DISABLE_AUTOUPDATER: '1' },
  });
  login = pty;
  let terminal = '', lastUrl = '';
  const decoder = new TextDecoder();
  try {
    for await (const bytes of pty.output) {
      terminal = (terminal + decoder.decode(bytes, { stream: true })).slice(-32000);
      // The CLI renders the complete authorization URL in an OSC 8 hyperlink.
      for (const match of terminal.matchAll(/\x1b\]8;[^;\x07]*;(https:\/\/claude\.ai\/oauth\/authorize\?[^\x07\x1b\s]+)(?:\x07|\x1b\\)/g)) {
        if (lastUrl !== match[1]) report('claude-login', match[1]);
        lastUrl = match[1];
      }
      const token = terminal.match(/(sk-ant-oat[0-9]+-[A-Za-z0-9_-]{20,})(?=[\x1b\s])/);
      if (token) return token[1];
    }
    throw new Error('Claude の認証が終了しました。再試行するか、セットアップトークンを入力してください。');
  } finally { login = null; await pty.close().catch(() => {}); }
}

async function loadAgent(provider) {
  await agents.load(provider, progress);
  if (!mounted) {
    await vm.mount('/opt/agents', agents.fs, { readOnly: true });
    mounted = true;
  }
}

async function models() {
  await loadAgent('codex');
  const result = await vm.exec('/opt/agents/codex', ['debug', 'models', '--bundled'], {
    cwd: '/run/kodama/work', env: { HOME: '/run/kodama/home' }, signal: AbortSignal.timeout(60000),
  });
  if (result.exitCode !== 0) throw new Error('Codex のモデル一覧を取得できませんでした。');
  return JSON.parse(result.stdout).models.filter(m => m.visibility === 'list' && /^[a-zA-Z0-9][\w.-]{0,99}$/.test(m.slug))
    .map(m => ({ id: m.slug, name: m.display_name || m.slug }));
}

async function configure({ provider, mode, secret, relayUrl, model, transport }) {
  if (configuring) throw new Error('接続処理中です。');
  configuring = true;
  try {
    if (mode !== 'direct') {
      if ((transport === 'tailscale') !== Boolean(vm.tailscale)) throw new Error('選んだ通信経路でゲストを再起動してください。');
      if (vm.tailscale) {
        if (!vm.tailscale.status().exitNode?.usable || vm.tailscale.status().state !== 'running')
          throw new Error('利用可能な Tailscale 出口ノードを選んでください。');
      } else await connectRelay(relayUrl);
    }
    await loadAgent(provider);
    if (provider === 'claude' && mode === 'subscription' && !secret) secret = await claudeLogin();
    if (provider === 'codex' && mode === 'subscription') await deviceLogin();
    return await api(vm, 'connection', 'PUT', { provider, mode, secret, model: model || null });
  } finally {
    configuring = false;
  }
}

self.onmessage = async ({ data: { id, action, args } }) => {
  try {
    let value;
    if (action === 'boot') value = await boot(args);
    else if (action === 'models') value = await models();
    else if (action === 'sync') await vm.sync();
    else if (action === 'exit-node') {
      const node = vm.tailscale?.status().exitNodes.find(n => n.address === args && n.online !== false);
      if (!node) throw new Error('出口ノードを利用できません。承認と接続状態を確認してください。');
      vm.tailscale.setExitNode(node.address);
    } else if (action === 'claude-code') {
      if (!login?.write || !/^[\x21-\x7e]{1,4096}$/.test(args)) throw new Error('認証コードを確認してください。');
      await login.write(args);
      await login.write('\r');
    } else if (action === 'configure') value = await configure(args);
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
