// Robust file & RFFM data storage utility using IndexedDB:
// 1. ClubGestionFilesDB (v1): session_files (kept at v1 for backward compatibility with encryptedBackup.ts)
// 2. ClubRffmStorageDB (v3): rffm_player_stats + competition_matches + player_positions + scouting_players + scouting_players_meta

import { assertCanDeleteIfActorActive } from './permissions';

const DB_NAME = 'ClubGestionFilesDB';
const DB_VERSION = 1;
const STORE_NAME = 'session_files';

export const RFFM_IDB_NAME = 'ClubRffmStorageDB';
export const RFFM_IDB_VERSION = 3;
export const RFFM_PLAYER_STATS_STORE = 'rffm_player_stats';
export const COMPETITION_MATCHES_STORE = 'competition_matches';
export const PLAYER_POSITIONS_STORE = 'player_positions';
export const SCOUTING_PLAYERS_STORE = 'scouting_players';
export const SCOUTING_PLAYERS_META_STORE = 'scouting_players_meta';

export interface StoredSessionFile {
  id: string;
  nombre: string;
  tamano: string;
  tipo: string;
  dataUrl: string;
  sessionId?: string;
  createdAt: number;
}

export interface RffmIdbTxBatchOp {
  storeName: string;
  type: 'put' | 'delete';
  record?: any;
  key?: string;
}

export interface RffmIndexedDbDriver {
  isAvailable: () => boolean;
  get: <T = any>(storeName: string, key: string) => Promise<T | null>;
  getAll: <T = any>(storeName: string) => Promise<T[]>;
  put: <T = any>(storeName: string, record: T) => Promise<void>;
  delete: (storeName: string, key: string) => Promise<void>;
  runBatchTransaction?: (storeNames: string[], ops: RffmIdbTxBatchOp[]) => Promise<void>;
}

let rffmDbPromise: Promise<IDBDatabase> | null = null;
let rffmDbForceDisabled = false;

export function resetRffmIndexedDbConnectionForTests(): void {
  if (rffmDbPromise) {
    rffmDbPromise
      .then((db) => {
        try {
          db.close();
        } catch {
          // Ignore close errors
        }
      })
      .catch(() => {});
  }
  rffmDbPromise = null;
  rffmDbForceDisabled = false;
  activeRffmIdbDriver = defaultRffmIdbDriver;
}

function getNativeIndexedDb(): IDBFactory | null {
  if (typeof window !== 'undefined' && window.indexedDB) {
    return window.indexedDB;
  }
  if (typeof globalThis !== 'undefined' && (globalThis as any).indexedDB) {
    return (globalThis as any).indexedDB as IDBFactory;
  }
  return null;
}

function openRffmDB(): Promise<IDBDatabase> {
  if (rffmDbForceDisabled) {
    return Promise.reject(new Error('IndexedDB disabled after open failure'));
  }
  if (rffmDbPromise) return rffmDbPromise;

  const idbFactory = getNativeIndexedDb();
  if (!idbFactory) {
    return Promise.reject(new Error('IndexedDB not supported in this environment'));
  }

  rffmDbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    try {
      const request = idbFactory.open(RFFM_IDB_NAME, RFFM_IDB_VERSION);

      request.onupgradeneeded = (event: any) => {
        const db = event.target.result as IDBDatabase;
        if (!db.objectStoreNames.contains(RFFM_PLAYER_STATS_STORE)) {
          db.createObjectStore(RFFM_PLAYER_STATS_STORE, { keyPath: 'scopeKey' });
        }
        if (!db.objectStoreNames.contains(COMPETITION_MATCHES_STORE)) {
          db.createObjectStore(COMPETITION_MATCHES_STORE, { keyPath: 'calendarScopeKey' });
        }
        if (!db.objectStoreNames.contains(PLAYER_POSITIONS_STORE)) {
          db.createObjectStore(PLAYER_POSITIONS_STORE, { keyPath: 'positionScopeKey' });
        }
        if (!db.objectStoreNames.contains(SCOUTING_PLAYERS_STORE)) {
          db.createObjectStore(SCOUTING_PLAYERS_STORE, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(SCOUTING_PLAYERS_META_STORE)) {
          db.createObjectStore(SCOUTING_PLAYERS_META_STORE, { keyPath: 'metaKey' });
        }
      };

      request.onsuccess = (event: any) => {
        const db = event.target.result as IDBDatabase;
        // Safari/iPadOS & multi-tab safety: close cleanly if another tab upgrades version
        db.onversionchange = () => {
          try {
            db.close();
          } catch {
            // Ignore close errors
          }
          rffmDbPromise = null;
        };
        db.onclose = () => {
          rffmDbPromise = null;
        };
        resolve(db);
      };

      request.onblocked = () => {
        rffmDbPromise = null;
        reject(new Error('IndexedDB upgrade blocked by another open tab'));
      };

      request.onerror = (event: any) => {
        rffmDbPromise = null;
        reject(event?.target?.error || new Error('Failed to open RFFM IndexedDB'));
      };
    } catch (err) {
      rffmDbPromise = null;
      reject(err);
    }
  });

  return rffmDbPromise;
}

