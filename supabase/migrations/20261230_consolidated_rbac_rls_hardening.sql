-- ============================================================================
-- MIGRACIÓN CONSOLIDADA DE AUDITORÍA Y ENDURECIMIENTO RBAC + RLS (SUPABASE)
-- Archivo: supabase/migrations/20261230_consolidated_rbac_rls_hardening.sql
-- Fecha: 2026-12-30
--
-- OBJETIVOS GARANTIZADOS:
--   1. Conserva 100% de los datos existentes y NO elimina ni recrea tablas.
--   2. Conserva public.handle_new_user() y el trigger on_auth_user_created en auth.users.
--   3. Elimina TODAS las políticas RLS antiguas/permisivas en las 10 tablas públicas
--      (incluidas players, coaches, tactics, users y cualquier política heredada).
--   4. Sustituye auth.uid() por public.safe_auth_uuid() + public.current_auth_subject()
--      para compatibilidad total con Firebase Auth UIDs (~28 chars, sin error 22P02).
--   5. Endurece current_email_verified() para NO dar por verificado un correo
--      únicamente porque el claim sub tenga formato UUID.
--   6. Aplica políticas explícitas SELECT / INSERT / UPDATE / DELETE en las 10 tablas:
--      - ADMIN único: angel.saguar@telefonica.net (acceso total + DELETE + gestión users)
--      - Ayudantes (Alejandro 'scout' y Javier 'SCOUT_EDITOR'): SELECT/INSERT/UPDATE
--        en tablas deportivas; PROHIBIDO DELETE y gestión de public.users.
--   7. Endurece funciones SECURITY DEFINER (SET search_path = public y REVOKE/GRANT).
-- ============================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- ----------------------------------------------------------------------------
-- 1. ESQUEMA ADITIVO EN public.users (SIN PERDER FILAS NI TOCAR UIDs REALES)
-- ----------------------------------------------------------------------------
ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS firebase_uid TEXT,
  ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS allowed_modules JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS invited_by TEXT,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now());

-- Normalizar únicamente valores de rol inválidos o nulos conservando filas existentes
UPDATE public.users
SET role = 'scout'
WHERE role IS NULL OR role NOT IN ('admin', 'scout', 'ADMIN', 'SCOUT_EDITOR');

ALTER TABLE public.users
  DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE public.users
  ADD CONSTRAINT users_role_check CHECK (role IN ('admin', 'scout', 'ADMIN', 'SCOUT_EDITOR'));

-- Asegurar registro del Administrador Principal conservando su id (UUID) existente
-- (74f2aee6-084a-468e-bc79-7cde770884fd), su rol administrativo y su firebase_uid actual,
-- respetando la clave foránea users_id_fkey (public.users.id -> auth.users.id) sin ON CONFLICT (email).
UPDATE public.users
SET
  email = 'angel.saguar@telefonica.net',
  role = CASE WHEN public.users.role IN ('admin', 'ADMIN') THEN public.users.role ELSE 'ADMIN' END,
  active = true,
  allowed_modules = '["scouting","campograma","needs","gestion-equipo","estadisticas-rivales"]'::jsonb,
  invited_by = coalesce(nullif(btrim(public.users.invited_by), ''), 'angel.saguar@telefonica.net'),
  updated_at = timezone('utc'::text, now())
WHERE lower(btrim(public.users.email)) = 'angel.saguar@telefonica.net';

INSERT INTO public.users (id, nombre, email, role, active, allowed_modules, invited_by)
SELECT
  au.id,
  'Ángel Saguar',
  'angel.saguar@telefonica.net',
  'ADMIN',
  true,
  '["scouting","campograma","needs","gestion-equipo","estadisticas-rivales"]'::jsonb,
  'angel.saguar@telefonica.net'
FROM auth.users au
WHERE lower(btrim(au.email)) = 'angel.saguar@telefonica.net'
  AND NOT EXISTS (
    SELECT 1
    FROM public.users u
    WHERE lower(btrim(u.email)) = 'angel.saguar@telefonica.net'
       OR u.id = au.id
  )
ORDER BY au.created_at ASC NULLS LAST, au.id ASC
LIMIT 1;

