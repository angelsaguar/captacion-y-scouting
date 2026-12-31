import { afterEach, beforeEach, test } from 'node:test';
import * as assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const memoryStore = new Map<string, string>();
const mockLocalStorage: Storage = {
  get length() {
    return memoryStore.size;
  },
  clear() {
    memoryStore.clear();
  },
  getItem(key: string) {
    return memoryStore.has(key) ? memoryStore.get(key)! : null;
  },
  key(index: number) {
    return Array.from(memoryStore.keys())[index] ?? null;
  },
  removeItem(key: string) {
    memoryStore.delete(key);
  },
  setItem(key: string, value: string) {
    memoryStore.set(key, String(value));
  },
};

Object.defineProperty(globalThis, 'localStorage', {
  value: mockLocalStorage,
  configurable: true,
  writable: true,
});

import {
  ADMIN_EMAIL,
  getClubSyncSafetyStateForTests,
  resetClubSyncRuntimeStateForTests,
} from './clubAccessAndSync';
import {
  SUPABASE_PLAYERS_VALID_COLUMNS,
  auditSupabasePlayersVisibilityWithClient,
  buildControlledRecoveryDryRunExportReport,
  executeControlledPlayerRecovery,
  extractTeamRosterTombstonesFromFirestoreDocs,
  projectPlayerToSupabaseSchema,
  realignMisalignedPlayerAttributes,
  runControlledRecoveryDryRun,
  setControlledRecoveryDriverForTests,
} from './controlledPlayerRecovery';

const FIXTURE_PATH = path.resolve(
  process.cwd(),
  'public/assets/aistudio/RECUPERACION_SEGURA_71_JUGADORES_2fe26b20.json'
);

const fixtureRawJson = fs.readFileSync(FIXTURE_PATH, 'utf8');
const fixtureParsed = JSON.parse(fixtureRawJson);

const ADMIN_ACTOR = {
  email: ADMIN_EMAIL,
  role: 'ADMIN' as const,
  active: true,
  allowedModules: ['scouting', 'campograma', 'needs', 'gestion-equipo', 'estadisticas-rivales'] as any,
};

const SCOUT_EDITOR_ACTOR = {
  email: 'javier.futbol@gmail.com',
  role: 'SCOUT_EDITOR' as const,
  active: true,
  allowedModules: ['scouting', 'gestion-equipo'] as any,
};

beforeEach(() => {
  memoryStore.clear();
  resetClubSyncRuntimeStateForTests();
  setControlledRecoveryDriverForTests(null);
});

afterEach(() => {
  resetClubSyncRuntimeStateForTests();
  setControlledRecoveryDriverForTests(null);
});

test('Only strict ADMIN with verified Firebase session can execute DRY-RUN or controlled recovery', async () => {
  let readsTriggered = 0;
  setControlledRecoveryDriverForTests({
    getAuthUser: () => ({
      uid: 'scout-uid',
      email: 'javier.futbol@gmail.com',
      emailVerified: true,
    }),
    readFirestoreScoutingSnapshot: async () => {
      readsTriggered++;
      return { items: [], deletedScoutingPlayers: [], chunkCount: 0, docExists: false };
    },
  });

  await assert.rejects(
    () =>
      runControlledRecoveryDryRun({
        actor: SCOUT_EDITOR_ACTOR,
        rawInput: fixtureParsed,
      }),
    /Acceso denegado/
  );
  assert.equal(readsTriggered, 0);
});

