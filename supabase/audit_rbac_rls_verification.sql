-- ============================================================================
-- AUDITORÍA DE SEGURIDAD RBAC + RLS (ESTRICTAMENTE SOLO LECTURA)
-- Archivo: supabase/audit_rbac_rls_verification.sql
--
-- PROPÓSITO:
--   Verificar de forma fiable el estado de seguridad RBAC + RLS tras ejecutar:
--     supabase/migrations/20261230_consolidated_rbac_rls_hardening.sql
--
-- NOTA:
--   - Todas las consultas son exclusivamente de solo lectura (SELECT).
--   - No modifica tablas, políticas, privilegios, funciones, triggers ni datos.
--   - Si deseas comparar recuentos de la Sección 7 sin pérdida de datos,
--     ejecuta previamente una captura de recuentos ANTES de aplicar la migración.
-- ============================================================================


-- ============================================================================
-- 1. RLS — ESTADO INDIVIDUAL DE LAS 12 TABLAS PROTEGIDAS
-- Esperado:
--   - table_exists = true y rls_enabled = true en las 12 tablas.
--   - force_rls se muestra solo a título informativo (no es obligatorio para
--     roles de aplicación anon/authenticated, que no son propietarios de tabla).
-- ============================================================================
WITH protected_tables(table_name) AS (
  VALUES
    ('users'),
    ('players'),
    ('player_attributes'),
    ('observers'),
    ('needs'),
    ('coaches'),
    ('tactics'),
    ('attendance_sessions'),
    ('match_plans'),
    ('team_matches'),
    ('tags'),
    ('player_tags')
)
SELECT
  pt.table_name,
  (c.oid IS NOT NULL) AS table_exists,
  coalesce(c.relrowsecurity, false) AS rls_enabled,
  coalesce(c.relforcerowsecurity, false) AS force_rls_info,
  CASE
    WHEN c.oid IS NULL THEN 'REVISION_REQUERIDA: tabla inexistente en schema public'
    WHEN c.relrowsecurity IS TRUE THEN 'OK'
    ELSE 'REVISION_REQUERIDA: RLS deshabilitado'
  END AS estado
FROM protected_tables pt
LEFT JOIN pg_catalog.pg_namespace n
  ON n.nspname = 'public'
LEFT JOIN pg_catalog.pg_class c
  ON c.relnamespace = n.oid
 AND c.relname = pt.table_name
 AND c.relkind IN ('r', 'p')
ORDER BY pt.table_name;


