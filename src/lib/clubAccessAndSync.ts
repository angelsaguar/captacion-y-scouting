import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from './firebase';
import { supabase } from './supabase';
import { CLUB_TEAMS } from '@/types';
import {
  addDeletedMatchTombstone,
  addDeletedPlanTombstone,
  ensurePreSyncMatchSafetyBackup,
  fetchMatchPlansFromFirestore,
  fetchTeamMatchesFromFirestore,
  findMatchesNeedingCloudSync,
  findPlansNeedingCloudSync,
  getDeletedMatchIdsForTeam,
  getDeletedPlanIdsForTeam,
  mergeMatchPlanRecords,
  mergeMatchRecords,
  upsertMatchPlansToFirestore,
  upsertTeamMatchesToFirestore,
} from './firestoreMatches';
import {
  DeletedSessionTombstone,
  extractRecordCanonicalTeamId,
  findClubTeamRegistryItem,
  getStrictFullSessionDeduplicationKey,
  hasUserModifiedSessionContent,
  isSessionAllowedForActiveTeamView,
  isSessionDeletedByTombstones,
  reconcileSessionAttendanceRecords,
  reconcileSessionSubItemsById,
  registerOrPersistCustomTeam,
  resolveCanonicalTeamId,
  runTrainingSessionsIsolationAuditAndMigration,
} from './trainingIsolation';
import {
  buildCompetitionCalendarKey,
  clearCalendarMatchesFromMemoryCache,
  isCalendarKeyVerifiedInIndexedDb,
  persistCalendarMatchesToIndexedDb,
  setCalendarMatchesInMemoryCache,
} from './teamCompetitions';
import { isRffmIndexedDbAvailable } from './fileStorage';
import {
  ensureScoutingPlayersHydrated,
  getScoutingLocalPlayers,
} from './scoutingPlayersStore';

/**
 * Pure session merge & isolation filter for a target team:
 * - Blocks contaminated sessions from other teams via `isSessionAllowedForActiveTeamView`.
 * - Deduplicates strictly via `getStrictFullSessionDeduplicationKey(session, seenCounterInCurrentStore)`,
 *   NEVER falling back to `s.fecha`, NEVER merging two different sessions on the same date (even without ID),
 *   and NEVER duplicating the same session replicated across localStorage, Supabase, and Firestore.
 * - Filters out deleted sessions strictly by session identity (`isSessionDeletedByTombstones`), so deleting
 *   one session on a date NEVER deletes another session on the same date or in another team, and deleted
 *   sessions never reappear after PUSH/PULL.
 * - Reconciles attendance records by `playerId` via `reconcileSessionAttendanceRecords` so marked statuses
 *   ('Presente', 'Ausente', etc.) from either local or cloud are always preserved and never overwritten by
 *   unmarked ('Pendiente' / undefined) records.
 * - Preserves historical session IDs and all additional fields.
 */
export function mergeAndFilterTeamSessionsForTargetTeam(
  cloudItems: any[],
  localItems: any[],
  teamName: string,
  deletedList?: (DeletedSessionTombstone | { id?: string; fecha: string })[]
): any[] {
  const targetCanonicalTeamId = resolveCanonicalTeamId(teamName);
  let effectiveDeletedList: (DeletedSessionTombstone | { id?: string; fecha: string })[] =
    Array.isArray(deletedList) ? [...deletedList] : [];
  if (typeof localStorage !== 'undefined') {
    try {
      const rawDel = localStorage.getItem(`team_deleted_sessions_${teamName}`);
      if (rawDel) {
        const parsedDel = JSON.parse(rawDel);
        if (Array.isArray(parsedDel)) {
          effectiveDeletedList = [...effectiveDeletedList, ...parsedDel];
        }
      }
    } catch {}
  }

  const bySessionKey = new Map<string, any>();
  const cloudSeen = new Map<string, number>();
  const localSeen = new Map<string, number>();

  (Array.isArray(cloudItems) ? cloudItems : []).forEach((s: any) => {
    if (!s || !s.fecha || s.tipo === 'CalendarioMensual' || s.unverifiedOrigin) return;
    if (typeof s.descripcion === 'string' && s.descripcion.trim().startsWith('{')) return;
    const sTeamId = extractRecordCanonicalTeamId(s);
    if (sTeamId && sTeamId !== targetCanonicalTeamId) return;
    if (!isSessionAllowedForActiveTeamView(s, targetCanonicalTeamId)) return;
    if (!hasUserModifiedSessionContent(s)) return;
    const dedupInfo = getStrictFullSessionDeduplicationKey(s, cloudSeen);
    if (!isSessionDeletedByTombstones(s, effectiveDeletedList, targetCanonicalTeamId, dedupInfo)) {
      const { dedupKey, effectiveSessionId, hasExplicitValidId } = dedupInfo;
      const prevCloud = bySessionKey.get(dedupKey);
      const reconciledCloudRecords = prevCloud
        ? reconcileSessionAttendanceRecords(prevCloud.records || [], s.records || [])
        : Array.isArray(s.records)
          ? [...s.records]
          : [];
      bySessionKey.set(dedupKey, {
        ...(prevCloud || {}),
        ...s,
        id: hasExplicitValidId
          ? String(s.id).trim()
          : prevCloud?.id && !String(prevCloud.id).startsWith('unidentified_')
            ? prevCloud.id
            : effectiveSessionId,
        teamId: targetCanonicalTeamId,
        team: teamName,
        records: reconciledCloudRecords,
        observaciones: s.observaciones || prevCloud?.observaciones || '',
        tareas: reconcileSessionSubItemsById(prevCloud?.tareas, s.tareas),
        archivos: reconcileSessionSubItemsById(prevCloud?.archivos, s.archivos),
        videos: reconcileSessionSubItemsById(prevCloud?.videos, s.videos),
      });
    }
  });

  (Array.isArray(localItems) ? localItems : []).forEach((ls: any) => {
    if (!ls || !ls.fecha || ls.tipo === 'CalendarioMensual' || ls.unverifiedOrigin) return;
    if (typeof ls.descripcion === 'string' && ls.descripcion.trim().startsWith('{')) return;
    const lsTeamId = extractRecordCanonicalTeamId(ls);
    if (lsTeamId && lsTeamId !== targetCanonicalTeamId) return;
    if (!isSessionAllowedForActiveTeamView(ls, targetCanonicalTeamId)) return;
    const dedupInfo = getStrictFullSessionDeduplicationKey(ls, localSeen);
    if (!isSessionDeletedByTombstones(ls, effectiveDeletedList, targetCanonicalTeamId, dedupInfo)) {
      const { dedupKey, effectiveSessionId, hasExplicitValidId } = dedupInfo;
      const cloudExisting = bySessionKey.get(dedupKey);
      const reconciledRecords = reconcileSessionAttendanceRecords(
        Array.isArray(ls.records) ? ls.records : [],
        Array.isArray(cloudExisting?.records) ? cloudExisting.records : []
      );
      const resolvedId = hasExplicitValidId
        ? String(ls.id).trim()
        : cloudExisting?.id && !String(cloudExisting.id).startsWith('unidentified_')
          ? String(cloudExisting.id).trim()
          : effectiveSessionId;

      bySessionKey.set(dedupKey, {
        ...(cloudExisting || {}),
        ...ls,
        id: resolvedId,
        teamId: targetCanonicalTeamId,
        team: teamName,
        hora: ls.hora || cloudExisting?.hora || '19:30 h',
        descripcion: ls.descripcion || cloudExisting?.descripcion || 'Sesión de entrenamiento',
        records: reconciledRecords,
        observaciones: ls.observaciones || cloudExisting?.observaciones || '',
        tareas: reconcileSessionSubItemsById(ls.tareas, cloudExisting?.tareas),
        archivos: reconcileSessionSubItemsById(ls.archivos, cloudExisting?.archivos),
        videos: reconcileSessionSubItemsById(ls.videos, cloudExisting?.videos),
      });
    }
  });

  return Array.from(bySessionKey.values()).sort((a, b) => {
    const cmp = String(b.fecha).localeCompare(String(a.fecha));
    if (cmp !== 0) return cmp;
    return String(a.id || '').localeCompare(String(b.id || ''));
  });
}

export const ADMIN_EMAIL = 'angel.saguar@telefonica.net';
export const ALEJANDRO_EMAIL = 'asaguar04@gmail.com';
export const ALEJANDRO_ACCESS_DOC_ID = 'alejandro_scout';

