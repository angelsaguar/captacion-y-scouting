import { afterEach, beforeEach, test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

const memoryLocalStore = new Map<string, string>();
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
    memoryLocalStore.set(key, String(value));
  },
};

Object.defineProperty(globalThis, 'localStorage', {
  value: mockLocalStorage,
  configurable: true,
  writable: true,
});

import {
  CELIA_DELETE_UUIDS,
  CELIA_KEEP_UUID,
  CELIA_ORPHAN_ATTR_UUID,
  runCeliaPorrasCleanupDryRun,
} from './celiaPorrasCleanup';
import { setControlledRecoveryDriverForTests } from './controlledPlayerRecovery';

const ADMIN_ACTOR = {
  email: 'angel.saguar@telefonica.net',
  role: 'ADMIN' as const,
  active: true,
};

const SCOUT_ACTOR = {
  email: 'javier.futbol@gmail.com',
  role: 'SCOUT_EDITOR' as const,
  active: true,
};

function loadRealRecoveryBundle(): any {
  const jsonPath = path.resolve(
    process.cwd(),
    'public/assets/aistudio/RECUPERACION_SEGURA_71_JUGADORES_2fe26b20.json'
  );
  return JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
}

beforeEach(() => {
  memoryLocalStore.clear();
  setControlledRecoveryDriverForTests(null);
});

afterEach(() => {
  memoryLocalStore.clear();
  setControlledRecoveryDriverForTests(null);
});