-- ============================================================================
-- 2A. POLÍTICAS RLS — CUMPLIMIENTO EXACTO EN LAS 12 TABLAS PROTEGIDAS
-- Esperado por tabla:
--   - total_policies = 4 (SELECT=1, INSERT=1, UPDATE=1, DELETE=1, ALL=0)
--   - Todos los nombres empiezan por rbac_
--   - Todas asignadas exclusivamente al rol authenticated
--   - DELETE protegido por is_admin()
-- ============================================================================
WITH protected_tables(table_name) AS (
  VALUES
    ('users'),
    ('players'),
    ('player_attributes'),
    ('observers'),
    ('needs'),
    ('coaches'),
    ('tactics'),
    ('attendance_sessions'),
    ('match_plans'),
    ('team_matches'),
    ('tags'),
    ('player_tags')
),
policy_stats AS (
  SELECT
    pt.table_name,
    COUNT(p.policyname) AS total_policies,
    COUNT(*) FILTER (WHERE p.cmd = 'SELECT') AS select_count,
    COUNT(*) FILTER (WHERE p.cmd = 'INSERT') AS insert_count,
    COUNT(*) FILTER (WHERE p.cmd = 'UPDATE') AS update_count,
    COUNT(*) FILTER (WHERE p.cmd = 'DELETE') AS delete_count,
    COUNT(*) FILTER (WHERE p.cmd = 'ALL') AS all_cmd_count,
    COUNT(*) FILTER (WHERE p.policyname LIKE 'rbac\_%' ESCAPE '\') AS rbac_named_count,
    COUNT(*) FILTER (WHERE p.roles = ARRAY['authenticated']::name[]) AS authenticated_only_count,
    COUNT(*) FILTER (
      WHERE p.cmd = 'DELETE'
        AND coalesce(p.qual, '') ~* '\mis_admin\s*\('
    ) AS delete_admin_guarded_count,
    COUNT(*) FILTER (
      WHERE pt.table_name = 'users'
        AND (
          (p.cmd = 'INSERT' AND coalesce(p.with_check, '') ~* '\mis_admin\s*\(')
          OR (
            p.cmd = 'UPDATE'
            AND coalesce(p.qual, '') ~* '\mis_admin\s*\('
            AND coalesce(p.with_check, '') ~* '\mis_admin\s*\('
          )
          OR (p.cmd = 'DELETE' AND coalesce(p.qual, '') ~* '\mis_admin\s*\(')
        )
    ) AS users_write_admin_guarded_count,
    array_agg(
      p.policyname || ' [' || p.cmd || ' -> ' || array_to_string(p.roles, ',') || ']'
      ORDER BY p.cmd, p.policyname
    ) FILTER (WHERE p.policyname IS NOT NULL) AS policies_detail
  FROM protected_tables pt
  LEFT JOIN pg_catalog.pg_policies p
    ON p.schemaname = 'public'
   AND p.tablename = pt.table_name
  GROUP BY pt.table_name
)
SELECT
  table_name,
  total_policies,
  select_count,
  insert_count,
  update_count,
  delete_count,
  all_cmd_count,
  rbac_named_count,
  authenticated_only_count,
  (delete_count = 1 AND delete_admin_guarded_count = 1) AS delete_requires_admin,
  policies_detail,
  CASE
    WHEN total_policies = 4
     AND select_count = 1
     AND insert_count = 1
     AND update_count = 1
     AND delete_count = 1
     AND all_cmd_count = 0
     AND rbac_named_count = 4
     AND authenticated_only_count = 4
     AND delete_admin_guarded_count = 1
     AND (table_name <> 'users' OR users_write_admin_guarded_count = 3)
    THEN 'OK'
    ELSE 'REVISION_REQUERIDA'
  END AS estado
FROM policy_stats
ORDER BY table_name;


-- ============================================================================
-- 2B. POLÍTICAS RLS — DETECTOR DE ANOMALÍAS EN LAS 12 TABLAS PROTEGIDAS
-- (No mezcla otras tablas ajenas del esquema public)
-- Esperado: 0 filas.
-- ============================================================================
WITH protected_tables(table_name) AS (
  VALUES
    ('users'),
    ('players'),
    ('player_attributes'),
    ('observers'),
    ('needs'),
    ('coaches'),
    ('tactics'),
    ('attendance_sessions'),
    ('match_plans'),
    ('team_matches'),
    ('tags'),
    ('player_tags')
)
SELECT
  p.tablename,
  p.policyname,
  p.permissive,
  p.cmd,
  p.roles,
  p.qual,
  p.with_check,
  CASE
    WHEN p.policyname NOT LIKE 'rbac\_%' ESCAPE '\' THEN 'Nombre fuera de convencion rbac_*'
    WHEN p.cmd = 'ALL' THEN 'Politica FOR ALL no permitida'
    WHEN 'anon' = ANY(p.roles) OR 'public' = ANY(p.roles) THEN 'Rol anon/public expuesto'
    WHEN p.roles <> ARRAY['authenticated']::name[] THEN 'Roles distintos de {authenticated}'
    WHEN lower(btrim(coalesce(p.qual, ''))) IN ('true', '(true)', '1=1', '(1=1)')
      OR lower(btrim(coalesce(p.with_check, ''))) IN ('true', '(true)', '1=1', '(1=1)')
      THEN 'Expresion permisiva trivial (true)'
    WHEN p.cmd = 'DELETE' AND coalesce(p.qual, '') !~* '\mis_admin\s*\('
      THEN 'DELETE sin exigencia is_admin()'
    WHEN p.tablename = 'users'
     AND (
       (p.cmd = 'INSERT' AND coalesce(p.with_check, '') !~* '\mis_admin\s*\(')
       OR (
         p.cmd = 'UPDATE'
         AND (
           coalesce(p.qual, '') !~* '\mis_admin\s*\('
           OR coalesce(p.with_check, '') !~* '\mis_admin\s*\('
         )
       )
       OR (p.cmd = 'DELETE' AND coalesce(p.qual, '') !~* '\mis_admin\s*\(')
     )
      THEN 'Escritura/borrado en users sin is_admin() en la clausula requerida'
    ELSE 'Anomalia detectada'
  END AS motivo
FROM pg_catalog.pg_policies p
JOIN protected_tables pt
  ON p.schemaname = 'public'
 AND p.tablename = pt.table_name
WHERE p.policyname NOT LIKE 'rbac\_%' ESCAPE '\'
   OR p.cmd = 'ALL'
   OR 'anon' = ANY(p.roles)
   OR 'public' = ANY(p.roles)
   OR p.roles <> ARRAY['authenticated']::name[]
   OR lower(btrim(coalesce(p.qual, ''))) IN ('true', '(true)', '1=1', '(1=1)')
   OR lower(btrim(coalesce(p.with_check, ''))) IN ('true', '(true)', '1=1', '(1=1)')
   OR (p.cmd = 'DELETE' AND coalesce(p.qual, '') !~* '\mis_admin\s*\(')
   OR (
     p.tablename = 'users'
     AND (
       (p.cmd = 'INSERT' AND coalesce(p.with_check, '') !~* '\mis_admin\s*\(')
       OR (
         p.cmd = 'UPDATE'
         AND (
           coalesce(p.qual, '') !~* '\mis_admin\s*\('
           OR coalesce(p.with_check, '') !~* '\mis_admin\s*\('
         )
       )
       OR (p.cmd = 'DELETE' AND coalesce(p.qual, '') !~* '\mis_admin\s*\(')
     )
   )
ORDER BY p.tablename, p.policyname;


-- ============================================================================
-- 2C. INFORMATIVO SEPARADO — OTRAS TABLAS EN public (SI EXISTEN)
-- Solo visibilidad: sus políticas NO se contabilizan como residuos de las 12 tablas.
-- ============================================================================
WITH protected_tables(table_name) AS (
  VALUES
    ('users'),
    ('players'),
    ('player_attributes'),
    ('observers'),
    ('needs'),
    ('coaches'),
    ('tactics'),
    ('attendance_sessions'),
    ('match_plans'),
    ('team_matches'),
    ('tags'),
    ('player_tags')
)
SELECT
  c.relname AS other_public_table,
  c.relrowsecurity AS rls_enabled,
  COUNT(p.policyname) AS policy_count
FROM pg_catalog.pg_class c
JOIN pg_catalog.pg_namespace n
  ON n.oid = c.relnamespace
LEFT JOIN protected_tables pt
  ON pt.table_name = c.relname
LEFT JOIN pg_catalog.pg_policies p
  ON p.schemaname = 'public'
 AND p.tablename = c.relname
WHERE n.nspname = 'public'
  AND c.relkind IN ('r', 'p')
  AND pt.table_name IS NULL
GROUP BY c.relname, c.relrowsecurity
ORDER BY c.relname;


-- ============================================================================
-- 3A. PRIVILEGIOS EFECTIVOS Y ACL DE pg_class (anon Y PUBLIC) EN LAS 12 TABLAS
-- Audita:
--   - has_table_privilege('anon', ...) para SELECT, INSERT, UPDATE, DELETE, TRUNCATE
--   - aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) para PUBLIC (grantee=0) y anon
-- Esperado: todos en FALSE y listas vacías ('{}').
-- ============================================================================
WITH protected_tables(table_name) AS (
  VALUES
    ('users'),
    ('players'),
    ('player_attributes'),
    ('observers'),
    ('needs'),
    ('coaches'),
    ('tactics'),
    ('attendance_sessions'),
    ('match_plans'),
    ('team_matches'),
    ('tags'),
    ('player_tags')
),
acl_entries AS (
  SELECT
    c.oid AS table_oid,
    acl.grantee,
    r.rolname AS grantee_name,
    acl.privilege_type
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n
    ON n.oid = c.relnamespace
  JOIN protected_tables pt
    ON pt.table_name = c.relname
  CROSS JOIN LATERAL pg_catalog.aclexplode(
    coalesce(c.relacl, pg_catalog.acldefault('r', c.relowner))
  ) AS acl
  LEFT JOIN pg_catalog.pg_roles r
    ON r.oid = acl.grantee
  WHERE n.nspname = 'public'
    AND c.relkind IN ('r', 'p')
    AND (acl.grantee = 0::oid OR r.rolname = 'anon')
)
SELECT
  pt.table_name,
  (c.relacl IS NULL) AS uses_default_owner_only_acl,
  CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon')
    THEN pg_catalog.has_table_privilege('anon', c.oid, 'SELECT') ELSE NULL END AS anon_eff_select,
  CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon')
    THEN pg_catalog.has_table_privilege('anon', c.oid, 'INSERT') ELSE NULL END AS anon_eff_insert,
  CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon')
    THEN pg_catalog.has_table_privilege('anon', c.oid, 'UPDATE') ELSE NULL END AS anon_eff_update,
  CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon')
    THEN pg_catalog.has_table_privilege('anon', c.oid, 'DELETE') ELSE NULL END AS anon_eff_delete,
  CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon')
    THEN pg_catalog.has_table_privilege('anon', c.oid, 'TRUNCATE') ELSE NULL END AS anon_eff_truncate,
  coalesce(
    array_agg(DISTINCT ae.privilege_type ORDER BY ae.privilege_type)
      FILTER (WHERE ae.grantee = 0::oid),
    ARRAY[]::text[]
  ) AS public_acl_grants,
  coalesce(
    array_agg(DISTINCT ae.privilege_type ORDER BY ae.privilege_type)
      FILTER (WHERE ae.grantee_name = 'anon'),
    ARRAY[]::text[]
  ) AS anon_direct_acl_grants,
  CASE
    WHEN c.oid IS NULL THEN 'REVISION_REQUERIDA: tabla ausente'
    WHEN coalesce(array_length(
      array_agg(ae.privilege_type) FILTER (WHERE ae.grantee = 0::oid OR ae.grantee_name = 'anon'), 1
    ), 0) = 0
    AND NOT coalesce(
      CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon') THEN
        pg_catalog.has_table_privilege('anon', c.oid, 'SELECT')
        OR pg_catalog.has_table_privilege('anon', c.oid, 'INSERT')
        OR pg_catalog.has_table_privilege('anon', c.oid, 'UPDATE')
        OR pg_catalog.has_table_privilege('anon', c.oid, 'DELETE')
        OR pg_catalog.has_table_privilege('anon', c.oid, 'TRUNCATE')
      ELSE false END,
      false
    )
    THEN 'OK'
    ELSE 'REVISION_REQUERIDA: privilegios residuales para anon/PUBLIC'
  END AS estado
