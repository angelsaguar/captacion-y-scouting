import { afterEach, beforeEach, test } from 'node:test';
import * as assert from 'node:assert/strict';

const memoryLocalStore = new Map<string, string>();
let forceLocalStorageQuotaError = false;

const mockLocalStorage: Storage = {
  get length() {
    return memoryLocalStore.size;
  },
  clear() {
    memoryLocalStore.clear();
  },
  getItem(key: string) {
    return memoryLocalStore.has(key) ? memoryLocalStore.get(key)! : null;
  },
  key(index: number) {
    return Array.from(memoryLocalStore.keys())[index] ?? null;
  },
  removeItem(key: string) {
    memoryLocalStore.delete(key);
  },
  setItem(key: string, value: string) {
    if (forceLocalStorageQuotaError) {
      throw new DOMException(
        `Failed to execute 'setItem' on 'Storage': Setting the value of '${key}' exceeded the quota.`,
        'QuotaExceededError'
      );
    }
    memoryLocalStore.set(key, String(value));
  },
};

const dispatchedEvents: Array<{ type: string; detail: any }> = [];

class MockCustomEvent {
  type: string;
  detail: any;
  constructor(type: string, init?: { detail?: any }) {
    this.type = type;
    this.detail = init?.detail;
  }
}

Object.defineProperty(globalThis, 'localStorage', {
  value: mockLocalStorage,
  configurable: true,
  writable: true,
});

Object.defineProperty(globalThis, 'CustomEvent', {
  value: MockCustomEvent,
  configurable: true,
  writable: true,
});

Object.defineProperty(globalThis, 'window', {
  value: {
    dispatchEvent(ev: { type: string; detail?: any }) {
      dispatchedEvents.push({ type: ev.type, detail: ev.detail });
      return true;
    },
  },
  configurable: true,
  writable: true,
});

import {
  resetRffmIndexedDbConnectionForTests,
  RffmIdbTxBatchOp,
  SCOUTING_PLAYERS_META_STORE,
  SCOUTING_PLAYERS_STORE,
  setRffmIndexedDbDriverForTests,
} from './fileStorage';
import {
  computeScoutingPlayersChecksum,
  deleteScoutingLocalPlayer,
  ensureScoutingPlayersHydrated,
  getScoutingLocalPlayers,
  getScoutingPlayersStorageDiagnostics,
  hydrateScoutingLocalPlayersFromIndexedDb,
  isScoutingPlayersHydrated,
  resetScoutingPlayersMemoryCacheForTests,
  SCOUTING_LOCAL_PLAYERS_LEGACY_KEY,
  SCOUTING_META_KEY,
  SCOUTING_PLAYERS_UPDATED_EVENT,
  updateScoutingPlayerStatus,
  upsertScoutingLocalPlayer,
} from './scoutingPlayersStore';
import { filterScoutingPlayers } from './playersFilter';
import { Player } from '@/types';

const SAMPLE_BASE64_PHOTO_1 = 'data:image/jpeg;base64,' + 'A'.repeat(180_000);
const SAMPLE_BASE64_PHOTO_2 = 'data:image/jpeg;base64,' + 'B'.repeat(220_000);
const SAMPLE_BASE64_PHOTO_3 = 'data:image/jpeg;base64,' + 'C'.repeat(160_000);

