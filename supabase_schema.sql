-- ==========================================================
-- SCRIPT DE MIGRACIÓN COMPLETO PARA U.D. LA POVEDA SCOUTING
-- ==========================================================
-- Ejecuta este script todo junto en el editor de SQL (SQL Editor) 
-- de tu consola de Supabase.

-- Habilitar extensión UUID
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- 1. CREAR TABLA DE USUARIOS (PERFILES)
-- Esta tabla almacena los perfiles adicionales asignados a las cuentas autorizadas
CREATE TABLE IF NOT EXISTS public.users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    nombre TEXT NOT NULL,
    email TEXT UNIQUE NOT NULL,
    role TEXT NOT NULL DEFAULT 'SCOUT_EDITOR' CHECK (role IN ('admin', 'scout', 'ADMIN', 'SCOUT_EDITOR')),
    firebase_uid TEXT,
    active BOOLEAN NOT NULL DEFAULT true,
    allowed_modules JSONB NOT NULL DEFAULT '[]'::jsonb,
    invited_by TEXT,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_firebase_uid_unique
  ON public.users (firebase_uid)
  WHERE firebase_uid IS NOT NULL AND btrim(firebase_uid) <> '';

-- 2. CREAR TABLA DE JUGADORES (PLAYERS)
CREATE TABLE IF NOT EXISTS public.players (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    nombre TEXT NOT NULL,
    apellidos TEXT NOT NULL,
    telefono TEXT,
    email TEXT,
    contacto_tipo TEXT,
    equipo_actual TEXT,
    equipo_asignado TEXT,
    dorsal TEXT,
    posicion TEXT NOT NULL,
    lateralidad TEXT,
    anio_nacimiento INTEGER,
    foto_url TEXT,
    observaciones TEXT,
    motivos_rechazo TEXT,
    fecha_seguimiento DATE,
    potencial INTEGER DEFAULT 1 CHECK (potencial >= 1 AND potencial <= 5),
    estado TEXT NOT NULL DEFAULT 'Observado',
    observador TEXT,
    created_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);

-- 3. CREAR TABLA DE OBSERVADORES (OBSERVERS)
CREATE TABLE IF NOT EXISTS public.observers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    nombre TEXT NOT NULL UNIQUE,
    foto_url TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);

-- 4. CREAR TABLA DE NECESIDADES (NEEDS)
CREATE TABLE IF NOT EXISTS public.needs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    equipo TEXT NOT NULL,
    posicion TEXT NOT NULL,
    solicitante TEXT NOT NULL,
    observaciones TEXT,
    created_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);

-- 5. CREAR TABLA DE ENTRENADORES (COACHES)
CREATE TABLE IF NOT EXISTS public.coaches (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    nombre TEXT NOT NULL,
    club TEXT NOT NULL,
    equipo TEXT NOT NULL,
    categoria TEXT NOT NULL,
    edad INTEGER,
    email TEXT,
    telefono TEXT,
    observaciones TEXT,
    equipo_asignado TEXT,
    created_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);

-- 6. CREAR TABLA DE ATRIBUTOS PARA VALORACIÓN DE JUGADORES
CREATE TABLE IF NOT EXISTS public.player_attributes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    player_id UUID REFERENCES public.players(id) ON DELETE CASCADE,
    atributo TEXT NOT NULL,
    valor INTEGER DEFAULT 0 CHECK (valor >= 0 AND valor <= 5),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL,
    UNIQUE(player_id, atributo)
);

-- 7. CREAR TABLA DE TÁCTICAS (CAMPOGRAMA)
CREATE TABLE IF NOT EXISTS public.tactics (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    season TEXT NOT NULL,
    team TEXT NOT NULL,
    roster JSONB NOT NULL DEFAULT '[]'::jsonb,
    lineup JSONB NOT NULL DEFAULT '{}'::jsonb,
    formation TEXT NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL,
    updated_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
    UNIQUE(season, team)
);

