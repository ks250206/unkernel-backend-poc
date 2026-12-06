import { codexModels } from './codex-models.mjs';

const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const icon = name => `<svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><use href="./assets/icons.svg#${name}"></use></svg>`;
for (const el of $$('[data-icon]')) el.outerHTML = icon(el.dataset.icon);
const shortDate = new Intl.DateTimeFormat('ja-JP', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
$('#today').textContent = new Intl.DateTimeFormat('ja-JP', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' }).format(new Date());
let worker, serial = 0, refreshSerial = 0, ready = false, busy = false, connecting = false, bootFailure = '';
let messages = [], session = null, view = 'timeline', descending = true, edit, removing, poll, noticeTimer;
// One-shot handoff when the user explicitly changes the VM network. No keys or tokens are saved.
const restartKey = 'kodama-network-restart';
const resume = JSON.parse(sessionStorage.getItem(restartKey) || 'null');
sessionStorage.removeItem(restartKey);
const prefsKey = 'kodama-connection-preferences';
const settingsKey = 'kodama-settings-open';
const prefs = JSON.parse(localStorage.getItem(prefsKey) || '{}');
if (resume) {
  Object.assign(prefs, { network: resume.transport, transport: resume.transport, provider: resume.provider, mode: resume.mode });
  prefs[resume.provider + 'Model'] = resume.model || '';
  localStorage.setItem(prefsKey, JSON.stringify(prefs));
}
const tailEnabled = prefs.network === 'tailscale';
let tail = {}, shownProvider = '';
function savePrefs() {
  Object.assign(prefs, { provider: provider(), mode: $('#auth-mode').value, transport: $('#transport').value });
  prefs[provider() + 'Model'] = $('#model').value;
  localStorage.setItem(prefsKey, JSON.stringify(prefs));
}
const expanded = new Set(), requests = new Map();
const nameOf = provider => provider === 'codex' ? 'Codex' : 'Claude';
const counter = value => [...value].length;
const userMark = `<span class="user-avatar">${icon('sprout')}</span>`;

function request(action, args) {
  return new Promise((resolve, reject) => {
    const id = ++serial;
    requests.set(id, { resolve, reject });
    worker.postMessage({ id, action, args });
  });
}
const api = (path, method, body) => request('api', { path, method, body });
function notice(message) {
  clearTimeout(noticeTimer);
  $('#toast').textContent = message;
  $('#toast').hidden = false;
  noticeTimer = setTimeout(() => { $('#toast').hidden = true; }, 4300);
}
function connectionStatus(text, error = false) {
  $('#connection-status').textContent = text;
  $('#connection-status').classList.toggle('error', error);
}
function drawStatus() {
  $('#post-button').disabled = !ready || busy || !$('#post-body').value.trim() || counter($('#post-body').value) > 280;
  const networkNeeded = $('#auth-mode').value !== 'direct';
  const wantsTail = $('#transport').value === 'tailscale';
  $('#connect').disabled = !ready || connecting || (networkNeeded &&
    (wantsTail !== tailEnabled || (wantsTail && !(tail.state === 'running' && tail.exit?.usable))));
  for (const id of ['model', 'transport', 'switch-network', 'forget-tail']) $('#'+id).disabled = connecting || !ready;
  $('#forget-tail').hidden = !tailEnabled || tail.state !== 'running';
  $('#exit-node').disabled = connecting || !tail.nodes?.some(n => n.online !== false);
  $('#disconnect').hidden = !session;
  $('#disconnect').disabled = connecting;
  $('#partner-description').textContent = session
    ? nameOf(session.provider) + ' が新しい投稿とコメントに返信します。'
    : 'Codex または Claude を接続すると、投稿やコメントに返信が届きます。';
  $('#partner-action').textContent = session ? nameOf(session.provider) + ' の接続設定' : 'AI を接続';
}
function fail(message) {
  ready = false;
  bootFailure = message;
  $('#status-dot').className = 'dot fail';
  $('#server-status').textContent = 'サーバー停止';
  clearTimeout(poll);
  for (const pending of requests.values()) pending.reject(new Error(message));
  requests.clear();
  drawStatus();
  render();
}
function empty(mark, title, body, retry = false) {
  return `<div class="empty"><div class="empty-inner"><span class="empty-mark">${icon(mark)}</span><h3>${escape(title)}</h3><p>${escape(body)}</p>${retry ? '<button class="subtle" data-action="reload">再読み込み</button>' : ''}</div></div>`;
}
const actionButton = (action, id, symbol, label) => `<button type="button" data-action="${action}" data-id="${id}">${icon(symbol)}${escape(label)}</button>`;
const iconButton = (action, id, symbol, label) => `<button type="button" class="icon-btn" data-action="${action}" data-id="${id}" aria-label="${label}" title="${label}">${icon(symbol)}</button>`;
function aiReply(row) {
  return `<div class="ai-box"><div class="ai-who">${icon('sparkles')}${nameOf(row.provider)}</div><p class="reply-body">${escape(row.reply)}</p></div>`;
}
function job(row) {
  if (row.state === 'ready') return aiReply(row);
  const labels = {
    queued: 'AI の返信を待っています…', running: 'AI が返信を書いています…',
    interrupted: '前回の返信はタブを閉じたため中断されました。',
    disconnected: 'AI 接続が解除されました。', timeout: 'AI の応答がタイムアウトしました。',
    provider_failed: '返信を取得できませんでした。認証・利用枠・通信をご確認ください。',
  };
  if (row.state === 'off') return '';
  return `<p class="job-state">${escape(labels[row.error || row.state] || 'AI の返信に失敗しました。')}</p>`;
}
function article(row, comments = []) {
  const root = row.parent_id === null, opened = expanded.has(row.id);
  const when = shortDate.format(new Date(row.created_at));
  const tools = [];
  if (root) tools.push(actionButton('expand', row.id, 'message-circle', `コメント ${comments.length}`));
  if ((row.state === 'error' || row.state === 'off') && session) {
    tools.push(actionButton('reply', row.id, 'sparkles', row.state === 'error' ? '返信を再試行' : 'AI に返信を依頼'));
  } else if (row.state === 'error') tools.push(actionButton('settings', row.id, 'plug', 'AI を接続'));
  return `<article class="${root ? 'card message' : 'thread'}" data-message="${row.id}">
    <div class="who">${userMark}<span class="author">あなた</span><time class="time" datetime="${escape(row.created_at)}">${escape(when)}${row.version > 1 ? ' · 編集済み' : ''}</time>
    <div class="msg-actions">${iconButton('edit', row.id, 'pencil', '編集')}${iconButton('delete', row.id, 'trash', '削除')}</div></div>
    <p class="post-content">${escape(row.body)}</p>${job(row)}<div class="tools">${tools.join('')}</div>
    ${root && opened ? `<div class="comments">${comments.map(c => article(c)).join('')}<div class="tools thread">${actionButton('comment', row.id, 'plus', 'コメントを書く')}</div></div>` : ''}
  </article>`;
}
function render() {
  $('#feed').setAttribute('aria-busy', String(!ready && !bootFailure));
  $('#compose').hidden = view !== 'timeline';
  $('#page-title').textContent = view === 'timeline' ? 'わたしのタイムライン' : 'AI からの返信';
  $('#feed-title').textContent = view === 'timeline' ? '投稿一覧' : '返信一覧';
  for (const b of $$('[data-view]')) {
    b.classList.toggle('active', b.dataset.view === view);
    b.setAttribute('aria-current', b.dataset.view === view ? 'page' : 'false');
  }
  $('#sort span').textContent = descending ? '新しい順' : '古い順';
  if (bootFailure) { $('#feed').innerHTML = empty('server', 'サーバーを起動できません', bootFailure, true); return; }
  if (!ready) { $('#feed').innerHTML = empty('terminal', 'サーバーを起動しています', 'このブラウザで Alpine と Laravel for Rust を読み込んでいます。'); return; }
  let shown = view === 'timeline' ? messages.filter(m => m.parent_id === null) : messages.filter(m => m.state === 'ready');
  if (!descending) shown = [...shown].reverse();
  if (!shown.length) {
    $('#feed').innerHTML = view === 'timeline'
      ? empty('notebook-pen', '最初の投稿を書いてみましょう', '気づいたことや、今日のひとことを残せます。')
      : empty('messages-square', 'まだ AI からの返信はありません', 'AI を接続して、投稿またはコメントを書いてみましょう。');
    return;
  }
  const children = new Map();
  for (const m of [...messages].reverse()) {
    if (m.parent_id === null) continue;
    if (!children.has(m.parent_id)) children.set(m.parent_id, []);
    children.get(m.parent_id).push(m);
  }
  $('#feed').innerHTML = shown.map(row => view === 'timeline' ? article(row, children.get(row.id) || []) :
    `<article class="card message"><blockquote>${escape(row.body)}</blockquote>${aiReply(row)}<div class="tools">${actionButton('jump', row.parent_id ?? row.id, 'corner-up-left', '元の投稿を開く')}</div></article>`).join('');
}
async function refresh() {
  const seq = ++refreshSerial;
  const data = await api('messages');
  if (seq !== refreshSerial) return;
  messages = data;
  render();
  clearTimeout(poll);
  if (messages.some(m => ['queued', 'running'].includes(m.state))) {
    poll = setTimeout(() => refresh().catch(e => notice(e.message)), 1200);
  }
}
async function boot() {
  if (!navigator.locks) { fail('Web Locks と WebAssembly JSPI に対応したブラウザで開いてください。'); return; }
  await navigator.locks.request('kodama-timeline-disk', { ifAvailable: true }, async lock => {
    if (!lock) { fail('ほかのタブで Kodama が起動しています。そのタブを閉じてから再読み込みしてください。'); return; }
    worker = new Worker(new URL('./runtime.mjs', import.meta.url), { type: 'module' });
    worker.onerror = () => fail('実行環境を読み込めませんでした。ブラウザの対応状況と通信を確認してください。');
    worker.onmessage = ({ data }) => {
      if (data.type === 'fatal') return fail(data.value);
      if (data.type === 'progress') {
        if (ready) connectionStatus(data.value); else $('#server-status').textContent = data.value;
        return;
      }
      if (data.type === 'tail-login') { tail.url = data.value; drawTail(); return; }
      if (data.type === 'tail-status') { tail = data.value; drawTail(); return; }
      if (data.type === 'claude-login') {
        $('#claude-auth').hidden = false;
        $('#claude-url').href = data.value;
        connectionStatus('Claude の認証リンクを開き、表示されたコードを入力してください。');
        return;
      }
      if (data.type === 'device') {
        $('#device-auth').hidden = false;
        $('#device-url').href = data.value.url;
        $('#device-code').textContent = data.value.code;
        connectionStatus('リンクを開き、このコードでログインを完了してください。');
        return;
      }
      const pending = requests.get(data.id);
      requests.delete(data.id);
      if (pending) data.error ? pending.reject(new Error(data.error)) : pending.resolve(data.value);
    };
    try {
      const status = await request('boot', { tailscale: tailEnabled, exitNode: prefs.exitNode, mobile: navigator.maxTouchPoints > 1 || /iPhone|iPad|Android/.test(navigator.userAgent) });
      $('#os').textContent = status.os;
      $('#framework').textContent = status.framework + ' ' + status.laravel;
      $('#database').textContent = 'SQLite';
      $('#server-status').textContent = '稼働中 · ' + status.arch;
      $('#status-dot').className = 'dot live';
      ready = true;
      session = status.session;
      drawStatus();
      await refresh();
      if ((resume || sessionStorage.getItem(settingsKey)) && !$('#settings').open) {
        openSettings();
        if (!resume) connectionStatus('前回の設定を復元しました。「接続する」で続けられます。');
      }
      // The browser releases this lock with the tab, protecting the ext4 disk across tabs.
      await new Promise(() => {});
    } catch (e) { worker.terminate(); fail(e.message); }
  });
}

for (const b of $$('[data-view]')) b.onclick = () => { view = b.dataset.view; render(); };
$('#sort').onclick = () => { descending = !descending; render(); };
let draftId = crypto.randomUUID();
$('#post-body').oninput = () => {
  const n = counter($('#post-body').value);
  $('#counter').textContent = n + ' / 280';
  $('#counter').classList.toggle('over', n > 280);
  draftId = crypto.randomUUID();
  drawStatus();
};
$('#compose').onsubmit = async e => {
  e.preventDefault();
  const field = $('#post-body'), body = field.value.trim();
  if (busy || !ready || !body || counter(field.value) > 280) return;
  busy = true; field.readOnly = true; drawStatus();
  try {
    await api('messages', 'POST', { client_id: draftId, body });
    field.value = ''; field.oninput(); await refresh(); notice('投稿しました。');
  } catch (e) { notice(e.message); }
  finally { busy = false; field.readOnly = false; drawStatus(); }
};
function editCount() {
  const n = counter($('#edit-body').value);
  $('#edit-count').textContent = n + ' / 280';
  $('#edit-count').classList.toggle('over', n > 280);
  $('#edit-submit').disabled = busy || n > 280 || !$('#edit-body').value.trim();
}
$('#edit-body').oninput = editCount;
function openEditor(row, comment) {
  edit = { row, comment, client: crypto.randomUUID() };
  $('#edit-title').textContent = comment ? 'コメントを書く' : '本文を編集';
  $('#edit-submit').textContent = comment ? 'コメントする' : '保存する';
  $('#quoted').hidden = !comment;
  $('#quoted').textContent = row.body;
  $('#edit-body').value = comment ? '' : row.body;
  editCount(); $('#editor').showModal(); $('#edit-body').focus();
}
$('#edit-form').onsubmit = async e => {
  e.preventDefault();
  if (busy || $('#edit-submit').disabled) return;
  busy = true; editCount();
  try {
    const body = $('#edit-body').value.trim();
    if (edit.comment) {
      await api('messages', 'POST', { client_id: edit.client, parent_id: edit.row.id, body });
      expanded.add(edit.row.id);
    } else await api('messages/' + edit.row.id, 'PATCH', { version: edit.row.version, body });
    $('#editor').close(); await refresh(); notice(edit.comment ? 'コメントしました。' : '編集を保存しました。');
  } catch (e) { notice(e.message); }
  finally { busy = false; editCount(); drawStatus(); }
};
$('#confirm-delete').onclick = async () => {
  if (busy || !removing) return;
  busy = true; $('#confirm-delete').disabled = true;
  try {
    await api('messages/' + removing.id, 'DELETE');
    $('#delete-dialog').close(); await refresh(); notice('削除しました。');
  } catch (e) { notice(e.message); }
  finally { busy = false; $('#confirm-delete').disabled = false; drawStatus(); }
};
$('#feed').onclick = async e => {
  const b = e.target.closest('[data-action]');
  if (!b) return;
  const action = b.dataset.action;
  if (action === 'reload') return location.reload();
  const row = messages.find(m => m.id === Number(b.dataset.id));
  if (!row) return;
  if (action === 'expand') { expanded.has(row.id) ? expanded.delete(row.id) : expanded.add(row.id); render(); }
  if (action === 'comment' || action === 'edit') openEditor(row, action === 'comment');
  if (action === 'settings') openSettings();
  if (action === 'delete') { removing = row; $('#delete-quote').textContent = row.body; $('#delete-dialog').showModal(); }
  if (action === 'jump') {
    expanded.add(row.id); view = 'timeline'; render();
    document.querySelector(`[data-message="${row.id}"]`)?.scrollIntoView({ block: 'center' });
  }
  if (action === 'reply') {
    b.disabled = true;
    try { await api('messages/' + row.id + '/reply', 'POST'); await refresh(); }
    catch (err) { notice(err.message); b.disabled = false; }
  }
};
const provider = () => $('input[name=provider]:checked').value;
function drawTail() {
  const link = $('#tail-login');
  const url = tail.url && URL.canParse(tail.url) ? new URL(tail.url) : null;
  link.hidden = !(url?.protocol === 'https:' && (url.hostname === 'tailscale.com' || url.hostname.endsWith('.tailscale.com')));
  if (!link.hidden) link.href = url.href; else link.removeAttribute('href');
  const picker = $('#exit-node');
  picker.replaceChildren(new Option('出口ノードを選択', ''));
  for (const node of tail.nodes || []) {
    const opt = new Option((node.hostname || node.name || node.address) + (node.online === false ? '（オフライン）' : ''), node.address);
    opt.disabled = node.online === false;
    picker.add(opt);
  }
  picker.value = tail.exit?.selected || '';
  const empty = tailEnabled && tail.state === 'running' && !tail.nodes?.length;
  $('#exit-help').hidden = !empty;
  $('#visible-peers').textContent = !empty ? '' : tail.peers?.length
    ? 'ゲストから見える端末（出口としては未検出）: ' + tail.peers.join('、')
    : 'ゲストから見えるほかの端末はありません。スマホのアプリと Kodama が同じ tailnet に参加しているか確認してください。';
  const states = { 'needs-login': 'ゲストを tailnet に登録してください。', 'needs-machine-auth': '管理画面でゲストを承認してください。',
    connecting: 'Tailscale に接続中…', stopped: 'Tailscale が停止しました。', 'logged-out': 'ログアウトしました。' };
  $('#tail-status').textContent = !tailEnabled ? '' : tail.error ? 'Tailscale の接続エラー: ' + tail.error :
    tail.exit ? (tail.exit.usable && tail.state === 'running' ? '出口ノードが利用可能です。' : '出口ノードの接続を待っています。') :
    tail.state === 'running' ? (tail.nodes?.length ? '出口ノードを選択してください。' : 'Kodama は接続済みです。利用できる出口ノードがまだ通知されていません。') :
    states[tail.state] || 'Tailscale のログインを準備中…';
  drawStatus();
}
function renderModels(selected = '') {
  const codex = provider() === 'codex';
  const select = $('#model');
  select.replaceChildren(new Option('既定のモデル', ''));
  const choices = codex ? codexModels : ['haiku', 'sonnet', 'opus', 'fable'].map(id => ({ id, name: id }));
  for (const choice of choices) select.add(new Option(choice.name, choice.id));
  select.value = choices.some(m => m.id === selected) ? selected : '';
  shownProvider = provider();
}
$('#exit-node').onchange = async () => {
  const address = $('#exit-node').value;
  try {
    if (!address) { drawTail(); return; }
    await request('exit-node', address);
    prefs.exitNode = address; savePrefs();
  }
  catch (err) { connectionStatus(err.message, true); drawTail(); }
};
$('#forget-tail').onclick = async () => {
  if (!confirm('このブラウザの Tailscale 登録を解除してゲストを再起動しますか？ 次回は再登録が必要です。')) return;
  connecting = true; drawStatus();
  try {
    await request('sync');
    await request('forget-tail');
    delete prefs.network; delete prefs.exitNode; savePrefs();
    location.reload();
  } catch (err) { connecting = false; drawStatus(); connectionStatus(err.message, true); }
};
$('#switch-network').onclick = async () => {
  if ((session || messages.some(m => ['queued','running'].includes(m.state))) &&
    !confirm('通信経路の変更でゲストを再起動します。現在の AI 接続と処理中の返信を終了しますか？')) return;
  try {
    await request('sync');
    sessionStorage.setItem(restartKey, JSON.stringify({ transport: $('#transport').value, provider: provider(),
      mode: $('#auth-mode').value, draft: $('#post-body').value, model: $('#model').value }));
    location.reload();
  } catch (err) { connectionStatus(err.message, true); }
};
$('#transport').onchange = () => { authFields(); savePrefs(); };
$('#model').onchange = savePrefs;
$('#cancel-claude').onclick = () => request('cancel-login').catch(e => connectionStatus(e.message, true));
$('#send-code').onclick = async () => {
  const code = $('#claude-code').value.trim(); $('#claude-code').value = '';
  try { await request('claude-code', code); connectionStatus('認証結果を待っています…'); }
  catch (err) { connectionStatus(err.message, true); }
};
$('#claude-code').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); $('#send-code').click(); } };
function authFields() {
  const mode = $('#auth-mode').value, subscription = mode === 'subscription';
  const device = subscription && provider() === 'codex';
  $('#secret-field').hidden = device; $('#secret').required = !subscription;
  $('#secret-label').textContent = subscription ? 'Claude のセットアップトークン（任意）' : (provider() === 'codex' ? 'OpenAI' : 'Anthropic') + ' API キー';
  const wantsTail = $('#transport').value === 'tailscale';
  $('#network-field').hidden = mode === 'direct';
  $('#tail-field').hidden = !wantsTail;
  $('#switch-network').hidden = wantsTail === tailEnabled;
  $('#switch-network').textContent = (wantsTail ? 'Tailscale' : 'Wisp') + ' を有効にして再起動';
  $('#relay-field').hidden = mode === 'direct' || wantsTail;
  $('#relay-url').disabled = $('#relay-field').hidden;
  if (shownProvider !== provider()) renderModels(prefs[provider() + 'Model'] ?? (session?.provider === provider() ? session.model : ''));
  drawStatus();
  $('#auth-help').textContent = device ? 'ChatGPT のセキュリティ設定でデバイスコード認証を許可してください。接続時に公式の認証リンクとコードを表示します。' :
    subscription ? '空欄で接続すると Alpine 内で claude setup-token を起動します。発行済みのトークンも使えます。' :
    'API の利用料金は入力したキーのアカウントに適用されます。';
}
function openSettings() { authFields(); $('#settings').showModal(); sessionStorage.setItem(settingsKey, '1'); }
for (const b of $$('[data-settings]')) b.onclick = openSettings;
for (const el of $$('input[name=provider],#auth-mode')) el.onchange = () => { $('#secret').value = ''; authFields(); savePrefs(); connectionStatus(''); };
for (const b of $$('[data-close]')) b.onclick = () => b.closest('dialog').close();
$('#settings').addEventListener('close', () => { $('#secret').value = ''; sessionStorage.removeItem(settingsKey); });
$('#cancel-login').onclick = () => request('cancel-login').catch(e => connectionStatus(e.message, true));
$('#connection-form').onsubmit = async e => {
  e.preventDefault();
  if ($('#connect').disabled) return;
  const mode = $('#auth-mode').value, selected = provider(), secret = $('#secret').value.trim();
  $('#secret').value = ''; connecting = true;
  $('#connection-form fieldset').disabled = $('#auth-mode').disabled = true;
  drawStatus(); connectionStatus('接続を準備中…'); $('#device-auth').hidden = true;
  try {
    session = await request('configure', { provider: selected, mode, secret, transport: $('#transport').value, model: $('#model').value, relayUrl: $('#relay-url').value.trim() });
    connectionStatus('接続設定を適用しました。');
    $('#settings').close(); notice(nameOf(session.provider) + ' を設定しました。'); await refresh();
  } catch (err) { connectionStatus(err.message, true); }
  finally {
    $('#claude-auth').hidden = true; $('#claude-code').value = ''; $('#claude-url').removeAttribute('href');
    connecting = false; $('#connection-form fieldset').disabled = $('#auth-mode').disabled = false;
    $('#device-auth').hidden = true; $('#device-code').textContent = ''; $('#device-url').removeAttribute('href'); drawStatus();
  }
};
$('#disconnect').onclick = async () => {
  try { await api('connection', 'DELETE'); session = null; connectionStatus('接続を解除しました。'); drawStatus(); await refresh(); }
  catch (e) { connectionStatus(e.message, true); }
};
document.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && e.target.tagName === 'TEXTAREA') e.target.form?.requestSubmit();
});
$('input[name=provider][value=' + (prefs.provider === 'claude' ? 'claude' : 'codex') + ']').checked = true;
if (prefs.mode) $('#auth-mode').value = prefs.mode;
if (prefs.transport) $('#transport').value = prefs.transport;
if (resume?.draft) {
  $('#post-body').value = resume.draft;
  $('#post-body').oninput();
}
renderModels(prefs[provider() + 'Model']);
drawStatus(); render(); boot().catch(e => fail(e.message));