function createMockScoutingPlayers(): Player[] {
  return [
    {
      id: 'p-1',
      nombre: 'Laura',
      apellidos: 'Gómez Ruiz',
      dorsal: '9',
      anio_nacimiento: 2006,
      posicion: 'Delantera Centro',
      lateralidad: 'Diestra',
      club_actual: 'UD La Poveda',
      estado: 'Fichado',
      equipo_asignado: 'SENIOR FEMENINO',
      potencial: 4,
      observaciones: 'Muy rápida al espacio y buen golpeo con ambas piernas.',
      foto_url: SAMPLE_BASE64_PHOTO_1,
      fecha_registro: '2026-09-10',
      attributes: [
        { atributo: 'Velocidad', valor: 88 },
        { atributo: 'Finalización', valor: 85 },
        { atributo: 'Físico', valor: 79 },
      ],
      created_at: '2026-09-10T10:00:00.000Z',
    } as any,
    {
      id: 'p-2',
      nombre: 'Carla',
      apellidos: 'Martínez Soler',
      dorsal: '6',
      anio_nacimiento: 2008,
      posicion: 'Mediocentro',
      lateralidad: 'Zurda',
      club_actual: 'CD Arganda',
      estado: 'Interesa',
      equipo_asignado: 'CADETE A',
      potencial: 5,
      observaciones: 'Gran visión de juego entre líneas.',
      foto_url: SAMPLE_BASE64_PHOTO_2,
      fecha_registro: '2026-09-12',
      attributes: [
        { atributo: 'Pase', valor: 91 },
        { atributo: 'Visión', valor: 90 },
      ],
      created_at: '2026-09-12T10:00:00.000Z',
    } as any,
    {
      id: 'p-3',
      nombre: 'Sofía',
      apellidos: 'Navarro López',
      dorsal: '1',
      anio_nacimiento: 2009,
      posicion: 'Portero',
      lateralidad: 'Diestra',
      club_actual: 'Rivas FC',
      estado: 'En seguimiento',
      equipo_asignado: 'INFANTIL B',
      potencial: 4,
      observaciones: 'Buen juego aéreo y reflejos bajo palos.',
      foto_url: SAMPLE_BASE64_PHOTO_3,
      fecha_registro: '2026-09-15',
      attributes: [
        { atributo: 'Reflejos', valor: 87 },
        { atributo: 'Colocación', valor: 84 },
      ],
      created_at: '2026-09-15T10:00:00.000Z',
    } as any,
  ];
}

interface AtomicIdbMockControl {
  playersStore: Map<string, any>;
  metaStore: Map<string, any>;
  putLog: Array<{ storeName: string; key: string }>;
  failNextBatchWithError: Error | null;
  failNextGetAllWithError: Error | null;
  corruptMetaOnNextBatch: boolean;
  batchDelayMs: number;
  resetPutLog: () => void;
}

function createAtomicMockIdb(options?: { available?: boolean }): AtomicIdbMockControl {
  const playersStore = new Map<string, any>();
  const metaStore = new Map<string, any>();
  const putLog: Array<{ storeName: string; key: string }> = [];

  const control: AtomicIdbMockControl = {
    playersStore,
    metaStore,
    putLog,
    failNextBatchWithError: null,
    failNextGetAllWithError: null,
    corruptMetaOnNextBatch: false,
    batchDelayMs: 0,
    resetPutLog: () => {
      putLog.length = 0;
    },
  };

  const getStore = (storeName: string) => {
    if (storeName === SCOUTING_PLAYERS_STORE) return playersStore;
    if (storeName === SCOUTING_PLAYERS_META_STORE) return metaStore;
    throw new Error(`Unexpected IDB store: ${storeName}`);
  };

  const getRecordKey = (storeName: string, record: any) =>
    storeName === SCOUTING_PLAYERS_STORE ? String(record.id) : String(record.metaKey);

  setRffmIndexedDbDriverForTests({
    isAvailable: () => options?.available ?? true,
    get: async (storeName, key) => {
      const val = getStore(storeName).get(key);
      return val ? JSON.parse(JSON.stringify(val)) : null;
    },
    getAll: async (storeName) => {
      if (control.failNextGetAllWithError) {
        const err = control.failNextGetAllWithError;
        control.failNextGetAllWithError = null;
        throw err;
      }
      return Array.from(getStore(storeName).values()).map((v) => JSON.parse(JSON.stringify(v)));
    },
    put: async (storeName, record: any) => {
      const cloned = JSON.parse(JSON.stringify(record));
      const key = getRecordKey(storeName, cloned);
      putLog.push({ storeName, key });
      getStore(storeName).set(key, cloned);
    },
    delete: async (storeName, key) => {
      getStore(storeName).delete(key);
    },
    runBatchTransaction: async (_storeNames: string[], ops: RffmIdbTxBatchOp[]) => {
      if (control.batchDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, control.batchDelayMs));
      }
      // Snapshot before applying any operation so failures roll back atomically
      const playersSnapshot = new Map(
        Array.from(playersStore.entries()).map(([k, v]) => [k, JSON.parse(JSON.stringify(v))])
      );
      const metaSnapshot = new Map(
        Array.from(metaStore.entries()).map(([k, v]) => [k, JSON.parse(JSON.stringify(v))])
      );

      try {
        if (control.failNextBatchWithError) {
          const err = control.failNextBatchWithError;
          control.failNextBatchWithError = null;
          throw err;
        }
        for (const op of ops) {
          const store = getStore(op.storeName);
          if (op.type === 'put') {
            const cloned = JSON.parse(JSON.stringify(op.record));
            if (control.corruptMetaOnNextBatch && op.storeName === SCOUTING_PLAYERS_META_STORE) {
              cloned.checksum = 'corrupted_checksum_value';
            }
            const key = getRecordKey(op.storeName, cloned);
            putLog.push({ storeName: op.storeName, key });
            store.set(key, cloned);
          } else if (op.type === 'delete' && op.key !== undefined) {
            store.delete(op.key);
          }
        }
        control.corruptMetaOnNextBatch = false;
      } catch (err) {
        // Atomic rollback in IDB
        playersStore.clear();
        playersSnapshot.forEach((v, k) => playersStore.set(k, v));
        metaStore.clear();
        metaSnapshot.forEach((v, k) => metaStore.set(k, v));
        throw err;
      }
    },
  });

  return control;
}