-- 8. CREAR TABLA DE ASISTENCIA (ATTENDANCE SESSIONS)
CREATE TABLE IF NOT EXISTS public.attendance_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    team TEXT NOT NULL,
    fecha DATE NOT NULL,
    tipo TEXT NOT NULL,
    descripcion TEXT,
    records JSONB NOT NULL DEFAULT '[]'::jsonb,
    tareas JSONB NOT NULL DEFAULT '[]'::jsonb,
    archivos JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);

-- 9. CREAR TABLA DE PLANES DE PARTIDO (MATCH PLANS)
CREATE TABLE IF NOT EXISTS public.match_plans (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    team TEXT NOT NULL,
    rival_name TEXT NOT NULL,
    fecha_partido DATE NOT NULL,
    sistema TEXT NOT NULL,
    sistema_rival TEXT NOT NULL,
    convocatoria JSONB NOT NULL DEFAULT '[]'::jsonb,
    objetivos_tacticos TEXT,
    alineacion_propuesta TEXT,
    puntos_fuertes_rival TEXT,
    balon_parado TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);

-- 10. CREAR TABLA DE PARTIDOS (TEAM MATCHES)
CREATE TABLE IF NOT EXISTS public.team_matches (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    team TEXT NOT NULL,
    rival TEXT NOT NULL,
    fecha DATE NOT NULL,
    hora TEXT NOT NULL,
    tipo TEXT NOT NULL,
    competicion TEXT NOT NULL,
    estado TEXT NOT NULL,
    goles_favor INTEGER,
    goles_contra INTEGER,
    acta TEXT,
    estadisticas JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);

-- ==========================================================
-- CONFIGURACIÓN DE SEGURIDAD (ROW LEVEL SECURITY - RBAC)
-- ==========================================================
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

REVOKE DELETE ON ALL TABLES IN SCHEMA public FROM anon;

CREATE OR REPLACE FUNCTION public.current_auth_subject()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT nullif(btrim(coalesce(auth.jwt() ->> 'sub', '')), '');
$$;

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

DROP POLICY IF EXISTS "rbac_users_select" ON public.users;
CREATE POLICY "rbac_users_select" ON public.users FOR SELECT TO authenticated USING (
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
DROP POLICY IF EXISTS "rbac_users_insert_admin" ON public.users;
CREATE POLICY "rbac_users_insert_admin" ON public.users FOR INSERT TO authenticated WITH CHECK (public.is_admin());
DROP POLICY IF EXISTS "rbac_users_update_admin" ON public.users;
CREATE POLICY "rbac_users_update_admin" ON public.users FOR UPDATE TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());
DROP POLICY IF EXISTS "rbac_users_delete_admin" ON public.users;
CREATE POLICY "rbac_users_delete_admin" ON public.users FOR DELETE TO authenticated USING (public.is_admin() AND lower(email) <> 'angel.saguar@telefonica.net');

DROP POLICY IF EXISTS "rbac_players_select" ON public.players;
CREATE POLICY "rbac_players_select" ON public.players FOR SELECT TO authenticated USING (public.is_active_staff());
DROP POLICY IF EXISTS "rbac_players_insert" ON public.players;
CREATE POLICY "rbac_players_insert" ON public.players FOR INSERT TO authenticated WITH CHECK (public.is_active_staff());
DROP POLICY IF EXISTS "rbac_players_update" ON public.players;
CREATE POLICY "rbac_players_update" ON public.players FOR UPDATE TO authenticated USING (public.is_active_staff()) WITH CHECK (public.is_active_staff());
DROP POLICY IF EXISTS "rbac_players_delete_admin" ON public.players;
CREATE POLICY "rbac_players_delete_admin" ON public.players FOR DELETE TO authenticated USING (public.is_admin());

