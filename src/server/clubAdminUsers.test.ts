import { describe, it } from "node:test";
import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";

process.env.SKIP_SERVER_AUTOSTART = "true";

import {
  ADMIN_AUTHORIZED_EMAIL,
  ALEJANDRO_AUTHORIZED_EMAIL,
  EXPECTED_FIREBASE_PROJECT_ID,
  JAVIER_AUTHORIZED_EMAIL,
  authorizeClubRequest,
  clubUserEmailToDocId,
  getAllowedApiOrigins,
  type ServerClubUserAccessState,
  type ServerScoutAccessState,
} from "./clubAuth.ts";
import {
  createSupabaseAdminUsersRepository,
  extractSupabaseErrorInfo,
  handleClubSessionSync,
  handleGetAdminUsers,
  handleUpsertAdminUser,
  sanitizeServerErrorMessage,
  type ClubAdminUsersDependencies,
  type FirestoreUsersRepository,
  type SupabaseUserRecord,
  type SupabaseUsersRepository,
} from "./clubAdminUsers.ts";
import adminUsersHandler from "../../api/admin/users.ts";
import clubSessionHandler from "../../api/club/session.ts";

function createInMemoryRepos() {
  const firestoreMap = new Map<string, ServerClubUserAccessState & { id: string; updatedBy?: string }>();
  const supabaseMap = new Map<string, SupabaseUserRecord>();
  let supabaseForceError: string | null = null;
  let supabaseConfigured = true;
  let missingServiceKey = false;
  let scoutAccess: ServerScoutAccessState | null = null;

  const firestoreRepo: FirestoreUsersRepository = {
    async listClubUsers() {
      return Array.from(firestoreMap.values()).map((u) => ({ ...u, allowedModules: [...u.allowedModules] }));
    },
    async getClubUser(email: string) {
      const item = firestoreMap.get(email.trim().toLowerCase());
      return item ? { ...item, allowedModules: [...item.allowedModules] } : null;
    },
    async upsertClubUser(params) {
      const cleanEmail = params.email.trim().toLowerCase();
      const docId = clubUserEmailToDocId(cleanEmail);
      const saved: ServerClubUserAccessState & { id: string; updatedBy?: string } = {
        id: docId,
        email: cleanEmail,
        nombre: params.nombre,
        role: params.role,
        active: params.active,
        allowedModules: [...params.allowedModules],
        uid: params.uid,
        uidLocked: params.uidLocked,
        updatedBy: params.updatedBy,
      };
      firestoreMap.set(cleanEmail, saved);
      return { ...saved, allowedModules: [...saved.allowedModules] };
    },
    async sealClubUserUid(email: string, uid: string) {
      const cleanEmail = email.trim().toLowerCase();
      const existing = firestoreMap.get(cleanEmail);
      if (!existing || !existing.active) {
        throw new Error("Cuenta no autorizada o inactiva.");
      }
      if (existing.uidLocked || existing.uid) {
        if (existing.uid !== uid) throw new Error("UID conflict");
        return existing;
      }
      const updated = { ...existing, uid, uidLocked: true, updatedBy: cleanEmail };
      firestoreMap.set(cleanEmail, updated);
      return { ...updated, allowedModules: [...updated.allowedModules] };
    },
    async getScoutAccess() {
      return scoutAccess;
    },
  };

  const supabaseRepo: SupabaseUsersRepository = {
    get isConfigured() {
      return supabaseConfigured && !missingServiceKey;
    },
    get hasUrlOnlyMissingServiceKey() {
      return missingServiceKey;
    },
    async listUsers() {
      if (supabaseForceError) return { data: [], error: supabaseForceError };
      return { data: Array.from(supabaseMap.values()), error: null };
    },
    async upsertUserByEmail(row) {
      if (supabaseForceError) return { data: null, error: supabaseForceError };
      const cleanEmail = row.email.trim().toLowerCase();
      const prev = supabaseMap.get(cleanEmail);
      const saved: SupabaseUserRecord = {
        id: prev?.id || `sb-uuid-${supabaseMap.size + 1}`,
        ...row,
        email: cleanEmail,
        invited_by: row.invited_by ?? prev?.invited_by ?? null,
      };
      supabaseMap.set(cleanEmail, saved);
      return { data: saved, error: null };
    },
  };

  return {
    firestoreMap,
    supabaseMap,
    firestoreRepo,
    supabaseRepo,
    setSupabaseError: (msg: string | null) => {
      supabaseForceError = msg;
    },
    setSupabaseConfigured: (configured: boolean, missingKey = false) => {
      supabaseConfigured = configured;
      missingServiceKey = missingKey;
    },
    setScoutAccess: (cfg: ServerScoutAccessState | null) => {
      scoutAccess = cfg;
    },
  };
}

function buildDeps(
  repos: ReturnType<typeof createInMemoryRepos>,
  tokens: Record<string, any>
): ClubAdminUsersDependencies {
  const verifyIdToken = async (token: string) => {
    const decoded = tokens[token];
    if (!decoded) {
      const err = new Error("Sesión no válida o revocada.") as Error & { statusCode?: number; code?: string };
      err.statusCode = 401;
      err.code = "auth/id-token-revoked";
      throw err;
    }
    return decoded;
  };

  return {
    getAdminConfiguredUid: () => "uid-admin-angel",
    verifyIdToken,
    firestoreRepo: repos.firestoreRepo,
    supabaseRepo: repos.supabaseRepo,
    async authorizeAdmin(authorizationHeader) {
      if (typeof authorizationHeader !== "string" || !authorizationHeader.startsWith("Bearer ")) {
        return { ok: false, statusCode: 401, error: "No autenticado: se requiere una sesión válida." };
      }
      const token = authorizationHeader.slice("Bearer ".length).trim();
      if (!token) {
        return { ok: false, statusCode: 401, error: "No autenticado: token vacío." };
      }
      let decoded: any;
      try {
        decoded = await verifyIdToken(token);
      } catch (err: any) {
        return { ok: false, statusCode: err?.statusCode || 401, error: err?.message || "Token inválido." };
      }
      const email = String(decoded.email || "").trim().toLowerCase();
      if (!decoded.email_verified || decoded.aud !== EXPECTED_FIREBASE_PROJECT_ID) {
        return { ok: false, statusCode: 403, error: "Acceso denegado." };
      }
      if (email === ADMIN_AUTHORIZED_EMAIL && decoded.uid === "uid-admin-angel") {
        return { ok: true, identity: { uid: decoded.uid, email, role: "ADMIN" } };
      }
      const cu = await repos.firestoreRepo.getClubUser(email);
      if (!cu || !cu.active || !cu.uidLocked || cu.uid !== decoded.uid) {
        return { ok: false, statusCode: 403, error: "Cuenta no autorizada." };
      }
      if (cu.role !== "ADMIN") {
        return {
          ok: false,
          statusCode: 403,
          error: "Acceso restringido exclusivamente al Administrador Principal.",
        };
      }
      return { ok: true, identity: { uid: decoded.uid, email, role: "ADMIN" } };
    },
  };
}

function createMockRes() {
  const headers: Record<string, string> = {};
  let statusCode = 200;
  let jsonBody: any = null;
  let ended = false;
  const res = {
    setHeader(k: string, v: string) {
      headers[k.toLowerCase()] = v;
    },
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(body: any) {
      jsonBody = body;
      return res;
    },
    end() {
      ended = true;
      return res;
    },
  };
  return {
    res,
    getStatus: () => statusCode,
    getBody: () => jsonBody,
    getHeaders: () => headers,
    isEnded: () => ended,
  };
}