const defaultRffmIdbDriver: RffmIndexedDbDriver = {
  isAvailable: () => !rffmDbForceDisabled && getNativeIndexedDb() !== null,
  get: async <T = any>(storeName: string, key: string): Promise<T | null> => {
    const db = await openRffmDB();
    return new Promise<T | null>((resolve, reject) => {
      try {
        const tx = db.transaction(storeName, 'readonly');
        const store = tx.objectStore(storeName);
        const req = store.get(key);
        req.onsuccess = () => resolve((req.result as T) ?? null);
        req.onerror = () => reject(req.error || new Error(`IndexedDB get failed on ${storeName}`));
        tx.onabort = () => reject(tx.error || new Error(`IndexedDB transaction aborted on ${storeName}`));
      } catch (err) {
        reject(err);
      }
    });
  },
  getAll: async <T = any>(storeName: string): Promise<T[]> => {
    const db = await openRffmDB();
    return new Promise<T[]>((resolve, reject) => {
      try {
        const tx = db.transaction(storeName, 'readonly');
        const store = tx.objectStore(storeName);
        const req = store.getAll();
        req.onsuccess = () => resolve(Array.isArray(req.result) ? (req.result as T[]) : []);
        req.onerror = () => reject(req.error || new Error(`IndexedDB getAll failed on ${storeName}`));
        tx.onabort = () => reject(tx.error || new Error(`IndexedDB transaction aborted on ${storeName}`));
      } catch (err) {
        reject(err);
      }
    });
  },
  put: async <T = any>(storeName: string, record: T): Promise<void> => {
    // Clone synchronously before opening IDB transaction (critical for Safari/iPadOS auto-commit rules)
    const cleanRecord = JSON.parse(JSON.stringify(record));
    const db = await openRffmDB();
    return new Promise<void>((resolve, reject) => {
      try {
        const tx = db.transaction(storeName, 'readwrite');
        const store = tx.objectStore(storeName);
        const req = store.put(cleanRecord);
        let settled = false;
        const fail = (err: any) => {
          if (!settled) {
            settled = true;
            reject(err);
          }
        };
        tx.oncomplete = () => {
          if (!settled) {
            settled = true;
            resolve();
          }
        };
        req.onerror = () => fail(req.error || new Error(`IndexedDB put failed on ${storeName}`));
        tx.onerror = () => fail(tx.error || new Error(`IndexedDB write error on ${storeName}`));
        tx.onabort = () => fail(tx.error || new Error(`IndexedDB write aborted on ${storeName}`));
      } catch (err) {
        reject(err);
      }
    });
  },
  delete: async (storeName: string, key: string): Promise<void> => {
    const db = await openRffmDB();
    return new Promise<void>((resolve, reject) => {
      try {
        const tx = db.transaction(storeName, 'readwrite');
        const store = tx.objectStore(storeName);
        const req = store.delete(key);
        let settled = false;
        tx.oncomplete = () => {
          if (!settled) {
            settled = true;
            resolve();
          }
        };
        req.onerror = () => {
          if (!settled) {
            settled = true;
            reject(req.error || new Error(`IndexedDB delete failed on ${storeName}`));
          }
        };
        tx.onabort = () => {
          if (!settled) {
            settled = true;
            reject(tx.error || new Error(`IndexedDB delete aborted on ${storeName}`));
          }
        };
      } catch (err) {
        reject(err);
      }
    });
  },
  runBatchTransaction: async (storeNames: string[], ops: RffmIdbTxBatchOp[]): Promise<void> => {
    if (!ops || ops.length === 0) return;
    // Clone records synchronously before opening IDB transaction (Safari/iPadOS safety)
    const clonedOps = ops.map((op) =>
      op.type === 'put'
        ? { ...op, record: JSON.parse(JSON.stringify(op.record)) }
        : { ...op }
    );
    const db = await openRffmDB();
    return new Promise<void>((resolve, reject) => {
      try {
        const tx = db.transaction(storeNames, 'readwrite');
        let settled = false;
        const fail = (err: any) => {
          if (!settled) {
            settled = true;
            reject(err);
          }
        };
        tx.oncomplete = () => {
          if (!settled) {
            settled = true;
            resolve();
          }
        };
        tx.onerror = () => fail(tx.error || new Error('IndexedDB batch transaction error'));
        tx.onabort = () => fail(tx.error || new Error('IndexedDB batch transaction aborted'));

        for (const op of clonedOps) {
          const store = tx.objectStore(op.storeName);
          if (op.type === 'put') {
            const req = store.put(op.record);
            req.onerror = () => fail(req.error || new Error(`IndexedDB put failed on ${op.storeName}`));
          } else if (op.type === 'delete' && op.key !== undefined) {
            const req = store.delete(op.key);
            req.onerror = () => fail(req.error || new Error(`IndexedDB delete failed on ${op.storeName}`));
          }
        }
      } catch (err) {
        reject(err);
      }
    });
  },
};