beforeEach(() => {
  memoryLocalStore.clear();
  dispatchedEvents.length = 0;
  forceLocalStorageQuotaError = false;
  resetRffmIndexedDbConnectionForTests();
  resetScoutingPlayersMemoryCacheForTests();
});

afterEach(() => {
  forceLocalStorageQuotaError = false;
  resetRffmIndexedDbConnectionForTests();
  resetScoutingPlayersMemoryCacheForTests();
});

test('1. Migración íntegra de localStorage a IndexedDB con verificación por recuento y checksum antes de liberar cuota', async () => {
  const idb = createAtomicMockIdb();
  const initialPlayers = createMockScoutingPlayers();
  const expectedChecksum = computeScoutingPlayersChecksum(initialPlayers);

  mockLocalStorage.setItem(SCOUTING_LOCAL_PLAYERS_LEGACY_KEY, JSON.stringify(initialPlayers));

  // Even if localStorage quota is completely exhausted for setItem, migration to IDB succeeds cleanly
  forceLocalStorageQuotaError = true;

  const migrationResult = await hydrateScoutingLocalPlayersFromIndexedDb();
  assert.equal(migrationResult.verified, true);
  assert.equal(migrationResult.migratedCount, 3);
  assert.equal(migrationResult.hydratedCount, 3);
  assert.equal(migrationResult.checksum, expectedChecksum);
  assert.equal(migrationResult.legacyRemoved, true);

  // Legacy heavy key was removed from localStorage ONLY after IDB verification succeeded
  assert.equal(mockLocalStorage.getItem(SCOUTING_LOCAL_PLAYERS_LEGACY_KEY), null);

  // IDB stores contain exact records + metadata
  assert.equal(idb.playersStore.size, 3);
  const storedMeta = idb.metaStore.get(SCOUTING_META_KEY);
  assert.equal(storedMeta.count, 3);
  assert.equal(storedMeta.checksum, expectedChecksum);
  assert.equal(storedMeta.migratedFromLocalStorage, true);

  // Base64 photos, attributes, and observations are 100% intact
  const hydrated = getScoutingLocalPlayers();
  assert.equal(hydrated.length, 3);
  assert.equal(hydrated.find((p) => p.id === 'p-1')?.foto_url, SAMPLE_BASE64_PHOTO_1);
  assert.equal(hydrated.find((p) => p.id === 'p-2')?.foto_url, SAMPLE_BASE64_PHOTO_2);
  assert.equal(hydrated.find((p) => p.id === 'p-3')?.foto_url, SAMPLE_BASE64_PHOTO_3);
  assert.equal(hydrated.find((p) => p.id === 'p-1')?.attributes?.length, 3);
  assert.equal(
    hydrated.find((p) => p.id === 'p-1')?.observaciones,
    'Muy rápida al espacio y buen golpeo con ambas piernas.'
  );
  assert.ok(dispatchedEvents.some((e) => e.type === SCOUTING_PLAYERS_UPDATED_EVENT));
});

