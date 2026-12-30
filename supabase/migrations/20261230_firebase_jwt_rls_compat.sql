-- ============================================================================
-- MIGRACIÓN DE COMPATIBILIDAD JWT FIREBASE / SAFE UUID — CAPTACIÓN Y SCOUTING
-- Fecha: 2026-12-30
-- Objetivo:
--   1. Evitar el error PostgreSQL 22P02 ("invalid input syntax for type uuid")
--      cuando Supabase Third-Party Auth evalúa un JWT de Firebase Authentication
--      cuyo claim "sub" es un Firebase UID alfanumérico (~28 chars, no UUID).
--   2. Reemplazar todas las llamadas directas a auth.uid() en funciones y
--      políticas RBAC por public.safe_auth_uuid() + public.current_auth_subject().
--   3. Endurecer la vinculación email <-> firebase_uid para impedir suplantación.
-- ============================================================================

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_firebase_uid_unique
  ON public.users (firebase_uid)
  WHERE firebase_uid IS NOT NULL AND btrim(firebase_uid) <> '';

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

DROP POLICY IF EXISTS "rbac_users_select" ON public.users;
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

REVOKE ALL ON FUNCTION public.current_auth_subject() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.safe_auth_uuid() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.current_auth_email() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.current_email_verified() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_active_staff() FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.current_auth_subject() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.safe_auth_uuid() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.current_auth_email() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.current_email_verified() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_active_staff() TO authenticated, service_role;