-- Asegurar registro autorizado de Javier (SCOUT_EDITOR, active = true) sin inventar UUID ficticios
-- ni firebase_uid, respetando users_id_fkey (public.users.id -> auth.users.id) y sin crear duplicados.
-- Si ya existe en public.users, se actualiza conservando su id y firebase_uid;
-- si existe en auth.users pero aún no en public.users, se inserta con su auth.users.id real.
-- La cuenta, rol, módulos y firebase_uid actuales de Alejandro (asaguar04@gmail.com) NO se modifican.
UPDATE public.users
SET
  email = 'javier.futbol@gmail.com',
  role = 'SCOUT_EDITOR',
  active = true,
  allowed_modules = CASE
    WHEN public.users.allowed_modules IS NULL OR public.users.allowed_modules = '[]'::jsonb THEN
      coalesce(
        (
          SELECT a.allowed_modules
          FROM public.users a
          WHERE lower(btrim(a.email)) = 'asaguar04@gmail.com'
          ORDER BY a.updated_at DESC NULLS LAST
          LIMIT 1
        ),
        '[]'::jsonb
      )
    ELSE public.users.allowed_modules
  END,
  invited_by = coalesce(nullif(btrim(public.users.invited_by), ''), 'angel.saguar@telefonica.net'),
  updated_at = timezone('utc'::text, now())
WHERE lower(btrim(public.users.email)) = 'javier.futbol@gmail.com';

INSERT INTO public.users (id, nombre, email, role, active, allowed_modules, invited_by)
SELECT
  au.id,
  'Javier',
  'javier.futbol@gmail.com',
  'SCOUT_EDITOR',
  true,
  coalesce(
    (
      SELECT a.allowed_modules
      FROM public.users a
      WHERE lower(btrim(a.email)) = 'asaguar04@gmail.com'
      ORDER BY a.updated_at DESC NULLS LAST
      LIMIT 1
    ),
    '[]'::jsonb
  ),
  'angel.saguar@telefonica.net'
FROM auth.users au
WHERE lower(btrim(au.email)) = 'javier.futbol@gmail.com'
  AND NOT EXISTS (
    SELECT 1
    FROM public.users u
    WHERE lower(btrim(u.email)) = 'javier.futbol@gmail.com'
       OR u.id = au.id
  )
ORDER BY au.created_at ASC NULLS LAST, au.id ASC
LIMIT 1;

-- Trigger BEFORE INSERT en public.users para que, cuando javier.futbol@gmail.com sea invitado
-- o dado de alta en auth.users y on_auth_user_created (handle_new_user) inserte su fila en
-- public.users con su UUID real de auth.users, quede automáticamente configurado como SCOUT_EDITOR
-- activo y con los mismos módulos habilitados que Alejandro, sin sobrescribir firebase_uid.
CREATE OR REPLACE FUNCTION public.prepare_authorized_users_on_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF lower(btrim(coalesce(NEW.email, ''))) = 'javier.futbol@gmail.com' THEN
    NEW.email := 'javier.futbol@gmail.com';
    IF nullif(btrim(coalesce(NEW.nombre, '')), '') IS NULL THEN
      NEW.nombre := 'Javier';
    END IF;
    NEW.role := 'SCOUT_EDITOR';
    NEW.active := true;
    IF NEW.allowed_modules IS NULL OR NEW.allowed_modules = '[]'::jsonb THEN
      NEW.allowed_modules := coalesce(
        (
          SELECT a.allowed_modules
          FROM public.users a
          WHERE lower(btrim(a.email)) = 'asaguar04@gmail.com'
          ORDER BY a.updated_at DESC NULLS LAST
          LIMIT 1
        ),
        '[]'::jsonb
      );
    END IF;
    NEW.invited_by := coalesce(nullif(btrim(NEW.invited_by), ''), 'angel.saguar@telefonica.net');
    NEW.updated_at := timezone('utc'::text, now());
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prepare_authorized_users_on_insert ON public.users;
CREATE TRIGGER trg_prepare_authorized_users_on_insert
  BEFORE INSERT ON public.users
  FOR EACH ROW
  EXECUTE FUNCTION public.prepare_authorized_users_on_insert();