test('2. Si la verificación de migración falla, localStorage legado NO se borra y no se pierde ningún dato', async () => {
  const idb = createAtomicMockIdb();
  idb.corruptMetaOnNextBatch = true;

  const initialPlayers = createMockScoutingPlayers();
  mockLocalStorage.setItem(SCOUTING_LOCAL_PLAYERS_LEGACY_KEY, JSON.stringify(initialPlayers));

  const res = await hydrateScoutingLocalPlayersFromIndexedDb();
  assert.equal(res.verified, false);
  assert.equal(res.legacyRemoved, false);

  // Legacy key must remain intact in localStorage
  const rawLegacy = mockLocalStorage.getItem(SCOUTING_LOCAL_PLAYERS_LEGACY_KEY);
  assert.ok(rawLegacy, 'Legacy localStorage key MUST NOT be deleted if verification fails');
  assert.equal(JSON.parse(rawLegacy!).length, 3);
});

test('3. Cambios de estado (Fichado -> Interesa -> En seguimiento -> Fichado), escritura quirúrgica y persistencia tras recarga', async () => {
  const idb = createAtomicMockIdb();
  const initialPlayers = createMockScoutingPlayers();
  mockLocalStorage.setItem(SCOUTING_LOCAL_PLAYERS_LEGACY_KEY, JSON.stringify(initialPlayers));

  await hydrateScoutingLocalPlayersFromIndexedDb();
  // Activate quota error on localStorage so any unintended localStorage.setItem rewrite would fail immediately
  forceLocalStorageQuotaError = true;

  const target = getScoutingLocalPlayers().find((p) => p.id === 'p-1')!;
  assert.equal(target.estado, 'Fichado');

  // Transition 1: Fichado -> Interesa
  idb.resetPutLog();
  const res1 = await updateScoutingPlayerStatus(target, 'Interesa');
  assert.equal(res1.ok, true);
  assert.equal(res1.persistedToIdb, true);
  assert.equal(res1.player?.estado, 'Interesa');
  assert.deepEqual(idb.putLog, [
    { storeName: SCOUTING_PLAYERS_STORE, key: 'p-1' },
    { storeName: SCOUTING_PLAYERS_META_STORE, key: SCOUTING_META_KEY },
  ]);

  // Transition 2: Interesa -> En seguimiento
  idb.resetPutLog();
  const res2 = await updateScoutingPlayerStatus(res1.player!, 'En seguimiento');
  assert.equal(res2.ok, true);
  assert.equal(res2.player?.estado, 'En seguimiento');
  assert.deepEqual(idb.putLog, [
    { storeName: SCOUTING_PLAYERS_STORE, key: 'p-1' },
    { storeName: SCOUTING_PLAYERS_META_STORE, key: SCOUTING_META_KEY },
  ]);

  // Transition 3: En seguimiento -> Fichado
  idb.resetPutLog();
  const res3 = await updateScoutingPlayerStatus(res2.player!, 'Fichado');
  assert.equal(res3.ok, true);
  assert.equal(res3.player?.estado, 'Fichado');
  assert.deepEqual(idb.putLog, [
    { storeName: SCOUTING_PLAYERS_STORE, key: 'p-1' },
    { storeName: SCOUTING_PLAYERS_META_STORE, key: SCOUTING_META_KEY },
  ]);

  // Simulate full app reload (clear in-memory cache; legacy localStorage is already gone)
  resetScoutingPlayersMemoryCacheForTests();
  assert.equal(getScoutingLocalPlayers().length, 0);

  const reloaded = await hydrateScoutingLocalPlayersFromIndexedDb();
  assert.equal(reloaded.hydratedCount, 3);
  assert.equal(reloaded.verified, true);

  const afterReload = getScoutingLocalPlayers();
  const p1Reloaded = afterReload.find((p) => p.id === 'p-1')!;
  const p2Reloaded = afterReload.find((p) => p.id === 'p-2')!;
  assert.equal(p1Reloaded.estado, 'Fichado');
  assert.equal(p1Reloaded.equipo_asignado, 'SENIOR FEMENINO');
  assert.equal(p1Reloaded.foto_url, SAMPLE_BASE64_PHOTO_1);
  assert.equal(p1Reloaded.attributes?.length, 3);
  assert.equal(
    p1Reloaded.observaciones,
    'Muy rápida al espacio y buen golpeo con ambas piernas.'
  );
  assert.equal(p2Reloaded.foto_url, SAMPLE_BASE64_PHOTO_2);

  const diag = await getScoutingPlayersStorageDiagnostics();
  assert.equal(diag.idbCount, 3);
  assert.equal(diag.legacyStillPresent, false);
  assert.equal(diag.meta?.checksum, diag.checksum);
});

