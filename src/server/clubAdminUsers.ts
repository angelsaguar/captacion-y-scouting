import { createClient } from "@supabase/supabase-js";
import type { DecodedIdToken } from "firebase-admin/auth";
import { FieldValue } from "firebase-admin/firestore";
import {
  ADMIN_AUTHORIZED_EMAIL,
  ALEJANDRO_AUTHORIZED_EMAIL,
  CLUB_USERS_COLLECTION,
  EXPECTED_FIREBASE_PROJECT_ID,
  JAVIER_AUTHORIZED_EMAIL,
  authorizeClubRequest,
  clubUserEmailToDocId,
  evaluateDecodedClubToken,
  getAdminFirestoreDb,
  getFirebaseAdminCredentialStatus,
  readClubUserAccessFromFirestore,
  readScoutAccessFromFirestore,
  verifyClubIdToken,
  type AuthorizationResult,
  type ClubApplicationRole,
  type ServerClubUserAccessState,
  type ServerScoutAccessState,
} from "./clubAuth.ts";

const VALID_CLUB_MODULES = [
  "scouting",
  "campograma",
  "needs",
  "gestion-equipo",
  "estadisticas-rivales",
] as const;

const VALID_MODULES_SET = new Set<string>(VALID_CLUB_MODULES);

export type ClubUserSyncStatus =
  | "synced"
  | "pending_supabase"
  | "mismatch"
  | "supabase_not_configured"
  | "supabase_error"
  | "firestore_error";

export interface ClubUserSyncState {
  firestoreSynced: boolean;
  supabaseSynced: boolean;
  status: ClubUserSyncStatus;
  recoverable: boolean;
  mismatchFields?: string[];
  detail?: string;
}

export interface SupabaseUserRecord {
  id?: string;
  nombre: string;
  email: string;
  role: "admin" | "scout" | "ADMIN" | "SCOUT_EDITOR";
  firebase_uid: string | null;
  active: boolean;
  allowed_modules: string[];
  invited_by?: string | null;
  updated_at?: string;
}

export interface EnrichedAdminClubUser extends ServerClubUserAccessState {
  id: string;
  updatedBy?: string;
  syncState: ClubUserSyncState;
}

export interface HandlerHttpResult<T = Record<string, unknown>> {
  statusCode: number;
  body: T;
}

export interface FirestoreUsersRepository {
  listClubUsers(): Promise<(ServerClubUserAccessState & { id: string; updatedBy?: string })[]>;
  getClubUser(email: string): Promise<(ServerClubUserAccessState & { id: string; updatedBy?: string }) | null>;
  upsertClubUser(params: {
    email: string;
    nombre: string;
    role: "ADMIN" | "SCOUT_EDITOR";
    active: boolean;
    allowedModules: string[];
    uid: string;
    uidLocked: boolean;
    updatedBy: string;
  }): Promise<ServerClubUserAccessState & { id: string; updatedBy?: string }>;
  sealClubUserUid(
    email: string,
    uid: string
  ): Promise<ServerClubUserAccessState & { id: string; updatedBy?: string }>;
  getScoutAccess(): Promise<ServerScoutAccessState | null>;
}

export interface SupabaseUsersRepository {
  isConfigured: boolean;
  hasUrlOnlyMissingServiceKey: boolean;
  listUsers(): Promise<{ data: SupabaseUserRecord[]; error: string | null }>;
  upsertUserByEmail(
    row: Omit<SupabaseUserRecord, "id">,
    options?: { clearFirebaseUid?: boolean }
  ): Promise<{ data: SupabaseUserRecord | null; error: string | null }>;
}

export interface ClubAdminUsersDependencies {
  authorizeAdmin: (authorizationHeader: string | string[] | undefined) => Promise<AuthorizationResult>;
  verifyIdToken: (token: string) => Promise<DecodedIdToken>;
  getAdminConfiguredUid: () => string;
  firestoreRepo: FirestoreUsersRepository;
  supabaseRepo: SupabaseUsersRepository;
}

function isValidSupabaseHttpUrl(raw: string): boolean {
  return (
    (raw.startsWith("https://") || raw.startsWith("http://")) &&
    !raw.toLowerCase().includes("placeholder")
  );
}

export interface SanitizedSupabaseErrorInfo {
  status: number | null;
  code: string | null;
  message: string | null;
  details: string | null;
  hint: string | null;
}

function redactSensitiveText(raw: string, redactPii = false): string {
  let clean = raw
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]")
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "[REDACTED_JWT]")
    .replace(/sb_secret_[A-Za-z0-9_-]+/g, "[REDACTED_KEY]")
    .replace(/AIza[A-Za-z0-9_-]+/g, "[REDACTED_KEY]")
    .replace(/(apikey|api_key|service_role_key|token|secret)\s*[:=]\s*[^\s,;]+/gi, "$1=[REDACTED]")
    .replace(/postgres(?:ql)?:\/\/[^:\s]+:[^@\s]+@/gi, "postgresql://[REDACTED]@");

  if (redactPii) {
    clean = clean
      .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[REDACTED_EMAIL]")
      .replace(/Key\s+\(([^)]+)\)=\(([^)]+)\)/gi, "Key ($1)=([REDACTED])");
  }

  return clean.replace(/\s+/g, " ").trim();
}

function readOptionalCleanString(val: unknown, redactPii = false): string | null {
  if (typeof val === "string") {
    const trimmed = redactSensitiveText(val, redactPii);
    return trimmed && trimmed !== "[object Object]" ? trimmed : null;
  }
  if (typeof val === "number" && Number.isFinite(val)) {
    return String(val);
  }
  return null;
}

function readOptionalStatus(val: unknown): number | null {
  if (typeof val === "number" && Number.isFinite(val) && val > 0) {
    return Math.trunc(val);
  }
  if (typeof val === "string" && /^\d{3}$/.test(val.trim())) {
    return Number(val.trim());
  }
  return null;
}

export function extractSupabaseErrorInfo(
  err: unknown,
  httpStatus?: number | null,
  options: { redactPii?: boolean } = {}
): SanitizedSupabaseErrorInfo {
  const redactPii = Boolean(options.redactPii);
  const explicitStatus = readOptionalStatus(httpStatus);

  if (err == null) {
    return { status: explicitStatus, code: null, message: null, details: null, hint: null };
  }

  if (typeof err === "string" || typeof err === "number" || typeof err === "boolean") {
    return {
      status: explicitStatus,
      code: null,
      message: readOptionalCleanString(String(err), redactPii),
      details: null,
      hint: null,
    };
  }

  if (typeof err === "object") {
    const obj = err as Record<string, unknown>;
    const cause =
      obj.cause && typeof obj.cause === "object" ? (obj.cause as Record<string, unknown>) : null;
    const nestedErr =
      obj.error && typeof obj.error === "object" ? (obj.error as Record<string, unknown>) : null;

    const status =
      readOptionalStatus(obj.status) ??
      readOptionalStatus(obj.statusCode) ??
      readOptionalStatus(nestedErr?.status) ??
      readOptionalStatus(cause?.status) ??
      explicitStatus;

    const code =
      readOptionalCleanString(obj.code, redactPii) ??
      readOptionalCleanString(nestedErr?.code, redactPii) ??
      readOptionalCleanString(cause?.code, redactPii);

    const baseMessage =
      readOptionalCleanString(obj.message, redactPii) ??
      readOptionalCleanString(obj.error_description, redactPii) ??
      readOptionalCleanString(typeof obj.error === "string" ? obj.error : null, redactPii) ??
      readOptionalCleanString(nestedErr?.message, redactPii) ??
      readOptionalCleanString(obj.statusText, redactPii);

    const causeMessage =
      readOptionalCleanString(cause?.message, redactPii) ??
      (cause && typeof cause.errno === "string" ? readOptionalCleanString(cause.errno, redactPii) : null);

    let message = baseMessage;
    if (causeMessage && (!message || !message.includes(causeMessage))) {
      message = message ? `${message} (${causeMessage})` : causeMessage;
    }

    const details =
      readOptionalCleanString(obj.details, redactPii) ??
      readOptionalCleanString(nestedErr?.details, redactPii);
    const hint =
      readOptionalCleanString(obj.hint, redactPii) ??
      readOptionalCleanString(nestedErr?.hint, redactPii);

    if (!message && !code && !details && !hint) {
      try {
        const serialized = JSON.stringify(obj);
        if (serialized && serialized !== "{}" && serialized !== "[]") {
          message = redactSensitiveText(serialized, redactPii);
        }
      } catch {
        // ignore circular serialization failure
      }
    }

    return { status, code, message, details, hint };
  }

  return { status: explicitStatus, code: null, message: null, details: null, hint: null };
}