describe("FASE 2 — Backend compartido y endpoints Vercel (/api/admin/users y /api/club/session)", () => {
  it("permite al ADMIN listar, crear y sincronizar usuarios en Firestore y Supabase sin duplicados", async () => {
    const repos = createInMemoryRepos();
    const deps = buildDeps(repos, {
      "token-admin": {
        uid: "uid-admin-angel",
        aud: EXPECTED_FIREBASE_PROJECT_ID,
        email: ADMIN_AUTHORIZED_EMAIL,
        email_verified: true,
      },
    });

    // POST /api/admin/users crea ayudante en Firestore y Supabase
    const postRes = await handleUpsertAdminUser(
      "Bearer token-admin",
      {
        email: "ayudante1@club.es",
        nombre: "Ayudante Uno",
        role: "SCOUT_EDITOR",
        active: true,
        allowedModules: ["scouting", "campograma", "needs", "gestion-equipo", "estadisticas-rivales"],
      },
      deps
    );
    assert.equal(postRes.statusCode, 200);
    assert.equal(postRes.body.ok, true);
    assert.equal((postRes.body.syncState as any).status, "synced");
    assert.equal(repos.firestoreMap.size, 1);
    assert.equal(repos.supabaseMap.size, 1);
    assert.equal(repos.supabaseMap.get("ayudante1@club.es")?.role, "SCOUT_EDITOR");

    // Re-upsert es idempotente y no duplica usuarios
    const updateRes = await handleUpsertAdminUser(
      "Bearer token-admin",
      {
        email: "ayudante1@club.es",
        nombre: "Ayudante Uno Editado",
        role: "SCOUT_EDITOR",
        allowedModules: ["scouting", "gestion-equipo"],
      },
      deps
    );
    assert.equal(updateRes.statusCode, 200);
    assert.equal(repos.firestoreMap.size, 1);
    assert.equal(repos.supabaseMap.size, 1);
    assert.deepEqual(repos.supabaseMap.get("ayudante1@club.es")?.allowed_modules, [
      "scouting",
      "gestion-equipo",
    ]);

    // GET /api/admin/users devuelve usuarios con estado de sincronización "synced"
    const getRes = await handleGetAdminUsers("Bearer token-admin", deps);
    assert.equal(getRes.statusCode, 200);
    assert.equal(getRes.body.ok, true);
    const list = getRes.body.users as any[];
    assert.equal(list.length, 1);
    assert.equal(list[0].syncState.status, "synced");
  });

  it("bloquea con 403 a SCOUT_EDITOR y a usuarios no autorizados en /api/admin/users, y con 401 a sesiones inválidas", async () => {
    const repos = createInMemoryRepos();
    await repos.firestoreRepo.upsertClubUser({
      email: "ayudante1@club.es",
      nombre: "Ayudante",
      role: "SCOUT_EDITOR",
      active: true,
      allowedModules: ["scouting"],
      uid: "uid-assistant-1",
      uidLocked: true,
      updatedBy: ADMIN_AUTHORIZED_EMAIL,
    });

    const deps = buildDeps(repos, {
      "token-assistant": {
        uid: "uid-assistant-1",
        aud: EXPECTED_FIREBASE_PROJECT_ID,
        email: "ayudante1@club.es",
        email_verified: true,
      },
      "token-intruder": {
        uid: "uid-intruder",
        aud: EXPECTED_FIREBASE_PROJECT_ID,
        email: "intruso@gmail.com",
        email_verified: true,
      },
    });

    // 401 sin token o token inválido/revocado
    assert.equal((await handleGetAdminUsers(undefined, deps)).statusCode, 401);
    assert.equal((await handleGetAdminUsers("Bearer token-revoked", deps)).statusCode, 401);
    assert.equal((await handleUpsertAdminUser("Bearer ", { email: "x@y.com" }, deps)).statusCode, 401);

    // 403 para SCOUT_EDITOR en GET y POST /api/admin/users
    const assistantGet = await handleGetAdminUsers("Bearer token-assistant", deps);
    assert.equal(assistantGet.statusCode, 403);
    const assistantPost = await handleUpsertAdminUser(
      "Bearer token-assistant",
      { email: "ayudante1@club.es", role: "ADMIN" },
      deps
    );
    assert.equal(assistantPost.statusCode, 403);

    // 403 para usuario externo no autorizado
    assert.equal((await handleGetAdminUsers("Bearer token-intruder", deps)).statusCode, 403);
    assert.equal(
      (await handleUpsertAdminUser("Bearer token-intruder", { email: "a@b.com" }, deps)).statusCode,
      403
    );
  });

  it("impide degradar o desactivar al Administrador Principal y rechaza roles inválidos", async () => {
    const repos = createInMemoryRepos();
    const deps = buildDeps(repos, {
      "token-admin": {
        uid: "uid-admin-angel",
        aud: EXPECTED_FIREBASE_PROJECT_ID,
        email: ADMIN_AUTHORIZED_EMAIL,
        email_verified: true,
      },
    });

    const demoteRes = await handleUpsertAdminUser(
      "Bearer token-admin",
      { email: ADMIN_AUTHORIZED_EMAIL, role: "SCOUT_EDITOR" },
      deps
    );
    assert.equal(demoteRes.statusCode, 403);

    const deactivateRes = await handleUpsertAdminUser(
      "Bearer token-admin",
      { email: ADMIN_AUTHORIZED_EMAIL, active: false },
      deps
    );
    assert.equal(deactivateRes.statusCode, 403);

    const invalidRoleRes = await handleUpsertAdminUser(
      "Bearer token-admin",
      { email: "nuevo@club.es", role: "SUPERUSER" },
      deps
    );
    assert.equal(invalidRoleRes.statusCode, 400);
  });

  it("valida /api/club/session: sella primer UID, sincroniza firebase_uid en Supabase y nunca emite claims automáticos ni permite auto-escalado", async () => {
    const repos = createInMemoryRepos();
    await repos.firestoreRepo.upsertClubUser({
      email: "ayudante2@club.es",
      nombre: "Ayudante Dos",
      role: "SCOUT_EDITOR",
      active: true,
      allowedModules: ["scouting", "gestion-equipo"],
      uid: "",
      uidLocked: false,
      updatedBy: ADMIN_AUTHORIZED_EMAIL,
    });

    const deps = buildDeps(repos, {
      "token-assistant-2": {
        uid: "FirebaseUidAyudante2_28chars",
        aud: EXPECTED_FIREBASE_PROJECT_ID,
        email: "ayudante2@club.es",
        email_verified: true,
      },
      "token-impersonator": {
        uid: "DifferentUidAttacker",
        aud: EXPECTED_FIREBASE_PROJECT_ID,
        email: "ayudante2@club.es",
        email_verified: true,
      },
      "token-unverified": {
        uid: "FirebaseUidAyudante2_28chars",
        aud: EXPECTED_FIREBASE_PROJECT_ID,
        email: "ayudante2@club.es",
        email_verified: false,
      },
      "token-unknown": {
        uid: "UidDesconocido",
        aud: EXPECTED_FIREBASE_PROJECT_ID,
        email: "desconocido@gmail.com",
        email_verified: true,
      },
    });

    // 401 si falta token o está revocado
    assert.equal((await handleClubSessionSync(undefined, deps)).statusCode, 401);
    assert.equal((await handleClubSessionSync("Bearer bad-token", deps)).statusCode, 401);

    // 403 si email no verificado o no autorizado
    assert.equal((await handleClubSessionSync("Bearer token-unverified", deps)).statusCode, 403);
    assert.equal((await handleClubSessionSync("Bearer token-unknown", deps)).statusCode, 403);

    // Primer login válido: sella UID en Firestore y sincroniza firebase_uid en Supabase manteniendo SCOUT_EDITOR
    const firstSession = await handleClubSessionSync("Bearer token-assistant-2", deps);
    assert.equal(firstSession.statusCode, 200);
    assert.equal(firstSession.body.ok, true);
    assert.equal(firstSession.body.claimsIssuanceEnabled, false);
    assert.equal(firstSession.body.hasSupabaseRoleClaim, false);
    assert.equal((firstSession.body.identity as any).role, "SCOUT_EDITOR");
    assert.equal(
      repos.firestoreMap.get("ayudante2@club.es")?.uid,
      "FirebaseUidAyudante2_28chars"
    );
    assert.equal(repos.firestoreMap.get("ayudante2@club.es")?.uidLocked, true);
    assert.equal(
      repos.supabaseMap.get("ayudante2@club.es")?.firebase_uid,
      "FirebaseUidAyudante2_28chars"
    );
    assert.equal(repos.supabaseMap.get("ayudante2@club.es")?.role, "SCOUT_EDITOR");

    // Intento con distinto UID tras sellado -> 403
    const spoofed = await handleClubSessionSync("Bearer token-impersonator", deps);
    assert.equal(spoofed.statusCode, 403);

    // Suspensión -> 403
    await repos.firestoreRepo.upsertClubUser({
      email: "ayudante2@club.es",
      nombre: "Ayudante Dos",
      role: "SCOUT_EDITOR",
      active: false,
      allowedModules: ["scouting"],
      uid: "FirebaseUidAyudante2_28chars",
      uidLocked: true,
      updatedBy: ADMIN_AUTHORIZED_EMAIL,
    });
    const suspended = await handleClubSessionSync("Bearer token-assistant-2", deps);
    assert.equal(suspended.statusCode, 403);
  });

  it("reporta fallo explícito de sincronización si Supabase falla o falta SUPABASE_SERVICE_ROLE_KEY y permite reintentar sin duplicar", async () => {
    const repos = createInMemoryRepos();
    const deps = buildDeps(repos, {
      "token-admin": {
        uid: "uid-admin-angel",
        aud: EXPECTED_FIREBASE_PROJECT_ID,
        email: ADMIN_AUTHORIZED_EMAIL,
        email_verified: true,
      },
    });

    // 1. Error en Supabase durante alta -> 502 (ok: false, recoverable: true)
    repos.setSupabaseError("connection timeout");
    const failedUpsert = await handleUpsertAdminUser(
      "Bearer token-admin",
      { email: "ayudante3@club.es", role: "SCOUT_EDITOR" },
      deps
    );
    assert.equal(failedUpsert.statusCode, 502);
    assert.equal(failedUpsert.body.ok, false);
    assert.equal((failedUpsert.body.syncState as any).firestoreSynced, true);
    assert.equal((failedUpsert.body.syncState as any).supabaseSynced, false);
    assert.equal((failedUpsert.body.syncState as any).recoverable, true);

    // 2. Recuperación al reintentar cuando Supabase vuelve -> 200 y solo 1 fila en ambos almacenes
    repos.setSupabaseError(null);
    const retryUpsert = await handleUpsertAdminUser(
      "Bearer token-admin",
      { email: "ayudante3@club.es", role: "SCOUT_EDITOR" },
      deps
    );
    assert.equal(retryUpsert.statusCode, 200);
    assert.equal(retryUpsert.body.ok, true);
    assert.equal((retryUpsert.body.syncState as any).status, "synced");
    assert.equal(repos.firestoreMap.size, 1);
    assert.equal(repos.supabaseMap.size, 1);

    // 3. Falta SUPABASE_SERVICE_ROLE_KEY cuando URL sí está configurada -> 503 en alta y en sesión
    repos.setSupabaseConfigured(false, true);
    const missingKeyPost = await handleUpsertAdminUser(
      "Bearer token-admin",
      { email: "ayudante3@club.es", role: "SCOUT_EDITOR" },
      deps
    );
    assert.equal(missingKeyPost.statusCode, 503);
    assert.equal(missingKeyPost.body.ok, false);

    const missingKeySession = await handleClubSessionSync("Bearer token-admin", deps);
    assert.equal(missingKeySession.statusCode, 503);
    assert.equal(missingKeySession.body.ok, false);
  });

  it("handlers Vercel (/api/admin/users y /api/club/session) responden correctamente a OPTIONS, métodos no permitidos y falta de auth sin exponer claves privadas", async () => {
    const mockOpt = createMockRes();
    await adminUsersHandler(
      { method: "OPTIONS", headers: { origin: "http://localhost:3000" } },
      mockOpt.res
    );
    assert.equal(mockOpt.getStatus(), 204);
    assert.equal(mockOpt.isEnded(), true);

    const mockMethod = createMockRes();
    await adminUsersHandler(
      { method: "DELETE", headers: { origin: "http://localhost:3000" } },
      mockMethod.res
    );
    assert.equal(mockMethod.getStatus(), 405);

    const mockUnauth = createMockRes();
    await adminUsersHandler(
      { method: "GET", headers: { origin: "http://localhost:3000" } },
      mockUnauth.res
    );
    assert.equal(mockUnauth.getStatus(), 401);

    const mockSessionUnauth = createMockRes();
    await clubSessionHandler(
      { method: "POST", headers: { origin: "http://localhost:3000" } },
      mockSessionUnauth.res
    );
    assert.equal(mockSessionUnauth.getStatus(), 401);

    const mockSessionMethod = createMockRes();
    await clubSessionHandler(
      { method: "DELETE", headers: { origin: "http://localhost:3000" } },
      mockSessionMethod.res
    );
    assert.equal(mockSessionMethod.getStatus(), 405);

    // Verificar que ningún código cliente (src/pages, src/lib, src/components, src/store) referencia secretos de servidor
    const secretIdentifiers = ["SUPABASE_SERVICE_ROLE_KEY", "FIREBASE_SERVICE_ACCOUNT_JSON"];
    const clientFiles = [
      "src/lib/supabase.ts",
      "src/lib/clubAccessAndSync.ts",
      "src/store/useAuthStore.ts",
      "src/pages/Admin.tsx",
      "src/pages/Login.tsx",
    ];
    for (const rel of clientFiles) {
      const text = fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
      for (const secret of secretIdentifiers) {
        assert.equal(text.includes(secret), false, `${rel} no debe referenciar ${secret}`);
      }
    }

    // Compatibilidad de authorizeClubRequest con endpoints RFFM / tactical-advice y orígenes
    const unauthCheck = await authorizeClubRequest(undefined, ["gestion-equipo"]);
    assert.equal(unauthCheck.ok, false);
    if (!unauthCheck.ok) {
      assert.equal(unauthCheck.statusCode, 401);
    }
    assert.equal(getAllowedApiOrigins().has("https://captacion-y-scouting.vercel.app"), true);
  });

  it("extrae code, status, message, details y hint de errores PostgREST/Supabase sin devolver [object Object] y redactando secretos/PII", async () => {
    const pgError = {
      code: "P0001",
      message: "Solo el administrador principal puede modificar rol, estado activo o permisos",
      details: "Trigger protect_users_privileged_columns bloqueó UPDATE",
      hint: "Ejecuta la operación con contexto permitido",
    };

    const formatted = sanitizeServerErrorMessage(pgError, "Error fallback", 400);
    assert.equal(formatted.includes("[object Object]"), false);
    assert.equal(formatted.includes("status=400"), true);
    assert.equal(formatted.includes("code=P0001"), true);
    assert.equal(formatted.includes("protect_users_privileged_columns"), true);
    assert.equal(formatted.includes("hint: Ejecuta la operación"), true);

    // Objeto vacío no produce [object Object]
    assert.equal(sanitizeServerErrorMessage({}, "Fallback seguro"), "Fallback seguro");

    // Error de red con cause
    const netErr = Object.assign(new TypeError("fetch failed"), {
      cause: { code: "ENOTFOUND", message: "getaddrinfo ENOTFOUND example.supabase.co" },
    });
    const netFormatted = sanitizeServerErrorMessage(netErr, "Fallback red");
    assert.equal(netFormatted.includes("code=ENOTFOUND"), true);
    assert.equal(netFormatted.includes("fetch failed"), true);
    assert.equal(netFormatted.includes("getaddrinfo ENOTFOUND"), true);

    // Redacción de credenciales y PII para logs
    const sensitiveErr = {
      code: "23505",
      status: 409,
      message:
        "Authorization Bearer secret.token.123 eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig apikey=sb_secret_123456 usuario@club.es",
      details: "Key (email)=(usuario@club.es) already exists.",
    };
    const safeDiag = extractSupabaseErrorInfo(sensitiveErr, 409, { redactPii: true });
    assert.equal(safeDiag.status, 409);
    assert.equal(safeDiag.code, "23505");
    assert.equal(safeDiag.message?.includes("secret.token.123"), false);
    assert.equal(safeDiag.message?.includes("eyJhbGciOiJIUzI1NiJ9"), false);
    assert.equal(safeDiag.message?.includes("sb_secret_123456"), false);
    assert.equal(safeDiag.message?.includes("usuario@club.es"), false);
    assert.equal(safeDiag.details?.includes("usuario@club.es"), false);

    // Flujo /api/club/session propaga el mensaje real formateado sin [object Object]
    const repos = createInMemoryRepos();
    repos.setSupabaseError(formatted);
    const deps = buildDeps(repos, {
      "token-admin": {
        uid: "uid-admin-angel",
        aud: EXPECTED_FIREBASE_PROJECT_ID,
        email: ADMIN_AUTHORIZED_EMAIL,
        email_verified: true,
      },
    });
    const sessionRes = await handleClubSessionSync("Bearer token-admin", deps);
    assert.equal(sessionRes.statusCode, 502);
    assert.equal(String(sessionRes.body.error).includes("[object Object]"), false);
    assert.equal(String(sessionRes.body.error).includes("code=P0001"), true);
    assert.equal(String(sessionRes.body.error).includes("status=400"), true);
  });

  it("aprovisiona a Javier en Firestore desde el servidor copiando los 5 módulos de Alejandro y conserva UUID/firebase_uid sin tocar Ángel ni Alejandro", async () => {
    const repos = createInMemoryRepos();
    const fiveModules = [
      "scouting",
      "campograma",
      "needs",
      "gestion-equipo",
      "estadisticas-rivales",
    ];
    repos.setScoutAccess({
      email: ALEJANDRO_AUTHORIZED_EMAIL,
      uid: "uid-alejandro-real",
      uidLocked: true,
      active: true,
      allowedModules: fiveModules,
    });

    // Ángel ya existente en Firestore y Supabase
    await repos.firestoreRepo.upsertClubUser({
      email: ADMIN_AUTHORIZED_EMAIL,
      nombre: "Ángel Saguar",
      role: "ADMIN",
      active: true,
      allowedModules: fiveModules,
      uid: "uid-admin-angel",
      uidLocked: true,
      updatedBy: ADMIN_AUTHORIZED_EMAIL,
    });
    repos.supabaseMap.set(ADMIN_AUTHORIZED_EMAIL, {
      id: "74f2aee6-084a-468e-bc79-7cde770884fd",
      nombre: "Ángel Saguar",
      email: ADMIN_AUTHORIZED_EMAIL,
      role: "ADMIN",
      firebase_uid: "uid-admin-angel",
      active: true,
      allowed_modules: fiveModules,
      invited_by: ADMIN_AUTHORIZED_EMAIL,
    });

    // Javier ya existe en Supabase Auth y public.users con su UUID real y allowed_modules=[], pero aún falta en club_users
    const javierSupabaseUuid = "c359adfd-a10e-479d-978e-a91c1ae90ffe";
    repos.supabaseMap.set(JAVIER_AUTHORIZED_EMAIL, {
      id: javierSupabaseUuid,
      nombre: "Javier",
      email: JAVIER_AUTHORIZED_EMAIL,
      role: "SCOUT_EDITOR",
      firebase_uid: null,
      active: true,
      allowed_modules: [],
      invited_by: ADMIN_AUTHORIZED_EMAIL,
    });

    const deps = buildDeps(repos, {
      "token-admin": {
        uid: "uid-admin-angel",
        aud: EXPECTED_FIREBASE_PROJECT_ID,
        email: ADMIN_AUTHORIZED_EMAIL,
        email_verified: true,
      },
      "token-javier": {
        uid: "uid-javier-real-firebase",
        aud: EXPECTED_FIREBASE_PROJECT_ID,
        email: JAVIER_AUTHORIZED_EMAIL,
        email_verified: true,
      },
    });

    // GET /api/admin/users aprovisiona Javier en Firestore desde el servidor y sincroniza los 5 módulos en Supabase
    const getRes = await handleGetAdminUsers("Bearer token-admin", deps);
    assert.equal(getRes.statusCode, 200);
    assert.equal(getRes.body.ok, true);

    const javierFs = repos.firestoreMap.get(JAVIER_AUTHORIZED_EMAIL);
    assert.ok(javierFs, "Javier debe quedar aprovisionado en Firestore /club_users");
    assert.equal(javierFs?.id, "javier_futbol_gmail_com");
    assert.equal(javierFs?.role, "SCOUT_EDITOR");
    assert.equal(javierFs?.active, true);
    assert.equal(javierFs?.uid, "");
    assert.equal(javierFs?.uidLocked, false);
    assert.deepEqual(javierFs?.allowedModules, fiveModules);

    const javierSb = repos.supabaseMap.get(JAVIER_AUTHORIZED_EMAIL);
    assert.equal(javierSb?.id, javierSupabaseUuid, "Debe conservar su UUID real de Supabase");
    assert.equal(javierSb?.role, "SCOUT_EDITOR");
    assert.equal(javierSb?.active, true);
    assert.deepEqual(javierSb?.allowed_modules, fiveModules);

    const usersList = getRes.body.users as any[];
    const javierItem = usersList.find((u) => u.email === JAVIER_AUTHORIZED_EMAIL);
    assert.ok(javierItem);
    assert.equal(javierItem.syncState.status, "synced");

    // Ángel y Alejandro siguen intactos
    assert.equal(repos.firestoreMap.get(ADMIN_AUTHORIZED_EMAIL)?.role, "ADMIN");
    assert.equal(
      repos.supabaseMap.get(ADMIN_AUTHORIZED_EMAIL)?.id,
      "74f2aee6-084a-468e-bc79-7cde770884fd"
    );
    const scoutAfter = await repos.firestoreRepo.getScoutAccess();
    assert.equal(scoutAfter?.uid, "uid-alejandro-real");
    assert.deepEqual(scoutAfter?.allowedModules, fiveModules);

    // Javier sigue bloqueado para administrar usuarios incluso tras iniciar sesión con su UID real
    const javierSession = await handleClubSessionSync("Bearer token-javier", deps);
    assert.equal(javierSession.statusCode, 200);
    assert.equal(repos.supabaseMap.get(JAVIER_AUTHORIZED_EMAIL)?.id, javierSupabaseUuid);
    assert.equal(
      repos.supabaseMap.get(JAVIER_AUTHORIZED_EMAIL)?.firebase_uid,
      "uid-javier-real-firebase"
    );
    const javierAdminAttempt = await handleGetAdminUsers("Bearer token-javier", deps);
    assert.equal(javierAdminAttempt.statusCode, 403);
  });

  it("createSupabaseAdminUsersRepository.upsertUserByEmail nunca usa onConflict:'email' y conserva id y firebase_uid", async () => {
    const javierUuid = "c359adfd-a10e-479d-978e-a91c1ae90ffe";
    const rows: SupabaseUserRecord[] = [
      {
        id: javierUuid,
        nombre: "Javier",
        email: JAVIER_AUTHORIZED_EMAIL,
        role: "SCOUT_EDITOR",
        firebase_uid: "fb-uid-javier-existente",
        active: true,
        allowed_modules: [],
        invited_by: ADMIN_AUTHORIZED_EMAIL,
      },
    ];
    let upsertCalled = false;
    let updatedById: string | null = null;
    let lastUpdatePayload: Record<string, unknown> | null = null;

    const fakeSupabaseClient = {
      from(table: string) {
        assert.equal(table, "users");
        const state: {
          mode: "select" | "update" | "insert";
          ilikeEmail?: string;
          eqId?: string;
          payload?: Record<string, unknown>;
        } = { mode: "select" };

        const builder: any = {
          select() {
            return builder;
          },
          upsert() {
            upsertCalled = true;
            throw new Error("42P10: upsert con onConflict:email prohibido");
          },
          update(payload: Record<string, unknown>) {
            state.mode = "update";
            state.payload = payload;
            lastUpdatePayload = payload;
            return builder;
          },
          insert(payload: Record<string, unknown>) {
            state.mode = "insert";
            state.payload = payload;
            return builder;
          },
          ilike(_col: string, pattern: string) {
            state.ilikeEmail = pattern.replace(/\\/g, "").toLowerCase();
            return builder;
          },
          eq(col: string, val: string) {
            if (col === "id") state.eqId = val;
            return builder;
          },
          single() {
            if (state.mode === "update") {
              updatedById = state.eqId || null;
              const idx = rows.findIndex((r) => r.id === state.eqId);
              if (idx < 0) return Promise.resolve({ data: null, error: { message: "Not found" }, status: 404 });
              rows[idx] = { ...rows[idx], ...(state.payload as any) };
              return Promise.resolve({ data: rows[idx], error: null, status: 200 });
            }
            if (state.mode === "insert") {
              const inserted = state.payload as unknown as SupabaseUserRecord;
              rows.push(inserted);
              return Promise.resolve({ data: inserted, error: null, status: 201 });
            }
            return Promise.resolve({ data: rows[0] || null, error: null, status: 200 });
          },
          then(onfulfilled?: (v: any) => any, onrejected?: (e: any) => any) {
            const matched = state.ilikeEmail
              ? rows.filter((r) => r.email.toLowerCase() === state.ilikeEmail)
              : rows;
            return Promise.resolve({ data: matched, error: null, status: 200 }).then(
              onfulfilled,
              onrejected
            );
          },
        };
        return builder;
      },
      auth: {
        admin: {
          async listUsers() {
            return {
              data: {
                users: [{ id: javierUuid, email: JAVIER_AUTHORIZED_EMAIL }],
              },
              error: null,
            };
          },
        },
      },
    };

    const repo = createSupabaseAdminUsersRepository(fakeSupabaseClient);
    const fiveModules = [
      "scouting",
      "campograma",
      "needs",
      "gestion-equipo",
      "estadisticas-rivales",
    ];

    // Actualización con firebase_uid: null (antes del login del admin o al sincronizar módulos) NO borra firebase_uid existente ni el UUID
    const res = await repo.upsertUserByEmail({
      nombre: "Javier",
      email: JAVIER_AUTHORIZED_EMAIL,
      role: "SCOUT_EDITOR",
      firebase_uid: null,
      active: true,
      allowed_modules: fiveModules,
      invited_by: ADMIN_AUTHORIZED_EMAIL,
    });

    assert.equal(upsertCalled, false);
    assert.equal(res.error, null);
    assert.equal(updatedById, javierUuid);
    assert.equal((lastUpdatePayload as any)?.id, undefined);
    assert.equal(res.data?.id, javierUuid);
    assert.equal(res.data?.firebase_uid, "fb-uid-javier-existente");
    assert.equal(res.data?.role, "SCOUT_EDITOR");
    assert.deepEqual(res.data?.allowed_modules, fiveModules);
  });

  it("PROBLEMA 1 — sincroniza allowed_modules de Javier en Supabase cuando Firestore ya tiene los 5 módulos y public.users está desincronizado, conservando UUID y firebase_uid", async () => {
    const repos = createInMemoryRepos();
    const fiveModules = [
      "scouting",
      "campograma",
      "needs",
      "gestion-equipo",
      "estadisticas-rivales",
    ];
    const javierUuid = "c359adfd-a10e-479d-978e-a91c1ae90ffe";

    repos.setScoutAccess({
      email: ALEJANDRO_AUTHORIZED_EMAIL,
      uid: "uid-alejandro-real",
      uidLocked: true,
      active: true,
      allowedModules: fiveModules,
    });

    // Ángel intacto
    await repos.firestoreRepo.upsertClubUser({
      email: ADMIN_AUTHORIZED_EMAIL,
      nombre: "Ángel Saguar",
      role: "ADMIN",
      active: true,
      allowedModules: fiveModules,
      uid: "uid-admin-angel",
      uidLocked: true,
      updatedBy: ADMIN_AUTHORIZED_EMAIL,
    });
    repos.supabaseMap.set(ADMIN_AUTHORIZED_EMAIL, {
      id: "74f2aee6-084a-468e-bc79-7cde770884fd",
      nombre: "Ángel Saguar",
      email: ADMIN_AUTHORIZED_EMAIL,
      role: "ADMIN",
      firebase_uid: "uid-admin-angel",
      active: true,
      allowed_modules: fiveModules,
      invited_by: ADMIN_AUTHORIZED_EMAIL,
    });

    // Alejandro ya migrado a /club_users y public.users como SCOUT_EDITOR
    await repos.firestoreRepo.upsertClubUser({
      email: ALEJANDRO_AUTHORIZED_EMAIL,
      nombre: "Alejandro Saguar",
      role: "SCOUT_EDITOR",
      active: true,
      allowedModules: fiveModules,
      uid: "uid-alejandro-real",
      uidLocked: true,
      updatedBy: ADMIN_AUTHORIZED_EMAIL,
    });
    repos.supabaseMap.set(ALEJANDRO_AUTHORIZED_EMAIL, {
      id: "aaaa1111-2222-4333-8444-555555555555",
      nombre: "Alejandro Saguar",
      email: ALEJANDRO_AUTHORIZED_EMAIL,
      role: "SCOUT_EDITOR",
      firebase_uid: "uid-alejandro-real",
      active: true,
      allowed_modules: fiveModules,
      invited_by: ADMIN_AUTHORIZED_EMAIL,
    });

    // Javier YA tiene los 5 módulos en Firestore, pero Supabase public.users tiene allowed_modules = []
    await repos.firestoreRepo.upsertClubUser({
      email: JAVIER_AUTHORIZED_EMAIL,
      nombre: "Javier",
      role: "SCOUT_EDITOR",
      active: true,
      allowedModules: fiveModules,
      uid: "uid-javier-existente",
      uidLocked: true,
      updatedBy: ADMIN_AUTHORIZED_EMAIL,
    });
    repos.supabaseMap.set(JAVIER_AUTHORIZED_EMAIL, {
      id: javierUuid,
      nombre: "Javier",
      email: JAVIER_AUTHORIZED_EMAIL,
      role: "SCOUT_EDITOR",
      firebase_uid: "uid-javier-existente",
      active: true,
      allowed_modules: [],
      invited_by: ADMIN_AUTHORIZED_EMAIL,
    });

    // Incluso si cualquier escritura en Firestore fallase con code=7 PERMISSION_DENIED,
    // GET /api/admin/users y POST /api/admin/users (reintento sin cambios en Firestore)
    // no necesitan reescribir Firestore y sincronizan Supabase public.users correctamente.
    const readOnlyFirestoreRepo: FirestoreUsersRepository = {
      ...repos.firestoreRepo,
      async upsertClubUser() {
        const err = new Error("7 PERMISSION_DENIED: Missing or insufficient permissions.") as Error & {
          code?: number;
        };
        err.code = 7;
        throw err;
      },
    };

    const deps: ClubAdminUsersDependencies = {
      ...buildDeps(repos, {
        "token-admin": {
          uid: "uid-admin-angel",
          aud: EXPECTED_FIREBASE_PROJECT_ID,
          email: ADMIN_AUTHORIZED_EMAIL,
          email_verified: true,
        },
      }),
      firestoreRepo: readOnlyFirestoreRepo,
    };

    const getRes = await handleGetAdminUsers("Bearer token-admin", deps);
    assert.equal(getRes.statusCode, 200);
    assert.equal(getRes.body.ok, true);

    const list = getRes.body.users as any[];
    const javierItem = list.find((u) => u.email === JAVIER_AUTHORIZED_EMAIL);
    assert.ok(javierItem);
    assert.equal(javierItem.syncState.status, "synced");

    const sbJavier = repos.supabaseMap.get(JAVIER_AUTHORIZED_EMAIL);
    assert.equal(sbJavier?.id, javierUuid);
    assert.equal(sbJavier?.firebase_uid, "uid-javier-existente");
    assert.equal(sbJavier?.role, "SCOUT_EDITOR");
    assert.equal(sbJavier?.active, true);
    assert.deepEqual(sbJavier?.allowed_modules, fiveModules);
    assert.equal(repos.supabaseMap.size, 3);

    // Si volvemos a simular desincronización solo en Supabase y reintentamos vía POST /api/admin/users:
    repos.supabaseMap.set(JAVIER_AUTHORIZED_EMAIL, {
      ...sbJavier!,
      allowed_modules: [],
    });
    const retryRes = await handleUpsertAdminUser(
      "Bearer token-admin",
      {
        email: JAVIER_AUTHORIZED_EMAIL,
        nombre: "Javier",
        role: "SCOUT_EDITOR",
        active: true,
        allowedModules: fiveModules,
      },
      deps
    );
    assert.equal(retryRes.statusCode, 200);
    assert.equal((retryRes.body.syncState as any).status, "synced");
    assert.deepEqual(repos.supabaseMap.get(JAVIER_AUTHORIZED_EMAIL)?.allowed_modules, fiveModules);
    assert.equal(repos.supabaseMap.get(JAVIER_AUTHORIZED_EMAIL)?.id, javierUuid);

    // Ángel y Alejandro no fueron modificados
    assert.equal(
      repos.supabaseMap.get(ADMIN_AUTHORIZED_EMAIL)?.id,
      "74f2aee6-084a-468e-bc79-7cde770884fd"
    );
    const scoutAfter = await repos.firestoreRepo.getScoutAccess();
    assert.equal(scoutAfter?.uid, "uid-alejandro-real");
    assert.deepEqual(scoutAfter?.allowedModules, fiveModules);
  });

  it("PROBLEMA 2 — diagnóstico explícito en [code=7] PERMISSION_DENIED al habilitar nuevo ayudante sin exponer credenciales ni crear registros parciales", async () => {
    const repos = createInMemoryRepos();
    const deps: ClubAdminUsersDependencies = {
      ...buildDeps(repos, {
        "token-admin": {
          uid: "uid-admin-angel",
          aud: EXPECTED_FIREBASE_PROJECT_ID,
          email: ADMIN_AUTHORIZED_EMAIL,
          email_verified: true,
        },
      }),
      firestoreRepo: {
        ...repos.firestoreRepo,
        async upsertClubUser() {
          const err = new Error("7 PERMISSION_DENIED: Missing or insufficient permissions.") as Error & {
            code?: number;
          };
          err.code = 7;
          throw err;
        },
      },
    };

    const res = await handleUpsertAdminUser(
      "Bearer token-admin",
      {
        email: "nuevo.ayudante@club.es",
        nombre: "Nuevo Ayudante",
        role: "SCOUT_EDITOR",
        active: true,
        allowedModules: ["scouting", "campograma"],
      },
      deps
    );

    assert.equal(res.statusCode, 503);
    assert.equal(res.body.ok, false);
    assert.equal((res.body.syncState as any).status, "firestore_error");
    assert.equal((res.body.syncState as any).firestoreSynced, false);
    assert.match(String(res.body.error), /code=7/);
    assert.match(String(res.body.error), /PERMISSION_DENIED/);
    assert.match(String(res.body.error), /FIREBASE_SERVICE_ACCOUNT_JSON/);
    assert.equal(repos.supabaseMap.has("nuevo.ayudante@club.es"), false);
  });

  it("aprovisiona auth.users con createUser({ email, email_confirm: true }), recorre todas las páginas de listUsers, respeta on_auth_user_created y recupera a Daniel sin tocar Ángel, Alejandro ni Javier", async () => {
    // 1) Si el usuario ya existe en la página 2 de auth.admin.listUsers, reutiliza su UUID real sin llamar a createUser
    const pagedAuthUuid = "11111111-2222-4333-8444-555555555555";
    const pagedRows: SupabaseUserRecord[] = [];
    let createUserCallsOnPaged = 0;
    const listPagesCalled: number[] = [];

    const pagedSupabaseClient = {
      from() {
        const state: {
          mode: "select" | "update" | "insert";
          ilikeEmail?: string;
          eqId?: string;
          payload?: Record<string, unknown>;
        } = { mode: "select" };
        const builder: any = {
          select() {
            return builder;
          },
          update(payload: Record<string, unknown>) {
            state.mode = "update";
            state.payload = payload;
            return builder;
          },
          insert(payload: Record<string, unknown>) {
            state.mode = "insert";
            state.payload = payload;
            return builder;
          },
          ilike(_col: string, pattern: string) {
            state.ilikeEmail = pattern.replace(/\\/g, "").toLowerCase();
            return builder;
          },
          eq(col: string, val: string) {
            if (col === "id") state.eqId = val;
            return builder;
          },
          single() {
            if (state.mode === "insert") {
              const inserted = state.payload as unknown as SupabaseUserRecord;
              pagedRows.push(inserted);
              return Promise.resolve({ data: inserted, error: null, status: 201 });
            }
            const idx = pagedRows.findIndex((r) => r.id === state.eqId);
            if (idx < 0) return Promise.resolve({ data: null, error: { message: "Not found" }, status: 404 });
            pagedRows[idx] = { ...pagedRows[idx], ...(state.payload as any) };
            return Promise.resolve({ data: pagedRows[idx], error: null, status: 200 });
          },
          then(onfulfilled?: (v: any) => any, onrejected?: (e: any) => any) {
            let matched = pagedRows;
            if (state.ilikeEmail) {
              matched = matched.filter((r) => r.email.toLowerCase() === state.ilikeEmail);
            }
            if (state.eqId) {
              matched = matched.filter((r) => r.id === state.eqId);
            }
            return Promise.resolve({ data: matched, error: null, status: 200 }).then(
              onfulfilled,
              onrejected
            );
          },
        };
        return builder;
      },
      auth: {
        admin: {
          async listUsers(params?: { page?: number; perPage?: number }) {
            const page = params?.page ?? 1;
            listPagesCalled.push(page);
            if (page === 1) {
              return {
                data: {
                  users: [{ id: "aaaa-1111", email: "otro@club.es" }],
                  nextPage: 2,
                },
                error: null,
              };
            }
            return {
              data: {
                users: [{ id: pagedAuthUuid, email: "dani.saguar@gmail.com" }],
                nextPage: null,
              },
              error: null,
            };
          },
          async createUser() {
            createUserCallsOnPaged += 1;
            return { data: { user: { id: "should-not-be-created" } }, error: null };
          },
        },
      },
    };

    const pagedRepo = createSupabaseAdminUsersRepository(pagedSupabaseClient);
    const pagedRes = await pagedRepo.upsertUserByEmail({
      nombre: "Daniel Saguar",
      email: "dani.saguar@gmail.com",
      role: "SCOUT_EDITOR",
      firebase_uid: null,
      active: true,
      allowed_modules: ["scouting", "campograma"],
      invited_by: ADMIN_AUTHORIZED_EMAIL,
    });
    assert.equal(pagedRes.error, null);
    assert.deepEqual(listPagesCalled, [1, 2]);
    assert.equal(createUserCallsOnPaged, 0, "No debe crear duplicado si ya existe en página 2");
    assert.equal(pagedRes.data?.id, pagedAuthUuid);
    assert.equal(pagedRows.length, 1);

    // 2) Usuario nuevo ausente en auth.users: createUser({ email, email_confirm: true }) + trigger on_auth_user_created
    const createdAuthUuid = "99999999-8888-4777-8666-555555555555";
    const triggerRows: SupabaseUserRecord[] = [];
    const authUsersStore: Array<{ id: string; email: string }> = [];
    const createUserCalls: Array<Record<string, unknown>> = [];
    let inviteCalled = false;
    let insertCalls = 0;
    let updateCalls = 0;

    const triggerSupabaseClient = {
      from() {
        const state: {
          mode: "select" | "update" | "insert";
          ilikeEmail?: string;
          eqId?: string;
          payload?: Record<string, unknown>;
        } = { mode: "select" };
        const builder: any = {
          select() {
            return builder;
          },
          update(payload: Record<string, unknown>) {
            state.mode = "update";
            state.payload = payload;
            return builder;
          },
          insert(payload: Record<string, unknown>) {
            state.mode = "insert";
            state.payload = payload;
            return builder;
          },
          ilike(_col: string, pattern: string) {
            state.ilikeEmail = pattern.replace(/\\/g, "").toLowerCase();
            return builder;
          },
          eq(col: string, val: string) {
            if (col === "id") state.eqId = val;
            return builder;
          },
          single() {
            if (state.mode === "insert") {
              insertCalls += 1;
              const inserted = state.payload as unknown as SupabaseUserRecord;
              triggerRows.push(inserted);
              return Promise.resolve({ data: inserted, error: null, status: 201 });
            }
            updateCalls += 1;
            const idx = triggerRows.findIndex((r) => r.id === state.eqId);
            if (idx < 0) return Promise.resolve({ data: null, error: { message: "Not found" }, status: 404 });
            triggerRows[idx] = { ...triggerRows[idx], ...(state.payload as any) };
            return Promise.resolve({ data: triggerRows[idx], error: null, status: 200 });
          },
          then(onfulfilled?: (v: any) => any, onrejected?: (e: any) => any) {
            let matched = triggerRows;
            if (state.ilikeEmail) {
              matched = matched.filter((r) => r.email.toLowerCase() === state.ilikeEmail);
            }
            if (state.eqId) {
              matched = matched.filter((r) => r.id === state.eqId);
            }
            return Promise.resolve({ data: matched, error: null, status: 200 }).then(
              onfulfilled,
              onrejected
            );
          },
        };
        return builder;
      },
      auth: {
        admin: {
          async listUsers() {
            return { data: { users: [...authUsersStore], nextPage: null }, error: null };
          },
          async inviteUserByEmail() {
            inviteCalled = true;
            throw new Error("No debe usar inviteUserByEmail");
          },
          async createUser(attrs: Record<string, unknown>) {
            createUserCalls.push(attrs);
            const email = String(attrs.email || "").toLowerCase();
            authUsersStore.push({ id: createdAuthUuid, email });
            // Simula trigger on_auth_user_created -> handle_new_user() insertando fila base en public.users
            triggerRows.push({
              id: createdAuthUuid,
              nombre: "",
              email,
              role: "scout",
              firebase_uid: null,
              active: true,
              allowed_modules: [],
              invited_by: null,
            });
            return {
              data: { user: { id: createdAuthUuid, email } },
              error: null,
            };
          },
        },
      },
    };

    // Sembrar Ángel, Alejandro, Javier y Daniel (este último ya en Firestore pero pendiente de Supabase)
    const repos = createInMemoryRepos();
    const fiveModules = [
      "scouting",
      "campograma",
      "needs",
      "gestion-equipo",
      "estadisticas-rivales",
    ];
    repos.setScoutAccess({
      email: ALEJANDRO_AUTHORIZED_EMAIL,
      uid: "uid-alejandro-real",
      uidLocked: true,
      active: true,
      allowedModules: fiveModules,
    });
    await repos.firestoreRepo.upsertClubUser({
      email: ADMIN_AUTHORIZED_EMAIL,
      nombre: "Ángel Saguar",
      role: "ADMIN",
      active: true,
      allowedModules: fiveModules,
      uid: "uid-admin-angel",
      uidLocked: true,
      updatedBy: ADMIN_AUTHORIZED_EMAIL,
    });
    await repos.firestoreRepo.upsertClubUser({
      email: JAVIER_AUTHORIZED_EMAIL,
      nombre: "Javier",
      role: "SCOUT_EDITOR",
      active: true,
      allowedModules: fiveModules,
      uid: "uid-javier-existente",
      uidLocked: true,
      updatedBy: ADMIN_AUTHORIZED_EMAIL,
    });
    await repos.firestoreRepo.upsertClubUser({
      email: "dani.saguar@gmail.com",
      nombre: "Daniel Saguar",
      role: "SCOUT_EDITOR",
      active: true,
      allowedModules: fiveModules,
      uid: "",
      uidLocked: false,
      updatedBy: ADMIN_AUTHORIZED_EMAIL,
    });

    // Preservar filas existentes de Ángel y Javier en Supabase mock
    triggerRows.push(
      {
        id: "74f2aee6-084a-468e-bc79-7cde770884fd",
        nombre: "Ángel Saguar",
        email: ADMIN_AUTHORIZED_EMAIL,
        role: "ADMIN",
        firebase_uid: "uid-admin-angel",
        active: true,
        allowed_modules: fiveModules,
        invited_by: ADMIN_AUTHORIZED_EMAIL,
      },
      {
        id: "c359adfd-a10e-479d-978e-a91c1ae90ffe",
        nombre: "Javier",
        email: JAVIER_AUTHORIZED_EMAIL,
        role: "SCOUT_EDITOR",
        firebase_uid: "uid-javier-existente",
        active: true,
        allowed_modules: fiveModules,
        invited_by: ADMIN_AUTHORIZED_EMAIL,
      }
    );

    const realRepo = createSupabaseAdminUsersRepository(triggerSupabaseClient);
    let firestoreUpsertCount = 0;
    const deps: ClubAdminUsersDependencies = {
      ...buildDeps(repos, {
        "token-admin": {
          uid: "uid-admin-angel",
          aud: EXPECTED_FIREBASE_PROJECT_ID,
          email: ADMIN_AUTHORIZED_EMAIL,
          email_verified: true,
        },
      }),
      firestoreRepo: {
        ...repos.firestoreRepo,
        async upsertClubUser(params) {
          firestoreUpsertCount += 1;
          return repos.firestoreRepo.upsertClubUser(params);
        },
      },
      supabaseRepo: realRepo,
    };

    // Reintentar alta pendiente de Daniel vía POST /api/admin/users
    const recoverRes = await handleUpsertAdminUser(
      "Bearer token-admin",
      {
        email: "dani.saguar@gmail.com",
        nombre: "Daniel Saguar",
        role: "SCOUT_EDITOR",
        active: true,
        allowedModules: fiveModules,
      },
      deps
    );

    assert.equal(recoverRes.statusCode, 200);
    assert.equal(recoverRes.body.ok, true);
    assert.equal((recoverRes.body.syncState as any).status, "synced");
    assert.equal(inviteCalled, false);
    assert.equal(createUserCalls.length, 1);
    assert.equal(createUserCalls[0].email, "dani.saguar@gmail.com");
    assert.equal(createUserCalls[0].email_confirm, true);
    assert.equal(insertCalls, 0, "Debe actualizar la fila creada por handle_new_user en lugar de duplicar");
    assert.equal(updateCalls, 1);
    assert.equal(firestoreUpsertCount, 0, "No debe borrar ni reescribir/duplicar Firestore si ya coincide");
    assert.equal(repos.firestoreMap.size, 3);
    assert.equal(authUsersStore.length, 1);
    assert.equal(triggerRows.length, 3);

    const danielSb = triggerRows.find((r) => r.email === "dani.saguar@gmail.com");
    assert.ok(danielSb);
    assert.equal(danielSb?.id, createdAuthUuid);
    assert.equal(danielSb?.role, "SCOUT_EDITOR");
    assert.equal(danielSb?.active, true);
    assert.deepEqual(danielSb?.allowed_modules, fiveModules);

    // Ángel, Alejandro y Javier permanecen intactos
    assert.equal(
      triggerRows.find((r) => r.email === ADMIN_AUTHORIZED_EMAIL)?.id,
      "74f2aee6-084a-468e-bc79-7cde770884fd"
    );
    assert.equal(
      triggerRows.find((r) => r.email === JAVIER_AUTHORIZED_EMAIL)?.id,
      "c359adfd-a10e-479d-978e-a91c1ae90ffe"
    );
    const scoutAfter = await repos.firestoreRepo.getScoutAccess();
    assert.equal(scoutAfter?.uid, "uid-alejandro-real");
    assert.deepEqual(scoutAfter?.allowedModules, fiveModules);

    // 3) Si createUser devuelve error de email ya registrado (condición de carrera), recupera UUID desde listUsers sin duplicar
    const raceAuthUuid = "77777777-6666-4555-8444-333333333333";
    const raceRows: SupabaseUserRecord[] = [];
    const raceClient = {
      from() {
        const state: { mode: "select" | "insert"; ilikeEmail?: string; eqId?: string; payload?: any } = {
          mode: "select",
        };
        const builder: any = {
          select() {
            return builder;
          },
          insert(payload: any) {
            state.mode = "insert";
            state.payload = payload;
            return builder;
          },
          ilike(_col: string, pattern: string) {
            state.ilikeEmail = pattern.replace(/\\/g, "").toLowerCase();
            return builder;
          },
          eq(col: string, val: string) {
            if (col === "id") state.eqId = val;
            return builder;
          },
          single() {
            raceRows.push(state.payload);
            return Promise.resolve({ data: state.payload, error: null, status: 201 });
          },
          then(onfulfilled?: (v: any) => any, onrejected?: (e: any) => any) {
            let matched = raceRows;
            if (state.ilikeEmail) {
              matched = matched.filter((r) => r.email.toLowerCase() === state.ilikeEmail);
            }
            if (state.eqId) {
              matched = matched.filter((r) => r.id === state.eqId);
            }
            return Promise.resolve({ data: matched, error: null, status: 200 }).then(
              onfulfilled,
              onrejected
            );
          },
        };
        return builder;
      },
      auth: {
        admin: {
          async listUsers() {
            return {
              data: { users: [{ id: raceAuthUuid, email: "carrera@club.es" }], nextPage: null },
              error: null,
            };
          },
          async createUser() {
            return {
              data: { user: null },
              error: { code: "email_exists", status: 422, message: "A user with this email address has already been registered" },
            };
          },
        },
      },
    };
    const raceRepo = createSupabaseAdminUsersRepository(raceClient);
    // Simular que el primer listUsers no lo vio y createUser chocó por carrera:
    let listCallCount = 0;
    raceClient.auth.admin.listUsers = async () => {
      listCallCount += 1;
      return {
        data: {
          users: listCallCount === 1 ? [] : [{ id: raceAuthUuid, email: "carrera@club.es" }],
          nextPage: null,
        },
        error: null,
      };
    };
    const raceRes = await raceRepo.upsertUserByEmail({
      nombre: "Carrera",
      email: "carrera@club.es",
      role: "SCOUT_EDITOR",
      firebase_uid: null,
      active: true,
      allowed_modules: ["scouting"],
      invited_by: ADMIN_AUTHORIZED_EMAIL,
    });
    assert.equal(raceRes.error, null);
    assert.equal(raceRes.data?.id, raceAuthUuid);
    assert.equal(raceRows.length, 1);
  });

  it("migra a Alejandro (asaguar04@gmail.com) a SCOUT_EDITOR en /club_users y Supabase conservando Firebase UID, uidLocked, UUID Supabase, firebase_uid, 5 módulos y respaldo /club_access/alejandro_scout, sin tocar Ángel/Daniel/Javier ni permitir reescritura a scout", async () => {
    const repos = createInMemoryRepos();
    const fiveModules = [
      "scouting",
      "campograma",
      "needs",
      "gestion-equipo",
      "estadisticas-rivales",
    ];
    const alejandroSupabaseUuid = "aaaa1111-2222-4333-8444-555555555555";
    const alejandroFirebaseUid = "uid-alejandro-real-firebase";

    // Respaldo heredado /club_access/alejandro_scout intacto
    repos.setScoutAccess({
      email: ALEJANDRO_AUTHORIZED_EMAIL,
      uid: alejandroFirebaseUid,
      uidLocked: true,
      active: true,
      allowedModules: fiveModules,
    });

    // Alejandro en Supabase public.users aún como rol legado 'scout' con su UUID y firebase_uid reales
    repos.supabaseMap.set(ALEJANDRO_AUTHORIZED_EMAIL, {
      id: alejandroSupabaseUuid,
      nombre: "Alejandro Saguar",
      email: ALEJANDRO_AUTHORIZED_EMAIL,
      role: "scout",
      firebase_uid: alejandroFirebaseUid,
      active: true,
      allowed_modules: fiveModules,
      invited_by: ADMIN_AUTHORIZED_EMAIL,
    });

    // Ángel, Javier y Daniel ya existentes e intactos
    await repos.firestoreRepo.upsertClubUser({
      email: ADMIN_AUTHORIZED_EMAIL,
      nombre: "Ángel Saguar",
      role: "ADMIN",
      active: true,
      allowedModules: fiveModules,
      uid: "uid-admin-angel",
      uidLocked: true,
      updatedBy: ADMIN_AUTHORIZED_EMAIL,
    });
    repos.supabaseMap.set(ADMIN_AUTHORIZED_EMAIL, {
      id: "74f2aee6-084a-468e-bc79-7cde770884fd",
      nombre: "Ángel Saguar",
      email: ADMIN_AUTHORIZED_EMAIL,
      role: "ADMIN",
      firebase_uid: "uid-admin-angel",
      active: true,
      allowed_modules: fiveModules,
      invited_by: ADMIN_AUTHORIZED_EMAIL,
    });
    await repos.firestoreRepo.upsertClubUser({
      email: JAVIER_AUTHORIZED_EMAIL,
      nombre: "Javier",
      role: "SCOUT_EDITOR",
      active: true,
      allowedModules: fiveModules,
      uid: "uid-javier-existente",
      uidLocked: true,
      updatedBy: ADMIN_AUTHORIZED_EMAIL,
    });
    repos.supabaseMap.set(JAVIER_AUTHORIZED_EMAIL, {
      id: "c359adfd-a10e-479d-978e-a91c1ae90ffe",
      nombre: "Javier",
      email: JAVIER_AUTHORIZED_EMAIL,
      role: "SCOUT_EDITOR",
      firebase_uid: "uid-javier-existente",
      active: true,
      allowed_modules: fiveModules,
      invited_by: ADMIN_AUTHORIZED_EMAIL,
    });
    await repos.firestoreRepo.upsertClubUser({
      email: "dani.saguar@gmail.com",
      nombre: "Daniel Saguar",
      role: "SCOUT_EDITOR",
      active: true,
      allowedModules: fiveModules,
      uid: "uid-daniel-existente",
      uidLocked: true,
      updatedBy: ADMIN_AUTHORIZED_EMAIL,
    });
    repos.supabaseMap.set("dani.saguar@gmail.com", {
      id: "dddd1111-2222-4333-8444-555555555555",
      nombre: "Daniel Saguar",
      email: "dani.saguar@gmail.com",
      role: "SCOUT_EDITOR",
      firebase_uid: "uid-daniel-existente",
      active: true,
      allowed_modules: fiveModules,
      invited_by: ADMIN_AUTHORIZED_EMAIL,
    });

    const deps = buildDeps(repos, {
      "token-admin": {
        uid: "uid-admin-angel",
        aud: EXPECTED_FIREBASE_PROJECT_ID,
        email: ADMIN_AUTHORIZED_EMAIL,
        email_verified: true,
      },
      "token-alejandro": {
        uid: alejandroFirebaseUid,
        aud: EXPECTED_FIREBASE_PROJECT_ID,
        email: ALEJANDRO_AUTHORIZED_EMAIL,
        email_verified: true,
      },
    });

    // 1. GET /api/admin/users aprovisiona Alejandro en /club_users y actualiza Supabase a SCOUT_EDITOR
    const getRes = await handleGetAdminUsers("Bearer token-admin", deps);
    assert.equal(getRes.statusCode, 200);
    assert.equal(getRes.body.ok, true);

    const alejandroFs = repos.firestoreMap.get(ALEJANDRO_AUTHORIZED_EMAIL);
    assert.ok(alejandroFs);
    assert.equal(alejandroFs?.id, "asaguar04_gmail_com");
    assert.equal(alejandroFs?.role, "SCOUT_EDITOR");
    assert.equal(alejandroFs?.active, true);
    assert.equal(alejandroFs?.uid, alejandroFirebaseUid);
    assert.equal(alejandroFs?.uidLocked, true);
    assert.deepEqual(alejandroFs?.allowedModules, fiveModules);

    const alejandroSb = repos.supabaseMap.get(ALEJANDRO_AUTHORIZED_EMAIL);
    assert.equal(alejandroSb?.id, alejandroSupabaseUuid);
    assert.equal(alejandroSb?.firebase_uid, alejandroFirebaseUid);
    assert.equal(alejandroSb?.role, "SCOUT_EDITOR");
    assert.equal(alejandroSb?.active, true);
    assert.deepEqual(alejandroSb?.allowed_modules, fiveModules);

    // Respaldo /club_access/alejandro_scout no fue eliminado ni alterado
    const scoutBackup = await repos.firestoreRepo.getScoutAccess();
    assert.equal(scoutBackup?.uid, alejandroFirebaseUid);
    assert.equal(scoutBackup?.uidLocked, true);
    assert.equal(scoutBackup?.active, true);
    assert.deepEqual(scoutBackup?.allowedModules, fiveModules);

    // 2. Al iniciar sesión Alejandro, handleClubSessionSync mantiene SCOUT_EDITOR (nunca vuelve a 'scout')
    const sessionRes = await handleClubSessionSync("Bearer token-alejandro", deps);
    assert.equal(sessionRes.statusCode, 200);
    assert.equal(sessionRes.body.ok, true);
    assert.equal((sessionRes.body.identity as any).role, "SCOUT_EDITOR");
    assert.equal(repos.firestoreMap.get(ALEJANDRO_AUTHORIZED_EMAIL)?.role, "SCOUT_EDITOR");
    assert.equal(repos.supabaseMap.get(ALEJANDRO_AUTHORIZED_EMAIL)?.role, "SCOUT_EDITOR");
    assert.equal(repos.supabaseMap.get(ALEJANDRO_AUTHORIZED_EMAIL)?.id, alejandroSupabaseUuid);
    assert.equal(repos.supabaseMap.get(ALEJANDRO_AUTHORIZED_EMAIL)?.firebase_uid, alejandroFirebaseUid);

    // 3. Bloqueo estricto de administración de usuarios para Alejandro
    const getByAlejandro = await handleGetAdminUsers("Bearer token-alejandro", deps);
    assert.equal(getByAlejandro.statusCode, 403);
    const upsertByAlejandro = await handleUpsertAdminUser(
      "Bearer token-alejandro",
      { email: "nuevo@club.es", role: "SCOUT_EDITOR", active: true },
      deps
    );
    assert.equal(upsertByAlejandro.statusCode, 403);

    // 4. El administrador puede editar Alejandro desde /club_users conservando UUID/UID/role SCOUT_EDITOR
    const upsertByAdmin = await handleUpsertAdminUser(
      "Bearer token-admin",
      {
        email: ALEJANDRO_AUTHORIZED_EMAIL,
        nombre: "Alejandro Saguar",
        role: "SCOUT_EDITOR",
        active: true,
        allowedModules: fiveModules,
      },
      deps
    );
    assert.equal(upsertByAdmin.statusCode, 200);
    assert.equal((upsertByAdmin.body.user as any).role, "SCOUT_EDITOR");
    assert.equal((upsertByAdmin.body.user as any).uid, alejandroFirebaseUid);
    assert.equal((upsertByAdmin.body.user as any).uidLocked, true);
    assert.equal(repos.supabaseMap.get(ALEJANDRO_AUTHORIZED_EMAIL)?.id, alejandroSupabaseUuid);

    // 5. Ángel, Javier y Daniel siguen intactos
    assert.equal(repos.firestoreMap.get(ADMIN_AUTHORIZED_EMAIL)?.role, "ADMIN");
    assert.equal(repos.supabaseMap.get(ADMIN_AUTHORIZED_EMAIL)?.role, "ADMIN");
    assert.equal(
      repos.supabaseMap.get(ADMIN_AUTHORIZED_EMAIL)?.id,
      "74f2aee6-084a-468e-bc79-7cde770884fd"
    );
    assert.equal(repos.supabaseMap.get(JAVIER_AUTHORIZED_EMAIL)?.id, "c359adfd-a10e-479d-978e-a91c1ae90ffe");
    assert.equal(repos.supabaseMap.get("dani.saguar@gmail.com")?.id, "dddd1111-2222-4333-8444-555555555555");
  });
});