test('DRY-RUN on RECUPERACION_SEGURA_71_JUGADORES audits all 71 records with 0 writes, protects tombstones & existing UUIDs, detects 3 CELIA PORRAS conflicts, fixes 41 misaligned attributes, and projects 21 SQL columns', async () => {
  const existingFirestorePlayer = {
    id: fixtureParsed.players_to_restore[0].id, // already present in Firestore
    nombre: 'EXISTENTE INTACTO',
    apellidos: 'FIRESTORE',
    estado: 'Fichado',
    equipo_asignado: 'SENIOR FEMENINO',
    observaciones: 'No sobrescribir',
  };

  const tombstonedPlayer = fixtureParsed.players_to_restore[1]; // protected by tombstone
  const sevenTombstones = [
    tombstonedPlayer.id,
    '11111111-1111-4111-8111-111111111111',
    '22222222-2222-4222-8222-222222222222',
    '33333333-3333-4333-8333-333333333333',
    '44444444-4444-4444-8444-444444444444',
    '55555555-5555-4555-8555-555555555555',
    '66666666-6666-4666-8666-666666666666',
  ];

  let writeCalls = 0;
  setControlledRecoveryDriverForTests({
    getAuthUser: () => ({
      uid: 'admin-uid',
      email: ADMIN_EMAIL,
      emailVerified: true,
    }),
    readFirestoreScoutingSnapshot: async () => ({
      items: [existingFirestorePlayer],
      deletedScoutingPlayers: sevenTombstones,
      chunkCount: 1,
      docExists: true,
    }),
    readFirestoreAttributesSnapshot: async () => [],
    readSupabasePlayers: async () => [{ id: existingFirestorePlayer.id, nombre: 'SB_INTACT' }],
    readSupabaseUserIds: async () => ['74f2aee6-084a-468e-bc79-7cde770884fd'],
    readSupabaseAttributes: async () => [],
    readIndexedDbPlayers: async () => [],
    readLocalTombstones: () => ({
      scoutingDeletedIds: sevenTombstones,
      teamDeletedByTeam: new Map(),
    }),
    writeIndexedDbPlayers: async () => {
      writeCalls++;
    },
    writeFirestoreScoutingMaster: async () => {
      writeCalls++;
      return { wrote: true, chunkCount: 1 };
    },
    writeFirestoreAttributesMaster: async () => {
      writeCalls++;
      return true;
    },
    upsertSupabasePlayersIgnoreDuplicates: async () => {
      writeCalls++;
      return { inserted: 0, errors: [] };
    },
    upsertSupabaseAttributesIgnoreDuplicates: async () => {
      writeCalls++;
      return { inserted: 0, errors: [] };
    },
  });

  const report = await runControlledRecoveryDryRun({
    actor: ADMIN_ACTOR,
    rawInput: fixtureParsed,
    sourceFileName: 'RECUPERACION_SEGURA_71_JUGADORES.json',
  });

  assert.equal(writeCalls, 0, 'DRY-RUN must execute 0 writes across all stores');
  assert.equal(report.totalInputRecords, 71);
  assert.equal(report.validUuidRecords, 71);
  assert.equal(report.internalDuplicateIds.length, 0);
  assert.equal(report.invalidRecords.length, 0);

  // Store action breakdown: 1 existing UUID + 1 tombstone + 69 new inserts in FS & SB; 0 existing + 1 tombstone + 70 new inserts in IDB
  assert.deepEqual(report.summaryByStore.firestore, {
    insert: 69,
    omitExisting: 1,
    omitTombstone: 1,
  });
  assert.deepEqual(report.summaryByStore.supabase, {
    insert: 69,
    omitExisting: 1,
    omitTombstone: 1,
  });
  assert.deepEqual(report.summaryByStore.indexedDB, {
    insert: 70,
    omitExisting: 0,
    omitTombstone: 1,
  });

  // Misaligned 41 attributes on Celia Porras df82f533-dcd5-4178-b3a9-6c68bf215fe0 realigned ONLY for her record
  assert.equal(report.totalRealignedAttributes, 41);
  assert.equal(report.attributeRealignments.length, 1);
  assert.equal(report.attributeRealignments[0].playerId, 'df82f533-dcd5-4178-b3a9-6c68bf215fe0');
  assert.equal(report.attributeRealignments[0].fixedCount, 41);
  assert.deepEqual(report.attributeRealignments[0].previousPlayerIds, [
    'ee1bca78-010d-41b5-a442-67ab0fe370a3',
  ]);

  const celiaWithPhoto = report.records.find(
    (r) => r.id === 'df82f533-dcd5-4178-b3a9-6c68bf215fe0'
  )!;
  assert.equal(celiaWithPhoto.hasPhoto, true);
  assert.ok(String(celiaWithPhoto.preparedRecord.foto_url || '').startsWith('data:image/'));
  assert.equal(celiaWithPhoto.preparedRecord.attributes.length, 41);
  assert.ok(
    celiaWithPhoto.preparedRecord.attributes.every(
      (a: any) => a.player_id === 'df82f533-dcd5-4178-b3a9-6c68bf215fe0'
    )
  );
  assert.deepEqual(
    celiaWithPhoto.strippedSupabaseFields.sort(),
    ['apodo', 'attributes', 'es_plantilla', 'fecha_nacimiento', 'origen', 'posicion_secundaria'].sort()
  );

  // Supabase row must ONLY include valid SQL columns (21 columns max)
  const validColSet = new Set<string>(SUPABASE_PLAYERS_VALID_COLUMNS);
  for (const col of Object.keys(celiaWithPhoto.supabasePlayerRow)) {
    assert.ok(validColSet.has(col), `Unexpected non-SQL column projected to Supabase: ${col}`);
  }
  // Supabase attribute rows must NOT contain attr_... non-UUID id
  assert.equal(celiaWithPhoto.supabaseAttributeRows.length, 41);
  assert.equal((celiaWithPhoto.supabaseAttributeRows[0] as any).id, undefined);
  assert.equal(
    celiaWithPhoto.supabaseAttributeRows[0].player_id,
    'df82f533-dcd5-4178-b3a9-6c68bf215fe0'
  );

  // 3 CELIA PORRAS records must appear in nameConflicts
  const celiaConflicts = report.nameConflicts.filter((c) => c.fullName === 'CELIA PORRAS');
  assert.equal(celiaConflicts.length, 3);
  assert.deepEqual(
    celiaConflicts.map((c) => c.playerId).sort(),
    [
      '23f36cbb-39b7-44b8-9bb5-b0da310f1130',
      'd5806fd3-5cbd-4f51-946b-30ba5157e20b',
      'df82f533-dcd5-4178-b3a9-6c68bf215fe0',
    ].sort()
  );

  // Execution lock must be released after DRY-RUN
  assert.equal(getClubSyncSafetyStateForTests().recoveryLocked, false);
});