export function sanitizeServerErrorMessage(
  err: unknown,
  fallback: string,
  httpStatus?: number | null
): string {
  const info = extractSupabaseErrorInfo(err, httpStatus, { redactPii: false });
  const tags: string[] = [];
  if (info.status !== null) tags.push(`status=${info.status}`);
  if (info.code) tags.push(`code=${info.code}`);

  const segments: string[] = [];
  if (info.message) segments.push(info.message);
  if (info.details) segments.push(`details: ${info.details}`);
  if (info.hint) segments.push(`hint: ${info.hint}`);

  const prefix = tags.length > 0 ? `[${tags.join(" ")}] ` : "";
  const combined = `${prefix}${segments.join(" | ")}`.trim();

  if (!combined) return fallback;
  return combined.slice(0, 420);
}

export function formatFirestoreAdminErrorMessage(err: unknown, fallback: string): string {
  const baseMessage = sanitizeServerErrorMessage(err, fallback);
  const info = extractSupabaseErrorInfo(err, null, { redactPii: false });
  const isPermissionDenied =
    info.code === "7" ||
    /PERMISSION_DENIED|Missing or insufficient permissions/i.test(baseMessage);

  if (!isPermissionDenied) {
    return baseMessage;
  }

  const credStatus = getFirebaseAdminCredentialStatus();
  const hint =
    credStatus.mode === "adc_fallback"
      ? "Diagnóstico servidor: falta FIREBASE_SERVICE_ACCOUNT_JSON en el entorno del servidor (ADC sin permisos de escritura IAM en Firestore)."
      : "Diagnóstico servidor: la cuenta de servicio configurada en FIREBASE_SERVICE_ACCOUNT_JSON carece de permisos IAM de escritura en Firestore (requiere roles/datastore.user o roles/firebase.sdkAdminServiceAgent).";

  return `${baseMessage} | ${hint}`.slice(0, 520);
}

function sanitizeModulesList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [
    ...new Set(
      raw
        .map((m) => (typeof m === "string" ? m.trim() : ""))
        .filter((m) => VALID_MODULES_SET.has(m))
    ),
  ];
}

function normalizeEmailInput(raw: unknown): string {
  return typeof raw === "string" ? raw.trim().toLowerCase() : "";
}

function isValidEmailFormat(email: string): boolean {
  return Boolean(email) && email.length <= 128 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function createFirestoreUsersRepository(): FirestoreUsersRepository {
  const db = getAdminFirestoreDb();

  const mapDoc = (
    docId: string,
    data: Record<string, unknown>
  ): ServerClubUserAccessState & { id: string; updatedBy?: string } => {
    const role: "ADMIN" | "SCOUT_EDITOR" = data.role === "ADMIN" ? "ADMIN" : "SCOUT_EDITOR";
    return {
      id: docId,
      email: typeof data.email === "string" ? data.email.trim().toLowerCase() : "",
      uid: typeof data.uid === "string" ? data.uid.trim() : "",
      uidLocked: data.uidLocked === true,
      active: data.active === true,
      role,
      nombre: typeof data.nombre === "string" ? data.nombre.trim() : undefined,
      allowedModules:
        role === "ADMIN" ? [...VALID_CLUB_MODULES] : sanitizeModulesList(data.allowedModules),
      updatedBy: typeof data.updatedBy === "string" ? data.updatedBy.trim() : undefined,
    };
  };

  return {
    async listClubUsers() {
      const snap = await db.collection(CLUB_USERS_COLLECTION).get();
      return snap.docs.map((d) => mapDoc(d.id, (d.data() || {}) as Record<string, unknown>));
    },

    async getClubUser(email: string) {
      const cleanEmail = email.trim().toLowerCase();
      const docId = clubUserEmailToDocId(cleanEmail);
      if (!docId) return null;
      const snap = await db.doc(`${CLUB_USERS_COLLECTION}/${docId}`).get();
      if (!snap.exists) return null;
      return mapDoc(snap.id, (snap.data() || {}) as Record<string, unknown>);
    },

    async upsertClubUser(params) {
      const docId = clubUserEmailToDocId(params.email);
      const ref = db.doc(`${CLUB_USERS_COLLECTION}/${docId}`);
      const payload = {
        email: params.email,
        uid: params.uid,
        uidLocked: params.uidLocked,
        nombre: params.nombre,
        role: params.role,
        active: params.active,
        allowedModules: params.allowedModules,
        updatedBy: params.updatedBy,
        updatedAt: FieldValue.serverTimestamp(),
      };
      await ref.set(payload, { merge: true });
      const savedSnap = await ref.get();
      return mapDoc(savedSnap.id, (savedSnap.data() || payload) as Record<string, unknown>);
    },

    async sealClubUserUid(email: string, uid: string) {
      const cleanEmail = email.trim().toLowerCase();
      const docId = clubUserEmailToDocId(cleanEmail);
      const ref = db.doc(`${CLUB_USERS_COLLECTION}/${docId}`);
      return await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) {
          throw new Error("Cuenta no autorizada en Captación y Scouting.");
        }
        const data = (snap.data() || {}) as Record<string, unknown>;
        const existingEmail = typeof data.email === "string" ? data.email.trim().toLowerCase() : "";
        const existingUid = typeof data.uid === "string" ? data.uid.trim() : "";
        const existingLocked = data.uidLocked === true;
        if (existingEmail !== cleanEmail || data.active !== true) {
          throw new Error("Tu cuenta no está activa o no coincide con el perfil autorizado.");
        }
        if (existingLocked || existingUid) {
          if (existingUid !== uid) {
            throw new Error("El UID no coincide con el vínculo autorizado y sellado.");
          }
          return mapDoc(snap.id, data);
        }
        tx.update(ref, {
          uid,
          uidLocked: true,
          updatedBy: cleanEmail.slice(0, 128),
          updatedAt: FieldValue.serverTimestamp(),
        });
        return mapDoc(snap.id, {
          ...data,
          uid,
          uidLocked: true,
          updatedBy: cleanEmail.slice(0, 128),
        });
      });
    },

    async getScoutAccess() {
      return await readScoutAccessFromFirestore();
    },
  };
}