export type ClubModuleId =
  | 'scouting'
  | 'campograma'
  | 'needs'
  | 'gestion-equipo'
  | 'estadisticas-rivales';

export interface ClubModuleDefinition {
  id: ClubModuleId;
  label: string;
  description: string;
  routes: string[];
}

export const CLUB_MODULES: ClubModuleDefinition[] = [
  {
    id: 'scouting',
    label: 'Captación y Scouting',
    description: 'Consulta y registro de informes de scouting, base de datos de jugadores, comparador y analítica.',
    routes: ['/scouting', '/players', '/comparison', '/analytics'],
  },
  {
    id: 'campograma',
    label: 'Campograma y Líneas por Categoría',
    description: 'Visualización y organización táctica de plantillas por temporada y categoría.',
    routes: ['/campograma'],
  },
  {
    id: 'needs',
    label: 'Necesidades de Plantilla',
    description: 'Consulta y seguimiento de posiciones prioritarias a reforzar en el club.',
    routes: ['/needs'],
  },
  {
    id: 'gestion-equipo',
    label: 'Gestión de Equipos (Partidos, Plantillas, Asistencia, Planes)',
    description: 'Acceso a plantillas de equipos, sesiones de asistencia, partidos, estadísticas en vivo y planes de partido.',
    routes: ['/gestion-equipo', '/coaches'],
  },
  {
    id: 'estadisticas-rivales',
    label: 'Competiciones, Actas RFFM y Estadísticas Rivales',
    description: 'Consulta de clasificaciones oficiales RFFM, actas arbitrales y análisis de equipos rivales.',
    routes: ['/estadisticas-rivales'],
  },
];

export interface ScoutAccessConfig {
  email: string;
  uid: string;
  uidLocked: boolean;
  nombre: string;
  role: 'scout';
  active: boolean;
  allowedModules: ClubModuleId[];
  updatedBy: string;
  updatedAt?: any;
}

export const DEFAULT_ALEJANDRO_ACCESS: ScoutAccessConfig = {
  email: ALEJANDRO_EMAIL,
  uid: '',
  uidLocked: false,
  nombre: 'Alejandro Saguar',
  role: 'scout',
  active: true,
  allowedModules: [], // Deny by default: all modules disabled until explicitly enabled by Admin
  updatedBy: ADMIN_EMAIL,
};

export function isStrictAdminEmail(email?: string | null): boolean {
  return (email || '').trim().toLowerCase() === ADMIN_EMAIL;
}

export function isStrictAlejandroEmail(email?: string | null): boolean {
  return (email || '').trim().toLowerCase() === ALEJANDRO_EMAIL;
}

export function isAuthorizedClubEmail(email?: string | null): boolean {
  return isStrictAdminEmail(email) || isStrictAlejandroEmail(email);
}

export type ClubSyncScope =
  | 'scouting'
  | 'needs'
  | 'coaches'
  | 'rosters'
  | 'sessions'
  | 'matches'
  | 'plans'
  | 'competitions';

export interface ClubSyncOptions {
  direction?: 'push' | 'pull' | 'bidirectional';
  scopes?: ClubSyncScope[];
  teams?: string[];
}

export interface ClubSyncUserLike {
  uid: string;
  email?: string | null;
  emailVerified: boolean;
  getIdToken?: () => Promise<string>;
}

export interface ClubSyncDriver {
  getCurrentUser: () => ClubSyncUserLike | null;
  fetchClubSyncDocs: () => Promise<Array<{ id: string; data: Record<string, any> }>>;
  writeClubSyncDoc: (docId: string, record: Record<string, any>) => Promise<void>;
  getAlejandroAccessConfig: () => Promise<ScoutAccessConfig>;
  fetchTeamMatchesFromFirestore: (team: string) => Promise<any[]>;
  upsertTeamMatchesToFirestore: (matches: any[], team: string) => Promise<void>;
  fetchMatchPlansFromFirestore: (team: string) => Promise<any[]>;
  upsertMatchPlansToFirestore: (plans: any[], team: string) => Promise<void>;
  fetchSupabaseTable: (
    table: 'players' | 'player_attributes' | 'team_matches' | 'match_plans'
  ) => Promise<any[]>;
}

const defaultClubSyncDriver: ClubSyncDriver = {
  getCurrentUser: () => auth.currentUser,
  fetchClubSyncDocs: async () => {
    const snap = await getDocs(collection(db, 'club_sync'));
    return snap.docs.map((d) => ({ id: d.id, data: d.data() as Record<string, any> }));
  },
  writeClubSyncDoc: async (docId, record) => {
    await setDoc(doc(db, 'club_sync', docId), record);
  },
  getAlejandroAccessConfig: () => getAlejandroAccessConfig(),
  fetchTeamMatchesFromFirestore: (team) => fetchTeamMatchesFromFirestore(team),
  upsertTeamMatchesToFirestore: (matches, team) => upsertTeamMatchesToFirestore(matches, team),
  fetchMatchPlansFromFirestore: (team) => fetchMatchPlansFromFirestore(team),
  upsertMatchPlansToFirestore: (plans, team) => upsertMatchPlansToFirestore(plans, team),
  fetchSupabaseTable: async (table) => {
    const { data } = await supabase.from(table).select('*');
    return Array.isArray(data) ? data : [];
  },
};

let activeClubSyncDriver: ClubSyncDriver = defaultClubSyncDriver;

export function setClubSyncDriverForTests(overrides?: Partial<ClubSyncDriver> | null): void {
  activeClubSyncDriver = overrides
    ? { ...defaultClubSyncDriver, ...overrides }
    : defaultClubSyncDriver;
}

/**
 * Returns HTTP headers with the current user's Firebase ID Token for authenticated /api/* calls.
 */
export async function getAuthBearerHeaders(extraHeaders: Record<string, string> = {}): Promise<Record<string, string>> {
  const headers: Record<string, string> = { ...extraHeaders };
  try {
    const currentUser = activeClubSyncDriver.getCurrentUser();
    if (currentUser && typeof currentUser.getIdToken === 'function') {
      const token = await currentUser.getIdToken();
      if (token) {
        headers['Authorization'] = `Bearer ${token}`;
      }
    }
  } catch (err) {
    console.warn('Could not retrieve Firebase ID token for API request:', err);
  }
  return headers;
}

/**
 * Reads Alejandro's access configuration from the persistent /club_access/alejandro_scout document.
 */
export async function getAlejandroAccessConfig(): Promise<ScoutAccessConfig> {
  const path = `club_access/${ALEJANDRO_ACCESS_DOC_ID}`;
  try {
    const snap = await getDoc(doc(db, 'club_access', ALEJANDRO_ACCESS_DOC_ID));
    if (!snap.exists()) {
      return { ...DEFAULT_ALEJANDRO_ACCESS };
    }
    const data = snap.data() as Record<string, any>;
    const validMods = new Set<string>(CLUB_MODULES.map((m) => m.id));
    const allowedModules = Array.isArray(data.allowedModules)
      ? (data.allowedModules.filter((m: any) => validMods.has(String(m))) as ClubModuleId[])
      : [];

    return {
      email: ALEJANDRO_EMAIL,
      uid: typeof data.uid === 'string' ? data.uid : '',
      uidLocked: Boolean(data.uidLocked),
      nombre: typeof data.nombre === 'string' && data.nombre ? data.nombre : 'Alejandro Saguar',
      role: 'scout',
      active: data.active !== false,
      allowedModules,
      updatedBy: typeof data.updatedBy === 'string' ? data.updatedBy : ADMIN_EMAIL,
      updatedAt: data.updatedAt,
    };
  } catch (err) {
    console.warn('Could not read /club_access/alejandro_scout:', err);
    return { ...DEFAULT_ALEJANDRO_ACCESS };
  }
}

/**
 * Called when the Administrator logs in to ensure the Firestore access document exists
 * with allowedModules: [] by default. Server authorization reads this document directly.
 */
