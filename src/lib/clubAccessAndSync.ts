import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { signOut as firebaseSignOut } from 'firebase/auth';
import { auth, db, handleFirestoreError, OperationType } from './firebase';
import { canManageUsers, getRegisteredRbacActor } from './permissions';
import { supabase } from './supabase';
import { normalizePlayerNameKey } from './utils';
import { CLUB_TEAMS, Role, User } from '@/types';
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
  SCOUTING_PLAYERS_UPDATED_EVENT,
  ensureScoutingPlayersHydrated,
  getScoutingLocalPlayers,
  saveScoutingLocalPlayers,
} from './scoutingPlayersStore';
import {
  DeletedPlayerTombstone,
  getScoutingDeletedList,
  getTeamRosterDeletedTombstones,
  isTeamRosterStorageKey,
  mergeDeletedPlayerTombstones,
  mergePlayerRecordFieldsPreservingValidValues,
  mergeScoutingPlayerRecords,
  mergeTeamRosterRecords,
  normalizeDeletedPlayerTombstones,
  saveScoutingDeletedList,
  saveTeamRosterDeletedTombstones,
  setTeamRosterCloudMeta,
} from './rosterSync';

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
export const JAVIER_EMAIL = 'javier.futbol@gmail.com';
export const ALEJANDRO_ACCESS_DOC_ID = 'alejandro_scout';
export const CLUB_USERS_COLLECTION = 'club_users';

export type ClubUserRole = 'ADMIN' | 'SCOUT_EDITOR';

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

export const ALL_CLUB_MODULES: ClubModuleId[] = CLUB_MODULES.map((m) => m.id);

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

export type ClubUserSyncStatus =
  | 'synced'
  | 'pending_supabase'
  | 'mismatch'
  | 'supabase_not_configured'
  | 'supabase_error'
  | 'firestore_error';

export interface ClubUserSyncState {
  firestoreSynced: boolean;
  supabaseSynced: boolean;
  status: ClubUserSyncStatus;
  recoverable: boolean;
  mismatchFields?: string[];
  detail?: string;
}

export interface ClubUserAccessRecord {
  id: string;
  email: string;
  uid: string;
  uidLocked: boolean;
  nombre: string;
  role: ClubUserRole;
  active: boolean;
  allowedModules: ClubModuleId[];
  updatedBy: string;
  updatedAt?: any;
  syncState?: ClubUserSyncState;
}

export interface ListClubUsersResponse {
  users: ClubUserAccessRecord[];
  scoutAccess?: ScoutAccessConfig | null;
  supabaseConfigured: boolean;
  supabaseMissingServiceKey: boolean;
  supabaseError?: string;
}

export class ClubUserSyncError extends Error {
  statusCode: number;
  user?: ClubUserAccessRecord;
  syncState?: ClubUserSyncState;

  constructor(
    message: string,
    statusCode = 500,
    user?: ClubUserAccessRecord,
    syncState?: ClubUserSyncState
  ) {
    super(message);
    this.name = 'ClubUserSyncError';
    this.statusCode = statusCode;
    this.user = user;
    this.syncState = syncState;
  }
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

export const DEFAULT_JAVIER_ACCESS: ClubUserAccessRecord = {
  id: 'javier_futbol_gmail_com',
  email: JAVIER_EMAIL,
  uid: '',
  uidLocked: false,
  nombre: 'Javier',
  role: 'SCOUT_EDITOR',
  active: true,
  allowedModules: [],
  updatedBy: ADMIN_EMAIL,
};

export function isStrictAdminEmail(email?: string | null): boolean {
  return (email || '').trim().toLowerCase() === ADMIN_EMAIL;
}

export function isStrictAlejandroEmail(email?: string | null): boolean {
  return (email || '').trim().toLowerCase() === ALEJANDRO_EMAIL;
}

export function isStrictJavierEmail(email?: string | null): boolean {
  return (email || '').trim().toLowerCase() === JAVIER_EMAIL;
}

export function isAuthorizedClubEmail(email?: string | null): boolean {
  return isStrictAdminEmail(email) || isStrictAlejandroEmail(email) || isStrictJavierEmail(email);
}

export function clubUserEmailToDocId(email: string): string {
  return email
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '_')
    .slice(0, 128);
}

export function sanitizeClubModules(rawModules: unknown): ClubModuleId[] {
  const validMods = new Set<string>(CLUB_MODULES.map((m) => m.id));
  if (!Array.isArray(rawModules)) return [];
  return Array.from(
    new Set(rawModules.map((m) => String(m)).filter((m) => validMods.has(m)))
  ) as ClubModuleId[];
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
  displayName?: string | null;
  getIdToken?: (forceRefresh?: boolean) => Promise<string>;
}

export interface ClubSessionIdentity {
  uid: string;
  email: string;
  nombre: string;
  role: Role;
  allowedModules: ClubModuleId[];
}

export interface ClubSessionSyncResult {
  user: User;
  identity: ClubSessionIdentity;
  hasSupabaseRoleClaim: boolean;
  claimsIssuanceEnabled: boolean;
  syncState?: ClubUserSyncState;
}

export interface ClubSyncDriver {
  getCurrentUser: () => ClubSyncUserLike | null;
  fetchClubSyncDocs: (filter?: {
    isAdmin: boolean;
    allowedModules: ClubModuleId[];
  }) => Promise<Array<{ id: string; data: Record<string, any> }>>;
  writeClubSyncDoc: (docId: string, record: Record<string, any>) => Promise<void>;
  getAlejandroAccessConfig: () => Promise<ScoutAccessConfig>;
  getClubUserAccessByEmail?: (email: string) => Promise<ClubUserAccessRecord | null>;
  ensureAlejandroAccessInitializedByAdmin?: () => Promise<ScoutAccessConfig>;
  ensureJavierAccessInitializedByAdmin?: (
    allowedModulesOverride?: ClubModuleId[]
  ) => Promise<ClubUserAccessRecord | null>;
  ensurePrimaryAdminInClubUsers?: (fbUser: ClubSyncUserLike) => Promise<void>;
  bindAndVerifyAlejandroUid?: (fbUser: {
    uid: string;
    email: string | null;
    emailVerified: boolean;
  }) => Promise<ScoutAccessConfig>;
  bindAndVerifyClubUser?: (fbUser: {
    uid: string;
    email: string | null;
    emailVerified: boolean;
  }) => Promise<ClubUserAccessRecord>;
  signOutFirebase?: () => Promise<void>;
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
  fetchClubSyncDocs: async (filter) => {
    if (!filter || filter.isAdmin) {
      const snap = await getDocs(collection(db, 'club_sync'));
      return snap.docs.map((d) => ({ id: d.id, data: d.data() as Record<string, any> }));
    }
    const allowed = Array.from(new Set(filter.allowedModules || [])).filter(Boolean);
    if (allowed.length === 0) {
      return [];
    }
    const docs: Array<{ id: string; data: Record<string, any> }> = [];
    for (let i = 0; i < allowed.length; i += 10) {
      const chunk = allowed.slice(i, i + 10);
      const q = query(collection(db, 'club_sync'), where('module', 'in', chunk));
      const snap = await getDocs(q);
      snap.docs.forEach((d) => {
        docs.push({ id: d.id, data: d.data() as Record<string, any> });
      });
    }
    return docs;
  },
  writeClubSyncDoc: async (docId, record) => {
    await setDoc(doc(db, 'club_sync', docId), record);
  },
  getAlejandroAccessConfig: () => getAlejandroAccessConfig(),
  getClubUserAccessByEmail: (email: string) => getClubUserAccessByEmail(email),
  ensureAlejandroAccessInitializedByAdmin: () => ensureAlejandroAccessInitializedByAdmin(),
  ensureJavierAccessInitializedByAdmin: (allowedModulesOverride?: ClubModuleId[]) =>
    ensureJavierAccessInitializedByAdmin(allowedModulesOverride),
  ensurePrimaryAdminInClubUsers: (fbUser) => ensurePrimaryAdminInClubUsers(fbUser),
  bindAndVerifyAlejandroUid: (fbUser) => bindAndVerifyAlejandroUid(fbUser),
  bindAndVerifyClubUser: (fbUser) => bindAndVerifyClubUser(fbUser),
  signOutFirebase: () => firebaseSignOut(auth),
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

export function getActiveClubAuthUser(): ClubSyncUserLike | null {
  return activeClubSyncDriver.getCurrentUser();
}

export async function signOutFirebaseSession(): Promise<void> {
  if (typeof activeClubSyncDriver.signOutFirebase === 'function') {
    await activeClubSyncDriver.signOutFirebase();
    return;
  }
  await firebaseSignOut(auth);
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

function parseClubUserAccessDoc(
  docId: string,
  data: Record<string, any> | undefined,
  expectedEmail?: string
): ClubUserAccessRecord | null {
  if (!data) return null;
  const email = typeof data.email === 'string' ? data.email.trim().toLowerCase() : '';
  if (!email) return null;
  if (expectedEmail && email !== expectedEmail.trim().toLowerCase()) return null;

  const role: ClubUserRole = data.role === 'ADMIN' ? 'ADMIN' : 'SCOUT_EDITOR';
  const allowedModules =
    role === 'ADMIN' ? [...ALL_CLUB_MODULES] : sanitizeClubModules(data.allowedModules);

  return {
    id: docId,
    email,
    uid: typeof data.uid === 'string' ? data.uid.trim() : '',
    uidLocked: Boolean(data.uidLocked),
    nombre: typeof data.nombre === 'string' && data.nombre.trim() ? data.nombre.trim() : email.split('@')[0],
    role,
    active: data.active === true,
    allowedModules,
    updatedBy: typeof data.updatedBy === 'string' ? data.updatedBy : ADMIN_EMAIL,
    updatedAt: data.updatedAt,
  };
}

/**
 * Reads an authorized user's access configuration from /club_users/{docId}.
 */
export async function getClubUserAccessByEmail(email: string): Promise<ClubUserAccessRecord | null> {
  const cleanEmail = (email || '').trim().toLowerCase();
  if (!cleanEmail) return null;
  const docId = clubUserEmailToDocId(cleanEmail);
  if (!docId) return null;
  try {
    const snap = await getDoc(doc(db, CLUB_USERS_COLLECTION, docId));
    if (!snap.exists()) return null;
    return parseClubUserAccessDoc(snap.id, snap.data() as Record<string, any>, cleanEmail);
  } catch (err) {
    console.warn(`Could not read /${CLUB_USERS_COLLECTION}/${docId}:`, err);
    return null;
  }
}

/**
 * Best-effort sync of the primary administrator into /club_users on login.
 */
export async function ensurePrimaryAdminInClubUsers(fbUser: {
  uid: string;
  email?: string | null;
  emailVerified: boolean;
  displayName?: string | null;
}): Promise<void> {
  const cleanEmail = (fbUser.email || '').trim().toLowerCase();
  if (!fbUser.emailVerified || !isStrictAdminEmail(cleanEmail) || !fbUser.uid) return;
  const docId = clubUserEmailToDocId(ADMIN_EMAIL);
  const docRef = doc(db, CLUB_USERS_COLLECTION, docId);
  try {
    const snap = await getDoc(docRef);
    if (!snap.exists()) {
      await setDoc(docRef, {
        email: ADMIN_EMAIL,
        uid: fbUser.uid,
        uidLocked: true,
        nombre: fbUser.displayName || 'Ángel Saguar',
        role: 'ADMIN' as ClubUserRole,
        active: true,
        allowedModules: [...ALL_CLUB_MODULES],
        updatedBy: ADMIN_EMAIL,
        updatedAt: serverTimestamp(),
      });
    } else {
      const existing = snap.data() as Record<string, any>;
      if (existing.role !== 'ADMIN' || existing.active !== true || existing.uid !== fbUser.uid || !existing.uidLocked) {
        await updateDoc(docRef, {
          role: 'ADMIN' as ClubUserRole,
          active: true,
          uid: fbUser.uid,
          uidLocked: true,
          allowedModules: [...ALL_CLUB_MODULES],
          updatedBy: ADMIN_EMAIL,
          updatedAt: serverTimestamp(),
        });
      }
    }
  } catch (err) {
    console.warn('Notice ensuring primary admin in /club_users:', err);
  }
}

/**
 * Ensures Javier (javier.futbol@gmail.com) exists in /club_users as SCOUT_EDITOR
 * with the same enabled sports modules as Alejandro and synchronized in Supabase public.users.
 * Uses the authoritative /api/admin/users backend (Firebase Admin SDK) so it never depends
 * on client-side Firestore writes that could fail silently, and never invents a UID.
 */
export async function ensureJavierAccessInitializedByAdmin(
  allowedModulesOverride?: ClubModuleId[],
  options: { skipBackendApi?: boolean } = {}
): Promise<ClubUserAccessRecord | null> {
  const currentUser = activeClubSyncDriver.getCurrentUser();
  if (!currentUser || !currentUser.emailVerified || !isStrictAdminEmail(currentUser.email)) {
    return getClubUserAccessByEmail(JAVIER_EMAIL);
  }

  if (options.skipBackendApi) {
    return getClubUserAccessByEmail(JAVIER_EMAIL);
  }

  const targetModules = Array.isArray(allowedModulesOverride)
    ? sanitizeClubModules(allowedModulesOverride)
    : auth.currentUser
      ? [...(await getAlejandroAccessConfig()).allowedModules]
      : [];

  try {
    const listRes = await listClubUsersWithSyncStatusByAdmin();
    const existing = listRes.users.find((u) => isStrictJavierEmail(u.email)) || null;

    if (!existing) {
      return await upsertClubUserByAdmin({
        email: JAVIER_EMAIL,
        nombre: 'Javier',
        role: 'SCOUT_EDITOR',
        active: true,
        allowedModules: targetModules,
      });
    }

    const needsModuleSync =
      existing.role === 'SCOUT_EDITOR' &&
      existing.allowedModules.length === 0 &&
      targetModules.length > 0;
    const needsSupabaseSync =
      existing.syncState?.status === 'pending_supabase' ||
      existing.syncState?.status === 'mismatch';

    if (needsModuleSync || needsSupabaseSync) {
      return await upsertClubUserByAdmin({
        email: JAVIER_EMAIL,
        nombre: existing.nombre || 'Javier',
        role: 'SCOUT_EDITOR',
        active: existing.active,
        allowedModules:
          needsModuleSync && targetModules.length > 0
            ? targetModules
            : existing.allowedModules,
      });
    }

    return existing;
  } catch (err) {
    if (err instanceof ClubUserSyncError && err.user) {
      return err.user;
    }
    throw err;
  }
}

function normalizeApiClubUserRecord(
  raw: Record<string, any> | null | undefined,
  fallbackSyncState?: ClubUserSyncState
): ClubUserAccessRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const email = typeof raw.email === 'string' ? raw.email.trim().toLowerCase() : '';
  if (!email) return null;
  const role: ClubUserRole = raw.role === 'ADMIN' ? 'ADMIN' : 'SCOUT_EDITOR';
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : clubUserEmailToDocId(email);
  const syncState =
    raw.syncState && typeof raw.syncState === 'object'
      ? (raw.syncState as ClubUserSyncState)
      : fallbackSyncState;

  return {
    id,
    email,
    uid: typeof raw.uid === 'string' ? raw.uid.trim() : '',
    uidLocked: Boolean(raw.uidLocked),
    nombre:
      typeof raw.nombre === 'string' && raw.nombre.trim()
        ? raw.nombre.trim()
        : email.split('@')[0],
    role,
    active: raw.active === true,
    allowedModules:
      role === 'ADMIN' ? [...ALL_CLUB_MODULES] : sanitizeClubModules(raw.allowedModules),
    updatedBy: typeof raw.updatedBy === 'string' ? raw.updatedBy : ADMIN_EMAIL,
    updatedAt: raw.updatedAt,
    ...(syncState ? { syncState } : {}),
  };
}

function deduplicateAndSortClubUsers(records: ClubUserAccessRecord[]): ClubUserAccessRecord[] {
  const byEmail = new Map<string, ClubUserAccessRecord>();
  for (const record of records) {
    const cleanEmail = record.email.trim().toLowerCase();
    if (!cleanEmail) continue;
    const canonicalId = clubUserEmailToDocId(cleanEmail);
    const existing = byEmail.get(cleanEmail);
    if (!existing || (record.id === canonicalId && existing.id !== canonicalId)) {
      byEmail.set(cleanEmail, { ...record, email: cleanEmail });
    }
  }
  return Array.from(byEmail.values()).sort((a, b) => {
    if (isStrictAdminEmail(a.email)) return -1;
    if (isStrictAdminEmail(b.email)) return 1;
    if (a.role !== b.role) return a.role === 'ADMIN' ? -1 : 1;
    return a.email.localeCompare(b.email);
  });
}

async function assertAdminApiSessionReady(): Promise<Record<string, string>> {
  const actor = getRegisteredRbacActor();
  if (actor && !canManageUsers(actor)) {
    throw new ClubUserSyncError(
      'Permiso denegado: solo el Administrador Principal puede gestionar usuarios.',
      403
    );
  }
  const currentUser = activeClubSyncDriver.getCurrentUser();
  if (!currentUser || !currentUser.emailVerified) {
    throw new ClubUserSyncError(
      'Operación restringida exclusivamente a administradores autenticados.',
      401
    );
  }
  const headers = await getAuthBearerHeaders({ 'Content-Type': 'application/json' });
  if (!headers.Authorization) {
    throw new ClubUserSyncError(
      'No se pudo obtener el token de sesión de Firebase para autenticar la petición.',
      401
    );
  }
  return headers;
}

/**
 * Administrator-only: lists all user access profiles from Firestore /club_users
 * enriched with their real synchronization status in Supabase public.users via GET /api/admin/users.
 */
export async function listClubUsersWithSyncStatusByAdmin(): Promise<ListClubUsersResponse> {
  const headers = await assertAdminApiSessionReady();
  const response = await fetch('/api/admin/users', {
    method: 'GET',
    headers,
  });

  let data: any = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }

