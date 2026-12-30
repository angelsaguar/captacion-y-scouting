-- ============================================================================
-- MIGRACIÓN MULTI-USUARIO RBAC Y RLS ESTRICTO — CAPTACIÓN Y SCOUTING
-- Fecha: 2026-12-29
-- Roles soportados:
--   - ADMIN / admin: Control absoluto (SELECT, INSERT, UPDATE, DELETE y gestión de usuarios)
--   - SCOUT_EDITOR: Ayudantes autorizados (SELECT, INSERT, UPDATE en módulos deportivos; PROHIBIDO DELETE y gestión de usuarios)
--   - scout: Observador legacy compatible
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- 1. Ampliar public.users preservando 100% de registros históricos
ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS firebase_uid TEXT,
  ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS allowed_modules JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS invited_by TEXT,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now());

-- Normalizar roles inválidos o nulos de forma segura sin eliminar filas
UPDATE public.users
SET role = 'scout'
WHERE role IS NULL OR role NOT IN ('admin', 'scout', 'ADMIN', 'SCOUT_EDITOR');

ALTER TABLE public.users
  DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE public.users
  ADD CONSTRAINT users_role_check CHECK (role IN ('admin', 'scout', 'ADMIN', 'SCOUT_EDITOR'));

-- Asegurar registro del Administrador Principal sin borrar ni alterar datos existentes
INSERT INTO public.users (id, nombre, email, role, active, allowed_modules, invited_by)
VALUES (
  gen_random_uuid(),
  'Ángel Saguar',
  'angel.saguar@telefonica.net',
  'ADMIN',
  true,
  '["scouting","campograma","needs","gestion-equipo","estadisticas-rivales"]'::jsonb,
  'angel.saguar@telefonica.net'
)
ON CONFLICT (email) DO UPDATE
SET role = CASE WHEN public.users.role = 'admin' THEN 'admin' ELSE 'ADMIN' END,
    active = true,
    updated_at = timezone('utc'::text, now());

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_firebase_uid_unique
  ON public.users (firebase_uid)
  WHERE firebase_uid IS NOT NULL AND btrim(firebase_uid) <> '';

-- 2. Funciones auxiliares SECURITY DEFINER para identidad Firebase / Supabase JWT
CREATE OR REPLACE FUNCTION public.current_auth_subject()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT nullif(btrim(coalesce(auth.jwt() ->> 'sub', '')), '');
$$;

-- Convierte el claim sub a UUID únicamente si tiene formato UUID válido (evita error 22P02 con Firebase UIDs)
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

