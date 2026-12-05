// The publisher's arm64 binaries are fetched only when the owner connects an
// account. The archive is verified before an ELF can be mounted in the guest.
const releases = {
  codex: {
    url: 'https://registry.npmjs.org/@openai/codex/-/codex-0.174.0-linux-arm64.tgz',
    integrity: 'sha512-CtIXduWiXm0+Nx1W2KAb0dtgs7WFm5acm8Je/eVqLbVqLIqmRCGZh9kMlGo66Uq+55SudhPpwjSTIeFBe/cmzw==',
    member: 'package/vendor/aarch64-unknown-linux-musl/bin/codex',
  },
  claude: {
    url: 'https://registry.npmjs.org/@anthropic-ai/claude-code-linux-arm64-musl/-/claude-code-linux-arm64-musl-2.1.337.tgz',
    integrity: 'sha512-o+DE9MeaUxNdWUtbIJi168kaVTKmZ13QAJUppftWnSwXkddU1GPE8P24rGadhakY9U5n3+NEIt2Gu2gzK7o1dg==',
    member: 'package/claude',
  },
};

async function getBinary(name, progress) {
  const { url, integrity, member } = releases[name];
  const cache = await caches.open('kodama-cli-v1');
  const key = new URL('./_cli/' + encodeURIComponent(integrity), import.meta.url).href;
  const previous = await cache.match(key);
  if (previous) return previous.blob();

  progress('公式 CLI をダウンロード中…');
  const res = await fetch(url, { integrity, credentials: 'omit' });
  if (!res.ok) throw new Error('公式 CLI を取得できませんでした。');
  progress('CLI を展開中…');
  const tar = await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).blob();
  const decoder = new TextDecoder();
  for (let at = 0; at + 512 <= tar.size;) {
    const header = new Uint8Array(await tar.slice(at, at + 512).arrayBuffer());
    const read = (start, end) => decoder.decode(header.subarray(start, end)).split('\0')[0];
    const path = read(0, 100);
    const size = parseInt(read(124, 136).trim(), 8);
    if (!path || !Number.isSafeInteger(size) || size < 0 || at + 512 + size > tar.size) break;
    if (path === member) {
      const elf = tar.slice(at + 512, at + 512 + size);
      await cache.put(key, new Response(elf)).catch(() => {}); // The current session also works with a full cache.
      return elf;
    }
    at += 512 + Math.ceil(size / 512) * 512;
  }
  throw new Error('公式パッケージ内の実行ファイルが見つかりません。');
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