let activeRffmIdbDriver: RffmIndexedDbDriver = defaultRffmIdbDriver;

export function setRffmIndexedDbDriverForTests(overrides?: Partial<RffmIndexedDbDriver> | null): void {
  activeRffmIdbDriver = overrides
    ? { ...defaultRffmIdbDriver, ...overrides }
    : defaultRffmIdbDriver;
}

export function isRffmIndexedDbAvailable(): boolean {
  try {
    return activeRffmIdbDriver.isAvailable();
  } catch {
    return false;
  }
}

export async function rffmIdbGet<T = any>(storeName: string, key: string): Promise<T | null> {
  return activeRffmIdbDriver.get<T>(storeName, key);
}

export async function rffmIdbGetAll<T = any>(storeName: string): Promise<T[]> {
  return activeRffmIdbDriver.getAll<T>(storeName);
}

export async function rffmIdbPutAndVerify<T = any>(
  storeName: string,
  key: string,
  record: T,
  verifyFn: (stored: T | null) => boolean
): Promise<boolean> {
  await activeRffmIdbDriver.put<T>(storeName, record);
  const readBack = await activeRffmIdbDriver.get<T>(storeName, key);
  if (!verifyFn(readBack)) {
    throw new Error(`IndexedDB integrity verification failed on ${storeName}/${key}`);
  }
  return true;
}

export async function rffmIdbDelete(storeName: string, key: string): Promise<void> {
  return activeRffmIdbDriver.delete(storeName, key);
}

export async function rffmIdbRunBatchTransaction(
  storeNames: string[],
  ops: RffmIdbTxBatchOp[]
): Promise<void> {
  if (activeRffmIdbDriver.runBatchTransaction) {
    return activeRffmIdbDriver.runBatchTransaction(storeNames, ops);
  }
  for (const op of ops) {
    if (op.type === 'put') {
      await activeRffmIdbDriver.put(op.storeName, op.record);
    } else if (op.type === 'delete' && op.key !== undefined) {
      await activeRffmIdbDriver.delete(op.storeName, op.key);
    }
  }
}

export function markRffmIndexedDbTemporarilyUnavailable(): void {
  rffmDbForceDisabled = true;
  rffmDbPromise = null;
}

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined' || !window.indexedDB) {
      reject(new Error('IndexedDB not supported in this environment'));
      return;
    }

    const request = window.indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event: any) => {
      const db = event.target.result as IDBDatabase;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };

    request.onsuccess = (event: any) => {
      resolve(event.target.result as IDBDatabase);
    };

    request.onerror = (event: any) => {
      reject(event.target.error || new Error('Failed to open IndexedDB'));
    };
  });
}

export async function saveSessionFile(file: {
  id: string;
  nombre: string;
  tamano: string;
  tipo: string;
  dataUrl: string;
  sessionId?: string;
}): Promise<void> {
  try {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const record: StoredSessionFile = {
        ...file,
        createdAt: Date.now()
      };
      const req = store.put(record);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch (err) {
    console.warn('IndexedDB save failed, falling back to memory/local:', err);
    try {
      sessionStorage.setItem(`file_${file.id}`, file.dataUrl);
    } catch {}
  }
}

export async function getSessionFile(id: string): Promise<StoredSessionFile | null> {
  try {
    const db = await openDB();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(id);
      req.onsuccess = () => {
        if (req.result) {
          resolve(req.result as StoredSessionFile);
        } else {
          // Check session storage fallback
          const fallbackData = sessionStorage.getItem(`file_${id}`);
          if (fallbackData) {
            resolve({
              id,
              nombre: 'Archivo',
              tamano: '',
              tipo: 'application/octet-stream',
              dataUrl: fallbackData,
              createdAt: Date.now()
            });
          } else {
            resolve(null);
          }
        }
      };
      req.onerror = () => resolve(null);
    });
  } catch (err) {
    console.warn('IndexedDB get failed:', err);
    const fallbackData = sessionStorage.getItem(`file_${id}`);
    if (fallbackData) {
      return {
        id,
        nombre: 'Archivo',
        tamano: '',
        tipo: 'application/octet-stream',
        dataUrl: fallbackData,
        createdAt: Date.now()
      };
    }
    return null;
  }
}

