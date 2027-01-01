import { collection, getDocs, query, where } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import { isAdminUser, RbacActorLike } from './permissions';
import {
  getRegisteredSupabaseAccessToken,
  isSupabaseConfigured,
  supabase,
} from './supabase';
import { normalizePlayerNameKey } from './utils';
import {
  ClubSyncUserLike,
  getActiveClubAuthUser,
  isStrictAdminEmail,
  setControlledRecoveryLock,
  upsertClubSyncDoc,
  writeControlledCleanupClubSyncCategoryDocByAdmin,
  writeControlledCleanupTeamRosterByAdmin,
  writeControlledRecoveryScoutingMasterByAdmin,
} from './clubAccessAndSync';
import {
  DeletedPlayerTombstone,
  getAllTeamDeletedTombstonesFromStorage,
  getScoutingDeletedList,
  isPlayerDeletedInScoutingOrTeams,
  mergeDeletedPlayerTombstones,
  normalizeDeletedPlayerTombstones,
  normalizeTeamCompareKey,
} from './rosterSync';
import {
  ensureScoutingPlayersHydrated,
  getScoutingLocalPlayers,
  saveScoutingLocalPlayers,
} from './scoutingPlayersStore';

export const SUPABASE_PLAYERS_VALID_COLUMNS = [
  'id',
  'nombre',
  'apellidos',
  'telefono',
  'email',
  'contacto_tipo',
  'equipo_actual',
  'equipo_asignado',
  'dorsal',
  'posicion',
  'lateralidad',
  'anio_nacimiento',
  'foto_url',
  'observaciones',
  'motivos_rechazo',
  'fecha_seguimiento',
  'potencial',
  'estado',
  'observador',
  'created_by',
  'created_at',
] as const;

export type SupabasePlayerValidColumn = (typeof SUPABASE_PLAYERS_VALID_COLUMNS)[number];

const SUPABASE_PLAYERS_VALID_SET = new Set<string>(SUPABASE_PLAYERS_VALID_COLUMNS);
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface AttributeRealignmentDetail {
  playerId: string;
  playerName: string;
  fixedCount: number;
  previousPlayerIds: string[];
}

export interface RecoveryConflictEntry {
  playerId: string;
  fullName: string;
  normalizedNameKey: string;
  estado: string;
  anioNacimiento: number | null;
  equipoAsignado: string | null;
  equipoActual: string | null;
  hasPhoto: boolean;
  attributesCount: number;
  conflictTypes: Array<'batch_duplicate_name' | 'existing_record_homonym'>;
  conflictingExistingMatches: Array<{
    id: string;
    store: 'firestore' | 'supabase' | 'indexedDB';
    estado?: string;
    equipoAsignado?: string | null;
  }>;
  batchSiblingIds: string[];
}

export interface TombstoneMatchDetail {
  source:
    | 'localStorage:scouting_deleted_players'
    | 'firestore:club_sync/scouting_players_master.deletedScoutingPlayers'
    | 'localStorage:team_deleted_players'
    | 'firestore:club_sync/roster_team.deletedPlayers';
  team?: string | null;
  matchedBy: 'id' | 'codjugador' | 'nombre_normalizado' | 'nombre_simple';
  tombstoneValue: string;
  deletedAtMs?: number | null;
  deletedAtIso?: string | null;
  tombstoneFullName?: string | null;
}

export interface RecoveryRecordDryRunItem {
  id: string;
  fullName: string;
  normalizedNameKey: string;
  estado: string;
  equipoAsignado: string | null;
  hasPhoto: boolean;
  attributesCount: number;
  realignedAttributesCount: number;
  strippedSupabaseFields: string[];
  tombstoneMatched: boolean;
  tombstoneReason: string | null;
  tombstoneMatches?: TombstoneMatchDetail[];
  actions: {
    firestore: 'insert' | 'omit_existing' | 'omit_tombstone';
    supabase: 'insert' | 'omit_existing' | 'omit_tombstone' | 'blocked_unverified';
    indexedDB: 'insert' | 'omit_existing' | 'omit_tombstone';
  };
  preparedRecord: Record<string, any>;
  supabasePlayerRow: Record<string, any>;
  supabaseAttributeRows: Array<{ player_id: string; atributo: string; valor: number }>;
}

export interface SupabasePlayersReadAuditChecks {
  hasAccessToken: boolean;
  rpcIsAdminStatus: 'ok_true' | 'ok_false' | 'error' | 'not_supported';
  rpcIsAdminError: string | null;
  usersQueryStatus: 'ok' | 'error' | 'skipped';
  usersQueryError: string | null;
  playersCountStatus: 'ok' | 'error' | 'skipped';
}

export interface SupabasePlayersReadAudit {
  rows: any[];
  complete: boolean;
  exactCount: number | null;
  reason: string | null;
  checks?: SupabasePlayersReadAuditChecks;
}

export interface ControlledRecoveryDryRunReport {
  ok: boolean;
  canExecute: boolean;
  dryRunOnly: true;
  generatedAt: string;
  sourceFileName: string;
  batchChecksum: string;
  supabaseReadVerified: boolean;
  supabaseReadWarning: string | null;
  totalInputRecords: number;
  validUuidRecords: number;
  internalDuplicateIds: string[];
  invalidRecords: Array<{ index: number; id?: string; reason: string }>;
  existingCounts: {
    firestore: number;
    supabase: number;
    indexedDB: number;
    scoutingTombstones: number;
    teamTombstones: number;
  };
  summaryByStore: {
    firestore: { insert: number; omitExisting: number; omitTombstone: number };
    supabase: { insert: number; omitExisting: number; omitTombstone: number };
    indexedDB: { insert: number; omitExisting: number; omitTombstone: number };
  };
  attributeRealignments: AttributeRealignmentDetail[];
  totalRealignedAttributes: number;
  nameConflicts: RecoveryConflictEntry[];
  warnings: string[];
  records: RecoveryRecordDryRunItem[];
  internalSnapshots: {
    firestoreItems: any[];
    firestoreDeletedScoutingPlayers: string[];
    firestoreChunkCount: number;
    firestoreAttrs: any[];
    supabaseExistingIds: string[];
    indexedDbItems: any[];
    localScoutingDeletedIds?: string[];
    localTeamTombstones?: Array<{ team: string; tombstones: DeletedPlayerTombstone[] }>;
    firestoreTeamTombstones?: Array<{ team: string; tombstones: DeletedPlayerTombstone[] }>;
    localPlayerAttributes?: any[];
    localTeamRosters?: Array<{ team: string; items: any[] }>;
    firestoreTeamRosterItems?: Array<{ team: string; items: any[] }>;
    supabaseAuditDetails?: {
      exactCount: number | null;
      reason: string | null;
      checks?: SupabasePlayersReadAuditChecks;
    };
    supabaseAttrsSnapshot?: {
      verified: boolean;
      rows: any[];
      reason: string | null;
    };
  };
}

export interface ControlledRecoveryExecutionResult {
  ok: boolean;
  executedAt: string;
  excludedPlayerIds: string[];
  indexedDB: { inserted: number; skipped: number; totalAfter: number };
  firestore: {
    inserted: number;
    skipped: number;
    totalAfter: number;
    wrote: boolean;
    chunkCount: number;
    tombstonesPreserved: number;
    attributesWrote: boolean;
  };
  supabase: {
    playersInserted: number;
    playersSkipped: number;
    attributesInserted: number;
    errors: string[];
  };
}

export interface ControlledRecoveryDriver {
  getAuthUser: () => ClubSyncUserLike | null;
  readFirestoreScoutingSnapshot: () => Promise<{
    items: any[];
    deletedScoutingPlayers: string[];
    chunkCount: number;
    docExists: boolean;
  }>;
  readFirestoreTeamRosterTombstones?: () => Promise<Map<string, DeletedPlayerTombstone[]>>;
  readFirestoreTeamRostersItems?: () => Promise<Map<string, any[]>>;
  readFirestoreTeamRostersDetailed?: () => Promise<
    Array<{
      baseId: string;
      team: string;
      items: any[];
      deletedPlayers: DeletedPlayerTombstone[];
      authoritative: boolean;
      chunkCount: number;
    }>
  >;
  readFirestoreAuxiliaryGestionDocs?: () => Promise<
    Array<{
      docId: string;
      module: 'gestion-equipo' | 'needs';
      category: 'team_sessions' | 'team_gameplans' | 'team_matches' | 'club_needs';
      team: string;
      items: any[];
    }>
  >;
  readFirestoreAttributesSnapshot: () => Promise<any[]>;
  readSupabasePlayers: () => Promise<any[]>;
  readSupabasePlayersAudit?: () => Promise<SupabasePlayersReadAudit>;
  readSupabaseUserIds: () => Promise<string[]>;
  readSupabaseAttributes: () => Promise<any[]>;
  readIndexedDbPlayers: () => Promise<any[]>;
  readLocalPlayerAttributes?: () => any[];
  readLocalTeamRosters?: () => Array<{ team: string; items: any[] }>;
  writeIndexedDbPlayers: (players: any[]) => Promise<void>;
  writeFirestoreScoutingMaster: (params: {
    items: any[];
    deletedScoutingPlayers: string[];
    previousChunkCount: number;
  }) => Promise<{ wrote: boolean; chunkCount: number }>;
  writeFirestoreTeamRoster?: (params: {
    team: string;
    items: any[];
    deletedPlayers?: DeletedPlayerTombstone[];
    authoritative?: boolean;
    previousChunkCount?: number;
  }) => Promise<{ wrote: boolean; chunkCount: number }>;
  writeFirestoreAuxiliaryGestionDoc?: (params: {
    docId: string;
    module: 'gestion-equipo' | 'needs';
    category: 'team_sessions' | 'team_gameplans' | 'team_matches' | 'club_needs';
    team: string;
    items: any[];
  }) => Promise<boolean>;
  writeFirestoreAttributesMaster: (items: any[]) => Promise<boolean>;
  upsertSupabasePlayersIgnoreDuplicates: (
    rows: Record<string, any>[]
  ) => Promise<{ inserted: number; errors: string[] }>;
  upsertSupabaseAttributesIgnoreDuplicates: (
    rows: Array<{ player_id: string; atributo: string; valor: number }>
  ) => Promise<{ inserted: number; errors: string[] }>;
  deleteSupabasePlayersByIds?: (ids: string[]) => Promise<{ deletedCount: number; errors: string[] }>;
  deleteSupabaseAttributesByPlayerIds?: (
    playerIds: string[]
  ) => Promise<{ deletedCount: number; errors: string[] }>;
  deleteSupabasePlayerTagsByPlayerIds?: (
    playerIds: string[]
  ) => Promise<{ deletedCount: number; errors: string[] }>;
  readLocalTombstones: () => {
    scoutingDeletedIds: string[];
    teamDeletedByTeam: Map<string, DeletedPlayerTombstone[]>;
  };
}

function reassembleFirestoreScoutingDocs(
  docs: Array<{ id: string; data: Record<string, any> }>
): {
  items: any[];
  deletedScoutingPlayers: string[];
  chunkCount: number;
  docExists: boolean;
} {
  const master = docs.find(
    (d) => d.id === 'scouting_players_master' || d.data?.category === 'scouting_players'
  );
  if (!master) {
    return { items: [], deletedScoutingPlayers: [], chunkCount: 0, docExists: false };
  }

  const payload = master.data?.payload || {};
  const baseItems = Array.isArray(payload.items) ? payload.items : [];
  const deletedScoutingPlayers = Array.isArray(payload.deletedScoutingPlayers)
    ? payload.deletedScoutingPlayers.map((v: any) => String(v || '').trim()).filter(Boolean)
    : [];
  const chunkCount = Math.max(1, Number(payload.chunkCount || 1));
  const syncBatchId = String(payload.syncBatchId || '');

  if (chunkCount <= 1 || !syncBatchId) {
    return {
      items: baseItems,
      deletedScoutingPlayers,
      chunkCount: 1,
      docExists: true,
    };
  }

  const byIdx = new Map<number, any[]>();
  for (const d of docs) {
    if (d.data?.category !== 'scouting_players_chunk') continue;
    const p = d.data?.payload || {};
    if (String(p.parentDocId || '') !== 'scouting_players_master') continue;
    if (String(p.syncBatchId || '') !== syncBatchId) continue;
    const idx = Number(p.chunkIndex || 0);
    if (idx >= 1 && Array.isArray(p.items)) {
      byIdx.set(idx, p.items);
    }
  }

  const combined = [...baseItems];
  for (let k = 1; k < chunkCount; k++) {
    const part = byIdx.get(k);
    if (!part) {
      throw new Error(
        `Lectura incompleta de Firestore: falta el fragmento _part_${k} de scouting_players_master (${chunkCount} esperados). Se bloquea cualquier escritura.`
      );
    }
    combined.push(...part);
  }

  return {
    items: combined,
    deletedScoutingPlayers,
    chunkCount,
    docExists: true,
  };
}