test('DRY-RUN CELIA PORRAS audits real 71-player records with 0 writes, flags name tombstones & RLS blocks, preserves df82f533 photo/status, and verifies 1 Scouting + 0 Plantilla duplicates', async () => {
  const realBundle = loadRealRecoveryBundle();
  const celiaKeep = realBundle.players_to_restore.find((p: any) => p.id === CELIA_KEEP_UUID);
  const celiaDel1 = realBundle.players_to_restore.find((p: any) => p.id === CELIA_DELETE_UUIDS[0]);
  const celiaDel2 = realBundle.players_to_restore.find((p: any) => p.id === CELIA_DELETE_UUIDS[1]);

  assert.ok(celiaKeep, 'df82f533 debe existir en el JSON real');
  assert.ok(celiaDel1, '23f36cbb debe existir en el JSON real');
  assert.ok(celiaDel2, 'd5806fd3 debe existir en el JSON real');

  let writeCalls = 0;

  // Simulate conflicting name tombstone in both local & Firestore team tombstones
  memoryLocalStore.set(
    'scouting_deleted_players',
    JSON.stringify(['celia porras', 'unrelated-deleted-id'])
  );
  memoryLocalStore.set(
    'team_deleted_players_SENIOR FEMENINO',
    JSON.stringify([
      {
        id: CELIA_DELETE_UUIDS[0],
        fullName: 'celia porras',
        deletedAtMs: Date.parse('2026-12-30T10:00:00.000Z'),
      },
    ])
  );
  memoryLocalStore.set(
    'ud_lapoveda_table_player_attributes',
    JSON.stringify(celiaKeep.attributes)
  );
  memoryLocalStore.set(
    'ud_lapoveda_table_players',
    JSON.stringify([celiaKeep, celiaDel1, celiaDel2])
  );

  setControlledRecoveryDriverForTests({
    getAuthUser: () => ({
      uid: 'admin-uid-1',
      email: 'angel.saguar@telefonica.net',
      emailVerified: true,
    }),
    readFirestoreScoutingSnapshot: async () => ({
      items: [celiaKeep, celiaDel1, celiaDel2],
      deletedScoutingPlayers: ['celia porras'],
      chunkCount: 2,
      docExists: true,
    }),
    readFirestoreTeamRosterTombstones: async () =>
      new Map([
        [
          'SENIOR FEMENINO',
          [
            {
              id: CELIA_DELETE_UUIDS[0],
              fullName: 'celia porras',
              deletedAtMs: Date.parse('2026-12-30T10:00:00.000Z'),
            },
          ],
        ],
      ]),
    readFirestoreTeamRostersItems: async () => new Map(),
    readFirestoreAttributesSnapshot: async () => [...celiaKeep.attributes],
    readSupabasePlayersAudit: async () => ({
      rows: [],
      complete: false,
      exactCount: null,
      reason: 'Supabase rechazó la lectura de public.users: permission denied for table users.',
    }),
    readIndexedDbPlayers: async () => [celiaKeep, celiaDel1, celiaDel2],
    readLocalPlayerAttributes: () => [...celiaKeep.attributes],
    readLocalTeamRosters: () => [],
    readLocalTombstones: () => ({
      scoutingDeletedIds: JSON.parse(memoryLocalStore.get('scouting_deleted_players') || '[]'),
      teamDeletedByTeam: new Map([
        [
          'SENIOR FEMENINO',
          JSON.parse(memoryLocalStore.get('team_deleted_players_SENIOR FEMENINO') || '[]'),
        ],
      ]),
    }),
    writeIndexedDbPlayers: async () => {
      writeCalls++;
      throw new Error('DRY-RUN must never call writeIndexedDbPlayers');
    },
    writeFirestoreScoutingMaster: async () => {
      writeCalls++;
      throw new Error('DRY-RUN must never call writeFirestoreScoutingMaster');
    },
    writeFirestoreAttributesMaster: async () => {
      writeCalls++;
      throw new Error('DRY-RUN must never call writeFirestoreAttributesMaster');
    },
    upsertSupabasePlayersIgnoreDuplicates: async () => {
      writeCalls++;
      throw new Error('DRY-RUN must never call upsertSupabasePlayersIgnoreDuplicates');
    },
    upsertSupabaseAttributesIgnoreDuplicates: async () => {
      writeCalls++;
      throw new Error('DRY-RUN must never call upsertSupabaseAttributesIgnoreDuplicates');
    },
  });

  const report = await runCeliaPorrasCleanupDryRun({
    actor: ADMIN_ACTOR,
    recoveryBatchRawJson: realBundle,
  });

  assert.equal(writeCalls, 0);
  assert.equal(report.dryRunOnly, true);
  assert.equal(report.writesExecuted, 0);

  // Kept record integrity
  assert.equal(report.recordToKeep.uuid, CELIA_KEEP_UUID);
  assert.equal(report.recordToKeep.currentFields?.estado, 'Interesa');
  assert.equal(report.recordToKeep.currentFields?.equipo_asignado, 'SENIOR FEMENINO');
  assert.equal(report.recordToKeep.currentFields?.anio_nacimiento, 2011);
  assert.equal(report.recordToKeep.photoPreservation.hasPhoto, true);
  assert.equal(report.recordToKeep.photoPreservation.photoBytes, 16987);
  assert.equal(report.recordToKeep.matchesExpectedStatusAndTeam, true);

  // Delete targets strictly by UUID
  assert.deepEqual(
    report.recordsToDelete.map((r) => r.uuid),
    [...CELIA_DELETE_UUIDS]
  );
  assert.ok(report.recordsToDelete.every((r) => r.matchMode === 'EXCLUSIVAMENTE_POR_UUID'));

  // 41 attributes on ee1bca78 are all 0 -> ELIMINAR_HUERFANOS_EN_CERO
  assert.equal(report.attributesAnalysis.orphanUuid, CELIA_ORPHAN_ATTR_UUID);
  assert.equal(report.attributesAnalysis.totalsForEe1bca78.maxCountInAnySingleSource, 41);
  assert.equal(report.attributesAnalysis.totalsForEe1bca78.totalNonZeroAcrossSources, 0);
  assert.equal(report.attributesAnalysis.recommendation, 'ELIMINAR_HUERFANOS_EN_CERO');

  // Tombstones: blocked BEFORE (due to "celia porras"), unblocked AFTER planned UUID-only tombstones
  assert.equal(report.tombstonesPlan.keptPlayerBlockedBeforeCleanup, true);
  assert.equal(report.tombstonesPlan.keptPlayerBlockedAfterPlannedTombstones, false);
  assert.equal(report.tombstonesPlan.tombstonesToAdd.length, 2);

  // Scouting & Plantilla post-cleanup simulation
  assert.equal(report.postCleanupSimulation.scoutingDirectory.celiaCountAfterSimulation, 1);
  assert.equal(report.postCleanupSimulation.scoutingDirectory.visibleUuidAfter, CELIA_KEEP_UUID);
  assert.equal(report.postCleanupSimulation.scoutingDirectory.visibleEstadoAfter, 'Interesa');
  assert.equal(report.postCleanupSimulation.scoutingDirectory.visibleHasPhotoAfter, true);
  assert.equal(report.postCleanupSimulation.plantillaSeniorFemenino.duplicateInPlantillaAfter, false);

  // Supabase RLS blocked operations must be flagged explicitly
  assert.ok(report.permissionsAudit.blockedOperationsByPermissions.length >= 2);
  assert.equal(report.postCleanupSimulation.nameDeduplicationAudit.currentHomonymRiskDetected, false);
  assert.equal(report.ok, true);
});