  if (!response.ok || !data || data.ok === false) {
    throw new ClubUserSyncError(
      data?.error || 'No se pudieron consultar los usuarios autorizados en el servidor.',
      response.status || 500
    );
  }

  const parsedUsers = Array.isArray(data.users)
    ? data.users
        .map((row: any) => normalizeApiClubUserRecord(row))
        .filter((u: ClubUserAccessRecord | null): u is ClubUserAccessRecord => u !== null)
    : [];

  return {
    users: deduplicateAndSortClubUsers(parsedUsers),
    scoutAccess: data.scoutAccess ?? null,
    supabaseConfigured: Boolean(data.supabaseConfigured),
    supabaseMissingServiceKey: Boolean(data.supabaseMissingServiceKey),
    ...(typeof data.supabaseError === 'string' && data.supabaseError
      ? { supabaseError: data.supabaseError }
      : {}),
  };
}

/**
 * Administrator-only: lists all user access profiles via /api/admin/users.
 */
export async function listClubUsersByAdmin(): Promise<ClubUserAccessRecord[]> {
  const res = await listClubUsersWithSyncStatusByAdmin();
  return res.users;
}

/**
 * Administrator-only: creates or updates a user in Firestore /club_users and
 * synchronizes public.users in Supabase exclusively through POST /api/admin/users.
 * Protects angel.saguar@telefonica.net against demotion or deactivation and throws
 * ClubUserSyncError if backend synchronization fails.
 */
export async function upsertClubUserByAdmin(params: {
  email: string;
  nombre?: string;
  role?: ClubUserRole;
  active?: boolean;
  allowedModules?: ClubModuleId[];
  resetUidBinding?: boolean;
}): Promise<ClubUserAccessRecord> {
  const headers = await assertAdminApiSessionReady();

  const cleanEmail = (params.email || '').trim().toLowerCase();
  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail) || cleanEmail.length > 128) {
    throw new ClubUserSyncError(
      'Introduce una dirección de correo electrónico válida (máximo 128 caracteres).',
      400
    );
  }

  if (isStrictAdminEmail(cleanEmail)) {
    if (params.role && params.role !== 'ADMIN') {
      throw new ClubUserSyncError(
        'No se puede degradar el rol del Administrador Principal.',
        403
      );
    }
    if (params.active === false) {
      throw new ClubUserSyncError(
        'No se puede desactivar al Administrador Principal.',
        403
      );
    }
  }

  const requestBody: Record<string, unknown> = { email: cleanEmail };
  if (params.nombre !== undefined) requestBody.nombre = params.nombre.trim().slice(0, 80);
  if (params.role !== undefined) requestBody.role = params.role;
  if (params.active !== undefined) requestBody.active = Boolean(params.active);
  if (params.allowedModules !== undefined) {
    requestBody.allowedModules =
      params.role === 'ADMIN' ? [...ALL_CLUB_MODULES] : sanitizeClubModules(params.allowedModules);
  }
  if (params.resetUidBinding) {
    requestBody.resetUidBinding = true;
  }

  const response = await fetch('/api/admin/users', {
    method: 'POST',
    headers,
    body: JSON.stringify(requestBody),
  });

  let data: any = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }

  const syncState =
    data?.syncState && typeof data.syncState === 'object'
      ? (data.syncState as ClubUserSyncState)
      : undefined;
  const parsedUser = data?.user
    ? normalizeApiClubUserRecord(data.user, syncState) ?? undefined
    : undefined;

  if (!response.ok || !data || data.ok === false) {
    throw new ClubUserSyncError(
      data?.error ||
        'No se pudo completar el alta o actualización porque falló la sincronización entre Firestore y Supabase.',
      response.status || 502,
      parsedUser,
      syncState
    );
  }

  if (!parsedUser) {
    throw new ClubUserSyncError(
      'Respuesta inesperada del servidor al sincronizar el usuario.',
      502,
      undefined,
      syncState
    );
  }

  if (
    syncState &&
    (syncState.status === 'supabase_error' ||
      syncState.status === 'pending_supabase' ||
      syncState.status === 'firestore_error' ||
      syncState.status === 'mismatch')
  ) {
    throw new ClubUserSyncError(
      syncState.detail ||
        'El registro en Firestore no pudo sincronizarse correctamente con Supabase.',
      502,
      parsedUser,
      syncState
    );
  }

  return parsedUser;
}

/**
 * Retries idempotent Firestore -> Supabase synchronization for an existing user without duplicating rows.
 */
export async function retryClubUserSyncByAdmin(
  user: Pick<ClubUserAccessRecord, 'email' | 'nombre' | 'role' | 'active' | 'allowedModules'>
): Promise<ClubUserAccessRecord> {
  return await upsertClubUserByAdmin({
    email: user.email,
    nombre: user.nombre,
    role: user.role,
    active: user.active,
    allowedModules: user.role === 'ADMIN' ? [...ALL_CLUB_MODULES] : user.allowedModules,
  });
}

/**
 * Binds and verifies an invited assistant or additional admin in /club_users upon Google sign-in.
 */
export async function bindAndVerifyClubUser(fbUser: {
  uid: string;
  email: string | null;
  emailVerified: boolean;
}): Promise<ClubUserAccessRecord> {
  const cleanEmail = (fbUser.email || '').trim().toLowerCase();
  if (!fbUser.emailVerified || !cleanEmail || !fbUser.uid) {
    throw new Error('Acceso denegado: Se requiere una cuenta Google con correo verificado.');
  }

  const docId = clubUserEmailToDocId(cleanEmail);
  const docRef = doc(db, CLUB_USERS_COLLECTION, docId);
  const snap = await getDoc(docRef);

  if (!snap.exists()) {
    throw new Error(
      `Acceso denegado: La cuenta "${cleanEmail}" no está autorizada en Captación y Scouting. Solicita al Administrador Principal que la dé de alta.`
    );
  }

  const data = snap.data() as Record<string, any>;
  const recordEmail = typeof data.email === 'string' ? data.email.trim().toLowerCase() : '';
  if (recordEmail !== cleanEmail) {
    throw new Error('Acceso denegado: El registro de usuario no coincide con la cuenta Google verificada.');
  }
  if (data.active !== true) {
    throw new Error(`El acceso para ${cleanEmail} se encuentra desactivado por el administrador.`);
  }

  const existingUid = typeof data.uid === 'string' ? data.uid.trim() : '';
  const isLocked = Boolean(data.uidLocked);

  if (!existingUid && !isLocked) {
    await updateDoc(docRef, {
      uid: fbUser.uid,
      uidLocked: true,
      updatedBy: cleanEmail,
      updatedAt: serverTimestamp(),
    });
  } else if (existingUid !== fbUser.uid) {
    throw new Error(
      `Alerta de seguridad: El UID de Firebase Authentication no coincide con el UID sellado para ${cleanEmail}.`
    );
  }

  const updated = await getClubUserAccessByEmail(cleanEmail);
  if (!updated) {
    throw new Error('No se pudo cargar el perfil de permisos del usuario.');
  }
  return updated;
}