FROM protected_tables pt
LEFT JOIN pg_catalog.pg_namespace n
  ON n.nspname = 'public'
LEFT JOIN pg_catalog.pg_class c
  ON c.relnamespace = n.oid
 AND c.relname = pt.table_name
 AND c.relkind IN ('r', 'p')
LEFT JOIN acl_entries ae
  ON ae.table_oid = c.oid
GROUP BY pt.table_name, c.oid, c.relacl
ORDER BY pt.table_name;


-- ============================================================================
-- 3B. PRIVILEGIOS — DETALLE ACL + information_schema PARA anon Y PUBLIC
-- Esperado: 0 filas.
-- ============================================================================
WITH protected_tables(table_name) AS (
  VALUES
    ('users'),
    ('players'),
    ('player_attributes'),
    ('observers'),
    ('needs'),
    ('coaches'),
    ('tactics'),
    ('attendance_sessions'),
    ('match_plans'),
    ('team_matches'),
    ('tags'),
    ('player_tags')
)
SELECT
  'pg_class_aclexplode' AS source,
  c.relname AS table_name,
  CASE WHEN acl.grantee = 0::oid THEN 'PUBLIC' ELSE r.rolname END AS grantee,
  acl.privilege_type,
  acl.is_grantable
FROM pg_catalog.pg_class c
JOIN pg_catalog.pg_namespace n
  ON n.oid = c.relnamespace
JOIN protected_tables pt
  ON pt.table_name = c.relname
CROSS JOIN LATERAL pg_catalog.aclexplode(
  coalesce(c.relacl, pg_catalog.acldefault('r', c.relowner))
) AS acl
LEFT JOIN pg_catalog.pg_roles r
  ON r.oid = acl.grantee
WHERE n.nspname = 'public'
  AND c.relkind IN ('r', 'p')
  AND (acl.grantee = 0::oid OR r.rolname = 'anon')

UNION ALL

SELECT
  'information_schema.role_table_grants' AS source,
  g.table_name::text AS table_name,
  g.grantee::text AS grantee,
  g.privilege_type::text AS privilege_type,
  (g.is_grantable = 'YES') AS is_grantable
FROM information_schema.role_table_grants g
JOIN protected_tables pt
  ON pt.table_name = g.table_name
WHERE g.table_schema = 'public'
  AND g.grantee IN ('anon', 'PUBLIC')
ORDER BY table_name, grantee, privilege_type, source;


