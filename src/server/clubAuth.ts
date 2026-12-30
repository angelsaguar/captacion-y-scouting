import { cert, getApps, initializeApp, type App } from "firebase-admin/app";
import { getAuth, type DecodedIdToken } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";

export const EXPECTED_FIREBASE_PROJECT_ID = "gen-lang-client-0091658680";
export const ADMIN_AUTHORIZED_EMAIL = "angel.saguar@telefonica.net";
export const ALEJANDRO_AUTHORIZED_EMAIL = "asaguar04@gmail.com";
export const JAVIER_AUTHORIZED_EMAIL = "javier.futbol@gmail.com";
export const FIRESTORE_DATABASE_ID = "ai-studio-remixcaptacionys-b51f65a2-fce1-4849-a665-604b0915604c";
export const SCOUT_ACCESS_DOCUMENT = "club_access/alejandro_scout";
export const CLUB_USERS_COLLECTION = "club_users";
const CLUB_ADMIN_FIREBASE_APP_NAME = "club-admin-server";

const VALID_MODULES = new Set([
  "scouting",
  "campograma",
  "needs",
  "gestion-equipo",
  "estadisticas-rivales",
]);

export interface FirebaseServiceAccountConfig {
  projectId: string;
  clientEmail: string;
  privateKey: string;
}

export type FirebaseAdminCredentialMode = "service_account" | "adc_fallback";

export interface FirebaseAdminCredentialStatus {
  mode: FirebaseAdminCredentialMode;
  hasServiceAccountJson: boolean;
  projectId: string;
  databaseId: string;
}

/**
 * Parses the optional server-only service account JSON used by Vercel.
 * The private key is never logged or returned to client-facing code.
 */
export function parseFirebaseServiceAccount(raw: string): FirebaseServiceAccountConfig {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON debe contener JSON válido.");
  }

  if (!parsed || typeof parsed !== "object") {
    throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON no contiene una cuenta de servicio válida.");
  }

  const account = parsed as Record<string, unknown>;
  const projectId = typeof account.project_id === "string" ? account.project_id.trim() : "";
  const clientEmail = typeof account.client_email === "string" ? account.client_email.trim() : "";
  const privateKey = typeof account.private_key === "string"
    ? account.private_key.replace(/\\n/g, "\n").trim()
    : "";

  if (projectId !== EXPECTED_FIREBASE_PROJECT_ID) {
    throw new Error("La cuenta de servicio no pertenece al proyecto Firebase esperado.");
  }
  if (!clientEmail || !privateKey.includes("-----BEGIN PRIVATE KEY-----") ||
      !privateKey.includes("-----END PRIVATE KEY-----")) {
    throw new Error("La cuenta de servicio no contiene client_email y private_key válidos.");
  }

  return { projectId, clientEmail, privateKey };
}

const rawServiceAccountJson = (process.env.FIREBASE_SERVICE_ACCOUNT_JSON || "").trim();
const firebaseAdminCredentialMode: FirebaseAdminCredentialMode = rawServiceAccountJson
  ? "service_account"
  : "adc_fallback";

function ensureAdminFirebaseApp(): App {
  const existingApps = getApps();
  const existingNamed = existingApps.find((app) => app.name === CLUB_ADMIN_FIREBASE_APP_NAME);
  if (existingNamed) return existingNamed;

  const appOptions = rawServiceAccountJson
    ? {
        projectId: EXPECTED_FIREBASE_PROJECT_ID,
        credential: cert(parseFirebaseServiceAccount(rawServiceAccountJson)),
      }
    : {
        // Local environments may use Application Default Credentials.
        // Vercel must provide FIREBASE_SERVICE_ACCOUNT_JSON with Firestore IAM permissions.
        projectId: EXPECTED_FIREBASE_PROJECT_ID,
      };

  if (existingApps.length === 0) {
    return initializeApp(appOptions);
  }

  // If another module initialized [DEFAULT] earlier without our service account,
  // isolate our admin SDK client into a dedicated named app so credentials are never lost.
  return initializeApp(appOptions, CLUB_ADMIN_FIREBASE_APP_NAME);
}

const adminApp = ensureAdminFirebaseApp();
const adminDb = getFirestore(adminApp, FIRESTORE_DATABASE_ID);

export function getFirebaseAdminCredentialStatus(): FirebaseAdminCredentialStatus {
  return {
    mode: firebaseAdminCredentialMode,
    hasServiceAccountJson: Boolean(rawServiceAccountJson),
    projectId: EXPECTED_FIREBASE_PROJECT_ID,
    databaseId: FIRESTORE_DATABASE_ID,
  };
}