/**
 * Subscribe in real time to a /club_users/{docId} record so deactivation or role/module updates
 * apply immediately across active sessions.
 */
export function subscribeToClubUserAccess(
  email: string,
  onUpdate: (record: ClubUserAccessRecord | null) => void
): () => void {
  const cleanEmail = (email || '').trim().toLowerCase();
  if (!auth.currentUser || !auth.currentUser.emailVerified || !cleanEmail) {
    return () => {};
  }
  const docId = clubUserEmailToDocId(cleanEmail);
  const docRef = doc(db, CLUB_USERS_COLLECTION, docId);
  return onSnapshot(
    docRef,
    (snap) => {
      if (!snap.exists()) {
        onUpdate(null);
        return;
      }
      onUpdate(parseClubUserAccessDoc(snap.id, snap.data() as Record<string, any>, cleanEmail));
    },
    (err) => {
      console.warn(`Subscription to /${CLUB_USERS_COLLECTION}/${docId} closed or denied:`, err.message);
    }
  );
}

/**
 * Checks if a route pathname is permitted for the given user role and allowedModules.
 */
export function isRouteAllowedForUser(
  pathname: string,
  role?: Role,
  allowedModules: ClubModuleId[] = []
): boolean {
  if (role === 'admin' || role === 'ADMIN') return true;
  if (role !== 'scout' && role !== 'SCOUT_EDITOR') return false;

  // Root home and profile are always accessible to authenticated staff
  if (pathname === '/' || pathname === '/profile') return true;

  // Admin panel is strictly forbidden for non-admin roles
  if (pathname.startsWith('/admin')) {
    return false;
  }

  // Observers management is available to SCOUT_EDITOR (without delete permissions), denied to legacy scout
  if (pathname === '/observers' || pathname.startsWith('/observers/')) {
    return role === 'SCOUT_EDITOR';
  }

  for (const mod of CLUB_MODULES) {
    if (mod.routes.some((r) => pathname === r || pathname.startsWith(`${r}/`))) {
      return allowedModules.includes(mod.id);
    }
  }

  return false;
}

let inFlightSessionSyncPromise: Promise<ClubSessionSyncResult> | null = null;
let inFlightSessionSyncKey: string | null = null;

function isValidClubApplicationRole(raw: unknown): raw is Role {
  return raw === 'admin' || raw === 'scout' || raw === 'ADMIN' || raw === 'SCOUT_EDITOR';
}

async function runVerifiedFirestorePrecheck(
  targetUser: ClubSyncUserLike,
  cleanEmail: string
): Promise<void> {
  if (isStrictAdminEmail(cleanEmail)) {
    const initAlejandro = activeClubSyncDriver.ensureAlejandroAccessInitializedByAdmin;
    const initJavier = activeClubSyncDriver.ensureJavierAccessInitializedByAdmin;
    const ensureAdminDoc = activeClubSyncDriver.ensurePrimaryAdminInClubUsers;
    let alejandroCfg: ScoutAccessConfig | undefined;
    if (initAlejandro) {
      alejandroCfg = await initAlejandro().catch(() => undefined);
    }
    if (initJavier) {
      const hasCustomJavierInit =
        initJavier !== defaultClubSyncDriver.ensureJavierAccessInitializedByAdmin;
      if (hasCustomJavierInit) {
        await initJavier(alejandroCfg?.allowedModules).catch(() => undefined);
      } else {
        await ensureJavierAccessInitializedByAdmin(alejandroCfg?.allowedModules, {
          skipBackendApi: true,
        }).catch(() => undefined);
      }
    }
    if (ensureAdminDoc) {
      await ensureAdminDoc(targetUser).catch(() => undefined);
    }
    return;
  }

  if (isStrictAlejandroEmail(cleanEmail)) {
    const clubGetter =
      activeClubSyncDriver.getClubUserAccessByEmail ?? getClubUserAccessByEmail;
    const existingAlejandroClub = await clubGetter(cleanEmail).catch(() => null);
    if (existingAlejandroClub && existingAlejandroClub.email.trim().toLowerCase() === cleanEmail) {
      if (!existingAlejandroClub.active) {
        throw new ClubUserSyncError(
          `El acceso para ${ALEJANDRO_EMAIL} se encuentra temporalmente desactivado por el administrador.`,
          403
        );
      }
      if (
        (existingAlejandroClub.uidLocked || existingAlejandroClub.uid) &&
        existingAlejandroClub.uid !== targetUser.uid
      ) {
        throw new ClubUserSyncError(
          `Alerta de seguridad: El UID de Firebase Authentication no coincide con el UID sellado para ${ALEJANDRO_EMAIL}.`,
          403
        );
      }
      return;
    }

    const hasCustomBinder =
      activeClubSyncDriver.bindAndVerifyAlejandroUid !== defaultClubSyncDriver.bindAndVerifyAlejandroUid;
    const hasCustomGetter =
      activeClubSyncDriver.getAlejandroAccessConfig !== defaultClubSyncDriver.getAlejandroAccessConfig;

    let scoutCfg: ScoutAccessConfig;
    try {
      if (hasCustomBinder || !hasCustomGetter) {
        scoutCfg = await (activeClubSyncDriver.bindAndVerifyAlejandroUid ?? bindAndVerifyAlejandroUid)({
          uid: targetUser.uid,
          email: cleanEmail,
          emailVerified: targetUser.emailVerified,
        });
      } else {
        scoutCfg = await activeClubSyncDriver.getAlejandroAccessConfig();
      }
    } catch (err) {
      if (err instanceof ClubUserSyncError) throw err;
      throw new ClubUserSyncError(
        err instanceof Error ? err.message : 'No se pudo verificar el perfil del observador en Firestore.',
        403
      );
    }

    if (!scoutCfg.active) {
      throw new ClubUserSyncError(
        `El acceso para ${ALEJANDRO_EMAIL} se encuentra temporalmente desactivado por el administrador.`,
        403
      );
    }
    if ((scoutCfg.uidLocked || scoutCfg.uid) && scoutCfg.uid !== targetUser.uid) {
      throw new ClubUserSyncError(
        `Alerta de seguridad: El UID de Firebase Authentication no coincide con el UID sellado para ${ALEJANDRO_EMAIL}.`,
        403
      );
    }
    return;
  }

  if (isStrictJavierEmail(cleanEmail)) {
    const existingJavier = await (
      activeClubSyncDriver.getClubUserAccessByEmail ?? getClubUserAccessByEmail
    )(cleanEmail).catch(() => null);
    if (!existingJavier) {
      // Javier is pre-authorized by domain policy; let verified /api/club/session initialize
      // /club_users/javier_futbol_gmail_com and seal his real Firebase UID on first login.
      return;
    }
  }

  const hasCustomClubBinder =
    activeClubSyncDriver.bindAndVerifyClubUser !== defaultClubSyncDriver.bindAndVerifyClubUser;
  const hasCustomClubGetter =
    activeClubSyncDriver.getClubUserAccessByEmail !== defaultClubSyncDriver.getClubUserAccessByEmail;

  let clubCfg: ClubUserAccessRecord | null;
  try {
    if (hasCustomClubBinder || !hasCustomClubGetter) {
      clubCfg = await (activeClubSyncDriver.bindAndVerifyClubUser ?? bindAndVerifyClubUser)({
        uid: targetUser.uid,
        email: cleanEmail,
        emailVerified: targetUser.emailVerified,
      });
    } else {
      clubCfg = await activeClubSyncDriver.getClubUserAccessByEmail!(cleanEmail);
    }
  } catch (err) {
    if (err instanceof ClubUserSyncError) throw err;
    throw new ClubUserSyncError(
      err instanceof Error ? err.message : 'No se pudo verificar tu perfil autorizado en Firestore.',
      403
    );
  }

  if (!clubCfg || clubCfg.email.trim().toLowerCase() !== cleanEmail) {
    throw new ClubUserSyncError(
      `Acceso denegado: La cuenta "${cleanEmail}" no está autorizada en Captación y Scouting.`,
      403
    );
  }
  if (!clubCfg.active) {
    throw new ClubUserSyncError(
      `El acceso para ${cleanEmail} se encuentra desactivado por el administrador.`,
      403
    );
  }
  if ((clubCfg.uidLocked || clubCfg.uid) && clubCfg.uid !== targetUser.uid) {
    throw new ClubUserSyncError(
      `Alerta de seguridad: El UID de Firebase Authentication no coincide con el UID sellado para ${cleanEmail}.`,
      403
    );
  }
}

/**
 * Verifies a signed-in Firebase user against Firestore authorization, active status, and UID,
 * invokes POST /api/club/session with the Firebase ID Token (retrying once on 401 with forced token refresh),
 * and returns the authoritative role & allowedModules resolved by the backend.
 */