test('executeControlledPlayerRecovery requires explicit confirmation, preserves existing records and all 7 tombstones, and excludes optional conflict IDs', async () => {
  const existingRecord = {
    ...fixtureParsed.players_to_restore[0],
    nombre: 'NOMBRE ACTUAL EN PRODUCCION',
    observaciones: 'No debe ser sobrescrito',
  };
  const tombstonedId = fixtureParsed.players_to_restore[1].id;
  const sevenTombstones = [
    tombstonedId,
    'tomb-2',
    'tomb-3',
    'tomb-4',
    'tomb-5',
    'tomb-6',
    'tomb-7',
  ];

  let writtenIdb: any[] = [];
  let writtenFs: any[] = [];
  let writtenFsTombstones: string[] = [];
  let writtenSbRows: any[] = [];
  let writtenSbAttrs: any[] = [];

  setControlledRecoveryDriverForTests({
    getAuthUser: () => ({
      uid: 'admin-uid',
      email: ADMIN_EMAIL,
      emailVerified: true,
    }),
    readFirestoreScoutingSnapshot: async () => ({
      items: [existingRecord],
      deletedScoutingPlayers: sevenTombstones,
      chunkCount: 1,
      docExists: true,
    }),
    readFirestoreAttributesSnapshot: async () => [],
    readSupabasePlayers: async () => [{ id: existingRecord.id, nombre: 'NOMBRE ACTUAL EN SUPABASE' }],
    readSupabaseUserIds: async () => [], // empty users list skips FK nulling fallback cleanly when unverified
    readSupabaseAttributes: async () => [],
    readIndexedDbPlayers: async () => [existingRecord],
    readLocalTombstones: () => ({
      scoutingDeletedIds: sevenTombstones,
      teamDeletedByTeam: new Map(),
    }),
    writeIndexedDbPlayers: async (players) => {
      writtenIdb = players;
    },
    writeFirestoreScoutingMaster: async ({ items, deletedScoutingPlayers }) => {
      writtenFs = items;
      writtenFsTombstones = deletedScoutingPlayers;
      return { wrote: true, chunkCount: 2 };
    },
    writeFirestoreAttributesMaster: async () => true,
    upsertSupabasePlayersIgnoreDuplicates: async (rows) => {
      writtenSbRows = rows;
      return { inserted: rows.length, errors: [] };
    },
    upsertSupabaseAttributesIgnoreDuplicates: async (rows) => {
      writtenSbAttrs = rows;
      return { inserted: rows.length, errors: [] };
    },
  });

  const report = await runControlledRecoveryDryRun({
    actor: ADMIN_ACTOR,
    rawInput: fixtureParsed,
  });

  // Cannot execute without confirmation checkbox
  await assert.rejects(
    () =>
      executeControlledPlayerRecovery({
        actor: ADMIN_ACTOR,
        dryRunReport: report,
        confirmReviewedConflicts: false,
      }),
    /confirmar la revisión del informe DRY-RUN/
  );

  // Exclude 2 of the 3 CELIA PORRAS records, keeping df82f533-...
  const execRes = await executeControlledPlayerRecovery({
    actor: ADMIN_ACTOR,
    dryRunReport: report,
    confirmReviewedConflicts: true,
    excludePlayerIds: [
      '23f36cbb-39b7-44b8-9bb5-b0da310f1130',
      'd5806fd3-5cbd-4f51-946b-30ba5157e20b',
    ],
  });

  assert.equal(execRes.ok, true);
  // 71 total - 1 existing - 1 tombstone - 2 excluded = 67 inserted!
  assert.equal(execRes.firestore.inserted, 67);
  assert.equal(execRes.firestore.totalAfter, 68);
  assert.equal(execRes.indexedDB.inserted, 67);
  assert.equal(execRes.supabase.playersInserted, 67);
  assert.equal(writtenSbRows.length, 67);
  assert.equal(writtenSbAttrs.length, 41);

  // Existing record was NEVER overwritten
  const preservedExisting = writtenFs.find((p) => p.id === existingRecord.id);
  assert.equal(preservedExisting.nombre, 'NOMBRE ACTUAL EN PRODUCCION');
  assert.equal(preservedExisting.observaciones, 'No debe ser sobrescrito');
  assert.equal(
    writtenIdb.find((p) => p.id === existingRecord.id)?.nombre,
    'NOMBRE ACTUAL EN PRODUCCION'
  );

  // Tombstoned player was NOT revived & all 7 tombstones preserved intact
  assert.equal(
    writtenFs.some((p) => p.id === tombstonedId),
    false
  );
  assert.deepEqual(writtenFsTombstones, sevenTombstones);
  assert.equal(execRes.firestore.tombstonesPreserved, 7);

  // Excluded Celia Porras IDs were omitted while df82f533-... preserved aligned attrs & photo
  assert.equal(
    writtenFs.some((p) => p.id === '23f36cbb-39b7-44b8-9bb5-b0da310f1130'),
    false
  );
  const restoredCelia = writtenFs.find(
    (p) => p.id === 'df82f533-dcd5-4178-b3a9-6c68bf215fe0'
  );
  assert.ok(restoredCelia);
  assert.equal(restoredCelia.attributes.length, 41);
  assert.ok(
    restoredCelia.attributes.every(
      (a: any) => a.player_id === 'df82f533-dcd5-4178-b3a9-6c68bf215fe0'
    )
  );
  assert.equal(getClubSyncSafetyStateForTests().recoveryLocked, false);
});