-- ============================================================================
-- 4. FUNCIONES — SECURITY DEFINER, search_path Y PRIVILEGIOS EXECUTE
-- Distingue explícitamente entre:
--   - HELPER_RLS (requiere EXECUTE para authenticated y service_role; prohibido PUBLIC/anon)
--   - TRIGGER_FN (prohibido PUBLIC/anon/authenticated; NO exige EXECUTE directo a service_role)
-- ============================================================================
WITH expected_functions(function_name, function_kind) AS (
  VALUES
    ('current_auth_subject', 'HELPER_RLS'),
    ('safe_auth_uuid', 'HELPER_RLS'),
    ('current_auth_email', 'HELPER_RLS'),
    ('current_email_verified', 'HELPER_RLS'),
    ('is_admin', 'HELPER_RLS'),
    ('is_active_staff', 'HELPER_RLS'),
    ('protect_users_privileged_columns', 'TRIGGER_FN'),
    ('handle_new_user', 'TRIGGER_FN')
),
fn_catalog AS (
  SELECT
    ef.function_name,
    ef.function_kind,
    p.oid AS fn_oid,
    pg_catalog.pg_get_function_identity_arguments(p.oid) AS args,
    pg_catalog.pg_get_function_result(p.oid) AS return_type,
    p.prosecdef AS is_security_definer,
    p.proconfig AS config_settings,
    EXISTS (
      SELECT 1
      FROM unnest(coalesce(p.proconfig, ARRAY[]::text[])) AS cfg
      WHERE cfg ~* '^search_path\s*=\s*"?public"?$'
    ) AS has_search_path_public,
    EXISTS (
      SELECT 1
      FROM pg_catalog.aclexplode(
        coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))
      ) AS acl
      WHERE acl.grantee = 0::oid
        AND acl.privilege_type = 'EXECUTE'
    ) AS public_acl_can_execute,
    CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon')
      THEN pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') ELSE NULL END AS anon_can_execute,
    CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated')
      THEN pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') ELSE NULL END AS authenticated_can_execute,
    CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'service_role')
      THEN pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') ELSE NULL END AS service_role_can_execute,
    CASE
      WHEN ef.function_name = 'current_email_verified' AND p.oid IS NOT NULL THEN
        (
          pg_catalog.pg_get_functiondef(p.oid) !~* 'WHEN\s+public\.safe_auth_uuid\(\)\s+IS\s+NOT\s+NULL\s+THEN\s+true'
          AND pg_catalog.pg_get_functiondef(p.oid) ~* 'https://securetoken\.google\.com/gen-lang-client-0091658680'
          AND pg_catalog.pg_get_functiondef(p.oid) ~* '\baud\b'
        )
      ELSE NULL
    END AS no_uuid_sub_bypass
  FROM expected_functions ef
  LEFT JOIN pg_catalog.pg_namespace n
    ON n.nspname = 'public'
  LEFT JOIN pg_catalog.pg_proc p
    ON p.pronamespace = n.oid
   AND p.proname = ef.function_name
   AND p.pronargs = 0
)
SELECT
  function_name,
  function_kind,
  (fn_oid IS NOT NULL) AS exists_in_public,
  args,
  return_type,
  is_security_definer,
  has_search_path_public,
  config_settings,
  public_acl_can_execute,
  anon_can_execute,
  authenticated_can_execute,
  service_role_can_execute,
  no_uuid_sub_bypass,
  CASE
    WHEN function_kind = 'HELPER_RLS' THEN 'authenticated + service_role (SIN PUBLIC/anon)'
    ELSE 'Solo ejecucion interna de trigger (SIN PUBLIC/anon/authenticated; service_role no obligatorio)'
  END AS expected_execute_policy,
  CASE
    WHEN fn_oid IS NULL
      THEN 'REVISION_REQUERIDA: funcion ausente'
    WHEN is_security_definer IS NOT TRUE
      THEN 'REVISION_REQUERIDA: falta SECURITY DEFINER'
    WHEN has_search_path_public IS NOT TRUE
      THEN 'REVISION_REQUERIDA: search_path no fijado en public'
    WHEN public_acl_can_execute IS TRUE OR coalesce(anon_can_execute, false) IS TRUE
      THEN 'REVISION_REQUERIDA: PUBLIC o anon conservan EXECUTE'
    WHEN function_kind = 'HELPER_RLS'
     AND (
       coalesce(authenticated_can_execute, true) IS NOT TRUE
       OR coalesce(service_role_can_execute, true) IS NOT TRUE
     )
      THEN 'REVISION_REQUERIDA: HELPER_RLS sin EXECUTE para authenticated/service_role'
    WHEN function_kind = 'HELPER_RLS'
     AND function_name = 'current_email_verified'
     AND no_uuid_sub_bypass IS NOT TRUE
      THEN 'REVISION_REQUERIDA: current_email_verified sigue aceptando sub UUID sin verificar'
    WHEN function_kind = 'TRIGGER_FN'
     AND return_type <> 'trigger'
      THEN 'REVISION_REQUERIDA: tipo de retorno distinto de trigger'
    WHEN function_kind = 'TRIGGER_FN'
     AND coalesce(authenticated_can_execute, false) IS TRUE
      THEN 'REVISION_REQUERIDA: TRIGGER_FN ejecutable directamente por authenticated'
    ELSE 'OK'
  END AS estado
FROM fn_catalog
ORDER BY
  CASE function_kind WHEN 'HELPER_RLS' THEN 0 ELSE 1 END,
  function_name;


