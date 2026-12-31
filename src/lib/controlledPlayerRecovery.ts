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
  actions: {
    firestore: 'insert' | 'omit_existing' | 'omit_tombstone';
    supabase: 'insert' | 'omit_existing' | 'omit_tombstone' | 'blocked_unverified';
    indexedDB: 'insert' | 'omit_existing' | 'omit_tombstone';
  };
  preparedRecord: Record<string, any>;
  supabasePlayerRow: Record<string, any>;
  supabaseAttributeRows: Array<{ player_id: string; atributo: string; valor: number }>;
}

export interface SupabasePlayersReadAudit {
  rows: any[];
  complete: boolean;
  exactCount: number | null;
  reason: string | null;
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
  readFirestoreAttributesSnapshot: () => Promise<any[]>;
  readSupabasePlayers: () => Promise<any[]>;
  readSupabasePlayersAudit?: () => Promise<SupabasePlayersReadAudit>;
  readSupabaseUserIds: () => Promise<string[]>;
  readSupabaseAttributes: () => Promise<any[]>;
  readIndexedDbPlayers: () => Promise<any[]>;
  writeIndexedDbPlayers: (players: any[]) => Promise<void>;
  writeFirestoreScoutingMaster: (params: {
    items: any[];
    deletedScoutingPlayers: string[];
    previousChunkCount: number;
  }) => Promise<{ wrote: boolean; chunkCount: number }>;
  writeFirestoreAttributesMaster: (items: any[]) => Promise<boolean>;
  upsertSupabasePlayersIgnoreDuplicates: (
    rows: Record<string, any>[]
  ) => Promise<{ inserted: number; errors: string[] }>;
  upsertSupabaseAttributesIgnoreDuplicates: (
    rows: Array<{ player_id: string; atributo: string; valor: number }>
  ) => Promise<{ inserted: number; errors: string[] }>;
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

  if (options.isConfigured) {
    const token = await options.getAccessToken().catch(() => null);
    if (!token || !String(token).trim()) {
      return {
        rows: [],
        complete: false,
        exactCount: null,
        reason:
          'No hay token JWT verificado para autenticar la lectura en Supabase. Con RLS activo, una consulta sin token devolvería 0 filas falsas; ejecución bloqueada.',
      };
    }

    let rpcAdminConfirmed = false;
    if (typeof client?.rpc === 'function') {
      const rpcRes = await client.rpc('is_admin');
      if (!rpcRes?.error) {
        if (rpcRes?.data !== true) {
          return {
            rows: [],
            complete: false,
            exactCount: null,
            reason:
              'Supabase RLS no reconoce la sesión actual como ADMIN (is_admin() = false); no se puede garantizar lectura completa de public.players.',
          };
        }
        rpcAdminConfirmed = true;
      }
    }

    const usersRes = await client.from('users').select('id, email, role, active');
    if (usersRes?.error) {
      return {
        rows: [],
        complete: false,
        exactCount: null,
        reason: `No se pudo verificar la visibilidad RLS en Supabase public.users (${usersRes.error.message}).`,
      };
    }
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
      return {
        rows: collected,
        complete: false,
        exactCount: expectedCount,
        reason: `Error leyendo Supabase public.players: ${queryRes.error.message}`,
      };
    }

    if (typeof queryRes?.count === 'number' && Number.isFinite(queryRes.count)) {
      expectedCount = queryRes.count;
    } else if (expectedCount === null) {
      return {
        rows: collected,
        complete: false,
        exactCount: null,
        reason:
          'Supabase no devolvió count exacto para public.players; no se puede garantizar que no haya truncado por límite de filas o RLS.',
      };
    }

    const pageRows = Array.isArray(queryRes?.data) ? queryRes.data : null;
    if (!pageRows) {
      return {
        rows: collected,
        complete: false,
        exactCount: expectedCount,
        reason: 'Respuesta inválida leyendo Supabase public.players.',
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
    return {
      rows: collected,
      complete: false,
      exactCount: expectedCount,
      reason: `Lectura incompleta de Supabase public.players: se obtuvieron ${collected.length} de ${expectedCount ?? 'desconocidos'} registros esperados.`,
    };
  }

  return {
    rows: collected,
    complete: true,
    exactCount: expectedCount,
    reason: null,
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
  readLocalTombstones: () => ({
    scoutingDeletedIds: getScoutingDeletedList(),
    teamDeletedByTeam: getAllTeamDeletedTombstonesFromStorage(),
  }),
};

let activeRecoveryDriver: ControlledRecoveryDriver = defaultControlledRecoveryDriver;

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

function normalizeTeamKey(raw?: string | null): string {
  return String(raw || '').trim().toUpperCase();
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

    const [
      firestoreSnapshot,
      firestoreTeamTombstones,
      firestoreAttrs,
      supabaseAudit,
      supabaseUserIds,
      indexedDbItems,
    ] = await Promise.all([
      activeRecoveryDriver.readFirestoreScoutingSnapshot(),
      readFsTeamTombstones(),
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

    if (!supabaseReadVerified) {
      warnings.unshift(
        `BLOQUEO DE SEGURIDAD SUPABASE / RLS: ${supabaseReadWarning} No se estimarán inserciones en Supabase ni se permitirá ejecutar la recuperación.`
      );
    }

    const localTombstones = activeRecoveryDriver.readLocalTombstones();
    const mergedTeamDeletedByTeam = new Map<string, DeletedPlayerTombstone[]>();
    localTombstones.teamDeletedByTeam.forEach((list, teamKey) => {
      mergedTeamDeletedByTeam.set(teamKey, normalizeDeletedPlayerTombstones(list));
    });
    firestoreTeamTombstones.forEach((list, teamKey) => {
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
            nombre: alignedRec.nombre,
            apellidos: alignedRec.apellidos,
            equipo_asignado: alignedRec.equipo_asignado,
            _updatedAtMs: 0,
          },
          mergedScoutingDeletedIds,
          mergedTeamDeletedByTeam
        );

      const tombstoneReason = isScoutingTombstoneByIdOrName
        ? 'Protegido por tombstone en scouting_deleted_players'
        : isDeletedInTeamOrScouting
          ? `Protegido por tombstone de baja en equipo (${normalizeTeamKey(alignedRec.equipo_asignado) || 'EQUIPO'})`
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
      },
    };
  } finally {
    setControlledRecoveryLock(false);
  }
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