CREATE OR REPLACE FUNCTION public.current_email_verified()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    lower(btrim(coalesce(auth.jwt() ->> 'email_verified', ''))) = 'true'
    OR (
      public.safe_auth_uuid() IS NOT NULL
      AND EXISTS (
        SELECT 1
        FROM auth.users u
        WHERE u.id = public.safe_auth_uuid()
          AND u.email_confirmed_at IS NOT NULL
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

-- 3. Trigger anti-escalado de privilegios en public.users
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

-- 4. Asegurar RLS habilitado en todas las tablas del dominio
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
ALTER TABLE public.tags ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.player_tags ENABLE ROW LEVEL SECURITY;

-- Revocar explícitamente DELETE al rol anon
REVOKE DELETE ON ALL TABLES IN SCHEMA public FROM anon;

-- 5. Políticas de public.users (solo admins crean, editan roles/estado o eliminan)
DROP POLICY IF EXISTS "Users can view their own profile" ON public.users;
DROP POLICY IF EXISTS "Users can update their own profile" ON public.users;
DROP POLICY IF EXISTS "rbac_users_select" ON public.users;
DROP POLICY IF EXISTS "rbac_users_insert_admin" ON public.users;
DROP POLICY IF EXISTS "rbac_users_update_admin" ON public.users;
DROP POLICY IF EXISTS "rbac_users_delete_admin" ON public.users;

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

-- 6. Limpiar políticas permisivas anteriores y aplicar RBAC (staff: SELECT/INSERT/UPDATE, solo ADMIN: DELETE)

-- players
DROP POLICY IF EXISTS "Users can see all players" ON public.players;
DROP POLICY IF EXISTS "Authenticated users can view players" ON public.players;
DROP POLICY IF EXISTS "Scouts can insert players" ON public.players;
DROP POLICY IF EXISTS "Authenticated users can insert players" ON public.players;
DROP POLICY IF EXISTS "Only admins can update players" ON public.players;
DROP POLICY IF EXISTS "Only admins and scouts can update players" ON public.players;
DROP POLICY IF EXISTS "Only admins can delete players" ON public.players;
DROP POLICY IF EXISTS "rbac_players_select" ON public.players;
DROP POLICY IF EXISTS "rbac_players_insert" ON public.players;
DROP POLICY IF EXISTS "rbac_players_update" ON public.players;
DROP POLICY IF EXISTS "rbac_players_delete_admin" ON public.players;

CREATE POLICY "rbac_players_select" ON public.players FOR SELECT TO authenticated USING (public.is_active_staff());
CREATE POLICY "rbac_players_insert" ON public.players FOR INSERT TO authenticated WITH CHECK (public.is_active_staff());
CREATE POLICY "rbac_players_update" ON public.players FOR UPDATE TO authenticated USING (public.is_active_staff()) WITH CHECK (public.is_active_staff());
CREATE POLICY "rbac_players_delete_admin" ON public.players FOR DELETE TO authenticated USING (public.is_admin());

-- player_attributes
DROP POLICY IF EXISTS "Users can see attributes" ON public.player_attributes;
DROP POLICY IF EXISTS "Authenticated users can view attributes" ON public.player_attributes;
DROP POLICY IF EXISTS "Scouts can insert attributes" ON public.player_attributes;
DROP POLICY IF EXISTS "Authenticated users can insert attributes" ON public.player_attributes;
DROP POLICY IF EXISTS "Only admins can update attributes" ON public.player_attributes;
DROP POLICY IF EXISTS "Only admins and scouts can update attributes" ON public.player_attributes;
DROP POLICY IF EXISTS "Only admins can delete attributes" ON public.player_attributes;
DROP POLICY IF EXISTS "rbac_player_attributes_select" ON public.player_attributes;
DROP POLICY IF EXISTS "rbac_player_attributes_insert" ON public.player_attributes;
DROP POLICY IF EXISTS "rbac_player_attributes_update" ON public.player_attributes;
DROP POLICY IF EXISTS "rbac_player_attributes_delete_admin" ON public.player_attributes;

CREATE POLICY "rbac_player_attributes_select" ON public.player_attributes FOR SELECT TO authenticated USING (public.is_active_staff());
CREATE POLICY "rbac_player_attributes_insert" ON public.player_attributes FOR INSERT TO authenticated WITH CHECK (public.is_active_staff());
CREATE POLICY "rbac_player_attributes_update" ON public.player_attributes FOR UPDATE TO authenticated USING (public.is_active_staff()) WITH CHECK (public.is_active_staff());
CREATE POLICY "rbac_player_attributes_delete_admin" ON public.player_attributes FOR DELETE TO authenticated USING (public.is_admin());

-- observers
DROP POLICY IF EXISTS "Anyone can view observers" ON public.observers;
DROP POLICY IF EXISTS "Scouts can insert observers" ON public.observers;
DROP POLICY IF EXISTS "Authenticated users can insert observers" ON public.observers;
DROP POLICY IF EXISTS "Scouts can delete observers" ON public.observers;
DROP POLICY IF EXISTS "Authenticated users can delete observers" ON public.observers;
DROP POLICY IF EXISTS "rbac_observers_select" ON public.observers;
DROP POLICY IF EXISTS "rbac_observers_insert" ON public.observers;
DROP POLICY IF EXISTS "rbac_observers_update" ON public.observers;
DROP POLICY IF EXISTS "rbac_observers_delete_admin" ON public.observers;

CREATE POLICY "rbac_observers_select" ON public.observers FOR SELECT TO authenticated USING (public.is_active_staff());
CREATE POLICY "rbac_observers_insert" ON public.observers FOR INSERT TO authenticated WITH CHECK (public.is_active_staff());
CREATE POLICY "rbac_observers_update" ON public.observers FOR UPDATE TO authenticated USING (public.is_active_staff()) WITH CHECK (public.is_active_staff());
CREATE POLICY "rbac_observers_delete_admin" ON public.observers FOR DELETE TO authenticated USING (public.is_admin());

-- needs
DROP POLICY IF EXISTS "Anyone can view needs" ON public.needs;
DROP POLICY IF EXISTS "Scouts can insert needs" ON public.needs;
DROP POLICY IF EXISTS "Authenticated users can insert needs" ON public.needs;
DROP POLICY IF EXISTS "Scouts can update needs" ON public.needs;
DROP POLICY IF EXISTS "Authenticated users can update needs" ON public.needs;
DROP POLICY IF EXISTS "Scouts can delete needs" ON public.needs;
DROP POLICY IF EXISTS "Authenticated users can delete needs" ON public.needs;
DROP POLICY IF EXISTS "rbac_needs_select" ON public.needs;
DROP POLICY IF EXISTS "rbac_needs_insert" ON public.needs;
DROP POLICY IF EXISTS "rbac_needs_update" ON public.needs;
DROP POLICY IF EXISTS "rbac_needs_delete_admin" ON public.needs;

CREATE POLICY "rbac_needs_select" ON public.needs FOR SELECT TO authenticated USING (public.is_active_staff());
CREATE POLICY "rbac_needs_insert" ON public.needs FOR INSERT TO authenticated WITH CHECK (public.is_active_staff());
CREATE POLICY "rbac_needs_update" ON public.needs FOR UPDATE TO authenticated USING (public.is_active_staff()) WITH CHECK (public.is_active_staff());
CREATE POLICY "rbac_needs_delete_admin" ON public.needs FOR DELETE TO authenticated USING (public.is_admin());

-- coaches
DROP POLICY IF EXISTS "Anyone can view coaches" ON public.coaches;
DROP POLICY IF EXISTS "Scouts can insert coaches" ON public.coaches;
DROP POLICY IF EXISTS "Authenticated users can insert coaches" ON public.coaches;
DROP POLICY IF EXISTS "Scouts can update coaches" ON public.coaches;
DROP POLICY IF EXISTS "Authenticated users can update coaches" ON public.coaches;
DROP POLICY IF EXISTS "Scouts can delete coaches" ON public.coaches;
DROP POLICY IF EXISTS "Authenticated users can delete coaches" ON public.coaches;
DROP POLICY IF EXISTS "rbac_coaches_select" ON public.coaches;
DROP POLICY IF EXISTS "rbac_coaches_insert" ON public.coaches;
DROP POLICY IF EXISTS "rbac_coaches_update" ON public.coaches;
DROP POLICY IF EXISTS "rbac_coaches_delete_admin" ON public.coaches;

CREATE POLICY "rbac_coaches_select" ON public.coaches FOR SELECT TO authenticated USING (public.is_active_staff());
CREATE POLICY "rbac_coaches_insert" ON public.coaches FOR INSERT TO authenticated WITH CHECK (public.is_active_staff());
CREATE POLICY "rbac_coaches_update" ON public.coaches FOR UPDATE TO authenticated USING (public.is_active_staff()) WITH CHECK (public.is_active_staff());
CREATE POLICY "rbac_coaches_delete_admin" ON public.coaches FOR DELETE TO authenticated USING (public.is_admin());

-- tactics
DROP POLICY IF EXISTS "Anyone can view tactics" ON public.tactics;
DROP POLICY IF EXISTS "Authenticated users can insert/update tactics" ON public.tactics;
DROP POLICY IF EXISTS "Anyone can insert/update/delete tactics" ON public.tactics;
DROP POLICY IF EXISTS "Anyone can insert/update tactics" ON public.tactics;
DROP POLICY IF EXISTS "rbac_tactics_select" ON public.tactics;
DROP POLICY IF EXISTS "rbac_tactics_insert" ON public.tactics;
DROP POLICY IF EXISTS "rbac_tactics_update" ON public.tactics;
DROP POLICY IF EXISTS "rbac_tactics_delete_admin" ON public.tactics;

CREATE POLICY "rbac_tactics_select" ON public.tactics FOR SELECT TO authenticated USING (public.is_active_staff());
CREATE POLICY "rbac_tactics_insert" ON public.tactics FOR INSERT TO authenticated WITH CHECK (public.is_active_staff());
CREATE POLICY "rbac_tactics_update" ON public.tactics FOR UPDATE TO authenticated USING (public.is_active_staff()) WITH CHECK (public.is_active_staff());
CREATE POLICY "rbac_tactics_delete_admin" ON public.tactics FOR DELETE TO authenticated USING (public.is_admin());

-- attendance_sessions
DROP POLICY IF EXISTS "Anyone can view attendance sessions" ON public.attendance_sessions;
DROP POLICY IF EXISTS "Anyone can manage attendance sessions" ON public.attendance_sessions;
DROP POLICY IF EXISTS "rbac_attendance_sessions_select" ON public.attendance_sessions;
DROP POLICY IF EXISTS "rbac_attendance_sessions_insert" ON public.attendance_sessions;
DROP POLICY IF EXISTS "rbac_attendance_sessions_update" ON public.attendance_sessions;
DROP POLICY IF EXISTS "rbac_attendance_sessions_delete_admin" ON public.attendance_sessions;

CREATE POLICY "rbac_attendance_sessions_select" ON public.attendance_sessions FOR SELECT TO authenticated USING (public.is_active_staff());
CREATE POLICY "rbac_attendance_sessions_insert" ON public.attendance_sessions FOR INSERT TO authenticated WITH CHECK (public.is_active_staff());
CREATE POLICY "rbac_attendance_sessions_update" ON public.attendance_sessions FOR UPDATE TO authenticated USING (public.is_active_staff()) WITH CHECK (public.is_active_staff());
CREATE POLICY "rbac_attendance_sessions_delete_admin" ON public.attendance_sessions FOR DELETE TO authenticated USING (public.is_admin());

-- match_plans
DROP POLICY IF EXISTS "Anyone can view match plans" ON public.match_plans;
DROP POLICY IF EXISTS "Anyone can manage match plans" ON public.match_plans;
DROP POLICY IF EXISTS "rbac_match_plans_select" ON public.match_plans;
DROP POLICY IF EXISTS "rbac_match_plans_insert" ON public.match_plans;
DROP POLICY IF EXISTS "rbac_match_plans_update" ON public.match_plans;
DROP POLICY IF EXISTS "rbac_match_plans_delete_admin" ON public.match_plans;

CREATE POLICY "rbac_match_plans_select" ON public.match_plans FOR SELECT TO authenticated USING (public.is_active_staff());
CREATE POLICY "rbac_match_plans_insert" ON public.match_plans FOR INSERT TO authenticated WITH CHECK (public.is_active_staff());
CREATE POLICY "rbac_match_plans_update" ON public.match_plans FOR UPDATE TO authenticated USING (public.is_active_staff()) WITH CHECK (public.is_active_staff());
CREATE POLICY "rbac_match_plans_delete_admin" ON public.match_plans FOR DELETE TO authenticated USING (public.is_admin());

-- team_matches
DROP POLICY IF EXISTS "Anyone can view team matches" ON public.team_matches;
DROP POLICY IF EXISTS "Anyone can manage team matches" ON public.team_matches;
DROP POLICY IF EXISTS "rbac_team_matches_select" ON public.team_matches;
DROP POLICY IF EXISTS "rbac_team_matches_insert" ON public.team_matches;
DROP POLICY IF EXISTS "rbac_team_matches_update" ON public.team_matches;
DROP POLICY IF EXISTS "rbac_team_matches_delete_admin" ON public.team_matches;

CREATE POLICY "rbac_team_matches_select" ON public.team_matches FOR SELECT TO authenticated USING (public.is_active_staff());
CREATE POLICY "rbac_team_matches_insert" ON public.team_matches FOR INSERT TO authenticated WITH CHECK (public.is_active_staff());
CREATE POLICY "rbac_team_matches_update" ON public.team_matches FOR UPDATE TO authenticated USING (public.is_active_staff()) WITH CHECK (public.is_active_staff());
CREATE POLICY "rbac_team_matches_delete_admin" ON public.team_matches FOR DELETE TO authenticated USING (public.is_admin());

-- tags
DROP POLICY IF EXISTS "Everyone can see tags" ON public.tags;
DROP POLICY IF EXISTS "rbac_tags_select" ON public.tags;
DROP POLICY IF EXISTS "rbac_tags_insert" ON public.tags;
DROP POLICY IF EXISTS "rbac_tags_update" ON public.tags;
DROP POLICY IF EXISTS "rbac_tags_delete_admin" ON public.tags;

CREATE POLICY "rbac_tags_select" ON public.tags FOR SELECT TO authenticated USING (public.is_active_staff());
CREATE POLICY "rbac_tags_insert" ON public.tags FOR INSERT TO authenticated WITH CHECK (public.is_active_staff());
CREATE POLICY "rbac_tags_update" ON public.tags FOR UPDATE TO authenticated USING (public.is_active_staff()) WITH CHECK (public.is_active_staff());
CREATE POLICY "rbac_tags_delete_admin" ON public.tags FOR DELETE TO authenticated USING (public.is_admin());

-- player_tags
DROP POLICY IF EXISTS "Everyone can see player tags" ON public.player_tags;
DROP POLICY IF EXISTS "rbac_player_tags_select" ON public.player_tags;
DROP POLICY IF EXISTS "rbac_player_tags_insert" ON public.player_tags;
DROP POLICY IF EXISTS "rbac_player_tags_update" ON public.player_tags;
DROP POLICY IF EXISTS "rbac_player_tags_delete_admin" ON public.player_tags;

CREATE POLICY "rbac_player_tags_select" ON public.player_tags FOR SELECT TO authenticated USING (public.is_active_staff());
CREATE POLICY "rbac_player_tags_insert" ON public.player_tags FOR INSERT TO authenticated WITH CHECK (public.is_active_staff());
CREATE POLICY "rbac_player_tags_update" ON public.player_tags FOR UPDATE TO authenticated USING (public.is_active_staff()) WITH CHECK (public.is_active_staff());
CREATE POLICY "rbac_player_tags_delete_admin" ON public.player_tags FOR DELETE TO authenticated USING (public.is_admin());