REVOKE ALL ON FUNCTION public.prepare_authorized_users_on_insert() FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.users u WHERE lower(btrim(u.email)) = 'javier.futbol@gmail.com'
  ) THEN
    RAISE NOTICE 'Aviso: javier.futbol@gmail.com aún no existe en auth.users ni en public.users. Queda preparado mediante trg_prepare_authorized_users_on_insert para recibir rol SCOUT_EDITOR automáticamente cuando se invite/cree su cuenta real en auth.users.';
  END IF;
END;
$$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_firebase_uid_unique
  ON public.users (firebase_uid)
  WHERE firebase_uid IS NOT NULL AND btrim(firebase_uid) <> '';

-- ----------------------------------------------------------------------------
-- 2. FUNCIONES SECURITY DEFINER ENDURECIDAS (COMPATIBLES CON JWT DE FIREBASE)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.current_auth_subject()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT nullif(btrim(coalesce(auth.jwt() ->> 'sub', '')), '');
$$;

-- Convierte el claim sub a UUID únicamente si tiene formato UUID válido (evita error 22P02)
CREATE OR REPLACE FUNCTION public.safe_auth_uuid()
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
    WHEN coalesce(btrim(auth.jwt() ->> 'sub'), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN (btrim(auth.jwt() ->> 'sub'))::uuid
    ELSE NULL::uuid
  END;
$$;

CREATE OR REPLACE FUNCTION public.current_auth_email()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT lower(
    coalesce(
      nullif(btrim(auth.jwt() ->> 'email'), ''),
      CASE
        WHEN public.safe_auth_uuid() IS NOT NULL THEN (
          SELECT lower(btrim(u.email))
          FROM auth.users u
          WHERE u.id = public.safe_auth_uuid()
          LIMIT 1
        )
        ELSE NULL
      END,
      ''
    )
  );
$$;

-- NUNCA considera verificado un correo solo porque sub tenga formato UUID ni acepta
-- email_verified=true sin subject, con rol anon, expirado o fuera del emisor/audiencia Firebase esperado
-- (la firma RS256, iss, aud y exp los valida previamente Supabase Third-Party Auth para gen-lang-client-0091658680).
CREATE OR REPLACE FUNCTION public.current_email_verified()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    public.current_auth_subject() IS NOT NULL
    AND coalesce(nullif(btrim(auth.jwt() ->> 'role'), ''), 'authenticated') <> 'anon'
    AND (
      coalesce(btrim(auth.jwt() ->> 'exp'), '') !~ '^[0-9]+$'
      OR (btrim(auth.jwt() ->> 'exp'))::bigint > extract(epoch FROM clock_timestamp())
    )
    AND (
      (
        lower(btrim(coalesce(auth.jwt() ->> 'email_verified', ''))) = 'true'
        AND btrim(coalesce(auth.jwt() ->> 'iss', '')) = 'https://securetoken.google.com/gen-lang-client-0091658680'
        AND btrim(coalesce(auth.jwt() ->> 'aud', '')) = 'gen-lang-client-0091658680'
      )
      OR (
        public.safe_auth_uuid() IS NOT NULL
        AND EXISTS (
          SELECT 1
          FROM auth.users u
          WHERE u.id = public.safe_auth_uuid()
            AND u.email_confirmed_at IS NOT NULL
        )
      )
    );
$$;

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    public.current_email_verified()
    AND (
      (
        public.current_auth_email() = 'angel.saguar@telefonica.net'
        AND NOT EXISTS (
          SELECT 1
          FROM public.users au
          WHERE lower(au.email) = 'angel.saguar@telefonica.net'
            AND nullif(btrim(au.firebase_uid), '') IS NOT NULL
            AND (
              public.current_auth_subject() IS NULL
              OR au.firebase_uid <> public.current_auth_subject()
            )
            AND NOT (public.safe_auth_uuid() IS NOT NULL AND au.id = public.safe_auth_uuid())
        )
      )
      OR EXISTS (
        SELECT 1
        FROM public.users u
        WHERE u.active = true
          AND u.role IN ('admin', 'ADMIN')
          AND (
            (public.safe_auth_uuid() IS NOT NULL AND u.id = public.safe_auth_uuid())
            OR (
              public.current_auth_subject() IS NOT NULL
              AND nullif(btrim(u.firebase_uid), '') IS NOT NULL
              AND u.firebase_uid = public.current_auth_subject()
            )
            OR (
              nullif(public.current_auth_email(), '') IS NOT NULL
              AND lower(u.email) = public.current_auth_email()
              AND (
                nullif(btrim(u.firebase_uid), '') IS NULL
                OR u.firebase_uid = public.current_auth_subject()
              )
            )
          )
      )
    );
$$;

CREATE OR REPLACE FUNCTION public.is_active_staff()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    public.is_admin()
    OR (
      public.current_email_verified()
      AND EXISTS (
        SELECT 1
        FROM public.users u
        WHERE u.active = true
          AND u.role IN ('admin', 'ADMIN', 'SCOUT_EDITOR', 'scout')
          AND (
            (public.safe_auth_uuid() IS NOT NULL AND u.id = public.safe_auth_uuid())
            OR (
              public.current_auth_subject() IS NOT NULL
              AND nullif(btrim(u.firebase_uid), '') IS NOT NULL
              AND u.firebase_uid = public.current_auth_subject()
            )
            OR (
              nullif(public.current_auth_email(), '') IS NOT NULL
              AND lower(u.email) = public.current_auth_email()
              AND (
                nullif(btrim(u.firebase_uid), '') IS NULL
                OR u.firebase_uid = public.current_auth_subject()
              )
            )
          )
      )
    );
$$;

-- ----------------------------------------------------------------------------
-- 3. TRIGGER ANTI-ESCALADO EN public.users + CONSERVACIÓN DE handle_new_user()
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.protect_users_privileged_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF lower(OLD.email) = 'angel.saguar@telefonica.net' THEN
    IF NEW.role NOT IN ('admin', 'ADMIN') OR NEW.active IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'No se puede degradar ni desactivar al Administrador Principal.';
    END IF;
  END IF;

  IF NOT (
    coalesce(auth.jwt() ->> 'role', '') = 'service_role'
    OR current_user IN ('postgres', 'service_role', 'supabase_admin', 'supabase_auth_admin')
    OR public.is_admin()
  ) THEN
    IF NEW.id IS DISTINCT FROM OLD.id
      OR lower(NEW.email) IS DISTINCT FROM lower(OLD.email)
      OR NEW.role IS DISTINCT FROM OLD.role
      OR NEW.active IS DISTINCT FROM OLD.active
      OR NEW.firebase_uid IS DISTINCT FROM OLD.firebase_uid
      OR NEW.allowed_modules IS DISTINCT FROM OLD.allowed_modules THEN
      RAISE EXCEPTION 'Solo el administrador puede modificar roles, estado o permisos de usuario.';
    END IF;
  END IF;

  NEW.updated_at := timezone('utc'::text, now());
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_users_privileged_columns ON public.users;
CREATE TRIGGER trg_protect_users_privileged_columns
  BEFORE UPDATE ON public.users
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_users_privileged_columns();

-- Endurecer privilegios EXECUTE en todas las funciones SECURITY DEFINER
REVOKE ALL ON FUNCTION public.current_auth_subject() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.safe_auth_uuid() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.current_auth_email() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.current_email_verified() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_active_staff() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.protect_users_privileged_columns() FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.current_auth_subject() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.safe_auth_uuid() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.current_auth_email() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.current_email_verified() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_active_staff() TO authenticated, service_role;

-- Conservar public.handle_new_user() y el trigger on_auth_user_created intactos;
-- si la función existe sin argumentos, asegurar SECURITY DEFINER + search_path = public
-- y restringir EXECUTE directo sin alterar su lógica ni el trigger asociado.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = 'handle_new_user'
      AND p.pronargs = 0
  ) THEN
    EXECUTE 'ALTER FUNCTION public.handle_new_user() SECURITY DEFINER SET search_path = public';
    EXECUTE 'REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated';
  END IF;
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. ACTIVAR RLS, REVOCAR ANON Y PURGAR TODAS LAS POLÍTICAS ANTIGUAS/PERMISIVAS
-- ----------------------------------------------------------------------------
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.players ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.player_attributes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.observers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.needs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.coaches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tactics ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attendance_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.match_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.team_matches ENABLE ROW LEVEL SECURITY;