test('4. Fallo simulado de escritura (QuotaExceededError / AbortError) hace rollback atómico con 0 pérdida de datos', async () => {
  const idb = createAtomicMockIdb();
  const initialPlayers = createMockScoutingPlayers();
  mockLocalStorage.setItem(SCOUTING_LOCAL_PLAYERS_LEGACY_KEY, JSON.stringify(initialPlayers));
  await hydrateScoutingLocalPlayersFromIndexedDb();

  const beforeChecksum = computeScoutingPlayersChecksum(getScoutingLocalPlayers());
  const p1Before = getScoutingLocalPlayers().find((p) => p.id === 'p-1')!;

  // Simulate QuotaExceededError in IndexedDB batch transaction
  idb.failNextBatchWithError = new DOMException('Simulated IDB QuotaExceededError', 'QuotaExceededError');
  const failedStatusRes = await updateScoutingPlayerStatus(p1Before, 'Rechazado');
  assert.equal(failedStatusRes.ok, false);
  assert.ok(failedStatusRes.error);

  // Memory cache AND IDB must both remain 100% unchanged
  assert.equal(getScoutingLocalPlayers().find((p) => p.id === 'p-1')?.estado, 'Fichado');
  assert.equal(idb.playersStore.get('p-1')?.estado, 'Fichado');
  assert.equal(computeScoutingPlayersChecksum(getScoutingLocalPlayers()), beforeChecksum);

  // Simulate AbortError on upsertScoutingLocalPlayer (e.g. editing observations/photo)
  idb.failNextBatchWithError = new DOMException('Simulated IDB AbortError', 'AbortError');
  const failedUpsertRes = await upsertScoutingLocalPlayer({
    ...p1Before,
    observaciones: 'Texto que no debe guardarse si aborta',
    foto_url: '',
  });
  assert.equal(failedUpsertRes.ok, false);
  assert.equal(
    getScoutingLocalPlayers().find((p) => p.id === 'p-1')?.observaciones,
    'Muy rápida al espacio y buen golpeo con ambas piernas.'
  );
  assert.equal(getScoutingLocalPlayers().find((p) => p.id === 'p-1')?.foto_url, SAMPLE_BASE64_PHOTO_1);
  assert.equal(idb.playersStore.get('p-1')?.foto_url, SAMPLE_BASE64_PHOTO_1);
});

test('5. Compatibilidad total con los filtros de JUGADORES (filterScoutingPlayers) tras cambios de estado y recarga', async () => {
  createAtomicMockIdb();
  const initialPlayers = createMockScoutingPlayers();
  mockLocalStorage.setItem(SCOUTING_LOCAL_PLAYERS_LEGACY_KEY, JSON.stringify(initialPlayers));
  await hydrateScoutingLocalPlayersFromIndexedDb();

  // Change p-1 (SENIOR FEMENINO) from Fichado -> Interesa
  const p1 = getScoutingLocalPlayers().find((p) => p.id === 'p-1')!;
  const res = await updateScoutingPlayerStatus(p1, 'Interesa');
  assert.equal(res.ok, true);

  // Reload from IndexedDB
  resetScoutingPlayersMemoryCacheForTests();
  await hydrateScoutingLocalPlayersFromIndexedDb();

  const currentPlayers = getScoutingLocalPlayers();

  // Filter: ESTADO = Fichado -> must NOT include p-1 anymore
  const onlyFichado = filterScoutingPlayers(currentPlayers, {
    status: 'Fichado',
  });
  assert.equal(onlyFichado.length, 0);

  // Filter: ESTADO = Interesa -> must include p-1 and p-2
  const interesaPlayers = filterScoutingPlayers(currentPlayers, {
    status: 'Interesa',
  });
  assert.deepEqual(
    interesaPlayers.map((p) => p.id).sort(),
    ['p-1', 'p-2']
  );

  // Combined AND Filter: ESTADO = Interesa + EQUIPO = SENIOR FEMENINO -> strictly p-1
  const interesaSeniorFem = filterScoutingPlayers(currentPlayers, {
    status: 'Interesa',
    equipoAsignado: 'SENIOR FEMENINO',
  });
  assert.deepEqual(
    interesaSeniorFem.map((p) => p.id),
    ['p-1']
  );
});

