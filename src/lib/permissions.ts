import type { Role, User } from '@/types';

export const ALL_CLUB_MODULE_IDS = [
  'scouting',
  'campograma',
  'needs',
  'gestion-equipo',
  'estadisticas-rivales',
] as const;

export type CanonicalRole = 'ADMIN' | 'SCOUT_EDITOR' | 'SCOUT_LEGACY';

export type RbacActorLike = Pick<User, 'role' | 'email' | 'allowedModules' | 'active'> | null | undefined;

export function normalizeRole(role?: Role | string | null): CanonicalRole | null {
  if (!role) return null;
  if (role === 'admin' || role === 'ADMIN') return 'ADMIN';
  if (role === 'SCOUT_EDITOR') return 'SCOUT_EDITOR';
  if (role === 'scout') return 'SCOUT_LEGACY';
  return null;
}

export function isAdminUser(user?: RbacActorLike): boolean {
  if (!user || user.active === false) return false;
  return normalizeRole(user.role) === 'ADMIN';
}

export function isScoutEditorUser(user?: RbacActorLike): boolean {
  if (!user || user.active === false) return false;
  return normalizeRole(user.role) === 'SCOUT_EDITOR';
}

export function isLegacyScoutUser(user?: RbacActorLike): boolean {
  if (!user || user.active === false) return false;
  return normalizeRole(user.role) === 'SCOUT_LEGACY';
}

export function canCreateOrEditRecords(user?: RbacActorLike): boolean {
  if (!user || user.active === false) return false;
  const canonical = normalizeRole(user.role);
  return canonical === 'ADMIN' || canonical === 'SCOUT_EDITOR' || canonical === 'SCOUT_LEGACY';
}

export function canDeleteRecords(user?: RbacActorLike): boolean {
  return isAdminUser(user);
}

export function canManageUsers(user?: RbacActorLike): boolean {
  return isAdminUser(user);
}

export function canAccessAdminPanel(user?: RbacActorLike): boolean {
  return isAdminUser(user);
}

export function canAccessObserversModule(user?: RbacActorLike): boolean {
  if (!user || user.active === false) return false;
  const canonical = normalizeRole(user.role);
  return canonical === 'ADMIN' || canonical === 'SCOUT_EDITOR';
}

export function getRoleDisplayLabel(role?: Role | string | null): string {
  const canonical = normalizeRole(role);
  if (canonical === 'ADMIN') return 'ADMINISTRADOR';
  if (canonical === 'SCOUT_EDITOR') return 'AYUDANTE (SIN BORRADO)';
  if (canonical === 'SCOUT_LEGACY') return 'OBSERVADOR';
  return 'SIN ROL';
}

export function assertAdminDeletePermission(user?: RbacActorLike, actionLabel = 'eliminar registros'): void {
  if (!canDeleteRecords(user)) {
    throw new Error(
      `Permiso denegado: solo el Administrador Principal puede ${actionLabel}. Los ayudantes tienen deshabilitada la eliminación de datos.`
    );
  }
}

let activeRbacActorGetter: (() => RbacActorLike) | null = null;

export function registerRbacActorGetter(getter: (() => RbacActorLike) | null): void {
  activeRbacActorGetter = getter;
}

export function getRegisteredRbacActor(): RbacActorLike {
  if (!activeRbacActorGetter) return null;
  try {
    return activeRbacActorGetter();
  } catch {
    return null;
  }
}

/**
 * Enforces that whenever an authenticated actor is present in the app store,
 * only ADMIN users can execute delete operations. Safe for unauthenticated unit tests.
 */
export function assertCanDeleteIfActorActive(actionLabel = 'eliminar registros'): void {
  const actor = getRegisteredRbacActor();
  if (actor && !canDeleteRecords(actor)) {
    assertAdminDeletePermission(actor, actionLabel);
  }
}

export const DENY_DELETE_TOOLTIP = 'Solo el administrador puede eliminar registros';