export function extractTeamRosterTombstonesFromFirestoreDocs(
  docs: Array<{ id: string; data: Record<string, any> }>
): Map<string, DeletedPlayerTombstone[]> {
  const byTeam = new Map<string, DeletedPlayerTombstone[]>();
  for (const docSnap of Array.isArray(docs) ? docs : []) {
    const d = docSnap?.data || {};
    if (d.category && d.category !== 'team_roster') continue;
    const rawTeam = String(d.team || String(docSnap?.id || '').replace(/^roster_/, '')).trim();
    const normTeam = normalizeTeamCompareKey(rawTeam);
    const rawDeleted = d?.payload?.deletedPlayers;
    if (!normTeam || !Array.isArray(rawDeleted) || rawDeleted.length === 0) continue;
    const normalized = normalizeDeletedPlayerTombstones(rawDeleted);
    if (normalized.length > 0) {
      const prev = byTeam.get(normTeam) || [];
      byTeam.set(normTeam, mergeDeletedPlayerTombstones(prev, normalized));
    }
  }
  return byTeam;
}

export async function auditSupabasePlayersVisibilityWithClient(
  client: any,
  options: {
    isConfigured: boolean;
    getAccessToken: () => Promise<string | null>;
    pageSize?: number;
  }
): Promise<SupabasePlayersReadAudit> {
  const pageSize = Math.max(1, Math.trunc(options.pageSize ?? 500));
  const checks: SupabasePlayersReadAuditChecks = {
    hasAccessToken: !options.isConfigured,
    rpcIsAdminStatus: 'not_supported',
    rpcIsAdminError: null,
    usersQueryStatus: 'skipped',
    usersQueryError: null,
    playersCountStatus: 'skipped',
  };

  if (options.isConfigured) {
    const token = await options.getAccessToken().catch(() => null);
    checks.hasAccessToken = Boolean(token && String(token).trim());
    if (!token || !String(token).trim()) {
      return {
        rows: [],
        complete: false,
        exactCount: null,
        reason:
          'No hay token JWT verificado para autenticar la lectura en Supabase. Con RLS activo, una consulta sin token devolvería 0 filas falsas; ejecución bloqueada.',
        checks,
      };
    }

    let rpcAdminConfirmed = false;
    if (typeof client?.rpc === 'function') {
      const rpcRes = await client.rpc('is_admin');
      if (rpcRes?.error) {
        checks.rpcIsAdminStatus = 'error';
        checks.rpcIsAdminError = String(rpcRes.error.message || rpcRes.error);
      } else {
        if (rpcRes?.data !== true) {
          checks.rpcIsAdminStatus = 'ok_false';
          return {
            rows: [],
            complete: false,
            exactCount: null,
            reason:
              'Supabase RLS no reconoce la sesión actual como ADMIN (is_admin() = false); no se puede garantizar lectura completa de public.players.',
            checks,
          };
        }
        checks.rpcIsAdminStatus = 'ok_true';
        rpcAdminConfirmed = true;
      }
    }

    const usersRes = await client.from('users').select('id, email, role, active');
    if (usersRes?.error) {
      checks.usersQueryStatus = 'error';
      checks.usersQueryError = String(usersRes.error.message || usersRes.error);
      return {
        rows: [],
        complete: false,
        exactCount: null,
        reason: `No se pudo verificar la visibilidad RLS en Supabase public.users (${usersRes.error.message}).`,
        checks,
      };
    }
    checks.usersQueryStatus = 'ok';
    const usersList = Array.isArray(usersRes?.data) ? usersRes.data : [];
    const hasVisibleActiveAdmin = usersList.some(
      (u: any) =>
        isStrictAdminEmail(u?.email) &&
        u?.active !== false &&
        String(u?.role || '').trim().toUpperCase() === 'ADMIN'
    );
    if (usersList.length === 0 || (!rpcAdminConfirmed && !hasVisibleActiveAdmin)) {
      return {
        rows: [],
        complete: false,
        exactCount: null,
        reason:
          'La consulta a public.users no devolvió un administrador activo visible bajo RLS; no se puede garantizar la lectura completa de public.players.',
        checks,
      };
    }
  }

  const collected: any[] = [];
  const seenIds = new Set<string>();
  let expectedCount: number | null = null;
  let from = 0;

  while (true) {
    const queryRes = await client
      .from('players')
      .select('*', { count: 'exact' })
      .order('id', { ascending: true })
      .range(from, from + pageSize - 1);

    if (queryRes?.error) {
      checks.playersCountStatus = 'error';
      return {
        rows: collected,
        complete: false,
        exactCount: expectedCount,
        reason: `Error leyendo Supabase public.players: ${queryRes.error.message}`,
        checks,
      };
    }

    if (typeof queryRes?.count === 'number' && Number.isFinite(queryRes.count)) {
      expectedCount = queryRes.count;
      checks.playersCountStatus = 'ok';
    } else if (expectedCount === null) {
      checks.playersCountStatus = 'error';
      return {
        rows: collected,
        complete: false,
        exactCount: null,
        reason:
          'Supabase no devolvió count exacto para public.players; no se puede garantizar que no haya truncado por límite de filas o RLS.',
        checks,
      };
    }

    const pageRows = Array.isArray(queryRes?.data) ? queryRes.data : null;
    if (!pageRows) {
      checks.playersCountStatus = 'error';
      return {
        rows: collected,
        complete: false,
        exactCount: expectedCount,
        reason: 'Respuesta inválida leyendo Supabase public.players.',
        checks,
      };
    }

    let addedInPage = 0;
    for (const row of pageRows) {
      const rid = String(row?.id || '').trim().toLowerCase();
      if (rid) {
        if (seenIds.has(rid)) continue;
        seenIds.add(rid);
      }
      collected.push(row);
      addedInPage++;
    }

    if (collected.length >= expectedCount || pageRows.length === 0 || addedInPage === 0) {
      break;
    }
    from += pageRows.length;
  }

  if (expectedCount === null || collected.length !== expectedCount) {
    checks.playersCountStatus = 'error';
    return {
      rows: collected,
      complete: false,
      exactCount: expectedCount,
      reason: `Lectura incompleta de Supabase public.players: se obtuvieron ${collected.length} de ${expectedCount ?? 'desconocidos'} registros esperados.`,
      checks,
    };
  }

  checks.playersCountStatus = 'ok';
  return {
    rows: collected,
    complete: true,
    exactCount: expectedCount,
    reason: null,
    checks,
  };
}