test('realignMisalignedPlayerAttributes and projectPlayerToSupabaseSchema leave aligned players untouched and null missing FK safely', () => {
  const cleanPlayer = {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    nombre: 'Test',
    apellidos: 'Jugador',
    posicion: 'Mediocentro',
    created_by: '99999999-9999-4999-8999-999999999999',
    apodo: 'Extra',
    attributes: [
      {
        id: 'attr_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa_Velocidad',
        player_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        atributo: 'Velocidad',
        valor: 4,
      },
    ],
  };

  const realigned = realignMisalignedPlayerAttributes(cleanPlayer);
  assert.equal(realigned.fixedCount, 0);
  assert.equal(realigned.player.attributes[0].player_id, cleanPlayer.id);

  const projected = projectPlayerToSupabaseSchema(realigned.player, {
    validCreatedByIds: new Set(['74f2aee6-084a-468e-bc79-7cde770884fd']),
  });
  assert.equal(projected.createdByNulledForMissingFk, true);
  assert.equal(projected.row.created_by, null);
  assert.deepEqual(projected.strippedFields.sort(), ['apodo', 'attributes']);
});

test('auditSupabasePlayersVisibilityWithClient detects missing JWT / RLS denial / count truncation and paginates full datasets cleanly', async () => {
  // 1. Missing JWT token under configured Supabase must fail visibility check
  const noJwtAudit = await auditSupabasePlayersVisibilityWithClient(
    {} as any,
    {
      isConfigured: true,
      getAccessToken: async () => null,
    }
  );
  assert.equal(noJwtAudit.complete, false);
  assert.match(String(noJwtAudit.reason), /token JWT/i);

  // 2. RLS returning is_admin() = false must fail even if players returns []
  const rlsDeniedClient = {
    rpc: async () => ({ data: false, error: null }),
    from: () => ({
      select: () => ({
        order: () => ({
          range: async () => ({ data: [], count: 0, error: null }),
        }),
      }),
    }),
  };
  const rlsDeniedAudit = await auditSupabasePlayersVisibilityWithClient(rlsDeniedClient, {
    isConfigured: true,
    getAccessToken: async () => 'jwt-token',
  });
  assert.equal(rlsDeniedAudit.complete, false);
  assert.match(String(rlsDeniedAudit.reason), /is_admin\(\) = false/i);

  // 3. Truncated / mismatched count vs fetched rows must fail
  const truncatedClient = {
    rpc: async () => ({ data: true, error: null }),
    from: (table: string) => {
      if (table === 'users') {
        return {
          select: async () => ({
            data: [{ id: 'u1', email: ADMIN_EMAIL, role: 'ADMIN', active: true }],
            error: null,
          }),
        };
      }
      return {
        select: () => ({
          order: () => ({
            range: async () => ({
              data: [{ id: 'p1' }, { id: 'p2' }],
              count: 5,
              error: null,
            }),
          }),
        }),
      };
    },
  };
  const truncatedAudit = await auditSupabasePlayersVisibilityWithClient(truncatedClient, {
    isConfigured: true,
    getAccessToken: async () => 'jwt-token',
    pageSize: 2,
  });
  assert.equal(truncatedAudit.complete, false);
  assert.match(String(truncatedAudit.reason), /Lectura incompleta/i);

  // 4. Valid admin session with multi-page pagination collects all 5 rows completely
  const allRows = [{ id: '1' }, { id: '2' }, { id: '3' }, { id: '4' }, { id: '5' }];
  const paginatedClient = {
    rpc: async () => ({ data: true, error: null }),
    from: (table: string) => {
      if (table === 'users') {
        return {
          select: async () => ({
            data: [{ id: 'u1', email: ADMIN_EMAIL, role: 'ADMIN', active: true }],
            error: null,
          }),
        };
      }
      return {
        select: () => ({
          order: () => ({
            range: async (from: number, to: number) => ({
              data: allRows.slice(from, to + 1),
              count: allRows.length,
              error: null,
            }),
          }),
        }),
      };
    },
  };
  const okAudit = await auditSupabasePlayersVisibilityWithClient(paginatedClient, {
    isConfigured: true,
    getAccessToken: async () => 'jwt-token',
    pageSize: 2,
  });
  assert.equal(okAudit.complete, true);
  assert.equal(okAudit.rows.length, 5);
  assert.equal(okAudit.exactCount, 5);
});