export async function ensureAlejandroAccessInitializedByAdmin(): Promise<ScoutAccessConfig> {
  const currentUser = auth.currentUser;
  if (!currentUser || !currentUser.emailVerified || !isStrictAdminEmail(currentUser.email)) {
    return getAlejandroAccessConfig();
  }

  const docRef = doc(db, 'club_access', ALEJANDRO_ACCESS_DOC_ID);
  try {
    const snap = await getDoc(docRef);
    let cfg: ScoutAccessConfig;
    if (!snap.exists()) {
      const initialPayload = {
        email: ALEJANDRO_EMAIL,
        uid: '',
        uidLocked: false,
        nombre: 'Alejandro Saguar',
        role: 'scout' as const,
        active: true,
        allowedModules: [] as ClubModuleId[],
        updatedBy: ADMIN_EMAIL,
        updatedAt: serverTimestamp(),
      };
      await setDoc(docRef, initialPayload);
      cfg = { ...DEFAULT_ALEJANDRO_ACCESS };
    } else {
      cfg = await getAlejandroAccessConfig();
    }

    return cfg;
  } catch (err) {
    console.warn('Error ensuring /club_access/alejandro_scout initialization:', err);
    return { ...DEFAULT_ALEJANDRO_ACCESS };
  }
}

/**
 * Binds and verifies Alejandro's Firebase Auth UID in Firestore upon Google sign-in.
 * - Requires email_verified === true and email === 'asaguar04@gmail.com'.
 * - If /club_access/alejandro_scout has uid === '' and uidLocked === false, atomically seals
 *   his real Firebase UID (without enabling any modules).
 * - If uidLocked === true, strictly verifies that his current UID matches the sealed UID.
 */
export async function bindAndVerifyAlejandroUid(fbUser: {
  uid: string;
  email: string | null;
  emailVerified: boolean;
}): Promise<ScoutAccessConfig> {
  const cleanEmail = (fbUser.email || '').trim().toLowerCase();
  if (!fbUser.emailVerified || cleanEmail !== ALEJANDRO_EMAIL || !fbUser.uid) {
    throw new Error('Acceso denegado: Cuenta no autorizada o correo Google no verificado.');
  }

  const docRef = doc(db, 'club_access', ALEJANDRO_ACCESS_DOC_ID);
  const snap = await getDoc(docRef);

  if (!snap.exists()) {
    throw new Error(
      'Tu perfil de observador (asaguar04@gmail.com) aún no ha sido inicializado por el administrador en Firestore. Pide al administrador que acceda a su panel para activarlo.'
    );
  }

  const data = snap.data() as Record<string, any>;
  if (data.active === false) {
    throw new Error('El acceso para asaguar04@gmail.com se encuentra temporalmente desactivado por el administrador.');
  }

  const existingUid = typeof data.uid === 'string' ? data.uid.trim() : '';
  const isLocked = Boolean(data.uidLocked);

  if (!existingUid && !isLocked) {
    // Perform the one-time atomic UID seal allowed by firestore.rules
    await updateDoc(docRef, {
      uid: fbUser.uid,
      uidLocked: true,
      updatedBy: ALEJANDRO_EMAIL,
      updatedAt: serverTimestamp(),
    });
  } else if (existingUid !== fbUser.uid) {
    throw new Error(
      'Alerta de seguridad: El UID de Firebase Authentication no coincide con el UID sellado para asaguar04@gmail.com.'
    );
  }

  return await getAlejandroAccessConfig();
}

/**
 * Administrator-only function to update Alejandro's active status, module permissions, or reset UID binding.
 */
export async function updateAlejandroAccessByAdmin(updates: {
  active?: boolean;
  allowedModules?: ClubModuleId[];
  resetUidBinding?: boolean;
  manualUid?: string;
}): Promise<ScoutAccessConfig> {
  const currentUser = auth.currentUser;
  if (!currentUser || !currentUser.emailVerified || !isStrictAdminEmail(currentUser.email)) {
    throw new Error('Operación restringida exclusivamente al administrador principal (angel.saguar@telefonica.net).');
  }

  const path = `club_access/${ALEJANDRO_ACCESS_DOC_ID}`;
  const docRef = doc(db, 'club_access', ALEJANDRO_ACCESS_DOC_ID);
  try {
    const current = await getAlejandroAccessConfig();
    const validMods = new Set<string>(CLUB_MODULES.map((m) => m.id));
    const nextModules =
      updates.allowedModules !== undefined
        ? updates.allowedModules.filter((m) => validMods.has(m)).slice(0, 10)
        : current.allowedModules;

    let nextUid = current.uid;
    let nextUidLocked = current.uidLocked;

    if (updates.resetUidBinding) {
      nextUid = '';
      nextUidLocked = false;
    } else if (typeof updates.manualUid === 'string' && updates.manualUid.trim()) {
      nextUid = updates.manualUid.trim().slice(0, 128);
      nextUidLocked = true;
    }

    const nextActive = updates.active !== undefined ? Boolean(updates.active) : current.active;

    const snap = await getDoc(docRef);
    const payload = {
      email: ALEJANDRO_EMAIL,
      uid: nextUid,
      uidLocked: nextUidLocked,
      nombre: 'Alejandro Saguar',
      role: 'scout' as const,
      active: nextActive,
      allowedModules: nextModules,
      updatedBy: ADMIN_EMAIL,
      updatedAt: serverTimestamp(),
    };

    if (!snap.exists()) {
      await setDoc(docRef, payload);
    } else {
      await updateDoc(docRef, payload);
    }

    const updatedCfg = await getAlejandroAccessConfig();
    return updatedCfg;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

/**
 * Subscribe in real time to Alejandro's access config so module changes made by Admin on Mac
 * immediately reflect on Alejandro's iPad without requiring a page reload.
 */
export function subscribeToAlejandroAccessConfig(
  onUpdate: (config: ScoutAccessConfig) => void
): () => void {
  if (!auth.currentUser || !auth.currentUser.emailVerified) {
    return () => {};
  }
  const docRef = doc(db, 'club_access', ALEJANDRO_ACCESS_DOC_ID);
  return onSnapshot(
    docRef,
    async () => {
      const latest = await getAlejandroAccessConfig();
      onUpdate(latest);
    },
    (err) => {
      console.warn('Subscription to /club_access/alejandro_scout closed or denied:', err.message);
    }
  );
}

/**
 * Checks if a route pathname is permitted for the given user role and allowedModules.
 */
export function isRouteAllowedForUser(
  pathname: string,
  role?: 'admin' | 'scout',
  allowedModules: ClubModuleId[] = []
): boolean {
  if (role === 'admin') return true;
  if (role !== 'scout') return false;

  // Root home and profile are always accessible to authenticated Alejandro so he can see enabled modules
  if (pathname === '/' || pathname === '/profile') return true;

  // Admin and Observer management routes are strictly forbidden for scout
  if (pathname.startsWith('/admin') || pathname.startsWith('/observers')) {
    return false;
  }

  for (const mod of CLUB_MODULES) {
    if (mod.routes.some((r) => pathname === r || pathname.startsWith(`${r}/`))) {
      return allowedModules.includes(mod.id);
    }
  }

  return false;
}

const CLUB_SYNC_HASH_STORAGE_KEY = 'afe_club_sync_hashes_v1';
const VOLATILE_SYNC_KEYS = new Set(['syncedAtMs', 'updatedAt', 'updated_at']);

const syncedClubDocHashCache = new Map<string, string>();
let lastHashStorageRef: unknown = undefined;
let inFlightFullSyncPromise: Promise<{ pushed: number; pulled: number }> | null = null;
let inFlightFullSyncDirection: 'pull' | 'bidirectional' | null = null;
let syncSerialQueue: Promise<void> = Promise.resolve();

function ensureHashCacheSyncedWithStorage(): void {
  const currentStorage = typeof localStorage !== 'undefined' ? localStorage : null;
  if (lastHashStorageRef !== currentStorage) {
    syncedClubDocHashCache.clear();
    lastHashStorageRef = currentStorage;
    if (currentStorage) {
      try {
        const raw = currentStorage.getItem(CLUB_SYNC_HASH_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') {
            for (const [k, v] of Object.entries(parsed)) {
              if (typeof v === 'string' && v) {
                syncedClubDocHashCache.set(k, v);
              }
            }
          }
        }
      } catch {
        // Ignore malformed local hash cache
      }
    }
  }
}

function persistHashCacheToStorage(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const obj: Record<string, string> = {};
    syncedClubDocHashCache.forEach((v, k) => {
      obj[k] = v;
    });
    localStorage.setItem(CLUB_SYNC_HASH_STORAGE_KEY, JSON.stringify(obj));
  } catch {
    // Ignore storage quota errors for metadata cache
  }
}

export function clearClubSyncHashCache(): void {
  syncedClubDocHashCache.clear();
  lastHashStorageRef = typeof localStorage !== 'undefined' ? localStorage : null;
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem(CLUB_SYNC_HASH_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
  }
}