-- ============================================================================
-- 5. TRIGGERS — auth.users / on_auth_user_created Y public.users / trg_protect_users_privileged_columns
-- ============================================================================
WITH expected_triggers(schema_name, table_name, trigger_name, expected_timing, expected_event, expected_function) AS (
  VALUES
    ('auth', 'users', 'on_auth_user_created', 'AFTER', 'INSERT', 'public.handle_new_user'),
    ('public', 'users', 'trg_protect_users_privileged_columns', 'BEFORE', 'UPDATE', 'public.protect_users_privileged_columns')
)
SELECT
  et.schema_name,
  et.table_name,
  et.trigger_name,
  (t.oid IS NOT NULL) AS trigger_exists,
  CASE t.tgenabled
    WHEN 'O' THEN 'ENABLED'
    WHEN 'D' THEN 'DISABLED'
    WHEN 'R' THEN 'REPLICA'
    WHEN 'A' THEN 'ALWAYS'
    ELSE NULL
  END AS trigger_status,
  CASE
    WHEN t.oid IS NULL THEN NULL
    WHEN (t.tgtype & 64) <> 0 THEN 'INSTEAD OF'
    WHEN (t.tgtype & 2) <> 0 THEN 'BEFORE'
    ELSE 'AFTER'
  END AS timing,
  CASE
    WHEN t.oid IS NULL THEN NULL
    ELSE trim(BOTH ', ' FROM concat_ws(', ',
      CASE WHEN (t.tgtype & 4) <> 0 THEN 'INSERT' END,
      CASE WHEN (t.tgtype & 16) <> 0 THEN 'UPDATE' END,
      CASE WHEN (t.tgtype & 8) <> 0 THEN 'DELETE' END,
      CASE WHEN (t.tgtype & 32) <> 0 THEN 'TRUNCATE' END
    ))
  END AS events,
  CASE
    WHEN t.oid IS NULL THEN NULL
    WHEN (t.tgtype & 1) <> 0 THEN 'ROW'
    ELSE 'STATEMENT'
  END AS orientation,
  CASE
    WHEN fn.oid IS NOT NULL THEN fn_ns.nspname || '.' || fn.proname
    ELSE NULL
  END AS executed_function,
  CASE
    WHEN t.oid IS NULL THEN 'REVISION_REQUERIDA: trigger no encontrado'
    WHEN t.tgenabled NOT IN ('O', 'A') THEN 'REVISION_REQUERIDA: trigger deshabilitado'
    WHEN (CASE WHEN (t.tgtype & 64) <> 0 THEN 'INSTEAD OF' WHEN (t.tgtype & 2) <> 0 THEN 'BEFORE' ELSE 'AFTER' END) <> et.expected_timing
      THEN 'REVISION_REQUERIDA: timing inesperado'
    WHEN (fn_ns.nspname || '.' || fn.proname) <> et.expected_function
      THEN 'REVISION_REQUERIDA: funcion ejecutada inesperada'
    WHEN position(et.expected_event IN concat_ws(',',
      CASE WHEN (t.tgtype & 4) <> 0 THEN 'INSERT' END,
      CASE WHEN (t.tgtype & 16) <> 0 THEN 'UPDATE' END,
      CASE WHEN (t.tgtype & 8) <> 0 THEN 'DELETE' END,
      CASE WHEN (t.tgtype & 32) <> 0 THEN 'TRUNCATE' END
    )) = 0
      THEN 'REVISION_REQUERIDA: evento esperado ausente'
    ELSE 'OK'
  END AS estado
FROM expected_triggers et
LEFT JOIN pg_catalog.pg_namespace n
  ON n.nspname = et.schema_name
LEFT JOIN pg_catalog.pg_class c
  ON c.relnamespace = n.oid
 AND c.relname = et.table_name
LEFT JOIN pg_catalog.pg_trigger t
  ON t.tgrelid = c.oid
 AND t.tgname = et.trigger_name
 AND NOT t.tgisinternal
LEFT JOIN pg_catalog.pg_proc fn
  ON fn.oid = t.tgfoid
LEFT JOIN pg_catalog.pg_namespace fn_ns
  ON fn_ns.oid = fn.pronamespace
ORDER BY et.schema_name, et.trigger_name;


-- ============================================================================
-- 6A. USUARIOS AUTORIZADOS (EXCLUSIVAMENTE LOS 3 CORREOS INDICADOS)
-- No muestra filas ni datos de ningún otro usuario.
-- Nota: en asaguar04@gmail.com o javier.futbol@gmail.com, firebase_uid_non_empty
--       será false hasta que completen su primer inicio de sesión con Google.
-- ============================================================================
WITH target_accounts(email, expected_role_group) AS (
  VALUES
    ('angel.saguar@telefonica.net', 'ADMIN'),
    ('asaguar04@gmail.com', 'SCOUT'),
    ('javier.futbol@gmail.com', 'SCOUT_EDITOR')
)
SELECT
  ta.email,
  ta.expected_role_group,
  (u.id IS NOT NULL) AS exists_in_public_users,
  u.role,
  u.active,
  (nullif(btrim(coalesce(u.firebase_uid, '')), '') IS NOT NULL) AS firebase_uid_non_empty,
  u.allowed_modules,
  CASE
    WHEN u.id IS NULL AND ta.expected_role_group = 'ADMIN'
      THEN 'REVISION_REQUERIDA: falta cuenta del Administrador Principal'
    WHEN u.id IS NULL
      THEN 'REVISION_REQUERIDA: ayudante aun no dado de alta en public.users'
    WHEN ta.expected_role_group = 'ADMIN'
     AND (u.role NOT IN ('admin', 'ADMIN') OR u.active IS NOT TRUE)
      THEN 'REVISION_REQUERIDA: Angel debe estar active=true y con rol admin/ADMIN'
    WHEN ta.expected_role_group = 'SCOUT'
     AND u.role NOT IN ('scout', 'SCOUT_EDITOR')
      THEN 'REVISION_REQUERIDA: Alejandro con rol distinto de scout/SCOUT_EDITOR'
    WHEN ta.expected_role_group = 'SCOUT_EDITOR'
     AND u.role <> 'SCOUT_EDITOR'
      THEN 'REVISION_REQUERIDA: Javier con rol distinto de SCOUT_EDITOR'
    WHEN ta.expected_role_group IN ('SCOUT', 'SCOUT_EDITOR')
     AND u.active IS NOT TRUE
      THEN 'REVISION_REQUERIDA: ayudante inactivo (active <> true)'
    WHEN ta.expected_role_group IN ('SCOUT', 'SCOUT_EDITOR')
     AND nullif(btrim(coalesce(u.firebase_uid, '')), '') IS NULL
      THEN 'PENDIENTE_PRIMER_LOGIN_GOOGLE (OK si aun no ha iniciado sesion)'
    ELSE 'OK'
  END AS estado
FROM target_accounts ta
LEFT JOIN public.users u
  ON lower(btrim(u.email)) = ta.email
ORDER BY
  CASE WHEN ta.expected_role_group = 'ADMIN' THEN 0 ELSE 1 END,
  ta.email;


