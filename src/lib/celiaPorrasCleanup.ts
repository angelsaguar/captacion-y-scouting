import { JUGADORAS_ADJUNTAS } from '@/data/jugadorasData';
import { setControlledRecoveryLock } from './clubAccessAndSync';
import {
  assertAdminRecoveryActor,
  extractRecoveryPlayersFromJsonInput,
  getActiveControlledRecoveryDriverForExecution,
  getActiveControlledRecoveryDriverForReadOnlyAudit,
  SupabasePlayersReadAudit,
} from './controlledPlayerRecovery';
import { RbacActorLike } from './permissions';
import {
  DeletedPlayerTombstone,
  getTeamRosterCloudMeta,
  isPlayerDeletedInScoutingOrTeams,
  isPlayerMarkedDeleted,
  isStrictScopedPlayerMatch,
  isTeamRosterStorageKey,
  mergeDeletedPlayerTombstones,
  mergeScoutingPlayerRecords,
  normalizeDeletedPlayerTombstones,
  normalizeTeamCompareKey,
  reconcilePlayersDirectoryList,
  saveScoutingDeletedList,
  saveTeamRosterDeletedTombstones,
} from './rosterSync';
import { SCOUTING_PLAYERS_UPDATED_EVENT } from './scoutingPlayersStore';
import { supabase } from './supabase';
import { cleanPhotoUrl, normalizePlayerNameKey } from './utils';

export const CELIA_KEEP_UUID = 'df82f533-dcd5-4178-b3a9-6c68bf215fe0';
export const CELIA_DELETE_UUIDS = [
  '23f36cbb-39b7-44b8-9bb5-b0da310f1130',
  'd5806fd3-5cbd-4f51-946b-30ba5157e20b',
] as const;
export const CELIA_ORPHAN_ATTR_UUID = 'ee1bca78-010d-41b5-a442-67ab0fe370a3';
export const CELIA_EXPECTED_NAME_KEY = 'celia porras';
export const CELIA_EXPECTED_ESTADO = 'Interesa';
export const CELIA_EXPECTED_TEAM = 'SENIOR FEMENINO';

const ALL_TARGET_UUIDS = [
  CELIA_KEEP_UUID,
  ...CELIA_DELETE_UUIDS,
  CELIA_ORPHAN_ATTR_UUID,
] as const;

export interface CeliaStorePresenceSummary {
  uuid: string;
  role: 'conservar' | 'eliminar' | 'huerfano_atributos';
  presentIn: {
    firestoreScouting: boolean;
    firestoreRosters: string[];
    indexedDB: boolean;
    localStoragePlayers: boolean;
    localStorageRosters: string[];
    supabasePlayers: 'presente' | 'ausente' | 'no_verificado_por_rls';
    recoveryJsonBatch: boolean | null;
  };
  snapshotSummary: Record<string, any> | null;
}

export interface CeliaAuxiliaryReferenceHit {
  storageKey: string;
  targetUuid: string;
  matchCount: number;
  detail: string;
}

export interface CeliaAttributeSourceStats {
  source: string;
  verified: boolean;
  reason?: string | null;
  totalRowsForUuid: number;
  zeroCount: number;
  nonZeroCount: number;
  sampleAttributes: Array<{ id?: string; player_id: string; atributo: string; valor: number }>;
}

export interface CeliaTombstoneRecordDetail {
  source:
    | 'localStorage:scouting_deleted_players'
    | 'firestore:club_sync/scouting_players_master.deletedScoutingPlayers'
    | 'localStorage:team_deleted_players'
    | 'firestore:club_sync/roster_team.deletedPlayers';
  team?: string | null;
  rawValue: unknown;
  matchedBy: 'uuid_eliminar' | 'uuid_conservar' | 'nombre_celia_porras';
  blocksKeptRecord: boolean;
  plannedAction: 'conservar' | 'neutralizar_nombre_en_ejecucion' | 'retirar_bloqueo_a_df82';
  reason: string;
}

export interface CeliaPlannedOperation {
  operationId: string;
  order: number;
  store:
    | 'firestore'
    | 'indexedDB'
    | 'localStorage'
    | 'supabase'
    | 'tombstones'
    | 'post_check';
  action: 'DELETE_BY_UUID' | 'ADD_UUID_TOMBSTONE' | 'NEUTRALIZE_NAME_TOMBSTONE' | 'DELETE_ORPHAN_ATTRS' | 'KEEP_INTACT';
  targetUuid: string;
  scope: string;
  description: string;
  canExecuteWithCurrentPermissions: boolean;
  permissionBlocker: string | null;
}

export interface CeliaPorrasCleanupDryRunReport {
  ok: boolean;
  dryRunOnly: true;
  writesExecuted: 0;
  generatedAt: string;
  actorEmail: string;
  decisions: {
    keepUuid: string;
    deleteUuids: string[];
    orphanAttributesUuid: string;
    expectedKeptEstado: string;
    expectedKeptTeam: string;
  };
  presenceByUuid: Record<string, CeliaStorePresenceSummary>;
  recordToKeep: {
    uuid: string;
    foundInStores: string[];
    sourceForPreview: string | null;
    currentFields: {
      nombre: string | null;
      apellidos: string | null;
      estado: string | null;
      equipo_asignado: string | null;
      equipo_actual: string | null;
      posicion: string | null;
      posicion_secundaria: string | null;
      anio_nacimiento: number | null;
      fecha_nacimiento: string | null;
      dorsal: string | null;
      lateralidad: string | null;
      potencial: number | null;
      es_plantilla: boolean | null;
      origen: string | null;
      created_at: string | null;
      updated_at: string | null;
    } | null;
    photoPreservation: {
      hasPhoto: boolean;
      photoBytes: number;
      photoPrefix: string | null;
      willRemainIntact: boolean;
    };
    matchesExpectedStatusAndTeam: boolean;
    discrepancies: string[];
  };
  recordsToDelete: Array<{
    uuid: string;
    matchMode: 'EXCLUSIVAMENTE_POR_UUID';
    foundInStores: string[];
    snapshotsByStore: Record<string, Record<string, any> | null>;
    auxiliaryReferences: CeliaAuxiliaryReferenceHit[];
    willDeleteCountByStore: {
      firestoreScouting: number;
      firestoreRosters: number;
      indexedDB: number;
      localStoragePlayers: number;
      localStorageRosters: number;
      supabasePlayers: number | 'no_verificado_por_rls';
    };
  }>;
  attributesAnalysis: {
    orphanUuid: string;
    recommendation: 'ELIMINAR_HUERFANOS_EN_CERO' | 'REASIGNAR_CON_REVISION';
    recommendationReason: string;
    totalsForEe1bca78: {
      maxCountInAnySingleSource: number;
      totalZeroAcrossSources: number;
      totalNonZeroAcrossSources: number;
    };
    byTargetUuid: {
      ee1bca78: CeliaAttributeSourceStats[];
      df82f533: CeliaAttributeSourceStats[];
      '23f36cbb': CeliaAttributeSourceStats[];
      d5806fd3: CeliaAttributeSourceStats[];
    };
    effectOnKeptPlayerIfZeroOrphansRemoved: string;
  };
  tombstonesPlan: {
    tombstonesToKeepCount: number;
    tombstonesToAdd: Array<{
      store: string;
      value: string;
      reason: string;
    }>;
    existingCeliaOrConflictTombstones: CeliaTombstoneRecordDetail[];
    keptPlayerBlockedBeforeCleanup: boolean;
    keptPlayerBlockedBeforeReasons: string[];
    keptPlayerBlockedAfterPlannedTombstones: boolean;
    keptPlayerBlockedAfterReasons: string[];
  };
  postCleanupSimulation: {
    scoutingDirectory: {
      celiaCountBeforeSimulation: number;
      celiaCountAfterSimulation: number;
      visibleUuidAfter: string | null;
      visibleEstadoAfter: string | null;
      visibleTeamAfter: string | null;
      visibleHasPhotoAfter: boolean;
      matchesExpectedSingleRecord: boolean;
    };
    plantillaSeniorFemenino: {
      existingEntriesInLocalRosterBefore: Array<Record<string, any>>;
      existingEntriesInFirestoreRosterBefore: Array<Record<string, any>>;
      eligibleViaSignedScoutingAfter: boolean;
      duplicateInPlantillaAfter: boolean;
      reason: string;
    };
    nameDeduplicationAudit: {
      currentHomonymRiskDetected: boolean;
      existingHomonymsFound: Array<{ id: string; anio_nacimiento: any; equipo_asignado: any; store: string }>;
      affectedCodePaths: string[];
      recommendedHardeningRule: string;
    };
  };
  auxiliaryDependenciesAllTargets: CeliaAuxiliaryReferenceHit[];
  residualReferencesAfterCleanup: {
    firestore: string;
    indexedDB: string;
    localStorage: string;
    supabase: string;
    auxiliaryStores: string;
  };
  permissionsAudit: {
    firestoreReadable: boolean;
    indexedDbReadable: boolean;
    supabaseAudit: SupabasePlayersReadAudit;
    supabasePlayerTagsStatus: 'verified' | 'blocked_rls' | 'skipped';
    supabasePlayerTagsError: string | null;
    blockedOperationsByPermissions: Array<{
      store: 'supabase' | 'firestore' | 'indexedDB' | 'localStorage';
      operation: string;
      reason: string;
    }>;
  };
  exactPlannedOperations: CeliaPlannedOperation[];
  risksAndInconsistencies: string[];
  postCleanupVerificationChecklist: string[];
}

export interface CeliaCleanupDryRunOverrides {
  readSupabasePlayerTags?: () => Promise<Array<{ player_id: string; tag_id: string }>>;
  readLocalStorageMap?: () => Record<string, string>;
}

function summarizePhoto(rawFoto: unknown): {
  hasPhoto: boolean;
  photoBytes: number;
  photoPrefix: string | null;
} {
  if (typeof rawFoto !== 'string') {
    return { hasPhoto: false, photoBytes: 0, photoPrefix: null };
  }
  const trimmed = rawFoto.trim();
  if (!trimmed || trimmed.toLowerCase() === 'null' || trimmed.toLowerCase() === 'undefined') {
    return { hasPhoto: false, photoBytes: 0, photoPrefix: null };
  }
  return {
    hasPhoto: true,
    photoBytes: trimmed.length,
    photoPrefix: trimmed.slice(0, 32),
  };
}

function summarizeRecord(p: any): Record<string, any> | null {
  if (!p || typeof p !== 'object') return null;
  const photo = summarizePhoto(p.foto_url);
  return {
    id: String(p.id || ''),
    codjugador: p.codjugador ?? null,
    nombre: p.nombre ?? null,
    apellidos: p.apellidos ?? null,
    estado: p.estado ?? null,
    equipo_asignado: p.equipo_asignado ?? null,
    equipo_actual: p.equipo_actual ?? null,
    posicion: p.posicion ?? null,
    posicion_secundaria: p.posicion_secundaria ?? null,
    anio_nacimiento: p.anio_nacimiento ?? null,
    fecha_nacimiento: p.fecha_nacimiento ?? null,
    dorsal: p.dorsal ?? null,
    lateralidad: p.lateralidad ?? null,
    potencial: p.potencial ?? null,
    es_plantilla: p.es_plantilla ?? null,
    origen: p.origen ?? null,
    created_at: p.created_at ?? null,
    updated_at: p.updated_at ?? p.updatedAt ?? null,
    attributesCount: Array.isArray(p.attributes) ? p.attributes.length : 0,
    ...photo,
  };
}

function safeReadLocalStorageSnapshot(
  overrideMap?: Record<string, string>
): Record<string, string> {
  if (overrideMap) return { ...overrideMap };
  const map: Record<string, string> = {};
  if (typeof localStorage === 'undefined') return map;
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (!k) continue;
    const val = localStorage.getItem(k);
    if (val !== null) map[k] = val;
  }
  return map;
}