-- Revocar privilegios de tabla exclusivamente sobre las 10 tablas RBAC existentes para PUBLIC y anon
-- (sin alterar otras tablas de public) y preservar explícitamente los permisos de authenticated y service_role.
REVOKE ALL ON TABLE
  public.users,
  public.players,
  public.player_attributes,
  public.observers,
  public.needs,
  public.coaches,
  public.tactics,
  public.attendance_sessions,
  public.match_plans,
  public.team_matches
FROM PUBLIC, anon;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.users,
  public.players,
  public.player_attributes,
  public.observers,
  public.needs,
  public.coaches,
  public.tactics,
  public.attendance_sessions,
  public.match_plans,
  public.team_matches
TO authenticated;

GRANT ALL ON TABLE
  public.users,
  public.players,
  public.player_attributes,
  public.observers,
  public.needs,
  public.coaches,
  public.tactics,
  public.attendance_sessions,
  public.match_plans,
  public.team_matches
TO service_role;

-- Limpieza exhaustiva de CUALQUIER política previa en las 10 tablas existentes del dominio
-- (elimina políticas permisivas heredadas como "Permitir todo a usuarios autenticados",
--  "Public Players Access", "Auth players *", "Coaches delete/insert/update/view",
--  "Scouts can delete coaches", "Tactics all/view", "Users update own profile", etc.)
DO $$
DECLARE
  pol RECORD;
