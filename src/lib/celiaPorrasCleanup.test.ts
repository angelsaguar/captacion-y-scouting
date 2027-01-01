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
  CELIA_ALL_KNOWN_UUIDS,
  CELIA_DELETE_UUIDS,
  CELIA_KEEP_UUID,
  CELIA_ORPHAN_ATTR_UUID,
  executeCeliaPorrasFullPurge,
  runCeliaPorrasCleanupDryRun,
} from './celiaPorrasCleanup';
import { setControlledRecoveryDriverForTests } from './controlledPlayerRecovery';
import { DeletedPlayerTombstone, mergeScoutingPlayerRecords, mergeTeamRosterRecords } from './rosterSync';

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

test('FULL PURGE rejects non-ADMIN actors and unconfirmed execution with 0 writes', async () => {
  let writeCalls = 0;
  setControlledRecoveryDriverForTests({
    getAuthUser: () => ({
      uid: 'admin-uid-1',
      email: 'angel.saguar@telefonica.net',
      emailVerified: true,
    }),
    writeFirestoreScoutingMaster: async () => {
      writeCalls++;
      return { wrote: true, chunkCount: 1 };
    },
    writeIndexedDbPlayers: async () => {
      writeCalls++;
    },
  });

  await assert.rejects(
    () =>
      executeCeliaPorrasFullPurge({
        actor: SCOUT_ACTOR,
        confirmed: true,
      }),
    /Acceso denegado/
  );

  await assert.rejects(
    () =>
      executeCeliaPorrasFullPurge({
        actor: ADMIN_ACTOR,
        confirmed: false,
      }),
    /Confirmación explícita requerida/
  );

  assert.equal(writeCalls, 0);
});