export function getAdminFirestoreDb() {
  return adminDb;
}

export function getAdminAuth() {
  return getAuth(adminApp);
}

export interface ServerScoutAccessState {
  email: string;
  uid: string;
  uidLocked: boolean;
  active: boolean;
  allowedModules: string[];
}

export interface ServerClubUserAccessState {
  email: string;
  uid: string;
  uidLocked: boolean;
  active: boolean;
  role: "ADMIN" | "SCOUT_EDITOR";
  allowedModules: string[];
  nombre?: string;
}

export type ClubApplicationRole = "admin" | "scout" | "ADMIN" | "SCOUT_EDITOR";

export function isClubAdminRole(role?: string | null): boolean {
  return role === "admin" || role === "ADMIN";
}

export function clubUserEmailToDocId(email: string): string {
  return email
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "_")
    .slice(0, 128);
}

export interface ClubIdentity {
  uid: string;
  email: string;
  role: ClubApplicationRole;
}

export interface ClubTokenVerificationResult {
  allowed: boolean;
  statusCode: 200 | 401 | 403;
  error?: string;
  role?: ClubApplicationRole;
  email?: string;
  uid?: string;
}

export type AuthorizationResult =
  | { ok: true; identity: ClubIdentity }
  | { ok: false; statusCode: 401 | 403 | 503; error: string };

export async function readScoutAccessFromFirestore(): Promise<ServerScoutAccessState | null> {
  const snapshot = await adminDb.doc(SCOUT_ACCESS_DOCUMENT).get();
  if (!snapshot.exists) return null;
  const data = snapshot.data() || {};
  return {
    email: typeof data.email === "string" ? data.email.trim().toLowerCase() : "",
    uid: typeof data.uid === "string" ? data.uid.trim() : "",
    uidLocked: data.uidLocked === true,
    active: data.active === true,
    allowedModules: Array.isArray(data.allowedModules)
      ? data.allowedModules.filter((module: unknown): module is string =>
          typeof module === "string" && VALID_MODULES.has(module)
        )
      : [],
  };
}

export async function readClubUserAccessFromFirestore(
  email: string
): Promise<ServerClubUserAccessState | null> {
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail) return null;
  const docId = clubUserEmailToDocId(cleanEmail);
  if (!docId) return null;
  const snapshot = await adminDb.doc(`${CLUB_USERS_COLLECTION}/${docId}`).get();
  if (!snapshot.exists) return null;
  const data = snapshot.data() || {};
  const role = data.role === "ADMIN" ? "ADMIN" : "SCOUT_EDITOR";
  return {
    email: typeof data.email === "string" ? data.email.trim().toLowerCase() : "",
    uid: typeof data.uid === "string" ? data.uid.trim() : "",
    uidLocked: data.uidLocked === true,
    active: data.active === true,
    role,
    nombre: typeof data.nombre === "string" ? data.nombre.trim() : undefined,
    allowedModules:
      role === "ADMIN"
        ? Array.from(VALID_MODULES)
        : Array.isArray(data.allowedModules)
          ? data.allowedModules.filter(
              (module: unknown): module is string =>
                typeof module === "string" && VALID_MODULES.has(module)
            )
          : [],
  };
}

