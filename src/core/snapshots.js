// Frühere Stände: Sicherungskopien ganzer Projekte in der IndexedDB (nur auf diesem Gerät)
const DB = 'voxelforge', STORE = 'stands', KEEP = 12;

const open = () => new Promise((res, rej) => {
  const r = indexedDB.open(DB, 1);
  r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
});

async function run(mode, fn) {
  const db = await open();
  try {
    return await new Promise((res, rej) => {
      const t = db.transaction(STORE, mode), q = fn(t.objectStore(STORE));
      t.oncomplete = () => res(q?.result); t.onerror = t.onabort = () => rej(t.error);
    });
  } finally { db.close(); }
}

/** Neueste zuerst, ohne die Projektdaten */
export async function listStands() {
  const all = await run('readonly', (s) => s.getAll());
  return all.map(({ data, ...x }) => x).sort((a, b) => b.id - a.id);
}

export const loadStand = async (id) => (await run('readonly', (s) => s.get(id)))?.data;
export const removeStand = (id) => run('readwrite', (s) => s.delete(id));

/** stand: { name, count, thumb, why, data }. Derselbe Stand wird nicht doppelt abgelegt */
export async function addStand(stand) {
  const all = (await run('readonly', (s) => s.getAll())).sort((a, b) => b.id - a.id);
  if (all[0]?.data === stand.data) return false;
  await run('readwrite', (s) => { s.add({ ...stand, time: Date.now() }); for (const old of all.slice(KEEP - 1)) s.delete(old.id); });
  return true;
}
