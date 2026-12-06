import { codexVersion } from './codex-models.mjs';

// The publisher's arm64 binaries are fetched only when the owner connects an
// account. The archive is verified before an ELF can be mounted in the guest.
const releases = {
  codex: {
    url: 'https://registry.npmjs.org/@openai/codex/-/codex-' + codexVersion + '-linux-arm64.tgz',
    integrity: 'sha512-CtIXduWiXm0+Nx1W2KAb0dtgs7WFm5acm8Je/eVqLbVqLIqmRCGZh9kMlGo66Uq+55SudhPpwjSTIeFBe/cmzw==',
    version: codexVersion, archiveSize: 155233583, offset: 530432, size: 287978912,
  },
  claude: {
    url: 'https://registry.npmjs.org/@anthropic-ai/claude-code-linux-arm64-musl/-/claude-code-linux-arm64-musl-2.1.337.tgz',
    integrity: 'sha512-o+DE9MeaUxNdWUtbIJi168kaVTKmZ13QAJUppftWnSwXkddU1GPE8P24rGadhakY9U5n3+NEIt2Gu2gzK7o1dg==',
    version: '2.1.337', archiveSize: 185564781, offset: 512, size: 398553000,
  },
};

// The offset and byte length locate the ELF in this exact SHA-512-pinned tarball.
// Only the requested executable is written, in bounded chunks, to origin-private storage.
async function maybeFile(dir, name) {
  try { return await dir.getFileHandle(name); }
  catch (error) { if (error.name === 'NotFoundError') return null; throw error; }
}

async function writeStream(file, stream, { start = 0, skip = 0, size, progress }) {
  const output = await file.createSyncAccessHandle();
  let at = start, nextFlush = at;
  try {
    if (!start) output.truncate(0);
    for await (const chunk of stream) {
      const dropped = Math.min(skip, chunk.length);
      skip -= dropped;
      const part = chunk.subarray(dropped, dropped + size - at);
      if (part.length && output.write(part, { at }) !== part.length) throw new Error('CLI を保存できませんでした。');
      at += part.length;
      if (at >= nextFlush) {
        output.flush(); progress(at); nextFlush = at + 4 * 1024 * 1024;
      }
      if (at === size) break;
    }
    if (at !== size) throw new Error('CLI の取得が中断されました。もう一度「接続する」を押すと再開します。');
    output.flush();
  } finally { output.close(); }
}

async function download(dir, release, progress) {
  const handle = await dir.getFileHandle('package.tgz', { create: true });
  const { archiveSize, url, integrity } = release;
  let start = (await handle.getFile()).size;
  if (start > archiveSize) start = 0;
  if (start < archiveSize) {
    const show = n => progress('公式 CLI をダウンロード中… ' + Math.floor(100 * n / archiveSize) + '%');
    show(start);
    const response = await fetch(url, {
      headers: start ? { Range: 'bytes=' + start + '-' } : {}, credentials: 'omit', cache: 'no-store',
    });
    if (!response.ok || !response.body) throw new Error('公式 CLI を取得できませんでした。');
    if (response.status !== 206) start = 0;
    await writeStream(handle, response.body, { start, size: archiveSize, progress: show });
  }
  progress('公式 CLI を照合中…');
  const archive = await handle.getFile();
  const { sha512 } = await import('./sdk/hashes/sha2.js');
  const hash = sha512.create();
  for await (const bytes of archive.stream()) hash.update(bytes);
  if ('sha512-' + btoa(String.fromCharCode(...hash.digest())) !== integrity) {
    await dir.removeEntry('package.tgz');
    throw new Error('CLI の配布元が公開したハッシュと一致しません。再取得してください。');
  }
  return archive;
}

async function getBinary(name, progress) {
  const release = releases[name];
  const storage = await navigator.storage.getDirectory();
  const dir = await storage.getDirectoryHandle('kodama-' + name + '-' + release.version, { create: true });
  const binary = await dir.getFileHandle('cli', { create: true });
  const ready = await maybeFile(dir, 'complete');
  const file = await binary.getFile();
  if (ready && file.size === release.size) {
    if (await maybeFile(dir, 'package.tgz')) await dir.removeEntry('package.tgz');
    return file;
  }
  if (ready) await dir.removeEntry('complete');

  const key = new URL('./_cli/' + encodeURIComponent(release.integrity), import.meta.url).href;
  const legacy = await caches.match(key, { cacheName: 'kodama-cli-v1' });
  try {
    if (legacy) {
      progress('保存済みの公式 CLI を移行中…');
      await writeStream(binary, legacy.body, { size: release.size, progress: () => {} });
    } else {
      const archive = await download(dir, release, progress);
      progress('CLI を展開中… 0%');
      await writeStream(binary, archive.stream().pipeThrough(new DecompressionStream('gzip')), {
        skip: release.offset, size: release.size,
        progress: n => progress('CLI を展開中… ' + Math.floor(100 * n / release.size) + '%'),
      });
    }
    await dir.getFileHandle('complete', { create: true });
  } catch (error) {
    if (error.name === 'QuotaExceededError') throw new Error('CLI を保存する空き容量が足りません。端末の容量を空けて再試行してください。');
    throw error;
  }
  if (legacy) await (await caches.open('kodama-cli-v1')).delete(key);
  if (await maybeFile(dir, 'package.tgz')) await dir.removeEntry('package.tgz');
  return binary.getFile();
}

export function agentFiles() {
  const files = new Map();
  function get(path) {
    const file = files.get(path.slice(1));
    if (!file) throw Object.assign(new Error('missing file'), { code: 'ENOENT' });
    return file;
  }
  return {
    async load(name, progress) {
      if (!Object.hasOwn(releases, name)) throw new Error('AI を選択してください。');
      if (!files.has(name)) files.set(name, await getBinary(name, progress));
    },
    fs: {
      getattr(path) {
        return path === '/' ? { type: 'dir', mode: 0o555 } : { type: 'file', mode: 0o555, size: get(path).size };
      },
      readdir() { return [...files.keys()].map(name => ({ name, type: 'file' })); },
      open(path) {
        const file = get(path);
        return { read: async (off, len) => new Uint8Array(await file.slice(off, off + len).arrayBuffer()) };
      },
    },
  };
}