-- ============================================================================
-- 6B. COMPROBACIÓN DE ADMINISTRADOR ÚNICO ACTIVO (SIN MOSTRAR OTROS USUARIOS)
-- Esperado:
--   - total_active_admins = 1
--   - angel_is_active_admin = true
--   - other_active_admins_count = 0
--   - angel_is_sole_active_admin = true
-- ============================================================================
SELECT
  COUNT(*) FILTER (
    WHERE active = true AND role IN ('admin', 'ADMIN')
  ) AS total_active_admins,
  coalesce(bool_or(
    lower(btrim(email)) = 'angel.saguar@telefonica.net'
    AND active = true
    AND role IN ('admin', 'ADMIN')
  ), false) AS angel_is_active_admin,
  COUNT(*) FILTER (
    WHERE active = true
      AND role IN ('admin', 'ADMIN')
      AND lower(btrim(email)) <> 'angel.saguar@telefonica.net'
  ) AS other_active_admins_count,
  COUNT(*) FILTER (
    WHERE active IS DISTINCT FROM true
      AND role IN ('admin', 'ADMIN')
      AND lower(btrim(email)) <> 'angel.saguar@telefonica.net'
  ) AS other_inactive_admins_count,
  (
    COUNT(*) FILTER (WHERE active = true AND role IN ('admin', 'ADMIN')) = 1
    AND coalesce(bool_or(
      lower(btrim(email)) = 'angel.saguar@telefonica.net'
      AND active = true
      AND role IN ('admin', 'ADMIN')
    ), false)
  ) AS angel_is_sole_active_admin,
  CASE
    WHEN COUNT(*) FILTER (WHERE active = true AND role IN ('admin', 'ADMIN')) = 1
     AND coalesce(bool_or(
       lower(btrim(email)) = 'angel.saguar@telefonica.net'
       AND active = true
       AND role IN ('admin', 'ADMIN')
     ), false)
    THEN 'OK'
    ELSE 'REVISION_REQUERIDA: debe existir exactamente 1 administrador activo (Angel)'
  END AS estado
FROM public.users;


-- ============================================================================
-- 7. INTEGRIDAD — RECUENTOS ACTUALES DE LAS 12 TABLAS PROTEGIDAS
-- ADVERTENCIA OBLIGATORIA:
--   Sin recuentos previos capturados ANTES de ejecutar la migración,
--   esta consulta NO demuestra por sí sola que no haya habido pérdida de datos.
--   Debe compararse obligatoriamente contra una línea base pre-migración.
-- ============================================================================
SELECT
  table_name,
  row_count,
  'ADVERTENCIA: Sin recuentos previos a la migracion, este valor NO demuestra por si solo ausencia de perdida de datos; comparar contra captura pre-migracion.' AS advertencia_integridad
FROM (
  SELECT 'users' AS table_name, (SELECT COUNT(*) FROM public.users) AS row_count
  UNION ALL SELECT 'players', (SELECT COUNT(*) FROM public.players)
  UNION ALL SELECT 'player_attributes', (SELECT COUNT(*) FROM public.player_attributes)
  UNION ALL SELECT 'observers', (SELECT COUNT(*) FROM public.observers)
  UNION ALL SELECT 'needs', (SELECT COUNT(*) FROM public.needs)
  UNION ALL SELECT 'coaches', (SELECT COUNT(*) FROM public.coaches)
  UNION ALL SELECT 'tactics', (SELECT COUNT(*) FROM public.tactics)
  UNION ALL SELECT 'attendance_sessions', (SELECT COUNT(*) FROM public.attendance_sessions)
  UNION ALL SELECT 'match_plans', (SELECT COUNT(*) FROM public.match_plans)
  UNION ALL SELECT 'team_matches', (SELECT COUNT(*) FROM public.team_matches)
  UNION ALL SELECT 'tags', (SELECT COUNT(*) FROM public.tags)
  UNION ALL SELECT 'player_tags', (SELECT COUNT(*) FROM public.player_tags)
) counts
ORDER BY table_name;