const defaultControlledRecoveryDriver: ControlledRecoveryDriver = {
  getAuthUser: () => getActiveClubAuthUser(),
  readFirestoreScoutingSnapshot: async () => {
    try {
      const q = query(collection(db, 'club_sync'), where('module', '==', 'scouting'));
      const snap = await getDocs(q);
      const docs = snap.docs.map((d) => ({ id: d.id, data: d.data() as Record<string, any> }));
      return reassembleFirestoreScoutingDocs(docs);
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, 'club_sync/scouting_players_master');
    }
  },
  readFirestoreTeamRosterTombstones: async () => {
    try {
      const q = query(collection(db, 'club_sync'), where('category', '==', 'team_roster'));
      const snap = await getDocs(q);
      const docs = snap.docs.map((d) => ({ id: d.id, data: d.data() as Record<string, any> }));
      return extractTeamRosterTombstonesFromFirestoreDocs(docs);
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, 'club_sync/roster_*');
    }
  },
  readFirestoreTeamRostersItems: async () => {
    try {
      const q = query(collection(db, 'club_sync'), where('category', 'in', ['team_roster', 'team_roster_chunk']));
      const snap = await getDocs(q);
      const byTeam = new Map<string, any[]>();
      for (const docSnap of snap.docs) {
        const d = docSnap.data() as Record<string, any>;
        const rawTeam = String(d.team || docSnap.id.replace(/^roster_/, '').replace(/_part_\d+$/, '')).trim();
        const normTeam = normalizeTeamCompareKey(rawTeam);
        const items = d?.payload?.items;
        if (!normTeam || !Array.isArray(items) || items.length === 0) continue;
        const prev = byTeam.get(normTeam) || [];
        prev.push(...items);
        byTeam.set(normTeam, prev);
      }
      return byTeam;
    } catch {
      return new Map<string, any[]>();
    }
  },
  readFirestoreTeamRostersDetailed: async () => {
    try {
      const q = query(collection(db, 'club_sync'), where('category', 'in', ['team_roster', 'team_roster_chunk']));
      const snap = await getDocs(q);
      const docs = snap.docs.map((d) => ({ id: d.id, data: d.data() as Record<string, any> }));
      const masters = docs.filter((d) => d.data?.category === 'team_roster');
      const result: Array<{
        baseId: string;
        team: string;
        items: any[];
        deletedPlayers: DeletedPlayerTombstone[];
        authoritative: boolean;
        chunkCount: number;
      }> = [];
      for (const m of masters) {
        const payload = m.data?.payload || {};
        const rawTeam = String(m.data?.team || m.id.replace(/^roster_/, '')).trim();
        const baseId = m.id;
        const syncBatchId = String(payload.syncBatchId || '');
        const chunkCount = Math.max(1, Number(payload.chunkCount || 1));
        const baseItems = Array.isArray(payload.items) ? [...payload.items] : [];
        if (chunkCount > 1 && syncBatchId) {
          const parts = docs
            .filter(
              (c) =>
                c.data?.category === 'team_roster_chunk' &&
                String(c.data?.payload?.parentDocId || '') === baseId &&
                String(c.data?.payload?.syncBatchId || '') === syncBatchId
            )
            .sort((a, b) => Number(a.data?.payload?.chunkIndex || 0) - Number(b.data?.payload?.chunkIndex || 0));
          for (const part of parts) {
            if (Array.isArray(part.data?.payload?.items)) {
              baseItems.push(...part.data.payload.items);
            }
          }
        }
        result.push({
          baseId,
          team: rawTeam,
          items: baseItems,
          deletedPlayers: normalizeDeletedPlayerTombstones(payload.deletedPlayers),
          authoritative: Boolean(payload.authoritative),
          chunkCount,
        });
      }
      return result;
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, 'club_sync/roster_*');
    }
  },
  readFirestoreAuxiliaryGestionDocs: async () => {
    try {
      const q = query(
        collection(db, 'club_sync'),
        where('category', 'in', ['team_sessions', 'team_gameplans', 'team_matches', 'club_needs'])
      );
      const snap = await getDocs(q);
      return snap.docs.map((d) => {
        const data = d.data() as Record<string, any>;
        return {
          docId: d.id,
          module: (data.module === 'needs' ? 'needs' : 'gestion-equipo') as 'gestion-equipo' | 'needs',
          category: data.category as 'team_sessions' | 'team_gameplans' | 'team_matches' | 'club_needs',
          team: String(data.team || 'ALL'),
          items: Array.isArray(data.payload?.items) ? data.payload.items : [],
        };
      });
    } catch {
      return [];
    }
  },
  readFirestoreAttributesSnapshot: async () => {
    try {
      const q = query(
        collection(db, 'club_sync'),
        where('category', '==', 'scouting_attributes')
      );
      const snap = await getDocs(q);
      const master = snap.docs.find((d) => d.id === 'scouting_attributes_master') || snap.docs[0];
      const items = master?.data()?.payload?.items;
      return Array.isArray(items) ? items : [];
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, 'club_sync/scouting_attributes_master');
    }
  },
  readSupabasePlayers: async () => {
    const audit = await auditSupabasePlayersVisibilityWithClient(supabase, {
      isConfigured: isSupabaseConfigured,
      getAccessToken: getRegisteredSupabaseAccessToken,
    });
    if (!audit.complete) {
      throw new Error(audit.reason || 'Lectura incompleta de Supabase public.players.');
    }
    return audit.rows;
  },
  readSupabasePlayersAudit: async () => {
    return await auditSupabasePlayersVisibilityWithClient(supabase, {
      isConfigured: isSupabaseConfigured,
      getAccessToken: getRegisteredSupabaseAccessToken,
    });
  },
  readSupabaseUserIds: async () => {
    const { data, error } = await supabase.from('users').select('id');
    if (error) {
      console.warn('Notice reading Supabase public.users ids for FK check:', error.message);
      return [];
    }
    return Array.isArray(data) ? data.map((u: any) => String(u?.id || '').trim()).filter(Boolean) : [];
  },
  readSupabaseAttributes: async () => {
    const { data, error } = await supabase.from('player_attributes').select('player_id, atributo, valor');
    if (error) {
      console.warn('Notice reading Supabase public.player_attributes:', error.message);
      return [];
    }
    return Array.isArray(data) ? data : [];
  },
  readIndexedDbPlayers: async () => {
    await ensureScoutingPlayersHydrated().catch(() => []);
    return getScoutingLocalPlayers();
  },
  readLocalPlayerAttributes: () => {
    if (typeof localStorage === 'undefined') return [];
    try {
      const raw = localStorage.getItem('ud_lapoveda_table_player_attributes');
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  },
  readLocalTeamRosters: () => {
    if (typeof localStorage === 'undefined') return [];
    const rosters: Array<{ team: string; items: any[] }> = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith('team_roster_') && !k.startsWith('team_roster_cloud_meta_')) {
        const team = k.slice('team_roster_'.length).trim();
        try {
          const parsed = JSON.parse(localStorage.getItem(k) || '[]');
          if (team && Array.isArray(parsed)) {
            rosters.push({ team, items: parsed });
          }
        } catch {}
      }
    }
    return rosters;
  },
  writeIndexedDbPlayers: async (players) => {
    const res = await saveScoutingLocalPlayers(players as any);
    if (!res.ok) {
      throw new Error(res.error || 'Error guardando jugadoras recuperadas en IndexedDB.');
    }
  },
  writeFirestoreScoutingMaster: async ({ items, deletedScoutingPlayers, previousChunkCount }) => {
    return await writeControlledRecoveryScoutingMasterByAdmin({
      items,
      deletedScoutingPlayers,
      previousCloudChunkCount: previousChunkCount,
    });
  },
  writeFirestoreTeamRoster: async ({ team, items, deletedPlayers, authoritative, previousChunkCount }) => {
    return await writeControlledCleanupTeamRosterByAdmin({
      team,
      items,
      deletedPlayers,
      authoritative,
      previousCloudChunkCount: previousChunkCount,
    });
  },
  writeFirestoreAuxiliaryGestionDoc: async ({ docId, module, category, team, items }) => {
    return await writeControlledCleanupClubSyncCategoryDocByAdmin({
      docId,
      module,
      category,
      team,
      items,
    });
  },
  writeFirestoreAttributesMaster: async (items) => {
    return await upsertClubSyncDoc({
      id: 'scouting_attributes_master',
      module: 'scouting',
      category: 'scouting_attributes',
      team: 'ALL',
      items,
    });
  },
  upsertSupabasePlayersIgnoreDuplicates: async (rows) => {
    if (rows.length === 0) return { inserted: 0, errors: [] };
    const errors: string[] = [];
    let inserted = 0;
    const chunkSize = 25;
    for (let i = 0; i < rows.length; i += chunkSize) {
      const batch = rows.slice(i, i + chunkSize);
      const { error } = await supabase
        .from('players')
        .upsert(batch, { onConflict: 'id', ignoreDuplicates: true });
      if (error) {
        errors.push(`Lote ${Math.floor(i / chunkSize) + 1}: ${error.message}`);
      } else {
        inserted += batch.length;
      }
    }
    return { inserted, errors };
  },
  upsertSupabaseAttributesIgnoreDuplicates: async (rows) => {
    if (rows.length === 0) return { inserted: 0, errors: [] };
    const errors: string[] = [];
    let inserted = 0;
    const chunkSize = 100;
    for (let i = 0; i < rows.length; i += chunkSize) {
      const batch = rows.slice(i, i + chunkSize);
      const { error } = await supabase
        .from('player_attributes')
        .upsert(batch, { onConflict: 'player_id,atributo', ignoreDuplicates: true });
      if (error) {
        errors.push(`Atributos lote ${Math.floor(i / chunkSize) + 1}: ${error.message}`);
      } else {
        inserted += batch.length;
      }
    }
    return { inserted, errors };
  },
  deleteSupabasePlayersByIds: async (ids) => {
    if (!Array.isArray(ids) || ids.length === 0) return { deletedCount: 0, errors: [] };
    const { data, error } = await supabase
      .from('players')
      .delete()
      .in('id', ids)
      .select('id');
    if (error) {
      return { deletedCount: 0, errors: [`public.players: ${error.message}`] };
    }
    return { deletedCount: Array.isArray(data) ? data.length : 0, errors: [] };
  },
  deleteSupabaseAttributesByPlayerIds: async (playerIds) => {
    if (!Array.isArray(playerIds) || playerIds.length === 0) return { deletedCount: 0, errors: [] };
    const { data, error } = await supabase
      .from('player_attributes')
      .delete()
      .in('player_id', playerIds)
      .select('player_id');
    if (error) {
      return { deletedCount: 0, errors: [`public.player_attributes: ${error.message}`] };
    }
    return { deletedCount: Array.isArray(data) ? data.length : 0, errors: [] };
  },
  deleteSupabasePlayerTagsByPlayerIds: async (playerIds) => {
    if (!Array.isArray(playerIds) || playerIds.length === 0) return { deletedCount: 0, errors: [] };
    const { data, error } = await supabase
      .from('player_tags')
      .delete()
      .in('player_id', playerIds)
      .select('player_id');
    if (error) {
      return { deletedCount: 0, errors: [`public.player_tags: ${error.message}`] };
    }
    return { deletedCount: Array.isArray(data) ? data.length : 0, errors: [] };
  },
  readLocalTombstones: () => ({
    scoutingDeletedIds: getScoutingDeletedList(),
    teamDeletedByTeam: getAllTeamDeletedTombstonesFromStorage(),
  }),
};

let activeRecoveryDriver: ControlledRecoveryDriver = defaultControlledRecoveryDriver;

export function getActiveControlledRecoveryDriverForReadOnlyAudit(): Pick<
  ControlledRecoveryDriver,
  | 'getAuthUser'
  | 'readFirestoreScoutingSnapshot'
  | 'readFirestoreTeamRosterTombstones'
  | 'readFirestoreTeamRostersItems'
  | 'readFirestoreAttributesSnapshot'
  | 'readSupabasePlayersAudit'
  | 'readSupabaseAttributes'
  | 'readIndexedDbPlayers'
  | 'readLocalPlayerAttributes'
  | 'readLocalTeamRosters'
  | 'readLocalTombstones'
> {
  return activeRecoveryDriver;
}

export function getActiveControlledRecoveryDriverForExecution(): ControlledRecoveryDriver {
  return activeRecoveryDriver;
}

export function setControlledRecoveryDriverForTests(
  overrides?: Partial<ControlledRecoveryDriver> | null
): void {
  if (!overrides) {
    activeRecoveryDriver = defaultControlledRecoveryDriver;
    return;
  }

  const nextDriver: ControlledRecoveryDriver = {
    ...defaultControlledRecoveryDriver,
    ...overrides,
  };

  if (overrides.readSupabasePlayers && !overrides.readSupabasePlayersAudit) {
    const customRead = overrides.readSupabasePlayers;
    nextDriver.readSupabasePlayersAudit = async () => {
      try {
        const rows = await customRead();
        if (!Array.isArray(rows)) {
          return {
            rows: [],
            complete: false,
            exactCount: null,
            reason: 'Respuesta inválida leyendo Supabase public.players.',
          };
        }
        return { rows, complete: true, exactCount: rows.length, reason: null };
      } catch (err: any) {
        return {
          rows: [],
          complete: false,
          exactCount: null,
          reason: err?.message || 'Error leyendo Supabase public.players.',
        };
      }
    };
  }

  if (overrides.readFirestoreScoutingSnapshot && !overrides.readFirestoreTeamRosterTombstones) {
    nextDriver.readFirestoreTeamRosterTombstones = async () => new Map();
  }
  if (overrides.readFirestoreScoutingSnapshot && !overrides.readFirestoreTeamRostersItems) {
    nextDriver.readFirestoreTeamRostersItems = async () => new Map();
  }
  if (overrides.readIndexedDbPlayers && !overrides.readLocalPlayerAttributes) {
    nextDriver.readLocalPlayerAttributes = () => [];
  }
  if (overrides.readIndexedDbPlayers && !overrides.readLocalTeamRosters) {
    nextDriver.readLocalTeamRosters = () => [];
  }

  activeRecoveryDriver = nextDriver;
}

export function assertAdminRecoveryActor(actor: RbacActorLike): void {
  if (!isAdminUser(actor) || !isStrictAdminEmail(actor?.email)) {
    throw new Error(
      'Acceso denegado: la herramienta de recuperación controlada está restringida exclusivamente al usuario ADMIN principal.'
    );
  }
  const fbUser = activeRecoveryDriver.getAuthUser();
  if (!fbUser || !fbUser.emailVerified || !isStrictAdminEmail(fbUser.email)) {
    throw new Error(
      'Acceso denegado: se requiere sesión Firebase Auth verificada del Administrador Principal.'
    );
  }
}

export function realignMisalignedPlayerAttributes(player: Record<string, any>): {
  player: Record<string, any>;
  fixedCount: number;
  previousPlayerIds: string[];
} {
  const playerId = String(player?.id || '').trim();
  const rawAttrs = player?.attributes;
  if (!playerId || !Array.isArray(rawAttrs) || rawAttrs.length === 0) {
    return { player: { ...player }, fixedCount: 0, previousPlayerIds: [] };
  }

  let fixedCount = 0;
  const previousIds = new Set<string>();
  const alignedAttrs = rawAttrs.map((attr) => {
    if (!attr || typeof attr !== 'object') return attr;
    const currentPid = String(attr.player_id || '').trim();
    if (currentPid !== playerId) {
      fixedCount += 1;
      if (currentPid) previousIds.add(currentPid);
      const atributo = String(attr.atributo || '').trim();
      return {
        ...attr,
        id: atributo ? `attr_${playerId}_${atributo}` : attr.id,
        player_id: playerId,
      };
    }
    return { ...attr };
  });

  return {
    player: {
      ...player,
      attributes: alignedAttrs,
    },
    fixedCount,
    previousPlayerIds: Array.from(previousIds),
  };
}

