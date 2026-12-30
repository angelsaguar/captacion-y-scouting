import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface SqlUserRow {
  id: string;
  email: string;
  role: 'admin' | 'scout' | 'ADMIN' | 'SCOUT_EDITOR';
  active: boolean;
  firebase_uid: string | null;
}

interface SimulatedJwtClaims {
  sub?: string | null;
  email?: string | null;
  email_verified?: boolean | string | null;
  role?: string | null;
}

/**
 * TypeScript mirror of the hardened PostgreSQL SECURITY DEFINER helpers in
 * 20261229_multiuser_rbac_rls.sql and 20261230_firebase_jwt_rls_compat.sql.
 * Used to verify JWT edge cases (Firebase 28-char UID vs UUID, email_verified, role claim).
 */
function simCurrentAuthSubject(jwt: SimulatedJwtClaims): string | null {
  const sub = typeof jwt.sub === 'string' ? jwt.sub.trim() : '';
  return sub.length > 0 ? sub : null;
}

function simSafeAuthUuid(jwt: SimulatedJwtClaims): string | null {
  const sub = simCurrentAuthSubject(jwt);
  if (!sub || !UUID_REGEX.test(sub)) {
    return null;
  }
  return sub.toLowerCase();
}

function simCurrentAuthEmail(jwt: SimulatedJwtClaims): string {
  return typeof jwt.email === 'string' ? jwt.email.trim().toLowerCase() : '';
}

function simCurrentEmailVerified(
  jwt: SimulatedJwtClaims,
  confirmedAuthUsers: Set<string> = new Set()
): boolean {
  if (jwt.email_verified === true) return true;
  if (typeof jwt.email_verified === 'string' && jwt.email_verified.trim().toLowerCase() === 'true') {
    return true;
  }
  const uuidSub = simSafeAuthUuid(jwt);
  if (uuidSub !== null && confirmedAuthUsers.has(uuidSub)) {
    return true;
  }
  return false;
}

function simPostgrestRole(jwt: SimulatedJwtClaims): 'authenticated' | 'anon' {
  return jwt.role === 'authenticated' ? 'authenticated' : 'anon';
}

function simMatchesUserRow(jwt: SimulatedJwtClaims, row: SqlUserRow): boolean {
  const safeUuid = simSafeAuthUuid(jwt);
  const subject = simCurrentAuthSubject(jwt);
  const email = simCurrentAuthEmail(jwt);
  const boundUid = typeof row.firebase_uid === 'string' ? row.firebase_uid.trim() : '';

  if (safeUuid !== null && row.id.toLowerCase() === safeUuid) return true;
  if (subject !== null && boundUid !== '' && boundUid === subject) return true;
  if (email !== '' && row.email.trim().toLowerCase() === email) {
    return boundUid === '' || boundUid === subject;
  }
  return false;
}

function simIsAdmin(
  jwt: SimulatedJwtClaims,
  usersTable: SqlUserRow[],
  confirmedAuthUsers: Set<string> = new Set()
): boolean {
  if (simPostgrestRole(jwt) !== 'authenticated') return false;
  if (!simCurrentEmailVerified(jwt, confirmedAuthUsers)) return false;
  if (simCurrentAuthEmail(jwt) === 'angel.saguar@telefonica.net') {
    const angelRow = usersTable.find(
      (u) => u.email.trim().toLowerCase() === 'angel.saguar@telefonica.net'
    );
    const boundUid = angelRow?.firebase_uid?.trim() || '';
    const safeUuid = simSafeAuthUuid(jwt);
    if (
      !boundUid ||
      boundUid === simCurrentAuthSubject(jwt) ||
      (safeUuid !== null && angelRow?.id.toLowerCase() === safeUuid)
    ) {
      return true;
    }
    return false;
  }
  return usersTable.some(
    (u) => u.active && (u.role === 'admin' || u.role === 'ADMIN') && simMatchesUserRow(jwt, u)
  );
}