BEGIN
  FOR pol IN
    SELECT tablename, policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename IN (
        'users',
        'players',
        'player_attributes',
        'observers',
        'needs',
        'coaches',
        'tactics',
        'attendance_sessions',
        'match_plans',
        'team_matches'
      )
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', pol.policyname, pol.tablename);
  END LOOP;
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. POLÍTICAS EXPLÍCITAS DE public.users (SOLO ADMIN GESTIONA USUARIOS/ROLES)
-- ----------------------------------------------------------------------------
CREATE POLICY "rbac_users_select" ON public.users
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR (public.safe_auth_uuid() IS NOT NULL AND id = public.safe_auth_uuid())
    OR (
      public.current_auth_subject() IS NOT NULL
      AND nullif(btrim(firebase_uid), '') IS NOT NULL
      AND firebase_uid = public.current_auth_subject()
    )
    OR (
      public.current_email_verified()
      AND nullif(public.current_auth_email(), '') IS NOT NULL
      AND lower(email) = public.current_auth_email()
      AND (
        nullif(btrim(firebase_uid), '') IS NULL
        OR firebase_uid = public.current_auth_subject()
      )
    )
  );

CREATE POLICY "rbac_users_insert_admin" ON public.users
  FOR INSERT TO authenticated
  WITH CHECK (public.is_admin());

CREATE POLICY "rbac_users_update_admin" ON public.users
  FOR UPDATE TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY "rbac_users_delete_admin" ON public.users
  FOR DELETE TO authenticated
  USING (public.is_admin() AND lower(email) <> 'angel.saguar@telefonica.net');

-- ----------------------------------------------------------------------------
-- 6. POLÍTICAS EXPLÍCITAS EN LAS 9 TABLAS DEPORTIVAS (STAFF: R/W, ADMIN: DELETE)
-- ----------------------------------------------------------------------------

-- players
CREATE POLICY "rbac_players_select" ON public.players FOR SELECT TO authenticated USING (public.is_active_staff());
CREATE POLICY "rbac_players_insert" ON public.players FOR INSERT TO authenticated WITH CHECK (public.is_active_staff());
CREATE POLICY "rbac_players_update" ON public.players FOR UPDATE TO authenticated USING (public.is_active_staff()) WITH CHECK (public.is_active_staff());
CREATE POLICY "rbac_players_delete_admin" ON public.players FOR DELETE TO authenticated USING (public.is_admin());

-- player_attributes
CREATE POLICY "rbac_player_attributes_select" ON public.player_attributes FOR SELECT TO authenticated USING (public.is_active_staff());
CREATE POLICY "rbac_player_attributes_insert" ON public.player_attributes FOR INSERT TO authenticated WITH CHECK (public.is_active_staff());
CREATE POLICY "rbac_player_attributes_update" ON public.player_attributes FOR UPDATE TO authenticated USING (public.is_active_staff()) WITH CHECK (public.is_active_staff());
CREATE POLICY "rbac_player_attributes_delete_admin" ON public.player_attributes FOR DELETE TO authenticated USING (public.is_admin());