test('FULL PURGE deletes all 4 known + extra Celia UUIDs across Firestore/IDB/localStorage, strips name tombstones cleanly, preserves sessions & unrelated players, prevents sync resurrection, and reports Supabase RLS honestly', async () => {
  const extraCeliaUuid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const otherPlayerUuid = '99999999-1111-4222-8333-444444444444';
  const realBundle = loadRealRecoveryBundle();
  const celiaKeep = realBundle.players_to_restore.find((p: any) => p.id === CELIA_KEEP_UUID);
  const celiaDel1 = realBundle.players_to_restore.find((p: any) => p.id === CELIA_DELETE_UUIDS[0]);
  const celiaDel2 = realBundle.players_to_restore.find((p: any) => p.id === CELIA_DELETE_UUIDS[1]);
  const otherPlayer = {
    id: otherPlayerUuid,
    nombre: 'LUCIA',
    apellidos: 'MARTINEZ',
    estado: 'Fichado',
    equipo_asignado: 'SENIOR FEMENINO',
    anio_nacimiento: 2005,
  };
  const extraCelia = {
    id: extraCeliaUuid,
    nombre: 'Celia',
    apellidos: 'Porras',
    estado: 'En seguimiento',
    equipo_asignado: 'JUVENIL FEMENINO',
    anio_nacimiento: 2009,
  };

  // Mutable in-memory Firestore & IDB backing state
  let fsScoutingItems = [celiaKeep, celiaDel1, celiaDel2, otherPlayer];
  let fsScoutingDeleted = ['celia porras', 'unrelated-deleted-id'];
  let fsAttrs = [
    ...celiaKeep.attributes,
    { id: `attr_${otherPlayerUuid}_Control`, player_id: otherPlayerUuid, atributo: 'Control', valor: 4 },
  ];
  let fsRosters: Array<{
    baseId: string;
    team: string;
    items: any[];
    deletedPlayers: DeletedPlayerTombstone[];
    authoritative: boolean;
    chunkCount: number;
  }> = [
    {
      baseId: 'roster_SENIOR FEMENINO',
      team: 'SENIOR FEMENINO',
      items: [{ ...celiaKeep }, { ...otherPlayer }],
      deletedPlayers: [
        { id: CELIA_DELETE_UUIDS[0], fullName: 'celia porras', deletedAtMs: 1700000000000 },
        { id: 'other-deleted-team-id', fullName: 'ana lopez', deletedAtMs: 1700000000000 },
      ],
      authoritative: true,
      chunkCount: 1,
    },
  ];
  let fsAuxDocs: Array<{
    docId: string;
    module: 'gestion-equipo' | 'needs';
    category: 'team_sessions' | 'team_gameplans' | 'team_matches' | 'club_needs';
    team: string;
    items: any[];
  }> = [
    {
      docId: 'sessions_SENIOR FEMENINO',
      module: 'gestion-equipo',
      category: 'team_sessions',
      team: 'SENIOR FEMENINO',
      items: [
        {
          id: 'session-1',
          fecha: '2026-12-20',
          records: [
            { playerId: CELIA_KEEP_UUID, status: 'A' },
            { playerId: otherPlayerUuid, status: 'A' },
          ],
        },
      ],
    },
    {
      docId: 'gameplans_SENIOR FEMENINO',
      module: 'gestion-equipo',
      category: 'team_gameplans',
      team: 'SENIOR FEMENINO',
      items: [
        {
          id: 'plan-1',
          rival: 'Rival Test',
          convocatoria: [CELIA_DELETE_UUIDS[1], otherPlayerUuid],
          alineacion_propuesta: { GK: otherPlayerUuid, MC: CELIA_KEEP_UUID },
        },
      ],
    },
  ];
  let idbItems = [celiaKeep, celiaDel1, extraCelia, otherPlayer];

  // Seed localStorage
  memoryLocalStore.set('ud_lapoveda_table_players', JSON.stringify([celiaKeep, celiaDel2, otherPlayer]));
  memoryLocalStore.set(
    'ud_lapoveda_table_player_attributes',
    JSON.stringify([
      ...celiaKeep.attributes,
      { id: `attr_${otherPlayerUuid}_Pase`, player_id: otherPlayerUuid, atributo: 'Pase', valor: 5 },
    ])
  );
  memoryLocalStore.set(
    'ud_lapoveda_table_player_tags',
    JSON.stringify([
      { player_id: CELIA_KEEP_UUID, tag_id: 'tag-1' },
      { player_id: otherPlayerUuid, tag_id: 'tag-2' },
    ])
  );
  memoryLocalStore.set('team_roster_SENIOR FEMENINO', JSON.stringify([celiaKeep, otherPlayer]));
  memoryLocalStore.set('team_roster_JUVENIL FEMENINO', JSON.stringify([extraCelia]));
  memoryLocalStore.set('scouting_deleted_players', JSON.stringify(['celia porras', 'unrelated-deleted-id']));
  memoryLocalStore.set(
    'team_deleted_players_SENIOR FEMENINO',
    JSON.stringify([
      { id: '', fullName: 'celia porras', deletedAtMs: 1700000000000 },
      { id: 'unrelated-team-del', fullName: 'otra borrada', deletedAtMs: 1700000000000 },
    ])
  );
  memoryLocalStore.set(
    'team_evaluations_SENIOR FEMENINO',
    JSON.stringify({
      [CELIA_DELETE_UUIDS[0]]: { nota: 6 },
      [otherPlayerUuid]: { nota: 8 },
    })
  );
  memoryLocalStore.set(
    'ud_poveda_physical_test_history',
    JSON.stringify([
      { id: `${CELIA_KEEP_UUID}_t1`, player_id: CELIA_KEEP_UUID, test: 'Yo-Yo' },
      { id: `${otherPlayerUuid}_t1`, player_id: otherPlayerUuid, test: 'Yo-Yo' },
    ])
  );
  memoryLocalStore.set(
    'ud_poveda_anthropometric_history',
    JSON.stringify([
      { id: 'a1', player_id: CELIA_DELETE_UUIDS[1], weight: 58 },
      { id: 'a2', player_id: otherPlayerUuid, weight: 61 },
    ])
  );
  memoryLocalStore.set(
    'team_sessions_SENIOR FEMENINO',
    JSON.stringify([
      {
        id: 'session-1',
        fecha: '2026-12-20',
        records: [
          { playerId: CELIA_KEEP_UUID, status: 'A' },
          { playerId: otherPlayerUuid, status: 'A' },
        ],
      },
    ])
  );

  setControlledRecoveryDriverForTests({
    getAuthUser: () => ({
      uid: 'admin-uid-1',
      email: 'angel.saguar@telefonica.net',
      emailVerified: true,
    }),
    readFirestoreScoutingSnapshot: async () => ({
      items: fsScoutingItems,
      deletedScoutingPlayers: fsScoutingDeleted,
      chunkCount: 2,
      docExists: true,
    }),
    readFirestoreAttributesSnapshot: async () => fsAttrs,
    readFirestoreTeamRostersDetailed: async () => fsRosters,
    readFirestoreAuxiliaryGestionDocs: async () => fsAuxDocs,
    readIndexedDbPlayers: async () => idbItems,
    readSupabasePlayersAudit: async () => ({
      rows: [],
      complete: false,
      exactCount: null,
      reason: 'Supabase RLS: permission denied for table users.',
    }),
    writeFirestoreScoutingMaster: async ({ items, deletedScoutingPlayers }) => {
      fsScoutingItems = items;
      fsScoutingDeleted = deletedScoutingPlayers;
      return { wrote: true, chunkCount: 1 };
    },
    writeFirestoreAttributesMaster: async (items) => {
      fsAttrs = items;
      return true;
    },
    writeFirestoreTeamRoster: async ({ team, items, deletedPlayers }) => {
      fsRosters = fsRosters.map((r) =>
        r.team === team
          ? { ...r, items, deletedPlayers: deletedPlayers || [] }
          : r
      );
      return { wrote: true, chunkCount: 1 };
    },
    writeFirestoreAuxiliaryGestionDoc: async ({ docId, items }) => {
      fsAuxDocs = fsAuxDocs.map((d) => (d.docId === docId ? { ...d, items } : d));
      return true;
    },
    writeIndexedDbPlayers: async (players) => {
      idbItems = players;
    },
    readLocalTombstones: () => ({
      scoutingDeletedIds: JSON.parse(memoryLocalStore.get('scouting_deleted_players') || '[]'),
      teamDeletedByTeam: new Map([
        [
          'SENIOR FEMENINO',
          JSON.parse(memoryLocalStore.get('team_deleted_players_SENIOR FEMENINO') || '[]'),
        ],
      ]),
    }),
  });

  const result = await executeCeliaPorrasFullPurge({
    actor: ADMIN_ACTOR,
    confirmed: true,
  });

  assert.equal(result.ok, true);
  assert.equal(result.postVerification.passed, true);
  assert.deepEqual(result.extraDiscoveredUuids, [extraCeliaUuid]);
  for (const u of [...CELIA_ALL_KNOWN_UUIDS, extraCeliaUuid]) {
    assert.ok(result.purgedUuids.includes(u), `purgedUuids debe incluir ${u}`);
  }

  // Unrelated player & attributes preserved untouched
  assert.deepEqual(fsScoutingItems.map((p: any) => p.id), [otherPlayerUuid]);
  assert.equal(fsAttrs.length, 1);
  assert.equal(fsAttrs[0].player_id, otherPlayerUuid);
  assert.deepEqual(idbItems.map((p: any) => p.id), [otherPlayerUuid]);
  assert.deepEqual(
    JSON.parse(memoryLocalStore.get('ud_lapoveda_table_players') || '[]').map((p: any) => p.id),
    [otherPlayerUuid]
  );
  assert.equal(JSON.parse(memoryLocalStore.get('ud_lapoveda_table_player_tags') || '[]').length, 1);

  // Full session & gameplan objects preserved, ONLY Celia references removed
  const lsSessions = JSON.parse(memoryLocalStore.get('team_sessions_SENIOR FEMENINO') || '[]');
  assert.equal(lsSessions.length, 1);
  assert.deepEqual(lsSessions[0].records, [{ playerId: otherPlayerUuid, status: 'A' }]);

  assert.equal(fsAuxDocs[0].items.length, 1);
  assert.deepEqual(fsAuxDocs[0].items[0].records, [{ playerId: otherPlayerUuid, status: 'A' }]);
  assert.equal(fsAuxDocs[1].items.length, 1);
  assert.deepEqual(fsAuxDocs[1].items[0].convocatoria, [otherPlayerUuid]);
  assert.deepEqual(fsAuxDocs[1].items[0].alineacion_propuesta, { GK: otherPlayerUuid });

  // Tombstones: name tombstone removed, unrelated preserved, UUID tombstones active
  assert.ok(!fsScoutingDeleted.includes('celia porras'));
  assert.ok(fsScoutingDeleted.includes('unrelated-deleted-id'));
  assert.ok(fsScoutingDeleted.includes(CELIA_KEEP_UUID));
  assert.ok(fsScoutingDeleted.includes(extraCeliaUuid));

  const teamDelAfter = JSON.parse(
    memoryLocalStore.get('team_deleted_players_SENIOR FEMENINO') || '[]'
  );
  assert.ok(!teamDelAfter.some((d: any) => String(d.fullName || '').includes('celia porras')));
  assert.ok(teamDelAfter.some((d: any) => d.id === 'unrelated-team-del'));
  assert.ok(teamDelAfter.some((d: any) => d.id === CELIA_KEEP_UUID && d.fullName === ''));

  // Simulate stale device pull: NONE of Celia's records reappear, unrelated homonym "otra" or otherPlayer survives
  const staleResyncScouting = mergeScoutingPlayerRecords({
    cloudItems: fsScoutingItems,
    localItems: [celiaKeep, celiaDel1, extraCelia, otherPlayer],
    deletedIds: fsScoutingDeleted,
    cloudSyncedAtMs: Date.now(),
  });
  assert.deepEqual(staleResyncScouting.map((p: any) => p.id), [otherPlayerUuid]);

  const staleResyncRoster = mergeTeamRosterRecords({
    cloudItems: fsRosters[0].items,
    localItems: [{ ...celiaKeep, _updatedAtMs: 1700000000000 }, otherPlayer],
    deletedPlayers: fsRosters[0].deletedPlayers,
    teamName: 'SENIOR FEMENINO',
    cloudSyncedAtMs: Date.now(),
    isCloudAuthoritative: true,
  });
  assert.deepEqual(staleResyncRoster.map((p: any) => p.id), [otherPlayerUuid]);

  // Supabase RLS blocked status reported cleanly without failing purge
  assert.equal(result.supabase.status, 'blocked_by_rls');
  assert.deepEqual(result.supabase.pendingTables, [
    'public.players',
    'public.player_attributes',
    'public.player_tags',
  ]);
  assert.equal(result.postVerification.scoutingVisibleCountAfter, 0);
  assert.equal(result.postVerification.plantillaRemainingCountAfter, 0);
  assert.equal(result.postVerification.nameTombstonesRemaining, 0);
});

