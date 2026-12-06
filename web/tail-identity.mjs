import { createTailscaleClient } from './sdk/web.mjs';

let db;
function transaction(mode, operation) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('identity', mode);
    const request = operation(tx.objectStore('identity'));
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error || new Error('Tailscale の登録情報を保存できませんでした。'));
  });
}

export const saveIdentity = state => transaction('readwrite', store => store.put(state, 'kodama'));
export const clearIdentity = () => transaction('readwrite', store => store.delete('kodama'));

export async function loadIdentity() {
  db = await new Promise((resolve, reject) => {
    const open = indexedDB.open('kodama-tailscale', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('identity');
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  const stored = await transaction('readonly', store => store.get('kodama'));
  if (stored) return stored;
  // Generate the SDK's keys offline and commit before the first registration request.
  const client = await createTailscaleClient({ hostname: 'kodama' });
  const state = client.state;
  await client.close();
  await saveIdentity(state);
  return state;
}