export function projectPlayerToSupabaseSchema(
  player: Record<string, any>,
  options?: { validCreatedByIds?: Set<string> }
): {
  row: Record<string, any>;
  strippedFields: string[];
  createdByNulledForMissingFk: boolean;
} {
  const row: Record<string, any> = {};
  const strippedFields: string[] = [];

  for (const key of Object.keys(player || {})) {
    if (!SUPABASE_PLAYERS_VALID_SET.has(key)) {
      strippedFields.push(key);
      continue;
    }
    row[key] = player[key];
  }

  // Normalize SQL types per supabase.sql public.players definition
  if (row.dorsal !== undefined && row.dorsal !== null) {
    row.dorsal = String(row.dorsal);
  }
  if (row.anio_nacimiento !== undefined && row.anio_nacimiento !== null && row.anio_nacimiento !== '') {
    const num = Number(row.anio_nacimiento);
    row.anio_nacimiento = Number.isFinite(num) ? Math.trunc(num) : null;
  } else {
    row.anio_nacimiento = null;
  }

  if (row.potencial !== undefined && row.potencial !== null && row.potencial !== '') {
    const pot = Math.trunc(Number(row.potencial));
    row.potencial = Number.isFinite(pot) && pot >= 1 && pot <= 5 ? pot : null;
  } else {
    row.potencial = null;
  }

  if (typeof row.fecha_seguimiento === 'string' && !row.fecha_seguimiento.trim()) {
    row.fecha_seguimiento = null;
  }

  let createdByNulledForMissingFk = false;
  if (row.created_by && options?.validCreatedByIds && options.validCreatedByIds.size > 0) {
    const cb = String(row.created_by).trim();
    if (!options.validCreatedByIds.has(cb)) {
      row.created_by = null;
      createdByNulledForMissingFk = true;
    }
  }

  return { row, strippedFields, createdByNulledForMissingFk };
}

export function extractRecoveryPlayersFromJsonInput(rawInput: unknown): {
  players: any[];
  metadata?: Record<string, any>;
} {
  let parsed: any = rawInput;
  if (typeof rawInput === 'string') {
    parsed = JSON.parse(rawInput);
  }
  if (Array.isArray(parsed)) {
    return { players: parsed };
  }
  if (parsed && typeof parsed === 'object' && Array.isArray(parsed.players_to_restore)) {
    return {
      players: parsed.players_to_restore,
      metadata: parsed.export_metadata && typeof parsed.export_metadata === 'object'
        ? parsed.export_metadata
        : undefined,
    };
  }
  throw new Error(
    'Formato JSON no válido: se esperaba un objeto con "players_to_restore[]" o un array de jugadores.'
  );
}