export function evaluateDecodedClubToken(
  decoded: DecodedIdToken | null | undefined,
  requiredModules: string[] = [],
  scoutAccess: ServerScoutAccessState | null = null,
  adminUid: string = (process.env.CLUB_ADMIN_FIREBASE_UID || "").trim(),
  clubUserAccess: ServerClubUserAccessState | null = null
): ClubTokenVerificationResult {
  if (!decoded || !decoded.uid) {
    return { allowed: false, statusCode: 401, error: "No autenticado: Token inválido o ausente." };
  }
  if (decoded.aud !== EXPECTED_FIREBASE_PROJECT_ID) {
    return { allowed: false, statusCode: 403, error: "Proyecto Firebase no coincidente." };
  }

  const email = (decoded.email || "").trim().toLowerCase();
  if (!decoded.email_verified || !email) {
    return { allowed: false, statusCode: 403, error: "Se requiere una cuenta con correo verificado." };
  }

  if (email === ADMIN_AUTHORIZED_EMAIL) {
    if (!adminUid || decoded.uid !== adminUid) {
      return {
        allowed: false,
        statusCode: 403,
        error: "Identidad de administrador no vinculada al UID autorizado del entorno.",
      };
    }
    return { allowed: true, statusCode: 200, role: "admin", email, uid: decoded.uid };
  }

  if (email === ALEJANDRO_AUTHORIZED_EMAIL) {
    if (clubUserAccess && clubUserAccess.email === ALEJANDRO_AUTHORIZED_EMAIL) {
      if (!clubUserAccess.active) {
        return { allowed: false, statusCode: 403, error: "Tu cuenta se encuentra desactivada por el administrador." };
      }
      if (!clubUserAccess.uidLocked || !clubUserAccess.uid || clubUserAccess.uid !== decoded.uid) {
        return { allowed: false, statusCode: 403, error: "El UID no coincide con el vínculo autorizado y sellado." };
      }
      if (
        requiredModules.length > 0 &&
        !requiredModules.some((module) => clubUserAccess.allowedModules.includes(module))
      ) {
        return {
          allowed: false,
          statusCode: 403,
          error: "No está habilitado ninguno de los módulos requeridos: " + requiredModules.join(" / "),
        };
      }

      return { allowed: true, statusCode: 200, role: clubUserAccess.role, email, uid: decoded.uid };
    }

    if (!scoutAccess || scoutAccess.email !== ALEJANDRO_AUTHORIZED_EMAIL) {
      return { allowed: false, statusCode: 403, error: "Perfil de observador inexistente o no válido." };
    }
    if (!scoutAccess.active) {
      return { allowed: false, statusCode: 403, error: "La cuenta de observador está desactivada." };
    }
    if (!scoutAccess.uidLocked || !scoutAccess.uid || scoutAccess.uid !== decoded.uid) {
      return { allowed: false, statusCode: 403, error: "El UID no coincide con el vínculo autorizado y sellado." };
    }
    if (requiredModules.length > 0 && !requiredModules.some((module) => scoutAccess.allowedModules.includes(module))) {
      return {
        allowed: false,
        statusCode: 403,
        error: "No está habilitado ninguno de los módulos requeridos: " + requiredModules.join(" / "),
      };
    }

    return { allowed: true, statusCode: 200, role: "SCOUT_EDITOR", email, uid: decoded.uid };
  }

  if (!clubUserAccess || clubUserAccess.email !== email) {
    return { allowed: false, statusCode: 403, error: "Cuenta no autorizada en Captación y Scouting." };
  }
  if (!clubUserAccess.active) {
    return { allowed: false, statusCode: 403, error: "Tu cuenta se encuentra desactivada por el administrador." };
  }
  if (!clubUserAccess.uidLocked || !clubUserAccess.uid || clubUserAccess.uid !== decoded.uid) {
    return { allowed: false, statusCode: 403, error: "El UID no coincide con el vínculo autorizado y sellado." };
  }
  if (clubUserAccess.role === "ADMIN") {
    return { allowed: true, statusCode: 200, role: "ADMIN", email, uid: decoded.uid };
  }
  if (
    requiredModules.length > 0 &&
    !requiredModules.some((module) => clubUserAccess.allowedModules.includes(module))
  ) {
    return {
      allowed: false,
      statusCode: 403,
      error: "No está habilitado ninguno de los módulos requeridos: " + requiredModules.join(" / "),
    };
  }

  return { allowed: true, statusCode: 200, role: "SCOUT_EDITOR", email, uid: decoded.uid };
}

/**
 * Server-only authorization for Vercel API handlers.
 * Firestore failures fail closed and are reported as 503, not as an authenticated request.
 */

export type FirebaseTokenVerificationFailure = {
  statusCode: 401 | 503;
  message: string;
  code: string;
};

/** Maps definitive credential failures to 401 and infrastructure/verification outages to 503. */
export function classifyFirebaseTokenVerificationError(error: unknown): FirebaseTokenVerificationFailure {
  const code = typeof error === "object" && error !== null && "code" in error
    ? String((error as { code?: unknown }).code || "")
    : "";
  const invalidCredentialCodes = new Set([
    "auth/argument-error",
    "auth/invalid-id-token",
    "auth/id-token-expired",
    "auth/id-token-revoked",
    "auth/user-disabled",
    "auth/user-not-found",
  ]);
  if (invalidCredentialCodes.has(code)) {
    return {
      statusCode: 401,
      message: "Sesión no válida, revocada o deshabilitada. Vuelve a iniciar sesión.",
      code,
    };
  }
  return {
    statusCode: 503,
    message: "No se pudo comprobar la sesión con Firebase. Inténtalo de nuevo.",
    code: code || "auth/verification-unavailable",
  };
}

/** Verifies signature, expiry, revocation and disabled-user status. Server-only. */
export async function verifyClubIdToken(token: string): Promise<DecodedIdToken> {
  try {
    return await getAdminAuth().verifyIdToken(token, true);
  } catch (error) {
    const failure = classifyFirebaseTokenVerificationError(error);
    const wrapped = new Error(failure.message) as Error & { statusCode: 401 | 503; code: string };
    wrapped.statusCode = failure.statusCode;
    wrapped.code = failure.code;
    throw wrapped;
  }
}