function safeParseJsonArray(raw?: string | null): any[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function buildAttrStatsForTarget(params: {
  targetUuid: string;
  sourceName: string;
  rows: any[];
  verified: boolean;
  reason?: string | null;
}): CeliaAttributeSourceStats {
  const lower = params.targetUuid.toLowerCase();
  const matching = (Array.isArray(params.rows) ? params.rows : []).filter((row) => {
    if (!row || typeof row !== 'object') return false;
    const pid = String(row.player_id || '').trim().toLowerCase();
    const idStr = String(row.id || '').trim().toLowerCase();
    return pid === lower || idStr.includes(lower);
  });

  let zeroCount = 0;
  let nonZeroCount = 0;
  for (const r of matching) {
    const val = Number(r?.valor) || 0;
    if (val > 0) nonZeroCount++;
    else zeroCount++;
  }

  return {
    source: params.sourceName,
    verified: params.verified,
    ...(params.reason !== undefined ? { reason: params.reason } : {}),
    totalRowsForUuid: matching.length,
    zeroCount,
    nonZeroCount,
    sampleAttributes: matching.slice(0, 5).map((r) => ({
      ...(r.id ? { id: String(r.id) } : {}),
      player_id: String(r.player_id || ''),
      atributo: String(r.atributo || ''),
      valor: Number(r.valor) || 0,
    })),
  };
}

function scanAuxiliaryReferencesInStorageMap(
  storageMap: Record<string, string>
): CeliaAuxiliaryReferenceHit[] {
  const auxKeyPrefixesOrNames = [
    'team_evaluations_',
    'ud_poveda_physical_test_history',
    'afe_physical_test_history',
    'ud_poveda_anthropometric_history',
    'afe_anthropometric_history',
    'ud_lapoveda_table_attendance_sessions',
    'ud_lapoveda_table_match_plans',
    'ud_lapoveda_table_team_matches',
    'team_sessions_',
    'team_matches_',
    'team_gameplans_',
    'tactics',
  ];

  const hits: CeliaAuxiliaryReferenceHit[] = [];
  for (const [key, rawValue] of Object.entries(storageMap)) {
    const isAux = auxKeyPrefixesOrNames.some((p) => key === p || key.startsWith(p));
    if (!isAux || typeof rawValue !== 'string' || !rawValue) continue;
    const lowerRaw = rawValue.toLowerCase();
    for (const uuid of ALL_TARGET_UUIDS) {
      const lowerUuid = uuid.toLowerCase();
      if (!lowerRaw.includes(lowerUuid)) continue;
      let count = 0;
      let pos = lowerRaw.indexOf(lowerUuid);
      while (pos !== -1) {
        count++;
        pos = lowerRaw.indexOf(lowerUuid, pos + lowerUuid.length);
      }
      hits.push({
        storageKey: key,
        targetUuid: uuid,
        matchCount: count,
        detail: `Referencia detectada en clave auxiliar "${key}" (${count} coincidencia(s)).`,
      });
    }
  }
  return hits;
}

function checkKeptPlayerTombstoneBlock(params: {
  keptPlayer: Record<string, any>;
  scoutingDeletedList: string[];
  teamDeletedByTeam: Map<string, DeletedPlayerTombstone[]>;
}): { blocked: boolean; reasons: string[] } {
  const reasons: string[] = [];
  const pId = String(params.keptPlayer.id || CELIA_KEEP_UUID).trim().toLowerCase();
  const cleanN = String(params.keptPlayer.nombre || 'CELIA').trim();
  const cleanA = String(params.keptPlayer.apellidos || 'PORRAS').trim();
  const normKey = normalizePlayerNameKey(cleanN, cleanA);
  const simpleName = `${cleanN} ${cleanA}`.trim().toLowerCase();
  const updatedAtMs = (() => {
    const raw =
      params.keptPlayer._updatedAtMs ||
      params.keptPlayer.updated_at ||
      params.keptPlayer.updatedAt ||
      params.keptPlayer.created_at;
    if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
    if (typeof raw === 'string' && raw.trim()) {
      const parsed = Date.parse(raw);
      if (Number.isFinite(parsed)) return parsed;
    }
    return 0;
  })();

  for (const rawEntry of params.scoutingDeletedList || []) {
    const val = String(rawEntry || '').trim().toLowerCase();
    if (!val) continue;
    if (val === pId) {
      reasons.push(`scouting_deleted_players contiene el UUID conservado (${rawEntry}).`);
    } else if (normKey && val === normKey.toLowerCase()) {
      reasons.push(`scouting_deleted_players contiene el nombre normalizado "${rawEntry}".`);
    } else if (simpleName && val === simpleName) {
      reasons.push(`scouting_deleted_players contiene el nombre simple "${rawEntry}".`);
    }
  }

  const teamKey = normalizeTeamCompareKey(params.keptPlayer.equipo_asignado || CELIA_EXPECTED_TEAM);
  const teamTombstones = params.teamDeletedByTeam.get(teamKey) || [];
  for (const dp of teamTombstones) {
    const dpId = String(dp.id || '').trim().toLowerCase();
    const dpName = String(dp.fullName || '').trim().toLowerCase();
    const dpNorm = normalizePlayerNameKey(dpName, '');
    const delTs = Number(dp.deletedAtMs || 0);
    const notRevived = !(delTs > 0 && updatedAtMs > delTs);

    if (dpId && dpId === pId && notRevived) {
      reasons.push(
        `team_deleted_players_${teamKey} contiene el UUID conservado (${dp.id}) con deletedAtMs=${delTs || 0}.`
      );
    } else if (
      notRevived &&
      dpName &&
      ((normKey && dpNorm === normKey) || (simpleName && dpName === simpleName))
    ) {
      reasons.push(
        `team_deleted_players_${teamKey} contiene tombstone por nombre "${dp.fullName}" (id=${dp.id || 'N/A'}, deletedAtMs=${delTs || 0}) que bloquea por nombre a ${CELIA_KEEP_UUID}.`
      );
    }
  }

  const helperBlocked = isPlayerDeletedInScoutingOrTeams(
    {
      id: CELIA_KEEP_UUID,
      nombre: cleanN,
      apellidos: cleanA,
      equipo_asignado: params.keptPlayer.equipo_asignado || CELIA_EXPECTED_TEAM,
      _updatedAtMs: updatedAtMs,
    },
    params.scoutingDeletedList,
    params.teamDeletedByTeam
  );

  // Also check mergeScoutingPlayerRecords behavior with cloudSyncedAtMs
  const mergeTest = mergeScoutingPlayerRecords({
    cloudItems: [params.keptPlayer],
    localItems: [params.keptPlayer],
    deletedIds: params.scoutingDeletedList,
    cloudSyncedAtMs: Math.max(Date.now(), updatedAtMs + 1000),
  });
  if (mergeTest.length === 0 && !reasons.some((r) => r.includes('scouting_deleted_players'))) {
    reasons.push('mergeScoutingPlayerRecords descartó la ficha conservada por regla de tombstone en scouting.');
  }

  // Also check Plantilla isPlayerMarkedDeleted directly
  if (isPlayerMarkedDeleted({ id: CELIA_KEEP_UUID, nombre: cleanN, apellidos: cleanA }, teamTombstones, updatedAtMs) && reasons.length === 0) {
    reasons.push(`isPlayerMarkedDeleted bloqueó ${CELIA_KEEP_UUID} en ${teamKey}.`);
  }

  return {
    blocked: helperBlocked || reasons.length > 0 || mergeTest.length === 0,
    reasons,
  };
}

function classifyExistingTombstone(params: {
  source: CeliaTombstoneRecordDetail['source'];
  team?: string | null;
  rawValue: unknown;
  keptUpdatedAtMs: number;
}): CeliaTombstoneRecordDetail | null {
  const deleteSet = new Set(CELIA_DELETE_UUIDS.map((u) => u.toLowerCase()));
  if (typeof params.rawValue === 'string') {
    const val = params.rawValue.trim();
    const lower = val.toLowerCase();
    if (!lower) return null;
    if (deleteSet.has(lower)) {
      return {
        source: params.source,
        team: params.team ?? null,
        rawValue: params.rawValue,
        matchedBy: 'uuid_eliminar',
        blocksKeptRecord: false,
        plannedAction: 'conservar',
        reason: 'Tombstone estricto por UUID de registro antiguo a eliminar; no bloquea a df82f533.',
      };
    }
    if (lower === CELIA_KEEP_UUID.toLowerCase()) {
      return {
        source: params.source,
        team: params.team ?? null,
        rawValue: params.rawValue,
        matchedBy: 'uuid_conservar',
        blocksKeptRecord: true,
        plannedAction: 'retirar_bloqueo_a_df82',
        reason: 'El tombstone apunta al UUID conservado df82f533 y debe retirarse al ejecutar la limpieza.',
      };
    }
    if (normalizePlayerNameKey(val, '') === CELIA_EXPECTED_NAME_KEY || lower === CELIA_EXPECTED_NAME_KEY) {
      return {
        source: params.source,
        team: params.team ?? null,
        rawValue: params.rawValue,
        matchedBy: 'nombre_celia_porras',
        blocksKeptRecord: true,
        plannedAction: 'neutralizar_nombre_en_ejecucion',
        reason:
          'Tombstone por nombre "celia porras" en scouting bloquea cualquier homónimo incluyendo df82f533; debe sustituirse por los UUID eliminados únicamente.',
      };
    }
    return null;
  }

  if (params.rawValue && typeof params.rawValue === 'object') {
    const obj = params.rawValue as DeletedPlayerTombstone;
    const idLower = String(obj.id || '').trim().toLowerCase();
    const fullName = String(obj.fullName || '').trim().toLowerCase();
    const normName = normalizePlayerNameKey(fullName, '');
    const delTs = Number(obj.deletedAtMs || 0);
    const matchesName = normName === CELIA_EXPECTED_NAME_KEY || fullName === CELIA_EXPECTED_NAME_KEY;
    const isKeepId = idLower === CELIA_KEEP_UUID.toLowerCase();
    const isDeleteId = deleteSet.has(idLower);

    if (!isKeepId && !isDeleteId && !matchesName) {
      return null;
    }

    const teamMatchesKept =
      !params.team || normalizeTeamCompareKey(params.team) === normalizeTeamCompareKey(CELIA_EXPECTED_TEAM);
    const notRevived = !(delTs > 0 && params.keptUpdatedAtMs > delTs);
    const blocksKept = (isKeepId || (matchesName && teamMatchesKept)) && notRevived;

    if (isKeepId) {
      return {
        source: params.source,
        team: params.team ?? null,
        rawValue: params.rawValue,
        matchedBy: 'uuid_conservar',
        blocksKeptRecord: blocksKept,
        plannedAction: 'retirar_bloqueo_a_df82',
        reason: 'El tombstone referencia directamente al UUID conservado df82f533.',
      };
    }

    if (matchesName) {
      return {
        source: params.source,
        team: params.team ?? null,
        rawValue: params.rawValue,
        matchedBy: 'nombre_celia_porras',
        blocksKeptRecord: blocksKept,
        plannedAction: 'neutralizar_nombre_en_ejecucion',
        reason: isDeleteId
          ? `Tombstone de UUID antiguo (${obj.id}) incluye fullName="${obj.fullName}", lo que bloquearía por nombre a df82f533 en ${params.team || 'equipo'}; conviene conservar solo el id sin fullName.`
          : `Tombstone por nombre "${obj.fullName}" en ${params.team || 'equipo'} puede bloquear a df82f533.`,
      };
    }

    return {
      source: params.source,
      team: params.team ?? null,
      rawValue: params.rawValue,
      matchedBy: 'uuid_eliminar',
      blocksKeptRecord: false,
      plannedAction: 'conservar',
      reason: 'Tombstone por UUID antiguo sin nombre; no afecta a df82f533.',
    };
  }

  return null;
}

export async function runCeliaPorrasCleanupDryRun(params: {
  actor: RbacActorLike;
  recoveryBatchRawJson?: unknown;
  overrides?: CeliaCleanupDryRunOverrides;
}): Promise<CeliaPorrasCleanupDryRunReport> {
  assertAdminRecoveryActor(params.actor);

  let batchPlayers: any[] = [];
  let hasBatchInput = false;
  if (params.recoveryBatchRawJson !== undefined && params.recoveryBatchRawJson !== null && params.recoveryBatchRawJson !== '') {
    try {
      batchPlayers = extractRecoveryPlayersFromJsonInput(params.recoveryBatchRawJson).players;
      hasBatchInput = true;
    } catch {
      batchPlayers = [];
    }
  }

  const driver = getActiveControlledRecoveryDriverForReadOnlyAudit();
  setControlledRecoveryLock(true);
  try {
    const readSbAudit = driver.readSupabasePlayersAudit
      ? driver.readSupabasePlayersAudit
      : async (): Promise<SupabasePlayersReadAudit> => ({
          rows: [],
          complete: false,
          exactCount: null,
          reason: 'Auditoría de Supabase no disponible.',
        });

    const [
      firestoreScoutingSnap,
      firestoreTeamTombstones,
      firestoreTeamRostersMap,
      firestoreAttrs,
      supabaseAudit,
      indexedDbItems,
    ] = await Promise.all([
      driver.readFirestoreScoutingSnapshot(),
      driver.readFirestoreTeamRosterTombstones
        ? driver.readFirestoreTeamRosterTombstones()
        : Promise.resolve(new Map<string, DeletedPlayerTombstone[]>()),
      driver.readFirestoreTeamRostersItems
        ? driver.readFirestoreTeamRostersItems()
        : Promise.resolve(new Map<string, any[]>()),
      driver.readFirestoreAttributesSnapshot(),
      readSbAudit(),
      driver.readIndexedDbPlayers(),
    ]);

    const localStorageMap = safeReadLocalStorageSnapshot(params.overrides?.readLocalStorageMap?.());
    const localPlayersTable = safeParseJsonArray(localStorageMap['ud_lapoveda_table_players']);
    const localAttrs = driver.readLocalPlayerAttributes
      ? driver.readLocalPlayerAttributes()
      : safeParseJsonArray(localStorageMap['ud_lapoveda_table_player_attributes']);
    const localRosters = driver.readLocalTeamRosters
      ? driver.readLocalTeamRosters()
      : Object.entries(localStorageMap)
          .filter(([k]) => k.startsWith('team_roster_') && !k.startsWith('team_roster_cloud_meta_'))
          .map(([k, v]) => ({ team: k.slice('team_roster_'.length).trim(), items: safeParseJsonArray(v) }));
    const localTombstones = driver.readLocalTombstones();

    let supabaseAttrs: any[] = [];
    let supabaseAttrsVerified = false;
    let supabaseAttrsReason: string | null = supabaseAudit.complete
      ? null
      : supabaseAudit.reason || 'Lectura de Supabase bloqueada por RLS.';
    if (supabaseAudit.complete) {
      try {
        supabaseAttrs = await driver.readSupabaseAttributes();
        supabaseAttrsVerified = true;
      } catch (err: any) {
        supabaseAttrsVerified = false;
        supabaseAttrsReason = err?.message || 'Error leyendo public.player_attributes.';
      }
    }

    let supabasePlayerTags: Array<{ player_id: string; tag_id: string }> = [];
    let supabasePlayerTagsStatus: 'verified' | 'blocked_rls' | 'skipped' = supabaseAudit.complete
      ? 'verified'
      : 'blocked_rls';
    let supabasePlayerTagsError: string | null = supabaseAudit.complete
      ? null
      : supabaseAudit.reason || 'Lectura bloqueada por RLS en Supabase.';
    if (supabaseAudit.complete) {
      try {
        if (params.overrides?.readSupabasePlayerTags) {
          supabasePlayerTags = await params.overrides.readSupabasePlayerTags();
        } else {
          const { data, error } = await supabase
            .from('player_tags')
            .select('player_id, tag_id')
            .in('player_id', [...ALL_TARGET_UUIDS]);
          if (error) {
            supabasePlayerTagsStatus = 'blocked_rls';
            supabasePlayerTagsError = error.message;
          } else if (Array.isArray(data)) {
            supabasePlayerTags = data as any[];
          }
        }
      } catch (err: any) {
        supabasePlayerTagsStatus = 'blocked_rls';
        supabasePlayerTagsError = err?.message || 'Error leyendo public.player_tags.';
      }
    }

    const findById = (arr: any[], uuid: string) =>
      (Array.isArray(arr) ? arr : []).find(
        (item) => String(item?.id || '').trim().toLowerCase() === uuid.toLowerCase()
      ) || null;

    const findInRosterMap = (
      rosters: Array<{ team: string; items: any[] }>,
      uuid: string
    ): Array<{ team: string; record: any }> => {
      const hits: Array<{ team: string; record: any }> = [];
      for (const r of rosters) {
        const found = findById(r.items, uuid);
        if (found) hits.push({ team: r.team, record: found });
      }
      return hits;
    };

    const fsRosterList = Array.from(firestoreTeamRostersMap.entries()).map(([team, items]) => ({
      team,
      items,
    }));
    const sbRows = Array.isArray(supabaseAudit.rows) ? supabaseAudit.rows : [];

    const presenceByUuid: Record<string, CeliaStorePresenceSummary> = {};
    for (const uuid of ALL_TARGET_UUIDS) {
      const role: CeliaStorePresenceSummary['role'] =
        uuid === CELIA_KEEP_UUID
          ? 'conservar'
          : uuid === CELIA_ORPHAN_ATTR_UUID
            ? 'huerfano_atributos'
            : 'eliminar';
      const fsHit = findById(firestoreScoutingSnap.items, uuid);
      const fsRostersHits = findInRosterMap(fsRosterList, uuid);
      const idbHit = findById(indexedDbItems, uuid);
      const lsHit = findById(localPlayersTable, uuid);
      const lsRostersHits = findInRosterMap(localRosters, uuid);
      const sbHit = supabaseAudit.complete ? findById(sbRows, uuid) : null;
      const batchHit = hasBatchInput ? findById(batchPlayers, uuid) : null;

      presenceByUuid[uuid] = {
        uuid,
        role,
        presentIn: {
          firestoreScouting: Boolean(fsHit),
          firestoreRosters: fsRostersHits.map((h) => h.team),
          indexedDB: Boolean(idbHit),
          localStoragePlayers: Boolean(lsHit),
          localStorageRosters: lsRostersHits.map((h) => h.team),
          supabasePlayers: supabaseAudit.complete
            ? sbHit
              ? 'presente'
              : 'ausente'
            : 'no_verificado_por_rls',
          recoveryJsonBatch: hasBatchInput ? Boolean(batchHit) : null,
        },
        snapshotSummary: summarizeRecord(fsHit || idbHit || lsHit || sbHit || batchHit),
      };
    }

    // Build Record To Keep inspection
    const keepFs = findById(firestoreScoutingSnap.items, CELIA_KEEP_UUID);
    const keepIdb = findById(indexedDbItems, CELIA_KEEP_UUID);
    const keepLs = findById(localPlayersTable, CELIA_KEEP_UUID);
    const keepSb = supabaseAudit.complete ? findById(sbRows, CELIA_KEEP_UUID) : null;
    const keepBatch = hasBatchInput ? findById(batchPlayers, CELIA_KEEP_UUID) : null;

    const keepFoundInStores: string[] = [];
    if (keepFs) keepFoundInStores.push('firestore:scouting_players_master');
    if (keepIdb) keepFoundInStores.push('indexedDB:scouting_players');
    if (keepLs) keepFoundInStores.push('localStorage:ud_lapoveda_table_players');
    if (keepSb) keepFoundInStores.push('supabase:public.players');
    if (keepBatch) keepFoundInStores.push('json_recuperacion');
    for (const h of findInRosterMap(fsRosterList, CELIA_KEEP_UUID)) {
      keepFoundInStores.push(`firestore:roster_${h.team}`);
    }
    for (const h of findInRosterMap(localRosters, CELIA_KEEP_UUID)) {
      keepFoundInStores.push(`localStorage:team_roster_${h.team}`);
    }

    const keepRef = keepFs || keepIdb || keepLs || keepSb || keepBatch || null;
    const keepSourceLabel = keepFs
      ? 'firestore:scouting_players_master'
      : keepIdb
        ? 'indexedDB:scouting_players'
        : keepLs
          ? 'localStorage:ud_lapoveda_table_players'
          : keepSb
            ? 'supabase:public.players'
            : keepBatch
              ? 'json_recuperacion'
              : null;

    const keepPhotoMeta = summarizePhoto(keepRef?.foto_url);
    const keepDiscrepancies: string[] = [];
    if (!keepRef) {
      keepDiscrepancies.push(
        `No se encontró ${CELIA_KEEP_UUID} en ningún almacén activo ni en el JSON cargado.`
      );
    } else {
      if (String(keepRef.estado || '').trim() !== CELIA_EXPECTED_ESTADO) {
        keepDiscrepancies.push(
          `Estado actual "${keepRef.estado ?? null}" difiere de "${CELIA_EXPECTED_ESTADO}".`
        );
      }
      if (normalizeTeamCompareKey(keepRef.equipo_asignado) !== normalizeTeamCompareKey(CELIA_EXPECTED_TEAM)) {
        keepDiscrepancies.push(
          `Equipo asignado actual "${keepRef.equipo_asignado ?? null}" difiere de "${CELIA_EXPECTED_TEAM}".`
        );
      }
      if (!keepPhotoMeta.hasPhoto) {
        keepDiscrepancies.push('La ficha conservada localizada no contiene foto_url en la fuente consultada.');
      }
    }

    const auxHits = scanAuxiliaryReferencesInStorageMap(localStorageMap);

    // Build Records To Delete inspection
    const recordsToDelete = CELIA_DELETE_UUIDS.map((delUuid) => {
      const fsHit = findById(firestoreScoutingSnap.items, delUuid);
      const idbHit = findById(indexedDbItems, delUuid);
      const lsHit = findById(localPlayersTable, delUuid);
      const sbHit = supabaseAudit.complete ? findById(sbRows, delUuid) : null;
      const batchHit = hasBatchInput ? findById(batchPlayers, delUuid) : null;
      const fsRosterHits = findInRosterMap(fsRosterList, delUuid);
      const lsRosterHits = findInRosterMap(localRosters, delUuid);

      const stores: string[] = [];
      if (fsHit) stores.push('firestore:scouting_players_master');
      if (idbHit) stores.push('indexedDB:scouting_players');
      if (lsHit) stores.push('localStorage:ud_lapoveda_table_players');
      if (sbHit) stores.push('supabase:public.players');
      if (batchHit) stores.push('json_recuperacion');
      fsRosterHits.forEach((h) => stores.push(`firestore:roster_${h.team}`));
      lsRosterHits.forEach((h) => stores.push(`localStorage:team_roster_${h.team}`));

      const delAuxHits = auxHits.filter((h) => h.targetUuid.toLowerCase() === delUuid.toLowerCase());

      return {
        uuid: delUuid,
        matchMode: 'EXCLUSIVAMENTE_POR_UUID' as const,
        foundInStores: stores,
        snapshotsByStore: {
          firestoreScouting: summarizeRecord(fsHit),
          indexedDB: summarizeRecord(idbHit),
          localStoragePlayers: summarizeRecord(lsHit),
          supabasePlayers: supabaseAudit.complete ? summarizeRecord(sbHit) : { status: 'no_verificado_por_rls' },
          recoveryJsonBatch: summarizeRecord(batchHit),
        },
        auxiliaryReferences: delAuxHits,
        willDeleteCountByStore: {
          firestoreScouting: fsHit ? 1 : 0,
          firestoreRosters: fsRosterHits.length,
          indexedDB: idbHit ? 1 : 0,
          localStoragePlayers: lsHit ? 1 : 0,
          localStorageRosters: lsRosterHits.length,
          supabasePlayers: supabaseAudit.complete ? (sbHit ? 1 : 0) : ('no_verificado_por_rls' as const),
        },
      };
    });

    // Attributes analysis across all stores
    const embeddedAttrsOnKept = Array.isArray(keepRef?.attributes) ? keepRef.attributes : [];
    const collectAttrSourcesFor = (uuid: string): CeliaAttributeSourceStats[] => [
      buildAttrStatsForTarget({
        targetUuid: uuid,
        sourceName: `ficha_conservada_${CELIA_KEEP_UUID.slice(0, 8)}.attributes`,
        rows: embeddedAttrsOnKept,
        verified: Boolean(keepRef),
        reason: keepRef ? null : 'Ficha conservada no encontrada en memoria/almacenes.',
      }),
      buildAttrStatsForTarget({
        targetUuid: uuid,
        sourceName: 'firestore:club_sync/scouting_attributes_master',
        rows: firestoreAttrs,
        verified: true,
      }),
      buildAttrStatsForTarget({
        targetUuid: uuid,
        sourceName: 'localStorage:ud_lapoveda_table_player_attributes',
        rows: localAttrs,
        verified: true,
      }),
      buildAttrStatsForTarget({
        targetUuid: uuid,
        sourceName: 'supabase:public.player_attributes',
        rows: supabaseAttrs,
        verified: supabaseAttrsVerified,
        reason: supabaseAttrsReason,
      }),
    ];

    const ee1bSources = collectAttrSourcesFor(CELIA_ORPHAN_ATTR_UUID);
    const totalNonZeroEe1b = ee1bSources.reduce((acc, s) => acc + s.nonZeroCount, 0);
    const totalZeroEe1b = ee1bSources.reduce((acc, s) => acc + s.zeroCount, 0);
    const maxCountEe1b = ee1bSources.reduce((m, s) => Math.max(m, s.totalRowsForUuid), 0);

    const attrRecommendation =
      totalNonZeroEe1b > 0 ? 'REASIGNAR_CON_REVISION' : 'ELIMINAR_HUERFANOS_EN_CERO';
    const attrRecommendationReason =
      totalNonZeroEe1b > 0
        ? `Se detectaron ${totalNonZeroEe1b} atributo(s) con valor > 0 bajo ${CELIA_ORPHAN_ATTR_UUID}; para no perder puntuaciones reales deben revisarse y reasignarse a ${CELIA_KEEP_UUID}.`
        : `Todos los atributos detectados bajo ${CELIA_ORPHAN_ATTR_UUID} tienen valor 0 (0 evaluaciones reales). Conviene ELIMINAR las referencias huérfanas de ${CELIA_ORPHAN_ATTR_UUID} en las tablas sueltas y limpiar los atributos embebidos con ese player_id sin tocar ningún dato de ${CELIA_KEEP_UUID}: PlayerForm y PlayerDetail regeneran los 41 parámetros de INTERIOR en 0 automáticamente, manteniendo potencial=3 y media=0.0 sin inflar Firestore ni localStorage.`;

    // Tombstones analysis
    const keptUpdatedAtMs = (() => {
      const raw = keepRef?._updatedAtMs || keepRef?.updated_at || keepRef?.created_at || '2026-12-28T17:03:16.210Z';
      if (typeof raw === 'number') return raw;
      const parsed = Date.parse(String(raw));
      return Number.isFinite(parsed) ? parsed : 0;
    })();

    const existingTombstonesAudit: CeliaTombstoneRecordDetail[] = [];
    for (const v of localTombstones.scoutingDeletedIds) {
      const item = classifyExistingTombstone({
        source: 'localStorage:scouting_deleted_players',
        rawValue: v,
        keptUpdatedAtMs,
      });
      if (item) existingTombstonesAudit.push(item);
    }
    for (const v of firestoreScoutingSnap.deletedScoutingPlayers) {
      const item = classifyExistingTombstone({
        source: 'firestore:club_sync/scouting_players_master.deletedScoutingPlayers',
        rawValue: v,
        keptUpdatedAtMs,
      });
      if (item) existingTombstonesAudit.push(item);
    }
    localTombstones.teamDeletedByTeam.forEach((list, teamKey) => {
      for (const dp of list) {
        const item = classifyExistingTombstone({
          source: 'localStorage:team_deleted_players',
          team: teamKey,
          rawValue: dp,
          keptUpdatedAtMs,
        });
        if (item) existingTombstonesAudit.push(item);
      }
    });
    firestoreTeamTombstones.forEach((list, teamKey) => {
      for (const dp of list) {
        const item = classifyExistingTombstone({
          source: 'firestore:club_sync/roster_team.deletedPlayers',
          team: teamKey,
          rawValue: dp,
          keptUpdatedAtMs,
        });
        if (item) existingTombstonesAudit.push(item);
      }
    });

    const mergedScoutingDelBefore = Array.from(
      new Set([...localTombstones.scoutingDeletedIds, ...firestoreScoutingSnap.deletedScoutingPlayers])
    );
    const mergedTeamDelBefore = new Map<string, DeletedPlayerTombstone[]>();
    localTombstones.teamDeletedByTeam.forEach((list, teamKey) => {
      mergedTeamDelBefore.set(teamKey, normalizeDeletedPlayerTombstones(list));
    });
    firestoreTeamTombstones.forEach((list, teamKey) => {
      const prev = mergedTeamDelBefore.get(teamKey) || [];
      mergedTeamDelBefore.set(teamKey, mergeDeletedPlayerTombstones(prev, normalizeDeletedPlayerTombstones(list)));
    });

    const keptProbe = keepRef || {
      id: CELIA_KEEP_UUID,
      nombre: 'CELIA',
      apellidos: 'PORRAS',
      estado: CELIA_EXPECTED_ESTADO,
      equipo_asignado: CELIA_EXPECTED_TEAM,
      created_at: '2026-12-28T17:03:16.210Z',
    };

    const blockedBefore = checkKeptPlayerTombstoneBlock({
      keptPlayer: keptProbe,
      scoutingDeletedList: mergedScoutingDelBefore,
      teamDeletedByTeam: mergedTeamDelBefore,
    });

    // Simulate planned tombstone state after cleanup:
    // 1. Keep unrelated tombstones; replace any "celia porras" / df82 entries in scouting with ONLY the two deleted UUIDs.
    const deleteLowerSet = new Set(CELIA_DELETE_UUIDS.map((u) => u.toLowerCase()));
    const simulatedScoutingDelAfter = Array.from(
      new Set([
        ...mergedScoutingDelBefore.filter((entry) => {
          const low = String(entry || '').trim().toLowerCase();
          if (!low) return false;
          if (low === CELIA_KEEP_UUID.toLowerCase()) return false;
          if (low === CELIA_EXPECTED_NAME_KEY || normalizePlayerNameKey(low, '') === CELIA_EXPECTED_NAME_KEY) {
            return false;
          }
          return true;
        }),
        ...CELIA_DELETE_UUIDS,
      ])
    );

    const simulatedTeamDelAfter = new Map<string, DeletedPlayerTombstone[]>();
    mergedTeamDelBefore.forEach((list, teamKey) => {
      const cleanedList = list
        .filter((dp) => {
          const dpId = String(dp.id || '').trim().toLowerCase();
          const dpName = String(dp.fullName || '').trim().toLowerCase();
          const isNameCelia =
            dpName === CELIA_EXPECTED_NAME_KEY || normalizePlayerNameKey(dpName, '') === CELIA_EXPECTED_NAME_KEY;
          if (dpId === CELIA_KEEP_UUID.toLowerCase()) return false;
          // Drop pure name tombstones for CELIA PORRAS that have no deleted UUID
          if (isNameCelia && !deleteLowerSet.has(dpId)) return false;
          return true;
        })
        .map((dp) => {
          const dpId = String(dp.id || '').trim().toLowerCase();
          const dpName = String(dp.fullName || '').trim().toLowerCase();
          const isNameCelia =
            dpName === CELIA_EXPECTED_NAME_KEY || normalizePlayerNameKey(dpName, '') === CELIA_EXPECTED_NAME_KEY;
          // Strip fullName on tombstones belonging to the 2 deleted UUIDs so df82f533 is never blocked by name
          if (deleteLowerSet.has(dpId) && isNameCelia) {
            return { ...dp, fullName: '' };
          }
          return dp;
        });
      if (cleanedList.length > 0) {
        simulatedTeamDelAfter.set(teamKey, cleanedList);
      }
    });

    const blockedAfter = checkKeptPlayerTombstoneBlock({
      keptPlayer: keptProbe,
      scoutingDeletedList: simulatedScoutingDelAfter,
      teamDeletedByTeam: simulatedTeamDelAfter,
    });

    const existingScoutingLower = new Set(mergedScoutingDelBefore.map((v) => String(v || '').trim().toLowerCase()));
    const tombstonesToAdd = CELIA_DELETE_UUIDS.filter((u) => !existingScoutingLower.has(u.toLowerCase())).map(
      (u) => ({
        store: 'scouting_deleted_players (localStorage + firestore:scouting_players_master.deletedScoutingPlayers)',
        value: u,
        reason: 'Evitar reaparición del UUID antiguo al sincronizar con copias locales antiguas, sin bloquear por nombre a df82f533.',
      })
    );

    const totalKeepTombstonesCount =
      mergedScoutingDelBefore.filter((v) => {
        const low = String(v || '').trim().toLowerCase();
        return low !== CELIA_KEEP_UUID.toLowerCase() && low !== CELIA_EXPECTED_NAME_KEY;
      }).length + existingTombstonesAudit.filter((t) => t.plannedAction === 'conservar').length;

    // Simulate Scouting & Plantilla post-cleanup
    const stripDeletedFromPool = (pool: any[]) =>
      (Array.isArray(pool) ? pool : []).filter(
        (p) => !deleteLowerSet.has(String(p?.id || '').trim().toLowerCase())
      );

    const officialConverted = JUGADORAS_ADJUNTAS.map((j) => ({
      id: j.id,
      nombre: j.nombre,
      apellidos: j.apellidos,
      posicion: j.posicion,
      dorsal: j.dorsal,
      lateralidad: j.lateralidad || 'Derecho',
      anio_nacimiento: j.anio_nacimiento,
      fecha_nacimiento: j.fecha_nacimiento,
      foto_url: cleanPhotoUrl(j.foto_url),
      estado: 'Fichado',
      potencial: j.potencial,
      equipo_actual: j.equipo_actual || 'CLUB',
      equipo_asignado: 'SENIOR FEMENINO',
    }));

    const baseLocalScoutingPool = indexedDbItems.length > 0 ? indexedDbItems : keepRef ? [keepRef] : [];
    const beforeDirectory = reconcilePlayersDirectoryList({
      supabasePlayers: sbRows,
      localScoutingPlayers: baseLocalScoutingPool,
      teamRostersByTeam: localRosters.map((r) => ({ team: r.team, roster: r.items })),
      scoutingDeletedList: mergedScoutingDelBefore,
      teamDeletedByTeam: mergedTeamDelBefore,
      officialSeniorPlayers: officialConverted as any[],
      seniorFemeninoMeta: getTeamRosterCloudMeta(CELIA_EXPECTED_TEAM),
      seniorFemeninoRoster:
        localRosters.find((r) => normalizeTeamCompareKey(r.team) === 'SENIOR FEMENINO')?.items || [],
    });

    const afterLocalScoutingPool = stripDeletedFromPool(baseLocalScoutingPool);
    if (!afterLocalScoutingPool.some((p) => String(p?.id || '').toLowerCase() === CELIA_KEEP_UUID.toLowerCase()) && keepRef) {
      afterLocalScoutingPool.push(keepRef);
    }

    const afterDirectory = reconcilePlayersDirectoryList({
      supabasePlayers: stripDeletedFromPool(sbRows),
      localScoutingPlayers: afterLocalScoutingPool,
      teamRostersByTeam: localRosters.map((r) => ({
        team: r.team,
        roster: stripDeletedFromPool(r.items),
      })),
      scoutingDeletedList: simulatedScoutingDelAfter,
      teamDeletedByTeam: simulatedTeamDelAfter,
      officialSeniorPlayers: officialConverted as any[],
      seniorFemeninoMeta: getTeamRosterCloudMeta(CELIA_EXPECTED_TEAM),
      seniorFemeninoRoster: stripDeletedFromPool(
        localRosters.find((r) => normalizeTeamCompareKey(r.team) === 'SENIOR FEMENINO')?.items || []
      ),
    });

    const isCeliaRecord = (p: any) =>
      normalizePlayerNameKey(p?.nombre, p?.apellidos) === CELIA_EXPECTED_NAME_KEY ||
      ALL_TARGET_UUIDS.some((u) => u.toLowerCase() === String(p?.id || '').trim().toLowerCase());

    const celiaBeforeDir = beforeDirectory.filter(isCeliaRecord);
    const celiaAfterDir = afterDirectory.filter(isCeliaRecord);
    const visibleAfter = celiaAfterDir[0] || null;
    const visiblePhoto = summarizePhoto(visibleAfter?.foto_url);

    // Plantilla Senior Femenino check
    const localSeniorBefore = (
      localRosters.find((r) => normalizeTeamCompareKey(r.team) === 'SENIOR FEMENINO')?.items || []
    ).filter(isCeliaRecord);
    const fsSeniorBefore = (
      fsRosterList.find((r) => normalizeTeamCompareKey(r.team) === 'SENIOR FEMENINO')?.items || []
    ).filter(isCeliaRecord);
    const eligibleViaSignedScoutingAfter = Boolean(
      keepRef &&
        normalizeTeamCompareKey(keepRef.equipo_asignado) === 'SENIOR FEMENINO' &&
        !(
          keepRef.estado &&
          keepRef.estado !== 'Fichado' &&
          !keepRef.es_plantilla &&
          keepRef.origen !== 'plantilla'
        )
    );
    const residualPlantillaEntries = [...localSeniorBefore, ...fsSeniorBefore].filter(
      (p) => !deleteLowerSet.has(String(p?.id || '').trim().toLowerCase())
    );
    const duplicateInPlantillaAfter =
      eligibleViaSignedScoutingAfter || residualPlantillaEntries.length > 0;

    // Homonym deduplication audit (Requirement #7)
    const allKnownPlayersForHomonymAudit: Array<{ item: any; store: string }> = [
      ...firestoreScoutingSnap.items.map((item) => ({ item, store: 'firestore' })),
      ...indexedDbItems.map((item) => ({ item, store: 'indexedDB' })),
      ...sbRows.map((item) => ({ item, store: 'supabase' })),
      ...batchPlayers.map((item) => ({ item, store: 'json_recuperacion' })),
    ];
    const existingHomonymsFound: Array<{
      id: string;
      anio_nacimiento: any;
      equipo_asignado: any;
      store: string;
    }> = [];
    const seenHomonymKey = new Set<string>();
    for (const { item, store } of allKnownPlayersForHomonymAudit) {
      if (!item || normalizePlayerNameKey(item.nombre, item.apellidos) !== CELIA_EXPECTED_NAME_KEY) {
        continue;
      }
      const dedupKey = `${String(item.id || '')}:${store}`;
      if (seenHomonymKey.has(dedupKey)) continue;
      seenHomonymKey.add(dedupKey);
      existingHomonymsFound.push({
        id: String(item.id || ''),
        anio_nacimiento: item.anio_nacimiento ?? null,
        equipo_asignado: item.equipo_asignado ?? null,
        store,
      });
    }

    // Demonstrate current match weakness on homonyms with different anio_nacimiento or distinct UUIDs
    const currentMatchCollapsesDifferentBirthYear = isStrictScopedPlayerMatch(
      { id: CELIA_KEEP_UUID, nombre: 'CELIA', apellidos: 'PORRAS', anio_nacimiento: 2011, equipo_asignado: 'SENIOR FEMENINO' },
      { id: 'd5806fd3-5cbd-4f51-946b-30ba5157e20b', nombre: 'CELIA', apellidos: 'PORRAS', anio_nacimiento: 2001, equipo_asignado: null }
    );

    // Permissions Audit & Exact Planned Operations
    const blockedOperationsByPermissions: CeliaPorrasCleanupDryRunReport['permissionsAudit']['blockedOperationsByPermissions'] = [];
    if (!supabaseAudit.complete) {
      blockedOperationsByPermissions.push({
        store: 'supabase',
        operation: 'Lectura verificada de public.players y public.player_attributes',
        reason:
          supabaseAudit.reason ||
          'Bloqueado por RLS en Supabase (ej. permission denied for table users / is_admin()).',
      });
      blockedOperationsByPermissions.push({
        store: 'supabase',
        operation: `DELETE FROM public.players WHERE id IN ('${CELIA_DELETE_UUIDS.join("', '")}')`,
        reason:
          'La política rbac_players_delete_admin exige public.is_admin(); mientras RLS falle al validar public.users / JWT, el borrado SQL remoto queda bloqueado.',
      });
      blockedOperationsByPermissions.push({
        store: 'supabase',
        operation: `DELETE FROM public.player_attributes WHERE player_id IN ('${CELIA_ORPHAN_ATTR_UUID}', '${CELIA_DELETE_UUIDS.join("', '")}')`,
        reason:
          'La política rbac_player_attributes_delete_admin exige public.is_admin(); no verificable/ejecutable hasta sanear la visibilidad RLS/JWT del ADMIN.',
      });
    }

    const canExecuteSupabaseDelete = supabaseAudit.complete;
    const exactPlannedOperations: CeliaPlannedOperation[] = [
      {
        operationId: 'op-1-keep-df82',
        order: 1,
        store: 'firestore',
        action: 'KEEP_INTACT',
        targetUuid: CELIA_KEEP_UUID,
        scope: 'scouting_players_master + indexedDB + supabase',
        description: `Conservar intacta la ficha ${CELIA_KEEP_UUID} (CELIA PORRAS, estado "${CELIA_EXPECTED_ESTADO}", equipo "${CELIA_EXPECTED_TEAM}", foto_url ${keepPhotoMeta.photoBytes} bytes, sin modificar datos personales).`,
        canExecuteWithCurrentPermissions: true,
        permissionBlocker: null,
      },
      {
        operationId: 'op-2-del-firestore-scouting',
        order: 2,
        store: 'firestore',
        action: 'DELETE_BY_UUID',
        targetUuid: CELIA_DELETE_UUIDS.join(', '),
        scope: 'club_sync/scouting_players_master (+ shards)',
        description: `Eliminar exclusivamente por UUID (${CELIA_DELETE_UUIDS.join(', ')}) sin tocar df82f533 ni usar coincidencia por nombre.`,
        canExecuteWithCurrentPermissions: true,
        permissionBlocker: null,
      },
      {
        operationId: 'op-3-del-firestore-rosters',
        order: 3,
        store: 'firestore',
        action: 'DELETE_BY_UUID',
        targetUuid: CELIA_DELETE_UUIDS.join(', '),
        scope: 'club_sync/roster_*',
        description: `Purgar de cualquier documento de plantilla en Firestore entradas con id === 23f36cbb o d5806fd3 (sin borrar por nombre).`,
        canExecuteWithCurrentPermissions: true,
        permissionBlocker: null,
      },
      {
        operationId: 'op-4-del-idb-ls',
        order: 4,
        store: 'indexedDB',
        action: 'DELETE_BY_UUID',
        targetUuid: CELIA_DELETE_UUIDS.join(', '),
        scope: 'IndexedDB:scouting_players + localStorage:ud_lapoveda_table_players + team_roster_*',
        description: `Eliminar exclusivamente por UUID los registros ${CELIA_DELETE_UUIDS.join(' y ')} en IndexedDB y cachés locales.`,
        canExecuteWithCurrentPermissions: true,
        permissionBlocker: null,
      },
      {
        operationId: 'op-5-tombstones',
        order: 5,
        store: 'tombstones',
        action: blockedBefore.blocked ? 'NEUTRALIZE_NAME_TOMBSTONE' : 'ADD_UUID_TOMBSTONE',
        targetUuid: CELIA_DELETE_UUIDS.join(', '),
        scope: 'scouting_deleted_players + deletedScoutingPlayers + team_deleted_players_* + roster_*.deletedPlayers',
        description:
          'Registrar/conservar tombstones estrictamente por UUID para 23f36cbb y d5806fd3, y neutralizar cualquier tombstone por nombre "celia porras" o sobre df82f533.',
        canExecuteWithCurrentPermissions: true,
        permissionBlocker: null,
      },
      {
        operationId: 'op-6-attrs-ee1b',
        order: 6,
        store: 'localStorage',
        action: 'DELETE_ORPHAN_ATTRS',
        targetUuid: `${CELIA_ORPHAN_ATTR_UUID}, ${CELIA_DELETE_UUIDS.join(', ')}`,
        scope: 'scouting_attributes_master + ud_lapoveda_table_player_attributes + atributos embebidos con player_id=ee1bca78',
        description:
          attrRecommendation === 'ELIMINAR_HUERFANOS_EN_CERO'
            ? `Eliminar las referencias huérfanas con valor 0 asociadas a ${CELIA_ORPHAN_ATTR_UUID} y a los dos UUID eliminados.`
            : `Revisar y reasignar atributos > 0 de ${CELIA_ORPHAN_ATTR_UUID} a ${CELIA_KEEP_UUID}.`,
        canExecuteWithCurrentPermissions: true,
        permissionBlocker: null,
      },
      {
        operationId: 'op-7-del-supabase',
        order: 7,
        store: 'supabase',
        action: 'DELETE_BY_UUID',
        targetUuid: `${CELIA_DELETE_UUIDS.join(', ')} (y atributos ${CELIA_ORPHAN_ATTR_UUID})`,
        scope: 'public.players + public.player_attributes + public.player_tags',
        description: `Ejecutar DELETE por UUID en public.players (cascada a player_attributes/player_tags) y limpieza de player_attributes para ${CELIA_ORPHAN_ATTR_UUID}.`,
        canExecuteWithCurrentPermissions: canExecuteSupabaseDelete,
        permissionBlocker: canExecuteSupabaseDelete
          ? null
          : supabaseAudit.reason || 'Lectura/borrado bloqueado por RLS de Supabase (public.users / is_admin()).',
      },
    ];

    const risksAndInconsistencies: string[] = [];
    if (!supabaseAudit.complete) {
      risksAndInconsistencies.push(
        `Supabase bloqueado por RLS (${supabaseAudit.reason || 'permission denied'}): no se puede verificar ni ejecutar el DELETE remoto en public.players / public.player_attributes hasta corregir la visibilidad/JWT del ADMIN.`
      );
    }
    if (blockedBefore.blocked) {
      risksAndInconsistencies.push(
        `CRÍTICO: En el estado actual existen tombstones que bloquean a ${CELIA_KEEP_UUID}: ${blockedBefore.reasons.join(' | ')}`
      );
    }
    if (currentMatchCollapsesDifferentBirthYear) {
      risksAndInconsistencies.push(
        'La función actual isStrictScopedPlayerMatch fusiona por nombre normalizado dos UUID distintos aunque difiera anio_nacimiento (ej. 2001 vs 2011) o uno tenga equipo_asignado=null y el otro SENIOR FEMENINO. Conviene endurecerla tras la limpieza.'
      );
    }
    if (auxHits.length > 0) {
      risksAndInconsistencies.push(
        `Se detectaron ${auxHits.length} referencia(s) en almacenes auxiliares (evaluaciones/físico/antropometría/sesiones/partidos) que deben revisarse antes de borrar.`
      );
    }
    if (localSeniorBefore.length > 0 || fsSeniorBefore.length > 0) {
      risksAndInconsistencies.push(
        `Se detectaron ${localSeniorBefore.length} entrada(s) locales y ${fsSeniorBefore.length} en Firestore dentro de la plantilla SENIOR FEMENINO para CELIA PORRAS aunque su estado es "${CELIA_EXPECTED_ESTADO}".`
      );
    }
    if (!keepRef) {
      risksAndInconsistencies.push(
        `La ficha a conservar (${CELIA_KEEP_UUID}) no apareció en los almacenes consultados durante este DRY-RUN.`
      );
    }

    const postCleanupVerificationChecklist = [
      `Confirmar que en Firestore (scouting_players_master), IndexedDB (scouting_players) y Supabase (public.players) existe df82f533-dcd5-4178-b3a9-6c68bf215fe0 con estado="Interesa", equipo_asignado="SENIOR FEMENINO" y foto_url intacta.`,
      `Confirmar 0 apariciones de 23f36cbb-39b7-44b8-9bb5-b0da310f1130 y d5806fd3-5cbd-4f51-946b-30ba5157e20b en Firestore, IndexedDB, localStorage y Supabase.`,
      `Confirmar 0 atributos huérfanos con player_id="ee1bca78-010d-41b5-a442-67ab0fe370a3" en scouting_attributes_master, ud_lapoveda_table_player_attributes y public.player_attributes.`,
      `Confirmar que scouting_deleted_players contiene los UUID 23f36cbb y d5806fd3 pero NO contiene "celia porras" ni df82f533, y que isPlayerDeletedInScoutingOrTeams(df82f533) devuelve false.`,
      `Verificar en /players (Scouting) que aparece exactamente 1 tarjeta CELIA PORRAS (df82f533) con su foto, y en /gestion/plantilla (SENIOR FEMENINO) que no hay duplicados.`,
      `Sincronizar en dispositivos secundarios (PULL global) para propagar los tombstones por UUID sin resucitar los registros antiguos.`,
    ];

    return {
      ok: !blockedAfter.blocked && celiaAfterDir.length === 1 && !duplicateInPlantillaAfter,
      dryRunOnly: true,
      writesExecuted: 0,
      generatedAt: new Date().toISOString(),
      actorEmail: String(params.actor?.email || ''),
      decisions: {
        keepUuid: CELIA_KEEP_UUID,
        deleteUuids: [...CELIA_DELETE_UUIDS],
        orphanAttributesUuid: CELIA_ORPHAN_ATTR_UUID,
        expectedKeptEstado: CELIA_EXPECTED_ESTADO,
        expectedKeptTeam: CELIA_EXPECTED_TEAM,
      },
      presenceByUuid,
      recordToKeep: {
        uuid: CELIA_KEEP_UUID,
        foundInStores: keepFoundInStores,
        sourceForPreview: keepSourceLabel,
        currentFields: keepRef
          ? {
              nombre: keepRef.nombre ?? null,
              apellidos: keepRef.apellidos ?? null,
              estado: keepRef.estado ?? null,
              equipo_asignado: keepRef.equipo_asignado ?? null,
              equipo_actual: keepRef.equipo_actual ?? null,
              posicion: keepRef.posicion ?? null,
              posicion_secundaria: keepRef.posicion_secundaria ?? null,
              anio_nacimiento: keepRef.anio_nacimiento ?? null,
              fecha_nacimiento: keepRef.fecha_nacimiento ?? null,
              dorsal: keepRef.dorsal ?? null,
              lateralidad: keepRef.lateralidad ?? null,
              potencial: keepRef.potencial ?? null,
              es_plantilla: keepRef.es_plantilla ?? null,
              origen: keepRef.origen ?? null,
              created_at: keepRef.created_at ?? null,
              updated_at: keepRef.updated_at ?? keepRef.updatedAt ?? null,
            }
          : null,
        photoPreservation: {
          ...keepPhotoMeta,
          willRemainIntact: true,
        },
        matchesExpectedStatusAndTeam: Boolean(keepRef && keepDiscrepancies.length === 0),
        discrepancies: keepDiscrepancies,
      },
      recordsToDelete,
      attributesAnalysis: {
        orphanUuid: CELIA_ORPHAN_ATTR_UUID,
        recommendation: attrRecommendation,
        recommendationReason: attrRecommendationReason,
        totalsForEe1bca78: {
          maxCountInAnySingleSource: maxCountEe1b,
          totalZeroAcrossSources: totalZeroEe1b,
          totalNonZeroAcrossSources: totalNonZeroEe1b,
        },
        byTargetUuid: {
          ee1bca78: ee1bSources,
          df82f533: collectAttrSourcesFor(CELIA_KEEP_UUID),
          '23f36cbb': collectAttrSourcesFor(CELIA_DELETE_UUIDS[0]),
          d5806fd3: collectAttrSourcesFor(CELIA_DELETE_UUIDS[1]),
        },
        effectOnKeptPlayerIfZeroOrphansRemoved:
          'Sin impacto visual ni estadístico: PlayerForm inicializa los 41 parámetros de INTERIOR a 0 al abrir la ficha y PlayerDetail mantiene media 0.0 y potencial 3, eliminando 41 registros huérfanos innecesarios.',
      },
      tombstonesPlan: {
        tombstonesToKeepCount: totalKeepTombstonesCount,
        tombstonesToAdd,
        existingCeliaOrConflictTombstones: existingTombstonesAudit,
        keptPlayerBlockedBeforeCleanup: blockedBefore.blocked,
        keptPlayerBlockedBeforeReasons: blockedBefore.reasons,
        keptPlayerBlockedAfterPlannedTombstones: blockedAfter.blocked,
        keptPlayerBlockedAfterReasons: blockedAfter.reasons,
      },
      postCleanupSimulation: {
        scoutingDirectory: {
          celiaCountBeforeSimulation: celiaBeforeDir.length,
          celiaCountAfterSimulation: celiaAfterDir.length,
          visibleUuidAfter: visibleAfter ? String(visibleAfter.id || '') : null,
          visibleEstadoAfter: visibleAfter ? String(visibleAfter.estado || '') : null,
          visibleTeamAfter: visibleAfter?.equipo_asignado ?? null,
          visibleHasPhotoAfter: visiblePhoto.hasPhoto,
          matchesExpectedSingleRecord:
            celiaAfterDir.length === 1 &&
            String(visibleAfter?.id || '').toLowerCase() === CELIA_KEEP_UUID.toLowerCase() &&
            String(visibleAfter?.estado || '') === CELIA_EXPECTED_ESTADO,
        },
        plantillaSeniorFemenino: {
          existingEntriesInLocalRosterBefore: localSeniorBefore.map((p) => summarizeRecord(p) || {}),
          existingEntriesInFirestoreRosterBefore: fsSeniorBefore.map((p) => summarizeRecord(p) || {}),
          eligibleViaSignedScoutingAfter,
          duplicateInPlantillaAfter,
          reason: duplicateInPlantillaAfter
            ? 'Existen referencias previas en roster SENIOR FEMENINO que deben revisarse.'
            : `Correcto: ${CELIA_KEEP_UUID} tiene estado "${CELIA_EXPECTED_ESTADO}" (no Fichado) y es_plantilla=false, por lo que no se duplica en Plantilla SENIOR FEMENINO.`,
        },
        nameDeduplicationAudit: {
          currentHomonymRiskDetected: currentMatchCollapsesDifferentBirthYear,
          existingHomonymsFound,
          affectedCodePaths: [
            'src/lib/rosterSync.ts -> isStrictScopedPlayerMatch (colapsa por nombre sin verificar anio_nacimiento cuando ambos apellidos existen)',
            'src/lib/scoutingPlayersStore.ts -> findPlayerIndex (fallback por nombre sin comparar anio_nacimiento ni exigir ausencia de UUID distinto)',
            'src/pages/PlayerForm.tsx -> líneas 492-520 (búsqueda por normalizePlayerNameKey que originó el desalineamiento ee1bca78)',
          ],
          recommendedHardeningRule:
            'No fusionar nunca registros con UUID distintos únicamente por compartir nombre cuando difiera anio_nacimiento, fecha_nacimiento o equipo_asignado, ni en Scouting global sin coincidencia explícita de id o codjugador.',
        },
      },
      auxiliaryDependenciesAllTargets: auxHits,
      residualReferencesAfterCleanup: {
        firestore: `scouting_players_master: solo ${CELIA_KEEP_UUID} (0 referencias a 23f36cbb/d5806fd3); deletedScoutingPlayers con UUID 23f36cbb y d5806fd3; scouting_attributes_master: 0 filas de ee1bca78.`,
        indexedDB: `scouting_players: solo ${CELIA_KEEP_UUID} con fotografía intacta; 0 filas de 23f36cbb/d5806fd3.`,
        localStorage: `ud_lapoveda_table_players y ud_lapoveda_table_player_attributes sin 23f36cbb/d5806fd3/ee1bca78; scouting_deleted_players sin "celia porras".`,
        supabase: supabaseAudit.complete
          ? `public.players solo con ${CELIA_KEEP_UUID}; public.player_attributes y public.player_tags sin 23f36cbb/d5806fd3/ee1bca78.`
          : `PENDIENTE DE PERMISOS RLS (${supabaseAudit.reason || 'permission denied for table users'}): requiere desbloqueo previo de visibilidad/ADMIN RLS para limpiar public.players y public.player_attributes.`,
        auxiliaryStores:
          auxHits.length === 0
            ? '0 referencias residuales detectadas en evaluaciones, pruebas físicas, antropometría, sesiones o partidos.'
            : `Revisar ${auxHits.length} coincidencia(s) en almacenes auxiliares listadas en el informe.`,
      },
      permissionsAudit: {
        firestoreReadable: true,
        indexedDbReadable: true,
        supabaseAudit,
        supabasePlayerTagsStatus,
        supabasePlayerTagsError,
        blockedOperationsByPermissions,
      },
      exactPlannedOperations,
      risksAndInconsistencies,
      postCleanupVerificationChecklist,
    };
  } finally {
    setControlledRecoveryLock(false);
  }
}

export const CELIA_ALL_KNOWN_UUIDS = [
  '23f36cbb-39b7-44b8-9bb5-b0da310f1130',
  'd5806fd3-5cbd-4f51-946b-30ba5157e20b',
  'df82f533-dcd5-4178-b3a9-6c68bf215fe0',
  'ee1bca78-010d-41b5-a442-67ab0fe370a3',
] as const;

export interface CeliaFullPurgeOverrides {
  localStorageAdapter?: {
    keys: () => string[];
    getItem: (key: string) => string | null;
    setItem: (key: string, value: string) => void;
    removeItem?: (key: string) => void;
  };
}

export interface CeliaPorrasFullPurgeResult {
  ok: boolean;
  executedAt: string;
  actorEmail: string;
  purgedUuids: string[];
  extraDiscoveredUuids: string[];
  deletedRecordsByStore: {
    firestoreScouting: number;
    firestoreAttributes: number;
    firestoreRosters: Array<{ docId: string; team: string; removedCount: number }>;
    indexedDB: number;
    localStoragePlayers: number;
    localStorageAttributes: number;
    localStorageTags: number;
    localStorageRosters: Array<{ key: string; team: string; removedCount: number }>;
  };
  auxiliaryCleaned: {
    localStorageKeys: Array<{ key: string; referencesRemoved: number }>;
    firestoreDocs: Array<{ docId: string; category: string; team: string; referencesRemoved: number }>;
    totalReferencesRemoved: number;
  };
  tombstonesUpdated: {
    scoutingNameTombstonesRemoved: number;
    scoutingUuidTombstonesTotal: number;
    teamTombstonesCleanedTeams: string[];
    firestoreScoutingWrote: boolean;
    firestoreChunkCount: number;
  };
  supabase: {
    status: 'deleted' | 'blocked_by_rls' | 'partial_error';
    reason: string | null;
    playersDeleted: number;
    attributesDeleted: number;
    playerTagsDeleted: number;
    pendingTables: string[];
    pendingUuids: string[];
    errors: string[];
  };
  postVerification: {
    passed: boolean;
    firestoreScoutingRemaining: number;
    firestoreAttributesRemaining: number;
    firestoreRostersRemaining: number;
    firestoreAuxReferencesRemaining: number;
    indexedDbRemaining: number;
    localStoragePlayersRemaining: number;
    localStorageAttributesRemaining: number;
    localStorageTagsRemaining: number;
    localStorageRostersRemaining: number;
    localStorageAuxReferencesRemaining: number;
    nameTombstonesRemaining: number;
    allUuidTombstonesActiveInScouting: boolean;
    scoutingVisibleCountAfter: number;
    plantillaRemainingCountAfter: number;
  };
}

const AUX_HISTORY_KEYS = new Set([
  'ud_poveda_physical_test_history',
  'afe_physical_test_history',
  'ud_poveda_anthropometric_history',
  'afe_anthropometric_history',
]);

function isCeliaNameRecord(record: any): boolean {
  if (!record || typeof record !== 'object') return false;
  const n = String(record.nombre || '').trim();
  const a = String(record.apellidos || '').trim();
  if (n && normalizePlayerNameKey(n, a) === CELIA_EXPECTED_NAME_KEY) {
    return true;
  }
  const combinedCandidates = [record.fullName, record.player_name, record.playerName, record.name];
  for (const c of combinedCandidates) {
    if (typeof c === 'string' && c.trim() && normalizePlayerNameKey(c, '') === CELIA_EXPECTED_NAME_KEY) {
      return true;
    }
  }
  const pn = String(record.playerName || '').trim();
  const pa = String(record.playerLastName || '').trim();
  if (pn && normalizePlayerNameKey(pn, pa) === CELIA_EXPECTED_NAME_KEY) {
    return true;
  }
  return false;
}

function matchesAnyTargetUuid(val: unknown, targetUuidSet: Set<string>): boolean {
  if (typeof val !== 'string' && typeof val !== 'number') return false;
  const clean = String(val).trim().toLowerCase();
  return Boolean(clean && targetUuidSet.has(clean));
}

function containsAnyTargetUuid(str: string, targetUuidSet: Set<string>): boolean {
  const lower = str.toLowerCase();
  for (const u of targetUuidSet) {
    if (lower.includes(u)) return true;
  }
  return false;
}

function isTargetAttributeEntry(row: any, targetUuidSet: Set<string>): boolean {
  if (!row || typeof row !== 'object') return false;
  if (matchesAnyTargetUuid(row.player_id, targetUuidSet)) return true;
  if (matchesAnyTargetUuid(row.playerId, targetUuidSet)) return true;
  const idStr = String(row.id || '').trim();
  return Boolean(idStr && containsAnyTargetUuid(idStr, targetUuidSet));
}

function isTargetTagEntry(row: any, targetUuidSet: Set<string>): boolean {
  if (!row || typeof row !== 'object') return false;
  return (
    matchesAnyTargetUuid(row.player_id, targetUuidSet) ||
    matchesAnyTargetUuid(row.playerId, targetUuidSet)
  );
}

function isTargetPlayerEntry(p: any, targetUuidSet: Set<string>): boolean {
  if (!p || typeof p !== 'object') return false;
  return matchesAnyTargetUuid(p.id, targetUuidSet) || isCeliaNameRecord(p);
}

function isCeliaNameTombstoneString(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return false;
  return trimmed === CELIA_EXPECTED_NAME_KEY || normalizePlayerNameKey(trimmed, '') === CELIA_EXPECTED_NAME_KEY;
}

function cleanTeamTombstonesForFullPurge(params: {
  existing: DeletedPlayerTombstone[];
  targetUuidSet: Set<string>;
  canonicalUuids: string[];
  ensureUuidsPresent: boolean;
  purgeTs: number;
}): DeletedPlayerTombstone[] {
  const { existing, targetUuidSet, canonicalUuids, ensureUuidsPresent, purgeTs } = params;
  const cleaned: DeletedPlayerTombstone[] = [];
  const presentIds = new Set<string>();

  for (const dp of normalizeDeletedPlayerTombstones(existing)) {
    const dpId = String(dp.id || '').trim();
    const dpIdLower = dpId.toLowerCase();
    const isTargetId = Boolean(dpIdLower && targetUuidSet.has(dpIdLower));
    const isCeliaName = isCeliaNameTombstoneString(dp.fullName);

    // Drop pure name tombstones that do not reference a deleted UUID
    if (isCeliaName && !isTargetId) {
      continue;
    }

    if (isTargetId) {
      presentIds.add(dpIdLower);
      cleaned.push({
        id: dpId,
        ...(dp.codjugador ? { codjugador: dp.codjugador } : {}),
        fullName: '',
        deletedAtMs: Math.max(Number(dp.deletedAtMs || 0), purgeTs),
      });
      continue;
    }

    cleaned.push(dp);
  }

  if (ensureUuidsPresent) {
    for (const uuid of canonicalUuids) {
      const lower = uuid.toLowerCase();
      if (!presentIds.has(lower)) {
        presentIds.add(lower);
        cleaned.push({
          id: uuid,
          fullName: '',
          deletedAtMs: purgeTs,
        });
      }
    }
  }

  return normalizeDeletedPlayerTombstones(cleaned);
}

function pruneAuxiliaryEntityDeep(
  value: any,
  targetUuidSet: Set<string>
): { cleaned: any; removed: number } {
  if (value === null || value === undefined) return { cleaned: value, removed: 0 };

  if (typeof value === 'string') {
    if (matchesAnyTargetUuid(value, targetUuidSet) || isCeliaNameTombstoneString(value)) {
      return { cleaned: undefined, removed: 1 };
    }
    if ((value.startsWith('[') || value.startsWith('{')) && containsAnyTargetUuid(value, targetUuidSet)) {
      try {
        const parsed = JSON.parse(value);
        const sub = pruneAuxiliaryEntityDeep(parsed, targetUuidSet);
        if (sub.removed > 0) {
          return { cleaned: JSON.stringify(sub.cleaned), removed: sub.removed };
        }
      } catch {
        // Keep raw non-JSON string
      }
    }
    return { cleaned: value, removed: 0 };
  }

  if (Array.isArray(value)) {
    let removed = 0;
    const nextArr: any[] = [];
    for (const item of value) {
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        const itemId = item.playerId ?? item.player_id ?? item.id;
        if (matchesAnyTargetUuid(itemId, targetUuidSet) || isCeliaNameRecord(item)) {
          removed++;
          continue;
        }
        const sub = pruneAuxiliaryEntityDeep(item, targetUuidSet);
        removed += sub.removed;
        nextArr.push(sub.cleaned);
      } else if (typeof item === 'string') {
        if (matchesAnyTargetUuid(item, targetUuidSet) || isCeliaNameTombstoneString(item)) {
          removed++;
          continue;
        }
        nextArr.push(item);
      } else {
        const sub = pruneAuxiliaryEntityDeep(item, targetUuidSet);
        removed += sub.removed;
        if (sub.cleaned !== undefined) nextArr.push(sub.cleaned);
      }
    }
    return { cleaned: nextArr, removed };
  }

  if (typeof value === 'object') {
    let removed = 0;
    const nextObj: Record<string, any> = {};
    for (const [k, v] of Object.entries(value)) {
      if (matchesAnyTargetUuid(k, targetUuidSet)) {
        removed++;
        continue;
      }
      if (Array.isArray(v)) {
        const sub = pruneAuxiliaryEntityDeep(v, targetUuidSet);
        removed += sub.removed;
        nextObj[k] = sub.cleaned;
      } else if (v && typeof v === 'object') {
        const vId = (v as any).playerId ?? (v as any).player_id ?? (v as any).id;
        if (matchesAnyTargetUuid(vId, targetUuidSet) || isCeliaNameRecord(v)) {
          removed++;
          continue;
        }
        const sub = pruneAuxiliaryEntityDeep(v, targetUuidSet);
        removed += sub.removed;
        nextObj[k] = sub.cleaned;
      } else if (typeof v === 'string') {
        if (k !== 'id' && matchesAnyTargetUuid(v, targetUuidSet)) {
          removed++;
          continue;
        }
        if (k !== 'id' && k !== 'playerId' && k !== 'player_id' && (v.startsWith('[') || v.startsWith('{'))) {
          const sub = pruneAuxiliaryEntityDeep(v, targetUuidSet);
          removed += sub.removed;
          nextObj[k] = sub.cleaned;
        } else {
          nextObj[k] = v;
        }
      } else {
        nextObj[k] = v;
      }
    }
    return { cleaned: nextObj, removed };
  }

  return { cleaned: value, removed: 0 };
}