test('DRY-RUN switches attribute recommendation to REASIGNAR_CON_REVISION if ee1bca78 has any score > 0 and detects auxiliary references', async () => {
  const realBundle = loadRealRecoveryBundle();
  const celiaKeep = realBundle.players_to_restore.find((p: any) => p.id === CELIA_KEEP_UUID);

  setControlledRecoveryDriverForTests({
    getAuthUser: () => ({
      uid: 'admin-uid-1',
      email: 'angel.saguar@telefonica.net',
      emailVerified: true,
    }),
    readFirestoreScoutingSnapshot: async () => ({
      items: [celiaKeep],
      deletedScoutingPlayers: [],
      chunkCount: 1,
      docExists: true,
    }),
    readFirestoreAttributesSnapshot: async () => [
      { id: `attr_${CELIA_ORPHAN_ATTR_UUID}_Control`, player_id: CELIA_ORPHAN_ATTR_UUID, atributo: 'Control', valor: 4 },
    ],
    readSupabasePlayersAudit: async () => ({
      rows: [celiaKeep],
      complete: true,
      exactCount: 1,
      reason: null,
    }),
    readSupabaseAttributes: async () => [],
    readIndexedDbPlayers: async () => [celiaKeep],
    readLocalPlayerAttributes: () => [],
    readLocalTeamRosters: () => [],
    readLocalTombstones: () => ({ scoutingDeletedIds: [], teamDeletedByTeam: new Map() }),
  });

  const report = await runCeliaPorrasCleanupDryRun({
    actor: ADMIN_ACTOR,
    overrides: {
      readSupabasePlayerTags: async () => [],
      readLocalStorageMap: () => ({
        'team_evaluations_SENIOR FEMENINO': JSON.stringify({
          [CELIA_DELETE_UUIDS[0]]: { nota: 7 },
        }),
      }),
    },
  });

  assert.equal(report.attributesAnalysis.recommendation, 'REASIGNAR_CON_REVISION');
  assert.equal(report.attributesAnalysis.totalsForEe1bca78.totalNonZeroAcrossSources, 1);
  assert.equal(report.permissionsAudit.blockedOperationsByPermissions.length, 0);
  assert.equal(report.auxiliaryDependenciesAllTargets.length, 1);
  assert.equal(report.auxiliaryDependenciesAllTargets[0].targetUuid, CELIA_DELETE_UUIDS[0]);
});

test('DRY-RUN rejects non-ADMIN actors strictly', async () => {
  await assert.rejects(
    () =>
      runCeliaPorrasCleanupDryRun({
        actor: SCOUT_ACTOR,
      }),
    /Acceso denegado/
  );
});
