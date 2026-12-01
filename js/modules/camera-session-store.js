/**
 * FUMOCA universal camera-session persistence.
 * Camera animation belongs to a scene, not to a NIF/SPLAT/PLY database row.
 * IndexedDB keeps local captures available offline; JSON sidecars make them portable.
 */

const DB_NAME = 'fumoca-camera-sessions';
const DB_VERSION = 1;
const STORE_NAME = 'sessions';
const SIDECAR_SCHEMA = 'fumoca.camera-session';
const SIDECAR_VERSION = 1;

// Previous releases keyed local sessions by geometry first, then by the
// supplied scene identity. Keep these candidates available when migrating
// to the more stable file-backed identity.
export function legacyCameraSessionKeys({ geometryKey = '', sceneIdentity = '' } = {}) {
  const keys = [];
  if (geometryKey) keys.push(`local:${geometryKey}`);
  if (sceneIdentity) keys.push(`local:${sceneIdentity}`);
  return [...new Set(keys)];
}

function openDatabase() {
  if (!globalThis.indexedDB) {
    return Promise.reject(new Error('IndexedDB is unavailable in this browser.'));
  }
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'sceneKey' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Could not open camera-session storage.'));
  });
}

function transactionRequest(db, mode, action) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, mode);
    const store = tx.objectStore(STORE_NAME);
    let request;
    try { request = action(store); }
    catch (error) { reject(error); return; }
    tx.oncomplete = () => resolve(request?.result ?? null);
    tx.onerror = () => reject(tx.error || request?.error || new Error('Camera-session storage transaction failed.'));
    tx.onabort = () => reject(tx.error || new Error('Camera-session storage transaction was aborted.'));
  });
}

export async function loadCameraSession(sceneKey) {
  if (!sceneKey) return null;
  const db = await openDatabase();
  try { return await transactionRequest(db, 'readonly', store => store.get(sceneKey)); }
  finally { db.close(); }
}

export async function saveCameraSession(session) {
  if (!session?.sceneKey) throw new Error('A stable scene key is required to save camera keyframes.');
  const payload = {
    ...session,
    schema: SIDECAR_SCHEMA,
    version: SIDECAR_VERSION,
    updatedAt: new Date().toISOString(),
    states: Array.isArray(session.states) ? session.states.map(state => ({ ...state })) : [],
  };
  const db = await openDatabase();
  try { await transactionRequest(db, 'readwrite', store => store.put(payload)); }
  finally { db.close(); }
  return payload;
}

export async function deleteCameraSession(sceneKey) {
  if (!sceneKey) return false;
  const db = await openDatabase();
  try { await transactionRequest(db, 'readwrite', store => store.delete(sceneKey)); }
  finally { db.close(); }
  return true;
}

export async function exportCameraSession(sceneKey) {
  const session = await loadCameraSession(sceneKey);
  if (!session) throw new Error('No saved camera session exists for this scene.');
  return JSON.stringify({
    schema: SIDECAR_SCHEMA,
    version: SIDECAR_VERSION,
    format: session.format || 'unknown',
    sceneName: session.sceneName || 'Untitled scene',
    sceneKey: session.sceneKey,
    exportedAt: new Date().toISOString(),
    states: session.states || [],
  }, null, 2);
}

export function parseCameraSessionSidecar(input) {
  let data;
  try { data = typeof input === 'string' ? JSON.parse(input) : input; }
  catch { throw new Error('Camera sidecar is not valid JSON.'); }
  if (!data || data.schema !== SIDECAR_SCHEMA || data.version !== SIDECAR_VERSION) {
    throw new Error('Unsupported FUMOCA camera sidecar format or version.');
  }
  if (!Array.isArray(data.states)) throw new Error('Camera sidecar has no keyframe list.');
  for (const [index, state] of data.states.entries()) {
    const camera = state?.camera_state;
    if (!Number.isFinite(Number(state?.time_offset)) ||
        !Array.isArray(camera?.position) || camera.position.length !== 3 ||
        !Array.isArray(camera?.quaternion) || camera.quaternion.length !== 4) {
      throw new Error(`Camera sidecar contains an invalid keyframe at index ${index}.`);
    }
  }
  return {
    schema: SIDECAR_SCHEMA,
    version: SIDECAR_VERSION,
    format: String(data.format || 'unknown').toLowerCase(),
    sceneName: String(data.sceneName || 'Imported scene'),
    sceneKey: String(data.sceneKey || ''),
    states: data.states.map(state => ({ ...state })),
  };
}