export function resetClubSyncRuntimeStateForTests(): void {
  activeClubSyncDriver = defaultClubSyncDriver;
  inFlightFullSyncPromise = null;
  inFlightFullSyncDirection = null;
  syncSerialQueue = Promise.resolve();
  clearClubSyncHashCache();
}

function canonicalizeSyncValue(value: unknown, keyName?: string): unknown {
  if (keyName === 'lastSync') {
    return value ? '__synced__' : '';
  }
  if (value === undefined) return undefined;
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeSyncValue(item));
  }
  const obj = value as Record<string, unknown>;
  const sortedKeys = Object.keys(obj).sort();
  const out: Record<string, unknown> = {};
  for (const k of sortedKeys) {
    if (VOLATILE_SYNC_KEYS.has(k)) continue;
    const v = obj[k];
    if (v === undefined) continue;
    const canonicalChild = canonicalizeSyncValue(v, k);
    if (canonicalChild !== undefined) {
      out[k] = canonicalChild;
    }
  }
  return out;
}

export function computeSyncContentHash(items: unknown): string {
  const canonical = canonicalizeSyncValue(items);
  const json = JSON.stringify(canonical) ?? 'undefined';
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < json.length; i++) {
    const c = json.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${json.length}_${(h1 >>> 0).toString(16)}_${(h2 >>> 0).toString(16)}`;
}

function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (value !== null && typeof value === 'object') {
    const result: Record<string, any> = {};
    for (const [k, v] of Object.entries(value as Record<string, any>)) {
      if (v !== undefined) {
        result[k] = stripUndefinedDeep(v);
      }
    }
    return result as T;
  }
  return value;
}

function sanitizeDocId(raw: string): string {
  return raw
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 120);
}

export async function upsertClubSyncDoc(params: {
  id: string;
  module: ClubModuleId;
  category: string;
  team: string;
  items: any;
}): Promise<boolean> {
  const currentUser = activeClubSyncDriver.getCurrentUser();
  if (!currentUser || !currentUser.emailVerified) return false;
  const docId = sanitizeDocId(params.id);

  const safeItems = stripUndefinedDeep(params.items);
  ensureHashCacheSyncedWithStorage();
  const nextHash = computeSyncContentHash(safeItems);
  if (syncedClubDocHashCache.get(docId) === nextHash) {
    return false;
  }

  const safePayload = {
    items: safeItems,
    syncedAtMs: Date.now(),
  };

  // Guard against exceeding Firestore 1 MiB document size limit
  const serializedSize = JSON.stringify(safePayload).length;
  if (serializedSize > 900_000) {
    console.warn(`Skipping /club_sync/${docId} upload because payload size (${serializedSize} bytes) approaches 1MB limit.`);
    return false;
  }

  const record = {
    id: docId,
    module: params.module,
    category: params.category.slice(0, 80),
    team: params.team.slice(0, 80),
    payload: safePayload,
    updatedBy: (currentUser.email || '').toLowerCase().slice(0, 254),
    updatedAt: serverTimestamp(),
  };

  await activeClubSyncDriver.writeClubSyncDoc(docId, record);
  syncedClubDocHashCache.set(docId, nextHash);
  persistHashCacheToStorage();
  return true;
}

async function runSyncAllClubDataInternal(
  options?: ClubSyncOptions
): Promise<{ pushed: number; pulled: number }> {
  const currentUser = activeClubSyncDriver.getCurrentUser();
  if (!currentUser || !currentUser.emailVerified) {
    return { pushed: 0, pulled: 0 };
  }

  const isAdmin = isStrictAdminEmail(currentUser.email);
  let allowedModules: ClubModuleId[] = [];
  if (isAdmin) {
    allowedModules = CLUB_MODULES.map((m) => m.id);
  } else if (isStrictAlejandroEmail(currentUser.email)) {
    const cfg = await activeClubSyncDriver.getAlejandroAccessConfig();
    if (!cfg.active || cfg.uid !== currentUser.uid) {
      return { pushed: 0, pulled: 0 };
    }
    allowedModules = cfg.allowedModules;
  } else {
    return { pushed: 0, pulled: 0 };
  }

  const direction = options?.direction || 'bidirectional';
  const scopesSet = options?.scopes && options.scopes.length > 0 ? new Set<ClubSyncScope>(options.scopes) : null;
  const hasScope = (s: ClubSyncScope): boolean => !scopesSet || scopesSet.has(s);
  const teamFilterSet =
    options?.teams && options.teams.length > 0
      ? new Set(options.teams.map((t) => String(t || '').trim()).filter(Boolean))
      : null;

  let pushed = 0;
  let pulled = 0;

  // Guarantee non-destructive pre-sync backups before any cross-device merge
  ensurePreSyncMatchSafetyBackup();
  runTrainingSessionsIsolationAuditAndMigration();
  ensureHashCacheSyncedWithStorage();

  // 1. PULL from Firestore /club_sync for permitted modules
  if (direction === 'pull' || direction === 'bidirectional') {
    try {
      const cloudDocs = await activeClubSyncDriver.fetchClubSyncDocs();
      const seenDocIds = new Set<string>();

      for (const docSnap of cloudDocs) {
        const data = docSnap.data;
        const mod = data.module as ClubModuleId;
        if (!isAdmin && !allowedModules.includes(mod)) continue;

        const items = data.payload?.items;
        if (items === undefined) continue;

        const cleanDocId = sanitizeDocId(docSnap.id || data.id || '');
        if (cleanDocId) {
          seenDocIds.add(cleanDocId);
          syncedClubDocHashCache.set(cleanDocId, computeSyncContentHash(items));
        }

        if (data.category === 'scouting_players' && Array.isArray(items) && hasScope('scouting')) {
          const existingRaw = localStorage.getItem('ud_lapoveda_table_players');
          const existing: any[] = existingRaw ? JSON.parse(existingRaw) : [];
          await ensureScoutingPlayersHydrated().catch(() => []);
          const localScouting: any[] = getScoutingLocalPlayers();
          const byId = new Map<string, any>();
          items.forEach((p: any) => {
            if (p && p.id) byId.set(String(p.id), p);
          });
          existing.forEach((p: any) => {
            if (p && p.id) {
              const cloudP = byId.get(String(p.id));
              byId.set(String(p.id), {
                ...(cloudP || {}),
                ...p,
                attributes:
                  Array.isArray(p.attributes) && p.attributes.length > 0
                    ? p.attributes
                    : cloudP?.attributes,
              });
            }
          });
          localScouting.forEach((lp: any) => {
            if (lp && lp.id) {
              const prevP = byId.get(String(lp.id));
              byId.set(String(lp.id), {
                ...(prevP || {}),
                ...lp,
                attributes:
                  Array.isArray(lp.attributes) && lp.attributes.length > 0
                    ? lp.attributes
                    : prevP?.attributes,
              });
            }
          });
          const mergedPlayers = Array.from(byId.values());
          if (mergedPlayers.length > 0) {
            localStorage.setItem('ud_lapoveda_table_players', JSON.stringify(mergedPlayers));
            pulled++;
          }
        } else if (data.category === 'scouting_attributes' && Array.isArray(items) && hasScope('scouting')) {
          const existingRaw = localStorage.getItem('ud_lapoveda_table_player_attributes');
          const existing: any[] = existingRaw ? JSON.parse(existingRaw) : [];
          const attrByKey = new Map<string, any>();
          items.forEach((row: any) => {
            if (row && row.player_id && row.atributo) {
              attrByKey.set(`${row.player_id}::${row.atributo}`, row);
            }
          });
          existing.forEach((localRow: any) => {
            if (localRow && localRow.player_id && localRow.atributo) {
              const key = `${localRow.player_id}::${localRow.atributo}`;
              const cloudRow = attrByKey.get(key);
              if (!cloudRow) {
                attrByKey.set(key, localRow);
              } else {
                const localVal = Number(localRow.valor) || 0;
                const cloudVal = Number(cloudRow.valor) || 0;
                const localTs = localRow.updated_at ? Date.parse(localRow.updated_at) : 0;
                const cloudTs = cloudRow.updated_at ? Date.parse(cloudRow.updated_at) : 0;
                if (localTs >= cloudTs || (localVal > 0 && cloudVal === 0)) {
                  attrByKey.set(key, localRow);
                }
              }
            }
          });
          const mergedAttrs = Array.from(attrByKey.values());
          if (mergedAttrs.length > 0) {
            localStorage.setItem('ud_lapoveda_table_player_attributes', JSON.stringify(mergedAttrs));
            pulled++;
          }
        } else if (data.category === 'club_needs' && Array.isArray(items) && hasScope('needs')) {
          localStorage.setItem('ud_lapoveda_needs_backup', JSON.stringify(items));
          localStorage.setItem('ud_lapoveda_table_needs', JSON.stringify(items));
          pulled++;
        } else if (data.category === 'club_coaches' && Array.isArray(items) && hasScope('coaches')) {
          localStorage.setItem('ud_lapoveda_coaches_backup', JSON.stringify(items));
          localStorage.setItem('ud_lapoveda_table_coaches', JSON.stringify(items));
          pulled++;
        } else if (
          data.category === 'team_roster' &&
          data.team &&
          Array.isArray(items) &&
          hasScope('rosters') &&
          (!teamFilterSet || teamFilterSet.has(data.team))
        ) {
          const key = `team_roster_${data.team}`;
          const localRaw = localStorage.getItem(key);
          const localArr: any[] = localRaw ? JSON.parse(localRaw) : [];
          const byId = new Map<string, any>();
          items.forEach((p: any) => {
            if (p && p.id) byId.set(String(p.id), p);
          });
          localArr.forEach((lp: any) => {
            if (lp && lp.id) {
              const cloudP = byId.get(String(lp.id));
              byId.set(String(lp.id), {
                ...(cloudP || {}),
                ...lp,
                foto_url: lp.foto_url || cloudP?.foto_url,
              });
            }
          });
          const mergedRoster = Array.from(byId.values());
          if (mergedRoster.length > 0) {
            localStorage.setItem(key, JSON.stringify(mergedRoster));
            pulled++;
          }
        } else if (
          data.category === 'team_sessions_deleted' &&
          data.team &&
          Array.isArray(items) &&
          hasScope('sessions') &&
          (!teamFilterSet || teamFilterSet.has(data.team))
        ) {
          const delKey = `team_deleted_sessions_${data.team}`;
          const localDelRaw = localStorage.getItem(delKey);
          const localDelList: DeletedSessionTombstone[] = localDelRaw
            ? JSON.parse(localDelRaw)
            : [];
          const mergedTombstones = [...localDelList];
          items.forEach((cloudTomb: any) => {
            if (!cloudTomb || typeof cloudTomb !== 'object') return;
            const exists = mergedTombstones.some(
              (lt) =>
                (lt.dedupKey && cloudTomb.dedupKey && lt.dedupKey === cloudTomb.dedupKey) ||
                (lt.id && cloudTomb.id && lt.id === cloudTomb.id)
            );
            if (!exists) {
              mergedTombstones.push(cloudTomb);
            }
          });
          localStorage.setItem(delKey, JSON.stringify(mergedTombstones));
          pulled++;
        } else if (
          data.category === 'team_sessions' &&
          data.team &&
          Array.isArray(items) &&
          hasScope('sessions') &&
          (!teamFilterSet || teamFilterSet.has(data.team))
        ) {
          if (!findClubTeamRegistryItem(data.team)) {
            registerOrPersistCustomTeam(data.team);
          }
          const key = `team_sessions_${data.team}`;
          const localRaw = localStorage.getItem(key);
          const localArr: any[] = localRaw ? JSON.parse(localRaw) : [];
          const deletedRaw = localStorage.getItem(`team_deleted_sessions_${data.team}`);
          const deletedList: DeletedSessionTombstone[] = deletedRaw
            ? JSON.parse(deletedRaw)
            : [];
          const mergedSessions = mergeAndFilterTeamSessionsForTargetTeam(
            items,
            localArr,
            data.team,
            deletedList
          );
          if (
            (mergedSessions.length > 0 || localRaw !== null) &&
            JSON.stringify(mergedSessions) !== JSON.stringify(localArr)
          ) {
            localStorage.setItem(key, JSON.stringify(mergedSessions));
            pulled++;
          }
        } else if (
          data.category === 'team_matches_deleted' &&
          data.team &&
          Array.isArray(items) &&
          hasScope('matches') &&
          (!teamFilterSet || teamFilterSet.has(data.team))
        ) {
          for (const delId of items) {
            if (delId) addDeletedMatchTombstone(data.team, String(delId));
          }
          pulled++;
        } else if (
          data.category === 'team_plans_deleted' &&
          data.team &&
          Array.isArray(items) &&
          hasScope('plans') &&
          (!teamFilterSet || teamFilterSet.has(data.team))
        ) {
          for (const delId of items) {
            if (delId) addDeletedPlanTombstone(data.team, String(delId));
          }
          pulled++;
        } else if (
          data.category === 'team_matches' &&
          data.team &&
          Array.isArray(items) &&
          hasScope('matches') &&
          (!teamFilterSet || teamFilterSet.has(data.team))
        ) {
          const key = `team_matches_${data.team}`;
          const localRaw = localStorage.getItem(key);
          const localArr = localRaw ? JSON.parse(localRaw) : [];
          const deletedIds = getDeletedMatchIdsForTeam(data.team);
          const merged = mergeMatchRecords(
            items,
            Array.isArray(localArr) ? localArr : [],
            deletedIds
          );
          if (merged.length > 0) {
            localStorage.setItem(key, JSON.stringify(merged));
            pulled++;
          }
        } else if (
          data.category === 'team_gameplans' &&
          data.team &&
          Array.isArray(items) &&
          hasScope('plans') &&
          (!teamFilterSet || teamFilterSet.has(data.team))
        ) {
          const key = `team_gameplans_${data.team}`;
          const localRaw = localStorage.getItem(key);
          const localArr = localRaw ? JSON.parse(localRaw) : [];
          const deletedPlanIds = getDeletedPlanIdsForTeam(data.team);
          const merged = mergeMatchPlanRecords(
            items,
            Array.isArray(localArr) ? localArr : [],
            deletedPlanIds
          );
          if (merged.length > 0) {
            localStorage.setItem(key, JSON.stringify(merged));
            pulled++;
          }
        } else if (
          data.category === 'competitions_config' &&
          items &&
          typeof items === 'object' &&
          hasScope('competitions')
        ) {
          const key = 'club_teams_competition_configs_v2';
          const localRaw = localStorage.getItem(key);
          const localMap: Record<string, any> = localRaw ? JSON.parse(localRaw) : {};
          const { mergedMap, changed } = mergeCompetitionConfigsMap(items as Record<string, any>, localMap, !localRaw);

          if (changed) {
            const storageMap: Record<string, any> = {};
            const activeCalKeys = new Set<string>();
            Object.values(mergedMap).forEach((cfg: any) => {
              const k = buildCompetitionCalendarKey(cfg);
              if (k) activeCalKeys.add(k);
            });

            Object.entries(mergedMap).forEach(([teamKey, cfg]: [string, any]) => {
              const prevLocal = localMap?.[teamKey];
              if (prevLocal && !isSameCompetitionScope(prevLocal, cfg)) {
                const prevCalKey = buildCompetitionCalendarKey(prevLocal);
                if (prevCalKey && !activeCalKeys.has(prevCalKey)) {
                  clearCalendarMatchesFromMemoryCache(prevLocal);
                }
              }

              if (Array.isArray(cfg?.matches) && cfg.matches.length > 0) {
                setCalendarMatchesInMemoryCache(cfg, cfg.matches);
                if (isRffmIndexedDbAvailable()) {
                  void persistCalendarMatchesToIndexedDb(cfg, cfg.matches).catch(() => {});
                }
              }

              const calKey = buildCompetitionCalendarKey(cfg);
              const stripMatchesForStorage =
                isRffmIndexedDbAvailable() && Boolean(calKey && isCalendarKeyVerifiedInIndexedDb(calKey));
              storageMap[teamKey] = sanitizeCompConfigEntry(cfg, {
                stripMatches: stripMatchesForStorage,
              });
            });

            localStorage.setItem(key, JSON.stringify(storageMap));
            if (typeof window !== 'undefined') {
              window.dispatchEvent(new CustomEvent('club_competition_config_updated', { detail: { all: true } }));
            }
            pulled++;
          }
        }
      }

      // Drop stale hash entries for docs no longer present in Firestore
      Array.from(syncedClubDocHashCache.keys()).forEach((cachedId) => {
        if (!seenDocIds.has(cachedId)) {
          syncedClubDocHashCache.delete(cachedId);
        }
      });
      persistHashCacheToStorage();
    } catch (err) {
      console.warn('Pull from /club_sync skipped or partial:', err);
    }
  }

  // 2. PUSH & BIDIRECTIONAL RECONCILIATION with Firestore (/club_sync, /team_matches, /match_plans)
  if (direction === 'push' || direction === 'pull' || direction === 'bidirectional') {
    try {
      if (
        (direction === 'push' || direction === 'bidirectional') &&
        allowedModules.includes('scouting') &&
        hasScope('scouting')
      ) {
        const playersData = await activeClubSyncDriver.fetchSupabaseTable('players');
        const localTablePlayersRaw = localStorage.getItem('ud_lapoveda_table_players');
        const localTablePlayers: any[] = localTablePlayersRaw ? JSON.parse(localTablePlayersRaw) : [];
        await ensureScoutingPlayersHydrated().catch(() => []);
        const localScoutingPlayers: any[] = getScoutingLocalPlayers();

        const playersById = new Map<string, any>();
        (Array.isArray(playersData) ? playersData : []).forEach((p: any) => {
          if (p && p.id) playersById.set(String(p.id), p);
        });
        localTablePlayers.forEach((p: any) => {
          if (p && p.id) playersById.set(String(p.id), { ...(playersById.get(String(p.id)) || {}), ...p });
        });
        localScoutingPlayers.forEach((p: any) => {
          if (p && p.id) playersById.set(String(p.id), { ...(playersById.get(String(p.id)) || {}), ...p });
        });

        const combinedPlayers = Array.from(playersById.values());
        if (combinedPlayers.length > 0) {
          // Strip base64 photos from cloud sync payload to stay well below 1MB Firestore limit
          const lightPlayers = combinedPlayers.map((p: any) => {
            const { foto_url, ...rest } = p;
            return typeof foto_url === 'string' && !foto_url.startsWith('data:')
              ? { ...rest, foto_url }
              : rest;
          });
          if (
            await upsertClubSyncDoc({
              id: 'scouting_players_master',
              module: 'scouting',
              category: 'scouting_players',
              team: 'ALL',
              items: lightPlayers,
            })
          ) {
            pushed++;
          }
        }

        const attrData = await activeClubSyncDriver.fetchSupabaseTable('player_attributes');
        const localAttrsRaw = localStorage.getItem('ud_lapoveda_table_player_attributes');
        const localAttrs: any[] = localAttrsRaw ? JSON.parse(localAttrsRaw) : [];
        const attrMap = new Map<string, any>();
        (Array.isArray(attrData) ? attrData : []).forEach((row: any) => {
          if (row && row.player_id && row.atributo) {
            attrMap.set(`${row.player_id}::${row.atributo}`, row);
          }
        });
        localAttrs.forEach((row: any) => {
          if (row && row.player_id && row.atributo) {
            attrMap.set(`${row.player_id}::${row.atributo}`, row);
          }
        });
        const combinedAttrs = Array.from(attrMap.values());
        if (combinedAttrs.length > 0) {
          if (
            await upsertClubSyncDoc({
              id: 'scouting_attributes_master',
              module: 'scouting',
              category: 'scouting_attributes',
              team: 'ALL',
              items: combinedAttrs,
            })
          ) {
            pushed++;
          }
        }
      }

      if (
        (direction === 'push' || direction === 'bidirectional') &&
        allowedModules.includes('needs') &&
        hasScope('needs')
      ) {
        const needsRaw = localStorage.getItem('ud_lapoveda_needs_backup');
        if (needsRaw) {
          if (
            await upsertClubSyncDoc({
              id: 'club_needs_master',
              module: 'needs',
              category: 'club_needs',
              team: 'ALL',
              items: JSON.parse(needsRaw),
            })
          ) {
            pushed++;
          }
        }
      }

      const needsTeamLoop =
        hasScope('rosters') || hasScope('sessions') || hasScope('matches') || hasScope('plans');

      if (allowedModules.includes('gestion-equipo') && (hasScope('coaches') || needsTeamLoop)) {
        if ((direction === 'push' || direction === 'bidirectional') && hasScope('coaches')) {
          const coachesRaw = localStorage.getItem('ud_lapoveda_coaches_backup');
          if (coachesRaw) {
            if (
              await upsertClubSyncDoc({
                id: 'club_coaches_master',
                module: 'gestion-equipo',
                category: 'club_coaches',
                team: 'ALL',
                items: JSON.parse(coachesRaw),
              })
            ) {
              pushed++;
            }
          }
        }

        if (needsTeamLoop) {
          // Gather all teams from CLUB_TEAMS plus any custom team_matches_* keys in localStorage
          const allTeamsSet = new Set<string>(CLUB_TEAMS);
          if (typeof localStorage !== 'undefined') {
            for (let i = 0; i < localStorage.length; i++) {
              const k = localStorage.key(i);
              if (k && k.startsWith('team_matches_') && !k.startsWith('team_matches_deleted_')) {
                const tName = k.replace('team_matches_', '').trim();
                if (tName) allTeamsSet.add(tName);
              }
            }
          }
          if (teamFilterSet) {
            teamFilterSet.forEach((t) => allTeamsSet.add(t));
          }

          const targetTeams = teamFilterSet
            ? Array.from(allTeamsSet).filter((t) => teamFilterSet.has(t))
            : Array.from(allTeamsSet);

          // Also read local table store for any matches/plans stored there only when needed
          let allDbMatches: any[] = [];
          let allDbPlans: any[] = [];
          if (hasScope('matches')) {
            try {
              allDbMatches = await activeClubSyncDriver.fetchSupabaseTable('team_matches');
            } catch {}
          }
          if (hasScope('plans')) {
            try {
              allDbPlans = await activeClubSyncDriver.fetchSupabaseTable('match_plans');
            } catch {}
          }

          for (const team of targetTeams) {
            const slug = sanitizeDocId(team.toLowerCase());

            if (direction === 'push' || direction === 'bidirectional') {
              if (hasScope('rosters')) {
                const rosterRaw = localStorage.getItem(`team_roster_${team}`);
                if (rosterRaw) {
                  const parsed = JSON.parse(rosterRaw);
                  if (Array.isArray(parsed) && parsed.length > 0) {
                    const lightRoster = parsed.map((p: any) => {
                      const { foto_url, ...rest } = p;
                      return typeof foto_url === 'string' && !foto_url.startsWith('data:')
                        ? { ...rest, foto_url }
                        : rest;
                    });
                    if (
                      await upsertClubSyncDoc({
                        id: `roster_${slug}`,
                        module: 'gestion-equipo',
                        category: 'team_roster',
                        team,
                        items: lightRoster,
                      })
                    ) {
                      pushed++;
                    }
                  }
                }
              }

              if (hasScope('sessions')) {
                const sessionsRaw = localStorage.getItem(`team_sessions_${team}`);
                const deletedRaw = localStorage.getItem(`team_deleted_sessions_${team}`);
                const deletedList: DeletedSessionTombstone[] = deletedRaw
                  ? JSON.parse(deletedRaw)
                  : [];

                if (deletedList.length > 0) {
                  if (
                    await upsertClubSyncDoc({
                      id: `deleted_sessions_${slug}`,
                      module: 'gestion-equipo',
                      category: 'team_sessions_deleted',
                      team,
                      items: deletedList,
                    })
                  ) {
                    pushed++;
                  }
                }

                if (sessionsRaw) {
                  const parsed = JSON.parse(sessionsRaw);
                  if (Array.isArray(parsed)) {
                    const canonicalTeamId = resolveCanonicalTeamId(team);
                    const pushSeen = new Map<string, number>();
                    const verifiedForTeam = parsed.filter((sess: any) => {
                      if (!sess || sess.tipo === 'CalendarioMensual' || sess.unverifiedOrigin) return false;
                      if (typeof sess.descripcion === 'string' && sess.descripcion.trim().startsWith('{')) return false;
                      const sTeamId = extractRecordCanonicalTeamId(sess);
                      if (sTeamId && sTeamId !== canonicalTeamId) return false;
                      if (!isSessionAllowedForActiveTeamView(sess, canonicalTeamId)) return false;
                      const sessDedup = getStrictFullSessionDeduplicationKey(sess, pushSeen);
                      if (isSessionDeletedByTombstones(sess, deletedList, canonicalTeamId, sessDedup)) {
                        return false;
                      }
                      return hasUserModifiedSessionContent(sess);
                    });
                    if (verifiedForTeam.length > 0 || deletedList.length > 0) {
                      const lightSessions = verifiedForTeam.map((sess: any) => ({
                        ...sess,
                        teamId: canonicalTeamId,
                        team,
                        records: Array.isArray(sess?.records)
                          ? sess.records.map((rec: any) => {
                              if (!rec || typeof rec !== 'object') return rec;
                              const { foto_url, ...rest } = rec;
                              return typeof foto_url === 'string' && !foto_url.startsWith('data:')
                                ? { ...rest, foto_url }
                                : rest;
                            })
                          : [],
                        archivos: Array.isArray(sess?.archivos)
                          ? sess.archivos.map((f: any) => {
                              if (!f || typeof f !== 'object') return f;
                              const { dataUrl, ...rest } = f;
                              return rest;
                            })
                          : [],
                      }));
                      if (
                        await upsertClubSyncDoc({
                          id: `sessions_${slug}`,
                          module: 'gestion-equipo',
                          category: 'team_sessions',
                          team,
                          items: lightSessions,
                        })
                      ) {
                        pushed++;
                      }
                    }
                  }
                }
              }
            }

            // --- Bidirectional reconciliation of Matches (/team_matches + localStorage + club_sync) ---
            if (hasScope('matches')) {
              try {
                const deletedMatchIds = getDeletedMatchIdsForTeam(team);
                const localMatchesRaw = localStorage.getItem(`team_matches_${team}`);
                const localMatches: any[] = localMatchesRaw ? JSON.parse(localMatchesRaw) : [];
                const teamDbMatches = allDbMatches.filter(
                  (m) => (m.team || m.team_id) === team
                );

                let cloudMatches: any[] = [];
                if (direction === 'pull' || direction === 'bidirectional') {
                  const fetched = await activeClubSyncDriver.fetchTeamMatchesFromFirestore(team);
                  if (Array.isArray(fetched)) {
                    cloudMatches = fetched;
                    if (cloudMatches.length > 0) pulled++;
                  }
                }

                const mergedMatches = mergeMatchRecords(
                  cloudMatches,
                  mergeMatchRecords(
                    Array.isArray(localMatches) ? localMatches : [],
                    teamDbMatches,
                    deletedMatchIds
                  ),
                  deletedMatchIds
                );

                if (mergedMatches.length > 0 || localMatchesRaw !== null) {
                  localStorage.setItem(`team_matches_${team}`, JSON.stringify(mergedMatches));
                }

                if (direction === 'push' || direction === 'bidirectional') {
                  const matchesToPush = findMatchesNeedingCloudSync(mergedMatches, cloudMatches);
                  if (matchesToPush.length > 0) {
                    await activeClubSyncDriver.upsertTeamMatchesToFirestore(matchesToPush, team);
                    pushed += matchesToPush.length;
                  }

                  if (mergedMatches.length > 0) {
                    if (
                      await upsertClubSyncDoc({
                        id: `matches_${slug}`,
                        module: 'gestion-equipo',
                        category: 'team_matches',
                        team,
                        items: mergedMatches,
                      })
                    ) {
                      pushed++;
                    }
                  }

                  if (deletedMatchIds.size > 0) {
                    if (
                      await upsertClubSyncDoc({
                        id: `deleted_matches_${slug}`,
                        module: 'gestion-equipo',
                        category: 'team_matches_deleted',
                        team,
                        items: Array.from(deletedMatchIds),
                      })
                    ) {
                      pushed++;
                    }
                  }
                }
              } catch (matchSyncErr) {
                console.warn(`Match sync skipped for ${team}:`, matchSyncErr);
              }
            }

            // --- Bidirectional reconciliation of Match Plans (/match_plans + localStorage + club_sync) ---
            if (hasScope('plans')) {
              try {
                const deletedPlanIds = getDeletedPlanIdsForTeam(team);
                const localPlansRaw = localStorage.getItem(`team_gameplans_${team}`);
                const localPlans: any[] = localPlansRaw ? JSON.parse(localPlansRaw) : [];
                const teamDbPlans = allDbPlans
                  .filter((p) => p.team === team)
                  .map((item) => ({
                    id: item.id,
                    matchId: '',
                    rivalName: item.rival_name || item.rivalName,
                    fechaPartido: item.fecha_partido || item.fechaPartido,
                    sistema: item.sistema,
                    sistemaRival: item.sistema_rival || item.sistemaRival,
                    convocatoria: item.convocatoria || [],
                    objetivos_tacticos: item.objetivos_tacticos || '',
                    alineacion_propuesta: item.alineacion_propuesta || '',
                    puntos_fuertes_rival: item.puntos_fuertes_rival || '',
                    balon_parado: item.balon_parado || '',
                  }));

                let cloudPlans: any[] = [];
                if (direction === 'pull' || direction === 'bidirectional') {
                  const fetchedPlans = await activeClubSyncDriver.fetchMatchPlansFromFirestore(team);
                  if (Array.isArray(fetchedPlans)) {
                    cloudPlans = fetchedPlans;
                    if (cloudPlans.length > 0) pulled++;
                  }
                }

                const mergedPlans = mergeMatchPlanRecords(
                  cloudPlans,
                  mergeMatchPlanRecords(
                    Array.isArray(localPlans) ? localPlans : [],
                    teamDbPlans,
                    deletedPlanIds
                  ),
                  deletedPlanIds
                );

                if (mergedPlans.length > 0 || localPlansRaw !== null) {
                  localStorage.setItem(`team_gameplans_${team}`, JSON.stringify(mergedPlans));
                }

                if (direction === 'push' || direction === 'bidirectional') {
                  const plansToPush = findPlansNeedingCloudSync(mergedPlans, cloudPlans);
                  if (plansToPush.length > 0) {
                    await activeClubSyncDriver.upsertMatchPlansToFirestore(plansToPush, team);
                    pushed += plansToPush.length;
                  }

                  if (mergedPlans.length > 0) {
                    if (
                      await upsertClubSyncDoc({
                        id: `gameplans_${slug}`,
                        module: 'gestion-equipo',
                        category: 'team_gameplans',
                        team,
                        items: mergedPlans,
                      })
                    ) {
                      pushed++;
                    }
                  }

                  if (deletedPlanIds.size > 0) {
                    if (
                      await upsertClubSyncDoc({
                        id: `deleted_plans_${slug}`,
                        module: 'gestion-equipo',
                        category: 'team_plans_deleted',
                        team,
                        items: Array.from(deletedPlanIds),
                      })
                    ) {
                      pushed++;
                    }
                  }
                }
              } catch (planSyncErr) {
                console.warn(`Match plan sync skipped for ${team}:`, planSyncErr);
              }
            }
          }
        }
      }

      if (
        (direction === 'push' || direction === 'bidirectional') &&
        allowedModules.includes('estadisticas-rivales') &&
        hasScope('competitions')
      ) {
        const pushedComp = await pushTeamCompetitionsToCloudBestEffort();
        if (pushedComp) pushed++;
      }
    } catch (err) {
      console.warn('Push/Reconciliation with Firestore skipped or partial:', err);
    }
  }

  if (typeof window !== 'undefined') {
    if (hasScope('matches')) {
      window.dispatchEvent(new CustomEvent('lapoveda_matches_updated', { detail: { team: 'ALL' } }));
    }
    if (hasScope('plans')) {
      window.dispatchEvent(new CustomEvent('lapoveda_plans_updated', { detail: { team: 'ALL' } }));
    }
  }

  return { pushed, pulled };
}

/**
 * Synchronizes Scouting, Campograma, Needs, Team Rosters/Sessions, and RFFM Competition configs
 * between local storage / local Supabase tables and Firestore (/club_sync) for Mac <-> iPad continuity.
 * Includes single-flight deduplication for identical full syncs and sequential queuing to avoid races.
 */
export async function syncAllClubDataWithFirestore(
  options?: ClubSyncOptions
): Promise<{ pushed: number; pulled: number }> {
  const direction = options?.direction || 'bidirectional';
  const isCoalesceableFullSync =
    (direction === 'bidirectional' || direction === 'pull') &&
    (!options?.scopes || options.scopes.length === 0) &&
    (!options?.teams || options.teams.length === 0);

  if (isCoalesceableFullSync && inFlightFullSyncDirection === direction && inFlightFullSyncPromise) {
    return inFlightFullSyncPromise;
  }

  const queued = syncSerialQueue.then(
    () => runSyncAllClubDataInternal(options),
    () => runSyncAllClubDataInternal(options)
  );
  syncSerialQueue = queued.then(
    () => undefined,
    () => undefined
  );

  if (isCoalesceableFullSync) {
    const tracked = queued.finally(() => {
      if (inFlightFullSyncPromise === tracked) {
        inFlightFullSyncPromise = null;
        inFlightFullSyncDirection = null;
      }
    });
    inFlightFullSyncDirection = direction;
    inFlightFullSyncPromise = tracked;
    return tracked;
  }

  return queued;
}

function isDummyCompTeamEntry(r: any): boolean {
  if (!r) return true;
  if (String(r.codequipo ?? '').trim() === '-1') return true;
  const up = String(r.name || '').trim().toUpperCase();
  const upShort = String(r.shortName || '').trim().toUpperCase();
  return (
    up.includes('EQUIPO FUERA') ||
    up.includes('NO ASIGNADO') ||
    up === 'DESCANSA' ||
    upShort.includes('EQUIPO FUERA') ||
    upShort.includes('NO ASIGNADO')
  );
}

function isLegacyG50PlaceholderEntry(tKey: string, cfg: any): boolean {
  if (!cfg || typeof cfg !== 'object' || String(tKey || '').trim().toUpperCase() === 'INFANTIL B') return false;
  const isG50 = String(cfg.competicionId || '').trim() === '26738324' && String(cfg.grupoId || '').trim() === '27306559';
  if (!isG50) return false;
  const notes = String(cfg.notes || '');
  return !cfg.lastSync && (!notes || notes.startsWith('Configuración inicial cargada con el Grupo 50'));
}

export function isConfiguredCompConfigEntry(cfg: any): boolean {
  if (!cfg || typeof cfg !== 'object') return false;
  const hasComp = Boolean(String(cfg.competicionId || '').trim() && String(cfg.grupoId || '').trim());
  const hasRivals = Array.isArray(cfg.rivals) && cfg.rivals.some((r: any) => !isDummyCompTeamEntry(r));
  return hasComp || hasRivals;
}

function sanitizeCompConfigEntry(cfg: any, options?: { stripMatches?: boolean }): any {
  const { matches, ...rest } = cfg || {};
  const base: Record<string, any> = {
    ...rest,
    rivals: Array.isArray(cfg?.rivals) ? cfg.rivals.filter((r: any) => !isDummyCompTeamEntry(r)) : [],
  };
  if (!options?.stripMatches && Array.isArray(matches)) {
    base.matches = matches;
  }
  return base;
}

function isSameCompetitionScope(a: any, b: any): boolean {
  return (
    String(a?.competicionId || '').trim() === String(b?.competicionId || '').trim() &&
    String(a?.grupoId || '').trim() === String(b?.grupoId || '').trim() &&
    String(a?.temporadaId || '22').trim() === String(b?.temporadaId || '22').trim()
  );
}

function mergeWinningCloudConfigPreservingMatches(cloudCfg: any, localCfg: any): any {
  const cloudHasMatches = Array.isArray(cloudCfg?.matches) && cloudCfg.matches.length > 0;
  const localHasMatches = Array.isArray(localCfg?.matches) && localCfg.matches.length > 0;
  if (!cloudHasMatches && localHasMatches && isSameCompetitionScope(cloudCfg, localCfg)) {
    return {
      ...cloudCfg,
      matches: localCfg.matches,
    };
  }
  return cloudCfg;
}

export function mergeCompetitionConfigsMap(
  cloudItems: Record<string, any>,
  localMap: Record<string, any>,
  forceChanged = false
): { mergedMap: Record<string, any>; changed: boolean } {
  const mergedMap: Record<string, any> = {};
  let changed = forceChanged;

  for (const [k, v] of Object.entries(localMap || {})) {
    if (v && !isLegacyG50PlaceholderEntry(k, v)) {
      mergedMap[k] = sanitizeCompConfigEntry(v);
    } else if (v) {
      changed = true;
    }
  }

  for (const [teamKey, rawCloudCfg] of Object.entries(cloudItems || {})) {
    if (!rawCloudCfg || typeof rawCloudCfg !== 'object') continue;
    if (isLegacyG50PlaceholderEntry(teamKey, rawCloudCfg)) continue;
    const cloudCfg = sanitizeCompConfigEntry(rawCloudCfg);
    const localCfg = mergedMap[teamKey];
    if (!localCfg) {
      mergedMap[teamKey] = cloudCfg;
      changed = true;
      continue;
    }

    const cloudConfigured = isConfiguredCompConfigEntry(cloudCfg);
    const localConfigured = isConfiguredCompConfigEntry(localCfg);

    if (cloudConfigured && !localConfigured) {
      mergedMap[teamKey] = mergeWinningCloudConfigPreservingMatches(cloudCfg, localCfg);
      changed = true;
      continue;
    }
    if (!cloudConfigured && localConfigured) {
      continue;
    }

    const cloudTs = Math.max(
      cloudCfg.updatedAt ? Date.parse(cloudCfg.updatedAt) || 0 : 0,
      cloudCfg.lastSync ? Date.parse(cloudCfg.lastSync) || 0 : 0
    );
    const localTs = Math.max(
      localCfg.updatedAt ? Date.parse(localCfg.updatedAt) || 0 : 0,
      localCfg.lastSync ? Date.parse(localCfg.lastSync) || 0 : 0
    );

    if (cloudTs > localTs) {
      mergedMap[teamKey] = mergeWinningCloudConfigPreservingMatches(cloudCfg, localCfg);
      changed = true;
    } else if (cloudTs === localTs) {
      const cloudRivalsLen = Array.isArray(cloudCfg.rivals) ? cloudCfg.rivals.length : 0;
      const localRivalsLen = Array.isArray(localCfg.rivals) ? localCfg.rivals.length : 0;
      if (cloudRivalsLen > localRivalsLen) {
        mergedMap[teamKey] = mergeWinningCloudConfigPreservingMatches(cloudCfg, localCfg);
        changed = true;
      }
    }
  }

  return { mergedMap, changed };
}

export function prepareCompetitionConfigsCloudPayload(
  rawMap: Record<string, any>
): Record<string, any> {
  const cleanMap: Record<string, any> = {};
  for (const [teamKey, cfg] of Object.entries(rawMap || {})) {
    if (!cfg || typeof cfg !== 'object') continue;
    if (isLegacyG50PlaceholderEntry(teamKey, cfg)) continue;
    // Exclude heavy matches[] from Firestore master doc; calendars reconstruct locally from RFFM
    const sanitized = sanitizeCompConfigEntry(cfg, { stripMatches: true });
    if (!isConfiguredCompConfigEntry(sanitized) && !sanitized.lastSync) continue;
    cleanMap[teamKey] = sanitized;
  }

  const approxSize = JSON.stringify({ items: cleanMap, syncedAtMs: Date.now() }).length;
  if (approxSize <= 850_000) {
    return cleanMap;
  }

  // Fallback compaction if non-match payload ever approaches Firestore's 1MB limit
  const compactMap: Record<string, any> = {};
  for (const [teamKey, cfg] of Object.entries(cleanMap)) {
    const { notes: _notes, ...rest } = cfg;
    compactMap[teamKey] = rest;
  }
  return compactMap;
}

export async function pushTeamCompetitionsToCloudBestEffort(
  configsMap?: Record<string, any>
): Promise<boolean> {
  if (typeof localStorage === 'undefined') return false;
  const currentUser = activeClubSyncDriver.getCurrentUser();
  if (!currentUser || !currentUser.emailVerified) return false;

  try {
    let hasAccess = isStrictAdminEmail(currentUser.email);
    if (!hasAccess && isStrictAlejandroEmail(currentUser.email)) {
      const cfg = await activeClubSyncDriver.getAlejandroAccessConfig();
      hasAccess = Boolean(cfg.active && cfg.uid === currentUser.uid && cfg.allowedModules.includes('estadisticas-rivales'));
    }
    if (!hasAccess) return false;

    let rawMap: Record<string, any> | null = configsMap || null;
    if (!rawMap) {
      const compRaw = localStorage.getItem('club_teams_competition_configs_v2');
      if (!compRaw) return false;
      rawMap = JSON.parse(compRaw);
    }
    if (!rawMap || typeof rawMap !== 'object') return false;

    const cleanMap = prepareCompetitionConfigsCloudPayload(rawMap);
    if (Object.keys(cleanMap).length === 0) return false;

    return await upsertClubSyncDoc({
      id: 'competitions_config_master',
      module: 'estadisticas-rivales',
      category: 'competitions_config',
      team: 'ALL',
      items: cleanMap,
    });
  } catch (err) {
    console.warn('pushTeamCompetitionsToCloudBestEffort skipped:', err);
    return false;
  }
}