-- observers
CREATE POLICY "rbac_observers_select" ON public.observers FOR SELECT TO authenticated USING (public.is_active_staff());
CREATE POLICY "rbac_observers_insert" ON public.observers FOR INSERT TO authenticated WITH CHECK (public.is_active_staff());
CREATE POLICY "rbac_observers_update" ON public.observers FOR UPDATE TO authenticated USING (public.is_active_staff()) WITH CHECK (public.is_active_staff());
CREATE POLICY "rbac_observers_delete_admin" ON public.observers FOR DELETE TO authenticated USING (public.is_admin());

-- needs
CREATE POLICY "rbac_needs_select" ON public.needs FOR SELECT TO authenticated USING (public.is_active_staff());
CREATE POLICY "rbac_needs_insert" ON public.needs FOR INSERT TO authenticated WITH CHECK (public.is_active_staff());
CREATE POLICY "rbac_needs_update" ON public.needs FOR UPDATE TO authenticated USING (public.is_active_staff()) WITH CHECK (public.is_active_staff());
CREATE POLICY "rbac_needs_delete_admin" ON public.needs FOR DELETE TO authenticated USING (public.is_admin());

-- coaches
CREATE POLICY "rbac_coaches_select" ON public.coaches FOR SELECT TO authenticated USING (public.is_active_staff());
CREATE POLICY "rbac_coaches_insert" ON public.coaches FOR INSERT TO authenticated WITH CHECK (public.is_active_staff());
CREATE POLICY "rbac_coaches_update" ON public.coaches FOR UPDATE TO authenticated USING (public.is_active_staff()) WITH CHECK (public.is_active_staff());
CREATE POLICY "rbac_coaches_delete_admin" ON public.coaches FOR DELETE TO authenticated USING (public.is_admin());

-- tactics
CREATE POLICY "rbac_tactics_select" ON public.tactics FOR SELECT TO authenticated USING (public.is_active_staff());
CREATE POLICY "rbac_tactics_insert" ON public.tactics FOR INSERT TO authenticated WITH CHECK (public.is_active_staff());
CREATE POLICY "rbac_tactics_update" ON public.tactics FOR UPDATE TO authenticated USING (public.is_active_staff()) WITH CHECK (public.is_active_staff());
CREATE POLICY "rbac_tactics_delete_admin" ON public.tactics FOR DELETE TO authenticated USING (public.is_admin());

-- attendance_sessions
CREATE POLICY "rbac_attendance_sessions_select" ON public.attendance_sessions FOR SELECT TO authenticated USING (public.is_active_staff());
CREATE POLICY "rbac_attendance_sessions_insert" ON public.attendance_sessions FOR INSERT TO authenticated WITH CHECK (public.is_active_staff());
CREATE POLICY "rbac_attendance_sessions_update" ON public.attendance_sessions FOR UPDATE TO authenticated USING (public.is_active_staff()) WITH CHECK (public.is_active_staff());
CREATE POLICY "rbac_attendance_sessions_delete_admin" ON public.attendance_sessions FOR DELETE TO authenticated USING (public.is_admin());

-- match_plans
CREATE POLICY "rbac_match_plans_select" ON public.match_plans FOR SELECT TO authenticated USING (public.is_active_staff());
CREATE POLICY "rbac_match_plans_insert" ON public.match_plans FOR INSERT TO authenticated WITH CHECK (public.is_active_staff());
CREATE POLICY "rbac_match_plans_update" ON public.match_plans FOR UPDATE TO authenticated USING (public.is_active_staff()) WITH CHECK (public.is_active_staff());
CREATE POLICY "rbac_match_plans_delete_admin" ON public.match_plans FOR DELETE TO authenticated USING (public.is_admin());

-- team_matches
CREATE POLICY "rbac_team_matches_select" ON public.team_matches FOR SELECT TO authenticated USING (public.is_active_staff());
CREATE POLICY "rbac_team_matches_insert" ON public.team_matches FOR INSERT TO authenticated WITH CHECK (public.is_active_staff());
CREATE POLICY "rbac_team_matches_update" ON public.team_matches FOR UPDATE TO authenticated USING (public.is_active_staff()) WITH CHECK (public.is_active_staff());
CREATE POLICY "rbac_team_matches_delete_admin" ON public.team_matches FOR DELETE TO authenticated USING (public.is_admin());

NOTIFY pgrst, 'reload schema';

COMMIT;
