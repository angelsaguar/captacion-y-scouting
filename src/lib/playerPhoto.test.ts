import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  resetRffmIndexedDbConnectionForTests,
  RffmIdbTxBatchOp,
  SCOUTING_PLAYERS_META_STORE,
  SCOUTING_PLAYERS_STORE,
  setRffmIndexedDbDriverForTests,
} from './fileStorage';
import {
  resizeDimensionsProportionally,
  resolvePlayerPhotoUrlForSave,
} from './playerPhoto';
import {
  ensureScoutingPlayersHydrated,
  getScoutingLocalPlayers,
  resetScoutingPlayersMemoryCacheForTests,
  SCOUTING_PLAYERS_UPDATED_EVENT,
  upsertScoutingLocalPlayer,
} from './scoutingPlayersStore';

function setupBrowserEnv() {
  const localMap = new Map<string, string>();
  const dispatchedEvents: Array<{ type: string; detail?: any }> = [];

  (globalThis as any).localStorage = {
    getItem: (k: string) => (localMap.has(k) ? localMap.get(k)! : null),
    setItem: (k: string, v: string) => {
      localMap.set(k, String(v));
    },
    removeItem: (k: string) => {
      localMap.delete(k);
    },
    clear: () => localMap.clear(),
    key: (i: number) => Array.from(localMap.keys())[i] ?? null,
    get length() {
      return localMap.size;
    },
  };

  class MockCustomEvent {
    type: string;
    detail: any;
    constructor(type: string, init?: { detail?: any }) {
      this.type = type;
      this.detail = init?.detail;
    }
  }
  (globalThis as any).CustomEvent = MockCustomEvent;

  (globalThis as any).window = {
    localStorage: (globalThis as any).localStorage,
    dispatchEvent: (evt: any) => {
      dispatchedEvents.push({ type: evt.type, detail: evt.detail });
      return true;
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  return { localMap, dispatchedEvents };
}

function setupMockIdbDriver() {
  const playersStore = new Map<string, any>();
  const metaStore = new Map<string, any>();

  const getStore = (storeName: string) => {
    if (storeName === SCOUTING_PLAYERS_STORE) return playersStore;
    if (storeName === SCOUTING_PLAYERS_META_STORE) return metaStore;
    throw new Error(`Unexpected IDB store: ${storeName}`);
  };

  const getRecordKey = (storeName: string, record: any) =>
    storeName === SCOUTING_PLAYERS_STORE ? String(record.id) : String(record.metaKey);

  setRffmIndexedDbDriverForTests({
    isAvailable: () => true,
    get: async (storeName, key) => {
      const val = getStore(storeName).get(key);
      return val ? JSON.parse(JSON.stringify(val)) : null;
    },
    getAll: async (storeName) =>
      Array.from(getStore(storeName).values()).map((v) => JSON.parse(JSON.stringify(v))),
    put: async (storeName, record: any) => {
      const cloned = JSON.parse(JSON.stringify(record));
      getStore(storeName).set(getRecordKey(storeName, cloned), cloned);
    },
    delete: async (storeName, key) => {
      getStore(storeName).delete(key);
    },
    runBatchTransaction: async (_storeNames: string[], ops: RffmIdbTxBatchOp[]) => {
      for (const op of ops) {
        const store = getStore(op.storeName);
        if (op.type === 'put') {
          const cloned = JSON.parse(JSON.stringify(op.record));
          store.set(getRecordKey(op.storeName, cloned), cloned);
        } else if (op.type === 'delete' && op.key !== undefined) {
          store.delete(op.key);
        }
      }
    },
  });

  return { playersStore, metaStore };
}

afterEach(() => {
  setRffmIndexedDbDriverForTests(null);
  resetRffmIndexedDbConnectionForTests();
  resetScoutingPlayersMemoryCacheForTests();
});

function makeFakeFile(name: string): File {
  return { name, size: 1024, type: 'image/jpeg' } as unknown as File;
}

test('resizeDimensionsProportionally scales within 350x350 while keeping aspect ratio', () => {
  assert.deepEqual(resizeDimensionsProportionally(700, 350), { width: 350, height: 175 });
  assert.deepEqual(resizeDimensionsProportionally(350, 700), { width: 175, height: 350 });
  assert.deepEqual(resizeDimensionsProportionally(200, 150), { width: 200, height: 150 });
});

test('resolvePlayerPhotoUrlForSave handles gallery upload, local Base64 fallback, preservation, URL paste, and removal', async () => {
  const file = makeFakeFile('avatar.jpg');
  const fakeDataUrl = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';

  // 1. Local mode (Supabase not configured) -> uses optimized Base64 even if stub storage exists
  const localRes = await resolvePlayerPhotoUrlForSave({
    photo: file,
    fotoUrl: fakeDataUrl,
    supabaseConfigured: false,
    optimizeFileFn: async () => fakeDataUrl,
    storageClient: {
      from: () => ({
        upload: async () => ({ data: { path: 'player-photos/stub.jpg' }, error: null }),
        getPublicUrl: (p: string) => ({ data: { publicUrl: p } }),
      }),
    },
  });
  assert.deepEqual(localRes, { fotoUrl: fakeDataUrl, source: 'base64' });

  // 2. Remote Supabase configured and upload succeeds -> returns HTTPS publicUrl
  const storageRes = await resolvePlayerPhotoUrlForSave({
    photo: file,
    fotoUrl: fakeDataUrl,
    supabaseConfigured: true,
    optimizeFileFn: async () => fakeDataUrl,
    storageClient: {
      from: () => ({
        upload: async () => ({ data: { path: 'player-photos/123.jpg' }, error: null }),
        getPublicUrl: () => ({ data: { publicUrl: 'https://cdn.example.com/avatars/123.jpg' } }),
      }),
    },
  });
  assert.deepEqual(storageRes, {
    fotoUrl: 'https://cdn.example.com/avatars/123.jpg',
    source: 'storage',
  });

  // 3. Remote Supabase upload fails -> falls back to optimized Base64
  const fallbackRes = await resolvePlayerPhotoUrlForSave({
    photo: file,
    fotoUrl: '',
    supabaseConfigured: true,
    optimizeFileFn: async () => fakeDataUrl,
    storageClient: {
      from: () => ({
        upload: async () => ({ data: null, error: new Error('bucket denied') }),
      }),
    },
  });
  assert.deepEqual(fallbackRes, { fotoUrl: fakeDataUrl, source: 'base64' });

  // 4. Editing other fields without new file preserves existing Base64 or HTTPS URL
  assert.deepEqual(
    await resolvePlayerPhotoUrlForSave({ photo: null, fotoUrl: fakeDataUrl }),
    { fotoUrl: fakeDataUrl, source: 'base64' }
  );
  assert.deepEqual(
    await resolvePlayerPhotoUrlForSave({ photo: null, fotoUrl: '  https://example.com/p.png  ' }),
    { fotoUrl: 'https://example.com/p.png', source: 'url' }
  );

  // 5. Removing photo resolves null
  assert.deepEqual(
    await resolvePlayerPhotoUrlForSave({ photo: null, fotoUrl: '' }),
    { fotoUrl: null, source: 'empty' }
  );
});

test('scoutingPlayersStore + IndexedDB persists photo upload, substitution, unrelated field edits, URL paste, and removal', async () => {
  const { dispatchedEvents } = setupBrowserEnv();
  const { playersStore } = setupMockIdbDriver();
  resetScoutingPlayersMemoryCacheForTests();
  await ensureScoutingPlayersHydrated();

  const initialPhoto = 'data:image/jpeg;base64,INITIAL_PHOTO_DATA';
  const replacedPhoto = 'data:image/jpeg;base64,REPLACED_PHOTO_DATA';
  const pastedUrl = 'https://club.example.com/jugadoras/lucia.jpg';

  // Step 1: Save initial gallery photo from Plantilla / PlayerForm
  const save1 = await upsertScoutingLocalPlayer({
    id: 'pl-photo-1',
    nombre: 'Lucía',
    apellidos: 'Gómez',
    dorsal: '10',
    posicion: 'INTERIOR',
    estado: 'Fichado',
    equipo_asignado: 'SENIOR FEMENINO',
    foto_url: initialPhoto,
  });
  assert.equal(save1.ok, true);
  assert.equal(playersStore.get('pl-photo-1')?.foto_url, initialPhoto);
  assert.ok(dispatchedEvents.some((e) => e.type === SCOUTING_PLAYERS_UPDATED_EVENT));

  // Step 2: Edit unrelated fields (dorsal, telefono) while preserving existing photo
  const save2 = await upsertScoutingLocalPlayer({
    id: 'pl-photo-1',
    nombre: 'Lucía',
    apellidos: 'Gómez',
    dorsal: '8',
    telefono: '600112233',
    posicion: 'INTERIOR',
    estado: 'Fichado',
    equipo_asignado: 'SENIOR FEMENINO',
    foto_url: initialPhoto,
  });
  assert.equal(save2.ok, true);
  assert.equal(playersStore.get('pl-photo-1')?.dorsal, '8');
  assert.equal(playersStore.get('pl-photo-1')?.foto_url, initialPhoto);

  // Step 3: Substitute existing photo with a new gallery photo
  const save3 = await upsertScoutingLocalPlayer({
    id: 'pl-photo-1',
    nombre: 'Lucía',
    apellidos: 'Gómez',
    dorsal: '8',
    posicion: 'INTERIOR',
    estado: 'Fichado',
    equipo_asignado: 'SENIOR FEMENINO',
    foto_url: replacedPhoto,
  });
  assert.equal(save3.ok, true);

  // Simulate full reload and re-hydration from IndexedDB
  resetScoutingPlayersMemoryCacheForTests();
  const hydrated = await ensureScoutingPlayersHydrated();
  assert.equal(hydrated.find((p) => p.id === 'pl-photo-1')?.foto_url, replacedPhoto);

  // Step 4: Replace with pasted URL
  const save4 = await upsertScoutingLocalPlayer({
    id: 'pl-photo-1',
    nombre: 'Lucía',
    apellidos: 'Gómez',
    dorsal: '8',
    posicion: 'INTERIOR',
    estado: 'Fichado',
    equipo_asignado: 'SENIOR FEMENINO',
    foto_url: pastedUrl,
  });
  assert.equal(save4.ok, true);
  assert.equal(getScoutingLocalPlayers().find((p) => p.id === 'pl-photo-1')?.foto_url, pastedUrl);

  // Step 5: Remove photo
  const save5 = await upsertScoutingLocalPlayer({
    id: 'pl-photo-1',
    nombre: 'Lucía',
    apellidos: 'Gómez',
    dorsal: '8',
    posicion: 'INTERIOR',
    estado: 'Fichado',
    equipo_asignado: 'SENIOR FEMENINO',
    foto_url: '',
  });
  assert.equal(save5.ok, true);
  assert.equal(playersStore.get('pl-photo-1')?.foto_url, '');
});