function computeRecoveryBatchChecksum(records: any[]): string {
  const canonical = records
    .map((r) => `${String(r?.id || '')}:${String(r?.nombre || '')}:${String(r?.apellidos || '')}`)
    .sort()
    .join('|');
  let h = 2166136261;
  for (let i = 0; i < canonical.length; i++) {
    h ^= canonical.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `rec_${(h >>> 0).toString(16).padStart(8, '0')}_${records.length}`;
}

function formatIsoTimestamp(ms?: number | null): string | null {
  if (!ms || !Number.isFinite(ms) || ms <= 0) return null;
  try {
    return new Date(ms).toISOString();
  } catch {
    return null;
  }
}

function summarizePhotoMeta(rawFoto: unknown): {
  tiene_foto: boolean;
  foto_bytes: number;
  foto_tipo: string | null;
} {
  if (typeof rawFoto !== 'string') {
    return { tiene_foto: false, foto_bytes: 0, foto_tipo: null };
  }
  const trimmed = rawFoto.trim();
  if (!trimmed) {
    return { tiene_foto: false, foto_bytes: 0, foto_tipo: null };
  }
  const lower = trimmed.toLowerCase();
  if (lower === 'null' || lower === 'undefined') {
    return { tiene_foto: false, foto_bytes: 0, foto_tipo: null };
  }
  const fotoTipo = trimmed.startsWith('data:image/')
    ? trimmed.slice(0, Math.min(32, trimmed.indexOf(';') > 0 ? trimmed.indexOf(';') : 32))
    : trimmed.startsWith('http')
      ? 'url_externa'
      : 'cadena';
  return {
    tiene_foto: true,
    foto_bytes: trimmed.length,
    foto_tipo: fotoTipo,
  };
}

function summarizePlayerRecordForDiagnostic(p: any): Record<string, any> | null {
  if (!p || typeof p !== 'object') return null;
  const photoMeta = summarizePhotoMeta(p.foto_url);
  return {
    uuid: String(p.id || ''),
    codjugador: p.codjugador ?? null,
    nombre: p.nombre ?? null,
    apellidos: p.apellidos ?? null,
    estado: p.estado ?? null,
    equipo_asignado: p.equipo_asignado ?? null,
    equipo_actual: p.equipo_actual ?? null,
    anio_nacimiento: p.anio_nacimiento ?? null,
    posicion: p.posicion ?? null,
    dorsal: p.dorsal ?? null,
    es_plantilla: p.es_plantilla ?? null,
    observador: p.observador ?? null,
    created_at: p.created_at ?? null,
    updated_at: p.updated_at ?? p.updatedAt ?? null,
    atributos_embebidos: Array.isArray(p.attributes) ? p.attributes.length : 0,
    ...photoMeta,
  };
}

function collectTombstoneMatchesForPlayer(params: {
  player: {
    id?: string;
    codjugador?: string;
    nombre?: string;
    apellidos?: string;
    equipo_asignado?: string | null;
  };
  localScoutingDeletedIds: string[];
  firestoreScoutingDeletedIds: string[];
  localTeamDeletedByTeam: Map<string, DeletedPlayerTombstone[]>;
  firestoreTeamDeletedByTeam: Map<string, DeletedPlayerTombstone[]>;
}): TombstoneMatchDetail[] {
  const matches: TombstoneMatchDetail[] = [];
  const cleanId = String(params.player?.id || '').trim();
  const lowerId = cleanId.toLowerCase();
  const cleanCod = String(params.player?.codjugador || '').trim();
  const lowerCod = cleanCod.toLowerCase();
  const cleanN = String(params.player?.nombre || '').trim();
  const cleanA = String(params.player?.apellidos || '').trim();
  const normKey = normalizePlayerNameKey(cleanN, cleanA);
  const simpleName = `${cleanN} ${cleanA}`.trim().toLowerCase();
  const assignedNorm = normalizeTeamCompareKey(params.player?.equipo_asignado);

  const inspectScoutingSource = (
    list: string[],
    source:
      | 'localStorage:scouting_deleted_players'
      | 'firestore:club_sync/scouting_players_master.deletedScoutingPlayers'
  ) => {
    for (const rawVal of Array.isArray(list) ? list : []) {
      const val = String(rawVal || '').trim();
      const lowerVal = val.toLowerCase();
      if (!lowerVal) continue;
      if (lowerId && lowerVal === lowerId) {
        matches.push({ source, matchedBy: 'id', tombstoneValue: val });
      } else if (normKey && lowerVal === normKey.toLowerCase()) {
        matches.push({ source, matchedBy: 'nombre_normalizado', tombstoneValue: val });
      } else if (simpleName && lowerVal === simpleName) {
        matches.push({ source, matchedBy: 'nombre_simple', tombstoneValue: val });
      }
    }
  };

  inspectScoutingSource(params.localScoutingDeletedIds, 'localStorage:scouting_deleted_players');
  inspectScoutingSource(
    params.firestoreScoutingDeletedIds,
    'firestore:club_sync/scouting_players_master.deletedScoutingPlayers'
  );

  const inspectTeamSource = (
    byTeam: Map<string, DeletedPlayerTombstone[]>,
    source:
      | 'localStorage:team_deleted_players'
      | 'firestore:club_sync/roster_team.deletedPlayers'
  ) => {
    byTeam.forEach((list, teamKey) => {
      for (const dp of Array.isArray(list) ? list : []) {
        if (!dp) continue;
        const dpId = String(dp.id || '').trim();
        const dpCod = String(dp.codjugador || '').trim();
        const dpFullName = String(dp.fullName || '').trim().toLowerCase();
        const dpNormName = normalizePlayerNameKey(dpFullName, '');

        let matchedBy: TombstoneMatchDetail['matchedBy'] | null = null;
        let tombstoneValue = '';

        if (dpId && lowerId && dpId.toLowerCase() === lowerId) {
          matchedBy = 'id';
          tombstoneValue = dpId;
        } else if (dpCod && lowerCod && dpCod.toLowerCase() === lowerCod) {
          matchedBy = 'codjugador';
          tombstoneValue = dpCod;
        } else if (assignedNorm && teamKey === assignedNorm) {
          if (normKey && dpNormName && dpNormName === normKey) {
            matchedBy = 'nombre_normalizado';
            tombstoneValue = dpFullName;
          } else if (simpleName && dpFullName && dpFullName === simpleName) {
            matchedBy = 'nombre_simple';
            tombstoneValue = dpFullName;
          }
        }

        if (matchedBy) {
          const delMs = Number(dp.deletedAtMs || 0) || null;
          matches.push({
            source,
            team: teamKey,
            matchedBy,
            tombstoneValue,
            deletedAtMs: delMs,
            deletedAtIso: formatIsoTimestamp(delMs),
            tombstoneFullName: dp.fullName || null,
          });
        }
      }
    });
  };

  inspectTeamSource(params.localTeamDeletedByTeam, 'localStorage:team_deleted_players');
  inspectTeamSource(params.firestoreTeamDeletedByTeam, 'firestore:club_sync/roster_team.deletedPlayers');

  return matches;
}

export async function runControlledRecoveryDryRun(params: {
  actor: RbacActorLike;
  rawInput: unknown;
  sourceFileName?: string;
}): Promise<ControlledRecoveryDryRunReport> {
  assertAdminRecoveryActor(params.actor);

  const { players: rawPlayers } = extractRecoveryPlayersFromJsonInput(params.rawInput);
  const warnings: string[] = [];
  const invalidRecords: Array<{ index: number; id?: string; reason: string }> = [];
  const seenInputIds = new Set<string>();
  const internalDuplicateIds: string[] = [];
  const validInputRecords: Record<string, any>[] = [];

  rawPlayers.forEach((entry, idx) => {
    if (!entry || typeof entry !== 'object') {
      invalidRecords.push({ index: idx, reason: 'Registro vacío o no es un objeto.' });
      return;
    }
    const id = String(entry.id || '').trim();
    if (!id || !UUID_REGEX.test(id)) {
      invalidRecords.push({ index: idx, id, reason: 'ID ausente o no tiene formato UUID válido.' });
      return;
    }
    const nombre = String(entry.nombre || '').trim();
    if (!nombre) {
      invalidRecords.push({ index: idx, id, reason: 'El campo nombre está vacío.' });
      return;
    }
    const lowerId = id.toLowerCase();
    if (seenInputIds.has(lowerId)) {
      internalDuplicateIds.push(id);
      return;
    }
    seenInputIds.add(lowerId);
    validInputRecords.push({ ...entry, id });
  });

  if (internalDuplicateIds.length > 0) {
    warnings.push(
      `Se detectaron ${internalDuplicateIds.length} IDs duplicados dentro del propio archivo de entrada.`
    );
  }

  setControlledRecoveryLock(true);
  try {
    const readSbAudit = activeRecoveryDriver.readSupabasePlayersAudit
      ? activeRecoveryDriver.readSupabasePlayersAudit
      : async (): Promise<SupabasePlayersReadAudit> => {
          const rows = await activeRecoveryDriver.readSupabasePlayers();
          return {
            rows: Array.isArray(rows) ? rows : [],
            complete: Array.isArray(rows),
            exactCount: Array.isArray(rows) ? rows.length : null,
            reason: Array.isArray(rows) ? null : 'Respuesta inválida de Supabase.',
          };
        };
    const readFsTeamTombstones = activeRecoveryDriver.readFirestoreTeamRosterTombstones
      ? activeRecoveryDriver.readFirestoreTeamRosterTombstones
      : async () => new Map<string, DeletedPlayerTombstone[]>();
    const readFsTeamRostersItems = activeRecoveryDriver.readFirestoreTeamRostersItems
      ? activeRecoveryDriver.readFirestoreTeamRostersItems
      : async () => new Map<string, any[]>();
    const readLocalAttrs = activeRecoveryDriver.readLocalPlayerAttributes
      ? activeRecoveryDriver.readLocalPlayerAttributes
      : () => [];
    const readLocalRosters = activeRecoveryDriver.readLocalTeamRosters
      ? activeRecoveryDriver.readLocalTeamRosters
      : () => [];

    const [
      firestoreSnapshot,
      firestoreTeamTombstones,
      firestoreTeamRostersMap,
      firestoreAttrs,
      supabaseAudit,
      supabaseUserIds,
      indexedDbItems,
    ] = await Promise.all([
      activeRecoveryDriver.readFirestoreScoutingSnapshot(),
      readFsTeamTombstones(),
      readFsTeamRostersItems(),
      activeRecoveryDriver.readFirestoreAttributesSnapshot(),
      readSbAudit(),
      activeRecoveryDriver.readSupabaseUserIds(),
      activeRecoveryDriver.readIndexedDbPlayers(),
    ]);

    const supabaseReadVerified = Boolean(supabaseAudit.complete);
    const supabaseReadWarning = supabaseReadVerified
      ? null
      : supabaseAudit.reason ||
        'No se pudo garantizar una lectura completa de Supabase (RLS/sesión/paginación).';
    const supabasePlayers = Array.isArray(supabaseAudit.rows) ? supabaseAudit.rows : [];

    let supabaseAttrsSnapshot: { verified: boolean; rows: any[]; reason: string | null } = {
      verified: false,
      rows: [],
      reason: supabaseReadWarning,
    };
    if (supabaseReadVerified) {
      try {
        const sbAttrs = await activeRecoveryDriver.readSupabaseAttributes();
        supabaseAttrsSnapshot = {
          verified: true,
          rows: Array.isArray(sbAttrs) ? sbAttrs : [],
          reason: null,
        };
      } catch (err: any) {
        supabaseAttrsSnapshot = {
          verified: false,
          rows: [],
          reason: err?.message || 'Error leyendo public.player_attributes.',
        };
      }
    }

    if (!supabaseReadVerified) {
      warnings.unshift(
        `BLOQUEO DE SEGURIDAD SUPABASE / RLS: ${supabaseReadWarning} No se estimarán inserciones en Supabase ni se permitirá ejecutar la recuperación.`
      );
    }

    const localTombstones = activeRecoveryDriver.readLocalTombstones();
    const localPlayerAttributes = readLocalAttrs();
    const localTeamRosters = readLocalRosters();

    const normalizedLocalTeamDeletedByTeam = new Map<string, DeletedPlayerTombstone[]>();
    localTombstones.teamDeletedByTeam.forEach((list, teamKey) => {
      normalizedLocalTeamDeletedByTeam.set(teamKey, normalizeDeletedPlayerTombstones(list));
    });
    const normalizedFsTeamDeletedByTeam = new Map<string, DeletedPlayerTombstone[]>();
    firestoreTeamTombstones.forEach((list, teamKey) => {
      normalizedFsTeamDeletedByTeam.set(teamKey, normalizeDeletedPlayerTombstones(list));
    });

    const mergedTeamDeletedByTeam = new Map<string, DeletedPlayerTombstone[]>();
    normalizedLocalTeamDeletedByTeam.forEach((list, teamKey) => {
      mergedTeamDeletedByTeam.set(teamKey, list);
    });
    normalizedFsTeamDeletedByTeam.forEach((list, teamKey) => {
      const prev = mergedTeamDeletedByTeam.get(teamKey) || [];
      mergedTeamDeletedByTeam.set(teamKey, mergeDeletedPlayerTombstones(prev, list));
    });

    const mergedScoutingDeletedIds = Array.from(
      new Set([
        ...localTombstones.scoutingDeletedIds,
        ...firestoreSnapshot.deletedScoutingPlayers,
      ])
    );
    const scoutingDeletedLowerSet = new Set(
      mergedScoutingDeletedIds.map((v) => String(v || '').trim().toLowerCase()).filter(Boolean)
    );

    const firestoreIds = new Set(
      firestoreSnapshot.items.map((p: any) => String(p?.id || '').trim().toLowerCase()).filter(Boolean)
    );
    const supabaseIds = new Set(
      supabasePlayers.map((p: any) => String(p?.id || '').trim().toLowerCase()).filter(Boolean)
    );
    const indexedDbIds = new Set(
      indexedDbItems.map((p: any) => String(p?.id || '').trim().toLowerCase()).filter(Boolean)
    );
    const validCreatedBySet = new Set(supabaseUserIds.map((id) => id.toLowerCase()));

    // Index existing records by normalized name across all 3 stores for homonym detection
    type ExistingNameRef = {
      id: string;
      store: 'firestore' | 'supabase' | 'indexedDB';
      estado?: string;
      equipoAsignado?: string | null;
    };
    const existingByNameKey = new Map<string, ExistingNameRef[]>();
    const addExistingNameRef = (p: any, store: 'firestore' | 'supabase' | 'indexedDB') => {
      if (!p || !p.id) return;
      const nk = normalizePlayerNameKey(p.nombre, p.apellidos);
      if (!nk) return;
      const list = existingByNameKey.get(nk) || [];
      list.push({
        id: String(p.id),
        store,
        estado: p.estado,
        equipoAsignado: p.equipo_asignado ?? null,
      });
      existingByNameKey.set(nk, list);
    };
    firestoreSnapshot.items.forEach((p) => addExistingNameRef(p, 'firestore'));
    supabasePlayers.forEach((p) => addExistingNameRef(p, 'supabase'));
    indexedDbItems.forEach((p) => addExistingNameRef(p, 'indexedDB'));

    // Group incoming batch by normalized name to detect duplicates within batch (e.g. 3 CELIA PORRAS)
    const batchIdsByNameKey = new Map<string, string[]>();
    for (const rec of validInputRecords) {
      const nk = normalizePlayerNameKey(rec.nombre, rec.apellidos);
      if (!nk) continue;
      const arr = batchIdsByNameKey.get(nk) || [];
      arr.push(rec.id);
      batchIdsByNameKey.set(nk, arr);
    }

    const summaryByStore = {
      firestore: { insert: 0, omitExisting: 0, omitTombstone: 0 },
      supabase: { insert: 0, omitExisting: 0, omitTombstone: 0 },
      indexedDB: { insert: 0, omitExisting: 0, omitTombstone: 0 },
    };

    const attributeRealignments: AttributeRealignmentDetail[] = [];
    let totalRealignedAttributes = 0;
    const nameConflicts: RecoveryConflictEntry[] = [];
    let createdByNulledCount = 0;

    const records: RecoveryRecordDryRunItem[] = validInputRecords.map((rawRec) => {
      const lowerId = rawRec.id.toLowerCase();
      const fullName = `${String(rawRec.nombre || '').trim()} ${String(rawRec.apellidos || '').trim()}`.trim();
      const nk = normalizePlayerNameKey(rawRec.nombre, rawRec.apellidos);

      const {
        player: alignedRec,
        fixedCount,
        previousPlayerIds,
      } = realignMisalignedPlayerAttributes(rawRec);

      if (fixedCount > 0) {
        totalRealignedAttributes += fixedCount;
        attributeRealignments.push({
          playerId: alignedRec.id,
          playerName: fullName,
          fixedCount,
          previousPlayerIds,
        });
      }

      // Check tombstone protection (scouting tombstones + team tombstones)
      const isScoutingTombstoneByIdOrName =
        scoutingDeletedLowerSet.has(lowerId) ||
        (nk && scoutingDeletedLowerSet.has(nk)) ||
        scoutingDeletedLowerSet.has(fullName.toLowerCase());

      // For team tombstones (local + Firestore club_sync/roster_*), compare with neutral timestamp (0) so deleted records are never revived
      const isDeletedInTeamOrScouting =
        isScoutingTombstoneByIdOrName ||
        isPlayerDeletedInScoutingOrTeams(
          {
            id: alignedRec.id,
            codjugador: alignedRec.codjugador,
            nombre: alignedRec.nombre,
            apellidos: alignedRec.apellidos,
            equipo_asignado: alignedRec.equipo_asignado,
            _updatedAtMs: 0,
          },
          mergedScoutingDeletedIds,
          mergedTeamDeletedByTeam
        );

      const tombstoneMatches = collectTombstoneMatchesForPlayer({
        player: alignedRec,
        localScoutingDeletedIds: localTombstones.scoutingDeletedIds,
        firestoreScoutingDeletedIds: firestoreSnapshot.deletedScoutingPlayers,
        localTeamDeletedByTeam: normalizedLocalTeamDeletedByTeam,
        firestoreTeamDeletedByTeam: normalizedFsTeamDeletedByTeam,
      });

      const tombstoneReason =
        tombstoneMatches.length > 0
          ? `Protegido por tombstone (${Array.from(
              new Set(tombstoneMatches.map((m) => `${m.source} [${m.matchedBy}]`))
            ).join(', ')})`
          : isScoutingTombstoneByIdOrName
            ? 'Protegido por tombstone en scouting_deleted_players'
            : isDeletedInTeamOrScouting
              ? `Protegido por tombstone de baja en equipo (${normalizeTeamCompareKey(alignedRec.equipo_asignado) || 'EQUIPO'})`
              : null;

      const fsAction: RecoveryRecordDryRunItem['actions']['firestore'] = isDeletedInTeamOrScouting
        ? 'omit_tombstone'
        : firestoreIds.has(lowerId)
          ? 'omit_existing'
          : 'insert';
      const sbAction: RecoveryRecordDryRunItem['actions']['supabase'] = isDeletedInTeamOrScouting
        ? 'omit_tombstone'
        : !supabaseReadVerified
          ? 'blocked_unverified'
          : supabaseIds.has(lowerId)
            ? 'omit_existing'
            : 'insert';
      const idbAction: RecoveryRecordDryRunItem['actions']['indexedDB'] = isDeletedInTeamOrScouting
        ? 'omit_tombstone'
        : indexedDbIds.has(lowerId)
          ? 'omit_existing'
          : 'insert';

      if (fsAction === 'insert') summaryByStore.firestore.insert++;
      else if (fsAction === 'omit_existing') summaryByStore.firestore.omitExisting++;
      else summaryByStore.firestore.omitTombstone++;

      if (sbAction === 'insert') summaryByStore.supabase.insert++;
      else if (sbAction === 'omit_existing') summaryByStore.supabase.omitExisting++;
      else if (sbAction === 'omit_tombstone') summaryByStore.supabase.omitTombstone++;

      if (idbAction === 'insert') summaryByStore.indexedDB.insert++;
      else if (idbAction === 'omit_existing') summaryByStore.indexedDB.omitExisting++;
      else summaryByStore.indexedDB.omitTombstone++;

      const {
        row: supabasePlayerRow,
        strippedFields,
        createdByNulledForMissingFk,
      } = projectPlayerToSupabaseSchema(alignedRec, {
        validCreatedByIds: validCreatedBySet.size > 0 ? validCreatedBySet : undefined,
      });
      if (createdByNulledForMissingFk) {
        createdByNulledCount++;
      }

      const supabaseAttributeRows = Array.isArray(alignedRec.attributes)
        ? alignedRec.attributes
            .filter((a: any) => a && a.atributo)
            .map((a: any) => ({
              player_id: alignedRec.id,
              atributo: String(a.atributo),
              valor: Math.max(0, Math.min(5, Math.trunc(Number(a.valor) || 0))),
            }))
        : [];

      // Check name conflicts: internal batch homonyms OR existing-record homonyms with different UUID
      const siblings = (nk ? batchIdsByNameKey.get(nk) || [] : []).filter(
        (sid) => sid.toLowerCase() !== lowerId
      );
      const existingHomonyms = (nk ? existingByNameKey.get(nk) || [] : []).filter(
        (ref) => ref.id.toLowerCase() !== lowerId
      );
      const conflictTypes: RecoveryConflictEntry['conflictTypes'] = [];
      if (siblings.length > 0) conflictTypes.push('batch_duplicate_name');
      if (existingHomonyms.length > 0) conflictTypes.push('existing_record_homonym');

      if (conflictTypes.length > 0) {
        nameConflicts.push({
          playerId: alignedRec.id,
          fullName,
          normalizedNameKey: nk,
          estado: String(alignedRec.estado || ''),
          anioNacimiento:
            typeof alignedRec.anio_nacimiento === 'number' ? alignedRec.anio_nacimiento : null,
          equipoAsignado: alignedRec.equipo_asignado ?? null,
          equipoActual: alignedRec.equipo_actual ?? null,
          hasPhoto: Boolean(typeof alignedRec.foto_url === 'string' && alignedRec.foto_url.trim()),
          attributesCount: Array.isArray(alignedRec.attributes) ? alignedRec.attributes.length : 0,
          conflictTypes,
          conflictingExistingMatches: existingHomonyms,
          batchSiblingIds: siblings,
        });
      }

      return {
        id: alignedRec.id,
        fullName,
        normalizedNameKey: nk,
        estado: String(alignedRec.estado || ''),
        equipoAsignado: alignedRec.equipo_asignado ?? null,
        hasPhoto: Boolean(typeof alignedRec.foto_url === 'string' && alignedRec.foto_url.trim()),
        attributesCount: Array.isArray(alignedRec.attributes) ? alignedRec.attributes.length : 0,
        realignedAttributesCount: fixedCount,
        strippedSupabaseFields: strippedFields,
        tombstoneMatched: isDeletedInTeamOrScouting,
        tombstoneReason,
        tombstoneMatches,
        actions: {
          firestore: fsAction,
          supabase: sbAction,
          indexedDB: idbAction,
        },
        preparedRecord: alignedRec,
        supabasePlayerRow,
        supabaseAttributeRows,
      };
    });

    if (createdByNulledCount > 0) {
      warnings.push(
        `En ${createdByNulledCount} registro(s), el campo created_by no existe en public.users de Supabase: se proyectará como NULL únicamente en Supabase manteniendo el created_by original en Firestore e IndexedDB.`
      );
    }

    if (totalRealignedAttributes > 0) {
      warnings.push(
        `Se detectaron ${totalRealignedAttributes} atributo(s) con player_id desalineado: se corregirán exclusivamente para su ficha correspondiente.`
      );
    }

    if (nameConflicts.length > 0) {
      const groupedNames = Array.from(new Set(nameConflicts.map((c) => c.fullName))).join(', ');
      warnings.push(
        `Conflictos de nombre detectados (${nameConflicts.length} fichas): ${groupedNames}. Revísalos antes de confirmar la escritura.`
      );
    }

    let teamTombstonesCount = 0;
    mergedTeamDeletedByTeam.forEach((list) => {
      teamTombstonesCount += list.length;
    });

    const canExecute = invalidRecords.length === 0 && supabaseReadVerified;

    return {
      ok: canExecute,
      canExecute,
      dryRunOnly: true,
      generatedAt: new Date().toISOString(),
      sourceFileName: params.sourceFileName || 'RECUPERACION_SEGURA_71_JUGADORES.json',
      batchChecksum: computeRecoveryBatchChecksum(validInputRecords),
      supabaseReadVerified,
      supabaseReadWarning,
      totalInputRecords: rawPlayers.length,
      validUuidRecords: validInputRecords.length,
      internalDuplicateIds,
      invalidRecords,
      existingCounts: {
        firestore: firestoreSnapshot.items.length,
        supabase: supabasePlayers.length,
        indexedDB: indexedDbItems.length,
        scoutingTombstones: mergedScoutingDeletedIds.length,
        teamTombstones: teamTombstonesCount,
      },
      summaryByStore,
      attributeRealignments,
      totalRealignedAttributes,
      nameConflicts,
      warnings,
      records,
      internalSnapshots: {
        firestoreItems: firestoreSnapshot.items,
        firestoreDeletedScoutingPlayers: firestoreSnapshot.deletedScoutingPlayers,
        firestoreChunkCount: firestoreSnapshot.chunkCount,
        firestoreAttrs,
        supabaseExistingIds: Array.from(supabaseIds),
        indexedDbItems,
        localScoutingDeletedIds: localTombstones.scoutingDeletedIds,
        localTeamTombstones: Array.from(normalizedLocalTeamDeletedByTeam.entries()).map(
          ([team, tombstones]) => ({ team, tombstones })
        ),
        firestoreTeamTombstones: Array.from(normalizedFsTeamDeletedByTeam.entries()).map(
          ([team, tombstones]) => ({ team, tombstones })
        ),
        localPlayerAttributes,
        localTeamRosters,
        firestoreTeamRosterItems: Array.from(firestoreTeamRostersMap.entries()).map(
          ([team, items]) => ({ team, items })
        ),
        supabaseAuditDetails: {
          exactCount: supabaseAudit.exactCount,
          reason: supabaseAudit.reason,
          checks: supabaseAudit.checks,
        },
        supabaseAttrsSnapshot,
      },
    };
  } finally {
    setControlledRecoveryLock(false);
  }
}

const DF82_CELIA_UUID = 'df82f533-dcd5-4178-b3a9-6c68bf215fe0';
const EE1B_UUID = 'ee1bca78-010d-41b5-a442-67ab0fe370a3';
const CELIA_TRIO_UUIDS = [
  '23f36cbb-39b7-44b8-9bb5-b0da310f1130',
  'd5806fd3-5cbd-4f51-946b-30ba5157e20b',
  DF82_CELIA_UUID,
];

export function buildControlledRecoveryDryRunExportReport(
  report: ControlledRecoveryDryRunReport
): Record<string, any> {
  const snapshots = report.internalSnapshots || ({} as ControlledRecoveryDryRunReport['internalSnapshots']);
  const fsItems = Array.isArray(snapshots.firestoreItems) ? snapshots.firestoreItems : [];
  const idbItems = Array.isArray(snapshots.indexedDbItems) ? snapshots.indexedDbItems : [];
  const fsAttrs = Array.isArray(snapshots.firestoreAttrs) ? snapshots.firestoreAttrs : [];
  const localAttrs = Array.isArray(snapshots.localPlayerAttributes)
    ? snapshots.localPlayerAttributes
    : [];
  const fsTeamRosters = Array.isArray(snapshots.firestoreTeamRosterItems)
    ? snapshots.firestoreTeamRosterItems
    : [];
  const localTeamRosters = Array.isArray(snapshots.localTeamRosters)
    ? snapshots.localTeamRosters
    : [];
  const sbExistingIdSet = new Set(
    (Array.isArray(snapshots.supabaseExistingIds) ? snapshots.supabaseExistingIds : []).map((id) =>
      String(id || '').trim().toLowerCase()
    )
  );

  const fsByLowerId = new Map<string, any>();
  for (const item of fsItems) {
    const lid = String(item?.id || '').trim().toLowerCase();
    if (lid && !fsByLowerId.has(lid)) fsByLowerId.set(lid, item);
  }
  const idbByLowerId = new Map<string, any>();
  for (const item of idbItems) {
    const lid = String(item?.id || '').trim().toLowerCase();
    if (lid && !idbByLowerId.has(lid)) idbByLowerId.set(lid, item);
  }

  const findInTeamRosters = (
    targetUuidLower: string,
    rosters: Array<{ team: string; items: any[] }>
  ): Array<{ team: string; registro: Record<string, any> | null }> => {
    const found: Array<{ team: string; registro: Record<string, any> | null }> = [];
    for (const r of rosters) {
      for (const p of Array.isArray(r.items) ? r.items : []) {
        if (String(p?.id || '').trim().toLowerCase() === targetUuidLower) {
          found.push({ team: r.team, registro: summarizePlayerRecordForDiagnostic(p) });
        }
      }
    }
    return found;
  };

  // 1. Existing UUIDs across stores
  const existingRecords = report.records.filter(
    (r) =>
      r.actions.firestore === 'omit_existing' ||
      r.actions.indexedDB === 'omit_existing' ||
      r.actions.supabase === 'omit_existing'
  );

  const section1Entries = existingRecords.map((rec) => {
    const lid = rec.id.toLowerCase();
    const fsRec = fsByLowerId.get(lid) || null;
    const idbRec = idbByLowerId.get(lid) || null;
    const sbPresent = report.supabaseReadVerified ? sbExistingIdSet.has(lid) : null;

    const almacenesEncontrados: string[] = [];
    if (fsRec) almacenesEncontrados.push('firestore:club_sync/scouting_players_master');
    if (idbRec) almacenesEncontrados.push('indexedDB:scouting_players');
    if (sbPresent === true) almacenesEncontrados.push('supabase:public.players');

    const refRec = fsRec || idbRec || rec.preparedRecord;
    return {
      uuid: rec.id,
      nombre: String(refRec?.nombre ?? rec.preparedRecord?.nombre ?? ''),
      apellidos: String(refRec?.apellidos ?? rec.preparedRecord?.apellidos ?? ''),
      nombre_completo: rec.fullName,
      estado: String(refRec?.estado ?? rec.estado ?? ''),
      equipo_asignado: refRec?.equipo_asignado ?? rec.equipoAsignado ?? null,
      almacenes_encontrados: almacenesEncontrados,
      estado_supabase: report.supabaseReadVerified
        ? sbPresent
          ? 'presente'
          : 'ausente'
        : 'no_verificado_por_bloqueo_rls',
      acciones_dry_run: rec.actions,
      resumen_por_almacen: {
        firestore: summarizePlayerRecordForDiagnostic(fsRec),
        indexedDB: summarizePlayerRecordForDiagnostic(idbRec),
        lote_recuperacion: summarizePlayerRecordForDiagnostic(rec.preparedRecord),
      },
    };
  });

  // 2. Protected by tombstones with exact origin breakdown
  const tombstoneRecords = report.records.filter((r) => r.tombstoneMatched);
  const originCounter: Record<string, number> = {};
  const section2Entries = tombstoneRecords.map((rec) => {
    const matches = Array.isArray(rec.tombstoneMatches) ? rec.tombstoneMatches : [];
    const origenes = Array.from(new Set(matches.map((m) => m.source)));
    for (const orig of origenes) {
      originCounter[orig] = (originCounter[orig] || 0) + 1;
    }
    return {
      uuid: rec.id,
      nombre: String(rec.preparedRecord?.nombre || ''),
      apellidos: String(rec.preparedRecord?.apellidos || ''),
      nombre_completo: rec.fullName,
      estado_en_lote: rec.estado,
      equipo_asignado: rec.equipoAsignado ?? null,
      equipo_actual: rec.preparedRecord?.equipo_actual ?? null,
      anio_nacimiento: rec.preparedRecord?.anio_nacimiento ?? null,
      almacenes_origen_tombstone: origenes,
      motivo_bloqueo: rec.tombstoneReason,
      coincidencias_tombstone: matches,
      en_almacenes_activos: {
        firestore: fsByLowerId.has(rec.id.toLowerCase()),
        indexedDB: idbByLowerId.has(rec.id.toLowerCase()),
        supabase: report.supabaseReadVerified ? sbExistingIdSet.has(rec.id.toLowerCase()) : 'no_verificado',
      },
    };
  });

  const localTeamTombstonesCount = (snapshots.localTeamTombstones || []).reduce(
    (acc, entry) => acc + entry.tombstones.length,
    0
  );
  const fsTeamTombstonesCount = (snapshots.firestoreTeamTombstones || []).reduce(
    (acc, entry) => acc + entry.tombstones.length,
    0
  );

  // 3. Individual detail of the 3 CELIA PORRAS records
  const celiaBatchRecords = report.records.filter(
    (r) =>
      r.normalizedNameKey === 'celia porras' ||
      CELIA_TRIO_UUIDS.includes(r.id.toLowerCase())
  );
  const celiaBatchUuidSet = new Set(celiaBatchRecords.map((r) => r.id.toLowerCase()));

  const celiaEntries = celiaBatchRecords.map((rec) => {
    const lid = rec.id.toLowerCase();
    const rawAttrs = Array.isArray(rec.preparedRecord?.attributes)
      ? rec.preparedRecord.attributes
      : [];
    const realignEntry = report.attributeRealignments.find(
      (a) => a.playerId.toLowerCase() === lid
    );
    const fsRosterHits = findInTeamRosters(lid, fsTeamRosters);
    const localRosterHits = findInTeamRosters(lid, localTeamRosters);

    return {
      uuid: rec.id,
      nombre: String(rec.preparedRecord?.nombre || ''),
      apellidos: String(rec.preparedRecord?.apellidos || ''),
      estado: rec.estado,
      equipo_asignado: rec.equipoAsignado,
      equipo_actual: rec.preparedRecord?.equipo_actual ?? null,
      anio_nacimiento: rec.preparedRecord?.anio_nacimiento ?? null,
      fecha_nacimiento: rec.preparedRecord?.fecha_nacimiento ?? null,
      es_plantilla: rec.preparedRecord?.es_plantilla ?? null,
      posicion: rec.preparedRecord?.posicion ?? null,
      dorsal: rec.preparedRecord?.dorsal ?? null,
      ...summarizePhotoMeta(rec.preparedRecord?.foto_url),
      atributos_en_lote: {
        total: rawAttrs.length,
        realineados_en_dry_run: rec.realignedAttributesCount,
        player_ids_originales_detectados: realignEntry?.previousPlayerIds || [],
      },
      acciones_dry_run: rec.actions,
      protegido_por_tombstone: rec.tombstoneMatched,
      motivo_tombstone: rec.tombstoneReason,
      coincidencias_tombstone: rec.tombstoneMatches || [],
      estado_en_almacenes: {
        firestore_scouting_master: summarizePlayerRecordForDiagnostic(fsByLowerId.get(lid) || null),
        firestore_plantillas_equipos: fsRosterHits,
        indexedDB_scouting_players: summarizePlayerRecordForDiagnostic(idbByLowerId.get(lid) || null),
        localStorage_plantillas_equipos: localRosterHits,
        supabase_players: report.supabaseReadVerified
          ? sbExistingIdSet.has(lid)
            ? 'presente'
            : 'ausente'
          : 'no_verificado_por_bloqueo_rls',
      },
    };
  });

  const extraCeliaHomonymsInStores: Array<Record<string, any>> = [];
  for (const [storeLabel, list] of [
    ['firestore:scouting_players_master', fsItems],
    ['indexedDB:scouting_players', idbItems],
  ] as const) {
    for (const item of list) {
      const nk = normalizePlayerNameKey(item?.nombre, item?.apellidos);
      const lid = String(item?.id || '').trim().toLowerCase();
      if (nk === 'celia porras' && !celiaBatchUuidSet.has(lid)) {
        extraCeliaHomonymsInStores.push({
          almacen: storeLabel,
          registro: summarizePlayerRecordForDiagnostic(item),
        });
      }
    }
  }

  // 4. Status of df82f533-dcd5-4178-b3a9-6c68bf215fe0 in Firestore & IndexedDB
  const df82Batch = report.records.find((r) => r.id.toLowerCase() === DF82_CELIA_UUID) || null;
  const df82FsRec = fsByLowerId.get(DF82_CELIA_UUID) || null;
  const df82IdbRec = idbByLowerId.get(DF82_CELIA_UUID) || null;
  const df82FsAttrs = fsAttrs.filter(
    (a: any) => String(a?.player_id || '').trim().toLowerCase() === DF82_CELIA_UUID
  );
  const df82LocalAttrs = localAttrs.filter(
    (a: any) => String(a?.player_id || '').trim().toLowerCase() === DF82_CELIA_UUID
  );
  const df82FsRosters = findInTeamRosters(DF82_CELIA_UUID, fsTeamRosters);
  const df82LocalRosters = findInTeamRosters(DF82_CELIA_UUID, localTeamRosters);
  const df82Realign =
    report.attributeRealignments.find((a) => a.playerId.toLowerCase() === DF82_CELIA_UUID) || null;

  // 5. Status of ee1bca78-010d-41b5-a442-67ab0fe370a3 and associated attributes
  const ee1bBatch = report.records.find((r) => r.id.toLowerCase() === EE1B_UUID) || null;
  const ee1bFsRec = fsByLowerId.get(EE1B_UUID) || null;
  const ee1bIdbRec = idbByLowerId.get(EE1B_UUID) || null;
  const ee1bFsRosters = findInTeamRosters(EE1B_UUID, fsTeamRosters);
  const ee1bLocalRosters = findInTeamRosters(EE1B_UUID, localTeamRosters);

  const ee1bBatchSourceRecords = report.records
    .filter(
      (r) =>
        (Array.isArray(r.preparedRecord?.attributes) &&
          r.preparedRecord.attributes.some(
            (a: any) => String(a?.player_id || '').trim().toLowerCase() === EE1B_UUID
          )) ||
        report.attributeRealignments.some(
          (a) =>
            a.playerId.toLowerCase() === r.id.toLowerCase() &&
            a.previousPlayerIds.some((pid) => pid.toLowerCase() === EE1B_UUID)
        )
    )
    .map((r) => ({
      ficha_uuid: r.id,
      nombre_completo: r.fullName,
      atributos_con_player_id_ee1bca78_en_lote_original: r.realignedAttributesCount,
    }));

  const ee1bFsAttrs = fsAttrs.filter(
    (a: any) => String(a?.player_id || '').trim().toLowerCase() === EE1B_UUID
  );
  const ee1bLocalAttrs = localAttrs.filter(
    (a: any) => String(a?.player_id || '').trim().toLowerCase() === EE1B_UUID
  );
  const sbAttrsSnap = snapshots.supabaseAttrsSnapshot || {
    verified: false,
    rows: [],
    reason: report.supabaseReadWarning,
  };
  const ee1bSbAttrs = sbAttrsSnap.verified
    ? sbAttrsSnap.rows.filter(
        (a: any) => String(a?.player_id || '').trim().toLowerCase() === EE1B_UUID
      )
    : [];

  const ee1bTombstoneMatches = collectTombstoneMatchesForPlayer({
    player: { id: EE1B_UUID },
    localScoutingDeletedIds: snapshots.localScoutingDeletedIds || [],
    firestoreScoutingDeletedIds: snapshots.firestoreDeletedScoutingPlayers || [],
    localTeamDeletedByTeam: new Map(
      (snapshots.localTeamTombstones || []).map((e) => [e.team, e.tombstones])
    ),
    firestoreTeamDeletedByTeam: new Map(
      (snapshots.firestoreTeamTombstones || []).map((e) => [e.team, e.tombstones])
    ),
  });

  // 6. Supabase audit details
  const auditDetails = snapshots.supabaseAuditDetails;

  return {
    metadatos: {
      tipo_informe: 'DRY_RUN_RECUPERACION_CONTROLADA',
      solo_lectura: true,
      escrituras_realizadas: 0,
      recuperacion_ejecutada: false,
      generado_en: report.generatedAt,
      archivo_origen: report.sourceFileName,
      batch_checksum: report.batchChecksum,
      total_registros_entrada: report.totalInputRecords,
      registros_uuid_validos: report.validUuidRecords,
      registros_invalidos: report.invalidRecords,
      ids_duplicados_en_lote: report.internalDuplicateIds,
      conteos_almacenes: {
        firestore_scouting_players_master: report.existingCounts.firestore,
        firestore_chunks: snapshots.firestoreChunkCount ?? 0,
        indexedDB_scouting_players: report.existingCounts.indexedDB,
        supabase_public_players: report.supabaseReadVerified
          ? report.existingCounts.supabase
          : 'no_verificado',
        tombstones_scouting_unificados: report.existingCounts.scoutingTombstones,
        tombstones_equipos_unificados: report.existingCounts.teamTombstones,
      },
      resumen_acciones_dry_run: report.summaryByStore,
      advertencias: report.warnings,
    },
    '1_fichas_existentes_por_uuid': {
      total: section1Entries.length,
      resumen_presencia: {
        en_firestore: section1Entries.filter((e) =>
          e.almacenes_encontrados.includes('firestore:club_sync/scouting_players_master')
        ).length,
        en_indexedDB: section1Entries.filter((e) =>
          e.almacenes_encontrados.includes('indexedDB:scouting_players')
        ).length,
        en_supabase: report.supabaseReadVerified
          ? section1Entries.filter((e) => e.estado_supabase === 'presente').length
          : 'no_verificado_por_bloqueo_rls',
      },
      fichas: section1Entries,
    },
    '2_fichas_protegidas_por_tombstones': {
      total: section2Entries.length,
      inventarios_origenes_tombstones: {
        localStorage_scouting_deleted_players: (snapshots.localScoutingDeletedIds || []).length,
        firestore_scouting_players_master_deletedScoutingPlayers: (
          snapshots.firestoreDeletedScoutingPlayers || []
        ).length,
        localStorage_team_deleted_players: localTeamTombstonesCount,
        firestore_club_sync_roster_deletedPlayers: fsTeamTombstonesCount,
      },
      coincidencias_por_almacen_origen: originCounter,
      fichas: section2Entries,
    },
    '3_detalle_celia_porras': {
      total_en_lote: celiaEntries.length,
      regla_seguridad: 'No fusionar automáticamente: las tres fichas tienen UUID distinto y se evalúan por separado.',
      fichas_en_lote: celiaEntries,
      otras_coincidencias_homonimas_en_almacenes: extraCeliaHomonymsInStores,
    },
    '4_ficha_df82f533_celia_porras': {
      uuid: DF82_CELIA_UUID,
      en_lote_recuperacion: df82Batch
        ? {
            presente: true,
            nombre_completo: df82Batch.fullName,
            estado: df82Batch.estado,
            equipo_asignado: df82Batch.equipoAsignado,
            acciones_dry_run: df82Batch.actions,
            protegido_por_tombstone: df82Batch.tombstoneMatched,
            motivo_tombstone: df82Batch.tombstoneReason,
            coincidencias_tombstone: df82Batch.tombstoneMatches || [],
            atributos_en_lote: df82Batch.attributesCount,
            atributos_desalineados_detectados: df82Realign?.fixedCount || 0,
            player_ids_desalineados_origen: df82Realign?.previousPlayerIds || [],
            resumen_registro_lote: summarizePlayerRecordForDiagnostic(df82Batch.preparedRecord),
          }
        : { presente: false },
      estado_firestore: {
        presente_en_scouting_players_master: Boolean(df82FsRec),
        registro_scouting_master: summarizePlayerRecordForDiagnostic(df82FsRec),
        presente_en_plantillas_equipos: df82FsRosters,
        atributos_en_scouting_attributes_master: df82FsAttrs.length,
      },
      estado_indexedDB: {
        presente_en_scouting_players: Boolean(df82IdbRec),
        registro_indexedDB: summarizePlayerRecordForDiagnostic(df82IdbRec),
        presente_en_localStorage_plantillas: df82LocalRosters,
        atributos_en_ud_lapoveda_table_player_attributes: df82LocalAttrs.length,
      },
      estado_supabase: {
        verificado: report.supabaseReadVerified,
        presente_en_public_players: report.supabaseReadVerified
          ? sbExistingIdSet.has(DF82_CELIA_UUID)
          : 'no_verificado_por_bloqueo_rls',
      },
    },
    '5_uuid_ee1bca78_y_atributos': {
      uuid: EE1B_UUID,
      presencia_fichas: {
        en_lote_recuperacion: {
          presente: Boolean(ee1bBatch),
          registro: ee1bBatch ? summarizePlayerRecordForDiagnostic(ee1bBatch.preparedRecord) : null,
        },
        en_firestore_scouting_players_master: {
          presente: Boolean(ee1bFsRec),
          registro: summarizePlayerRecordForDiagnostic(ee1bFsRec),
        },
        en_firestore_plantillas_equipos: ee1bFsRosters,
        en_indexedDB_scouting_players: {
          presente: Boolean(ee1bIdbRec),
          registro: summarizePlayerRecordForDiagnostic(ee1bIdbRec),
        },
        en_localStorage_plantillas_equipos: ee1bLocalRosters,
        en_supabase_public_players: {
          verificado: report.supabaseReadVerified,
          estado: report.supabaseReadVerified
            ? sbExistingIdSet.has(EE1B_UUID)
              ? 'presente'
              : 'ausente'
            : 'no_verificado_por_bloqueo_rls',
        },
        en_tombstones: {
          protegido: ee1bTombstoneMatches.length > 0,
          coincidencias: ee1bTombstoneMatches,
        },
      },
      atributos_asociados: {
        en_lote_recuperacion_origen_antes_de_realinear: ee1bBatchSourceRecords,
        en_firestore_scouting_attributes_master: {
          conteo: ee1bFsAttrs.length,
          muestra: ee1bFsAttrs.slice(0, 10),
        },
        en_localStorage_ud_lapoveda_table_player_attributes: {
          conteo: ee1bLocalAttrs.length,
          muestra: ee1bLocalAttrs.slice(0, 10),
        },
        en_supabase_player_attributes: {
          verificado: sbAttrsSnap.verified,
          estado: sbAttrsSnap.verified ? 'verificado' : 'no_verificado',
          motivo: sbAttrsSnap.reason,
          conteo: sbAttrsSnap.verified ? ee1bSbAttrs.length : null,
          muestra: sbAttrsSnap.verified ? ee1bSbAttrs.slice(0, 10) : [],
        },
      },
    },
    '6_auditoria_supabase': {
      lectura_verificada: report.supabaseReadVerified,
      estado: report.supabaseReadVerified ? 'VERIFICADA' : 'NO_VERIFICADA_BLOQUEADA',
      motivo: report.supabaseReadWarning || auditDetails?.reason || null,
      ejecucion_recuperacion_permitida: report.canExecute,
      inserciones_estimadas_reportadas: report.summaryByStore.supabase.insert,
      tombstones_omitidos_reportados: report.summaryByStore.supabase.omitTombstone,
      conteo_exacto_public_players: auditDetails?.exactCount ?? null,
      comprobaciones: auditDetails?.checks || null,
    },
  };
}

export async function executeControlledPlayerRecovery(params: {
  actor: RbacActorLike;
  dryRunReport: ControlledRecoveryDryRunReport;
  confirmReviewedConflicts: boolean;
  excludePlayerIds?: string[];
}): Promise<ControlledRecoveryExecutionResult> {
  assertAdminRecoveryActor(params.actor);

  if (!params.dryRunReport || !params.dryRunReport.dryRunOnly) {
    throw new Error('Se requiere un informe DRY-RUN válido antes de ejecutar la recuperación.');
  }
  if (!params.dryRunReport.supabaseReadVerified || !params.dryRunReport.canExecute) {
    throw new Error(
      params.dryRunReport.supabaseReadWarning ||
        'Ejecución bloqueada: el DRY-RUN no pudo garantizar una lectura completa de Supabase (RLS/sesión).'
    );
  }
  if (!params.confirmReviewedConflicts) {
    throw new Error(
      'Debes confirmar la revisión del informe DRY-RUN y de los conflictos de nombre antes de escribir datos.'
    );
  }

  const excludedSet = new Set(
    (params.excludePlayerIds || []).map((id) => String(id || '').trim().toLowerCase()).filter(Boolean)
  );

  setControlledRecoveryLock(true);
  try {
    const readSbAudit = activeRecoveryDriver.readSupabasePlayersAudit
      ? activeRecoveryDriver.readSupabasePlayersAudit
      : async (): Promise<SupabasePlayersReadAudit> => {
          const rows = await activeRecoveryDriver.readSupabasePlayers();
          return {
            rows: Array.isArray(rows) ? rows : [],
            complete: Array.isArray(rows),
            exactCount: Array.isArray(rows) ? rows.length : null,
            reason: Array.isArray(rows) ? null : 'Respuesta inválida de Supabase.',
          };
        };
    const readFsTeamTombstones = activeRecoveryDriver.readFirestoreTeamRosterTombstones
      ? activeRecoveryDriver.readFirestoreTeamRosterTombstones
      : async () => new Map<string, DeletedPlayerTombstone[]>();

    // Re-read current stores just before writing so concurrent state is never overwritten
    const [
      freshFirestore,
      freshFirestoreTeamTombstones,
      freshFirestoreAttrs,
      freshSupabaseAudit,
      freshIndexedDb,
    ] = await Promise.all([
      activeRecoveryDriver.readFirestoreScoutingSnapshot(),
      readFsTeamTombstones(),
      activeRecoveryDriver.readFirestoreAttributesSnapshot(),
      readSbAudit(),
      activeRecoveryDriver.readIndexedDbPlayers(),
    ]);

    if (!freshSupabaseAudit.complete) {
      throw new Error(
        freshSupabaseAudit.reason ||
          'Ejecución bloqueada antes de escribir: lectura incompleta o restringida por RLS en Supabase.'
      );
    }
    const freshSupabasePlayers = Array.isArray(freshSupabaseAudit.rows) ? freshSupabaseAudit.rows : [];

    const localTombstones = activeRecoveryDriver.readLocalTombstones();
    const freshMergedTeamDeletedByTeam = new Map<string, DeletedPlayerTombstone[]>();
    localTombstones.teamDeletedByTeam.forEach((list, teamKey) => {
      freshMergedTeamDeletedByTeam.set(teamKey, normalizeDeletedPlayerTombstones(list));
    });
    freshFirestoreTeamTombstones.forEach((list, teamKey) => {
      const prev = freshMergedTeamDeletedByTeam.get(teamKey) || [];
      freshMergedTeamDeletedByTeam.set(teamKey, mergeDeletedPlayerTombstones(prev, list));
    });

    const allDeletedScouting = Array.from(
      new Set([
        ...localTombstones.scoutingDeletedIds,
        ...freshFirestore.deletedScoutingPlayers,
      ])
    );
    const deletedLowerSet = new Set(allDeletedScouting.map((v) => v.trim().toLowerCase()));

    const freshFsIds = new Set(
      freshFirestore.items.map((p: any) => String(p?.id || '').trim().toLowerCase()).filter(Boolean)
    );
    const freshSbIds = new Set(
      freshSupabasePlayers.map((p: any) => String(p?.id || '').trim().toLowerCase()).filter(Boolean)
    );
    const freshIdbIds = new Set(
      freshIndexedDb.map((p: any) => String(p?.id || '').trim().toLowerCase()).filter(Boolean)
    );

    const toInsertIdb: any[] = [];
    const toInsertFs: any[] = [];
    const toInsertSbRows: Record<string, any>[] = [];
    const toInsertSbAttrs: Array<{ player_id: string; atributo: string; valor: number }> = [];
    const toInsertFsAttrs: any[] = [];

    let skippedIdb = 0;
    let skippedFs = 0;
    let skippedSb = 0;

    for (const item of params.dryRunReport.records) {
      const lowerId = item.id.toLowerCase();
      const nk = item.normalizedNameKey;
      const tombstoneProtected =
        item.tombstoneMatched ||
        deletedLowerSet.has(lowerId) ||
        (nk && deletedLowerSet.has(nk)) ||
        deletedLowerSet.has(item.fullName.toLowerCase()) ||
        isPlayerDeletedInScoutingOrTeams(
          {
            id: item.id,
            nombre: item.preparedRecord.nombre,
            apellidos: item.preparedRecord.apellidos,
            equipo_asignado: item.equipoAsignado || undefined,
            _updatedAtMs: 0,
          },
          allDeletedScouting,
          freshMergedTeamDeletedByTeam
        );

      if (excludedSet.has(lowerId) || tombstoneProtected) {
        skippedIdb++;
        skippedFs++;
        skippedSb++;
        continue;
      }

      if (!freshIdbIds.has(lowerId)) {
        toInsertIdb.push(item.preparedRecord);
        freshIdbIds.add(lowerId);
      } else {
        skippedIdb++;
      }

      if (!freshFsIds.has(lowerId)) {
        toInsertFs.push(item.preparedRecord);
        freshFsIds.add(lowerId);
        if (Array.isArray(item.preparedRecord.attributes)) {
          toInsertFsAttrs.push(...item.preparedRecord.attributes);
        }
      } else {
        skippedFs++;
      }

      if (!freshSbIds.has(lowerId)) {
        toInsertSbRows.push(item.supabasePlayerRow);
        freshSbIds.add(lowerId);
        if (item.supabaseAttributeRows.length > 0) {
          toInsertSbAttrs.push(...item.supabaseAttributeRows);
        }
      } else {
        skippedSb++;
      }
    }

    // 1. Write IndexedDB non-destructively (append ONLY missing UUIDs; preserve existing untouched)
    const nextIndexedDb = [...freshIndexedDb, ...toInsertIdb];
    if (toInsertIdb.length > 0) {
      await activeRecoveryDriver.writeIndexedDbPlayers(nextIndexedDb);
    }

    // 2. Write Firestore scouting_players_master non-destructively, preserving all existing items & tombstones
    const nextFirestoreItems = [...freshFirestore.items, ...toInsertFs];
    let fsWriteRes = { wrote: false, chunkCount: freshFirestore.chunkCount };
    if (toInsertFs.length > 0) {
      fsWriteRes = await activeRecoveryDriver.writeFirestoreScoutingMaster({
        items: nextFirestoreItems,
        deletedScoutingPlayers: freshFirestore.deletedScoutingPlayers,
        previousChunkCount: freshFirestore.chunkCount,
      });
    }

    let attributesWrote = false;
    if (toInsertFsAttrs.length > 0) {
      const existingAttrKeys = new Set(
        freshFirestoreAttrs
          .filter((r) => r && r.player_id && r.atributo)
          .map((r) => `${String(r.player_id).toLowerCase()}::${String(r.atributo)}`)
      );
      const newFsAttrs = toInsertFsAttrs.filter(
        (r) =>
          r &&
          r.player_id &&
          r.atributo &&
          !existingAttrKeys.has(`${String(r.player_id).toLowerCase()}::${String(r.atributo)}`)
      );
      if (newFsAttrs.length > 0) {
        attributesWrote = await activeRecoveryDriver.writeFirestoreAttributesMaster([
          ...freshFirestoreAttrs,
          ...newFsAttrs,
        ]);
      }
    }

    // 3. Write Supabase public.players & public.player_attributes with ignoreDuplicates
    const sbPlayerRes = await activeRecoveryDriver.upsertSupabasePlayersIgnoreDuplicates(
      toInsertSbRows
    );
    const sbAttrRes =
      sbPlayerRes.errors.length === 0
        ? await activeRecoveryDriver.upsertSupabaseAttributesIgnoreDuplicates(toInsertSbAttrs)
        : { inserted: 0, errors: [] };

    const allSbErrors = [...sbPlayerRes.errors, ...sbAttrRes.errors];

    return {
      ok: allSbErrors.length === 0,
      executedAt: new Date().toISOString(),
      excludedPlayerIds: Array.from(excludedSet),
      indexedDB: {
        inserted: toInsertIdb.length,
        skipped: skippedIdb,
        totalAfter: nextIndexedDb.length,
      },
      firestore: {
        inserted: toInsertFs.length,
        skipped: skippedFs,
        totalAfter: nextFirestoreItems.length,
        wrote: fsWriteRes.wrote,
        chunkCount: fsWriteRes.chunkCount,
        tombstonesPreserved: freshFirestore.deletedScoutingPlayers.length,
        attributesWrote,
      },
      supabase: {
        playersInserted: sbPlayerRes.inserted,
        playersSkipped: skippedSb,
        attributesInserted: sbAttrRes.inserted,
        errors: allSbErrors,
      },
    };
  } finally {
    setControlledRecoveryLock(false);
  }
}