function cleanSurgicalAuxiliaryValue(
  keyOrCategory: string,
  parsed: any,
  targetUuidSet: Set<string>
): { cleaned: any; removedCount: number } {
  if (parsed === null || parsed === undefined) {
    return { cleaned: parsed, removedCount: 0 };
  }

  // 1. Keyed maps: team_evaluations_* & team_physical_tests_*
  if (
    keyOrCategory.startsWith('team_evaluations_') ||
    keyOrCategory.startsWith('team_physical_tests_')
  ) {
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      let removedCount = 0;
      const nextMap: Record<string, any> = {};
      for (const [playerKey, val] of Object.entries(parsed)) {
        if (matchesAnyTargetUuid(playerKey, targetUuidSet) || isCeliaNameRecord(val)) {
          removedCount++;
          continue;
        }
        nextMap[playerKey] = val;
      }
      return { cleaned: nextMap, removedCount };
    }
  }

  // 2. Flat history arrays (physical tests & anthropometry)
  if (AUX_HISTORY_KEYS.has(keyOrCategory)) {
    if (Array.isArray(parsed)) {
      let removedCount = 0;
      const nextList = parsed.filter((row) => {
        const hit =
          matchesAnyTargetUuid(row?.player_id, targetUuidSet) ||
          matchesAnyTargetUuid(row?.playerId, targetUuidSet) ||
          (typeof row?.id === 'string' && containsAnyTargetUuid(row.id, targetUuidSet)) ||
          isCeliaNameRecord(row);
        if (hit) removedCount++;
        return !hit;
      });
      return { cleaned: nextList, removedCount };
    }
  }

  // 3. Attendance sessions: NEVER delete the session — filter ONLY records[] / attendees[] / playerIds[]
  if (
    keyOrCategory === 'team_sessions' ||
    keyOrCategory.startsWith('team_sessions_') ||
    keyOrCategory === 'ud_lapoveda_table_attendance_sessions'
  ) {
    if (Array.isArray(parsed)) {
      let removedCount = 0;
      const nextSessions = parsed.map((session) => {
        if (!session || typeof session !== 'object') return session;
        const copy: Record<string, any> = { ...session };
        if (Array.isArray(session.records)) {
          copy.records = session.records.filter((rec: any) => {
            const recId = rec?.playerId ?? rec?.player_id ?? rec?.id;
            const hit = matchesAnyTargetUuid(recId, targetUuidSet) || isCeliaNameRecord(rec);
            if (hit) removedCount++;
            return !hit;
          });
        }
        if (Array.isArray(session.attendees)) {
          copy.attendees = session.attendees.filter((att: any) => {
            const hit =
              typeof att === 'string'
                ? matchesAnyTargetUuid(att, targetUuidSet) || isCeliaNameTombstoneString(att)
                : matchesAnyTargetUuid(att?.playerId ?? att?.player_id ?? att?.id, targetUuidSet) ||
                  isCeliaNameRecord(att);
            if (hit) removedCount++;
            return !hit;
          });
        }
        if (Array.isArray(session.playerIds)) {
          copy.playerIds = session.playerIds.filter((pid: any) => {
            const hit = matchesAnyTargetUuid(pid, targetUuidSet);
            if (hit) removedCount++;
            return !hit;
          });
        }
        return copy;
      });
      return { cleaned: nextSessions, removedCount };
    }
  }

  // 4. Match plans, team matches, tactics, club needs: NEVER delete the match/plan/tactic — only detach player references
  if (
    keyOrCategory === 'team_gameplans' ||
    keyOrCategory.startsWith('team_gameplans_') ||
    keyOrCategory === 'ud_lapoveda_table_match_plans' ||
    keyOrCategory === 'team_matches' ||
    keyOrCategory.startsWith('team_matches_') ||
    keyOrCategory === 'ud_lapoveda_table_team_matches' ||
    keyOrCategory === 'tactics' ||
    keyOrCategory === 'club_needs'
  ) {
    if (Array.isArray(parsed)) {
      let totalRemoved = 0;
      const nextItems = parsed.map((item) => {
        if (!item || typeof item !== 'object') return item;
        const { cleaned, removed } = pruneAuxiliaryEntityDeep(item, targetUuidSet);
        totalRemoved += removed;
        return cleaned;
      });
      return { cleaned: nextItems, removedCount: totalRemoved };
    }
    if (parsed && typeof parsed === 'object') {
      const { cleaned, removed } = pruneAuxiliaryEntityDeep(parsed, targetUuidSet);
      return { cleaned, removedCount: removed };
    }
  }

  return { cleaned: parsed, removedCount: 0 };
}

