import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';

await cp('web', 'dist', { recursive: true });
await mkdir('dist/sdk/_chunks', { recursive: true });
await mkdir('dist/licenses', { recursive: true });
await mkdir('dist/sdk/hashes', { recursive: true });
for (const file of ['sha2.js', '_md.js', '_u64.js', 'utils.js']) {
  await cp('node_modules/@noble/hashes/' + file, 'dist/sdk/hashes/' + file);
}
await cp('node_modules/@noble/hashes/LICENSE', 'dist/licenses/noble-hashes.txt');
const sdk = 'node_modules/unkernel';
for (const file of ['web.mjs', 'unkernel.wasm']) await cp(sdk + '/dist/' + file, 'dist/sdk/' + file);
for (const file of await readdir(sdk + '/dist/_chunks')) {
  if (file.endsWith('.mjs')) await cp(sdk + '/dist/_chunks/' + file, 'dist/sdk/_chunks/' + file);
}
for (const file of ['LICENSE', 'LICENSE-MIT', 'THIRD-PARTY.md']) await cp(sdk + '/' + file, 'dist/licenses/unkernel-' + file);
await pipeline(createReadStream('.build/alpine.erofs'), createGzip({ level: 9 }), createWriteStream('dist/alpine.erofs.gz'));
await cp('node_modules/@fontsource-variable/dm-sans/files/dm-sans-latin-wght-normal.woff2', 'dist/assets/dm-sans.woff2');
await cp('node_modules/@fontsource/dm-serif-text/files/dm-serif-text-latin-400-normal.woff2', 'dist/assets/dm-serif.woff2');
for (const pkg of ['@fontsource-variable/dm-sans', '@fontsource/dm-serif-text', 'lucide']) {
  await cp('node_modules/' + pkg + '/LICENSE', 'dist/licenses/' + pkg.split('/').pop() + '.txt');
}
const names = ['audio-lines', 'layers-2', 'messages-square', 'settings-2', 'sprout', 'lock-keyhole', 'feather',
  'arrow-down-wide-narrow', 'terminal', 'hard-drive', 'arrow-up-right', 'sparkles', 'asterisk', 'code', 'arrow-right',
  'x', 'info', 'plus', 'pencil', 'trash', 'message-circle', 'plug', 'corner-up-left', 'notebook-pen', 'server'];
const symbols = [];
for (const name of names) {
  const { default: shapes } = await import('../node_modules/lucide/dist/esm/icons/' + name + '.mjs');
  const body = shapes.map(([tag, attrs]) => '<' + tag + ' ' + Object.entries(attrs)
    .map(([k, v]) => k + '="' + v + '"').join(' ') + '/>').join('');
  symbols.push(`<symbol id="${name}" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${body}</g></symbol>`);
  if (name === 'audio-lines') {
    await writeFile('dist/assets/favicon.svg', `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#244d3d"/><g transform="translate(4 4)" stroke="#edf3d8" stroke-width="2" stroke-linecap="round">${body}</g></svg>`);
  }
}
await writeFile('dist/assets/icons.svg', '<svg xmlns="http://www.w3.org/2000/svg">' + symbols.join('') + '</svg>');
await writeFile('dist/.nojekyll', '');