export async function syncAuthenticatedClubSession(
  fbUser?: ClubSyncUserLike | null,
  options: { forceRefresh?: boolean } = {}
): Promise<ClubSessionSyncResult> {
  const targetUser = fbUser !== undefined ? fbUser : activeClubSyncDriver.getCurrentUser();
  if (!targetUser || !targetUser.uid || !targetUser.email) {
    throw new ClubUserSyncError('No hay una sesión activa válida en Firebase Authentication.', 401);
  }
  if (!targetUser.emailVerified) {
    throw new ClubUserSyncError(
      'Acceso denegado: Se requiere una cuenta Google con correo verificado.',
      403
    );
  }

  const cleanEmail = targetUser.email.trim().toLowerCase();
  if (!cleanEmail) {
    throw new ClubUserSyncError('Acceso denegado: Correo electrónico Google inválido.', 403);
  }

  const syncKey = `${targetUser.uid}:${cleanEmail}`;
  if (!options.forceRefresh && inFlightSessionSyncPromise && inFlightSessionSyncKey === syncKey) {
    return inFlightSessionSyncPromise;
  }

  const runPromise = (async (): Promise<ClubSessionSyncResult> => {
    // 1. Verificar autorización, estado activo y UID en Firestore
    await runVerifiedFirestorePrecheck(targetUser, cleanEmail);

    // 2. Obtener Firebase ID Token y sincronizar con /api/club/session
    if (typeof targetUser.getIdToken !== 'function') {
      throw new ClubUserSyncError('No se pudo obtener el token de sesión de Firebase.', 401);
    }

    const executeSessionCall = async (forceRefreshToken: boolean) => {
      let idToken = '';
      try {
        idToken = await targetUser.getIdToken!(forceRefreshToken);
      } catch {
        throw new ClubUserSyncError(
          'Tu sesión de Firebase ha caducado o fue revocada. Vuelve a iniciar sesión.',
          401
        );
      }
      if (!idToken) {
        throw new ClubUserSyncError(
          'No se pudo obtener un token válido de Firebase Authentication.',
          401
        );
      }

      const response = await fetch('/api/club/session', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${idToken}`,
          'Content-Type': 'application/json',
        },
      });

      let data: any = null;
      try {
        data = await response.json();
      } catch {
        data = null;
      }

      return { response, data };
    };

    let { response, data } = await executeSessionCall(Boolean(options.forceRefresh));
    if (response.status === 401 && !options.forceRefresh) {
      ({ response, data } = await executeSessionCall(true));
    }

    if (!response.ok || !data || data.ok !== true || !data.identity) {
      throw new ClubUserSyncError(
        data?.error || 'La sesión fue rechazada por el servidor de autorización.',
        response.status || 403,
        undefined,
        data?.syncState && typeof data.syncState === 'object'
          ? (data.syncState as ClubUserSyncState)
          : undefined
      );
    }

    const serverIdentity = data.identity as Record<string, any>;
    const serverUid = typeof serverIdentity.uid === 'string' ? serverIdentity.uid.trim() : '';
    const serverEmail =
      typeof serverIdentity.email === 'string' ? serverIdentity.email.trim().toLowerCase() : '';
    const serverRole = serverIdentity.role;

    if (serverUid !== targetUser.uid || serverEmail !== cleanEmail) {
      throw new ClubUserSyncError(
        'Inconsistencia de identidad entre Firebase Authentication y el servidor.',
        403
      );
    }
    if (!isValidClubApplicationRole(serverRole)) {
      throw new ClubUserSyncError('Rol de usuario devuelto por el servidor no válido.', 403);
    }

    const allowedModules: ClubModuleId[] =
      serverRole === 'admin' || serverRole === 'ADMIN'
        ? [...ALL_CLUB_MODULES]
        : sanitizeClubModules(serverIdentity.allowedModules);

    const nombre =
      (typeof serverIdentity.nombre === 'string' && serverIdentity.nombre.trim()) ||
      (typeof targetUser.displayName === 'string' && targetUser.displayName.trim()) ||
      cleanEmail.split('@')[0];

    const authoritativeUser: User = {
      id: serverUid,
      email: serverEmail,
      nombre,
      role: serverRole,
      allowedModules,
      uidLocked: true,
      active: true,
    };

    return {
      user: authoritativeUser,
      identity: {
        uid: serverUid,
        email: serverEmail,
        nombre,
        role: serverRole,
        allowedModules,
      },
      hasSupabaseRoleClaim: Boolean(data.hasSupabaseRoleClaim),
      claimsIssuanceEnabled: Boolean(data.claimsIssuanceEnabled),
      syncState:
        data.syncState && typeof data.syncState === 'object'
          ? (data.syncState as ClubUserSyncState)
          : undefined,
    };
  })();

  if (!options.forceRefresh) {
    inFlightSessionSyncPromise = runPromise;
    inFlightSessionSyncKey = syncKey;
  }

  try {
    return await runPromise;
  } finally {
    if (!options.forceRefresh && inFlightSessionSyncPromise === runPromise) {
      inFlightSessionSyncPromise = null;
      inFlightSessionSyncKey = null;
    }
  }
}

const CLUB_SYNC_HASH_STORAGE_KEY = 'afe_club_sync_hashes_v1';
const VOLATILE_SYNC_KEYS = new Set(['syncedAtMs', 'updatedAt', 'updated_at']);

const syncedClubDocHashCache = new Map<string, string>();
const knownCloudChunkPartsByBaseId = new Map<string, number>();
let lastHashStorageRef: unknown = undefined;
let inFlightFullSyncPromise: Promise<{ pushed: number; pulled: number; pullFailed?: boolean }> | null = null;
let inFlightFullSyncDirection: 'pull' | 'bidirectional' | null = null;
let syncSerialQueue: Promise<void> = Promise.resolve();
let clubSyncVerifiedUserKey: string | null = null;
let clubSyncPullVerified = false;
let clubSyncPullFailed = false;
const clubSyncVerifiedScopeKeys = new Set<string>();
let lastPulledCloudScoutingItems: any[] = [];
let lastPulledCloudScoutingSyncedAtMs = 0;
let lastPulledCloudScoutingAttrs: any[] = [];
let lastPulledScoutingDocIncomplete = false;
const lastPulledIncompleteRosterTeams = new Set<string>();
let incompleteCloudShardLock = false;
let controlledRecoveryLockCount = 0;

export function setControlledRecoveryLock(locked: boolean): void {
  if (locked) {
    controlledRecoveryLockCount += 1;
  } else {
    controlledRecoveryLockCount = Math.max(0, controlledRecoveryLockCount - 1);
  }
}

export function isControlledRecoveryInProgress(): boolean {
  return controlledRecoveryLockCount > 0;
}

export function getClubSyncSafetyStateForTests(): {
  pullVerified: boolean;
  pullFailed: boolean;
  verifiedUserKey: string | null;
  verifiedScopes: string[];
  incompleteScoutingPull: boolean;
  incompleteRosterTeams: string[];
  incompleteShardLock: boolean;
  cachedCloudScoutingCount: number;
  recoveryLocked: boolean;
} {
  return {
    pullVerified: clubSyncPullVerified,
    pullFailed: clubSyncPullFailed,
    verifiedUserKey: clubSyncVerifiedUserKey,
    verifiedScopes: Array.from(clubSyncVerifiedScopeKeys),
    incompleteScoutingPull: lastPulledScoutingDocIncomplete,
    incompleteRosterTeams: Array.from(lastPulledIncompleteRosterTeams),
    incompleteShardLock: incompleteCloudShardLock,
    cachedCloudScoutingCount: lastPulledCloudScoutingItems.length,
    recoveryLocked: isControlledRecoveryInProgress(),
  };
}

function safeParseJsonArray(raw: string | null): any[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function safeSetLocalStorageItem(key: string, value: string): boolean {
  if (typeof localStorage === 'undefined') return false;
  try {
    localStorage.setItem(key, value);
    return true;
  } catch (err) {
    console.warn(`Notice writing localStorage key "${key}" (continuing with IndexedDB):`, err);
    return false;
  }
}

function compactScoutingPlayerForStorageMirror(player: any): any {
  if (!player || typeof player !== 'object') return player;
  const { attributes: _attrs, ...rest } = player;
  const rawFoto = typeof rest.foto_url === 'string' ? rest.foto_url : '';
  return {
    ...rest,
    foto_url: rawFoto.startsWith('data:') ? '' : rawFoto,
  };
}

function safeMirrorScoutingPlayersToLocalStorage(players: any[]): {
  written: boolean;
  compacted: boolean;
} {
  if (typeof localStorage === 'undefined') {
    return { written: false, compacted: false };
  }
  const fullJson = JSON.stringify(players);
  try {
    localStorage.setItem('ud_lapoveda_table_players', fullJson);
    return { written: true, compacted: false };
  } catch (err) {
    console.warn(
      'localStorage quota exceeded for ud_lapoveda_table_players; retaining full snapshot in IndexedDB and writing compacted mirror:',
      err
    );
  }

  try {
    const compacted = players.map(compactScoutingPlayerForStorageMirror);
    localStorage.setItem('ud_lapoveda_table_players', JSON.stringify(compacted));
    return { written: true, compacted: true };
  } catch (compactErr) {
    console.warn(
      'Compact localStorage mirror skipped due to quota; IndexedDB holds full scouting snapshot:',
      compactErr
    );
    return { written: false, compacted: true };
  }
}

function getSyncRecordUpdatedMs(record: any): number {
  if (!record || typeof record !== 'object') return 0;
  if (typeof record._updatedAtMs === 'number' && Number.isFinite(record._updatedAtMs)) {
    return record._updatedAtMs;
  }
  const updated = record.updated_at ? Date.parse(String(record.updated_at)) : NaN;
  if (Number.isFinite(updated)) return updated;
  const updatedAlt = record.updatedAt ? Date.parse(String(record.updatedAt)) : NaN;
  if (Number.isFinite(updatedAlt)) return updatedAlt;
  const created = record.created_at ? Date.parse(String(record.created_at)) : NaN;
  if (Number.isFinite(created)) return created;
  return 0;
}

function combineScoutingSourcesForMerge(primaryItems: any[], secondaryItems: any[]): any[] {
  const byId = new Map<string, any>();

  const upsert = (item: any, allowOverwriteOnTie: boolean) => {
    if (!item || typeof item !== 'object' || !item.id) return;
    const id = String(item.id);
    const existing = byId.get(id);
    if (!existing) {
      byId.set(id, { ...item });
      return;
    }

    const existingTs = getSyncRecordUpdatedMs(existing);
    const incomingTs = getSyncRecordUpdatedMs(item);
    const incomingWins = incomingTs > existingTs || (incomingTs === existingTs && allowOverwriteOnTie);
    const winner = incomingWins ? item : existing;
    const fallback = incomingWins ? existing : item;

    const winnerFoto = typeof winner.foto_url === 'string' ? winner.foto_url.trim() : '';
    const fallbackFoto = typeof fallback.foto_url === 'string' ? fallback.foto_url.trim() : '';
    const mergedAttributes =
      Array.isArray(winner.attributes) && winner.attributes.length > 0
        ? winner.attributes
        : Array.isArray(fallback.attributes) && fallback.attributes.length > 0
          ? fallback.attributes
          : winner.attributes ?? fallback.attributes;

    const baseMerged = mergePlayerRecordFieldsPreservingValidValues(winner, fallback);
    byId.set(id, {
      ...baseMerged,
      ...(winnerFoto || fallbackFoto ? { foto_url: winnerFoto || fallbackFoto } : {}),
      ...(mergedAttributes !== undefined ? { attributes: mergedAttributes } : {}),
    });
  };

  for (const item of Array.isArray(primaryItems) ? primaryItems : []) {
    upsert(item, true);
  }
  for (const item of Array.isArray(secondaryItems) ? secondaryItems : []) {
    upsert(item, false);
  }

  return Array.from(byId.values());
}

function isScoutingRecordInDeletedList(player: any, deletedIds: string[]): boolean {
  if (!player || !Array.isArray(deletedIds) || deletedIds.length === 0) return false;
  const deletedSet = new Set(deletedIds.map((v) => String(v || '').trim().toLowerCase()).filter(Boolean));
  const pId = String(player.id || '').trim().toLowerCase();
  const cleanN = String(player.nombre || '').trim();
  const cleanA = String(player.apellidos || '').trim();
  const norm = normalizePlayerNameKey(cleanN, cleanA);
  const simple = `${cleanN} ${cleanA}`.trim().toLowerCase();
  return Boolean((pId && deletedSet.has(pId)) || (norm && deletedSet.has(norm)) || (simple && deletedSet.has(simple)));
}

function ensureHashCacheSyncedWithStorage(): void {
  const currentStorage = typeof localStorage !== 'undefined' ? localStorage : null;
  if (lastHashStorageRef !== currentStorage) {
    syncedClubDocHashCache.clear();
    knownCloudChunkPartsByBaseId.clear();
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
  knownCloudChunkPartsByBaseId.clear();
  clubSyncVerifiedUserKey = null;
  clubSyncPullVerified = false;
  clubSyncPullFailed = false;
  clubSyncVerifiedScopeKeys.clear();
  lastPulledCloudScoutingItems = [];
  lastPulledCloudScoutingSyncedAtMs = 0;
  lastPulledCloudScoutingAttrs = [];
  lastPulledScoutingDocIncomplete = false;
  lastPulledIncompleteRosterTeams.clear();
  incompleteCloudShardLock = false;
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
  inFlightSessionSyncPromise = null;
  inFlightSessionSyncKey = null;
  inFlightFullSyncPromise = null;
  inFlightFullSyncDirection = null;
  syncSerialQueue = Promise.resolve();
  controlledRecoveryLockCount = 0;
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

const SAFE_FIRESTORE_SYNC_DOC_UTF8_BYTES = 750_000;
const CHUNK_PACK_TARGET_UTF8_BYTES = 700_000;
const HARD_FIRESTORE_SYNC_DOC_UTF8_BYTES = 920_000;
const FIRESTORE_DOC_RECORD_OVERHEAD_BYTES = 4_096;
const utf8Encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

export function measureUtf8ByteLength(value: unknown): number {
  try {
    const json = JSON.stringify(value) ?? '';
    return utf8Encoder ? utf8Encoder.encode(json).length : json.length * 2;
  } catch {
    return HARD_FIRESTORE_SYNC_DOC_UTF8_BYTES + 1;
  }
}

function estimateClubSyncRecordUtf8Bytes(params: {
  id: string;
  module: ClubModuleId;
  category: string;
  team: string;
  payload: Record<string, any>;
  updatedBy: string;
}): number {
  return (
    measureUtf8ByteLength({
      id: params.id,
      module: params.module,
      category: params.category,
      team: params.team,
      payload: params.payload,
      updatedBy: params.updatedBy,
      updatedAt: '2026-12-31T00:00:00.000Z',
    }) + FIRESTORE_DOC_RECORD_OVERHEAD_BYTES
  );
}

function cleanRosterItemsPreservingPhotos(rawRoster: any[]): any[] {
  return (Array.isArray(rawRoster) ? rawRoster : []).filter(
    (p) => p && typeof p === 'object' && String(p.nombre || '').trim()
  );
}

function computePayloadDigestForHash(payload: Record<string, any>): string {
  const items = payload?.items;
  const deletedPlayers =
    Array.isArray(payload?.deletedPlayers) && payload.deletedPlayers.length > 0
      ? payload.deletedPlayers
      : undefined;
  const deletedScoutingPlayers =
    Array.isArray(payload?.deletedScoutingPlayers) && payload.deletedScoutingPlayers.length > 0
      ? payload.deletedScoutingPlayers
      : undefined;
  const chunkCount = Number(payload?.chunkCount || 0);
  const isChunked = chunkCount > 1 || Boolean(payload?.parentDocId);

  if (!deletedPlayers && !deletedScoutingPlayers && !isChunked) {
    return computeSyncContentHash(items);
  }
  return computeSyncContentHash({
    items,
    ...(deletedPlayers ? { deletedPlayers } : {}),
    ...(deletedScoutingPlayers ? { deletedScoutingPlayers } : {}),
    ...(isChunked
      ? {
          chunkIndex: Number(payload?.chunkIndex || 0),
          chunkCount,
          syncBatchId: String(payload?.syncBatchId || ''),
          ...(payload?.parentDocId ? { parentDocId: String(payload.parentDocId) } : {}),
        }
      : {}),
  });
}

export async function upsertClubSyncDoc(params: {
  id: string;
  module: ClubModuleId;
  category: string;
  team: string;
  items: any;
  extraPayload?: Record<string, any>;
}): Promise<boolean> {
  const currentUser = activeClubSyncDriver.getCurrentUser();
  if (!currentUser || !currentUser.emailVerified) return false;
  const docId = sanitizeDocId(params.id);

  const safeItems = stripUndefinedDeep(params.items);
  const safeExtra = params.extraPayload ? stripUndefinedDeep(params.extraPayload) : {};
  const safePayload: Record<string, any> = {
    ...safeExtra,
    items: safeItems,
    syncedAtMs: Date.now(),
  };

  ensureHashCacheSyncedWithStorage();
  const nextHash = computePayloadDigestForHash(safePayload);
  if (syncedClubDocHashCache.get(docId) === nextHash) {
    return false;
  }

  const updatedBy = (currentUser.email || '').toLowerCase().slice(0, 254);
  const category = params.category.slice(0, 80);
  const team = params.team.slice(0, 80);

  // Measure real UTF-8 bytes of the full Firestore document before writing
  const fullRecordBytes = estimateClubSyncRecordUtf8Bytes({
    id: docId,
    module: params.module,
    category,
    team,
    payload: safePayload,
    updatedBy,
  });
  if (fullRecordBytes > HARD_FIRESTORE_SYNC_DOC_UTF8_BYTES) {
    console.warn(
      `Skipping /club_sync/${docId} upload because UTF-8 document size (${fullRecordBytes} bytes) approaches 1 MiB limit.`
    );
    return false;
  }

  const record = {
    id: docId,
    module: params.module,
    category,
    team,
    payload: safePayload,
    updatedBy,
    updatedAt: serverTimestamp(),
  };

  await activeClubSyncDriver.writeClubSyncDoc(docId, record);
  syncedClubDocHashCache.set(docId, nextHash);
  persistHashCacheToStorage();
  return true;
}

async function upsertShardedClubSyncArrayDoc(params: {
  baseId: string;
  module: ClubModuleId;
  category: string;
  chunkCategory: string;
  team: string;
  items: any[];
  extraPayload?: Record<string, any>;
}): Promise<boolean> {
  const currentUser = activeClubSyncDriver.getCurrentUser();
  if (!currentUser || !currentUser.emailVerified) return false;

  const baseId = sanitizeDocId(params.baseId);
  const updatedBy = (currentUser.email || '').toLowerCase().slice(0, 254);
  const category = params.category.slice(0, 80);
  const chunkCategory = params.chunkCategory.slice(0, 80);
  const team = params.team.slice(0, 80);

  const safeItems = stripUndefinedDeep(Array.isArray(params.items) ? params.items : []);
  const safeExtra = params.extraPayload ? stripUndefinedDeep(params.extraPayload) : {};
  const syncedAtMs = Date.now();

  const singleDocBytes = estimateClubSyncRecordUtf8Bytes({
    id: baseId,
    module: params.module,
    category,
    team,
    payload: {
      ...safeExtra,
      items: safeItems,
      syncedAtMs,
    },
    updatedBy,
  });

  const previousCloudChunkCount = knownCloudChunkPartsByBaseId.get(baseId) || 1;

  if (singleDocBytes <= SAFE_FIRESTORE_SYNC_DOC_UTF8_BYTES) {
    // Neutralize any prior part docs when shrinking back to a single doc (works for SCOUT_EDITOR via update)
    let wroteAny = false;
    for (let k = 1; k < previousCloudChunkCount; k++) {
      const partId = sanitizeDocId(`${baseId}_part_${k}`);
      if (partId === baseId) continue;
      const cleared = await upsertClubSyncDoc({
        id: partId,
        module: params.module,
        category: chunkCategory,
        team,
        items: [],
        extraPayload: {
          parentDocId: baseId,
          syncBatchId: 'unsharded',
          chunkIndex: k,
          chunkCount: 1,
        },
      });
      if (cleared) wroteAny = true;
    }

    const primaryWrote = await upsertClubSyncDoc({
      id: baseId,
      module: params.module,
      category,
      team,
      items: safeItems,
      extraPayload: safeExtra,
    });
    knownCloudChunkPartsByBaseId.set(baseId, 1);
    return primaryWrote || wroteAny;
  }

  // Build deterministic sharded chunks preserving ALL base64 photos intact
  const fullBatchHash = computeSyncContentHash({
    items: safeItems,
    ...(Array.isArray(safeExtra.deletedPlayers) && safeExtra.deletedPlayers.length > 0
      ? { deletedPlayers: safeExtra.deletedPlayers }
      : {}),
    ...(Array.isArray(safeExtra.deletedScoutingPlayers) && safeExtra.deletedScoutingPlayers.length > 0
      ? { deletedScoutingPlayers: safeExtra.deletedScoutingPlayers }
      : {}),
  });
  const syncBatchId = `b_${fullBatchHash}`;

  const chunks: any[][] = [[]];
  let idx = 0;

  // Pack chunk 0 within budget (carrying safeExtra such as deletedPlayers and authoritative)
  while (idx < safeItems.length) {
    const item = safeItems[idx];
    const candidateItems = [...chunks[0], item];
    const candidateBytes = estimateClubSyncRecordUtf8Bytes({
      id: baseId,
      module: params.module,
      category,
      team,
      payload: {
        ...safeExtra,
        syncBatchId,
        chunkIndex: 0,
        chunkCount: 99,
        items: candidateItems,
        syncedAtMs,
      },
      updatedBy,
    });
    if (candidateBytes <= CHUNK_PACK_TARGET_UTF8_BYTES) {
      chunks[0].push(item);
      idx++;
    } else {
      break;
    }
  }

  // Pack remaining items into subsequent shard chunks (_part_1, _part_2, ...)
  while (idx < safeItems.length) {
    const chunkIdx = chunks.length;
    const partId = sanitizeDocId(`${baseId}_part_${chunkIdx}`);
    const chunkItems: any[] = [];

    while (idx < safeItems.length) {
      const item = safeItems[idx];
      const candidateItems = [...chunkItems, item];
      const candidateBytes = estimateClubSyncRecordUtf8Bytes({
        id: partId,
        module: params.module,
        category: chunkCategory,
        team,
        payload: {
          parentDocId: baseId,
          syncBatchId,
          chunkIndex: chunkIdx,
          chunkCount: 99,
          items: candidateItems,
          syncedAtMs,
        },
        updatedBy,
      });
      if (candidateBytes <= CHUNK_PACK_TARGET_UTF8_BYTES || chunkItems.length === 0) {
        if (candidateBytes > HARD_FIRESTORE_SYNC_DOC_UTF8_BYTES && chunkItems.length === 0) {
          console.warn(
            `Single player record in ${partId} exceeds hard UTF-8 doc threshold (${candidateBytes} bytes); omitting heavy attributes.`
          );
          const { attributes: _attrs, ...compactSingleItem } = item || {};
          chunkItems.push(compactSingleItem);
        } else {
          chunkItems.push(item);
        }
        idx++;
        if (candidateBytes > CHUNK_PACK_TARGET_UTF8_BYTES) {
          break;
        }
      } else {
        break;
      }
    }
    chunks.push(chunkItems);
  }

  const chunkCount = chunks.length;
  let wroteAny = false;

  // Write shard chunks 1..N-1 first
  for (let k = 1; k < chunkCount; k++) {
    const partId = sanitizeDocId(`${baseId}_part_${k}`);
    const wrote = await upsertClubSyncDoc({
      id: partId,
      module: params.module,
      category: chunkCategory,
      team,
      items: chunks[k],
      extraPayload: {
        parentDocId: baseId,
        syncBatchId,
        chunkIndex: k,
        chunkCount,
      },
    });
    if (wrote) wroteAny = true;
  }

  // Clear obsolete tail chunks if roster shrank from a prior upload
  for (let k = chunkCount; k < previousCloudChunkCount; k++) {
    const partId = sanitizeDocId(`${baseId}_part_${k}`);
    const cleared = await upsertClubSyncDoc({
      id: partId,
      module: params.module,
      category: chunkCategory,
      team,
      items: [],
      extraPayload: {
        parentDocId: baseId,
        syncBatchId,
        chunkIndex: k,
        chunkCount,
      },
    });
    if (cleared) wroteAny = true;
  }

  // Write header chunk 0 last so readers only adopt the new batch once all parts exist
  const headerWrote = await upsertClubSyncDoc({
    id: baseId,
    module: params.module,
    category,
    team,
    items: chunks[0],
    extraPayload: {
      ...safeExtra,
      syncBatchId,
      chunkIndex: 0,
      chunkCount,
    },
  });
  if (headerWrote) wroteAny = true;

  knownCloudChunkPartsByBaseId.set(baseId, chunkCount);
  return wroteAny;
}

export async function writeControlledRecoveryScoutingMasterByAdmin(params: {
  items: any[];
  deletedScoutingPlayers?: string[];
  previousCloudChunkCount?: number;
}): Promise<{ wrote: boolean; chunkCount: number }> {
  const currentUser = activeClubSyncDriver.getCurrentUser();
  if (!currentUser || !currentUser.emailVerified || !isStrictAdminEmail(currentUser.email)) {
    throw new Error('Permiso denegado: solo el administrador principal verificado puede escribir scouting_players_master en recuperación controlada.');
  }

  if (typeof params.previousCloudChunkCount === 'number' && params.previousCloudChunkCount >= 1) {
    knownCloudChunkPartsByBaseId.set('scouting_players_master', params.previousCloudChunkCount);
  }

  const cleanDeleted = Array.isArray(params.deletedScoutingPlayers)
    ? Array.from(new Set(params.deletedScoutingPlayers.filter(Boolean)))
    : [];

  const wrote = await upsertShardedClubSyncArrayDoc({
    baseId: 'scouting_players_master',
    module: 'scouting',
    category: 'scouting_players',
    chunkCategory: 'scouting_players_chunk',
    team: 'ALL',
    items: params.items,
    ...(cleanDeleted.length > 0
      ? { extraPayload: { deletedScoutingPlayers: cleanDeleted } }
      : {}),
  });

  lastPulledCloudScoutingItems = (Array.isArray(params.items) ? params.items : []).map((p) =>
    p && typeof p === 'object' ? { ...p } : p
  );
  lastPulledCloudScoutingSyncedAtMs = Date.now();
  lastPulledScoutingDocIncomplete = false;

  return {
    wrote,
    chunkCount: knownCloudChunkPartsByBaseId.get('scouting_players_master') || 1,
  };
}

export async function writeControlledCleanupTeamRosterByAdmin(params: {
  team: string;
  items: any[];
  deletedPlayers?: DeletedPlayerTombstone[];
  authoritative?: boolean;
  previousCloudChunkCount?: number;
}): Promise<{ wrote: boolean; chunkCount: number }> {
  const currentUser = activeClubSyncDriver.getCurrentUser();
  if (!currentUser || !currentUser.emailVerified || !isStrictAdminEmail(currentUser.email)) {
    throw new Error(
      'Permiso denegado: solo el administrador principal verificado puede escribir rosters en limpieza controlada.'
    );
  }

  const slug = sanitizeDocId(params.team.toLowerCase());
  const baseId = `roster_${slug}`;
  if (typeof params.previousCloudChunkCount === 'number' && params.previousCloudChunkCount >= 1) {
    knownCloudChunkPartsByBaseId.set(baseId, params.previousCloudChunkCount);
  }

  const cleanDeleted = normalizeDeletedPlayerTombstones(params.deletedPlayers || []);
  const cleanItems = cleanRosterItemsPreservingPhotos(Array.isArray(params.items) ? params.items : []);

  const wrote = await upsertShardedClubSyncArrayDoc({
    baseId,
    module: 'gestion-equipo',
    category: 'team_roster',
    chunkCategory: 'team_roster_chunk',
    team: params.team,
    items: cleanItems,
    extraPayload: {
      authoritative: Boolean(params.authoritative),
      ...(cleanDeleted.length > 0 ? { deletedPlayers: cleanDeleted } : {}),
    },
  });

  return {
    wrote,
    chunkCount: knownCloudChunkPartsByBaseId.get(baseId) || 1,
  };
}

export async function writeControlledCleanupClubSyncCategoryDocByAdmin(params: {
  docId: string;
  module: 'gestion-equipo' | 'needs';
  category: 'team_sessions' | 'team_gameplans' | 'team_matches' | 'club_needs';
  team: string;
  items: any[];
}): Promise<boolean> {
  const currentUser = activeClubSyncDriver.getCurrentUser();
  if (!currentUser || !currentUser.emailVerified || !isStrictAdminEmail(currentUser.email)) {
    throw new Error(
      'Permiso denegado: solo el administrador principal verificado puede limpiar documentos auxiliares en Firestore.'
    );
  }

  return await upsertClubSyncDoc({
    id: params.docId,
    module: params.module,
    category: params.category,
    team: params.team,
    items: Array.isArray(params.items) ? params.items : [],
  });
}

async function runSyncAllClubDataInternal(
  options?: ClubSyncOptions
): Promise<{ pushed: number; pulled: number; pullFailed?: boolean }> {
  if (isControlledRecoveryInProgress()) {
    return { pushed: 0, pulled: 0 };
  }

  const currentUser = activeClubSyncDriver.getCurrentUser();
  if (!currentUser || !currentUser.emailVerified) {
    return { pushed: 0, pulled: 0 };
  }

  const cleanEmail = (currentUser.email || '').trim().toLowerCase();
  const userSessionKey = `${currentUser.uid}:${cleanEmail}`;
  if (clubSyncVerifiedUserKey !== userSessionKey) {
    clubSyncVerifiedUserKey = userSessionKey;
    clubSyncPullVerified = false;
    clubSyncPullFailed = false;
    incompleteCloudShardLock = false;
    lastPulledScoutingDocIncomplete = false;
    lastPulledIncompleteRosterTeams.clear();
    clubSyncVerifiedScopeKeys.clear();
  }

  let isAdmin = isStrictAdminEmail(cleanEmail);
  let allowedModules: ClubModuleId[] = [];
  if (isAdmin) {
    allowedModules = CLUB_MODULES.map((m) => m.id);
  } else if (isStrictAlejandroEmail(cleanEmail)) {
    const cfg = await activeClubSyncDriver.getAlejandroAccessConfig();
    if (!cfg.active || cfg.uid !== currentUser.uid) {
      return { pushed: 0, pulled: 0 };
    }
    allowedModules = cfg.allowedModules;
  } else if (activeClubSyncDriver.getClubUserAccessByEmail) {
    const clubCfg = await activeClubSyncDriver.getClubUserAccessByEmail(cleanEmail);
    if (!clubCfg || !clubCfg.active || !clubCfg.uidLocked || clubCfg.uid !== currentUser.uid) {
      return { pushed: 0, pulled: 0 };
    }
    if (clubCfg.role === 'ADMIN') {
      isAdmin = true;
      allowedModules = CLUB_MODULES.map((m) => m.id);
    } else {
      allowedModules = clubCfg.allowedModules;
    }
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

  const requestedVerificationKeys: string[] = [];
  if (!scopesSet && !teamFilterSet) {
    requestedVerificationKeys.push('__FULL__');
  } else if (!scopesSet) {
    Array.from(teamFilterSet || []).forEach((t) => requestedVerificationKeys.push(`team:${t}`));
  } else {
    Array.from(scopesSet).forEach((s) => {
      if ((s === 'rosters' || s === 'sessions' || s === 'matches' || s === 'plans') && teamFilterSet) {
        Array.from(teamFilterSet).forEach((t) => requestedVerificationKeys.push(`${s}:${t}`));
      } else {
        requestedVerificationKeys.push(`scope:${s}`);
      }
    });
  }
  const isGlobalFullPull = !scopesSet && !teamFilterSet;

  const isTargetScopeVerified =
    clubSyncPullVerified &&
    !clubSyncPullFailed &&
    !incompleteCloudShardLock &&
    (clubSyncVerifiedScopeKeys.has('__FULL__') ||
      requestedVerificationKeys.every((k) => clubSyncVerifiedScopeKeys.has(k)));

  let pushed = 0;
  let pulled = 0;

  // Guarantee non-destructive pre-sync backups before any cross-device merge
  ensurePreSyncMatchSafetyBackup();
  runTrainingSessionsIsolationAuditAndMigration();
  ensureHashCacheSyncedWithStorage();

  // Always verify Firestore state before any push if target scope/team has not yet succeeded or previously failed
  const mustPullBeforeAction =
    direction === 'pull' ||
    direction === 'bidirectional' ||
    !isTargetScopeVerified ||
    clubSyncPullFailed ||
    incompleteCloudShardLock;

  if (mustPullBeforeAction) {
    try {
      const cloudDocs = await activeClubSyncDriver.fetchClubSyncDocs({
        isAdmin,
        allowedModules,
      });
      const seenDocIds = new Set<string>();
      let incompleteShardsInThisPull = false;
      let scoutingShardFailedInThisPull = false;
      const failedRosterTeamsInThisPull = new Set<string>();

      // Index sharded chunks by baseId + syncBatchId + chunkIndex and record known part counts
      const chunkLookup = new Map<string, Array<{ docId: string; chunkIndex: number; items: any[]; payload: Record<string, any> }>>();
      for (const docSnap of cloudDocs) {
        const d = docSnap.data;
        const mod = d?.module as ClubModuleId;
        if (!d || (!isAdmin && mod && !allowedModules.includes(mod))) continue;
        const cleanDocId = sanitizeDocId(docSnap.id || d.id || '');
        if (cleanDocId) {
          seenDocIds.add(cleanDocId);
          if (d.payload) {
            syncedClubDocHashCache.set(cleanDocId, computePayloadDigestForHash(d.payload));
          }
        }
        if (d.category === 'team_roster_chunk' || d.category === 'scouting_players_chunk') {
          const parentDocId = sanitizeDocId(String(d.payload?.parentDocId || ''));
          const syncBatchId = String(d.payload?.syncBatchId || '');
          const chunkIndex = Number(d.payload?.chunkIndex || 0);
          if (parentDocId) {
            const prevMax = knownCloudChunkPartsByBaseId.get(parentDocId) || 1;
            const partMatch = cleanDocId.match(/_part_(\d+)$/);
            const nextCount = Math.max(
              prevMax,
              Number(d.payload?.chunkCount || 1),
              partMatch ? Number(partMatch[1]) + 1 : chunkIndex + 1
            );
            knownCloudChunkPartsByBaseId.set(parentDocId, nextCount);
          }
          if (parentDocId && syncBatchId && chunkIndex >= 1 && Array.isArray(d.payload?.items)) {
            const mapKey = `${parentDocId}::${syncBatchId}`;
            const list = chunkLookup.get(mapKey) || [];
            list.push({
              docId: cleanDocId,
              chunkIndex,
              items: d.payload.items,
              payload: d.payload,
            });
            chunkLookup.set(mapKey, list);
          }
        }
      }

      const reassembleShardedItems = (
        baseDocId: string,
        payload: Record<string, any>
      ): { items: any[]; complete: boolean; cacheKeys: string[] } => {
        const baseItems = Array.isArray(payload?.items) ? payload.items : [];
        const chunkCount = Number(payload?.chunkCount || 1);
        const syncBatchId = String(payload?.syncBatchId || '');
        const cleanBaseId = sanitizeDocId(baseDocId);
        if (chunkCount <= 1 || !syncBatchId) {
          return { items: baseItems, complete: true, cacheKeys: [cleanBaseId] };
        }
        const batchChunks = chunkLookup.get(`${cleanBaseId}::${syncBatchId}`) || [];
        const byIndex = new Map<number, { docId: string; items: any[] }>();
        batchChunks.forEach((c) => byIndex.set(c.chunkIndex, { docId: c.docId, items: c.items }));

        const combined = [...baseItems];
        const cacheKeys = [cleanBaseId];
        for (let k = 1; k < chunkCount; k++) {
          const found = byIndex.get(k);
          if (!found) {
            return { items: [], complete: false, cacheKeys: [] };
          }
          combined.push(...found.items);
          if (found.docId) cacheKeys.push(found.docId);
        }
        return { items: combined, complete: true, cacheKeys };
      };

      // Collect known team ownership across all other rosters & scouting (with sharded docs reassembled)
      const foreignReferencePlayersByTargetTeam = new Map<string, any[]>();
      const allCloudRosterPlayersByTeam = new Map<string, any[]>();
      let cachedScoutingReference: any[] = [];
      for (const docSnap of cloudDocs) {
        const d = docSnap.data;
        const cleanDocId = sanitizeDocId(docSnap.id || d?.id || '');
        if (d?.category === 'team_roster' && d?.team && Array.isArray(d?.payload?.items)) {
          const assembled = reassembleShardedItems(cleanDocId, d.payload);
          if (assembled.complete) {
            allCloudRosterPlayersByTeam.set(
              String(d.team),
              assembled.items.map((p: any) => ({ ...p, equipo_asignado: p?.equipo_asignado || d.team }))
            );
          } else {
            incompleteShardsInThisPull = true;
            failedRosterTeamsInThisPull.add(String(d.team));
          }
        } else if (d?.category === 'scouting_players' && Array.isArray(d?.payload?.items)) {
          const assembled = reassembleShardedItems(cleanDocId, d.payload);
          if (assembled.complete) {
            cachedScoutingReference = assembled.items;
          } else {
            incompleteShardsInThisPull = true;
            scoutingShardFailedInThisPull = true;
          }
        }
      }

      const buildForeignRefsForTeam = (targetTeam: string): any[] => {
        if (foreignReferencePlayersByTargetTeam.has(targetTeam)) {
          return foreignReferencePlayersByTargetTeam.get(targetTeam)!;
        }
        const refs: any[] = [];
        const targetUpper = targetTeam.trim().toUpperCase();
        allCloudRosterPlayersByTeam.forEach((plist, tName) => {
          if (tName.trim().toUpperCase() !== targetUpper) {
            refs.push(...plist);
          }
        });
        if (typeof localStorage !== 'undefined') {
          for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (isTeamRosterStorageKey(k)) {
              const otherTeam = k!.replace('team_roster_', '').trim();
              if (otherTeam && otherTeam.toUpperCase() !== targetUpper) {
                try {
                  const raw = localStorage.getItem(k!);
                  const arr = raw ? JSON.parse(raw) : [];
                  if (Array.isArray(arr)) {
                    arr.forEach((p) => {
                      if (p && typeof p === 'object') {
                        refs.push({ ...p, equipo_asignado: p.equipo_asignado || otherTeam });
                      }
                    });
                  }
                } catch {}
              }
            }
          }
        }
        cachedScoutingReference.forEach((p) => {
          if (p && typeof p === 'object' && p.equipo_asignado) refs.push(p);
        });
        try {
          getScoutingLocalPlayers().forEach((p) => {
            if (p && typeof p === 'object' && p.equipo_asignado) refs.push(p);
          });
        } catch {}
        foreignReferencePlayersByTargetTeam.set(targetTeam, refs);
        return refs;
      };

      for (const docSnap of cloudDocs) {
        const data = docSnap.data;
        const mod = data.module as ClubModuleId;
        if (!isAdmin && !allowedModules.includes(mod)) continue;
        if (data.category === 'team_roster_chunk' || data.category === 'scouting_players_chunk') {
          continue;
        }

        const items = data.payload?.items;
        if (items === undefined) continue;

        const cleanDocId = sanitizeDocId(docSnap.id || data.id || '');

        if (data.category === 'scouting_players' && Array.isArray(items) && hasScope('scouting')) {
          const assembled = reassembleShardedItems(cleanDocId || 'scouting_players_master', data.payload);
          if (!assembled.complete) {
            syncedClubDocHashCache.delete(cleanDocId || 'scouting_players_master');
            lastPulledScoutingDocIncomplete = true;
            scoutingShardFailedInThisPull = true;
            incompleteShardsInThisPull = true;
            console.warn('Skipping partial sharded scouting_players_master batch until all chunks arrive; PUSH blocked.');
            continue;
          }

          lastPulledScoutingDocIncomplete = false;
          const cloudSyncedAtMs = Number(data.payload?.syncedAtMs || 0);
          lastPulledCloudScoutingItems = assembled.items.map((p: any) =>
            p && typeof p === 'object' ? { ...p } : p
          );
          lastPulledCloudScoutingSyncedAtMs = cloudSyncedAtMs;

          const existingRaw = typeof localStorage !== 'undefined' ? localStorage.getItem('ud_lapoveda_table_players') : null;
          const existing: any[] = safeParseJsonArray(existingRaw);
          await ensureScoutingPlayersHydrated().catch(() => []);
          const localScouting: any[] = getScoutingLocalPlayers();

          const cloudDeletedIds: string[] = Array.isArray(data.payload?.deletedScoutingPlayers)
            ? data.payload.deletedScoutingPlayers
            : [];
          const mergedDeletedIds = Array.from(new Set([...getScoutingDeletedList(), ...cloudDeletedIds]));
          if (mergedDeletedIds.length > 0) {
            saveScoutingDeletedList(mergedDeletedIds);
          }

          const mergedPlayers = mergeScoutingPlayerRecords({
            cloudItems: assembled.items,
            localItems: combineScoutingSourcesForMerge(localScouting, existing),
            deletedIds: mergedDeletedIds,
            cloudSyncedAtMs,
          });
          if (mergedPlayers.length > 0 || existingRaw !== null) {
            // 1. Always save complete records (with base64 photos & attributes) to IndexedDB FIRST
            const shouldSaveIdb =
              mergedPlayers.length !== localScouting.length ||
              cloudSyncedAtMs > 0 ||
              computeSyncContentHash(mergedPlayers) !== computeSyncContentHash(localScouting);
            const idbResult = shouldSaveIdb
              ? await saveScoutingLocalPlayers(mergedPlayers as any).catch((err) => {
                  console.warn('Notice saving scouting players to IndexedDB:', err);
                  return { ok: false, persistedToIdb: false };
                })
              : { ok: true, persistedToIdb: true };

            // 2. Mirror to localStorage safely so QuotaExceededError never aborts the pull or IDB save
            const mirrorRes = safeMirrorScoutingPlayersToLocalStorage(mergedPlayers);
            const changedLocal =
              computeSyncContentHash(mergedPlayers) !== computeSyncContentHash(existing) ||
              (!mirrorRes.written && Boolean(idbResult?.ok)) ||
              mirrorRes.compacted;
            if (changedLocal && typeof window !== 'undefined') {
              window.dispatchEvent(new CustomEvent(SCOUTING_PLAYERS_UPDATED_EVENT));
              window.dispatchEvent(new CustomEvent('player-updated'));
            }
            pulled++;
          }
        } else if (data.category === 'scouting_attributes' && Array.isArray(items) && hasScope('scouting')) {
          lastPulledCloudScoutingAttrs = items.map((r: any) => (r && typeof r === 'object' ? { ...r } : r));
          const existingRaw =
            typeof localStorage !== 'undefined'
              ? localStorage.getItem('ud_lapoveda_table_player_attributes')
              : null;
          const existing: any[] = safeParseJsonArray(existingRaw);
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
            const nextAttrJson = JSON.stringify(mergedAttrs);
            const changedAttrs = nextAttrJson !== existingRaw;
            safeSetLocalStorageItem('ud_lapoveda_table_player_attributes', nextAttrJson);
            if (changedAttrs && typeof window !== 'undefined') {
              window.dispatchEvent(new CustomEvent(SCOUTING_PLAYERS_UPDATED_EVENT));
              window.dispatchEvent(new CustomEvent('player-updated'));
            }
            pulled++;
          }
        } else if (data.category === 'club_needs' && Array.isArray(items) && hasScope('needs')) {
          const needsJson = JSON.stringify(items);
          safeSetLocalStorageItem('ud_lapoveda_needs_backup', needsJson);
          safeSetLocalStorageItem('ud_lapoveda_table_needs', needsJson);
          pulled++;
        } else if (data.category === 'club_coaches' && Array.isArray(items) && hasScope('coaches')) {
          const coachesJson = JSON.stringify(items);
          safeSetLocalStorageItem('ud_lapoveda_coaches_backup', coachesJson);
          safeSetLocalStorageItem('ud_lapoveda_table_coaches', coachesJson);
          pulled++;
        } else if (
          data.category === 'team_roster' &&
          data.team &&
          Array.isArray(items) &&
          hasScope('rosters') &&
          (!teamFilterSet || teamFilterSet.has(data.team))
        ) {
          const assembled = reassembleShardedItems(cleanDocId || `roster_${sanitizeDocId(data.team.toLowerCase())}`, data.payload);
          if (!assembled.complete) {
            syncedClubDocHashCache.delete(cleanDocId);
            lastPulledIncompleteRosterTeams.add(String(data.team));
            failedRosterTeamsInThisPull.add(String(data.team));
            incompleteShardsInThisPull = true;
            console.warn(`Skipping partial sharded roster batch for ${data.team} until all chunks arrive; PUSH blocked.`);
            continue;
          }

          const key = `team_roster_${data.team}`;
          const localRaw = typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
          const localArr: any[] = safeParseJsonArray(localRaw);

          const cloudDeleted = normalizeDeletedPlayerTombstones(data.payload?.deletedPlayers);
          const localDeleted = getTeamRosterDeletedTombstones(data.team);
          const mergedDeleted = mergeDeletedPlayerTombstones(localDeleted, cloudDeleted);
          if (mergedDeleted.length > 0) {
            saveTeamRosterDeletedTombstones(data.team, mergedDeleted);
          }

          const cloudSyncedAtMs = Number(data.payload?.syncedAtMs || 0);
          const isCloudAuthoritative = Boolean(data.payload?.authoritative);
          const mergedRoster = mergeTeamRosterRecords({
            cloudItems: assembled.items,
            localItems: Array.isArray(localArr) ? localArr : [],
            deletedPlayers: mergedDeleted,
            teamName: data.team,
            cloudSyncedAtMs,
            isCloudAuthoritative,
            knownForeignReferencePlayers: buildForeignRefsForTeam(data.team),
          });

          setTeamRosterCloudMeta({
            team: data.team,
            authoritative: isCloudAuthoritative,
            cloudSyncedAtMs,
            updatedAt: new Date().toISOString(),
          });

          if (mergedRoster.length > 0 || isCloudAuthoritative || mergedDeleted.length > 0) {
            const nextJson = JSON.stringify(mergedRoster);
            if (localRaw !== nextJson) {
              safeSetLocalStorageItem(key, nextJson);
              if (typeof window !== 'undefined') {
                window.dispatchEvent(new CustomEvent('player-updated', { detail: { team: data.team } }));
              }
            }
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
          const localDelRaw = typeof localStorage !== 'undefined' ? localStorage.getItem(delKey) : null;
          const localDelList: DeletedSessionTombstone[] = safeParseJsonArray(localDelRaw);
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
          safeSetLocalStorageItem(delKey, JSON.stringify(mergedTombstones));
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
          const localRaw = typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
          const localArr: any[] = safeParseJsonArray(localRaw);
          const deletedRaw =
            typeof localStorage !== 'undefined'
              ? localStorage.getItem(`team_deleted_sessions_${data.team}`)
              : null;
          const deletedList: DeletedSessionTombstone[] = safeParseJsonArray(deletedRaw);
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
            safeSetLocalStorageItem(key, JSON.stringify(mergedSessions));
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
          const localRaw = typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
          const localArr = safeParseJsonArray(localRaw);
          const deletedIds = getDeletedMatchIdsForTeam(data.team);
          const merged = mergeMatchRecords(
            items,
            Array.isArray(localArr) ? localArr : [],
            deletedIds
          );
          if (merged.length > 0) {
            safeSetLocalStorageItem(key, JSON.stringify(merged));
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
          const localRaw = typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
          const localArr = safeParseJsonArray(localRaw);
          const deletedPlanIds = getDeletedPlanIdsForTeam(data.team);
          const merged = mergeMatchPlanRecords(
            items,
            Array.isArray(localArr) ? localArr : [],
            deletedPlanIds
          );
          if (merged.length > 0) {
            safeSetLocalStorageItem(key, JSON.stringify(merged));
            pulled++;
          }
        } else if (
          data.category === 'competitions_config' &&
          items &&
          typeof items === 'object' &&
          hasScope('competitions')
        ) {
          const key = 'club_teams_competition_configs_v2';
          const localRaw = typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
          let localMap: Record<string, any> = {};
          try {
            localMap = localRaw ? JSON.parse(localRaw) : {};
          } catch {
            localMap = {};
          }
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

            safeSetLocalStorageItem(key, JSON.stringify(storageMap));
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

      if (scoutingShardFailedInThisPull) {
        lastPulledScoutingDocIncomplete = true;
      }
      failedRosterTeamsInThisPull.forEach((t) => lastPulledIncompleteRosterTeams.add(t));

      if (incompleteShardsInThisPull) {
        incompleteCloudShardLock = true;
        clubSyncPullFailed = true;
        clubSyncPullVerified = false;
        clubSyncVerifiedScopeKeys.clear();
        console.warn('Pull from /club_sync had incomplete sharded documents; blocking subsequent push until a full global pull completes.');
        return { pushed: 0, pulled, pullFailed: true };
      }

      if (incompleteCloudShardLock && !isGlobalFullPull) {
        clubSyncPullFailed = true;
        clubSyncPullVerified = false;
        clubSyncVerifiedScopeKeys.clear();
        console.warn(
          'Partial /club_sync pull cannot clear an active incomplete-shard PUSH lock; a full global pull is required.'
        );
        return { pushed: 0, pulled, pullFailed: true };
      }

      // Reset shard lock only after a complete, verified global pull (or scope clear when unlocked)
      if (isGlobalFullPull) {
        incompleteCloudShardLock = false;
        lastPulledScoutingDocIncomplete = false;
        lastPulledIncompleteRosterTeams.clear();
      } else {
        if (hasScope('scouting')) {
          lastPulledScoutingDocIncomplete = false;
        }
        if (hasScope('rosters') && !teamFilterSet) {
          lastPulledIncompleteRosterTeams.clear();
        }
      }

      // Mark pull verified ONLY after completing the /club_sync pull cleanly
      clubSyncPullVerified = true;
      clubSyncPullFailed = false;
      requestedVerificationKeys.forEach((k) => clubSyncVerifiedScopeKeys.add(k));
    } catch (err) {
      clubSyncPullFailed = true;
      clubSyncPullVerified = false;
      clubSyncVerifiedScopeKeys.clear();
      console.warn('Pull from /club_sync failed; blocking subsequent push to protect cloud data:', err);
      return { pushed: 0, pulled, pullFailed: true };
    }
  }

  // Block PUSH unless this session has verified it holds the latest complete Firestore snapshot
  if (
    (direction === 'push' || direction === 'bidirectional') &&
    (!clubSyncPullVerified ||
      clubSyncPullFailed ||
      incompleteCloudShardLock ||
      lastPulledScoutingDocIncomplete ||
      lastPulledIncompleteRosterTeams.size > 0)
  ) {
    return { pushed: 0, pulled, pullFailed: true };
  }

  // 2. PUSH & BIDIRECTIONAL RECONCILIATION with Firestore (/club_sync, /team_matches, /match_plans)
  if (direction === 'push' || direction === 'pull' || direction === 'bidirectional') {
    try {
      if (
        (direction === 'push' || direction === 'bidirectional') &&
        allowedModules.includes('scouting') &&
        hasScope('scouting')
      ) {
        if (lastPulledScoutingDocIncomplete) {
          console.warn('Blocked scouting_players_master PUSH because prior Firestore download was incomplete.');
        } else {
          const playersData = await activeClubSyncDriver.fetchSupabaseTable('players').catch(() => []);
          const localTablePlayersRaw =
            typeof localStorage !== 'undefined' ? localStorage.getItem('ud_lapoveda_table_players') : null;
          const localTablePlayers: any[] = safeParseJsonArray(localTablePlayersRaw);
          await ensureScoutingPlayersHydrated().catch(() => []);
          const localScoutingPlayers: any[] = getScoutingLocalPlayers();

          const deletedScoutingList = getScoutingDeletedList();
          const combinedCloudScouting = combineScoutingSourcesForMerge(
            lastPulledCloudScoutingItems,
            Array.isArray(playersData) ? playersData : []
          );
          const combinedLocalScouting = combineScoutingSourcesForMerge(
            localScoutingPlayers,
            localTablePlayers
          );

          const combinedPlayers = mergeScoutingPlayerRecords({
            cloudItems: combinedCloudScouting,
            localItems: combinedLocalScouting,
            deletedIds: deletedScoutingList,
            cloudSyncedAtMs: Math.max(lastPulledCloudScoutingSyncedAtMs, Date.now()),
          });

          // Shrinkage guard: never drop a previously pulled non-tombstoned cloud record
          const presentIds = new Set(combinedPlayers.map((p: any) => String(p?.id || '').trim()));
          for (const prevCloud of lastPulledCloudScoutingItems) {
            const prevId = String(prevCloud?.id || '').trim();
            if (!prevId || presentIds.has(prevId)) continue;
            if (!isScoutingRecordInDeletedList(prevCloud, deletedScoutingList)) {
              combinedPlayers.push(prevCloud);
              presentIds.add(prevId);
            }
          }

          if (combinedPlayers.length > 0 || deletedScoutingList.length > 0) {
            if (
              await upsertShardedClubSyncArrayDoc({
                baseId: 'scouting_players_master',
                module: 'scouting',
                category: 'scouting_players',
                chunkCategory: 'scouting_players_chunk',
                team: 'ALL',
                items: combinedPlayers,
                ...(deletedScoutingList.length > 0
                  ? { extraPayload: { deletedScoutingPlayers: deletedScoutingList } }
                  : {}),
              })
            ) {
              pushed++;
              lastPulledCloudScoutingItems = combinedPlayers.map((p: any) =>
                p && typeof p === 'object' ? { ...p } : p
              );
              lastPulledCloudScoutingSyncedAtMs = Date.now();
            }
          }

          const attrData = await activeClubSyncDriver.fetchSupabaseTable('player_attributes').catch(() => []);
          const localAttrsRaw =
            typeof localStorage !== 'undefined'
              ? localStorage.getItem('ud_lapoveda_table_player_attributes')
              : null;
          const localAttrs: any[] = safeParseJsonArray(localAttrsRaw);
          const attrMap = new Map<string, any>();
          const mergeAttrRow = (row: any, preferNewerLocal: boolean) => {
            if (!row || !row.player_id || !row.atributo) return;
            const key = `${row.player_id}::${row.atributo}`;
            const prev = attrMap.get(key);
            if (!prev) {
              attrMap.set(key, row);
              return;
            }
            const nextVal = Number(row.valor) || 0;
            const prevVal = Number(prev.valor) || 0;
            const nextTs = row.updated_at ? Date.parse(row.updated_at) : 0;
            const prevTs = prev.updated_at ? Date.parse(prev.updated_at) : 0;
            if (nextTs > prevTs || (preferNewerLocal && nextTs >= prevTs) || (nextVal > 0 && prevVal === 0)) {
              attrMap.set(key, row);
            }
          };

          lastPulledCloudScoutingAttrs.forEach((row) => mergeAttrRow(row, false));
          (Array.isArray(attrData) ? attrData : []).forEach((row) => mergeAttrRow(row, false));
          localAttrs.forEach((row) => mergeAttrRow(row, true));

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
              lastPulledCloudScoutingAttrs = combinedAttrs.map((r: any) =>
                r && typeof r === 'object' ? { ...r } : r
              );
            }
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
                const deletedPlayers: DeletedPlayerTombstone[] = getTeamRosterDeletedTombstones(team);
                const parsed = rosterRaw ? JSON.parse(rosterRaw) : [];
                if (Array.isArray(parsed) && (parsed.length > 0 || deletedPlayers.length > 0)) {
                  const fullRoster = cleanRosterItemsPreservingPhotos(parsed);
                  const canMarkAuthoritative = Boolean(clubSyncPullVerified && !clubSyncPullFailed);
                  if (
                    await upsertShardedClubSyncArrayDoc({
                      baseId: `roster_${slug}`,
                      module: 'gestion-equipo',
                      category: 'team_roster',
                      chunkCategory: 'team_roster_chunk',
                      team,
                      items: fullRoster,
                      extraPayload: {
                        authoritative: canMarkAuthoritative,
                        ...(deletedPlayers.length > 0 ? { deletedPlayers } : {}),
                      },
                    })
                  ) {
                    pushed++;
                  }
                }
              }

              if (hasScope('sessions')) {
                const sessionsRaw = localStorage.getItem(`team_sessions_${team}`);
                const deletedRaw = localStorage.getItem(`team_deleted_sessions_${team}`);
                const deletedList: DeletedSessionTombstone[] = deletedRaw
                  ? JSON.parse(deletedRaw)
                  : [];

                if (isAdmin && deletedList.length > 0) {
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
                  safeSetLocalStorageItem(`team_matches_${team}`, JSON.stringify(mergedMatches));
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

                  if (isAdmin && deletedMatchIds.size > 0) {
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
                  safeSetLocalStorageItem(`team_gameplans_${team}`, JSON.stringify(mergedPlans));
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

                  if (isAdmin && deletedPlanIds.size > 0) {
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
): Promise<{ pushed: number; pulled: number; pullFailed?: boolean }> {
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
  if (clubSyncPullFailed || incompleteCloudShardLock) return false;
  const currentUser = activeClubSyncDriver.getCurrentUser();
  if (!currentUser || !currentUser.emailVerified) return false;

  try {
    const cleanEmail = (currentUser.email || '').trim().toLowerCase();
    let hasAccess = isStrictAdminEmail(cleanEmail);
    if (!hasAccess && isStrictAlejandroEmail(cleanEmail)) {
      const cfg = await activeClubSyncDriver.getAlejandroAccessConfig();
      hasAccess = Boolean(cfg.active && cfg.uid === currentUser.uid && cfg.allowedModules.includes('estadisticas-rivales'));
    } else if (!hasAccess && activeClubSyncDriver.getClubUserAccessByEmail) {
      const clubCfg = await activeClubSyncDriver.getClubUserAccessByEmail(cleanEmail);
      hasAccess = Boolean(
        clubCfg &&
          clubCfg.active &&
          clubCfg.uidLocked &&
          clubCfg.uid === currentUser.uid &&
          (clubCfg.role === 'ADMIN' || clubCfg.allowedModules.includes('estadisticas-rivales'))
      );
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

/**
 * Suscripción en tiempo real a cambios en `/club_sync` para reflejar altas, bajas
 * y cambios de fotos/plantillas entre Mac, iPad y móviles sin recargar la página.
 */
export function subscribeToClubSyncUpdates(params: {
  email?: string | null;
  role?: Role | null;
  allowedModules?: ClubModuleId[];
}): () => void {
  if (typeof window === 'undefined') return () => {};
  const currentUser = activeClubSyncDriver.getCurrentUser();
  if (!currentUser || !currentUser.emailVerified) return () => {};

  const isAdmin =
    params.role === 'ADMIN' ||
    (params.role as string) === 'admin' ||
    isStrictAdminEmail(params.email || '');
  const validMods = new Set<string>(CLUB_MODULES.map((m) => m.id));
  const allowedModules = Array.isArray(params.allowedModules)
    ? Array.from(new Set(params.allowedModules.filter((m) => validMods.has(String(m)))))
    : [];

  if (!isAdmin && allowedModules.length === 0) {
    return () => {};
  }

  let isFirstSnapshot = true;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  const pendingScopes = new Set<ClubSyncScope>();
  const pendingTeams = new Set<string>();

  const flushPull = () => {
    debounceTimer = null;
    if (isControlledRecoveryInProgress()) return;
    if (pendingScopes.size === 0) return;
    const scopes = Array.from(pendingScopes);
    const teams = Array.from(pendingTeams);
    pendingScopes.clear();
    pendingTeams.clear();

    syncAllClubDataWithFirestore({
      direction: 'pull',
      scopes,
      ...(teams.length > 0 && !scopes.includes('scouting') ? { teams } : {}),
    }).catch(() => {});
  };

  try {
    const clubSyncQueryTarget = isAdmin
      ? collection(db, 'club_sync')
      : query(collection(db, 'club_sync'), where('module', 'in', allowedModules.slice(0, 10)));

    const unsubscribe = onSnapshot(
      clubSyncQueryTarget,
      (snapshot) => {
        if (isFirstSnapshot) {
          isFirstSnapshot = false;
          return;
        }
        if (isControlledRecoveryInProgress()) {
          return;
        }
        let hasRemoteChanges = false;
        ensureHashCacheSyncedWithStorage();

        snapshot.docChanges().forEach((change) => {
          if (change.type === 'removed') return;
          const data = change.doc.data() as Record<string, any> | undefined;
          if (!data || !data.payload) return;
          const mod = data.module as ClubModuleId | undefined;
          if (!isAdmin && mod && !allowedModules.includes(mod)) {
            return;
          }

          const cleanId = sanitizeDocId(change.doc.id || data.id || '');
          const incomingHash = computePayloadDigestForHash(data.payload);
          if (cleanId && syncedClubDocHashCache.get(cleanId) === incomingHash) {
            return;
          }

          hasRemoteChanges = true;
          if ((data.category === 'team_roster' || data.category === 'team_roster_chunk') && data.team) {
            pendingScopes.add('rosters');
            pendingTeams.add(String(data.team));
          } else if (
            data.category === 'scouting_players' ||
            data.category === 'scouting_players_chunk' ||
            data.category === 'scouting_attributes'
          ) {
            pendingScopes.add('scouting');
          } else if (data.category === 'team_sessions' || data.category === 'team_sessions_deleted') {
            pendingScopes.add('sessions');
            if (data.team) pendingTeams.add(String(data.team));
          } else if (data.category === 'team_matches' || data.category === 'team_matches_deleted') {
            pendingScopes.add('matches');
            if (data.team) pendingTeams.add(String(data.team));
          } else if (data.category === 'team_gameplans' || data.category === 'team_plans_deleted') {
            pendingScopes.add('plans');
            if (data.team) pendingTeams.add(String(data.team));
          } else if (data.category === 'competitions_config') {
            pendingScopes.add('competitions');
          } else if (data.category === 'club_needs') {
            pendingScopes.add('needs');
          } else if (data.category === 'club_coaches') {
            pendingScopes.add('coaches');
          }
        });

        if (hasRemoteChanges && pendingScopes.size > 0) {
          if (debounceTimer) clearTimeout(debounceTimer);
          debounceTimer = setTimeout(flushPull, 350);
        }
      },
      () => {
        // Ignore transient permission/offline listener errors safely
      }
    );

    return () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      try {
        unsubscribe();
      } catch {}
    };
  } catch {
    return () => {};
  }
}