test('DRY-RUN blocks execution and reports 0 Supabase insert estimates when Supabase RLS visibility cannot be guaranteed', async () => {
  let writeAttempts = 0;

  setControlledRecoveryDriverForTests({
    getAuthUser: () => ({
      uid: 'admin-uid',
      email: ADMIN_EMAIL,
      emailVerified: true,
    }),
    readFirestoreScoutingSnapshot: async () => ({
      items: [],
      deletedScoutingPlayers: [],
      chunkCount: 1,
      docExists: true,
    }),
    readFirestoreTeamRosterTombstones: async () => new Map(),
    readFirestoreAttributesSnapshot: async () => [],
    readSupabasePlayersAudit: async () => ({
      rows: [],
      complete: false,
      exactCount: null,
      reason: 'RLS bloqueó la lectura de public.players.',
    }),
    readSupabaseUserIds: async () => [],
    readSupabaseAttributes: async () => [],
    readIndexedDbPlayers: async () => [],
    readLocalTombstones: () => ({
      scoutingDeletedIds: [],
      teamDeletedByTeam: new Map(),
    }),
    writeIndexedDbPlayers: async () => {
      writeAttempts++;
    },
    writeFirestoreScoutingMaster: async () => {
      writeAttempts++;
      return { wrote: true, chunkCount: 1 };
    },
    upsertSupabasePlayersIgnoreDuplicates: async () => {
      writeAttempts++;
      return { inserted: 0, errors: [] };
    },
  });

  const report = await runControlledRecoveryDryRun({
    actor: ADMIN_ACTOR,
    rawInput: fixtureParsed,
  });

  assert.equal(report.supabaseReadVerified, false);
  assert.equal(report.canExecute, false);
  assert.equal(report.ok, false);
  assert.equal(report.summaryByStore.supabase.insert, 0, 'Must NOT estimate insertions as if Supabase were empty');
  assert.ok(report.records.every((r) => r.actions.supabase === 'blocked_unverified'));
  assert.ok(report.warnings.some((w) => w.includes('BLOQUEO DE SEGURIDAD SUPABASE / RLS')));

  await assert.rejects(
    () =>
      executeControlledPlayerRecovery({
        actor: ADMIN_ACTOR,
        dryRunReport: report,
        confirmReviewedConflicts: true,
      }),
    /lectura completa de Supabase|RLS/i
  );
  assert.equal(writeAttempts, 0);
});