-- ============================================================================
-- 8. DIAGNÓSTICO FINAL AUTOMATIZADO Y CRITERIOS DE ACEPTACIÓN
--
-- INTERPRETACIÓN DE RESULTADOS:
--   A) RESULTADOS CORRECTOS (esperados tras aplicar la migración):
--      1. Sección 1 (RLS): las 12 tablas con table_exists = true y rls_enabled = true
--         (force_rls_info puede ser false sin problema para el diseño actual).
--      2. Sección 2A y 2B (Políticas): cada una de las 12 tablas tiene exactamente
--         4 políticas rbac_* (1 SELECT, 1 INSERT, 1 UPDATE, 1 DELETE), roles = {authenticated},
--         0 políticas FOR ALL, 0 políticas para anon/public, 0 expresiones 'true',
--         DELETE con is_admin() y escritura en users solo con is_admin(). Sección 2B = 0 filas.
--      3. Sección 3A y 3B (Privilegios): anon_eff_* = false para SELECT/INSERT/UPDATE/DELETE/TRUNCATE,
--         public_acl_grants = '{}' y anon_direct_acl_grants = '{}'. Sección 3B = 0 filas.
--      4. Sección 4 (Funciones):
--         - Las 6 HELPER_RLS existen, SECURITY DEFINER = true, search_path = public,
--           sin EXECUTE para PUBLIC/anon, con EXECUTE para authenticated y service_role,
--           y current_email_verified con no_uuid_sub_bypass = true y verificación iss/aud Firebase.
--         - Las TRIGGER_FN (protect_users_privileged_columns y handle_new_user)
--           existen, SECURITY DEFINER = true, retornan trigger, search_path = public,
--           sin EXECUTE para PUBLIC/anon/authenticated (no se exige EXECUTE directo para service_role).
--      5. Sección 5 (Triggers): on_auth_user_created (auth.users, AFTER INSERT -> public.handle_new_user)
--         y trg_protect_users_privileged_columns (public.users, BEFORE UPDATE -> public.protect_users_privileged_columns)
--         ambos en estado ENABLED.
--      6. Sección 6A y 6B (Usuarios): angel_is_sole_active_admin = true, total_active_admins = 1,
--         Alejandro con rol scout/SCOUT_EDITOR y active = true, y Javier provisionado con SCOUT_EDITOR y active = true.
--
--   B) RESULTADOS QUE REQUIEREN REVISIÓN INMEDIATA:
--      - Cualquier fila con estado distinto de 'OK' (salvo 'PENDIENTE_PRIMER_LOGIN_GOOGLE'
--        en un ayudante que aún no haya iniciado sesión con Google).
--      - Cualquier fila devuelta en Sección 2B o Sección 3B.
--      - total_active_admins <> 1 u other_active_admins_count > 0.
--      - Diferencia negativa en los recuentos de Sección 7 respecto a la captura previa.
--
--   C) CONDICIONES OBLIGATORIAS PARA DAR LA MIGRACIÓN POR SEGURA:
--      1. Todos los indicadores de esta consulta resumen = true y diagnostico_global = 'APTA_PENDIENTE_COTEJO_RECUENTOS_Y_PRUEBAS_VIVAS'.
--      2. Haber comparado los recuentos de Sección 7 con una captura previa a la migración (0 pérdidas).
--      3. Verificar en ejecución real con tokens JWT reales:
--         - Alejandro y Javier pueden leer, crear y editar registros deportivos, pero reciben denegación en DELETE y en /admin o public.users.
--         - Ángel conserva acceso administrativo completo, incluido DELETE y gestión de usuarios.
-- ============================================================================
WITH protected_tables(table_name) AS (
  VALUES
    ('users'), ('players'), ('player_attributes'), ('observers'),
    ('needs'), ('coaches'), ('tactics'), ('attendance_sessions'),
    ('match_plans'), ('team_matches'), ('tags'), ('player_tags')
),
helper_functions(function_name) AS (
  VALUES
    ('current_auth_subject'), ('safe_auth_uuid'), ('current_auth_email'),
    ('current_email_verified'), ('is_admin'), ('is_active_staff')
),
rls_check AS (
  SELECT COUNT(*) FILTER (WHERE c.oid IS NOT NULL AND c.relrowsecurity IS TRUE) AS ok_tables
  FROM protected_tables pt
  LEFT JOIN pg_catalog.pg_namespace n ON n.nspname = 'public'
  LEFT JOIN pg_catalog.pg_class c ON c.relnamespace = n.oid AND c.relname = pt.table_name AND c.relkind IN ('r', 'p')
),
policy_count_check AS (
  SELECT
    COUNT(*) FILTER (
      WHERE cnt = 4
        AND rbac_cnt = 4
        AND auth_cnt = 4
        AND sel_cnt = 1
        AND ins_cnt = 1
        AND upd_cnt = 1
        AND del_cnt = 1
        AND all_cnt = 0
        AND (table_name <> 'users' OR users_write_admin_cnt = 3)
    ) AS compliant_tables
  FROM (
    SELECT
      pt.table_name,
      COUNT(p.policyname) AS cnt,
      COUNT(*) FILTER (WHERE p.policyname LIKE 'rbac\_%' ESCAPE '\') AS rbac_cnt,
      COUNT(*) FILTER (WHERE p.roles = ARRAY['authenticated']::name[]) AS auth_cnt,
      COUNT(*) FILTER (WHERE p.cmd = 'SELECT') AS sel_cnt,
      COUNT(*) FILTER (WHERE p.cmd = 'INSERT') AS ins_cnt,
      COUNT(*) FILTER (WHERE p.cmd = 'UPDATE') AS upd_cnt,
      COUNT(*) FILTER (WHERE p.cmd = 'DELETE' AND coalesce(p.qual, '') ~* '\mis_admin\s*\(') AS del_cnt,
      COUNT(*) FILTER (WHERE p.cmd = 'ALL') AS all_cnt,
      COUNT(*) FILTER (
        WHERE pt.table_name = 'users'
          AND (
            (p.cmd = 'INSERT' AND coalesce(p.with_check, '') ~* '\mis_admin\s*\(')
            OR (
              p.cmd = 'UPDATE'
              AND coalesce(p.qual, '') ~* '\mis_admin\s*\('
              AND coalesce(p.with_check, '') ~* '\mis_admin\s*\('
            )
            OR (p.cmd = 'DELETE' AND coalesce(p.qual, '') ~* '\mis_admin\s*\(')
          )
      ) AS users_write_admin_cnt
    FROM protected_tables pt
    LEFT JOIN pg_catalog.pg_policies p ON p.schemaname = 'public' AND p.tablename = pt.table_name
    GROUP BY pt.table_name
  ) t
),
residual_policy_check AS (
  SELECT COUNT(*) AS bad_policies
  FROM pg_catalog.pg_policies p
  JOIN protected_tables pt ON p.schemaname = 'public' AND p.tablename = pt.table_name
  WHERE p.policyname NOT LIKE 'rbac\_%' ESCAPE '\'
     OR p.cmd = 'ALL'
     OR 'anon' = ANY(p.roles)
     OR 'public' = ANY(p.roles)
     OR p.roles <> ARRAY['authenticated']::name[]
     OR lower(btrim(coalesce(p.qual, ''))) IN ('true', '(true)', '1=1', '(1=1)')
     OR lower(btrim(coalesce(p.with_check, ''))) IN ('true', '(true)', '1=1', '(1=1)')
     OR (p.cmd = 'DELETE' AND coalesce(p.qual, '') !~* '\mis_admin\s*\(')
     OR (
       p.tablename = 'users'
       AND (
         (p.cmd = 'INSERT' AND coalesce(p.with_check, '') !~* '\mis_admin\s*\(')
         OR (
           p.cmd = 'UPDATE'
           AND (
             coalesce(p.qual, '') !~* '\mis_admin\s*\('
             OR coalesce(p.with_check, '') !~* '\mis_admin\s*\('
           )
         )
         OR (p.cmd = 'DELETE' AND coalesce(p.qual, '') !~* '\mis_admin\s*\(')
       )
     )
),
privilege_check AS (
  SELECT COUNT(*) AS bad_grants
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  JOIN protected_tables pt ON pt.table_name = c.relname
  CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(c.relacl, pg_catalog.acldefault('r', c.relowner))) AS acl
  LEFT JOIN pg_catalog.pg_roles r ON r.oid = acl.grantee
  WHERE n.nspname = 'public'
    AND c.relkind IN ('r', 'p')
    AND (acl.grantee = 0::oid OR r.rolname = 'anon')
),
helper_fn_check AS (
  SELECT COUNT(*) FILTER (
    WHERE p.oid IS NOT NULL
      AND p.prosecdef IS TRUE
      AND EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, ARRAY[]::text[])) cfg WHERE cfg ~* '^search_path\s*=\s*"?public"?$')
      AND NOT EXISTS (
        SELECT 1 FROM pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) acl
        WHERE acl.grantee = 0::oid AND acl.privilege_type = 'EXECUTE'
      )
      AND (NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon') OR NOT pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE'))
      AND (NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') OR pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE'))
      AND (NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'service_role') OR pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE'))
      AND (
        hf.function_name <> 'current_email_verified'
        OR (
          pg_catalog.pg_get_functiondef(p.oid) !~* 'WHEN\s+public\.safe_auth_uuid\(\)\s+IS\s+NOT\s+NULL\s+THEN\s+true'
          AND pg_catalog.pg_get_functiondef(p.oid) ~* 'https://securetoken\.google\.com/gen-lang-client-0091658680'
          AND pg_catalog.pg_get_functiondef(p.oid) ~* '\baud\b'
        )
      )
  ) AS ok_helpers
  FROM helper_functions hf
  LEFT JOIN pg_catalog.pg_namespace n ON n.nspname = 'public'
  LEFT JOIN pg_catalog.pg_proc p ON p.pronamespace = n.oid AND p.proname = hf.function_name AND p.pronargs = 0
),
trigger_fn_check AS (
  SELECT
    EXISTS (
      SELECT 1
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public'
        AND p.proname = 'protect_users_privileged_columns'
        AND p.pronargs = 0
        AND p.prosecdef IS TRUE
        AND pg_catalog.pg_get_function_result(p.oid) = 'trigger'
        AND EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, ARRAY[]::text[])) cfg WHERE cfg ~* '^search_path\s*=\s*"?public"?$')
        AND NOT EXISTS (
          SELECT 1 FROM pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) acl
          WHERE acl.grantee = 0::oid AND acl.privilege_type = 'EXECUTE'
        )
        AND (NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon') OR NOT pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE'))
        AND (NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') OR NOT pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE'))
    ) AS protect_fn_ok,
    EXISTS (
      SELECT 1
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public'
        AND p.proname = 'handle_new_user'
        AND p.pronargs = 0
        AND p.prosecdef IS TRUE
        AND pg_catalog.pg_get_function_result(p.oid) = 'trigger'
        AND EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, ARRAY[]::text[])) cfg WHERE cfg ~* '^search_path\s*=\s*"?public"?$')
        AND NOT EXISTS (
          SELECT 1 FROM pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) acl
          WHERE acl.grantee = 0::oid AND acl.privilege_type = 'EXECUTE'
        )
        AND (NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon') OR NOT pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE'))
        AND (NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') OR NOT pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE'))
    ) AS handle_new_user_fn_ok,
    EXISTS (
      SELECT 1
      FROM pg_catalog.pg_trigger t
      JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = 'users' AND t.tgname = 'trg_protect_users_privileged_columns' AND NOT t.tgisinternal AND t.tgenabled IN ('O', 'A')
    ) AS protect_trigger_ok,
    EXISTS (
      SELECT 1
      FROM pg_catalog.pg_trigger t
      JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'auth' AND c.relname = 'users' AND t.tgname = 'on_auth_user_created' AND NOT t.tgisinternal AND t.tgenabled IN ('O', 'A')
    ) AS auth_signup_trigger_ok
),
admin_check AS (
  SELECT
    (
      COUNT(*) FILTER (WHERE active = true AND role IN ('admin', 'ADMIN')) = 1
      AND coalesce(bool_or(lower(btrim(email)) = 'angel.saguar@telefonica.net' AND active = true AND role IN ('admin', 'ADMIN')), false)
    ) AS sole_active_admin_ok,
    coalesce(bool_or(
      lower(btrim(email)) = 'javier.futbol@gmail.com'
      AND active = true
      AND role = 'SCOUT_EDITOR'
    ), false) AS javier_provisioned_ok
  FROM public.users
)
SELECT
  (rls_check.ok_tables = 12) AS rls_12_tables_ok,
  (policy_count_check.compliant_tables = 12 AND residual_policy_check.bad_policies = 0) AS policies_48_rbac_ok,
  (privilege_check.bad_grants = 0) AS no_anon_or_public_table_grants_ok,
  (helper_fn_check.ok_helpers = 6 AND trigger_fn_check.protect_fn_ok AND trigger_fn_check.handle_new_user_fn_ok) AS security_definer_functions_ok,
  (trigger_fn_check.protect_trigger_ok AND trigger_fn_check.auth_signup_trigger_ok) AS required_triggers_ok,
  admin_check.sole_active_admin_ok,
  admin_check.javier_provisioned_ok,
  CASE
    WHEN rls_check.ok_tables = 12
     AND policy_count_check.compliant_tables = 12
     AND residual_policy_check.bad_policies = 0
     AND privilege_check.bad_grants = 0
     AND helper_fn_check.ok_helpers = 6
     AND trigger_fn_check.protect_fn_ok
     AND trigger_fn_check.handle_new_user_fn_ok
     AND trigger_fn_check.protect_trigger_ok
     AND trigger_fn_check.auth_signup_trigger_ok
     AND admin_check.sole_active_admin_ok
     AND admin_check.javier_provisioned_ok
    THEN 'APTA_PENDIENTE_COTEJO_RECUENTOS_Y_PRUEBAS_VIVAS'
    ELSE 'NO_APTA_REQUIERE_REVISION'
  END AS diagnostico_global
FROM rls_check, policy_count_check, residual_policy_check, privilege_check, helper_fn_check, trigger_fn_check, admin_check;