test('6. Dos cambios de estado simultáneos en jugadoras diferentes se serializan sin pérdida ni desfase de checksum', async () => {
  const idb = createAtomicMockIdb();
  const initialPlayers = createMockScoutingPlayers();
  mockLocalStorage.setItem(SCOUTING_LOCAL_PLAYERS_LEGACY_KEY, JSON.stringify(initialPlayers));
  await hydrateScoutingLocalPlayersFromIndexedDb();

  idb.batchDelayMs = 10;
  const p1 = getScoutingLocalPlayers().find((p) => p.id === 'p-1')!;
  const p2 = getScoutingLocalPlayers().find((p) => p.id === 'p-2')!;

  const [res1, res2] = await Promise.all([
    updateScoutingPlayerStatus(p1, 'Interesa'),
    updateScoutingPlayerStatus(p2, 'Fichado'),
  ]);

  assert.equal(res1.ok, true);
  assert.equal(res2.ok, true);

  const inMemory = getScoutingLocalPlayers();
  assert.equal(inMemory.find((p) => p.id === 'p-1')?.estado, 'Interesa');
  assert.equal(inMemory.find((p) => p.id === 'p-2')?.estado, 'Fichado');
  assert.equal(idb.playersStore.get('p-1')?.estado, 'Interesa');
  assert.equal(idb.playersStore.get('p-2')?.estado, 'Fichado');

  const diag = await getScoutingPlayersStorageDiagnostics();
  assert.equal(diag.memoryCount, 3);
  assert.equal(diag.idbCount, 3);
  assert.equal(diag.meta?.count, 3);
  assert.equal(diag.meta?.checksum, diag.checksum);
  assert.equal(diag.checksum, computeScoutingPlayersChecksum(inMemory));

  // Verify persistence across reload
  resetScoutingPlayersMemoryCacheForTests();
  await hydrateScoutingLocalPlayersFromIndexedDb();
  const reloaded = getScoutingLocalPlayers();
  assert.equal(reloaded.find((p) => p.id === 'p-1')?.estado, 'Interesa');
  assert.equal(reloaded.find((p) => p.id === 'p-2')?.estado, 'Fichado');
  assert.equal(reloaded.find((p) => p.id === 'p-1')?.foto_url, SAMPLE_BASE64_PHOTO_1);
});

test('7. Dos ediciones simultáneas (y fallo en una sin bloquear la cola) conservan todos los cambios y checksum coherente', async () => {
  const idb = createAtomicMockIdb();
  const initialPlayers = createMockScoutingPlayers();
  mockLocalStorage.setItem(SCOUTING_LOCAL_PLAYERS_LEGACY_KEY, JSON.stringify(initialPlayers));
  await hydrateScoutingLocalPlayersFromIndexedDb();

  idb.batchDelayMs = 10;
  const p1 = getScoutingLocalPlayers().find((p) => p.id === 'p-1')!;
  const p2 = getScoutingLocalPlayers().find((p) => p.id === 'p-2')!;
  const p3 = getScoutingLocalPlayers().find((p) => p.id === 'p-3')!;

  const [edit1, edit2] = await Promise.all([
    upsertScoutingLocalPlayer({ ...p1, dorsal: '99', observaciones: 'Edición concurrente 1' }),
    upsertScoutingLocalPlayer({ ...p2, equipo_asignado: 'SENIOR FEMENINO', observaciones: 'Edición concurrente 2' }),
  ]);

  assert.equal(edit1.ok, true);
  assert.equal(edit2.ok, true);

  // Now simulate a failed write followed immediately by another valid queued write
  idb.failNextBatchWithError = new DOMException('Transient batch failure', 'AbortError');
  const [failedEdit, recoveredEdit] = await Promise.all([
    upsertScoutingLocalPlayer({ ...p3, observaciones: 'No debe persistir' }),
    upsertScoutingLocalPlayer({ ...p3, dorsal: '13', observaciones: 'Sí debe persistir tras fallo previo' }),
  ]);

  assert.equal(failedEdit.ok, false);
  assert.equal(recoveredEdit.ok, true);

  const mem = getScoutingLocalPlayers();
  assert.equal(mem.find((p) => p.id === 'p-1')?.dorsal, '99');
  assert.equal(mem.find((p) => p.id === 'p-2')?.equipo_asignado, 'SENIOR FEMENINO');
  assert.equal(mem.find((p) => p.id === 'p-3')?.dorsal, '13');
  assert.equal(mem.find((p) => p.id === 'p-3')?.observaciones, 'Sí debe persistir tras fallo previo');

  const diag = await getScoutingPlayersStorageDiagnostics();
  assert.equal(diag.meta?.checksum, diag.checksum);
  assert.equal(diag.checksum, computeScoutingPlayersChecksum(mem));
});