test('Direct Firestore club_sync/roster_* payload.deletedPlayers tombstones protect players even on a fresh ADMIN browser with empty localStorage', async () => {
  const targetDeletedPlayer = fixtureParsed.players_to_restore[2];
  const teamTombstones = extractTeamRosterTombstonesFromFirestoreDocs([
    {
      id: 'roster_senior_femenino',
      data: {
        id: 'roster_senior_femenino',
        module: 'gestion-equipo',
        category: 'team_roster',
        team: 'SENIOR FEMENINO',
        payload: {
          items: [],
          deletedPlayers: [
            {
              id: targetDeletedPlayer.id,
              fullName: `${targetDeletedPlayer.nombre} ${targetDeletedPlayer.apellidos}`.toLowerCase(),
              deletedAtMs: 123456789,
            },
          ],
        },
      },
    },
  ]);

  let writtenFs: any[] = [];
  let writtenSb: any[] = [];
  let writtenIdb: any[] = [];

  setControlledRecoveryDriverForTests({
    getAuthUser: () => ({
      uid: 'admin-uid',
      email: ADMIN_EMAIL,
      emailVerified: true,
    }),
    readFirestoreScoutingSnapshot: async () => ({
      items: [],
      deletedScoutingPlayers: [],
      chunkCount: 1,
      docExists: true,
    }),
    readFirestoreTeamRosterTombstones: async () => teamTombstones,
    readFirestoreAttributesSnapshot: async () => [],
    readSupabasePlayersAudit: async () => ({
      rows: [],
      complete: true,
      exactCount: 0,
      reason: null,
    }),
    readSupabaseUserIds: async () => [],
    readSupabaseAttributes: async () => [],
    readIndexedDbPlayers: async () => [],
    // Empty local browser storage
    readLocalTombstones: () => ({
      scoutingDeletedIds: [],
      teamDeletedByTeam: new Map(),
    }),
    writeIndexedDbPlayers: async (players) => {
      writtenIdb = players;
    },
    writeFirestoreScoutingMaster: async ({ items }) => {
      writtenFs = items;
      return { wrote: true, chunkCount: 1 };
    },
    writeFirestoreAttributesMaster: async () => true,
    upsertSupabasePlayersIgnoreDuplicates: async (rows) => {
      writtenSb = rows;
      return { inserted: rows.length, errors: [] };
    },
    upsertSupabaseAttributesIgnoreDuplicates: async () => ({ inserted: 0, errors: [] }),
  });

  const report = await runControlledRecoveryDryRun({
    actor: ADMIN_ACTOR,
    rawInput: fixtureParsed,
  });

  assert.equal(report.existingCounts.teamTombstones, 1);
  const protectedEntry = report.records.find((r) => r.id === targetDeletedPlayer.id)!;
  assert.equal(protectedEntry.tombstoneMatched, true);
  assert.equal(protectedEntry.actions.firestore, 'omit_tombstone');
  assert.equal(protectedEntry.actions.supabase, 'omit_tombstone');
  assert.equal(protectedEntry.actions.indexedDB, 'omit_tombstone');
  assert.equal(report.summaryByStore.firestore.omitTombstone, 1);

  const execRes = await executeControlledPlayerRecovery({
    actor: ADMIN_ACTOR,
    dryRunReport: report,
    confirmReviewedConflicts: true,
  });
  assert.equal(execRes.firestore.inserted, 70);
  assert.equal(writtenFs.some((p) => p.id === targetDeletedPlayer.id), false);
  assert.equal(writtenSb.some((p) => p.id === targetDeletedPlayer.id), false);
  assert.equal(writtenIdb.some((p) => p.id === targetDeletedPlayer.id), false);
});

