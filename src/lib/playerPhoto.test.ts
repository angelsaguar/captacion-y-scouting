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
  clampPhotoCropTransform,
  computeCoverRatios,
  computeSquareCropDrawRect,
  createDefaultPhotoCropTransform,
  getMaxPhotoPanOffsets,
  panOffsetToSliderPercent,
  PLAYER_PHOTO_MAX_ZOOM,
  PLAYER_PHOTO_MIN_ZOOM,
  PLAYER_PHOTO_OUTPUT_SIZE,
  resizeDimensionsProportionally,
  resolvePlayerPhotoUrlForSave,
  sliderPercentToPanOffset,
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

test('square crop geometry maintains aspect ratio, clamps pan/zoom without empty borders, and scales 1:1 to 350x350 output', () => {
  assert.equal(PLAYER_PHOTO_OUTPUT_SIZE, 350);

  // Portrait image (800x1200 -> 2:3)
  const portrait = { width: 800, height: 1200 };
  assert.deepEqual(computeCoverRatios(portrait.width, portrait.height), {
    ratioW: 1,
    ratioH: 1.5,
  });

  // At default zoom=1, horizontal pan is 0 and vertical pan allows sliding up/down +-0.25 of square side
  const bounds1x = getMaxPhotoPanOffsets(1, portrait);
  assert.equal(bounds1x.maxPanX, 0);
  assert.equal(bounds1x.maxPanY, 0.25);

  // Clamping excessive pan/zoom keeps image inside square frame with zero empty borders
  const clampedOver = clampPhotoCropTransform(
    { zoom: 5, panX: -99, panY: 99 },
    portrait
  );
  assert.equal(clampedOver.zoom, PLAYER_PHOTO_MAX_ZOOM);
  const boundsMax = getMaxPhotoPanOffsets(PLAYER_PHOTO_MAX_ZOOM, portrait);
  assert.equal(clampedOver.panX, -boundsMax.maxPanX);
  assert.equal(clampedOver.panY, boundsMax.maxPanY);

  const clampedUnder = clampPhotoCropTransform(
    { zoom: 0.2, panX: 0.5, panY: 0.5 },
    portrait
  );
  assert.equal(clampedUnder.zoom, PLAYER_PHOTO_MIN_ZOOM);
  assert.equal(clampedUnder.panX, 0);
  assert.equal(clampedUnder.panY, 0.25);

  // Shifting down (positive panY) brings the head into the upper visible frame without cutting it off
  const framed = { zoom: 1.6, panX: -0.1, panY: 0.35 };
  const previewRect = computeSquareCropDrawRect(framed, portrait, 100);
  const exportRect = computeSquareCropDrawRect(framed, portrait, PLAYER_PHOTO_OUTPUT_SIZE);

  // Aspect ratio preserved (no distortion)
  const previewAspect = previewRect.width / previewRect.height;
  const exportAspect = exportRect.width / exportRect.height;
  assert.ok(Math.abs(previewAspect - portrait.width / portrait.height) < 1e-9);
  assert.ok(Math.abs(exportAspect - portrait.width / portrait.height) < 1e-9);

  // Preview (0..100) and 350x350 canvas export match proportionally
  const scaleFactor = PLAYER_PHOTO_OUTPUT_SIZE / 100;
  assert.ok(Math.abs(exportRect.x - previewRect.x * scaleFactor) < 1e-6);
  assert.ok(Math.abs(exportRect.y - previewRect.y * scaleFactor) < 1e-6);
  assert.ok(Math.abs(exportRect.width - previewRect.width * scaleFactor) < 1e-6);
  assert.ok(Math.abs(exportRect.height - previewRect.height * scaleFactor) < 1e-6);

  // Square coverage invariant: rect always spans [0..350] completely (no blank margins)
  assert.ok(exportRect.x <= 1e-6);
  assert.ok(exportRect.y <= 1e-6);
  assert.ok(exportRect.x + exportRect.width >= PLAYER_PHOTO_OUTPUT_SIZE - 1e-6);
  assert.ok(exportRect.y + exportRect.height >= PLAYER_PHOTO_OUTPUT_SIZE - 1e-6);

  // Reset restores centered 1x framing
  const reset = createDefaultPhotoCropTransform();
  assert.deepEqual(reset, { zoom: 1, panX: 0, panY: 0 });
});