function escapeIlikePattern(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

export function createSupabaseAdminUsersRepository(
  injectedClient?: ReturnType<typeof createClient> | any
): SupabaseUsersRepository {
  const url = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || "").trim();
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  const hasValidUrl = Boolean(injectedClient) || isValidSupabaseHttpUrl(url);

  if (!hasValidUrl) {
    return {
      isConfigured: false,
      hasUrlOnlyMissingServiceKey: false,
      async listUsers() {
        return { data: [], error: null };
      },
      async upsertUserByEmail() {
        return { data: null, error: null };
      },
    };
  }

  if (!injectedClient && !serviceRoleKey) {
    return {
      isConfigured: false,
      hasUrlOnlyMissingServiceKey: true,
      async listUsers() {
        return {
          data: [],
          error: "Falta SUPABASE_SERVICE_ROLE_KEY en el servidor para consultar public.users.",
        };
      },
      async upsertUserByEmail() {
        return {
          data: null,
          error: "Falta SUPABASE_SERVICE_ROLE_KEY en el servidor para sincronizar public.users.",
        };
      },
    };
  }

  const client =
    injectedClient ||
    createClient(url, serviceRoleKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });

  const userSelectColumns =
    "id, nombre, email, role, firebase_uid, active, allowed_modules, invited_by, updated_at";

  const logSupabaseError = (operation: string, err: unknown, status?: number | null, statusText?: string) => {
    const diag = extractSupabaseErrorInfo(err, status ?? null, { redactPii: true });
    console.error("[supabase-admin-users]", {
      operation,
      table: "users",
      status: diag.status,
      ...(statusText !== undefined ? { statusText: readOptionalCleanString(statusText, true) } : {}),
      code: diag.code,
      message: diag.message,
      details: diag.details,
      hint: diag.hint,
    });
  };

  return {
    isConfigured: true,
    hasUrlOnlyMissingServiceKey: false,
    async listUsers() {
      try {
        const { data, error, status, statusText } = await client
          .from("users")
          .select(userSelectColumns);
        if (error) {
          logSupabaseError("listUsers", error, status, statusText);
          return {
            data: [],
            error: sanitizeServerErrorMessage(error, "Error consultando public.users.", status),
          };
        }
        return { data: (Array.isArray(data) ? data : []) as SupabaseUserRecord[], error: null };
      } catch (err) {
        logSupabaseError("listUsers", err);
        return {
          data: [],
          error: sanitizeServerErrorMessage(err, "Error consultando public.users."),
        };
      }
    },
    async upsertUserByEmail(row, options = {}) {
      const cleanEmail = normalizeEmailInput(row.email);
      if (!cleanEmail) {
        return { data: null, error: "Correo electrónico inválido para sincronizar public.users." };
      }

      const buildUpdatePayload = (existing: SupabaseUserRecord) => {
        const incomingUid = typeof row.firebase_uid === "string" ? row.firebase_uid.trim() : "";
        const preservedUid =
          typeof existing.firebase_uid === "string" ? existing.firebase_uid.trim() : "";
        const resolvedFirebaseUid = options.clearFirebaseUid
          ? null
          : incomingUid || preservedUid || null;

        return {
          nombre: row.nombre,
          email: cleanEmail,
          role: row.role,
          firebase_uid: resolvedFirebaseUid,
          active: row.active,
          allowed_modules: row.allowed_modules,
          ...(row.invited_by !== undefined ? { invited_by: row.invited_by } : {}),
          updated_at: row.updated_at || new Date().toISOString(),
        };
      };

      const updateRowById = async (targetId: string, existing: SupabaseUserRecord) => {
        const updatePayload = buildUpdatePayload(existing);
        const { data, error, status, statusText } = await client
          .from("users")
          .update(updatePayload)
          .eq("id", targetId)
          .select(userSelectColumns)
          .single();

        if (error) {
          logSupabaseError("upsertUserByEmail.update", error, status, statusText);
          return {
            data: null,
            error: sanitizeServerErrorMessage(error, "Error actualizando public.users.", status),
          };
        }
        return { data: (data || null) as SupabaseUserRecord | null, error: null };
      };

      const findAuthUserIdAcrossPages = async (): Promise<{
        authUserId: string | null;
        error: string | null;
      }> => {
        if (!client.auth?.admin || typeof client.auth.admin.listUsers !== "function") {
          return { authUserId: null, error: null };
        }

        const perPage = 1000;
        const maxPages = 100;
        let page = 1;

        while (page <= maxPages) {
          const { data: authUsersData, error: authLookupError } = await client.auth.admin.listUsers({
            page,
            perPage,
          });
          if (authLookupError) {
            logSupabaseError("upsertUserByEmail.authLookup", authLookupError);
            return {
              authUserId: null,
              error: sanitizeServerErrorMessage(
                authLookupError,
                "Error consultando auth.users en Supabase."
              ),
            };
          }

          const users = Array.isArray(authUsersData?.users) ? authUsersData.users : [];
          const matchedAuthUser = users.find(
            (u: { id?: string; email?: string | null }) =>
              normalizeEmailInput(u.email) === cleanEmail && Boolean(u.id)
          );
          if (matchedAuthUser?.id) {
            return { authUserId: matchedAuthUser.id, error: null };
          }

          const nextPage = (authUsersData as { nextPage?: number | null } | null | undefined)
            ?.nextPage;
          if (typeof nextPage === "number" && nextPage > page) {
            page = nextPage;
            continue;
          }
          if (nextPage === null) {
            break;
          }
          if (users.length < perPage) {
            break;
          }
          page += 1;
        }

        return { authUserId: null, error: null };
      };

      const isAuthDuplicateEmailError = (err: unknown): boolean => {
        const info = extractSupabaseErrorInfo(err);
        if (info.code === "email_exists") return true;
        const msg = `${info.message || ""} ${info.details || ""}`;
        return /already\s+(?:been\s+)?registered|already\s+exists|email_exists/i.test(msg);
      };

      try {
        // 1. Buscar registro existente por email sin utilizar ON CONFLICT (email),
        //    ya que public.users no tiene restricción UNIQUE sobre email y depende de users_id_fkey.
        const {
          data: matchedData,
          error: lookupError,
          status: lookupStatus,
          statusText: lookupStatusText,
        } = await client
          .from("users")
          .select(userSelectColumns)
          .ilike("email", escapeIlikePattern(cleanEmail));

        if (lookupError) {
          logSupabaseError("upsertUserByEmail.lookup", lookupError, lookupStatus, lookupStatusText);
          return {
            data: null,
            error: sanitizeServerErrorMessage(
              lookupError,
              "Error consultando public.users por email.",
              lookupStatus
            ),
          };
        }

        let existingRow: SupabaseUserRecord | null =
          (Array.isArray(matchedData)
            ? matchedData.find(
                (item: unknown) =>
                  item &&
                  typeof item === "object" &&
                  normalizeEmailInput((item as SupabaseUserRecord).email) === cleanEmail
              )
            : null) || null;

        // Fallback seguro por si un email histórico tuviese espacios en blanco
        if (!existingRow) {
          const { data: allRows, error: allRowsError } = await client
            .from("users")
            .select(userSelectColumns);
          if (!allRowsError && Array.isArray(allRows)) {
            existingRow =
              (allRows.find(
                (item: unknown) =>
                  item &&
                  typeof item === "object" &&
                  normalizeEmailInput((item as SupabaseUserRecord).email) === cleanEmail
              ) as SupabaseUserRecord | undefined) ?? null;
          }
        }

        if (existingRow?.id) {
          return await updateRowById(existingRow.id, existingRow);
        }

        // 2. Si no existe en public.users, resolver su UUID real desde Supabase Auth (auth.users)
        //    recorriendo todas las páginas para evitar duplicados y respetar users_id_fkey.
        const authLookupResult = await findAuthUserIdAcrossPages();
        if (authLookupResult.error) {
          return { data: null, error: authLookupResult.error };
        }
        let authUserId = authLookupResult.authUserId;

        // 3. Si el usuario aún no existe en auth.users (login exclusivo con Google/Firebase),
        //    crear su identidad real en Supabase Auth con email_confirm: true sin enviar correos SMTP.
        if (!authUserId && client.auth?.admin && typeof client.auth.admin.createUser === "function") {
          const { data: createdAuthData, error: createAuthError } =
            await client.auth.admin.createUser({
              email: cleanEmail,
              email_confirm: true,
              user_metadata: {
                nombre: row.nombre,
                role: row.role,
                auth_provider: "firebase_google",
              },
            });

          if (createAuthError) {
            if (isAuthDuplicateEmailError(createAuthError)) {
              const retryLookup = await findAuthUserIdAcrossPages();
              if (retryLookup.error) {
                return { data: null, error: retryLookup.error };
              }
              authUserId = retryLookup.authUserId;
            }
            if (!authUserId) {
              logSupabaseError("upsertUserByEmail.createAuthUser", createAuthError);
              return {
                data: null,
                error: sanitizeServerErrorMessage(
                  createAuthError,
                  "Error creando la identidad en Supabase Auth (auth.users)."
                ),
              };
            }
          } else {
            authUserId = createdAuthData?.user?.id || null;
          }
        }

        if (!authUserId) {
          return {
            data: null,
            error:
              "El usuario aún no existe en Supabase Auth (auth.users); invita o registra primero su cuenta real para mantener users_id_fkey.",
          };
        }

        // 4. Comprobar si el trigger on_auth_user_created (handle_new_user) ya insertó la fila en
        //    public.users con id = authUserId al crearse el usuario en auth.users, evitando duplicados.
        const {
          data: byIdData,
          error: byIdError,
          status: byIdStatus,
          statusText: byIdStatusText,
        } = await client
          .from("users")
          .select(userSelectColumns)
          .eq("id", authUserId);

        if (byIdError) {
          logSupabaseError("upsertUserByEmail.lookupById", byIdError, byIdStatus, byIdStatusText);
          return {
            data: null,
            error: sanitizeServerErrorMessage(
              byIdError,
              "Error consultando public.users por id.",
              byIdStatus
            ),
          };
        }

        const triggerCreatedRow: SupabaseUserRecord | null =
          (Array.isArray(byIdData)
            ? byIdData.find(
                (item: unknown) =>
                  item && typeof item === "object" && (item as SupabaseUserRecord).id === authUserId
              )
            : null) || null;

        if (triggerCreatedRow?.id) {
          return await updateRowById(authUserId, triggerCreatedRow);
        }

        const insertPayload = {
          id: authUserId,
          nombre: row.nombre,
          email: cleanEmail,
          role: row.role,
          firebase_uid:
            !options.clearFirebaseUid && typeof row.firebase_uid === "string" && row.firebase_uid.trim()
              ? row.firebase_uid.trim()
              : null,
          active: row.active,
          allowed_modules: row.allowed_modules,
          ...(row.invited_by !== undefined ? { invited_by: row.invited_by } : {}),
          updated_at: row.updated_at || new Date().toISOString(),
        };

        const { data, error, status, statusText } = await client
          .from("users")
          .insert(insertPayload)
          .select(userSelectColumns)
          .single();

        if (error) {
          const insertErrInfo = extractSupabaseErrorInfo(error, status);
          if (insertErrInfo.code === "23505") {
            const { data: conflictRows, error: conflictLookupErr } = await client
              .from("users")
              .select(userSelectColumns)
              .eq("id", authUserId);
            const conflictRow =
              !conflictLookupErr && Array.isArray(conflictRows)
                ? (conflictRows.find(
                    (item: unknown) =>
                      item &&
                      typeof item === "object" &&
                      (item as SupabaseUserRecord).id === authUserId
                  ) as SupabaseUserRecord | undefined) ?? null
                : null;
            if (conflictRow?.id) {
              return await updateRowById(authUserId, conflictRow);
            }
          }
          logSupabaseError("upsertUserByEmail.insert", error, status, statusText);
          return {
            data: null,
            error: sanitizeServerErrorMessage(error, "Error insertando en public.users.", status),
          };
        }
        return { data: (data || null) as SupabaseUserRecord | null, error: null };
      } catch (err) {
        logSupabaseError("upsertUserByEmail", err);
        return {
          data: null,
          error: sanitizeServerErrorMessage(err, "Error sincronizando public.users."),
        };
      }
    },
  };
}