export async function deleteSessionFile(id: string): Promise<void> {
  assertCanDeleteIfActorActive('eliminar archivos adjuntos de sesión');
  try {
    const db = await openDB();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.delete(id);
      req.onsuccess = () => {
        sessionStorage.removeItem(`file_${id}`);
        resolve();
      };
      req.onerror = () => {
        sessionStorage.removeItem(`file_${id}`);
        resolve();
      };
    });
  } catch {
    sessionStorage.removeItem(`file_${id}`);
  }
}

// Hydrates session files with their full dataUrl from IndexedDB if not already present
export async function hydrateSessionFiles<T extends { id: string; nombre: string; tamano: string; tipo: string; dataUrl?: string }>(
  files: T[]
): Promise<T[]> {
  if (!files || files.length === 0) return [];

  const hydrated = await Promise.all(
    files.map(async (f) => {
      if (f.dataUrl && f.dataUrl.length > 50) {
        // Also ensure it is cached in IndexedDB
        saveSessionFile({
          id: f.id,
          nombre: f.nombre,
          tamano: f.tamano,
          tipo: f.tipo,
          dataUrl: f.dataUrl
        }).catch(() => {});
        return f;
      }
      // Fetch from IndexedDB
      const stored = await getSessionFile(f.id);
      if (stored && stored.dataUrl) {
        return {
          ...f,
          dataUrl: stored.dataUrl
        };
      }
      return f;
    })
  );

  return hydrated;
}

// Safe localStorage setter that strips heavy dataUrls if quota is exceeded
export function safeLocalStorageSetSessions(key: string, sessions: any[]): void {
  const stripRecordBase64Photos = (list: any[]) =>
    (list || []).map((sess) => ({
      ...sess,
      records: Array.isArray(sess?.records)
        ? sess.records.map((rec: any) => {
            if (!rec || typeof rec !== 'object') return rec;
            const { foto_url, ...rest } = rec;
            if (typeof foto_url === 'string' && foto_url && !foto_url.startsWith('data:')) {
              return { ...rest, foto_url };
            }
            return rest;
          })
        : [],
    }));

  const cleanedSessions = stripRecordBase64Photos(sessions);

  try {
    localStorage.setItem(key, JSON.stringify(cleanedSessions));
  } catch (err: any) {
    console.warn('localStorage quota warning when saving sessions. Sanitizing heavy files payload:', err);
    try {
      // Create a lightweight version of sessions keeping file metadata but omitting massive base64 strings
      // (The base64 data is preserved safely in IndexedDB)
      const lightweightSessions = cleanedSessions.map((sess) => ({
        ...sess,
        archivos: (sess.archivos || []).map((file: any) => {
          // Save to IndexedDB first
          if (file.dataUrl) {
            saveSessionFile({
              id: file.id,
              nombre: file.nombre,
              tamano: file.tamano,
              tipo: file.tipo,
              dataUrl: file.dataUrl,
              sessionId: sess.id
            }).catch(() => {});
          }
          return {
            id: file.id,
            nombre: file.nombre,
            tamano: file.tamano,
            tipo: file.tipo
            // dataUrl omitted in localStorage to fit quota
          };
        }),
        videos: (sess.videos || []).map((vid: any) => {
          if (vid.tipo === 'local' && vid.url && vid.url.startsWith('data:')) {
            // Also store local video in IndexedDB
            saveSessionFile({
              id: vid.id,
              nombre: vid.titulo || 'Video',
              tamano: vid.tamano || '',
              tipo: 'video/mp4',
              dataUrl: vid.url,
              sessionId: sess.id
            }).catch(() => {});
            return {
              ...vid,
              url: '' // will be hydrated from IndexedDB
            };
          }
          return vid;
        })
      }));

      localStorage.setItem(key, JSON.stringify(lightweightSessions));
    } catch (innerErr) {
      console.error('Failed to save even sanitized sessions to localStorage:', innerErr);
    }
  }
}