DROP POLICY IF EXISTS "rbac_player_attributes_select" ON public.player_attributes;
CREATE POLICY "rbac_player_attributes_select" ON public.player_attributes FOR SELECT TO authenticated USING (public.is_active_staff());
DROP POLICY IF EXISTS "rbac_player_attributes_insert" ON public.player_attributes;
CREATE POLICY "rbac_player_attributes_insert" ON public.player_attributes FOR INSERT TO authenticated WITH CHECK (public.is_active_staff());
DROP POLICY IF EXISTS "rbac_player_attributes_update" ON public.player_attributes;
CREATE POLICY "rbac_player_attributes_update" ON public.player_attributes FOR UPDATE TO authenticated USING (public.is_active_staff()) WITH CHECK (public.is_active_staff());
DROP POLICY IF EXISTS "rbac_player_attributes_delete_admin" ON public.player_attributes;
CREATE POLICY "rbac_player_attributes_delete_admin" ON public.player_attributes FOR DELETE TO authenticated USING (public.is_admin());

DROP POLICY IF EXISTS "rbac_observers_select" ON public.observers;
CREATE POLICY "rbac_observers_select" ON public.observers FOR SELECT TO authenticated USING (public.is_active_staff());
DROP POLICY IF EXISTS "rbac_observers_insert" ON public.observers;
CREATE POLICY "rbac_observers_insert" ON public.observers FOR INSERT TO authenticated WITH CHECK (public.is_active_staff());
DROP POLICY IF EXISTS "rbac_observers_update" ON public.observers;
CREATE POLICY "rbac_observers_update" ON public.observers FOR UPDATE TO authenticated USING (public.is_active_staff()) WITH CHECK (public.is_active_staff());
DROP POLICY IF EXISTS "rbac_observers_delete_admin" ON public.observers;
CREATE POLICY "rbac_observers_delete_admin" ON public.observers FOR DELETE TO authenticated USING (public.is_admin());

DROP POLICY IF EXISTS "rbac_needs_select" ON public.needs;
CREATE POLICY "rbac_needs_select" ON public.needs FOR SELECT TO authenticated USING (public.is_active_staff());
DROP POLICY IF EXISTS "rbac_needs_insert" ON public.needs;
CREATE POLICY "rbac_needs_insert" ON public.needs FOR INSERT TO authenticated WITH CHECK (public.is_active_staff());
DROP POLICY IF EXISTS "rbac_needs_update" ON public.needs;
CREATE POLICY "rbac_needs_update" ON public.needs FOR UPDATE TO authenticated USING (public.is_active_staff()) WITH CHECK (public.is_active_staff());
DROP POLICY IF EXISTS "rbac_needs_delete_admin" ON public.needs;
CREATE POLICY "rbac_needs_delete_admin" ON public.needs FOR DELETE TO authenticated USING (public.is_admin());

DROP POLICY IF EXISTS "rbac_coaches_select" ON public.coaches;
CREATE POLICY "rbac_coaches_select" ON public.coaches FOR SELECT TO authenticated USING (public.is_active_staff());
DROP POLICY IF EXISTS "rbac_coaches_insert" ON public.coaches;
CREATE POLICY "rbac_coaches_insert" ON public.coaches FOR INSERT TO authenticated WITH CHECK (public.is_active_staff());
DROP POLICY IF EXISTS "rbac_coaches_update" ON public.coaches;
CREATE POLICY "rbac_coaches_update" ON public.coaches FOR UPDATE TO authenticated USING (public.is_active_staff()) WITH CHECK (public.is_active_staff());
DROP POLICY IF EXISTS "rbac_coaches_delete_admin" ON public.coaches;
CREATE POLICY "rbac_coaches_delete_admin" ON public.coaches FOR DELETE TO authenticated USING (public.is_admin());