let cachedDefaultDeps: ClubAdminUsersDependencies | null = null;

export function getDefaultClubAdminUsersDependencies(): ClubAdminUsersDependencies {
  if (cachedDefaultDeps) return cachedDefaultDeps;
  cachedDefaultDeps = {
    authorizeAdmin: (authHeader) => authorizeClubRequest(authHeader, [], { adminOnly: true }),
    verifyIdToken: verifyClubIdToken,
    getAdminConfiguredUid: () => (process.env.CLUB_ADMIN_FIREBASE_UID || "").trim(),
    firestoreRepo: createFirestoreUsersRepository(),
    supabaseRepo: createSupabaseAdminUsersRepository(),
  };
  return cachedDefaultDeps;
}

function computeUserSyncState(
  firestoreUser: ServerClubUserAccessState,
  supabaseRow: SupabaseUserRecord | undefined,
  supabaseRepo: SupabaseUsersRepository,
  supabaseListError: string | null
): ClubUserSyncState {
  if (supabaseRepo.hasUrlOnlyMissingServiceKey) {
    return {
      firestoreSynced: true,
      supabaseSynced: false,
      status: "pending_supabase",
      recoverable: true,
      detail: "Falta SUPABASE_SERVICE_ROLE_KEY en el servidor.",
    };
  }
  if (!supabaseRepo.isConfigured) {
    return {
      firestoreSynced: true,
      supabaseSynced: false,
      status: "supabase_not_configured",
      recoverable: true,
      detail: "Supabase remoto no configurado en este entorno.",
    };
  }
  if (supabaseListError) {
    return {
      firestoreSynced: true,
      supabaseSynced: false,
      status: "supabase_error",
      recoverable: true,
      detail: supabaseListError,
    };
  }
  if (!supabaseRow) {
    return {
      firestoreSynced: true,
      supabaseSynced: false,
      status: "pending_supabase",
      recoverable: true,
      detail: "Usuario presente en Firestore, pendiente de alta en Supabase public.users.",
    };
  }

  const mismatchFields: string[] = [];
  const expectedSqlRole =
    firestoreUser.email === ADMIN_AUTHORIZED_EMAIL
      ? supabaseRow.role === "admin" || supabaseRow.role === "ADMIN"
      : supabaseRow.role === firestoreUser.role;
  if (!expectedSqlRole) mismatchFields.push("role");
  if (Boolean(supabaseRow.active) !== Boolean(firestoreUser.active)) mismatchFields.push("active");

  const fbUid = (firestoreUser.uid || "").trim();
  const sbUid = (supabaseRow.firebase_uid || "").trim();
  if (fbUid !== sbUid) mismatchFields.push("firebase_uid");

  const fsMods = [...firestoreUser.allowedModules].sort().join(",");
  const sbMods = sanitizeModulesList(supabaseRow.allowed_modules).sort().join(",");
  if (fsMods !== sbMods) mismatchFields.push("allowed_modules");

  if (mismatchFields.length > 0) {
    return {
      firestoreSynced: true,
      supabaseSynced: false,
      status: "mismatch",
      recoverable: true,
      mismatchFields,
      detail: `Diferencias detectadas entre Firestore y Supabase (${mismatchFields.join(", ")}).`,
    };
  }

  return {
    firestoreSynced: true,
    supabaseSynced: true,
    status: "synced",
    recoverable: false,
  };
}