test('normalized horizontal/vertical slider helpers support full [-100, 100] movement, tiny zoom, axis independence, and zero empty margins', () => {
  // Portrait photo at tiny zoom (1.01x -> maxPanX = 0.005, previously snapped/stuck with step=0.005)
  const portrait = { width: 800, height: 1200 };
  const tinyZoom = 1.01;
  const boundsTiny = getMaxPhotoPanOffsets(tinyZoom, portrait);
  assert.ok(boundsTiny.maxPanX > 0.004 && boundsTiny.maxPanX < 0.006);

  // Moving horizontal slider across [-100, -50, 0, +50, +100] yields distinct panX values without snapping
  const sampledOffsets = [-100, -50, 0, 50, 100].map((pct) => {
    const panX = sliderPercentToPanOffset(pct, boundsTiny.maxPanX);
    assert.equal(panOffsetToSliderPercent(panX, boundsTiny.maxPanX), pct);
    return panX;
  });
  assert.ok(sampledOffsets[0] < sampledOffsets[1]);
  assert.ok(sampledOffsets[1] < sampledOffsets[2]);
  assert.equal(sampledOffsets[2], 0);
  assert.ok(sampledOffsets[2] < sampledOffsets[3]);
  assert.ok(sampledOffsets[3] < sampledOffsets[4]);

  // Landscape photo (1200x800) at zoom=1 can pan horizontally from left edge to right edge
  const landscape = { width: 1200, height: 800 };
  const boundsLandscape1x = getMaxPhotoPanOffsets(1, landscape);
  assert.equal(boundsLandscape1x.maxPanX, 0.25);
  assert.equal(boundsLandscape1x.maxPanY, 0);

  const leftRect = computeSquareCropDrawRect(
    { zoom: 1, panX: sliderPercentToPanOffset(-100, boundsLandscape1x.maxPanX), panY: 0 },
    landscape,
    100
  );
  const centerRect = computeSquareCropDrawRect(
    { zoom: 1, panX: sliderPercentToPanOffset(0, boundsLandscape1x.maxPanX), panY: 0 },
    landscape,
    100
  );
  const rightRect = computeSquareCropDrawRect(
    { zoom: 1, panX: sliderPercentToPanOffset(100, boundsLandscape1x.maxPanX), panY: 0 },
    landscape,
    100
  );

  assert.equal(leftRect.x, -50);
  assert.equal(centerRect.x, -25);
  assert.equal(rightRect.x, 0);

  // Horizontal & vertical pan remain completely independent at zoom=1.5
  const boundsZoomed = getMaxPhotoPanOffsets(1.5, portrait);
  const initial = clampPhotoCropTransform(
    { zoom: 1.5, panX: 0, panY: sliderPercentToPanOffset(40, boundsZoomed.maxPanY) },
    portrait
  );
  const afterHorizontalChange = clampPhotoCropTransform(
    { ...initial, panX: sliderPercentToPanOffset(-80, boundsZoomed.maxPanX) },
    portrait
  );
  assert.equal(afterHorizontalChange.panY, initial.panY);
  assert.equal(panOffsetToSliderPercent(afterHorizontalChange.panX, boundsZoomed.maxPanX), -80);
  assert.equal(panOffsetToSliderPercent(afterHorizontalChange.panY, boundsZoomed.maxPanY), 40);

  // Coverage check at horizontal extremes guarantees zero empty margins
  const rectMinX = computeSquareCropDrawRect(
    { zoom: 1.5, panX: -boundsZoomed.maxPanX, panY: boundsZoomed.maxPanY },
    portrait,
    PLAYER_PHOTO_OUTPUT_SIZE
  );
  const rectMaxX = computeSquareCropDrawRect(
    { zoom: 1.5, panX: boundsZoomed.maxPanX, panY: -boundsZoomed.maxPanY },
    portrait,
    PLAYER_PHOTO_OUTPUT_SIZE
  );
  for (const r of [rectMinX, rectMaxX, leftRect, rightRect]) {
    const target = r === leftRect || r === rightRect ? 100 : PLAYER_PHOTO_OUTPUT_SIZE;
    assert.ok(r.x <= 1e-6);
    assert.ok(r.y <= 1e-6);
    assert.ok(r.x + r.width >= target - 1e-6);
    assert.ok(r.y + r.height >= target - 1e-6);
  }

  // Portrait photo at zoom=1 locks horizontal pan at 0 so no blank side border can appear
  assert.equal(panOffsetToSliderPercent(0.5, 0), 0);
  assert.equal(sliderPercentToPanOffset(100, 0), 0);
});