DROP POLICY IF EXISTS "rbac_tactics_select" ON public.tactics;
CREATE POLICY "rbac_tactics_select" ON public.tactics FOR SELECT TO authenticated USING (public.is_active_staff());
DROP POLICY IF EXISTS "rbac_tactics_insert" ON public.tactics;
CREATE POLICY "rbac_tactics_insert" ON public.tactics FOR INSERT TO authenticated WITH CHECK (public.is_active_staff());
DROP POLICY IF EXISTS "rbac_tactics_update" ON public.tactics;
CREATE POLICY "rbac_tactics_update" ON public.tactics FOR UPDATE TO authenticated USING (public.is_active_staff()) WITH CHECK (public.is_active_staff());
DROP POLICY IF EXISTS "rbac_tactics_delete_admin" ON public.tactics;
CREATE POLICY "rbac_tactics_delete_admin" ON public.tactics FOR DELETE TO authenticated USING (public.is_admin());

DROP POLICY IF EXISTS "rbac_attendance_sessions_select" ON public.attendance_sessions;
CREATE POLICY "rbac_attendance_sessions_select" ON public.attendance_sessions FOR SELECT TO authenticated USING (public.is_active_staff());
DROP POLICY IF EXISTS "rbac_attendance_sessions_insert" ON public.attendance_sessions;
CREATE POLICY "rbac_attendance_sessions_insert" ON public.attendance_sessions FOR INSERT TO authenticated WITH CHECK (public.is_active_staff());
DROP POLICY IF EXISTS "rbac_attendance_sessions_update" ON public.attendance_sessions;
CREATE POLICY "rbac_attendance_sessions_update" ON public.attendance_sessions FOR UPDATE TO authenticated USING (public.is_active_staff()) WITH CHECK (public.is_active_staff());
DROP POLICY IF EXISTS "rbac_attendance_sessions_delete_admin" ON public.attendance_sessions;
CREATE POLICY "rbac_attendance_sessions_delete_admin" ON public.attendance_sessions FOR DELETE TO authenticated USING (public.is_admin());

DROP POLICY IF EXISTS "rbac_match_plans_select" ON public.match_plans;
CREATE POLICY "rbac_match_plans_select" ON public.match_plans FOR SELECT TO authenticated USING (public.is_active_staff());
DROP POLICY IF EXISTS "rbac_match_plans_insert" ON public.match_plans;
CREATE POLICY "rbac_match_plans_insert" ON public.match_plans FOR INSERT TO authenticated WITH CHECK (public.is_active_staff());
DROP POLICY IF EXISTS "rbac_match_plans_update" ON public.match_plans;
CREATE POLICY "rbac_match_plans_update" ON public.match_plans FOR UPDATE TO authenticated USING (public.is_active_staff()) WITH CHECK (public.is_active_staff());
DROP POLICY IF EXISTS "rbac_match_plans_delete_admin" ON public.match_plans;
CREATE POLICY "rbac_match_plans_delete_admin" ON public.match_plans FOR DELETE TO authenticated USING (public.is_admin());

DROP POLICY IF EXISTS "rbac_team_matches_select" ON public.team_matches;
CREATE POLICY "rbac_team_matches_select" ON public.team_matches FOR SELECT TO authenticated USING (public.is_active_staff());
DROP POLICY IF EXISTS "rbac_team_matches_insert" ON public.team_matches;
CREATE POLICY "rbac_team_matches_insert" ON public.team_matches FOR INSERT TO authenticated WITH CHECK (public.is_active_staff());
DROP POLICY IF EXISTS "rbac_team_matches_update" ON public.team_matches;
CREATE POLICY "rbac_team_matches_update" ON public.team_matches FOR UPDATE TO authenticated USING (public.is_active_staff()) WITH CHECK (public.is_active_staff());
DROP POLICY IF EXISTS "rbac_team_matches_delete_admin" ON public.team_matches;
CREATE POLICY "rbac_team_matches_delete_admin" ON public.team_matches FOR DELETE TO authenticated USING (public.is_admin());