function simIsActiveStaff(
  jwt: SimulatedJwtClaims,
  usersTable: SqlUserRow[],
  confirmedAuthUsers: Set<string> = new Set()
): boolean {
  if (simPostgrestRole(jwt) !== 'authenticated') return false;
  if (simIsAdmin(jwt, usersTable, confirmedAuthUsers)) return true;
  if (!simCurrentEmailVerified(jwt, confirmedAuthUsers)) return false;
  return usersTable.some(
    (u) =>
      u.active &&
      (u.role === 'admin' || u.role === 'ADMIN' || u.role === 'SCOUT_EDITOR' || u.role === 'scout') &&
      simMatchesUserRow(jwt, u)
  );
}

function simCanExecuteSqlOp(
  jwt: SimulatedJwtClaims,
  usersTable: SqlUserRow[],
  table: string,
  op: 'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE',
  confirmedAuthUsers: Set<string> = new Set()
): boolean {
  if (simPostgrestRole(jwt) !== 'authenticated') return false;
  const admin = simIsAdmin(jwt, usersTable, confirmedAuthUsers);
  if (table === 'users') {
    if (op === 'SELECT') {
      if (admin) return true;
      return usersTable.some((u) => {
        const safeUuid = simSafeAuthUuid(jwt);
        const subject = simCurrentAuthSubject(jwt);
        const email = simCurrentAuthEmail(jwt);
        const boundUid = u.firebase_uid?.trim() || '';
        return (
          (safeUuid !== null && u.id.toLowerCase() === safeUuid) ||
          (subject !== null && boundUid !== '' && boundUid === subject) ||
          (simCurrentEmailVerified(jwt, confirmedAuthUsers) &&
            email !== '' &&
            u.email.trim().toLowerCase() === email &&
            (boundUid === '' || boundUid === subject))
        );
      });
    }
    return admin;
  }
  if (op === 'DELETE') return admin;
  return simIsActiveStaff(jwt, usersTable, confirmedAuthUsers);
}