test('buildControlledRecoveryDryRunExportReport builds all 6 read-only diagnostic sections with tombstone origins, 3 CELIA PORRAS, df82f533, ee1bca78 and unverified Supabase audit', async () => {
  const existingFsAndIdb = {
    ...fixtureParsed.players_to_restore[0],
    foto_url: 'data:image/jpeg;base64,AAAA1234',
  };
  const tombFsScouting = fixtureParsed.players_to_restore[1];
  const tombLocalTeam = fixtureParsed.players_to_restore[2];

  const fsTeamTombstones = extractTeamRosterTombstonesFromFirestoreDocs([]);
  const localTeamMap = new Map();
  localTeamMap.set(
    String(tombLocalTeam.equipo_asignado || 'SENIOR FEMENINO').trim().toUpperCase(),
    [
      {
        id: tombLocalTeam.id,
        fullName: `${tombLocalTeam.nombre} ${tombLocalTeam.apellidos}`.toLowerCase(),
        deletedAtMs: 1700000000000,
      },
    ]
  );

  const fsTeamRostersMap = new Map<string, any[]>();
  fsTeamRostersMap.set('SENIOR FEMENINO', [
    {
      id: 'df82f533-dcd5-4178-b3a9-6c68bf215fe0',
      nombre: 'CELIA',
      apellidos: 'PORRAS',
      estado: 'Interesa',
      equipo_asignado: 'SENIOR FEMENINO',
    },
  ]);

  let writeCalls = 0;
  setControlledRecoveryDriverForTests({
    getAuthUser: () => ({
      uid: 'admin-uid',
      email: ADMIN_EMAIL,
      emailVerified: true,
    }),
    readFirestoreScoutingSnapshot: async () => ({
      items: [existingFsAndIdb],
      deletedScoutingPlayers: [tombFsScouting.id],
      chunkCount: 2,
      docExists: true,
    }),
    readFirestoreTeamRosterTombstones: async () => fsTeamTombstones,
    readFirestoreTeamRostersItems: async () => fsTeamRostersMap,
    readFirestoreAttributesSnapshot: async () => [
      { player_id: 'ee1bca78-010d-41b5-a442-67ab0fe370a3', atributo: 'Velocidad', valor: 4 },
    ],
    readSupabasePlayersAudit: async () => ({
      rows: [],
      complete: false,
      exactCount: null,
      reason: 'No se pudo verificar la visibilidad RLS en Supabase public.users (permission denied for table users).',
      checks: {
        hasAccessToken: true,
        rpcIsAdminStatus: 'error',
        rpcIsAdminError: 'permission denied for function is_admin',
        usersQueryStatus: 'error',
        usersQueryError: 'permission denied for table users',
        playersCountStatus: 'skipped',
      },
    }),
    readSupabaseUserIds: async () => [],
    readSupabaseAttributes: async () => {
      throw new Error('Should not read Supabase attributes when Supabase read is unverified');
    },
    readIndexedDbPlayers: async () => [existingFsAndIdb],
    readLocalPlayerAttributes: () => [
      { player_id: 'df82f533-dcd5-4178-b3a9-6c68bf215fe0', atributo: 'Control', valor: 3 },
      { player_id: 'ee1bca78-010d-41b5-a442-67ab0fe370a3', atributo: 'Velocidad', valor: 4 },
    ],
    readLocalTeamRosters: () => [],
    readLocalTombstones: () => ({
      scoutingDeletedIds: [],
      teamDeletedByTeam: localTeamMap,
    }),
    writeIndexedDbPlayers: async () => {
      writeCalls++;
    },
    writeFirestoreScoutingMaster: async () => {
      writeCalls++;
      return { wrote: true, chunkCount: 1 };
    },
    upsertSupabasePlayersIgnoreDuplicates: async () => {
      writeCalls++;
      return { inserted: 0, errors: [] };
    },
  });

  const dryRun = await runControlledRecoveryDryRun({
    actor: ADMIN_ACTOR,
    rawInput: fixtureParsed,
    sourceFileName: 'RECUPERACION_SEGURA_71_JUGADORES.json',
  });
  assert.equal(writeCalls, 0);

  const exported = buildControlledRecoveryDryRunExportReport(dryRun);
  assert.equal(exported.metadatos.solo_lectura, true);
  assert.equal(exported.metadatos.escrituras_realizadas, 0);
  assert.equal(exported.metadatos.recuperacion_ejecutada, false);

  // Section 1: existing UUIDs
  const sec1 = exported['1_fichas_existentes_por_uuid'];
  assert.equal(sec1.total, 1);
  assert.equal(sec1.fichas[0].uuid, existingFsAndIdb.id);
  assert.deepEqual(sec1.fichas[0].almacenes_encontrados, [
    'firestore:club_sync/scouting_players_master',
    'indexedDB:scouting_players',
  ]);
  assert.equal(sec1.fichas[0].estado_supabase, 'no_verificado_por_bloqueo_rls');
  assert.equal(sec1.fichas[0].resumen_por_almacen.firestore.tiene_foto, true);
  assert.equal(sec1.fichas[0].resumen_por_almacen.firestore.foto_url, undefined);

  // Section 2: tombstones with origins
  const sec2 = exported['2_fichas_protegidas_por_tombstones'];
  assert.equal(sec2.total, 2);
  const tombFsEntry = sec2.fichas.find((f: any) => f.uuid === tombFsScouting.id);
  assert.deepEqual(tombFsEntry.almacenes_origen_tombstone, [
    'firestore:club_sync/scouting_players_master.deletedScoutingPlayers',
  ]);
  const tombLocalEntry = sec2.fichas.find((f: any) => f.uuid === tombLocalTeam.id);
  assert.deepEqual(tombLocalEntry.almacenes_origen_tombstone, [
    'localStorage:team_deleted_players',
  ]);

  // Section 3: 3 CELIA PORRAS individually
  const sec3 = exported['3_detalle_celia_porras'];
  assert.equal(sec3.total_en_lote, 3);
  assert.deepEqual(
    sec3.fichas_en_lote.map((c: any) => c.uuid).sort(),
    [
      '23f36cbb-39b7-44b8-9bb5-b0da310f1130',
      'd5806fd3-5cbd-4f51-946b-30ba5157e20b',
      'df82f533-dcd5-4178-b3a9-6c68bf215fe0',
    ].sort()
  );

  // Section 4: df82f533 state in Firestore & IndexedDB
  const sec4 = exported['4_ficha_df82f533_celia_porras'];
  assert.equal(sec4.uuid, 'df82f533-dcd5-4178-b3a9-6c68bf215fe0');
  assert.equal(sec4.en_lote_recuperacion.atributos_desalineados_detectados, 41);
  assert.equal(sec4.estado_firestore.presente_en_plantillas_equipos.length, 1);
  assert.equal(sec4.estado_indexedDB.atributos_en_ud_lapoveda_table_player_attributes, 1);
  assert.equal(sec4.estado_supabase.verificado, false);

  // Section 5: ee1bca78 status & attributes
  const sec5 = exported['5_uuid_ee1bca78_y_atributos'];
  assert.equal(sec5.uuid, 'ee1bca78-010d-41b5-a442-67ab0fe370a3');
  assert.equal(sec5.presencia_fichas.en_lote_recuperacion.presente, false);
  assert.equal(sec5.atributos_asociados.en_firestore_scouting_attributes_master.conteo, 1);
  assert.equal(sec5.atributos_asociados.en_localStorage_ud_lapoveda_table_player_attributes.conteo, 1);
  assert.equal(sec5.atributos_asociados.en_supabase_player_attributes.estado, 'no_verificado');
  assert.equal(
    sec5.atributos_asociados.en_lote_recuperacion_origen_antes_de_realinear[0].ficha_uuid,
    'df82f533-dcd5-4178-b3a9-6c68bf215fe0'
  );

  // Section 6: Supabase audit marked unverified
  const sec6 = exported['6_auditoria_supabase'];
  assert.equal(sec6.lectura_verificada, false);
  assert.equal(sec6.estado, 'NO_VERIFICADA_BLOQUEADA');
  assert.equal(sec6.ejecucion_recuperacion_permitida, false);
  assert.equal(sec6.comprobaciones.usersQueryError, 'permission denied for table users');
});