function isManagedAuxiliaryLocalKey(key: string): boolean {
  return (
    key.startsWith('team_evaluations_') ||
    key.startsWith('team_physical_tests_') ||
    AUX_HISTORY_KEYS.has(key) ||
    key.startsWith('team_sessions_') ||
    key === 'ud_lapoveda_table_attendance_sessions' ||
    key.startsWith('team_gameplans_') ||
    key === 'ud_lapoveda_table_match_plans' ||
    key.startsWith('team_matches_') ||
    key === 'ud_lapoveda_table_team_matches' ||
    key === 'tactics'
  );
}

export async function executeCeliaPorrasFullPurge(params: {
  actor: RbacActorLike;
  confirmed: boolean;
  overrides?: CeliaFullPurgeOverrides;
}): Promise<CeliaPorrasFullPurgeResult> {
  assertAdminRecoveryActor(params.actor);
  if (params.confirmed !== true) {
    throw new Error(
      'Confirmación explícita requerida para ejecutar la eliminación definitiva de CELIA PORRAS.'
    );
  }

  const lsAdapter = params.overrides?.localStorageAdapter || {
    keys: () => {
      if (typeof localStorage === 'undefined') return [];
      const out: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k) out.push(k);
      }
      return out;
    },
    getItem: (k: string) => (typeof localStorage !== 'undefined' ? localStorage.getItem(k) : null),
    setItem: (k: string, v: string) => {
      if (typeof localStorage !== 'undefined') localStorage.setItem(k, v);
    },
  };

  const driver = getActiveControlledRecoveryDriverForExecution();
  setControlledRecoveryLock(true);
  try {
    const purgeTs = Date.now();
    const readSbAudit = driver.readSupabasePlayersAudit
      ? driver.readSupabasePlayersAudit
      : async (): Promise<SupabasePlayersReadAudit> => ({
          rows: [],
          complete: false,
          exactCount: null,
          reason: 'Auditoría de Supabase no disponible.',
        });

    const readFsRostersDetailed = async () => {
      if (driver.readFirestoreTeamRostersDetailed) {
        return await driver.readFirestoreTeamRostersDetailed();
      }
      const [itemsMap, tombstonesMap] = await Promise.all([
        driver.readFirestoreTeamRostersItems
          ? driver.readFirestoreTeamRostersItems()
          : Promise.resolve(new Map<string, any[]>()),
        driver.readFirestoreTeamRosterTombstones
          ? driver.readFirestoreTeamRosterTombstones()
          : Promise.resolve(new Map<string, DeletedPlayerTombstone[]>()),
      ]);
      const teams = new Set<string>([...itemsMap.keys(), ...tombstonesMap.keys()]);
      return Array.from(teams).map((team) => ({
        baseId: `roster_${team}`,
        team,
        items: itemsMap.get(team) || [],
        deletedPlayers: tombstonesMap.get(team) || [],
        authoritative: false,
        chunkCount: 1,
      }));
    };

    // 1. Read all stores BEFORE writing
    const [
      fsScoutingBefore,
      fsAttrsBefore,
      fsRostersBefore,
      fsAuxDocsBefore,
      idbBefore,
      supabaseAuditBefore,
    ] = await Promise.all([
      driver.readFirestoreScoutingSnapshot(),
      driver.readFirestoreAttributesSnapshot(),
      readFsRostersDetailed(),
      driver.readFirestoreAuxiliaryGestionDocs
        ? driver.readFirestoreAuxiliaryGestionDocs()
        : Promise.resolve([]),
      driver.readIndexedDbPlayers(),
      readSbAudit(),
    ]);

    const allLsKeysBefore = lsAdapter.keys();
    const lsPlayersBefore = safeParseJsonArray(lsAdapter.getItem('ud_lapoveda_table_players'));
    const lsAttrsBefore = safeParseJsonArray(lsAdapter.getItem('ud_lapoveda_table_player_attributes'));
    const lsTagsBefore = safeParseJsonArray(lsAdapter.getItem('ud_lapoveda_table_player_tags'));
    const lsRosterKeysBefore = allLsKeysBefore.filter((k) => isTeamRosterStorageKey(k));
    const lsRostersBefore = lsRosterKeysBefore.map((k) => ({
      key: k,
      team: k.slice('team_roster_'.length).trim(),
      items: safeParseJsonArray(lsAdapter.getItem(k)),
    }));
    const localTombstonesBefore = driver.readLocalTombstones();

    // 2. Discover ALL UUIDs tied unequivocally to CELIA PORRAS
    const targetUuidSet = new Set<string>(CELIA_ALL_KNOWN_UUIDS.map((u) => u.toLowerCase()));
    const canonicalUuidMap = new Map<string, string>();
    for (const u of CELIA_ALL_KNOWN_UUIDS) {
      canonicalUuidMap.set(u.toLowerCase(), u);
    }
    const extraDiscoveredUuids: string[] = [];

    const registerDiscoveredPlayer = (p: any) => {
      if (!p || typeof p !== 'object') return;
      const pid = String(p.id || '').trim();
      const pidLower = pid.toLowerCase();
      const isMatch = Boolean((pidLower && targetUuidSet.has(pidLower)) || isCeliaNameRecord(p));
      if (!isMatch) return;
      if (pidLower && !targetUuidSet.has(pidLower)) {
        targetUuidSet.add(pidLower);
        canonicalUuidMap.set(pidLower, pid);
        extraDiscoveredUuids.push(pid);
      }
      if (Array.isArray(p.attributes)) {
        for (const attr of p.attributes) {
          const apid = String(attr?.player_id || attr?.playerId || '').trim();
          const apidLower = apid.toLowerCase();
          if (apidLower && !targetUuidSet.has(apidLower)) {
            targetUuidSet.add(apidLower);
            canonicalUuidMap.set(apidLower, apid);
            extraDiscoveredUuids.push(apid);
          }
        }
      }
    };

    [
      ...fsScoutingBefore.items,
      ...idbBefore,
      ...lsPlayersBefore,
      ...fsRostersBefore.flatMap((r) => r.items),
      ...lsRostersBefore.flatMap((r) => r.items),
      ...(supabaseAuditBefore.complete ? supabaseAuditBefore.rows : []),
    ].forEach(registerDiscoveredPlayer);

    const purgedUuids = Array.from(canonicalUuidMap.values());

    // 3. Build clean tombstones (NO name tombstones, strict UUID-only tombstones)
    const combinedScoutingTombstones = Array.from(
      new Set([
        ...localTombstonesBefore.scoutingDeletedIds,
        ...fsScoutingBefore.deletedScoutingPlayers,
      ])
    );
    let scoutingNameTombstonesRemoved = 0;
    const cleanedScoutingTombstones = combinedScoutingTombstones.filter((entry) => {
      if (isCeliaNameTombstoneString(entry)) {
        scoutingNameTombstonesRemoved++;
        return false;
      }
      return Boolean(String(entry || '').trim());
    });
    const nextScoutingDeletedIds = Array.from(
      new Set([...cleanedScoutingTombstones, ...purgedUuids])
    );

    // Determine affected team keys for team-level UUID tombstones
    const affectedTeamNorms = new Set<string>(['SENIOR FEMENINO']);
    for (const r of fsRostersBefore) {
      const norm = normalizeTeamCompareKey(r.team);
      if (
        r.items.some((p) => isTargetPlayerEntry(p, targetUuidSet)) ||
        r.deletedPlayers.some(
          (dp) =>
            matchesAnyTargetUuid(dp.id, targetUuidSet) || isCeliaNameTombstoneString(dp.fullName)
        )
      ) {
        if (norm) affectedTeamNorms.add(norm);
      }
    }
    for (const r of lsRostersBefore) {
      const norm = normalizeTeamCompareKey(r.team);
      if (r.items.some((p) => isTargetPlayerEntry(p, targetUuidSet)) && norm) {
        affectedTeamNorms.add(norm);
      }
    }
    localTombstonesBefore.teamDeletedByTeam.forEach((list, teamKey) => {
      if (
        list.some(
          (dp) =>
            matchesAnyTargetUuid(dp.id, targetUuidSet) || isCeliaNameTombstoneString(dp.fullName)
        )
      ) {
        const norm = normalizeTeamCompareKey(teamKey);
        if (norm) affectedTeamNorms.add(norm);
      }
    });

    // 4. Write Firestore Scouting Master + Attributes + Rosters
    const nextFsScoutingItems = fsScoutingBefore.items.filter(
      (p) => !isTargetPlayerEntry(p, targetUuidSet)
    );
    const fsScoutingRemoved = fsScoutingBefore.items.length - nextFsScoutingItems.length;
    const fsScoutingWriteRes = await driver.writeFirestoreScoutingMaster({
      items: nextFsScoutingItems,
      deletedScoutingPlayers: nextScoutingDeletedIds,
      previousChunkCount: fsScoutingBefore.chunkCount,
    });

    const nextFsAttrs = fsAttrsBefore.filter((row) => !isTargetAttributeEntry(row, targetUuidSet));
    const fsAttrsRemoved = fsAttrsBefore.length - nextFsAttrs.length;
    if (fsAttrsRemoved > 0) {
      await driver.writeFirestoreAttributesMaster(nextFsAttrs);
    }

    const fsRostersResult: Array<{ docId: string; team: string; removedCount: number }> = [];
    const teamTombstonesCleanedTeams = new Set<string>();

    for (const roster of fsRostersBefore) {
      const normTeam = normalizeTeamCompareKey(roster.team);
      const nextItems = roster.items.filter((p) => !isTargetPlayerEntry(p, targetUuidSet));
      const removedCount = roster.items.length - nextItems.length;
      const isAffected = affectedTeamNorms.has(normTeam);
      const cleanedDeleted = cleanTeamTombstonesForFullPurge({
        existing: roster.deletedPlayers,
        targetUuidSet,
        canonicalUuids: purgedUuids,
        ensureUuidsPresent: isAffected,
        purgeTs,
      });

      const tombstonesChanged =
        JSON.stringify(cleanedDeleted) !== JSON.stringify(roster.deletedPlayers);

      if ((removedCount > 0 || tombstonesChanged) && driver.writeFirestoreTeamRoster) {
        await driver.writeFirestoreTeamRoster({
          team: roster.team,
          items: nextItems,
          deletedPlayers: cleanedDeleted,
          authoritative: roster.authoritative,
          previousChunkCount: roster.chunkCount,
        });
        teamTombstonesCleanedTeams.add(roster.team);
      }
      if (removedCount > 0) {
        fsRostersResult.push({ docId: roster.baseId, team: roster.team, removedCount });
      }
    }

    // 5. Write IndexedDB
    const nextIdbItems = idbBefore.filter((p) => !isTargetPlayerEntry(p, targetUuidSet));
    const idbRemoved = idbBefore.length - nextIdbItems.length;
    if (idbRemoved > 0) {
      await driver.writeIndexedDbPlayers(nextIdbItems);
    }

    // 6. Write localStorage players, attributes, tags, rosters & tombstones
    const nextLsPlayers = lsPlayersBefore.filter((p) => !isTargetPlayerEntry(p, targetUuidSet));
    const lsPlayersRemoved = lsPlayersBefore.length - nextLsPlayers.length;
    if (lsPlayersRemoved > 0 && lsAdapter.getItem('ud_lapoveda_table_players') !== null) {
      lsAdapter.setItem('ud_lapoveda_table_players', JSON.stringify(nextLsPlayers));
    }

    const nextLsAttrs = lsAttrsBefore.filter((row) => !isTargetAttributeEntry(row, targetUuidSet));
    const lsAttrsRemoved = lsAttrsBefore.length - nextLsAttrs.length;
    if (lsAttrsRemoved > 0 && lsAdapter.getItem('ud_lapoveda_table_player_attributes') !== null) {
      lsAdapter.setItem('ud_lapoveda_table_player_attributes', JSON.stringify(nextLsAttrs));
    }

    const nextLsTags = lsTagsBefore.filter((row) => !isTargetTagEntry(row, targetUuidSet));
    const lsTagsRemoved = lsTagsBefore.length - nextLsTags.length;
    if (lsTagsRemoved > 0 && lsAdapter.getItem('ud_lapoveda_table_player_tags') !== null) {
      lsAdapter.setItem('ud_lapoveda_table_player_tags', JSON.stringify(nextLsTags));
    }

    const lsRostersResult: Array<{ key: string; team: string; removedCount: number }> = [];
    for (const r of lsRostersBefore) {
      const nextItems = r.items.filter((p) => !isTargetPlayerEntry(p, targetUuidSet));
      const removedCount = r.items.length - nextItems.length;
      if (removedCount > 0) {
        lsAdapter.setItem(r.key, JSON.stringify(nextItems));
        lsRostersResult.push({ key: r.key, team: r.team, removedCount });
      }
    }

    // Update localStorage tombstones strictly with UUIDs (removing "celia porras")
    if (params.overrides?.localStorageAdapter) {
      lsAdapter.setItem('scouting_deleted_players', JSON.stringify(nextScoutingDeletedIds));
    } else {
      saveScoutingDeletedList(nextScoutingDeletedIds);
    }

    const localTeamKeys = new Set<string>();
    for (const k of allLsKeysBefore) {
      if (k.startsWith('team_deleted_players_')) {
        const team = k.slice('team_deleted_players_'.length).trim();
        if (team) localTeamKeys.add(team);
      }
    }
    for (const normTeam of affectedTeamNorms) {
      if (!Array.from(localTeamKeys).some((t) => normalizeTeamCompareKey(t) === normTeam)) {
        localTeamKeys.add(normTeam);
      }
    }

    for (const teamName of localTeamKeys) {
      const key = `team_deleted_players_${teamName}`;
      const existingList = normalizeDeletedPlayerTombstones(safeParseJsonArray(lsAdapter.getItem(key)));
      const normTeam = normalizeTeamCompareKey(teamName);
      const ensureUuidsPresent = affectedTeamNorms.has(normTeam);
      const nextList = cleanTeamTombstonesForFullPurge({
        existing: existingList,
        targetUuidSet,
        canonicalUuids: purgedUuids,
        ensureUuidsPresent,
        purgeTs,
      });
      if (nextList.length > 0 || lsAdapter.getItem(key) !== null) {
        if (params.overrides?.localStorageAdapter) {
          lsAdapter.setItem(key, JSON.stringify(nextList));
        } else {
          saveTeamRosterDeletedTombstones(teamName, nextList);
        }
        teamTombstonesCleanedTeams.add(teamName);
      }
    }

    // 7. Surgical Auxiliary Reference Cleanup (localStorage + Firestore club_sync)
    const auxLsCleaned: Array<{ key: string; referencesRemoved: number }> = [];
    for (const key of allLsKeysBefore) {
      if (!isManagedAuxiliaryLocalKey(key)) continue;
      const raw = lsAdapter.getItem(key);
      if (!raw) continue;
      try {
        const parsed = JSON.parse(raw);
        const { cleaned, removedCount } = cleanSurgicalAuxiliaryValue(key, parsed, targetUuidSet);
        if (removedCount > 0) {
          lsAdapter.setItem(key, JSON.stringify(cleaned));
          auxLsCleaned.push({ key, referencesRemoved: removedCount });
        }
      } catch {
        // Ignore unparseable auxiliary keys
      }
    }

    const auxFsCleaned: Array<{
      docId: string;
      category: string;
      team: string;
      referencesRemoved: number;
    }> = [];
    for (const docItem of fsAuxDocsBefore) {
      const { cleaned, removedCount } = cleanSurgicalAuxiliaryValue(
        docItem.category,
        docItem.items,
        targetUuidSet
      );
      if (removedCount > 0 && driver.writeFirestoreAuxiliaryGestionDoc) {
        await driver.writeFirestoreAuxiliaryGestionDoc({
          docId: docItem.docId,
          module: docItem.module,
          category: docItem.category,
          team: docItem.team,
          items: Array.isArray(cleaned) ? cleaned : docItem.items,
        });
        auxFsCleaned.push({
          docId: docItem.docId,
          category: docItem.category,
          team: docItem.team,
          referencesRemoved: removedCount,
        });
      }
    }

    // 8. Supabase remote deletion (only if verified & allowed by RLS; NEVER weaken RLS)
    let supabaseResult: CeliaPorrasFullPurgeResult['supabase'];
    if (!supabaseAuditBefore.complete) {
      supabaseResult = {
        status: 'blocked_by_rls',
        reason:
          supabaseAuditBefore.reason ||
          'Lectura/borrado bloqueado por políticas RLS en Supabase; no se debilitan políticas ni se exponen claves.',
        playersDeleted: 0,
        attributesDeleted: 0,
        playerTagsDeleted: 0,
        pendingTables: ['public.players', 'public.player_attributes', 'public.player_tags'],
        pendingUuids: [...purgedUuids],
        errors: [],
      };
    } else {
      const tagsDelRes = driver.deleteSupabasePlayerTagsByPlayerIds
        ? await driver.deleteSupabasePlayerTagsByPlayerIds(purgedUuids)
        : { deletedCount: 0, errors: ['deleteSupabasePlayerTagsByPlayerIds no disponible.'] };
      const attrsDelRes = driver.deleteSupabaseAttributesByPlayerIds
        ? await driver.deleteSupabaseAttributesByPlayerIds(purgedUuids)
        : { deletedCount: 0, errors: ['deleteSupabaseAttributesByPlayerIds no disponible.'] };
      const playersDelRes = driver.deleteSupabasePlayersByIds
        ? await driver.deleteSupabasePlayersByIds(purgedUuids)
        : { deletedCount: 0, errors: ['deleteSupabasePlayersByIds no disponible.'] };

      const allErrors = [
        ...tagsDelRes.errors,
        ...attrsDelRes.errors,
        ...playersDelRes.errors,
      ];
      const hasRlsError = allErrors.some((e) =>
        /rls|permission|policy|denied|forbidden|jwt/i.test(e)
      );
      const pendingTables: string[] = [];
      if (playersDelRes.errors.length > 0) pendingTables.push('public.players');
      if (attrsDelRes.errors.length > 0) pendingTables.push('public.player_attributes');
      if (tagsDelRes.errors.length > 0) pendingTables.push('public.player_tags');

      supabaseResult = {
        status:
          allErrors.length === 0
            ? 'deleted'
            : hasRlsError
              ? 'blocked_by_rls'
              : 'partial_error',
        reason: allErrors.length > 0 ? allErrors.join(' | ') : null,
        playersDeleted: playersDelRes.deletedCount,
        attributesDeleted: attrsDelRes.deletedCount,
        playerTagsDeleted: tagsDelRes.deletedCount,
        pendingTables,
        pendingUuids: pendingTables.length > 0 ? [...purgedUuids] : [],
        errors: allErrors,
      };
    }

    // 9. Post-Purge Verification across readable stores
    const [
      fsScoutingAfter,
      fsAttrsAfter,
      fsRostersAfter,
      fsAuxDocsAfter,
      idbAfter,
    ] = await Promise.all([
      driver.readFirestoreScoutingSnapshot(),
      driver.readFirestoreAttributesSnapshot(),
      readFsRostersDetailed(),
      driver.readFirestoreAuxiliaryGestionDocs
        ? driver.readFirestoreAuxiliaryGestionDocs()
        : Promise.resolve([]),
      driver.readIndexedDbPlayers(),
    ]);

    const lsKeysAfter = lsAdapter.keys();
    const lsPlayersAfter = safeParseJsonArray(lsAdapter.getItem('ud_lapoveda_table_players'));
    const lsAttrsAfter = safeParseJsonArray(lsAdapter.getItem('ud_lapoveda_table_player_attributes'));
    const lsTagsAfter = safeParseJsonArray(lsAdapter.getItem('ud_lapoveda_table_player_tags'));
    const lsRostersAfter = lsKeysAfter
      .filter((k) => isTeamRosterStorageKey(k))
      .map((k) => ({
        team: k.slice('team_roster_'.length).trim(),
        items: safeParseJsonArray(lsAdapter.getItem(k)),
      }));

    const fsScoutingRemaining = fsScoutingAfter.items.filter((p) =>
      isTargetPlayerEntry(p, targetUuidSet)
    ).length;
    const fsAttributesRemaining = fsAttrsAfter.filter((r) =>
      isTargetAttributeEntry(r, targetUuidSet)
    ).length;
    const fsRostersRemaining = fsRostersAfter.reduce(
      (sum, r) => sum + r.items.filter((p) => isTargetPlayerEntry(p, targetUuidSet)).length,
      0
    );
    const fsAuxReferencesRemaining = fsAuxDocsAfter.reduce(
      (sum, d) => sum + cleanSurgicalAuxiliaryValue(d.category, d.items, targetUuidSet).removedCount,
      0
    );
    const indexedDbRemaining = idbAfter.filter((p) => isTargetPlayerEntry(p, targetUuidSet)).length;
    const localStoragePlayersRemaining = lsPlayersAfter.filter((p) =>
      isTargetPlayerEntry(p, targetUuidSet)
    ).length;
    const localStorageAttributesRemaining = lsAttrsAfter.filter((r) =>
      isTargetAttributeEntry(r, targetUuidSet)
    ).length;
    const localStorageTagsRemaining = lsTagsAfter.filter((r) =>
      isTargetTagEntry(r, targetUuidSet)
    ).length;
    const localStorageRostersRemaining = lsRostersAfter.reduce(
      (sum, r) => sum + r.items.filter((p) => isTargetPlayerEntry(p, targetUuidSet)).length,
      0
    );

    let localStorageAuxReferencesRemaining = 0;
    for (const k of lsKeysAfter) {
      if (!isManagedAuxiliaryLocalKey(k)) continue;
      const raw = lsAdapter.getItem(k);
      if (!raw) continue;
      try {
        localStorageAuxReferencesRemaining += cleanSurgicalAuxiliaryValue(
          k,
          JSON.parse(raw),
          targetUuidSet
        ).removedCount;
      } catch {}
    }

    const lsScoutingDeletedAfter = safeParseJsonArray(
      lsAdapter.getItem('scouting_deleted_players')
    ).map((v) => String(v || '').trim());
    const scoutingDeletedAfterAll = Array.from(
      new Set([...lsScoutingDeletedAfter, ...fsScoutingAfter.deletedScoutingPlayers])
    );

    let nameTombstonesRemaining = scoutingDeletedAfterAll.filter((v) =>
      isCeliaNameTombstoneString(v)
    ).length;
    const teamDeletedAfterMap = new Map<string, DeletedPlayerTombstone[]>();
    for (const k of lsKeysAfter) {
      if (!k.startsWith('team_deleted_players_')) continue;
      const t = k.slice('team_deleted_players_'.length).trim();
      const norm = normalizeTeamCompareKey(t);
      const list = normalizeDeletedPlayerTombstones(safeParseJsonArray(lsAdapter.getItem(k)));
      for (const dp of list) {
        if (isCeliaNameTombstoneString(dp.fullName)) nameTombstonesRemaining++;
      }
      if (norm) teamDeletedAfterMap.set(norm, list);
    }
    for (const r of fsRostersAfter) {
      for (const dp of r.deletedPlayers) {
        if (isCeliaNameTombstoneString(dp.fullName)) nameTombstonesRemaining++;
      }
    }

    const activeScoutingDelLower = new Set(
      fsScoutingAfter.deletedScoutingPlayers.map((v) => v.toLowerCase())
    );
    const localScoutingDelLower = new Set(lsScoutingDeletedAfter.map((v) => v.toLowerCase()));
    const allUuidTombstonesActiveInScouting = purgedUuids.every(
      (u) => activeScoutingDelLower.has(u.toLowerCase()) && localScoutingDelLower.has(u.toLowerCase())
    );

    const officialConverted = JUGADORAS_ADJUNTAS.map((j) => ({
      id: j.id,
      nombre: j.nombre,
      apellidos: j.apellidos,
      posicion: j.posicion,
      dorsal: j.dorsal,
      lateralidad: j.lateralidad || 'Derecho',
      anio_nacimiento: j.anio_nacimiento,
      fecha_nacimiento: j.fecha_nacimiento,
      foto_url: cleanPhotoUrl(j.foto_url),
      estado: 'Fichado',
      potencial: j.potencial,
      equipo_actual: j.equipo_actual || 'CLUB',
      equipo_asignado: 'SENIOR FEMENINO',
    }));

    const postDirectory = reconcilePlayersDirectoryList({
      supabasePlayers: [],
      localScoutingPlayers: idbAfter,
      teamRostersByTeam: lsRostersAfter.map((r) => ({ team: r.team, roster: r.items })),
      scoutingDeletedList: scoutingDeletedAfterAll,
      teamDeletedByTeam: teamDeletedAfterMap,
      officialSeniorPlayers: officialConverted as any[],
      seniorFemeninoMeta: getTeamRosterCloudMeta(CELIA_EXPECTED_TEAM),
      seniorFemeninoRoster:
        lsRostersAfter.find((r) => normalizeTeamCompareKey(r.team) === 'SENIOR FEMENINO')?.items || [],
    });

    const scoutingVisibleCountAfter = postDirectory.filter((p) =>
      isTargetPlayerEntry(p, targetUuidSet)
    ).length;
    const plantillaRemainingCountAfter = fsRostersRemaining + localStorageRostersRemaining;

    const passed =
      fsScoutingRemaining === 0 &&
      fsAttributesRemaining === 0 &&
      fsRostersRemaining === 0 &&
      fsAuxReferencesRemaining === 0 &&
      indexedDbRemaining === 0 &&
      localStoragePlayersRemaining === 0 &&
      localStorageAttributesRemaining === 0 &&
      localStorageTagsRemaining === 0 &&
      localStorageRostersRemaining === 0 &&
      localStorageAuxReferencesRemaining === 0 &&
      nameTombstonesRemaining === 0 &&
      allUuidTombstonesActiveInScouting &&
      scoutingVisibleCountAfter === 0 &&
      plantillaRemainingCountAfter === 0;

    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new Event('player-updated'));
      if (typeof CustomEvent !== 'undefined') {
        window.dispatchEvent(new CustomEvent(SCOUTING_PLAYERS_UPDATED_EVENT));
      }
    }

    return {
      ok: passed,
      executedAt: new Date(purgeTs).toISOString(),
      actorEmail: String(params.actor?.email || ''),
      purgedUuids,
      extraDiscoveredUuids,
      deletedRecordsByStore: {
        firestoreScouting: fsScoutingRemoved,
        firestoreAttributes: fsAttrsRemoved,
        firestoreRosters: fsRostersResult,
        indexedDB: idbRemoved,
        localStoragePlayers: lsPlayersRemoved,
        localStorageAttributes: lsAttrsRemoved,
        localStorageTags: lsTagsRemoved,
        localStorageRosters: lsRostersResult,
      },
      auxiliaryCleaned: {
        localStorageKeys: auxLsCleaned,
        firestoreDocs: auxFsCleaned,
        totalReferencesRemoved:
          auxLsCleaned.reduce((s, a) => s + a.referencesRemoved, 0) +
          auxFsCleaned.reduce((s, a) => s + a.referencesRemoved, 0),
      },
      tombstonesUpdated: {
        scoutingNameTombstonesRemoved,
        scoutingUuidTombstonesTotal: nextScoutingDeletedIds.length,
        teamTombstonesCleanedTeams: Array.from(teamTombstonesCleanedTeams),
        firestoreScoutingWrote: fsScoutingWriteRes.wrote,
        firestoreChunkCount: fsScoutingWriteRes.chunkCount,
      },
      supabase: supabaseResult,
      postVerification: {
        passed,
        firestoreScoutingRemaining: fsScoutingRemaining,
        firestoreAttributesRemaining: fsAttributesRemaining,
        firestoreRostersRemaining: fsRostersRemaining,
        firestoreAuxReferencesRemaining: fsAuxReferencesRemaining,
        indexedDbRemaining,
        localStoragePlayersRemaining,
        localStorageAttributesRemaining,
        localStorageTagsRemaining,
        localStorageRostersRemaining,
        localStorageAuxReferencesRemaining,
        nameTombstonesRemaining,
        allUuidTombstonesActiveInScouting,
        scoutingVisibleCountAfter,
        plantillaRemainingCountAfter,
      },
    };
  } finally {
    setControlledRecoveryLock(false);
  }
}