describe('FASE 1 — Corrección SQL y compatibilidad JWT Firebase / Supabase', () => {
  const sqlFiles = [
    'supabase.sql',
    'supabase_schema.sql',
    'supabase/migrations/20261229_multiuser_rbac_rls.sql',
    'supabase/migrations/20261230_firebase_jwt_rls_compat.sql',
    'supabase/migrations/20261230_consolidated_rbac_rls_hardening.sql',
  ];

  it('elimina por completo cualquier llamada directa insegura a auth.uid() y el bypass UUID en current_email_verified()', () => {
    for (const relPath of sqlFiles) {
      const fullPath = path.resolve(process.cwd(), relPath);
      const rawContent = fs.readFileSync(fullPath, 'utf8');
      const executableSql = rawContent
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/--.*$/gm, '');

      assert.equal(
        /\bauth\.uid\s*\(/i.test(executableSql),
        false,
        `${relPath} no debe contener llamadas directas a auth.uid() (fallan con 22P02 ante Firebase UIDs)`
      );
      assert.equal(
        /WHEN\s+public\.safe_auth_uuid\(\)\s+IS\s+NOT\s+NULL\s+THEN\s+true/i.test(executableSql),
        false,
        `${relPath} no debe considerar verificado un correo solo por formato UUID en sub`
      );
      assert.match(executableSql, /CREATE OR REPLACE FUNCTION public\.safe_auth_uuid\(\)/);
      assert.match(executableSql, /CREATE OR REPLACE FUNCTION public\.current_auth_subject\(\)/);
      assert.match(executableSql, /CREATE OR REPLACE FUNCTION public\.current_auth_email\(\)/);
      assert.match(executableSql, /CREATE OR REPLACE FUNCTION public\.current_email_verified\(\)/);
      assert.match(executableSql, /CREATE OR REPLACE FUNCTION public\.is_admin\(\)/);
      assert.match(executableSql, /CREATE OR REPLACE FUNCTION public\.is_active_staff\(\)/);
      assert.match(executableSql, /SECURITY DEFINER[\s\S]*SET search_path = public/);
      assert.match(executableSql, /REVOKE ALL ON FUNCTION public\.current_email_verified\(\) FROM PUBLIC, anon;/);
      assert.match(executableSql, /idx_users_firebase_uid_unique/);
      assert.match(executableSql, /CREATE POLICY "rbac_users_select" ON public\.users/);
      if (relPath !== 'supabase/migrations/20261230_firebase_jwt_rls_compat.sql') {
        assert.match(executableSql, /FOR DELETE TO authenticated USING \(public\.is_admin\(\)\)/);
      }
    }
  });

  it('la migración consolidada protege las 10 tablas existentes, purga políticas heredadas y conserva handle_new_user / datos', () => {
    const consolidatedSql = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/migrations/20261230_consolidated_rbac_rls_hardening.sql'),
      'utf8'
    );
    const protectedTables = [
      'users',
      'players',
      'player_attributes',
      'observers',
      'needs',
      'coaches',
      'tactics',
      'attendance_sessions',
      'match_plans',
      'team_matches',
    ];

    for (const table of protectedTables) {
      assert.match(
        consolidatedSql,
        new RegExp(`ALTER TABLE public\\.${table} ENABLE ROW LEVEL SECURITY;`),
        `Falta ENABLE ROW LEVEL SECURITY en public.${table}`
      );
      if (table !== 'users') {
        assert.match(
          consolidatedSql,
          new RegExp(`CREATE POLICY "rbac_${table}_select" ON public\\.${table} FOR SELECT TO authenticated USING \\(public\\.is_active_staff\\(\\)\\);`)
        );
        assert.match(
          consolidatedSql,
          new RegExp(`CREATE POLICY "rbac_${table}_insert" ON public\\.${table} FOR INSERT TO authenticated WITH CHECK \\(public\\.is_active_staff\\(\\)\\);`)
        );
        assert.match(
          consolidatedSql,
          new RegExp(`CREATE POLICY "rbac_${table}_update" ON public\\.${table} FOR UPDATE TO authenticated USING \\(public\\.is_active_staff\\(\\)\\) WITH CHECK \\(public\\.is_active_staff\\(\\)\\);`)
        );
        assert.match(
          consolidatedSql,
          new RegExp(`CREATE POLICY "rbac_${table}_delete_admin" ON public\\.${table} FOR DELETE TO authenticated USING \\(public\\.is_admin\\(\\)\\);`)
        );
      }
    }

    assert.equal(/\b(public\.)?(tags|player_tags)\b/i.test(consolidatedSql), false);
    assert.match(consolidatedSql, /FOR pol IN[\s\S]*FROM pg_policies[\s\S]*DROP POLICY IF EXISTS/);
    assert.equal(/ON\s+ALL\s+TABLES\s+IN\s+SCHEMA\s+public/i.test(consolidatedSql), false);
    assert.match(
      consolidatedSql,
      /REVOKE ALL ON TABLE[\s\S]*public\.users,[\s\S]*public\.team_matches[\s\S]*FROM PUBLIC, anon;/
    );
    assert.match(
      consolidatedSql,
      /GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE[\s\S]*public\.users,[\s\S]*public\.team_matches[\s\S]*TO authenticated;/
    );
    assert.match(
      consolidatedSql,
      /GRANT ALL ON TABLE[\s\S]*public\.users,[\s\S]*public\.team_matches[\s\S]*TO service_role;/
    );
    assert.match(consolidatedSql, /REVOKE ALL ON FUNCTION public\.protect_users_privileged_columns\(\) FROM PUBLIC, anon, authenticated;/);
    assert.match(consolidatedSql, /trg_protect_users_privileged_columns/);
    assert.match(consolidatedSql, /proname = 'handle_new_user'/);
    assert.match(
      consolidatedSql,
      /ALTER FUNCTION public\.handle_new_user\(\) SECURITY DEFINER SET search_path = public/
    );
    assert.match(
      consolidatedSql,
      /INSERT INTO public\.users \(id, nombre, email, role, active, allowed_modules, invited_by\)[\s\S]*'javier\.futbol@gmail\.com'[\s\S]*'SCOUT_EDITOR'/
    );
    assert.equal(
      /WHERE\s+lower\(btrim\(public\.users\.email\)\)\s*=\s*'asaguar04@gmail\.com'/i.test(consolidatedSql),
      false,
      'La migración consolidada no debe modificar el rol ni el UID de Alejandro (asaguar04@gmail.com)'
    );
    assert.match(
      consolidatedSql,
      /WHERE lower\(btrim\(public\.users\.email\)\) = 'javier\.futbol@gmail\.com';/
    );
    const executableConsolidatedSql = consolidatedSql
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/--.*$/gm, '');
    assert.equal(
      /\bON\s+CONFLICT\b/i.test(executableConsolidatedSql),
      false,
      'La migración consolidada no debe depender de ON CONFLICT sobre email sin restricción UNIQUE garantizada'
    );
    assert.match(
      consolidatedSql,
      /WHERE lower\(btrim\(public\.users\.email\)\) = 'angel\.saguar@telefonica\.net';/
    );
    assert.match(
      consolidatedSql,
      /FROM auth\.users au[\s\S]*lower\(btrim\(au\.email\)\) = 'angel\.saguar@telefonica\.net'/
    );
    assert.match(
      consolidatedSql,
      /FROM auth\.users au[\s\S]*lower\(btrim\(au\.email\)\) = 'javier\.futbol@gmail\.com'/
    );
    assert.equal(
      /\bgen_random_uuid\s*\(/i.test(executableConsolidatedSql),
      false,
      'La migración consolidada no debe generar UUID ficticios con gen_random_uuid() sobre public.users'
    );
    assert.match(consolidatedSql, /trg_prepare_authorized_users_on_insert/);
    assert.match(
      consolidatedSql,
      /REVOKE ALL ON FUNCTION public\.prepare_authorized_users_on_insert\(\) FROM PUBLIC, anon, authenticated;/
    );
    assert.equal(
      /DROP\s+CONSTRAINT[\s\S]{0,80}users_id_fkey/i.test(executableConsolidatedSql),
      false,
      'La migración consolidada no debe eliminar ni desactivar la clave foránea users_id_fkey'
    );
    assert.equal(
      /UPDATE public\.users[\s\S]{0,600}SET[\s\S]{0,600}firebase_uid\s*=/i.test(consolidatedSql),
      false,
      'La migración consolidada no debe inventar ni sobrescribir firebase_uid'
    );
    assert.match(
      consolidatedSql,
      /https:\/\/securetoken\.google\.com\/gen-lang-client-0091658680/
    );
    assert.match(consolidatedSql, /auth\.jwt\(\) ->> 'aud'/);
    assert.match(consolidatedSql, /auth\.jwt\(\) ->> 'exp'/);
    assert.equal(/DROP\s+TRIGGER\s+IF\s+EXISTS\s+on_auth_user_created/i.test(consolidatedSql), false);
    assert.equal(/DROP\s+FUNCTION\s+IF\s+EXISTS\s+public\.handle_new_user/i.test(consolidatedSql), false);
    assert.equal(/\bTRUNCATE\b|\bDROP\s+TABLE\b/i.test(consolidatedSql), false);

    const auditSql = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/audit_rbac_rls_verification.sql'),
      'utf8'
    );
    assert.match(auditSql, /\(p\.cmd = 'INSERT' AND coalesce\(p\.with_check, ''\) ~\* '\\mis_admin\\s\*\\\('\)/);
    assert.match(auditSql, /\(p\.cmd = 'INSERT' AND coalesce\(p\.with_check, ''\) !~\* '\\mis_admin\\s\*\\\('\)/);
    assert.match(auditSql, /\('javier\.futbol@gmail\.com', 'SCOUT_EDITOR'\)/);
    assert.match(auditSql, /javier_provisioned_ok/);
    assert.match(auditSql, /p\.prosecdef IS TRUE[\s\S]*handle_new_user/);
    assert.equal(
      /p\.cmd IN \('INSERT', 'UPDATE', 'DELETE'\)[\s\S]{0,120}coalesce\(p\.qual, ''\)/i.test(auditSql),
      false,
      'audit_rbac_rls_verification.sql no debe exigir USING (p.qual) en políticas INSERT'
    );
  });

  it('maneja UID alfanuméricos de Firebase sin conversión insegura a UUID y bloquea suplantación por sub UUID no verificado', () => {
    const firebaseUidAssistant = 'Kb9xP2mQ7vR4tZ8nL1cW5yH3jA62'; // 28-char Firebase UID (non-UUID)
    const usersTable: SqlUserRow[] = [
      {
        id: '11111111-1111-4111-8111-111111111111',
        email: 'angel.saguar@telefonica.net',
        role: 'ADMIN',
        active: true,
        firebase_uid: 'AdminFirebaseUid28Chars0001',
      },
      {
        id: '22222222-2222-4222-8222-222222222222',
        email: 'asaguar04@gmail.com',
        role: 'scout',
        active: true,
        firebase_uid: firebaseUidAssistant,
      },
      {
        id: '33333333-3333-4333-8333-333333333333',
        email: 'javier.futbol@gmail.com',
        role: 'SCOUT_EDITOR',
        active: true,
        firebase_uid: 'JavierFirebaseUid28Chars002',
      },
    ];

    // 1. Firebase UID returns null safely from safe_auth_uuid() instead of throwing UUID cast error
    const standardFirebaseJwtWithoutRole: SimulatedJwtClaims = {
      sub: firebaseUidAssistant,
      email: 'asaguar04@gmail.com',
      email_verified: true,
    };
    assert.equal(simSafeAuthUuid(standardFirebaseJwtWithoutRole), null);
    assert.equal(simCurrentAuthSubject(standardFirebaseJwtWithoutRole), firebaseUidAssistant);

    // 2. Without role: 'authenticated', PostgREST treats request as anon -> TO authenticated policies deny
    assert.equal(simPostgrestRole(standardFirebaseJwtWithoutRole), 'anon');
    assert.equal(simIsActiveStaff(standardFirebaseJwtWithoutRole, usersTable), false);

    // 3. UUID sub with email_verified: false MUST NOT be treated as verified (Requirement G)
    const unverifiedUuidSpoofAdmin: SimulatedJwtClaims = {
      sub: '99999999-9999-4999-8999-999999999999',
      email: 'angel.saguar@telefonica.net',
      email_verified: false,
      role: 'authenticated',
    };
    assert.equal(simCurrentEmailVerified(unverifiedUuidSpoofAdmin), false);
    assert.equal(simIsAdmin(unverifiedUuidSpoofAdmin, usersTable), false);
    assert.equal(simIsActiveStaff(unverifiedUuidSpoofAdmin, usersTable), false);

    // Even if email_verified: true, mismatched sub for bound angel.saguar@telefonica.net is rejected
    const wrongUidAdminAttempt: SimulatedJwtClaims = {
      sub: '99999999-9999-4999-8999-999999999999',
      email: 'angel.saguar@telefonica.net',
      email_verified: true,
      role: 'authenticated',
    };
    assert.equal(simIsAdmin(wrongUidAdminAttempt, usersTable), false);
  });

  it('demuestra permisos equivalentes de Alejandro y Javier (sin DELETE ni gestión de usuarios) y control total de Ángel', () => {
    const usersTable: SqlUserRow[] = [
      {
        id: '11111111-1111-4111-8111-111111111111',
        email: 'angel.saguar@telefonica.net',
        role: 'ADMIN',
        active: true,
        firebase_uid: 'AdminFirebaseUid28Chars0001',
      },
      {
        id: '22222222-2222-4222-8222-222222222222',
        email: 'asaguar04@gmail.com',
        role: 'scout',
        active: true,
        firebase_uid: 'AlejandroFirebaseUid28Char1',
      },
      {
        id: '33333333-3333-4333-8333-333333333333',
        email: 'javier.futbol@gmail.com',
        role: 'SCOUT_EDITOR',
        active: true,
        firebase_uid: 'JavierFirebaseUid28Chars002',
      },
    ];

    const angelJwt: SimulatedJwtClaims = {
      sub: 'AdminFirebaseUid28Chars0001',
      email: 'angel.saguar@telefonica.net',
      email_verified: true,
      role: 'authenticated',
    };
    const alejandroJwt: SimulatedJwtClaims = {
      sub: 'AlejandroFirebaseUid28Char1',
      email: 'asaguar04@gmail.com',
      email_verified: true,
      role: 'authenticated',
    };
    const javierJwt: SimulatedJwtClaims = {
      sub: 'JavierFirebaseUid28Chars002',
      email: 'javier.futbol@gmail.com',
      email_verified: true,
      role: 'authenticated',
    };

    const sportsTables = [
      'players',
      'player_attributes',
      'observers',
      'needs',
      'coaches',
      'tactics',
      'attendance_sessions',
      'match_plans',
      'team_matches',
      'tags',
      'player_tags',
    ];

    for (const table of sportsTables) {
      // Ángel conserva SELECT / INSERT / UPDATE / DELETE en todas las tablas
      assert.equal(simCanExecuteSqlOp(angelJwt, usersTable, table, 'SELECT'), true);
      assert.equal(simCanExecuteSqlOp(angelJwt, usersTable, table, 'INSERT'), true);
      assert.equal(simCanExecuteSqlOp(angelJwt, usersTable, table, 'UPDATE'), true);
      assert.equal(simCanExecuteSqlOp(angelJwt, usersTable, table, 'DELETE'), true);

      // Alejandro y Javier tienen permisos idénticos: SELECT / INSERT / UPDATE permitidos, DELETE bloqueado
      for (const assistantJwt of [alejandroJwt, javierJwt]) {
        assert.equal(simCanExecuteSqlOp(assistantJwt, usersTable, table, 'SELECT'), true);
        assert.equal(simCanExecuteSqlOp(assistantJwt, usersTable, table, 'INSERT'), true);
        assert.equal(simCanExecuteSqlOp(assistantJwt, usersTable, table, 'UPDATE'), true);
        assert.equal(simCanExecuteSqlOp(assistantJwt, usersTable, table, 'DELETE'), false);
      }
    }

    // Gestión de public.users: solo Ángel puede INSERT / UPDATE / DELETE usuarios
    assert.equal(simCanExecuteSqlOp(angelJwt, usersTable, 'users', 'SELECT'), true);
    assert.equal(simCanExecuteSqlOp(angelJwt, usersTable, 'users', 'INSERT'), true);
    assert.equal(simCanExecuteSqlOp(angelJwt, usersTable, 'users', 'UPDATE'), true);
    assert.equal(simCanExecuteSqlOp(angelJwt, usersTable, 'users', 'DELETE'), true);

    for (const assistantJwt of [alejandroJwt, javierJwt]) {
      assert.equal(simCanExecuteSqlOp(assistantJwt, usersTable, 'users', 'SELECT'), true); // solo su propia fila
      assert.equal(simCanExecuteSqlOp(assistantJwt, usersTable, 'users', 'INSERT'), false);
      assert.equal(simCanExecuteSqlOp(assistantJwt, usersTable, 'users', 'UPDATE'), false);
      assert.equal(simCanExecuteSqlOp(assistantJwt, usersTable, 'users', 'DELETE'), false);
    }

    // Si se desactiva un ayudante (active = false), pierde inmediatamente acceso de lectura y escritura
    const deactivatedTable = usersTable.map((u) =>
      u.email === 'javier.futbol@gmail.com' ? { ...u, active: false } : u
    );
    assert.equal(simCanExecuteSqlOp(javierJwt, deactivatedTable, 'players', 'SELECT'), false);
    assert.equal(simCanExecuteSqlOp(javierJwt, deactivatedTable, 'players', 'INSERT'), false);
    assert.equal(simCanExecuteSqlOp(alejandroJwt, deactivatedTable, 'players', 'SELECT'), true);
  });
});

