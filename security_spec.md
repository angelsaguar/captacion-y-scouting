# Security Specification (`security_spec.md`) — Captación y Scouting

## 1. Data Invariants

1. **Multi-User Zero-Trust RBAC Perimeter (`ADMIN`, `SCOUT_EDITOR`, `scout`)**:
   - Primary Administrator (`angel.saguar@telefonica.net`, role `ADMIN` / `admin`) has absolute control across all collections, including deleting records, managing `/club_users` & `/club_access`, and generating encrypted backups.
   - Invited Assistants stored in `/club_users/{userId}` with `role == 'SCOUT_EDITOR'`, `active == true`, verified email, and sealed `uidLocked == true` may read, create, and edit operational datasets (`scouting`, `campograma`, `needs`, `gestion-equipo`, `estadisticas-rivales`) according to `allowedModules`, **without any permission to delete records or manage users/roles**.
   - Legacy scout (`asaguar04@gmail.com` in `/club_access/alejandro_scout`) preserves deny-by-default module permissions (`allowedModules: []`) and UID sealing without deletion or admin rights.
   - Any uninvited, unverified, deactivated, or mismatched-UID account is denied all operations (`get`, `list`, `create`, `update`, `delete`).
2. **Strict No-Delete & Anti-Tombstone Enforcement for Non-Admins**:
   - `allow delete` is strictly restricted to `isAdmin()` on every Firestore collection and PostgreSQL table.
   - `SCOUT_EDITOR` and `scout` cannot create or update soft-delete tombstones (`deleted_*` docs in `/club_sync`, `team_*_deleted` categories, or `estadisticas.isDeleted == true` in `/team_matches`).
3. **One-Time Atomic UID Binding & Anti-Escalation**:
   - An invited user may only update their own `/club_users/{userId}` (or Alejandro `/club_access/alejandro_scout`) once when `existing().uid == ''` and `existing().uidLocked == false`, setting only `uid`, `uidLocked`, `updatedBy`, and `updatedAt`.
   - Non-admins can NEVER modify `role`, `active`, `email`, `allowedModules`, or overwrite a sealed `uid`.
   - Even an admin cannot demote or deactivate `angel.saguar@telefonica.net`.
4. **Admin & Backup Isolation**:
   - `/admins/{adminId}` and `/security_backups/{backupId}` are strictly restricted to administrators; `/club_users` listing/management and `/admin` UI routes are strictly restricted to `ADMIN`.

## 2. Adversarial Security Test Matrix

1. **Unauthenticated Read/Write**: `auth = null` attempting `get` or `create` on `/team_matches/m1`. -> `PERMISSION_DENIED`
2. **Unverified Email Spoofing**: `auth = { uid: 'spoof', email: 'angel.saguar@telefonica.net', email_verified: false }` attempting `get` on `/admins/spoof`. -> `PERMISSION_DENIED`
3. **Revoked / Uninvited Account**: Verified third-party email not listed in `/club_users` attempting `list` or `get` on `/club_sync/scouting_players_master`. -> `PERMISSION_DENIED`
4. **Assistant (`SCOUT_EDITOR`) Delete Blocked**: Active assistant attempting `delete` on `/team_matches/m1`, `/match_plans/p1`, `/club_sync/scouting_players_master`, or PostgreSQL `DELETE`. -> `PERMISSION_DENIED`
5. **Assistant Soft-Delete Tombstone Blocked**: Active assistant attempting to write `/club_sync/deleted_matches_infantil_b` or `estadisticas.isDeleted: true` in `/team_matches/m1`. -> `PERMISSION_DENIED`
6. **Privilege Escalation by Assistant (`role: 'ADMIN'`)**: Assistant attempting to update `role: 'ADMIN'` or `active` or `allowedModules` in `/club_users/{userId}`. -> `PERMISSION_DENIED`
7. **Admin Route Isolation (`/admin`)**: Assistant (`SCOUT_EDITOR`) attempting to navigate to `/admin` or call `/api/admin/users`. -> `403 / Redirect`
8. **Deactivated Assistant Immediate Lockout**: Assistant with `active: false` in `/club_users/{userId}` attempting Firestore, API, or SPA access. -> `PERMISSION_DENIED`
9. **UID Hijack After Lock**: Account with a different UID attempting to overwrite `uid` after `uidLocked == true`. -> `PERMISSION_DENIED`
10. **Primary Admin Protection**: Attempting to demote or deactivate `angel.saguar@telefonica.net`. -> `PERMISSION_DENIED`
11. **Shadow Field Injection & Timestamp Forgery**: Sending extra keys or client-forged `updatedAt`. -> `PERMISSION_DENIED`
12. **Backup Isolation**: Non-admin attempting to read `/security_backups/backup_1`. -> `PERMISSION_DENIED`