export interface AuthorizeClubRequestOptions {
  adminOnly?: boolean;
}

export async function authorizeClubRequest(
  authorizationHeader: string | string[] | undefined,
  requiredModules: string[] = [],
  options: AuthorizeClubRequestOptions = {}
): Promise<AuthorizationResult> {
  if (typeof authorizationHeader !== "string" || !authorizationHeader.startsWith("Bearer ")) {
    return { ok: false, statusCode: 401, error: "No autenticado: se requiere una sesión válida." };
  }

  const token = authorizationHeader.slice("Bearer ".length).trim();
  if (!token) {
    return { ok: false, statusCode: 401, error: "No autenticado: token vacío." };
  }

  let decoded: DecodedIdToken;
  try {
    decoded = await verifyClubIdToken(token);
  } catch (error) {
    const failure = error as Error & { statusCode?: 401 | 503 };
    return { ok: false, statusCode: failure.statusCode || 503, error: failure.message || "No se pudo comprobar la sesión con Firebase. Inténtalo de nuevo." };
  }

  const cleanEmail = (decoded.email || "").trim().toLowerCase();
  let scoutAccess: ServerScoutAccessState | null = null;
  let clubUserAccess: ServerClubUserAccessState | null = null;
  if (cleanEmail === ALEJANDRO_AUTHORIZED_EMAIL) {
    try {
      clubUserAccess = await readClubUserAccessFromFirestore(cleanEmail);
      if (!clubUserAccess) {
        scoutAccess = await readScoutAccessFromFirestore();
      }
    } catch {
      return {
        ok: false,
        statusCode: 503,
        error: "No se pudo verificar el perfil de acceso. Inténtalo de nuevo.",
      };
    }
  } else if (cleanEmail !== ADMIN_AUTHORIZED_EMAIL && cleanEmail) {
    try {
      clubUserAccess = await readClubUserAccessFromFirestore(cleanEmail);
    } catch {
      return {
        ok: false,
        statusCode: 503,
        error: "No se pudo verificar el perfil de acceso. Inténtalo de nuevo.",
      };
    }
  }

  const evaluation = evaluateDecodedClubToken(
    decoded,
    requiredModules,
    scoutAccess,
    undefined,
    clubUserAccess
  );
  if (!evaluation.allowed || !evaluation.uid || !evaluation.email || !evaluation.role) {
    return {
      ok: false,
      statusCode: evaluation.statusCode === 200 ? 403 : evaluation.statusCode,
      error: evaluation.error || "Acceso no autorizado.",
    };
  }

  if (options.adminOnly && !isClubAdminRole(evaluation.role)) {
    return {
      ok: false,
      statusCode: 403,
      error: "Acceso restringido exclusivamente al Administrador Principal (angel.saguar@telefonica.net).",
    };
  }

  return {
    ok: true,
    identity: {
      uid: evaluation.uid,
      email: evaluation.email,
      role: evaluation.role,
    },
  };
}

function normalizeOriginFromHost(rawHost: string | undefined): string {
  const trimmed = (rawHost || "").trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("https://") || trimmed.startsWith("http://")) {
    return trimmed.replace(/\/+$/, "");
  }
  return `https://${trimmed.replace(/\/+$/, "")}`;
}

export function getAllowedApiOrigins(): Set<string> {
  const configured = (process.env.APP_ALLOWED_ORIGINS || "")
    .split(",")
    .map((origin) => origin.trim().replace(/\/+$/, ""))
    .filter(Boolean);
  const vercelOrigins = [
    normalizeOriginFromHost(process.env.VERCEL_URL),
    normalizeOriginFromHost(process.env.VERCEL_BRANCH_URL),
    normalizeOriginFromHost(process.env.VERCEL_PROJECT_PRODUCTION_URL),
  ].filter(Boolean);
  return new Set([
    "https://captacion-y-scouting.vercel.app",
    "http://localhost:3000",
    "http://localhost:5173",
    ...vercelOrigins,
    ...configured,
  ]);
}

/** Applies an allow-list CORS policy. CORS is not a substitute for authentication. */
export function applyApiCors(req: any, res: any, methods: string[]): boolean {
  const origin = typeof req.headers?.origin === "string" ? req.headers.origin : "";
  if (origin && !getAllowedApiOrigins().has(origin)) return false;
  if (origin) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Methods", [...methods, "OPTIONS"].join(", "));
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
  res.setHeader("Access-Control-Max-Age", "600");
  return true;
}