test('8. Creación y edición concurrentes mantienen ambos registros, filtros activos y checksum coherente', async () => {
  const idb = createAtomicMockIdb();
  const initialPlayers = createMockScoutingPlayers();
  mockLocalStorage.setItem(SCOUTING_LOCAL_PLAYERS_LEGACY_KEY, JSON.stringify(initialPlayers));
  await hydrateScoutingLocalPlayersFromIndexedDb();

  idb.batchDelayMs = 10;
  const p2 = getScoutingLocalPlayers().find((p) => p.id === 'p-2')!;
  const newPlayer: Player = {
    id: 'p-4-new',
    nombre: 'Elena',
    apellidos: 'Vega Torres',
    posicion: 'Extremo Derecha',
    estado: 'Interesa',
    equipo_asignado: 'SENIOR FEMENINO',
    potencial: 4,
    foto_url: SAMPLE_BASE64_PHOTO_1,
    observaciones: 'Alta concurrente',
    fecha_registro: '2026-10-01',
    attributes: [{ atributo: 'Velocidad', valor: 90 }],
  } as any;

  const [createRes, editRes] = await Promise.all([
    upsertScoutingLocalPlayer(newPlayer, { prependIfNew: true }),
    upsertScoutingLocalPlayer({ ...p2, estado: 'Fichado', equipo_asignado: 'CADETE A' }),
  ]);

  assert.equal(createRes.ok, true);
  assert.equal(editRes.ok, true);

  const mem = getScoutingLocalPlayers();
  assert.equal(mem.length, 4);
  assert.equal(mem.find((p) => p.id === 'p-4-new')?.observaciones, 'Alta concurrente');
  assert.equal(mem.find((p) => p.id === 'p-2')?.estado, 'Fichado');

  const diag = await getScoutingPlayersStorageDiagnostics();
  assert.equal(diag.idbCount, 4);
  assert.equal(diag.meta?.count, 4);
  assert.equal(diag.meta?.checksum, diag.checksum);

  // Verify filter compatibility after reload
  resetScoutingPlayersMemoryCacheForTests();
  await hydrateScoutingLocalPlayersFromIndexedDb();
  const reloaded = getScoutingLocalPlayers();
  const seniorInteresa = filterScoutingPlayers(reloaded, {
    status: 'Interesa',
    equipoAsignado: 'SENIOR FEMENINO',
  });
  assert.deepEqual(
    seniorInteresa.map((p) => p.id),
    ['p-4-new']
  );
  const cadeteFichado = filterScoutingPlayers(reloaded, {
    status: 'Fichado',
    equipoAsignado: 'CADETE A',
  });
  assert.deepEqual(
    cadeteFichado.map((p) => p.id),
    ['p-2']
  );
});

