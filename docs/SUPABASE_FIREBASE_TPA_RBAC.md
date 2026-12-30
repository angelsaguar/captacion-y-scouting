# Compatibilidad Supabase Third-Party Auth (Firebase) y RBAC SQL

## 1. ¿Necesita Supabase Third-Party Auth el claim `role = "authenticated"`?

**Sí.** En la arquitectura oficial de Supabase con **Third-Party Auth (Firebase Authentication)**:

1. Supabase valida criptográficamente el ID Token de Firebase contra el `Project ID` configurado (`gen-lang-client-0091658680`) mediante sus claves JWKS públicas.
2. Sin embargo, el motor **PostgREST** de Supabase determina el rol de sesión PostgreSQL (`anon` frente a `authenticated`) leyendo la clave `role` dentro de los claims del JWT.
3. Un ID Token estándar recién emitido por Firebase Authentication **no incluye** `"role": "authenticated"` por defecto. Si llega sin ese claim, PostgREST ejecuta la petición como rol `anon`, por lo que todas las políticas definidas con `TO authenticated` quedan denegadas (aunque el JWT sea válido).

### Opciones seguras de solución (sin activar emisión automática aún en Fase 1)

- **Opción A (Recomendada para entorno Vercel + Firebase Admin):** Emitir exclusivamente el claim mínimo `{ role: "authenticated" }` desde un endpoint servidor autenticado y verificado (`/api/club/session`, tras validar `verifyIdToken(token, true)` y confirmar que el usuario existe y está `active = true` en Firestore `/club_users`), indicando al cliente refrescar el token una vez (`getIdToken(true)`). Requiere que la cuenta de servicio tenga permisos IAM sobre Firebase Auth (`Service Usage` / `Firebase Authentication Admin`) o activar `ENABLE_FIREBASE_CLAIMS_ISSUANCE=true`.
- **Opción B (Alternativa en Firebase Console / Identity Platform):** Configurar una *Blocking Function* `beforeUserSignedIn` (requiere plan Blaze / Identity Platform) que añada `{ customClaims: { role: 'authenticated' } }` únicamente cuando el usuario esté autorizado.

> En **FASE 1** no se ha activado la emisión automática de custom claims. Se implementará de forma controlada y verificada en FASE 2/4 tras confirmar los permisos reales del proyecto.

---

## 2. Corrección crítica de compatibilidad `Firebase UID` vs `UUID` (`22P02`)

### Problema anterior
- Los UID de Firebase son cadenas alfanuméricas de ~28 caracteres (por ejemplo `Kb9xP2mQ7vR4tZ8nL1cW5yH3jA62`), **no** UUID v4.
- `auth.uid()` en Supabase ejecuta `(auth.jwt() ->> 'sub')::uuid`, lo que provoca el error PostgreSQL `22P02: invalid input syntax for type uuid` al evaluar:
  - `current_auth_email()` (subconsulta `u.id = auth.uid()`),
  - `current_email_verified()` (`WHEN auth.uid() IS NOT NULL`),
  - `is_admin()` (`u.id = auth.uid()`),
  - `is_active_staff()` (`u.id = auth.uid()`),
  - la política `rbac_users_select` (`id = auth.uid()`).

### Corrección aplicada en Fase 1
En `supabase.sql`, `supabase_schema.sql`, `supabase/migrations/20261229_multiuser_rbac_rls.sql` y la migración incremental `supabase/migrations/20261230_firebase_jwt_rls_compat.sql`:

1. **`public.current_auth_subject()`:** Devuelve `auth.jwt() ->> 'sub'` como `TEXT` limpio sin castear a `UUID`.
2. **`public.safe_auth_uuid()`:** Solo castea `sub` a `UUID` cuando pasa la expresión regular estricta de UUID (`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`); en cualquier otro caso (incluido todo Firebase UID) devuelve `NULL::uuid` sin lanzar excepción.
3. **`public.current_email_verified()`:** Verifica `safe_auth_uuid() IS NOT NULL` (para sesiones Supabase nativas) o `lower(btrim(coalesce(auth.jwt() ->> 'email_verified', ''))) = 'true'` (para tokens Firebase, sin cast boolean inseguro).
4. **Vinculación estricta `email` ↔ `firebase_uid`:** Si una fila de `public.users` ya tiene `firebase_uid` asignado, `is_admin()`, `is_active_staff()` y `rbac_users_select` exigen que `u.firebase_uid = public.current_auth_subject()`, bloqueando cualquier intento de suplantación por correo con un `sub` distinto.
5. **Índice único parcial `idx_users_firebase_uid_unique`:** Impide que dos registros distintos de `public.users` compartan el mismo `firebase_uid`, conservando filas históricas con `firebase_uid IS NULL`.