export async function handleGetAdminUsers(
  authorizationHeader: string | string[] | undefined,
  deps: ClubAdminUsersDependencies = getDefaultClubAdminUsersDependencies()
): Promise<HandlerHttpResult> {
  const authResult = await deps.authorizeAdmin(authorizationHeader);
  if (authResult.ok === false) {
    return { statusCode: authResult.statusCode, body: { ok: false, error: authResult.error } };
  }

  try {
    const [fsUsers, scoutAccess, sbListResult] = await Promise.all([
      deps.firestoreRepo.listClubUsers(),
      deps.firestoreRepo.getScoutAccess().catch(() => null),
      deps.supabaseRepo.listUsers(),
    ]);

    const sbByEmail = new Map<string, SupabaseUserRecord>();
    for (const row of sbListResult.data) {
      const cleanEmail = normalizeEmailInput(row.email);
      if (cleanEmail) sbByEmail.set(cleanEmail, row);
    }

    // Migración/aprovisionamiento automático en servidor (Firebase Admin) para Alejandro (asaguar04@gmail.com)
    // hacia /club_users como SCOUT_EDITOR conservando exactamente su Firebase UID, uidLocked, UUID de Supabase,
    // firebase_uid y sus módulos habilitados (sin borrar /club_access/alejandro_scout como respaldo de transición).
    const existingAlejandroIndex = fsUsers.findIndex(
      (u) => normalizeEmailInput(u.email) === ALEJANDRO_AUTHORIZED_EMAIL
    );
    const existingAlejandroFs =
      existingAlejandroIndex >= 0 ? fsUsers[existingAlejandroIndex] : null;
    const sbAlejandro = sbByEmail.get(ALEJANDRO_AUTHORIZED_EMAIL);
    const sbAlejandroModules = sbAlejandro
      ? sanitizeModulesList(sbAlejandro.allowed_modules)
      : [];
    const legacyAlejandroModules = scoutAccess
      ? sanitizeModulesList(scoutAccess.allowedModules)
      : [];

    if (!existingAlejandroFs && (scoutAccess !== null || Boolean(sbAlejandro))) {
      const resolvedAlejandroModules =
        legacyAlejandroModules.length > 0
          ? [...legacyAlejandroModules]
          : sbAlejandroModules.length > 0
            ? [...sbAlejandroModules]
            : [...VALID_CLUB_MODULES];
      const preservedAlejandroUid =
        (scoutAccess?.uid || "").trim() || (sbAlejandro?.firebase_uid || "").trim();
      const preservedAlejandroUidLocked = Boolean(
        (scoutAccess?.uidLocked && preservedAlejandroUid) || preservedAlejandroUid
      );
      const preservedAlejandroActive = scoutAccess
        ? Boolean(scoutAccess.active)
        : sbAlejandro
          ? Boolean(sbAlejandro.active)
          : true;
      const resolvedAlejandroNombre = (
        sbAlejandro?.nombre || "Alejandro Saguar"
      ).slice(0, 80);

      const savedAlejandroFs = await deps.firestoreRepo.upsertClubUser({
        email: ALEJANDRO_AUTHORIZED_EMAIL,
        nombre: resolvedAlejandroNombre,
        role: "SCOUT_EDITOR",
        active: preservedAlejandroActive,
        allowedModules: resolvedAlejandroModules,
        uid: preservedAlejandroUid,
        uidLocked: preservedAlejandroUidLocked,
        updatedBy: authResult.identity.email.slice(0, 128),
      });
      fsUsers.push(savedAlejandroFs);
    }

    const updatedAlejandroIndex = fsUsers.findIndex(
      (u) => normalizeEmailInput(u.email) === ALEJANDRO_AUTHORIZED_EMAIL
    );
    const effectiveAlejandroFs =
      updatedAlejandroIndex >= 0 ? fsUsers[updatedAlejandroIndex] : null;
    let alejandroSupabaseSyncError: string | null = null;

    if (effectiveAlejandroFs && deps.supabaseRepo.isConfigured && !sbListResult.error) {
      const effectiveAlejandroModules = sanitizeModulesList(effectiveAlejandroFs.allowedModules);
      const effectiveAlejandroUid = (effectiveAlejandroFs.uid || "").trim();
      const sbAlejandroUid = (sbAlejandro?.firebase_uid || "").trim();

      const alejandroNeedsSupabaseSync =
        !sbAlejandro ||
        sbAlejandro.role !== effectiveAlejandroFs.role ||
        Boolean(sbAlejandro.active) !== Boolean(effectiveAlejandroFs.active) ||
        [...sbAlejandroModules].sort().join(",") !==
          [...effectiveAlejandroModules].sort().join(",") ||
        (Boolean(effectiveAlejandroUid) && effectiveAlejandroUid !== sbAlejandroUid);

      if (alejandroNeedsSupabaseSync) {
        const syncedAlejandroSb = await deps.supabaseRepo.upsertUserByEmail({
          nombre: (
            effectiveAlejandroFs.nombre ||
            sbAlejandro?.nombre ||
            "Alejandro Saguar"
          ).slice(0, 80),
          email: ALEJANDRO_AUTHORIZED_EMAIL,
          role: effectiveAlejandroFs.role,
          firebase_uid: effectiveAlejandroUid || null,
          active: effectiveAlejandroFs.active,
          allowed_modules: effectiveAlejandroModules,
          invited_by: sbAlejandro?.invited_by ?? authResult.identity.email.slice(0, 128),
          updated_at: new Date().toISOString(),
        });
        if (syncedAlejandroSb.data) {
          sbByEmail.set(ALEJANDRO_AUTHORIZED_EMAIL, syncedAlejandroSb.data);
        } else if (syncedAlejandroSb.error) {
          alejandroSupabaseSyncError = syncedAlejandroSb.error;
        }
      }
    }

    // Aprovisionamiento automático en servidor (Firebase Admin) para Javier (javier.futbol@gmail.com)
    // si aún no existe en Firestore o tiene allowedModules vacío mientras Alejandro tiene módulos,
    // y sincronización automática hacia Supabase public.users cuando haya divergencia (ej. allowed_modules=[]),
    // sin alterar a Ángel ni Alejandro y sin inventar UUIDs ni Firebase UIDs.
    const alejandroModules =
      effectiveAlejandroFs && effectiveAlejandroFs.allowedModules.length > 0
        ? sanitizeModulesList(effectiveAlejandroFs.allowedModules)
        : legacyAlejandroModules;
    const existingJavierIndex = fsUsers.findIndex(
      (u) => normalizeEmailInput(u.email) === JAVIER_AUTHORIZED_EMAIL
    );
    const existingJavierFs = existingJavierIndex >= 0 ? fsUsers[existingJavierIndex] : null;
    const sbJavier = sbByEmail.get(JAVIER_AUTHORIZED_EMAIL);
    const sbJavierModules = sbJavier ? sanitizeModulesList(sbJavier.allowed_modules) : [];

    const needsJavierInitialProvision =
      !existingJavierFs &&
      (Boolean(sbJavier) || alejandroModules.length > 0 || scoutAccess !== null);
    const needsJavierModuleBootstrap =
      Boolean(existingJavierFs) &&
      existingJavierFs!.role === "SCOUT_EDITOR" &&
      existingJavierFs!.active &&
      existingJavierFs!.allowedModules.length === 0 &&
      alejandroModules.length > 0;

    if (needsJavierInitialProvision || needsJavierModuleBootstrap) {
      const resolvedModules =
        alejandroModules.length > 0 ? [...alejandroModules] : [...sbJavierModules];
      const preservedUid =
        (existingJavierFs?.uid || "").trim() || (sbJavier?.firebase_uid || "").trim();
      const preservedUidLocked = Boolean(existingJavierFs?.uidLocked || preservedUid);
      const resolvedNombre = (
        existingJavierFs?.nombre ||
        sbJavier?.nombre ||
        "Javier"
      ).slice(0, 80);

      const savedJavierFs = await deps.firestoreRepo.upsertClubUser({
        email: JAVIER_AUTHORIZED_EMAIL,
        nombre: resolvedNombre,
        role: "SCOUT_EDITOR",
        active: true,
        allowedModules: resolvedModules,
        uid: preservedUid,
        uidLocked: preservedUidLocked,
        updatedBy: authResult.identity.email.slice(0, 128),
      });

      if (existingJavierIndex >= 0) {
        fsUsers[existingJavierIndex] = savedJavierFs;
      } else {
        fsUsers.push(savedJavierFs);
      }
    }

    const updatedJavierIndex = fsUsers.findIndex(
      (u) => normalizeEmailInput(u.email) === JAVIER_AUTHORIZED_EMAIL
    );
    const effectiveJavierFs = updatedJavierIndex >= 0 ? fsUsers[updatedJavierIndex] : null;
    let javierSupabaseSyncError: string | null = null;

    if (effectiveJavierFs && deps.supabaseRepo.isConfigured && !sbListResult.error) {
      const effectiveJavierModules =
        effectiveJavierFs.allowedModules.length > 0
          ? sanitizeModulesList(effectiveJavierFs.allowedModules)
          : [...alejandroModules];
      const effectiveJavierUid = (effectiveJavierFs.uid || "").trim();
      const sbJavierUid = (sbJavier?.firebase_uid || "").trim();

      const supabaseNeedsSync =
        !sbJavier ||
        sbJavier.role !== effectiveJavierFs.role ||
        Boolean(sbJavier.active) !== Boolean(effectiveJavierFs.active) ||
        [...sbJavierModules].sort().join(",") !== [...effectiveJavierModules].sort().join(",") ||
        (Boolean(effectiveJavierUid) && effectiveJavierUid !== sbJavierUid);

      if (supabaseNeedsSync) {
        const syncedSb = await deps.supabaseRepo.upsertUserByEmail({
          nombre: (effectiveJavierFs.nombre || sbJavier?.nombre || "Javier").slice(0, 80),
          email: JAVIER_AUTHORIZED_EMAIL,
          role: effectiveJavierFs.role,
          firebase_uid: effectiveJavierUid || null,
          active: effectiveJavierFs.active,
          allowed_modules: effectiveJavierModules,
          invited_by: sbJavier?.invited_by ?? authResult.identity.email.slice(0, 128),
          updated_at: new Date().toISOString(),
        });
        if (syncedSb.data) {
          sbByEmail.set(JAVIER_AUTHORIZED_EMAIL, syncedSb.data);
        } else if (syncedSb.error) {
          javierSupabaseSyncError = syncedSb.error;
        }
      }
    }

    const enrichedUsers: EnrichedAdminClubUser[] = fsUsers
      .map((u) => ({
        ...u,
        syncState: computeUserSyncState(
          u,
          sbByEmail.get(u.email.toLowerCase()),
          deps.supabaseRepo,
          sbListResult.error
        ),
      }))
      .sort((a, b) => {
        if (a.email === ADMIN_AUTHORIZED_EMAIL) return -1;
        if (b.email === ADMIN_AUTHORIZED_EMAIL) return 1;
        if (a.role !== b.role) return a.role === "ADMIN" ? -1 : 1;
        return a.email.localeCompare(b.email);
      });

    const combinedSupabaseError =
      sbListResult.error || alejandroSupabaseSyncError || javierSupabaseSyncError || undefined;

    return {
      statusCode: 200,
      body: {
        ok: true,
        users: enrichedUsers,
        scoutAccess,
        supabaseConfigured: deps.supabaseRepo.isConfigured,
        supabaseMissingServiceKey: deps.supabaseRepo.hasUrlOnlyMissingServiceKey,
        ...(combinedSupabaseError ? { supabaseError: combinedSupabaseError } : {}),
      },
    };
  } catch (err) {
    return {
      statusCode: 503,
      body: {
        ok: false,
        error: formatFirestoreAdminErrorMessage(err, "No se pudieron listar los usuarios autorizados."),
      },
    };
  }
}

