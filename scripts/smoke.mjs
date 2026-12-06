import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createKernel, bundledBoot, createImageFromKwsparse, nodeFs } from 'unkernel/node';
import { api, startGuest } from '../web/guest.mjs';

const root = await mkdtemp(path.join(tmpdir(), 'kodama-'));
const disk = path.join(root, 'data.img');
const kernel = await WebAssembly.compile(await readFile('node_modules/unkernel/dist/unkernel.wasm'));
await createImageFromKwsparse(disk, bundledBoot(kernel).datadisk);
let vm;
async function boot() {
  vm = await createKernel({
    kernel, distro: '.build/alpine.erofs', disks: [{ kind: 'file', path: disk }], memoryMiB: 768,
    commands: {
      'kodama-api': async command => {
        const packet = await new Response(command.stdin).json();
        return JSON.stringify({ status: 202, type: 'application/json', body: JSON.stringify(packet) });
      },
    },
  });
  const status = await startGuest(vm, () => {}, line => { if (process.env.GUEST_LOG) process.stderr.write(line); });
  assert.match(status.os, /^Alpine /);
  assert.equal(status.arch, 'aarch64');
  assert.equal(status.framework, 'Laravel for Rust');
  assert.equal(status.laravel, '0.2.0');
  const binaries = await vm.exec('sh', ['-c', 'test -x /usr/local/bin/kodama-server && ! command -v php && ! command -v php84']);
  assert.equal(binaries.exitCode, 0);
}
const post = (body, more = {}) => api(vm, 'messages', 'POST', { client_id: crypto.randomUUID(), body, ...more });
async function shutDown() {
  await vm.sync();
  vm.stop();
  await vm.exited;
}
try {
  await boot();
  assert.deepEqual(await api(vm, 'messages'), []);
  // Official CLIs use this loopback route to send opaque model requests through unkernel.
  const bridge = await vm.fetch('http://127.0.0.1:8787/api/openai/v1/responses', {
    method: 'POST', headers: { Authorization: 'Bearer fixture', 'X-Private': 'omit' },
    body: 'hello',
  });
  assert.equal(bridge.status, 202);
  assert.deepEqual(await bridge.json(), { target: 'openai', body: 'aGVsbG8=', headers: { authorization: 'Bearer fixture' } });
  await assert.rejects(post(' '), e => e.status === 422);
  await assert.rejects(post('あ'.repeat(281)), e => e.status === 422);
  const first = await post('朝の散歩');
  assert.equal(first.state, 'off');
  const same = await post(first.body, { client_id: first.client_id });
  assert.equal(same.id, first.id);
  await assert.rejects(post('別の本文', { client_id: first.client_id }), e => e.status === 409);
  await assert.rejects(post('コメント', { parent_id: -1 }), e => e.status === 422);
  const comment = await post('また歩きたい', { parent_id: first.id });
  await assert.rejects(post('nested', { parent_id: comment.id }), e => e.status === 422);
  const edited = await api(vm, 'messages/' + first.id, 'PATCH', { body: '夕方の散歩', version: 1 });
  assert.equal(edited.version, 2);
  await assert.rejects(api(vm, 'messages/' + first.id, 'PATCH', { body: '古い編集', version: 1 }), e => e.status === 409);
  await shutDown();
  await boot();
  assert.equal((await api(vm, 'messages/' + first.id)).body, '夕方の散歩');
  assert.equal((await api(vm, 'messages/' + comment.id)).parent_id, first.id);

  // A deterministic CLI fixture exercises the real guest worker without an account or paid inference.
  const fixture = path.resolve('scripts/fixtures');
  await vm.mount('/opt/agents', nodeFs(fixture), { readOnly: true });
  const credential = { provider: 'claude', mode: 'subscription', secret: 'fixture' };
  await assert.rejects(api(vm, 'connection', 'PUT', { ...credential, model: '--version' }), e => e.status === 422);
  const session = await api(vm, 'connection', 'PUT', { ...credential, model: 'sonnet' });
  assert.deepEqual(session, { provider: 'claude', mode: 'subscription', model: 'sonnet' });
  assert.deepEqual((await api(vm, 'status')).session, session);
  await api(vm, 'messages/' + comment.id + '/reply', 'POST');
  let replied;
  for (let i = 0; i < 40; i++) {
    replied = await api(vm, 'messages/' + comment.id);
    if (replied.state === 'ready' || replied.state === 'error') break;
    await new Promise(r => setTimeout(r, 100));
  }
  assert.equal(replied.state, 'ready', JSON.stringify(replied));
  assert.match(replied.reply, /夕方の散歩[\s\S]*また歩きたい/);
  const queued = await post('新しいコメント', { parent_id: first.id });
  assert.equal(queued.state, 'queued');
  await api(vm, 'connection', 'DELETE');
  await api(vm, 'messages/' + first.id, 'DELETE');
  assert.deepEqual(await api(vm, 'messages'), []);
  await shutDown();
  console.log('OK — unkernel / Alpine / Laravel for Rust CRUD, persistence, cascade and Rust reply worker');
} finally {
  vm?.stop();
  await rm(root, { recursive: true, force: true });
}