test('9 & 10. Eliminación (concurrente con edición y verificada en listados) borra de IDB y memoria sin afectar fotos ajenas ni tombstones', async () => {
  const idb = createAtomicMockIdb();
  const initialPlayers = createMockScoutingPlayers();
  mockLocalStorage.setItem(SCOUTING_LOCAL_PLAYERS_LEGACY_KEY, JSON.stringify(initialPlayers));
  await hydrateScoutingLocalPlayersFromIndexedDb();

  // Keep a tombstone intact to verify deleteScoutingLocalPlayer does not wipe tombstones
  mockLocalStorage.setItem('scouting_deleted_players', JSON.stringify(['p-2']));

  idb.batchDelayMs = 10;
  const p1 = getScoutingLocalPlayers().find((p) => p.id === 'p-1')!;
  const p2 = getScoutingLocalPlayers().find((p) => p.id === 'p-2')!;

  const [delRes, editRes] = await Promise.all([
    deleteScoutingLocalPlayer({ id: p2.id, nombre: p2.nombre, apellidos: p2.apellidos }),
    upsertScoutingLocalPlayer({ ...p1, observaciones: 'Observación actualizada durante baja ajena' }),
  ]);

  assert.equal(delRes.ok, true);
  assert.equal(editRes.ok, true);

  // Deleted player is gone from IDB, memoryPlayers, and any active listing/filter
  assert.equal(idb.playersStore.has('p-2'), false);
  const active = getScoutingLocalPlayers();
  assert.equal(active.some((p) => p.id === 'p-2'), false);
  assert.equal(active.length, 2);

  // Other players' photos and updates remain intact
  assert.equal(active.find((p) => p.id === 'p-1')?.foto_url, SAMPLE_BASE64_PHOTO_1);
  assert.equal(
    active.find((p) => p.id === 'p-1')?.observaciones,
    'Observación actualizada durante baja ajena'
  );
  assert.equal(active.find((p) => p.id === 'p-3')?.foto_url, SAMPLE_BASE64_PHOTO_3);

  // Existing tombstone remains preserved
  assert.deepEqual(JSON.parse(mockLocalStorage.getItem('scouting_deleted_players') || '[]'), ['p-2']);

  // Filters must not surface deleted player
  const interesaAfterDelete = filterScoutingPlayers(active, { status: 'Interesa' });
  assert.equal(interesaAfterDelete.length, 0);

  // Checksum & count coherence + persistence across reload
  const diag = await getScoutingPlayersStorageDiagnostics();
  assert.equal(diag.idbCount, 2);
  assert.equal(diag.meta?.count, 2);
  assert.equal(diag.meta?.checksum, diag.checksum);

  resetScoutingPlayersMemoryCacheForTests();
  await hydrateScoutingLocalPlayersFromIndexedDb();
  const afterReload = getScoutingLocalPlayers();
  assert.equal(afterReload.length, 2);
  assert.equal(afterReload.some((p) => p.id === 'p-2'), false);
  assert.equal(
    afterReload.find((p) => p.id === 'p-1')?.observaciones,
    'Observación actualizada durante baja ajena'
  );

  // Concurrent edit + delete on the SAME player serializes deterministically with consistent checksum
  const p3 = afterReload.find((p) => p.id === 'p-3')!;
  const [sameEdit, sameDel] = await Promise.all([
    upsertScoutingLocalPlayer({ ...p3, observaciones: 'Editada antes de borrar' }),
    deleteScoutingLocalPlayer({ id: p3.id }),
  ]);
  assert.equal(sameEdit.ok, true);
  assert.equal(sameDel.ok, true);
  assert.equal(getScoutingLocalPlayers().some((p) => p.id === 'p-3'), false);
  const diagAfterSame = await getScoutingPlayersStorageDiagnostics();
  assert.equal(diagAfterSame.idbCount, 1);
  assert.equal(diagAfterSame.meta?.checksum, diagAfterSame.checksum);
});

test('11. Reintento de hidratación tras fallo temporal de apertura de IndexedDB recupera los datos completos', async () => {
  const idb = createAtomicMockIdb();
  const initialPlayers = createMockScoutingPlayers();
  mockLocalStorage.setItem(SCOUTING_LOCAL_PLAYERS_LEGACY_KEY, JSON.stringify(initialPlayers));
  await hydrateScoutingLocalPlayersFromIndexedDb();

  // Simulate reload where IDB fails transiently on first open/getAll (e.g. blocked upgrade)
  resetScoutingPlayersMemoryCacheForTests();
  idb.failNextGetAllWithError = new Error('IndexedDB upgrade blocked by another open tab');

  const firstAttempt = await hydrateScoutingLocalPlayersFromIndexedDb();
  assert.equal(firstAttempt.verified, false);
  assert.equal(isScoutingPlayersHydrated(), false, 'Transient failure must NOT mark hydrationCompleted=true');
  assert.equal(getScoutingLocalPlayers().length, 0);

  // Now IDB recovers -> retry via ensureScoutingPlayersHydrated() succeeds with all records & photos
  const retriedPlayers = await ensureScoutingPlayersHydrated();
  assert.equal(isScoutingPlayersHydrated(), true);
  assert.equal(retriedPlayers.length, 3);
  assert.equal(retriedPlayers.find((p) => p.id === 'p-1')?.foto_url, SAMPLE_BASE64_PHOTO_1);
  assert.equal(retriedPlayers.find((p) => p.id === 'p-2')?.estado, 'Interesa');

  const diag = await getScoutingPlayersStorageDiagnostics();
  assert.equal(diag.hydrated, true);
  assert.equal(diag.meta?.checksum, diag.checksum);
});