export async function handleUpsertAdminUser(
  authorizationHeader: string | string[] | undefined,
  rawBody: unknown,
  deps: ClubAdminUsersDependencies = getDefaultClubAdminUsersDependencies()
): Promise<HandlerHttpResult> {
  const authResult = await deps.authorizeAdmin(authorizationHeader);
  if (authResult.ok === false) {
    return { statusCode: authResult.statusCode, body: { ok: false, error: authResult.error } };
  }

  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return { statusCode: 400, body: { ok: false, error: "Cuerpo de solicitud JSON inválido." } };
  }

  const body = rawBody as Record<string, unknown>;
  const email = normalizeEmailInput(body.email);
  if (!isValidEmailFormat(email)) {
    return { statusCode: 400, body: { ok: false, error: "Correo electrónico inválido." } };
  }

  if (body.role !== undefined && body.role !== "ADMIN" && body.role !== "SCOUT_EDITOR") {
    return {
      statusCode: 400,
      body: { ok: false, error: "Rol inválido. Solo se permite ADMIN o SCOUT_EDITOR." },
    };
  }

  if (
    email === ADMIN_AUTHORIZED_EMAIL &&
    (body.role === "SCOUT_EDITOR" || body.active === false)
  ) {
    return {
      statusCode: 403,
      body: {
        ok: false,
        error: "No se puede degradar ni desactivar al Administrador Principal.",
      },
    };
  }

  let existingUser: (ServerClubUserAccessState & { id: string }) | null = null;
  try {
    existingUser = await deps.firestoreRepo.getClubUser(email);
  } catch (err) {
    return {
      statusCode: 503,
      body: {
        ok: false,
        error: formatFirestoreAdminErrorMessage(err, "Error consultando Firestore /club_users."),
        syncState: {
          firestoreSynced: false,
          supabaseSynced: false,
          status: "firestore_error",
          recoverable: true,
        } satisfies ClubUserSyncState,
      },
    };
  }

  const legacyAlejandroAccess =
    !existingUser && email === ALEJANDRO_AUTHORIZED_EMAIL
      ? await deps.firestoreRepo.getScoutAccess().catch(() => null)
      : null;

  const nextRole: "ADMIN" | "SCOUT_EDITOR" =
    email === ADMIN_AUTHORIZED_EMAIL
      ? "ADMIN"
      : body.role === "ADMIN" || body.role === "SCOUT_EDITOR"
        ? body.role
        : existingUser?.role || "SCOUT_EDITOR";

  const nextActive: boolean =
    email === ADMIN_AUTHORIZED_EMAIL
      ? true
      : typeof body.active === "boolean"
        ? body.active
        : existingUser
          ? existingUser.active
          : legacyAlejandroAccess
            ? Boolean(legacyAlejandroAccess.active)
            : true;

  let nextModules: string[];
  if (nextRole === "ADMIN") {
    nextModules = [...VALID_CLUB_MODULES];
  } else if (body.allowedModules !== undefined) {
    nextModules = sanitizeModulesList(body.allowedModules);
  } else if (existingUser && existingUser.allowedModules.length > 0) {
    nextModules = existingUser.allowedModules;
  } else if (email === ALEJANDRO_AUTHORIZED_EMAIL) {
    const legacyMods = legacyAlejandroAccess
      ? sanitizeModulesList(legacyAlejandroAccess.allowedModules)
      : [];
    nextModules = legacyMods.length > 0 ? legacyMods : [...VALID_CLUB_MODULES];
  } else if (email === JAVIER_AUTHORIZED_EMAIL) {
    const existingAlejandro = await deps.firestoreRepo
      .getClubUser(ALEJANDRO_AUTHORIZED_EMAIL)
      .catch(() => null);
    const alejandroClubMods = existingAlejandro
      ? sanitizeModulesList(existingAlejandro.allowedModules)
      : [];
    const scoutAccess =
      alejandroClubMods.length > 0
        ? null
        : await deps.firestoreRepo.getScoutAccess().catch(() => null);
    const inherited =
      alejandroClubMods.length > 0
        ? alejandroClubMods
        : scoutAccess
          ? sanitizeModulesList(scoutAccess.allowedModules)
          : [];
    nextModules = inherited.length > 0 ? inherited : existingUser ? existingUser.allowedModules : [];
  } else {
    nextModules = existingUser ? existingUser.allowedModules : [...VALID_CLUB_MODULES];
  }

  const resetUid = Boolean(body.resetUidBinding) && email !== ADMIN_AUTHORIZED_EMAIL;
  const preservedLegacyUid = (legacyAlejandroAccess?.uid || "").trim();
  const nextUid = resetUid ? "" : existingUser?.uid || preservedLegacyUid || "";
  const nextUidLocked = resetUid
    ? false
    : Boolean(existingUser?.uidLocked || (legacyAlejandroAccess?.uidLocked && preservedLegacyUid));

  const rawNombre = typeof body.nombre === "string" ? body.nombre.trim() : "";
  const nextNombre = (
    rawNombre ||
    existingUser?.nombre ||
    (email === ALEJANDRO_AUTHORIZED_EMAIL ? "Alejandro Saguar" : email.split("@")[0])
  ).slice(0, 80);

  const sortedExistingMods = existingUser
    ? [...existingUser.allowedModules].sort().join(",")
    : "";
  const sortedNextMods = [...nextModules].sort().join(",");
  const firestoreAlreadyMatches =
    existingUser !== null &&
    !resetUid &&
    existingUser.email === email &&
    (existingUser.nombre || "") === nextNombre &&
    existingUser.role === nextRole &&
    Boolean(existingUser.active) === Boolean(nextActive) &&
    (existingUser.uid || "") === nextUid &&
    Boolean(existingUser.uidLocked) === Boolean(nextUidLocked) &&
    sortedExistingMods === sortedNextMods;

  let savedFirestoreUser: ServerClubUserAccessState & { id: string };
  if (firestoreAlreadyMatches && existingUser) {
    savedFirestoreUser = existingUser;
  } else {
    try {
      savedFirestoreUser = await deps.firestoreRepo.upsertClubUser({
        email,
        nombre: nextNombre,
        role: nextRole,
        active: nextActive,
        allowedModules: nextModules,
        uid: nextUid,
        uidLocked: nextUidLocked,
        updatedBy: authResult.identity.email.slice(0, 128),
      });
    } catch (err) {
      return {
        statusCode: 503,
        body: {
          ok: false,
          error: formatFirestoreAdminErrorMessage(err, "No se pudo guardar el usuario en Firestore."),
          syncState: {
            firestoreSynced: false,
            supabaseSynced: false,
            status: "firestore_error",
            recoverable: true,
          } satisfies ClubUserSyncState,
        },
      };
    }
  }

  if (deps.supabaseRepo.hasUrlOnlyMissingServiceKey) {
    return {
      statusCode: 503,
      body: {
        ok: false,
        error:
          "Usuario guardado en Firestore, pero falta SUPABASE_SERVICE_ROLE_KEY en el servidor para sincronizar public.users.",
        user: savedFirestoreUser,
        syncState: {
          firestoreSynced: true,
          supabaseSynced: false,
          status: "pending_supabase",
          recoverable: true,
        } satisfies ClubUserSyncState,
      },
    };
  }

  if (!deps.supabaseRepo.isConfigured) {
    return {
      statusCode: 200,
      body: {
        ok: true,
        user: savedFirestoreUser,
        supabaseSynced: false,
        syncState: {
          firestoreSynced: true,
          supabaseSynced: false,
          status: "supabase_not_configured",
          recoverable: true,
          detail: "Supabase remoto no configurado; guardado en Firestore.",
        } satisfies ClubUserSyncState,
      },
    };
  }

  const supabaseUpsert = await deps.supabaseRepo.upsertUserByEmail(
    {
      nombre: savedFirestoreUser.nombre || nextNombre,
      email: savedFirestoreUser.email,
      role: savedFirestoreUser.role,
      firebase_uid: savedFirestoreUser.uid || null,
      active: savedFirestoreUser.active,
      allowed_modules: savedFirestoreUser.allowedModules,
      invited_by: authResult.identity.email.slice(0, 128),
      updated_at: new Date().toISOString(),
    },
    { clearFirebaseUid: resetUid }
  );

  if (supabaseUpsert.error) {
    return {
      statusCode: 502,
      body: {
        ok: false,
        error: `Usuario guardado en Firestore, pero falló la sincronización con Supabase (${supabaseUpsert.error}). Puedes reintentar sin duplicar el usuario.`,
        user: savedFirestoreUser,
        syncState: {
          firestoreSynced: true,
          supabaseSynced: false,
          status: "supabase_error",
          recoverable: true,
          detail: supabaseUpsert.error,
        } satisfies ClubUserSyncState,
      },
    };
  }

  return {
    statusCode: 200,
    body: {
      ok: true,
      user: savedFirestoreUser,
      supabaseUser: supabaseUpsert.data,
      supabaseSynced: true,
      syncState: {
        firestoreSynced: true,
        supabaseSynced: true,
        status: "synced",
        recoverable: false,
      } satisfies ClubUserSyncState,
    },
  };
}