test('FULL PURGE deletes from Supabase when admin RLS read/write is verified', async () => {
  const deletedFromSb: { tags: string[]; attrs: string[]; players: string[] } = {
    tags: [],
    attrs: [],
    players: [],
  };
  let fsScoutingItems: any[] = [];
  let fsScoutingDeleted: string[] = [];

  setControlledRecoveryDriverForTests({
    getAuthUser: () => ({
      uid: 'admin-uid-1',
      email: 'angel.saguar@telefonica.net',
      emailVerified: true,
    }),
    readFirestoreScoutingSnapshot: async () => ({
      items: fsScoutingItems,
      deletedScoutingPlayers: fsScoutingDeleted,
      chunkCount: 1,
      docExists: true,
    }),
    readFirestoreAttributesSnapshot: async () => [],
    readFirestoreTeamRostersDetailed: async () => [],
    readFirestoreAuxiliaryGestionDocs: async () => [],
    readIndexedDbPlayers: async () => [],
    readSupabasePlayersAudit: async () => ({
      rows: [{ id: CELIA_KEEP_UUID, nombre: 'CELIA', apellidos: 'PORRAS' }],
      complete: true,
      exactCount: 1,
      reason: null,
    }),
    writeFirestoreScoutingMaster: async ({ items, deletedScoutingPlayers }) => {
      fsScoutingItems = items;
      fsScoutingDeleted = deletedScoutingPlayers;
      return { wrote: true, chunkCount: 1 };
    },
    writeIndexedDbPlayers: async () => {},
    readLocalTombstones: () => ({ scoutingDeletedIds: [], teamDeletedByTeam: new Map() }),
    deleteSupabasePlayerTagsByPlayerIds: async (ids) => {
      deletedFromSb.tags = ids;
      return { deletedCount: 2, errors: [] };
    },
    deleteSupabaseAttributesByPlayerIds: async (ids) => {
      deletedFromSb.attrs = ids;
      return { deletedCount: 41, errors: [] };
    },
    deleteSupabasePlayersByIds: async (ids) => {
      deletedFromSb.players = ids;
      return { deletedCount: 3, errors: [] };
    },
  });

  const result = await executeCeliaPorrasFullPurge({
    actor: ADMIN_ACTOR,
    confirmed: true,
  });

  assert.equal(result.ok, true);
  assert.equal(result.supabase.status, 'deleted');
  assert.equal(result.supabase.playersDeleted, 3);
  assert.equal(result.supabase.attributesDeleted, 41);
  assert.equal(result.supabase.playerTagsDeleted, 2);
  assert.deepEqual(deletedFromSb.players, [...CELIA_ALL_KNOWN_UUIDS]);
  assert.deepEqual(result.supabase.pendingTables, []);
});