function extractBearerToken(authorizationHeader: string | string[] | undefined): string | null {
  if (typeof authorizationHeader !== "string" || !authorizationHeader.startsWith("Bearer ")) {
    return null;
  }
  const token = authorizationHeader.slice("Bearer ".length).trim();
  return token || null;
}

export async function handleClubSessionSync(
  authorizationHeader: string | string[] | undefined,
  deps: ClubAdminUsersDependencies = getDefaultClubAdminUsersDependencies()
): Promise<HandlerHttpResult> {
  const token = extractBearerToken(authorizationHeader);
  if (!token) {
    return {
      statusCode: 401,
      body: { ok: false, error: "No autenticado: se requiere una sesión válida." },
    };
  }

  let decoded: DecodedIdToken;
  try {
    decoded = await deps.verifyIdToken(token);
  } catch (err) {
    const failure = err as Error & { statusCode?: 401 | 503 };
    return {
      statusCode: failure.statusCode || 503,
      body: {
        ok: false,
        error: failure.message || "No se pudo comprobar la sesión con Firebase.",
      },
    };
  }

  if (!decoded || !decoded.uid) {
    return {
      statusCode: 401,
      body: { ok: false, error: "No autenticado: Token inválido o ausente." },
    };
  }
  if (decoded.aud !== EXPECTED_FIREBASE_PROJECT_ID) {
    return {
      statusCode: 403,
      body: { ok: false, error: "Proyecto Firebase no coincidente." },
    };
  }

  const cleanEmail = normalizeEmailInput(decoded.email);
  if (!decoded.email_verified || !isValidEmailFormat(cleanEmail)) {
    return {
      statusCode: 403,
      body: { ok: false, error: "Se requiere una cuenta Google con correo verificado." },
    };
  }

  let resolvedRole: ClubApplicationRole;
  let resolvedNombre = (typeof decoded.name === "string" ? decoded.name.trim() : "") || cleanEmail.split("@")[0];
  let resolvedModules: string[] = [];

  if (cleanEmail === ADMIN_AUTHORIZED_EMAIL) {
    const adminCheck = evaluateDecodedClubToken(
      decoded,
      [],
      null,
      deps.getAdminConfiguredUid(),
      null
    );
    if (!adminCheck.allowed) {
      return { statusCode: adminCheck.statusCode, body: { ok: false, error: adminCheck.error } };
    }
    resolvedRole = "ADMIN";
    resolvedModules = [...VALID_CLUB_MODULES];
  } else {
    let clubUser: (ServerClubUserAccessState & { id: string }) | null = null;
    try {
      clubUser = await deps.firestoreRepo.getClubUser(cleanEmail);
    } catch (err) {
      return {
        statusCode: 503,
        body: {
          ok: false,
          error: sanitizeServerErrorMessage(err, "No se pudo verificar el perfil de acceso en Firestore."),
        },
      };
    }

    if (!clubUser && cleanEmail === ALEJANDRO_AUTHORIZED_EMAIL) {
      let scoutAccess: ServerScoutAccessState | null = null;
      try {
        scoutAccess = await deps.firestoreRepo.getScoutAccess();
      } catch (err) {
        return {
          statusCode: 503,
          body: {
            ok: false,
            error: sanitizeServerErrorMessage(err, "No se pudo verificar el perfil del observador."),
          },
        };
      }
      if (!scoutAccess || scoutAccess.email !== ALEJANDRO_AUTHORIZED_EMAIL) {
        return {
          statusCode: 403,
          body: { ok: false, error: "Perfil de observador inexistente o no válido." },
        };
      }
      if (!scoutAccess.active) {
        return {
          statusCode: 403,
          body: { ok: false, error: "La cuenta de observador está desactivada." },
        };
      }
      if ((scoutAccess.uidLocked || scoutAccess.uid) && scoutAccess.uid !== decoded.uid) {
        return {
          statusCode: 403,
          body: { ok: false, error: "El UID no coincide con el vínculo autorizado y sellado." },
        };
      }

      const migratedModules = sanitizeModulesList(scoutAccess.allowedModules);
      const migratedUid = (scoutAccess.uid || "").trim();
      const migratedUidLocked = Boolean(scoutAccess.uidLocked && migratedUid);
      const migratedNombre = (
        typeof decoded.name === "string" && decoded.name.trim()
          ? decoded.name.trim()
          : "Alejandro Saguar"
      ).slice(0, 80);

      try {
        clubUser = await deps.firestoreRepo.upsertClubUser({
          email: ALEJANDRO_AUTHORIZED_EMAIL,
          nombre: migratedNombre,
          role: "SCOUT_EDITOR",
          active: true,
          allowedModules: migratedModules,
          uid: migratedUid,
          uidLocked: migratedUidLocked,
          updatedBy: ADMIN_AUTHORIZED_EMAIL,
        });
      } catch (err) {
        return {
          statusCode: 503,
          body: {
            ok: false,
            error: sanitizeServerErrorMessage(
              err,
              "No se pudo migrar el perfil autorizado de Alejandro en Firestore."
            ),
          },
        };
      }
    }

    if (!clubUser && cleanEmail === JAVIER_AUTHORIZED_EMAIL) {
      try {
        const alejandroClubUser = await deps.firestoreRepo
          .getClubUser(ALEJANDRO_AUTHORIZED_EMAIL)
          .catch(() => null);
        const scoutAccess =
          alejandroClubUser && alejandroClubUser.allowedModules.length > 0
            ? null
            : await deps.firestoreRepo.getScoutAccess().catch(() => null);
        const initialModules =
          alejandroClubUser && alejandroClubUser.allowedModules.length > 0
            ? [...alejandroClubUser.allowedModules]
            : scoutAccess
              ? [...scoutAccess.allowedModules]
              : [];
        const initialNombre = (
          typeof decoded.name === "string" && decoded.name.trim()
            ? decoded.name.trim()
            : "Javier"
        ).slice(0, 80);
        clubUser = await deps.firestoreRepo.upsertClubUser({
          email: JAVIER_AUTHORIZED_EMAIL,
          nombre: initialNombre,
          role: "SCOUT_EDITOR",
          active: true,
          allowedModules: initialModules,
          uid: "",
          uidLocked: false,
          updatedBy: ADMIN_AUTHORIZED_EMAIL,
        });
      } catch (err) {
        return {
          statusCode: 503,
          body: {
            ok: false,
            error: sanitizeServerErrorMessage(
              err,
              "No se pudo inicializar el perfil autorizado de Javier en Firestore."
            ),
          },
        };
      }
    }

    if (!clubUser || clubUser.email !== cleanEmail) {
      return {
        statusCode: 403,
        body: { ok: false, error: "Cuenta no autorizada en Captación y Scouting." },
      };
    }
    if (!clubUser.active) {
      return {
        statusCode: 403,
        body: { ok: false, error: "Tu cuenta se encuentra desactivada por el administrador." },
      };
    }

    if (!clubUser.uidLocked && !clubUser.uid) {
      try {
        clubUser = await deps.firestoreRepo.sealClubUserUid(cleanEmail, decoded.uid);
      } catch (err) {
        return {
          statusCode: 403,
          body: {
            ok: false,
            error: sanitizeServerErrorMessage(err, "No se pudo sellar el UID de la cuenta."),
          },
        };
      }
    } else if (!clubUser.uidLocked || clubUser.uid !== decoded.uid) {
      return {
        statusCode: 403,
        body: { ok: false, error: "El UID no coincide con el vínculo autorizado y sellado." },
      };
    }

    resolvedRole = clubUser.role;
    resolvedNombre = clubUser.nombre || resolvedNombre;
    if (
      cleanEmail === JAVIER_AUTHORIZED_EMAIL &&
      clubUser.role === "SCOUT_EDITOR" &&
      clubUser.allowedModules.length === 0
    ) {
      const alejandroClubUser = await deps.firestoreRepo
        .getClubUser(ALEJANDRO_AUTHORIZED_EMAIL)
        .catch(() => null);
      const scoutAccess =
        alejandroClubUser && alejandroClubUser.allowedModules.length > 0
          ? null
          : await deps.firestoreRepo.getScoutAccess().catch(() => null);
      const inheritedModules =
        alejandroClubUser && alejandroClubUser.allowedModules.length > 0
          ? sanitizeModulesList(alejandroClubUser.allowedModules)
          : scoutAccess
            ? sanitizeModulesList(scoutAccess.allowedModules)
            : [];
      if (inheritedModules.length > 0) {
        clubUser = await deps.firestoreRepo.upsertClubUser({
          email: JAVIER_AUTHORIZED_EMAIL,
          nombre: resolvedNombre,
          role: "SCOUT_EDITOR",
          active: clubUser.active,
          allowedModules: inheritedModules,
          uid: clubUser.uid,
          uidLocked: clubUser.uidLocked,
          updatedBy: ADMIN_AUTHORIZED_EMAIL,
        });
      }
    }
    resolvedModules =
      clubUser.role === "ADMIN" ? [...VALID_CLUB_MODULES] : clubUser.allowedModules;
  }

  // Note: Custom claim auto-issuance stays disabled in Phase 2 per security plan.
  const hasSupabaseRoleClaim = decoded.role === "authenticated";

  if (deps.supabaseRepo.hasUrlOnlyMissingServiceKey) {
    return {
      statusCode: 503,
      body: {
        ok: false,
        error: "Falta SUPABASE_SERVICE_ROLE_KEY en el servidor para sincronizar la sesión con Supabase.",
        syncState: {
          firestoreSynced: true,
          supabaseSynced: false,
          status: "pending_supabase",
          recoverable: true,
        } satisfies ClubUserSyncState,
      },
    };
  }

  let supabaseSynced = false;
  let syncStatus: ClubUserSyncStatus = "supabase_not_configured";
  if (deps.supabaseRepo.isConfigured) {
    const sbRes = await deps.supabaseRepo.upsertUserByEmail({
      nombre: resolvedNombre.slice(0, 80),
      email: cleanEmail,
      role: resolvedRole,
      firebase_uid: decoded.uid,
      active: true,
      allowed_modules: resolvedModules,
      updated_at: new Date().toISOString(),
    });
    if (sbRes.error) {
      return {
        statusCode: 502,
        body: {
          ok: false,
          error: `Sesión verificada en Firebase, pero falló la sincronización con Supabase (${sbRes.error}).`,
          syncState: {
            firestoreSynced: true,
            supabaseSynced: false,
            status: "supabase_error",
            recoverable: true,
            detail: sbRes.error,
          } satisfies ClubUserSyncState,
        },
      };
    }
    supabaseSynced = true;
    syncStatus = "synced";
  }

  return {
    statusCode: 200,
    body: {
      ok: true,
      identity: {
        uid: decoded.uid,
        email: cleanEmail,
        nombre: resolvedNombre,
        role: resolvedRole,
        allowedModules: resolvedModules,
      },
      hasSupabaseRoleClaim,
      claimsIssuanceEnabled: false,
      syncState: {
        firestoreSynced: true,
        supabaseSynced,
        status: syncStatus,
        recoverable: !supabaseSynced,
      } satisfies ClubUserSyncState,
    },
  };
}

export function resetDefaultClubAdminUsersDependenciesForTest(): void {
  cachedDefaultDeps = null;
}

export { readClubUserAccessFromFirestore };
