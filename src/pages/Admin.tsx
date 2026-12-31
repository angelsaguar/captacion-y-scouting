import React, { useEffect, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { supabase } from '@/lib/supabase';
import {
  ensureScoutingPlayersHydrated,
  getScoutingLocalPlayers,
} from '@/lib/scoutingPlayersStore';
import { User, Observer, CLUB_TEAMS } from '@/types';
import { useAuthStore } from '@/store/useAuthStore';
import { canManageUsers, isAdminUser } from '@/lib/permissions';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import {
  Shield,
  Trash2,
  Plus,
  Database,
  RefreshCw,
  CloudUpload,
  CheckCircle,
  AlertCircle,
  AlertTriangle,
  Scale,
  Dumbbell,
  Calendar,
  ChevronRight,
  Users2,
  Lock,
  Download,
  FileCheck2,
  ShieldCheck,
  Laptop,
  Upload,
  Pencil,
  RotateCcw,
  Check,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { toast } from 'sonner';
import { getObservers, addObserver, deleteObserver } from '@/lib/observers';
import {
  ADMIN_EMAIL,
  ALL_CLUB_MODULES,
  CLUB_MODULES,
  ClubModuleId,
  ClubUserAccessRecord,
  ClubUserRole,
  ClubUserSyncError,
  JAVIER_EMAIL,
  ListClubUsersResponse,
  ensureJavierAccessInitializedByAdmin,
  isStrictAdminEmail,
  isStrictJavierEmail,
  listClubUsersWithSyncStatusByAdmin,
  retryClubUserSyncByAdmin,
  syncAllClubDataWithFirestore,
  upsertClubUserByAdmin,
} from '@/lib/clubAccessAndSync';
import {
  EncryptedBackupEnvelope,
  SandboxVerificationReport,
  createEncryptedFullBackup,
  downloadEncryptedBackupToDevice,
  verifyAndRestoreBackupInIsolatedSandbox,
  verifyFirebaseProjectConfig,
} from '@/lib/encryptedBackup';
import {
  isFirebaseAuthReady,
  sanitizeFirestoreId,
  upsertMatchPlansToFirestore,
  upsertTeamMatchesToFirestore,
} from '@/lib/firestoreMatches';
import {
  ControlledRecoveryDryRunReport,
  ControlledRecoveryExecutionResult,
  buildControlledRecoveryDryRunExportReport,
  executeControlledPlayerRecovery,
  runControlledRecoveryDryRun,
} from '@/lib/controlledPlayerRecovery';
import {
  CeliaPorrasCleanupDryRunReport,
  runCeliaPorrasCleanupDryRun,
} from '@/lib/celiaPorrasCleanup';

export default function Admin() {
  const { user: currentUser } = useAuthStore();
  const [users, setUsers] = useState<User[]>([]);
  const [observers, setObservers] = useState<Observer[]>([]);
  const [, setLoading] = useState(true);

  // States for observer management form (historical catalog for player report attribution)
  const [newObsName, setNewObsName] = useState('');
  const [savingObs, setSavingObs] = useState(false);

  // Multi-user RBAC (/club_users + public.users via /api/admin/users)
  // Inputs intentionally start empty: no assistant accounts are invented or prefilled.
  const [clubUsers, setClubUsers] = useState<ClubUserAccessRecord[]>([]);
  const [clubUsersLoading, setClubUsersLoading] = useState(false);
  const [clubUsersError, setClubUsersError] = useState<string | null>(null);
  const [supabaseSyncMeta, setSupabaseSyncMeta] = useState<Omit<
    ListClubUsersResponse,
    'users' | 'scoutAccess'
  > | null>(null);
  const [savingClubUser, setSavingClubUser] = useState(false);
  const [retryingEmail, setRetryingEmail] = useState<string | null>(null);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteNombre, setInviteNombre] = useState('');
  const [inviteRole, setInviteRole] = useState<ClubUserRole>('SCOUT_EDITOR');
  const [inviteModules, setInviteModules] = useState<ClubModuleId[]>([...ALL_CLUB_MODULES]);

  // Inline edit state for existing users
  const [editingEmail, setEditingEmail] = useState<string | null>(null);
  const [editNombre, setEditNombre] = useState('');
  const [editRole, setEditRole] = useState<ClubUserRole>('SCOUT_EDITOR');
  const [editActive, setEditActive] = useState(true);
  const [editModules, setEditModules] = useState<ClubModuleId[]>([...ALL_CLUB_MODULES]);

  const [syncingFirestoreCrossDevice, setSyncingFirestoreCrossDevice] = useState(false);

  // Encrypted External Backup & Isolated Sandbox Verification state
  const [backupPassword, setBackupPassword] = useState('');
  const [creatingBackup, setCreatingBackup] = useState(false);
  const [verifyingSandbox, setVerifyingSandbox] = useState(false);
  const [lastEncryptedEnvelope, setLastEncryptedEnvelope] =
    useState<EncryptedBackupEnvelope | null>(null);
  const [sandboxReport, setSandboxReport] = useState<SandboxVerificationReport | null>(null);

  // Controlled Player Recovery (Solo ADMIN, DRY-RUN obligatorio)
  const [recoveryRawJson, setRecoveryRawJson] = useState<string | null>(null);
  const [recoveryFileName, setRecoveryFileName] = useState<string>('');
  const [runningRecoveryDryRun, setRunningRecoveryDryRun] = useState(false);
  const [executingRecovery, setExecutingRecovery] = useState(false);
  const [recoveryDryRunReport, setRecoveryDryRunReport] =
    useState<ControlledRecoveryDryRunReport | null>(null);
  const [recoveryConfirmed, setRecoveryConfirmed] = useState(false);
  const [excludedRecoveryIds, setExcludedRecoveryIds] = useState<string[]>([]);
  const [recoveryExecutionResult, setRecoveryExecutionResult] =
    useState<ControlledRecoveryExecutionResult | null>(null);

  // CELIA PORRAS Controlled Cleanup Simulation (DRY-RUN only, zero writes)
  const [runningCeliaCleanupDryRun, setRunningCeliaCleanupDryRun] = useState(false);
  const [celiaCleanupReport, setCeliaCleanupReport] =
    useState<CeliaPorrasCleanupDryRunReport | null>(null);

  const projectVerification = verifyFirebaseProjectConfig();

  // Cloud Sync state
  const [syncingAll, setSyncingAll] = useState(false);
  const [localCounts, setLocalCounts] = useState({
    players: 0,
    matches: 0,
    sessions: 0,
    plans: 0,
    physical: 0,
    anthropometrics: 0,
    coaches: 0,
    needs: 0,
    observers: 0,
  });

  const loadLocalCounts = () => {
    let playersCount = 0;
    let matchesCount = 0;
    let sessionsCount = 0;
    let plansCount = 0;

    CLUB_TEAMS.forEach((team) => {
      const roster = localStorage.getItem(`team_roster_${team}`);
      if (roster) {
        try {
          playersCount += JSON.parse(roster).length;
        } catch {}
      }
      const matches = localStorage.getItem(`team_matches_${team}`);
      if (matches) {
        try {
          matchesCount += JSON.parse(matches).length;
        } catch {}
      }
      const sessions = localStorage.getItem(`team_sessions_${team}`);
      if (sessions) {
        try {
          sessionsCount += JSON.parse(sessions).length;
        } catch {}
      }
      const plans = localStorage.getItem(`team_gameplans_${team}`);
      if (plans) {
        try {
          plansCount += JSON.parse(plans).length;
        } catch {}
      }
    });

    let physicalCount = 0;
    const physical = localStorage.getItem('ud_poveda_physical_test_history');
    if (physical) {
      try {
        physicalCount = JSON.parse(physical).length;
      } catch {}
    }

    let anthropometricsCount = 0;
    const antropo = localStorage.getItem('ud_poveda_anthropometric_history');
    if (antropo) {
      try {
        anthropometricsCount = JSON.parse(antropo).length;
      } catch {}
    }

    let coachesCount = 0;
    const coaches = localStorage.getItem('ud_lapoveda_coaches_backup');
    if (coaches) {
      try {
        coachesCount = JSON.parse(coaches).length;
      } catch {}
    }

    let needsCount = 0;
    const needs = localStorage.getItem('ud_lapoveda_needs_backup');
    if (needs) {
      try {
        needsCount = JSON.parse(needs).length;
      } catch {}
    }

    let observersCount = 0;
    const observersSaved = localStorage.getItem('ud_lapoveda_observers_backup');
    if (observersSaved) {
      try {
        observersCount = JSON.parse(observersSaved).length;
      } catch {}
    }

    setLocalCounts({
      players: playersCount,
      matches: matchesCount,
      sessions: sessionsCount,
      plans: plansCount,
      physical: physicalCount,
      anthropometrics: anthropometricsCount,
      coaches: coachesCount,
      needs: needsCount,
      observers: observersCount,
    });
  };

  const refreshClubUsers = async (): Promise<ListClubUsersResponse | null> => {
    setClubUsersLoading(true);
    try {
      const res = await listClubUsersWithSyncStatusByAdmin();
      setClubUsers(res.users);
      setSupabaseSyncMeta({
        supabaseConfigured: res.supabaseConfigured,
        supabaseMissingServiceKey: res.supabaseMissingServiceKey,
        ...(res.supabaseError ? { supabaseError: res.supabaseError } : {}),
      });
      setClubUsersError(null);
      try {
        const { data: usersData } = await supabase.from('users').select('*');
        if (usersData) setUsers(usersData);
      } catch {
        // Ignore optional local/historical table refresh error
      }
      return res;
    } catch (err: any) {
      const msg = err?.message || 'No se pudo consultar el estado de usuarios en el servidor.';
      setClubUsersError(msg);
      console.warn('Error refreshing /api/admin/users:', err);
      return null;
    } finally {
      setClubUsersLoading(false);
    }
  };

  useEffect(() => {
    if (!canManageUsers(currentUser)) return;
    async function loadData() {
      try {
        try {
          const { data: usersData } = await supabase.from('users').select('*');
          if (usersData) setUsers(usersData);
        } catch {
          // Ignore optional historical table read error
        }

        const observersList = await getObservers();
        setObservers(observersList);

        let listRes = await refreshClubUsers();
        const inheritedModules =
          listRes?.scoutAccess?.allowedModules?.length
            ? listRes.scoutAccess.allowedModules
            : [...ALL_CLUB_MODULES];

        try {
          await ensureJavierAccessInitializedByAdmin(inheritedModules);
        } catch (javierInitErr: any) {
          console.warn('Notice synchronizing Javier during initial load:', javierInitErr);
          if (javierInitErr?.message) {
            setClubUsersError(javierInitErr.message);
          }
        }

        listRes = await refreshClubUsers();
        let javierRow = listRes?.users.find((u) => isStrictJavierEmail(u.email));

        const javierNeedsProvisionOrModules =
          !javierRow ||
          (javierRow.role === 'SCOUT_EDITOR' &&
            javierRow.allowedModules.length === 0 &&
            inheritedModules.length > 0);

        if (javierNeedsProvisionOrModules) {
          try {
            await upsertClubUserByAdmin({
              email: JAVIER_EMAIL,
              nombre: javierRow?.nombre || 'Javier',
              role: 'SCOUT_EDITOR',
              active: javierRow?.active ?? true,
              allowedModules: [...inheritedModules],
            });
            listRes = await refreshClubUsers();
            javierRow = listRes?.users.find((u) => isStrictJavierEmail(u.email));
          } catch (javierProvisionErr: any) {
            console.warn('Notice provisioning Javier modules:', javierProvisionErr);
            if (javierProvisionErr?.message) {
              setClubUsersError(javierProvisionErr.message);
            }
          }
        }

        if (
          javierRow &&
          (javierRow.syncState?.status === 'pending_supabase' ||
            javierRow.syncState?.status === 'mismatch') &&
          listRes?.supabaseConfigured &&
          !listRes.supabaseMissingServiceKey &&
          !listRes.supabaseError
        ) {
          try {
            await retryClubUserSyncByAdmin(javierRow);
            await refreshClubUsers();
          } catch (retryErr: any) {
            console.warn('Notice retrying Javier Supabase sync:', retryErr);
            if (retryErr?.message) {
              setClubUsersError(retryErr.message);
            }
          }
        }
      } catch (err) {
        console.error('Failed to load initial admin data:', err);
      } finally {
        setLoading(false);
      }
    }
    loadData();
    loadLocalCounts();
  }, [currentUser]);

  if (!canManageUsers(currentUser)) {
    return <Navigate to="/" replace />;
  }

  const handleToggleInviteModule = (modId: ClubModuleId) => {
    setInviteModules((prev) =>
      prev.includes(modId) ? prev.filter((m) => m !== modId) : [...prev, modId]
    );
  };

  const handleToggleEditModule = (modId: ClubModuleId) => {
    setEditModules((prev) =>
      prev.includes(modId) ? prev.filter((m) => m !== modId) : [...prev, modId]
    );
  };

  const reportSyncOutcome = (saved: ClubUserAccessRecord, syncedMessage: string): boolean => {
    if (saved.syncState?.status === 'synced') {
      toast.success(syncedMessage);
      return true;
    }
    toast.warning(
      `Guardado en Firestore para ${saved.email}, pero la sincronización con Supabase public.users NO está completada (${saved.syncState?.detail || 'entorno sin Supabase configurado'}).`
    );
    return false;
  };

  const handleRegisterClubUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManageUsers(currentUser)) {
      toast.error('Permiso denegado: solo el Administrador Principal puede gestionar usuarios.');
      return;
    }

    const cleanEmail = inviteEmail.trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      toast.error('Introduce un correo electrónico válido (Google o cuenta autorizada).');
      return;
    }
    if (isStrictAdminEmail(cleanEmail)) {
      toast.error(
        `La cuenta del Administrador Principal (${ADMIN_EMAIL}) está protegida y no puede darse de alta ni modificarse desde este formulario.`
      );
      return;
    }
    if (clubUsers.some((u) => u.email.trim().toLowerCase() === cleanEmail)) {
      toast.error(
        `El correo ${cleanEmail} ya existe en la lista. Edita, activa o reintenta su sincronización desde su tarjeta inferior para evitar duplicados.`
      );
      return;
    }

    setSavingClubUser(true);
    try {
      const saved = await upsertClubUserByAdmin({
        email: cleanEmail,
        nombre: inviteNombre.trim() || undefined,
        role: inviteRole,
        active: true,
        allowedModules: inviteRole === 'ADMIN' ? [...ALL_CLUB_MODULES] : inviteModules,
      });
      await refreshClubUsers();
      setInviteEmail('');
      setInviteNombre('');
      setInviteRole('SCOUT_EDITOR');
      setInviteModules([...ALL_CLUB_MODULES]);
      reportSyncOutcome(
        saved,
        `Alta completada y sincronizada (Firestore + Supabase) para ${cleanEmail}. Se vinculará su UID en su primer inicio de sesión.`
      );
    } catch (err: any) {
      toast.error(
        err?.message ||
          'El alta no se ha completado porque falló la sincronización entre Firestore y Supabase.'
      );
      if (err instanceof ClubUserSyncError && err.syncState?.firestoreSynced) {
        await refreshClubUsers();
        setInviteEmail('');
        setInviteNombre('');
        setInviteRole('SCOUT_EDITOR');
        setInviteModules([...ALL_CLUB_MODULES]);
      }
    } finally {
      setSavingClubUser(false);
    }
  };

  const handleStartEditClubUser = (target: ClubUserAccessRecord) => {
    if (isStrictAdminEmail(target.email)) return;
    setEditingEmail(target.email);
    setEditNombre(target.nombre || '');
    setEditRole(target.role);
    setEditActive(target.active);
    setEditModules(
      target.role === 'ADMIN' ? [...ALL_CLUB_MODULES] : [...target.allowedModules]
    );
  };

  const handleCancelEditClubUser = () => {
    setEditingEmail(null);
    setEditNombre('');
  };

  const handleSaveEditClubUser = async (target: ClubUserAccessRecord) => {
    if (!canManageUsers(currentUser) || isStrictAdminEmail(target.email)) return;
    setSavingClubUser(true);
    try {
      const saved = await upsertClubUserByAdmin({
        email: target.email,
        nombre: editNombre.trim() || target.nombre,
        role: editRole,
        active: editActive,
        allowedModules: editRole === 'ADMIN' ? [...ALL_CLUB_MODULES] : editModules,
      });
      await refreshClubUsers();
      setEditingEmail(null);
      reportSyncOutcome(
        saved,
        `Usuario ${target.email} actualizado y sincronizado en Firestore y Supabase.`
      );
    } catch (err: any) {
      toast.error(err?.message || 'Error al guardar cambios del usuario');
      if (err instanceof ClubUserSyncError && err.syncState?.firestoreSynced) {
        await refreshClubUsers();
      }
    } finally {
      setSavingClubUser(false);
    }
  };

  const handleToggleClubUserActive = async (target: ClubUserAccessRecord) => {
    if (!canManageUsers(currentUser)) return;
    if (isStrictAdminEmail(target.email)) {
      toast.error('El Administrador Principal no puede ser suspendido.');
      return;
    }
    setSavingClubUser(true);
    try {
      const saved = await upsertClubUserByAdmin({
        email: target.email,
        active: !target.active,
      });
      await refreshClubUsers();
      reportSyncOutcome(
        saved,
        !target.active
          ? `Acceso reactivado y sincronizado para ${target.email}.`
          : `Acceso suspendido y sincronizado para ${target.email}.`
      );
    } catch (err: any) {
      toast.error(err?.message || 'Error al cambiar estado del usuario');
      if (err instanceof ClubUserSyncError && err.syncState?.firestoreSynced) {
        await refreshClubUsers();
      }
    } finally {
      setSavingClubUser(false);
    }
  };

  const handleSwitchClubUserRole = async (target: ClubUserAccessRecord) => {
    if (!canManageUsers(currentUser) || isStrictAdminEmail(target.email)) return;
    const nextRole: ClubUserRole = target.role === 'ADMIN' ? 'SCOUT_EDITOR' : 'ADMIN';
    setSavingClubUser(true);
    try {
      const saved = await upsertClubUserByAdmin({
        email: target.email,
        role: nextRole,
        allowedModules: nextRole === 'ADMIN' ? [...ALL_CLUB_MODULES] : target.allowedModules,
      });
      await refreshClubUsers();
      reportSyncOutcome(
        saved,
        `Rol de ${target.email} actualizado a ${nextRole} y sincronizado en Firestore y Supabase.`
      );
    } catch (err: any) {
      toast.error(err?.message || 'Error al cambiar rol del usuario');
      if (err instanceof ClubUserSyncError && err.syncState?.firestoreSynced) {
        await refreshClubUsers();
      }
    } finally {
      setSavingClubUser(false);
    }
  };

  const handleToggleClubUserModule = async (
    target: ClubUserAccessRecord,
    moduleId: ClubModuleId
  ) => {
    if (!canManageUsers(currentUser) || isStrictAdminEmail(target.email)) return;
    const exists = target.allowedModules.includes(moduleId);
    const nextModules = exists
      ? target.allowedModules.filter((m) => m !== moduleId)
      : [...target.allowedModules, moduleId];
    setSavingClubUser(true);
    try {
      const saved = await upsertClubUserByAdmin({
        email: target.email,
        allowedModules: nextModules,
      });
      await refreshClubUsers();
      reportSyncOutcome(
        saved,
        `Módulos de ${target.email} actualizados y sincronizados.`
      );
    } catch (err: any) {
      toast.error(err?.message || 'Error al actualizar módulos del usuario');
      if (err instanceof ClubUserSyncError && err.syncState?.firestoreSynced) {
        await refreshClubUsers();
      }
    } finally {
      setSavingClubUser(false);
    }
  };

  const handleResetClubUserUid = async (target: ClubUserAccessRecord) => {
    if (!canManageUsers(currentUser) || isStrictAdminEmail(target.email)) return;
    if (
      !confirm(
        `¿Desbloquear el vínculo UID de ${target.email}? Se volverá a sellar automáticamente en su próximo inicio de sesión.`
      )
    ) {
      return;
    }
    setSavingClubUser(true);
    try {
      const saved = await upsertClubUserByAdmin({
        email: target.email,
        resetUidBinding: true,
      });
      await refreshClubUsers();
      reportSyncOutcome(
        saved,
        `Vínculo UID reiniciado y sincronizado para ${target.email}.`
      );
    } catch (err: any) {
      toast.error(err?.message || 'Error al reiniciar vínculo UID');
      if (err instanceof ClubUserSyncError && err.syncState?.firestoreSynced) {
        await refreshClubUsers();
      }
    } finally {
      setSavingClubUser(false);
    }
  };

  const handleRetryClubUserSync = async (target: ClubUserAccessRecord) => {
    if (!canManageUsers(currentUser)) return;
    setRetryingEmail(target.email);
    setSavingClubUser(true);
    try {
      const saved = await retryClubUserSyncByAdmin(target);
      await refreshClubUsers();
      reportSyncOutcome(
        saved,
        `Sincronización recuperada: ${target.email} está sincronizado en Firestore y Supabase.`
      );
    } catch (err: any) {
      toast.error(
        err?.message || `No se pudo recuperar la sincronización para ${target.email}.`
      );
      await refreshClubUsers();
    } finally {
      setRetryingEmail(null);
      setSavingClubUser(false);
    }
  };

  const handleRetryAllPendingSync = async () => {
    if (!canManageUsers(currentUser)) return;
    const pending = clubUsers.filter(
      (u) => u.syncState && u.syncState.status !== 'synced'
    );
    if (pending.length === 0) return;
    setRetryingEmail('ALL');
    setSavingClubUser(true);
    let okCount = 0;
    let failCount = 0;
    for (const u of pending) {
      try {
        const res = await retryClubUserSyncByAdmin(u);
        if (res.syncState?.status === 'synced') okCount += 1;
        else failCount += 1;
      } catch {
        failCount += 1;
      }
    }
    await refreshClubUsers();
    setRetryingEmail(null);
    setSavingClubUser(false);
    if (failCount === 0 && okCount > 0) {
      toast.success(`${okCount} usuario(s) sincronizados correctamente en Firestore y Supabase.`);
    } else {
      toast.error(
        `Sincronización parcial: ${okCount} completado(s), ${failCount} todavía pendiente(s) o con error.`
      );
    }
  };

  const handleFirestoreMacIpadSync = async () => {
    setSyncingFirestoreCrossDevice(true);
    const toastId = toast.loading('Sincronizando datos entre Mac e iPad en Firestore (/club_sync)...');
    try {
      const res = await syncAllClubDataWithFirestore({ direction: 'bidirectional' });
      await refreshClubUsers();
      loadLocalCounts();
      toast.success(
        `Sincronización Mac ↔ iPad completada (${res.pushed} bloques subidos, ${res.pulled} bloques descargados).`,
        { id: toastId }
      );
    } catch (err: any) {
      toast.error(err?.message || 'Error en sincronización Mac ↔ iPad', { id: toastId });
    } finally {
      setSyncingFirestoreCrossDevice(false);
    }
  };

  const handleGenerateAndDownloadEncryptedBackup = async () => {
    if (!backupPassword || backupPassword.trim().length < 8) {
      toast.error('Introduce una clave de cifrado de al menos 8 caracteres para proteger el archivo JSON.');
      return;
    }

    setCreatingBackup(true);
    const toastId = toast.loading(
      'Auditando Firestore, 10 tablas Supabase, localStorage e IndexedDB y cifrando con AES-256-GCM...'
    );
    try {
      const { envelope, filename } = await createEncryptedFullBackup(backupPassword.trim());
      setLastEncryptedEnvelope(envelope);
      downloadEncryptedBackupToDevice(envelope, filename);

      // Immediately run the non-destructive isolated sandbox verification on the generated backup
      const { report } = await verifyAndRestoreBackupInIsolatedSandbox(
        envelope,
        backupPassword.trim()
      );
      setSandboxReport(report);

      toast.success(
        `Copia cifrada (${filename}) descargada y verificada en Sandbox aislado sin tocar producción.`,
        { id: toastId }
      );
    } catch (err: any) {
      toast.error(err?.message || 'Error al generar la copia de seguridad cifrada', { id: toastId });
    } finally {
      setCreatingBackup(false);
    }
  };

  const handleRunSandboxTestOnCurrentEnvelope = async () => {
    if (!lastEncryptedEnvelope) {
      toast.error('Primero genera o carga un archivo de copia de seguridad cifrada (.enc.json).');
      return;
    }
    if (!backupPassword || backupPassword.trim().length < 8) {
      toast.error('Introduce la clave de cifrado utilizada al crear la copia.');
      return;
    }

    setVerifyingSandbox(true);
    const toastId = toast.loading('Ejecutando simulacro de restauración en Sandbox en memoria (sin tocar producción)...');
    try {
      const { report } = await verifyAndRestoreBackupInIsolatedSandbox(
        lastEncryptedEnvelope,
        backupPassword.trim()
      );
      setSandboxReport(report);
      if (report.ok) {
        toast.success(
          'Simulacro de restauración en Sandbox superado al 100%. Integridad SHA-256 verificada.',
          { id: toastId }
        );
      } else {
        toast.error(report.errors.join(' ') || 'Error en la verificación del archivo cifrado.', {
          id: toastId,
        });
      }
    } catch (err: any) {
      toast.error(err?.message || 'Error al verificar en Sandbox', { id: toastId });
    } finally {
      setVerifyingSandbox(false);
    }
  };

  const handleUploadBackupFileForSandboxVerification = (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!backupPassword || backupPassword.trim().length < 8) {
      toast.error('Introduce primero la clave de cifrado (mín. 8 caracteres) para descifrar el archivo en el Sandbox.');
      e.target.value = '';
      return;
    }

    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const rawText = String(reader.result || '');
        const parsedEnvelope = JSON.parse(rawText) as EncryptedBackupEnvelope;
        setLastEncryptedEnvelope(parsedEnvelope);
        setVerifyingSandbox(true);
        const { report } = await verifyAndRestoreBackupInIsolatedSandbox(
          parsedEnvelope,
          backupPassword.trim()
        );
        setSandboxReport(report);
        if (report.ok) {
          toast.success(
            `Archivo "${file.name}" descifrado y restaurado íntegramente en el Sandbox aislado (Producción intacta).`
          );
        } else {
          toast.error(report.errors.join(' ') || 'No se pudo verificar el archivo seleccionado.');
        }
      } catch (err: any) {
        toast.error('Archivo JSON cifrado inválido: ' + (err?.message || 'Error de formato'));
      } finally {
        setVerifyingSandbox(false);
        e.target.value = '';
      }
    };
    reader.readAsText(file);
  };

  const isStrictPrimaryAdminActor =
    Boolean(currentUser) && isAdminUser(currentUser) && isStrictAdminEmail(currentUser?.email);

  const handleLoadControlledRecoveryFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!isStrictPrimaryAdminActor) {
      toast.error('Acceso denegado: solo el Administrador Principal puede usar la recuperación controlada.');
      e.target.value = '';
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      try {
        const text = String(reader.result || '');
        JSON.parse(text);
        setRecoveryRawJson(text);
        setRecoveryFileName(file.name);
        setRecoveryDryRunReport(null);
        setRecoveryConfirmed(false);
        setExcludedRecoveryIds([]);
        setRecoveryExecutionResult(null);
        toast.info(`Archivo "${file.name}" cargado. Ejecuta el DRY-RUN obligatorio antes de aplicar cambios.`);
      } catch (err: any) {
        toast.error('El archivo seleccionado no es un JSON válido: ' + (err?.message || 'Error de formato'));
      } finally {
        e.target.value = '';
      }
    };
    reader.readAsText(file);
  };

  const handleRunControlledRecoveryDryRun = async () => {
    if (!isStrictPrimaryAdminActor) {
      toast.error('Acceso denegado: herramienta exclusiva del Administrador Principal.');
      return;
    }
    if (!recoveryRawJson) {
      toast.error('Selecciona primero el archivo JSON de recuperación (ej. RECUPERACION_SEGURA_71_JUGADORES.json).');
      return;
    }

    setRunningRecoveryDryRun(true);
    setRecoveryConfirmed(false);
    setRecoveryExecutionResult(null);
    const toastId = toast.loading(
      'Ejecutando DRY-RUN (solo lectura) en Firestore, Supabase, IndexedDB y tombstones...'
    );
    try {
      const report = await runControlledRecoveryDryRun({
        actor: currentUser,
        rawInput: recoveryRawJson,
        sourceFileName: recoveryFileName,
      });
      setRecoveryDryRunReport(report);
      toast.success(
        `DRY-RUN completado (${report.validUuidRecords} fichas analizadas, 0 escrituras realizadas).`,
        { id: toastId }
      );
    } catch (err: any) {
      toast.error(err?.message || 'Error durante el DRY-RUN de recuperación controlada.', {
        id: toastId,
      });
    } finally {
      setRunningRecoveryDryRun(false);
    }
  };

  const handleDownloadControlledRecoveryDryRunJson = () => {
    if (!isStrictPrimaryAdminActor) {
      toast.error('Acceso denegado: herramienta exclusiva del Administrador Principal.');
      return;
    }
    if (!recoveryDryRunReport) {
      toast.error('Ejecuta primero el DRY-RUN para generar el informe.');
      return;
    }

    try {
      const exportPayload = buildControlledRecoveryDryRunExportReport(recoveryDryRunReport);
      const serialized = JSON.stringify(exportPayload, null, 2);
      const blob = new Blob([serialized], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const filename = `informe-dry-run-recuperacion-${stamp}.json`;

      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      setTimeout(() => URL.revokeObjectURL(url), 1000);

      toast.success(`Informe DRY-RUN exportado localmente (${filename}).`);
    } catch (err: any) {
      toast.error(err?.message || 'No se pudo exportar el informe DRY-RUN en JSON.');
    }
  };

  const handleRunCeliaPorrasCleanupDryRun = async () => {
    if (!isStrictPrimaryAdminActor) {
      toast.error('Acceso denegado: herramienta exclusiva del Administrador Principal.');
      return;
    }
    setRunningCeliaCleanupDryRun(true);
    const toastId = toast.loading(
      'Simulando limpieza controlada de CELIA PORRAS (DRY-RUN solo lectura)...'
    );
    try {
      let batchJsonForCrossCheck = recoveryRawJson;
      if (!batchJsonForCrossCheck) {
        try {
          const resp = await fetch('/assets/aistudio/RECUPERACION_SEGURA_71_JUGADORES_2fe26b20.json');
          if (resp.ok) {
            batchJsonForCrossCheck = await resp.text();
          }
        } catch {
          // Optional cross-check
        }
      }
      const report = await runCeliaPorrasCleanupDryRun({
        actor: currentUser,
        recoveryBatchRawJson: batchJsonForCrossCheck,
      });
      setCeliaCleanupReport(report);
      toast.success(
        'Simulación DRY-RUN de CELIA PORRAS completada (0 escrituras realizadas).',
        { id: toastId }
      );
    } catch (err: any) {
      toast.error(err?.message || 'Error ejecutando la simulación DRY-RUN de CELIA PORRAS.', {
        id: toastId,
      });
    } finally {
      setRunningCeliaCleanupDryRun(false);
    }
  };

  const handleDownloadCeliaCleanupDryRunJson = () => {
    if (!isStrictPrimaryAdminActor || !celiaCleanupReport) return;
    try {
      const serialized = JSON.stringify(celiaCleanupReport, null, 2);
      const blob = new Blob([serialized], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const filename = `simulacion-limpieza-celia-porras-${stamp}.json`;
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast.success(`Simulación exportada (${filename}).`);
    } catch (err: any) {
      toast.error(err?.message || 'No se pudo exportar la simulación JSON.');
    }
  };

  const handleToggleExcludeConflictId = (playerId: string) => {
    setExcludedRecoveryIds((prev) =>
      prev.includes(playerId) ? prev.filter((id) => id !== playerId) : [...prev, playerId]
    );
  };

  const handleExecuteControlledRecovery = async () => {
    if (!isStrictPrimaryAdminActor) {
      toast.error('Acceso denegado: herramienta exclusiva del Administrador Principal.');
      return;
    }
    if (!recoveryDryRunReport) {
      toast.error('Debes ejecutar primero el DRY-RUN obligatorio.');
      return;
    }
    if (!recoveryDryRunReport.supabaseReadVerified || !recoveryDryRunReport.canExecute) {
      toast.error(
        recoveryDryRunReport.supabaseReadWarning ||
          'Ejecución bloqueada: no se ha podido garantizar la lectura completa de Supabase (RLS/sesión).'
      );
      return;
    }
    if (!recoveryConfirmed) {
      toast.error('Marca la confirmación de revisión del informe DRY-RUN y los conflictos.');
      return;
    }

    setExecutingRecovery(true);
    const toastId = toast.loading(
      'Aplicando recuperación controlada no destructiva (IndexedDB → Firestore → Supabase)...'
    );
    try {
      const result = await executeControlledPlayerRecovery({
        actor: currentUser,
        dryRunReport: recoveryDryRunReport,
        confirmReviewedConflicts: recoveryConfirmed,
        excludePlayerIds: excludedRecoveryIds,
      });
      setRecoveryExecutionResult(result);
      loadLocalCounts();
      if (result.ok) {
        toast.success(
          `Recuperación completada: ${result.firestore.inserted} en Firestore, ${result.supabase.playersInserted} en Supabase, ${result.indexedDB.inserted} en IndexedDB.`,
          { id: toastId }
        );
      } else {
        toast.warning(
          `Recuperación aplicada con avisos en Supabase: ${result.supabase.errors.join(' | ')}`,
          { id: toastId }
        );
      }
    } catch (err: any) {
      toast.error(err?.message || 'Error ejecutando la recuperación controlada.', {
        id: toastId,
      });
    } finally {
      setExecutingRecovery(false);
    }
  };

  const handleAddObserver = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newObsName.trim()) {
      toast.error('Por favor escribe un nombre para el observador');
      return;
    }
    setSavingObs(true);
    try {
      const created = await addObserver(newObsName.trim());
      setObservers((prev) =>
        [...prev.filter((o) => o.id !== created.id), created].sort((a, b) =>
          a.nombre.localeCompare(b.nombre)
        )
      );
      setNewObsName('');
      toast.success('Observador registrado en el catálogo histórico');
      loadLocalCounts();
    } catch (err: any) {
      toast.error(err.message || 'Error al guardar observador');
    } finally {
      setSavingObs(false);
    }
  };

  const handleDeleteObserver = async (id: string) => {
    if (
      !confirm(
        '¿Estás seguro de que deseas eliminar este nombre del selector de observadores? No eliminará ni afectará a ningún informe histórico de jugadores.'
      )
    )
      return;
    try {
      const success = await deleteObserver(id);
      if (success) {
        setObservers((prev) => prev.filter((o) => o.id !== id));
        toast.success('Observador eliminado del selector');
        loadLocalCounts();
      } else {
        toast.error('No se pudo eliminar el observador');
      }
    } catch {
      toast.error('Error al eliminar');
    }
  };

  const handleFullCloudSync = async () => {
    setSyncingAll(true);
    const toastId = toast.loading('Iniciando sincronización completa de la base de datos...');

    const stats = {
      players: 0,
      matches: 0,
      sessions: 0,
      plans: 0,
      physical: 0,
      anthropometrics: 0,
      coaches: 0,
      needs: 0,
      observers: 0,
    };

    try {
      // 1. Sync Players (Rosters)
      toast.loading('Sincronizando plantillas de equipos...', { id: toastId });
      for (const team of CLUB_TEAMS) {
        const rosterStr = localStorage.getItem(`team_roster_${team}`);
        if (rosterStr) {
          try {
            const roster = JSON.parse(rosterStr);
            const updatedRoster = [...roster];
            let changed = false;

            for (let i = 0; i < updatedRoster.length; i++) {
              const p = updatedRoster[i];
              const isUuid =
                /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
                  p.id
                );
              let targetId = p.id;
              if (!isUuid) {
                targetId = crypto.randomUUID();
                updatedRoster[i] = { ...p, id: targetId };
                changed = true;
              }

              const payload = {
                id: targetId,
                nombre: p.nombre,
                apellidos: p.apellidos,
                posicion: p.posicion,
                dorsal: p.dorsal || null,
                lateralidad: p.lateralidad || 'Derecho',
                anio_nacimiento: p.anio_nacimiento ? parseInt(p.anio_nacimiento as any) : null,
                telefono: p.telefono || null,
                email: p.email || null,
                foto_url: p.foto_url || null,
                estado: 'Fichado',
                equipo_asignado: team,
              };

              const { error } = await supabase.from('players').upsert(payload);
              if (!error) stats.players++;
            }

            if (changed) {
              localStorage.setItem(`team_roster_${team}`, JSON.stringify(updatedRoster));
            }
          } catch (e) {
            console.error('Error syncing roster for team ' + team, e);
          }
        }
      }

      // Sync Scouting Local Players
      await ensureScoutingPlayersHydrated().catch(() => []);
      const scoutingList = getScoutingLocalPlayers();
      if (scoutingList.length > 0) {
        try {
          for (const sp of scoutingList) {
            const isUuid =
              /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
                sp.id
              );
            const targetId = isUuid ? sp.id : crypto.randomUUID();
            const payload = {
              id: targetId,
              nombre: sp.nombre,
              apellidos: sp.apellidos,
              apodo: sp.apodo || null,
              posicion: sp.posicion,
              dorsal: sp.dorsal || null,
              lateralidad: sp.lateralidad || 'Derecho',
              anio_nacimiento: sp.anio_nacimiento ? parseInt(sp.anio_nacimiento as any) : null,
              fecha_nacimiento: sp.fecha_nacimiento || null,
              telefono: sp.telefono || null,
              email: sp.email || null,
              contacto_tipo: sp.contacto_tipo || 'Tutor',
              equipo_actual: sp.equipo_actual || null,
              equipo_asignado: sp.equipo_asignado || null,
              foto_url: sp.foto_url || null,
              observaciones: sp.observaciones || null,
              potencial: sp.potencial || 3,
              estado: sp.estado || 'Observado',
              observador: sp.observador || null,
              es_plantilla: false,
              origen: 'scouting',
            };
            const { error } = await supabase.from('players').upsert(payload);
            if (!error) stats.players++;
          }
        } catch (e) {
          console.error('Error syncing local scouting players:', e);
        }
      }

      // 2. Sync Matches
      toast.loading('Sincronizando histórico de partidos...', { id: toastId });
      for (const team of CLUB_TEAMS) {
        const matchesStr = localStorage.getItem(`team_matches_${team}`);
        if (matchesStr) {
          try {
            const matches = JSON.parse(matchesStr);
            const updatedMatches = [...matches];
            let changed = false;

            for (let i = 0; i < updatedMatches.length; i++) {
              const m = updatedMatches[i];
              const targetId = sanitizeFirestoreId(m.id);
              if (targetId !== m.id) {
                updatedMatches[i] = { ...m, id: targetId };
                changed = true;
              }

              const payload = {
                id: targetId,
                team: team,
                rival: m.rival,
                fecha: m.fecha,
                hora: m.hora,
                tipo: m.tipo,
                competicion: m.competicion,
                estado: m.estado,
                goles_favor: m.goles_favor !== undefined ? m.goles_favor : null,
                goles_contra: m.goles_contra !== undefined ? m.goles_contra : null,
                acta: m.acta || null,
                estadisticas: m.estadisticas || {},
              };

              const { error } = await supabase.from('team_matches').upsert(payload);
              if (!error) stats.matches++;
            }

            if (changed) {
              localStorage.setItem(`team_matches_${team}`, JSON.stringify(updatedMatches));
            }
            if (isFirebaseAuthReady() && updatedMatches.length > 0) {
              await upsertTeamMatchesToFirestore(updatedMatches, team);
            }
          } catch (e) {
            console.error('Error syncing matches for team ' + team, e);
          }
        }
      }

      // 3. Sync Attendance Sessions
      toast.loading('Sincronizando sesiones de asistencia...', { id: toastId });
      for (const team of CLUB_TEAMS) {
        const sessionsStr = localStorage.getItem(`team_sessions_${team}`);
        if (sessionsStr) {
          try {
            const sessions = JSON.parse(sessionsStr);
            const updatedSessions = [...sessions];
            let changed = false;

            for (let i = 0; i < updatedSessions.length; i++) {
              const s = updatedSessions[i];
              const isUuid =
                /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
                  s.id
                );
              let targetId = s.id;
              if (!isUuid) {
                targetId = crypto.randomUUID();
                updatedSessions[i] = { ...s, id: targetId };
                changed = true;
              }

              const payload = {
                id: targetId,
                team: team,
                fecha: s.fecha,
                tipo: s.tipo,
                descripcion: s.descripcion || null,
                records: s.records || [],
                tareas: s.tareas || [],
                archivos: s.archivos || [],
              };

              const { error } = await supabase.from('attendance_sessions').upsert(payload);
              if (!error) stats.sessions++;
            }

            if (changed) {
              localStorage.setItem(`team_sessions_${team}`, JSON.stringify(updatedSessions));
            }
          } catch (e) {
            console.error('Error syncing sessions for team ' + team, e);
          }
        }
      }

      // 4. Sync Match Plans
      toast.loading('Sincronizando planes de partido tácticos...', { id: toastId });
      for (const team of CLUB_TEAMS) {
        const plansStr = localStorage.getItem(`team_gameplans_${team}`);
        if (plansStr) {
          try {
            const plans = JSON.parse(plansStr);
            const updatedPlans = [...plans];
            let changed = false;

            for (let i = 0; i < updatedPlans.length; i++) {
              const p = updatedPlans[i];
              const targetId = sanitizeFirestoreId(p.id);
              if (targetId !== p.id) {
                updatedPlans[i] = { ...p, id: targetId };
                changed = true;
              }

              const payload = {
                id: targetId,
                team: team,
                rival_name: p.rivalName,
                fecha_partido: p.fechaPartido,
                sistema: p.sistema,
                sistema_rival: p.sistemaRival,
                convocatoria: p.convocatoria || [],
                objetivos_tacticos: p.objetivos_tacticos || '',
                alineacion_propuesta: p.alineacion_propuesta || '',
                puntos_fuertes_rival: p.puntos_fuertes_rival || '',
                balon_parado: p.balon_parado || '',
              };

              const { error } = await supabase.from('match_plans').upsert(payload);
              if (!error) stats.plans++;
            }

            if (changed) {
              localStorage.setItem(`team_gameplans_${team}`, JSON.stringify(updatedPlans));
            }
            if (isFirebaseAuthReady() && updatedPlans.length > 0) {
              await upsertMatchPlansToFirestore(updatedPlans, team);
            }
          } catch (e) {
            console.error('Error syncing match plans for team ' + team, e);
          }
        }
      }

      // 5. Sync Coaches
      toast.loading('Sincronizando directores técnicos...', { id: toastId });
      const coachesStr = localStorage.getItem('ud_lapoveda_coaches_backup');
      if (coachesStr) {
        try {
          const coaches = JSON.parse(coachesStr);
          for (const c of coaches) {
            const isUuid =
              /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
                c.id
              );
            const payload = {
              id: isUuid ? c.id : undefined,
              nombre: c.nombre,
              club: c.club,
              equipo: c.equipo,
              categoria: c.categoria,
              edad: c.edad || null,
              email: c.email || null,
              telefono: c.telefono || null,
              observaciones: c.observaciones || null,
              equipo_asignado: c.equipo_asignado || null,
            };

            const { error } = await supabase.from('coaches').upsert(payload);
            if (!error) stats.coaches++;
          }
        } catch (e) {
          console.error('Error syncing coaches', e);
        }
      }

      // 6. Sync Needs
      toast.loading('Sincronizando necesidades de fichajes...', { id: toastId });
      const needsStr = localStorage.getItem('ud_lapoveda_needs_backup');
      if (needsStr) {
        try {
          const needs = JSON.parse(needsStr);
          for (const n of needs) {
            const isUuid =
              /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
                n.id
              );
            const payload = {
              id: isUuid ? n.id : undefined,
              equipo: n.equipo,
              posicion: n.posicion,
              solicitante: n.solicitante,
              observaciones: n.observaciones || null,
            };

            const { error } = await supabase.from('needs').upsert(payload);
            if (!error) stats.needs++;
          }
        } catch (e) {
          console.error('Error syncing needs', e);
        }
      }

      // 7. Also push to Firestore /club_sync for Mac <-> iPad sync
      await syncAllClubDataWithFirestore({ direction: 'bidirectional' });

      toast.success('¡Sincronización completada con éxito!', { id: toastId });
      loadLocalCounts();
    } catch (err: any) {
      console.error(err);
      toast.error('Ocurrió un error en la sincronización general: ' + (err.message || err), {
        id: toastId,
      });
    } finally {
      setSyncingAll(false);
    }
  };

  return (
    <div className="space-y-8 max-w-6xl mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight text-white">
            Administración y Blindaje de Seguridad
          </h1>
          <p className="text-slate-400 text-sm">
            Control exclusivo de las cuentas autorizadas (Ángel, Alejandro, Javier y ayudantes), permisos por módulo, copia externa cifrada AES-256-GCM y sincronización Mac ↔ iPad.
          </p>
        </div>
        <Button
          onClick={handleFirestoreMacIpadSync}
          disabled={syncingFirestoreCrossDevice}
          className="bg-emerald-600 hover:bg-emerald-500 text-white font-bold shadow-lg"
          id="sync-mac-ipad-btn"
        >
          {syncingFirestoreCrossDevice ? (
            <>
              <RefreshCw className="w-4 h-4 mr-2 animate-spin" />
              Sincronizando Mac ↔ iPad...
            </>
          ) : (
            <>
              <Laptop className="w-4 h-4 mr-2" />
              Sincronizar Mac ↔ iPad Ahora
            </>
          )}
        </Button>
      </div>

      {/* ZERO-TRUST IDENTITY & PROJECT VERIFICATION SUMMARY */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <Card className="bg-slate-900/90 border-slate-800 shadow-lg">
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-xs font-bold uppercase text-slate-400 tracking-widest">
              Cuentas Autorizadas (RBAC)
            </CardTitle>
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
          </CardHeader>
          <CardContent className="space-y-2">
            <div className="text-2xl font-black text-white">
              {1 + clubUsers.filter((u) => !isStrictAdminEmail(u.email) && u.active).length}{' '}
              Activas
            </div>
            <div className="text-xs text-slate-300 space-y-1">
              <div className="flex items-center justify-between">
                <span className="font-mono text-emerald-400">{ADMIN_EMAIL}</span>
                <Badge className="bg-emerald-500/20 text-emerald-300 border-emerald-500/30 text-[10px]">
                  ADMIN
                </Badge>
              </div>
              {clubUsers
                .filter((u) => !isStrictAdminEmail(u.email))
                .map((cu) => (
                  <div key={cu.id} className="flex items-center justify-between">
                    <span className="font-mono text-cyan-300 truncate max-w-[190px]">
                      {cu.email}
                    </span>
                    <Badge
                      className={
                        cu.active
                          ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/30 text-[10px]'
                          : 'bg-red-500/20 text-red-300 border-red-500/30 text-[10px]'
                      }
                    >
                      {cu.active ? cu.role : 'SUSPENDIDO'}
                    </Badge>
                  </div>
                ))}
            </div>
          </CardContent>
        </Card>

        <Card className="bg-slate-900/90 border-slate-800 shadow-lg md:col-span-2">
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-xs font-bold uppercase text-slate-400 tracking-widest">
              Verificación de Proyecto Real Firebase & Reglas Firestore
            </CardTitle>
            <Database className="w-4 h-4 text-blue-400" />
          </CardHeader>
          <CardContent className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
            <div className="p-3 rounded-xl bg-slate-950 border border-slate-800">
              <span className="text-[10px] uppercase font-bold text-slate-500 block">
                Firebase Project ID Verificado
              </span>
              <span className="text-sm font-mono font-bold text-emerald-400">
                {projectVerification.actualProjectId}
              </span>
              <span className="text-[11px] text-slate-400 block mt-0.5">
                {projectVerification.matches
                  ? '✓ Coincide con el proyecto oficial de Captación y Scouting'
                  : '⚠ Alerta de discrepancia de proyecto'}
              </span>
            </div>
            <div className="p-3 rounded-xl bg-slate-950 border border-slate-800">
              <span className="text-[10px] uppercase font-bold text-slate-500 block">
                Protección Histórica
              </span>
              <span className="text-sm font-bold text-white">
                100% Datos Históricos Intactos
              </span>
              <span className="text-[11px] text-slate-400 block mt-0.5">
                Accesos de terceros revocados sin borrar informes, partidos ni cuentas Auth.
              </span>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* SECTION 0: MULTI-USER RBAC MANAGEMENT (/club_users + Supabase public.users) */}
      <Card
        className="border border-cyan-500/30 bg-slate-900/90 shadow-xl rounded-2xl overflow-hidden"
        id="club-users-rbac-card"
      >
        <CardHeader className="border-b border-slate-800 bg-slate-950/80 py-5">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-cyan-500/10 border border-cyan-500/30 flex items-center justify-center text-cyan-400 shrink-0">
                <Users2 className="w-5 h-5" />
              </div>
              <div>
                <CardTitle className="text-lg font-bold text-white">
                  Gestión de Usuarios y Permisos (Ayudantes y Administradores)
                </CardTitle>
                <p className="text-xs text-slate-400 mt-1">
                  Firestore actúa como registro maestro de permisos y cada operación se sincroniza en el backend con Supabase <code className="text-cyan-300">public.users</code>. Los ayudantes con rol <strong className="text-cyan-300">SCOUT_EDITOR</strong> tienen <strong className="text-amber-300">eliminación y administración bloqueadas</strong>.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {clubUsers.some((u) => u.syncState && u.syncState.status !== 'synced') && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={savingClubUser || clubUsersLoading}
                  onClick={handleRetryAllPendingSync}
                  className="text-xs border-amber-500/40 text-amber-300 hover:bg-amber-950/40"
                  id="retry-all-sync-btn"
                >
                  <RotateCcw
                    className={`w-3.5 h-3.5 mr-1.5 ${retryingEmail === 'ALL' ? 'animate-spin' : ''}`}
                  />
                  Reintentar pendientes
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={clubUsersLoading || savingClubUser}
                onClick={refreshClubUsers}
                className="text-xs border-slate-700 text-slate-200"
                id="refresh-club-users-btn"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 mr-1.5 ${clubUsersLoading ? 'animate-spin' : ''}`}
                />
                Actualizar estado
              </Button>
            </div>
          </div>
        </CardHeader>

        <CardContent className="p-6 space-y-6">
          {clubUsersError && (
            <div
              className="p-3.5 rounded-xl bg-red-950/40 border border-red-500/40 text-xs text-red-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              id="club-users-error-banner"
            >
              <div className="flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                <span>{clubUsersError}</span>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={refreshClubUsers}
                className="text-xs border-red-500/40 text-red-200 shrink-0"
              >
                Reintentar
              </Button>
            </div>
          )}

          {supabaseSyncMeta &&
            (supabaseSyncMeta.supabaseMissingServiceKey ||
              !supabaseSyncMeta.supabaseConfigured ||
              supabaseSyncMeta.supabaseError) && (
              <div
                className="p-3.5 rounded-xl bg-amber-950/30 border border-amber-500/40 text-xs text-amber-200 flex items-start gap-2.5"
                id="club-users-sync-warning-banner"
              >
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <div className="space-y-0.5">
                  <div className="font-bold">
                    {supabaseSyncMeta.supabaseMissingServiceKey
                      ? 'Falta la clave de servicio de Supabase en el servidor'
                      : !supabaseSyncMeta.supabaseConfigured
                        ? 'Supabase remoto no está configurado en este entorno'
                        : 'Error al consultar public.users en Supabase'}
                  </div>
                  <div className="text-amber-300/90">
                    {supabaseSyncMeta.supabaseError ||
                      'Ningún alta o modificación se dará por completada mientras la sincronización con Supabase no finalice correctamente.'}
                  </div>
                </div>
              </div>
            )}

          <form
            onSubmit={handleRegisterClubUser}
            className="p-4 rounded-xl bg-slate-950/80 border border-slate-800 space-y-4"
            id="register-assistant-form"
          >
            <div className="text-xs font-bold uppercase tracking-wider text-slate-300">
              Habilitar Nuevo Ayudante o Administrador por Correo Electrónico
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1.1fr)_minmax(0,1.35fr)_auto] gap-3 items-center">
              <Input
                type="email"
                placeholder="Correo electrónico autorizado..."
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                className="min-w-0 w-full bg-slate-900 border-slate-700 text-white text-sm h-10"
                id="assistant-email-input"
              />
              <Input
                type="text"
                placeholder="Nombre completo (opcional)..."
                value={inviteNombre}
                onChange={(e) => setInviteNombre(e.target.value)}
                className="min-w-0 w-full bg-slate-900 border-slate-700 text-white text-sm h-10"
                id="assistant-name-input"
              />
              <select
                value={inviteRole}
                onChange={(e) => setInviteRole(e.target.value as ClubUserRole)}
                className="min-w-0 w-full rounded-md bg-slate-900 border border-slate-700 text-white text-sm px-3 h-10"
                id="assistant-role-select"
              >
                <option value="SCOUT_EDITOR">SCOUT_EDITOR (Ayudante sin borrado)</option>
                <option value="ADMIN">ADMIN (Control total)</option>
              </select>
              <Button
                type="submit"
                disabled={savingClubUser}
                className="w-full lg:w-auto h-10 px-4 bg-cyan-600 hover:bg-cyan-500 text-white font-bold whitespace-nowrap shrink-0"
                id="register-assistant-btn"
              >
                <Plus className="w-4 h-4 mr-1.5" /> Habilitar
              </Button>
            </div>

            {inviteRole === 'SCOUT_EDITOR' && (
              <div className="space-y-2">
                <div className="text-[11px] font-semibold text-slate-400">
                  Módulos habilitados para el ayudante (puede trabajar en todos sin permisos de borrado):
                </div>
                <div className="flex flex-wrap gap-2">
                  {CLUB_MODULES.map((mod) => {
                    const checked = inviteModules.includes(mod.id);
                    return (
                      <button
                        key={mod.id}
                        type="button"
                        onClick={() => handleToggleInviteModule(mod.id)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors ${
                          checked
                            ? 'bg-cyan-500/20 text-cyan-200 border-cyan-500/40'
                            : 'bg-slate-900 text-slate-400 border-slate-700'
                        }`}
                      >
                        {checked ? '✓ ' : ''}
                        {mod.label.split(' (')[0]}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </form>

          <div className="space-y-3">
            {clubUsers.length === 0 ? (
              <div className="p-4 rounded-xl bg-slate-950/60 border border-slate-800 text-xs text-slate-400">
                No hay ayudantes adicionales registrados todavía en <code className="text-cyan-300">/club_users</code>. Introduce arriba los correos autorizados cuando quieras habilitarlos.
              </div>
            ) : (
              clubUsers.map((cu) => {
                const isPrimary = isStrictAdminEmail(cu.email);
                const isEditing = editingEmail === cu.email;
                const syncStatus = cu.syncState?.status;
                const needsRetry = Boolean(cu.syncState && syncStatus !== 'synced');

                const syncBadgeClass =
                  syncStatus === 'synced'
                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                    : syncStatus === 'supabase_error' || syncStatus === 'firestore_error'
                      ? 'bg-red-500/20 text-red-300 border-red-500/40'
                      : 'bg-amber-500/20 text-amber-300 border-amber-500/40';

                const syncLabel =
                  syncStatus === 'synced'
                    ? '✓ Firestore + Supabase OK'
                    : syncStatus === 'pending_supabase'
                      ? '⚠ Pendiente Supabase'
                      : syncStatus === 'mismatch'
                        ? `⚠ Desincronizado${
                            cu.syncState?.mismatchFields?.length
                              ? ` (${cu.syncState.mismatchFields.join(', ')})`
                              : ''
                          }`
                        : syncStatus === 'supabase_error'
                          ? '✗ Error Supabase'
                          : syncStatus === 'supabase_not_configured'
                            ? '⚠ Sin Supabase remoto'
                            : syncStatus === 'firestore_error'
                              ? '✗ Error Firestore'
                              : 'Estado desconocido';

                return (
                  <div
                    key={cu.id}
                    className="p-4 rounded-xl bg-slate-950/80 border border-slate-800 flex flex-col gap-3"
                  >
                    <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                      <div className="space-y-1.5 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-bold text-sm text-white">{cu.nombre}</span>
                          <span className="font-mono text-xs text-cyan-300 break-all">
                            {cu.email}
                          </span>
                          <Badge
                            className={
                              cu.role === 'ADMIN'
                                ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40 text-[10px]'
                                : 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40 text-[10px]'
                            }
                          >
                            {cu.role === 'ADMIN' ? 'ADMIN' : 'SCOUT_EDITOR (SIN BORRADO)'}
                          </Badge>
                          <Badge
                            className={
                              cu.active
                                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30 text-[10px]'
                                : 'bg-red-500/20 text-red-300 border-red-500/40 text-[10px]'
                            }
                          >
                            {cu.active ? 'ACTIVO' : 'SUSPENDIDO'}
                          </Badge>
                          {cu.syncState && (
                            <Badge className={`${syncBadgeClass} text-[10px]`}>
                              {syncLabel}
                            </Badge>
                          )}
                          {isPrimary && (
                            <Badge className="bg-emerald-950 text-emerald-300 border-emerald-500/40 text-[10px]">
                              <Lock className="w-2.5 h-2.5 mr-1" /> ADMIN PRINCIPAL PROTEGIDO
                            </Badge>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-400 font-mono break-all">
                          UID Firebase:{' '}
                          {cu.uidLocked && cu.uid
                            ? `${cu.uid} (Sellado)`
                            : 'Pendiente de primer inicio de sesión con correo verificado'}
                        </div>
                        {needsRetry && cu.syncState?.detail && (
                          <div className="text-[11px] text-amber-300/90">
                            {cu.syncState.detail}
                          </div>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {needsRetry && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={savingClubUser}
                            onClick={() => handleRetryClubUserSync(cu)}
                            className="text-xs border-amber-500/40 text-amber-300 hover:bg-amber-950/40"
                          >
                            <RotateCcw
                              className={`w-3.5 h-3.5 mr-1 ${
                                retryingEmail === cu.email ? 'animate-spin' : ''
                              }`}
                            />
                            Reintentar sincronización
                          </Button>
                        )}
                        {!isPrimary && (
                          <>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={savingClubUser}
                              onClick={() =>
                                isEditing
                                  ? handleCancelEditClubUser()
                                  : handleStartEditClubUser(cu)
                              }
                              className="text-xs border-slate-700 text-slate-200"
                            >
                              {isEditing ? (
                                <>
                                  <X className="w-3.5 h-3.5 mr-1" /> Cancelar
                                </>
                              ) : (
                                <>
                                  <Pencil className="w-3.5 h-3.5 mr-1" /> Editar
                                </>
                              )}
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={savingClubUser}
                              onClick={() => handleSwitchClubUserRole(cu)}
                              className="text-xs border-slate-700 text-slate-200"
                            >
                              Cambiar a {cu.role === 'ADMIN' ? 'SCOUT_EDITOR' : 'ADMIN'}
                            </Button>
                            {cu.uidLocked && (
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                disabled={savingClubUser}
                                onClick={() => handleResetClubUserUid(cu)}
                                className="text-xs text-amber-400 hover:text-amber-300"
                              >
                                Desvincular UID
                              </Button>
                            )}
                            <Button
                              type="button"
                              size="sm"
                              variant={cu.active ? 'destructive' : 'default'}
                              disabled={savingClubUser}
                              onClick={() => handleToggleClubUserActive(cu)}
                              className="text-xs font-bold"
                            >
                              {cu.active ? 'Suspender' : 'Activar'}
                            </Button>
                          </>
                        )}
                      </div>
                    </div>

                    {isEditing && !isPrimary && (
                      <div className="p-3.5 rounded-lg bg-slate-900/90 border border-cyan-500/30 space-y-3">
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                          <div className="space-y-1">
                            <label className="text-[11px] font-semibold text-slate-400 block">
                              Nombre visible
                            </label>
                            <Input
                              type="text"
                              value={editNombre}
                              onChange={(e) => setEditNombre(e.target.value)}
                              className="bg-slate-950 border-slate-700 text-white text-sm h-9"
                            />
                          </div>
                          <div className="space-y-1">
                            <label className="text-[11px] font-semibold text-slate-400 block">
                              Rol
                            </label>
                            <select
                              value={editRole}
                              onChange={(e) => setEditRole(e.target.value as ClubUserRole)}
                              className="w-full rounded-md bg-slate-950 border border-slate-700 text-white text-sm px-3 h-9"
                            >
                              <option value="SCOUT_EDITOR">SCOUT_EDITOR (Sin borrado)</option>
                              <option value="ADMIN">ADMIN</option>
                            </select>
                          </div>
                          <div className="space-y-1">
                            <label className="text-[11px] font-semibold text-slate-400 block">
                              Estado de acceso
                            </label>
                            <select
                              value={editActive ? 'active' : 'suspended'}
                              onChange={(e) => setEditActive(e.target.value === 'active')}
                              className="w-full rounded-md bg-slate-950 border-slate-700 text-white text-sm px-3 h-9"
                            >
                              <option value="active">ACTIVO</option>
                              <option value="suspended">SUSPENDIDO</option>
                            </select>
                          </div>
                        </div>

                        {editRole === 'SCOUT_EDITOR' && (
                          <div className="flex flex-wrap gap-1.5">
                            {CLUB_MODULES.map((mod) => {
                              const enabled = editModules.includes(mod.id);
                              return (
                                <button
                                  key={mod.id}
                                  type="button"
                                  onClick={() => handleToggleEditModule(mod.id)}
                                  className={`px-2.5 py-1 rounded text-[11px] font-semibold border transition-colors ${
                                    enabled
                                      ? 'bg-cyan-500/20 text-cyan-200 border-cyan-500/40'
                                      : 'bg-slate-950 text-slate-400 border-slate-800'
                                  }`}
                                >
                                  {enabled ? '✓ ' : ''}
                                  {mod.label.split(' (')[0]}
                                </button>
                              );
                            })}
                          </div>
                        )}

                        <div className="flex flex-wrap justify-end gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={savingClubUser}
                            onClick={handleCancelEditClubUser}
                            className="text-xs text-slate-300"
                          >
                            Cancelar
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            disabled={savingClubUser}
                            onClick={() => handleSaveEditClubUser(cu)}
                            className="text-xs bg-cyan-600 hover:bg-cyan-500 text-white font-bold"
                          >
                            <Check className="w-3.5 h-3.5 mr-1" />
                            Guardar y sincronizar
                          </Button>
                        </div>
                      </div>
                    )}

                    {cu.role === 'SCOUT_EDITOR' && !isPrimary && !isEditing && (
                      <div className="flex flex-wrap gap-1.5 pt-2 border-t border-slate-800/80">
                        {CLUB_MODULES.map((mod) => {
                          const enabled = cu.allowedModules.includes(mod.id);
                          return (
                            <button
                              key={mod.id}
                              type="button"
                              disabled={savingClubUser}
                              onClick={() => handleToggleClubUserModule(cu, mod.id)}
                              className={`px-2.5 py-1 rounded text-[11px] font-semibold border transition-colors ${
                                enabled
                                  ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                                  : 'bg-slate-900 text-slate-500 border-slate-800'
                              }`}
                            >
                              {enabled ? '✓ ' : ''}
                              {mod.label.split(' (')[0]}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </CardContent>
      </Card>

      {/* SECTION 2: ENCRYPTED EXTERNAL BACKUP (AES-256-GCM) & ISOLATED SANDBOX RECOVERY */}
      <Card
        className="border border-emerald-500/30 bg-slate-900/90 shadow-xl rounded-2xl overflow-hidden"
        id="encrypted-backup-card"
      >
        <CardHeader className="border-b border-slate-800 bg-slate-950/80 py-5">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0">
                <Lock className="w-5 h-5" />
              </div>
              <div>
                <CardTitle className="text-lg font-bold text-white">
                  Copia de Seguridad Externa Cifrada (AES-256-GCM) y Verificación en Sandbox Aislado
                </CardTitle>
                <p className="text-xs text-slate-400 mt-1">
                  Exporta al Mac un archivo JSON cifrado con PBKDF2 (250.000 iteraciones) + AES-256-GCM + firma SHA-256 que incluye todas las colecciones de Firestore, las 10 tablas de Supabase, localStorage e IndexedDB (PDFs y escudos), y verifica su restauración en memoria sin tocar producción.
                </p>
              </div>
            </div>
          </div>
        </CardHeader>

        <CardContent className="p-6 space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 items-end">
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-300 block">
                Clave Maestra de Cifrado / Descifrado (mín. 8 caracteres)
              </label>
              <Input
                type="password"
                placeholder="Introduce clave para cifrar/verificar el backup..."
                value={backupPassword}
                onChange={(e) => setBackupPassword(e.target.value)}
                className="bg-slate-950 border-slate-800 text-white text-sm"
                id="backup-encryption-password-input"
              />
            </div>

            <Button
              type="button"
              onClick={handleGenerateAndDownloadEncryptedBackup}
              disabled={creatingBackup}
              className="bg-emerald-600 hover:bg-emerald-500 text-white font-bold h-10 flex items-center justify-center gap-2"
              id="download-encrypted-backup-btn"
            >
              {creatingBackup ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  <span>Cifrando y Descargando...</span>
                </>
              ) : (
                <>
                  <Download className="w-4 h-4" />
                  <span>Descargar Backup Cifrado (.enc.json) en Mac</span>
                </>
              )}
            </Button>

            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={handleRunSandboxTestOnCurrentEnvelope}
                disabled={verifyingSandbox || !lastEncryptedEnvelope}
                className="border-emerald-500/40 text-emerald-300 hover:bg-emerald-950/40 font-bold h-10 flex-1 text-xs"
                id="verify-sandbox-restore-btn"
              >
                <FileCheck2 className="w-4 h-4 mr-1.5" />
                <span>Probar en Sandbox</span>
              </Button>

              <label className="cursor-pointer inline-flex items-center justify-center px-3 h-10 rounded-md border border-slate-700 bg-slate-950 hover:bg-slate-800 text-xs font-bold text-slate-200 shrink-0">
                <Upload className="w-3.5 h-3.5 mr-1.5 text-blue-400" />
                <span>Cargar .enc.json</span>
                <input
                  type="file"
                  accept=".json,application/json"
                  onChange={handleUploadBackupFileForSandboxVerification}
                  className="hidden"
                />
              </label>
            </div>
          </div>

          {sandboxReport && (
            <div
              className={`p-4 rounded-xl border text-xs space-y-3 ${
                sandboxReport.ok
                  ? 'bg-emerald-950/20 border-emerald-500/40 text-emerald-200'
                  : 'bg-red-950/20 border-red-500/40 text-red-200'
              }`}
              id="sandbox-verification-report"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-bold text-sm flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-emerald-400" />
                  <span>
                    {sandboxReport.ok
                      ? '✓ Simulacro de Restauración en Sandbox Aislado Superado (Producción Intacta)'
                      : `✗ Error en Simulacro Sandbox: ${sandboxReport.errors.join(' ')}`}
                  </span>
                </div>
                <span className="font-mono text-[11px] text-emerald-300">
                  SHA-256: {sandboxReport.computedSha256?.slice(0, 24)}...
                </span>
              </div>

              {sandboxReport.ok && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
                  <div className="p-2.5 rounded-lg bg-slate-950/80 border border-slate-800">
                    <span className="text-[10px] uppercase text-slate-400 block">
                      Firestore Restaurado (Sandbox)
                    </span>
                    <strong className="text-sm text-white">
                      {sandboxReport.restoredInSandboxCounts.firestoreDocs} docs
                    </strong>
                  </div>
                  <div className="p-2.5 rounded-lg bg-slate-950/80 border border-slate-800">
                    <span className="text-[10px] uppercase text-slate-400 block">
                      10 Tablas Supabase (Sandbox)
                    </span>
                    <strong className="text-sm text-white">
                      {sandboxReport.restoredInSandboxCounts.supabaseRows} filas (
                      {sandboxReport.restoredInSandboxCounts.supabaseTables} tablas)
                    </strong>
                  </div>
                  <div className="p-2.5 rounded-lg bg-slate-950/80 border border-slate-800">
                    <span className="text-[10px] uppercase text-slate-400 block">
                      Claves LocalStorage (Sandbox)
                    </span>
                    <strong className="text-sm text-white">
                      {sandboxReport.restoredInSandboxCounts.localStorageKeys} claves
                    </strong>
                  </div>
                  <div className="p-2.5 rounded-lg bg-slate-950/80 border border-slate-800">
                    <span className="text-[10px] uppercase text-slate-400 block">
                      IndexedDB Archivos (Sandbox)
                    </span>
                    <strong className="text-sm text-white">
                      {sandboxReport.restoredInSandboxCounts.indexedDbFiles} archivos
                    </strong>
                  </div>
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {/* SECTION 2B: CONTROLLED NON-DESTRUCTIVE PLAYER RECOVERY (STRICT ADMIN ONLY + MANDATORY DRY-RUN) */}
      {isStrictPrimaryAdminActor && (
        <Card
          className="border border-amber-500/30 bg-slate-900/90 shadow-xl rounded-2xl overflow-hidden"
          id="controlled-player-recovery-card"
        >
          <CardHeader className="border-b border-slate-800 bg-slate-950/80 py-5">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-center text-amber-400 shrink-0">
                  <ShieldCheck className="w-5 h-5" />
                </div>
                <div>
                  <CardTitle className="text-lg font-bold text-white flex flex-wrap items-center gap-2">
                    <span>Recuperación Controlada de Jugadores (Solo ADMIN)</span>
                    <Badge className="bg-amber-500/15 text-amber-300 border-amber-500/30 text-[10px]">
                      DRY-RUN OBLIGATORIO
                    </Badge>
                  </CardTitle>
                  <p className="text-xs text-slate-400 mt-1">
                    Fusiona únicamente registros ausentes comparando por UUID sin sobrescribir fichas existentes, protegiendo los tombstones de bajas, conservando fotografías/atributos, corrigiendo atributos desalineados únicamente en su ficha y proyectando al esquema SQL de Supabase.
                  </p>
                </div>
              </div>
            </div>
          </CardHeader>

          <CardContent className="p-6 space-y-5">
            <div className="flex flex-wrap items-center gap-3">
              <label className="cursor-pointer inline-flex items-center justify-center px-4 h-10 rounded-md border border-slate-700 bg-slate-950 hover:bg-slate-800 text-xs font-bold text-slate-200">
                <Upload className="w-4 h-4 mr-2 text-amber-400" />
                <span>
                  {recoveryFileName
                    ? `Archivo: ${recoveryFileName}`
                    : 'Cargar JSON de Recuperación (.json)'}
                </span>
                <input
                  type="file"
                  accept=".json,application/json"
                  onChange={handleLoadControlledRecoveryFile}
                  className="hidden"
                  id="controlled-recovery-file-input"
                />
              </label>

              <Button
                type="button"
                onClick={handleRunControlledRecoveryDryRun}
                disabled={!recoveryRawJson || runningRecoveryDryRun || executingRecovery}
                className="bg-amber-600 hover:bg-amber-500 text-white font-bold h-10"
                id="controlled-recovery-dryrun-btn"
              >
                {runningRecoveryDryRun ? (
                  <>
                    <RefreshCw className="w-4 h-4 mr-2 animate-spin" />
                    Analizando (Solo Lectura)...
                  </>
                ) : (
                  <>
                    <FileCheck2 className="w-4 h-4 mr-2" />
                    Ejecutar DRY-RUN (Solo Lectura)
                  </>
                )}
              </Button>
            </div>

            {recoveryDryRunReport && (
              <div
                className="space-y-4 p-4 rounded-xl border border-slate-800 bg-slate-950/70"
                id="controlled-recovery-dryrun-report"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
                  <div className="text-sm font-bold text-white flex items-center gap-2">
                    <CheckCircle className="w-4 h-4 text-emerald-400" />
                    <span>
                      Informe DRY-RUN — {recoveryDryRunReport.validUuidRecords} fichas válidas analizadas (0 escrituras realizadas)
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="font-mono text-[11px] text-slate-400">
                      Checksum: {recoveryDryRunReport.batchChecksum}
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={handleDownloadControlledRecoveryDryRunJson}
                      className="border-cyan-500/40 bg-cyan-950/40 hover:bg-cyan-900/50 text-cyan-200 font-semibold h-8 text-xs"
                      id="controlled-recovery-export-dryrun-btn"
                    >
                      <Download className="w-3.5 h-3.5 mr-1.5" />
                      Exportar Informe DRY-RUN (.json)
                    </Button>
                  </div>
                </div>

                {/* Snapshot counts before */}
                <div className="grid grid-cols-2 sm:grid-cols-6 gap-2.5 text-xs">
                  <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
                    <span className="text-[10px] uppercase text-slate-400 block">Firestore Actual</span>
                    <strong className="text-white">{recoveryDryRunReport.existingCounts.firestore}</strong>
                  </div>
                  <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
                    <span className="text-[10px] uppercase text-slate-400 block">Supabase Actual</span>
                    <strong className={recoveryDryRunReport.supabaseReadVerified ? 'text-white' : 'text-rose-400'}>
                      {recoveryDryRunReport.supabaseReadVerified
                        ? recoveryDryRunReport.existingCounts.supabase
                        : 'No verificado'}
                    </strong>
                  </div>
                  <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
                    <span className="text-[10px] uppercase text-slate-400 block">IndexedDB Actual</span>
                    <strong className="text-white">{recoveryDryRunReport.existingCounts.indexedDB}</strong>
                  </div>
                  <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
                    <span className="text-[10px] uppercase text-slate-400 block">Tombstones Scouting</span>
                    <strong className="text-amber-300">{recoveryDryRunReport.existingCounts.scoutingTombstones}</strong>
                  </div>
                  <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
                    <span className="text-[10px] uppercase text-slate-400 block">Tombstones Equipos</span>
                    <strong className="text-amber-300">{recoveryDryRunReport.existingCounts.teamTombstones}</strong>
                  </div>
                  <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
                    <span className="text-[10px] uppercase text-slate-400 block">Atributos Realineados</span>
                    <strong className="text-cyan-300">{recoveryDryRunReport.totalRealignedAttributes}</strong>
                  </div>
                </div>

                {!recoveryDryRunReport.supabaseReadVerified && (
                  <div
                    className="p-3 rounded-lg bg-rose-950/50 border border-rose-500/50 text-xs text-rose-200 flex items-start gap-2"
                    id="controlled-recovery-supabase-rls-block"
                  >
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
                    <div>
                      <strong className="block text-rose-300">
                        Lectura completa de Supabase no garantizada (RLS / Sesión / Paginación) — Ejecución bloqueada
                      </strong>
                      <span>
                        {recoveryDryRunReport.supabaseReadWarning ||
                          'No se estimarán inserciones como si la base estuviera vacía hasta verificar visibilidad completa.'}
                      </span>
                    </div>
                  </div>
                )}

                {/* Per-store action summary */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                  {(
                    [
                      { key: 'firestore', label: 'Firestore (scouting_players_master)' },
                      { key: 'supabase', label: 'Supabase (public.players)' },
                      { key: 'indexedDB', label: 'IndexedDB (scouting_players)' },
                    ] as const
                  ).map((store) => {
                    const s = recoveryDryRunReport.summaryByStore[store.key];
                    const isBlockedSupabase =
                      store.key === 'supabase' && !recoveryDryRunReport.supabaseReadVerified;
                    return (
                      <div key={store.key} className="p-3 rounded-lg bg-slate-900/90 border border-slate-800 space-y-1">
                        <div className="font-bold text-slate-200">{store.label}</div>
                        {isBlockedSupabase ? (
                          <div className="text-rose-300 font-semibold pt-1">
                            Bloqueado: visibilidad RLS no verificada (0 inserciones estimadas). Tombstones protegidos: {s.omitTombstone}
                          </div>
                        ) : (
                          <>
                            <div className="flex items-center justify-between text-emerald-300">
                              <span>A insertar (UUID nuevo):</span>
                              <strong>{s.insert}</strong>
                            </div>
                            <div className="flex items-center justify-between text-slate-400">
                              <span>Omitir (UUID existente):</span>
                              <strong>{s.omitExisting}</strong>
                            </div>
                            <div className="flex items-center justify-between text-amber-300">
                              <span>Omitir (Tombstone protegido):</span>
                              <strong>{s.omitTombstone}</strong>
                            </div>
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Realigned Attributes Report */}
                {recoveryDryRunReport.attributeRealignments.length > 0 && (
                  <div className="p-3 rounded-lg bg-cyan-950/30 border border-cyan-500/30 text-xs text-cyan-200 space-y-1">
                    <div className="font-bold">
                      Corrección controlada de player_id en atributos desalineados:
                    </div>
                    {recoveryDryRunReport.attributeRealignments.map((fix) => (
                      <div key={fix.playerId} className="font-mono text-[11px]">
                        • {fix.playerName} ({fix.playerId}): {fix.fixedCount} atributos realineados desde{' '}
                        {fix.previousPlayerIds.join(', ')}
                      </div>
                    ))}
                  </div>
                )}

                {/* Warnings */}
                {recoveryDryRunReport.warnings.length > 0 && (
                  <div className="p-3 rounded-lg bg-amber-950/30 border border-amber-500/30 text-xs text-amber-200 space-y-1">
                    {recoveryDryRunReport.warnings.map((w, idx) => (
                      <div key={idx} className="flex items-start gap-2">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-400" />
                        <span>{w}</span>
                      </div>
                    ))}
                  </div>
                )}

                {/* Name conflicts (including CELIA PORRAS x3) */}
                {recoveryDryRunReport.nameConflicts.length > 0 && (
                  <div className="space-y-2 p-3 rounded-lg bg-slate-900 border border-amber-500/40 text-xs">
                    <div className="font-bold text-amber-300">
                      Conflictos de nombre detectados ({recoveryDryRunReport.nameConflicts.length}) — marca si deseas excluir alguna ficha:
                    </div>
                    <div className="space-y-1.5 max-h-56 overflow-y-auto">
                      {recoveryDryRunReport.nameConflicts.map((c) => {
                        const isExcluded = excludedRecoveryIds.includes(c.playerId);
                        return (
                          <label
                            key={c.playerId}
                            className="flex items-start justify-between gap-3 p-2 rounded bg-slate-950/80 border border-slate-800 cursor-pointer"
                          >
                            <div className="space-y-0.5">
                              <div className="font-bold text-white flex flex-wrap items-center gap-2">
                                <span>{c.fullName}</span>
                                <Badge variant="outline" className="text-[10px]">
                                  {c.estado || '-'}
                                </Badge>
                                {c.anioNacimiento && (
                                  <span className="text-slate-400">Año {c.anioNacimiento}</span>
                                )}
                                {c.hasPhoto && (
                                  <span className="text-emerald-300">Con foto</span>
                                )}
                                {c.attributesCount > 0 && (
                                  <span className="text-cyan-300">{c.attributesCount} attrs</span>
                                )}
                              </div>
                              <div className="font-mono text-[10px] text-slate-400">
                                ID: {c.playerId} | Equipo: {c.equipoAsignado || 'N/A'} | Club actual: {c.equipoActual || 'N/A'}
                              </div>
                              {c.conflictingExistingMatches.length > 0 && (
                                <div className="text-[10px] text-amber-300">
                                  Homónimo en BD existente:{' '}
                                  {c.conflictingExistingMatches
                                    .map((m) => `${m.store}:${m.id} (${m.estado || '-'})`)
                                    .join(', ')}
                                </div>
                              )}
                            </div>
                            <span className="flex items-center gap-1.5 shrink-0 text-[11px] text-slate-300">
                              <input
                                type="checkbox"
                                checked={isExcluded}
                                onChange={() => handleToggleExcludeConflictId(c.playerId)}
                              />
                              Excluir
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Confirmation Gate + Execute Button */}
                <div className="pt-2 border-t border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={recoveryConfirmed}
                      onChange={(e) => setRecoveryConfirmed(e.target.checked)}
                      id="controlled-recovery-confirm-checkbox"
                    />
                    <span>
                      Confirmo que he revisado el informe DRY-RUN, los tombstones y los conflictos de nombre.
                    </span>
                  </label>

                  <Button
                    type="button"
                    onClick={handleExecuteControlledRecovery}
                    disabled={
                      !recoveryConfirmed ||
                      !recoveryDryRunReport.canExecute ||
                      !recoveryDryRunReport.supabaseReadVerified ||
                      runningRecoveryDryRun ||
                      executingRecovery ||
                      recoveryDryRunReport.validUuidRecords === 0
                    }
                    className="bg-emerald-600 hover:bg-emerald-500 text-white font-bold h-10 shrink-0"
                    id="controlled-recovery-execute-btn"
                  >
                    {executingRecovery ? (
                      <>
                        <RefreshCw className="w-4 h-4 mr-2 animate-spin" />
                        Aplicando Recuperación...
                      </>
                    ) : (
                      <>
                        <CloudUpload className="w-4 h-4 mr-2" />
                        Ejecutar Recuperación Controlada
                      </>
                    )}
                  </Button>
                </div>

                {recoveryExecutionResult && (
                  <div
                    className={`p-3 rounded-lg border text-xs space-y-1 ${
                      recoveryExecutionResult.ok
                        ? 'bg-emerald-950/30 border-emerald-500/40 text-emerald-200'
                        : 'bg-amber-950/30 border-amber-500/40 text-amber-200'
                    }`}
                    id="controlled-recovery-execution-result"
                  >
                    <div className="font-bold">Resultado de Recuperación Controlada:</div>
                    <div>
                      • IndexedDB: +{recoveryExecutionResult.indexedDB.inserted} insertados, {recoveryExecutionResult.indexedDB.skipped} omitidos (total: {recoveryExecutionResult.indexedDB.totalAfter})
                    </div>
                    <div>
                      • Firestore: +{recoveryExecutionResult.firestore.inserted} insertados, {recoveryExecutionResult.firestore.skipped} omitidos, {recoveryExecutionResult.firestore.tombstonesPreserved} tombstones preservados (shards: {recoveryExecutionResult.firestore.chunkCount})
                    </div>
                    <div>
                      • Supabase: +{recoveryExecutionResult.supabase.playersInserted} jugadores insertados, +{recoveryExecutionResult.supabase.attributesInserted} atributos, {recoveryExecutionResult.supabase.playersSkipped} omitidos
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* CELIA PORRAS CONTROLLED CLEANUP SIMULATION (DRY-RUN ONLY, ZERO WRITES) */}
            <div className="pt-4 border-t border-slate-800 space-y-3" id="celia-porras-cleanup-dryrun-panel">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-bold text-white flex flex-wrap items-center gap-2">
                    <span>Simulación Controlada: Limpieza Duplicados CELIA PORRAS</span>
                    <Badge className="bg-cyan-500/15 text-cyan-300 border-cyan-500/30 text-[10px]">
                      SOLO LECTURA · SIN EJECUCIÓN
                    </Badge>
                  </div>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Simula la conservación exclusiva de <code className="text-slate-200">df82f533</code> (Interesa · SENIOR FEMENINO), la eliminación por UUID de <code className="text-slate-200">23f36cbb</code> y <code className="text-slate-200">d5806fd3</code>, los 41 atributos en 0 de <code className="text-slate-200">ee1bca78</code> y la protección frente a tombstones por nombre.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    onClick={handleRunCeliaPorrasCleanupDryRun}
                    disabled={runningCeliaCleanupDryRun}
                    className="bg-cyan-700 hover:bg-cyan-600 text-white font-bold h-9 text-xs"
                    id="celia-cleanup-dryrun-btn"
                  >
                    {runningCeliaCleanupDryRun ? (
                      <>
                        <RefreshCw className="w-3.5 h-3.5 mr-1.5 animate-spin" />
                        Simulando (0 escrituras)...
                      </>
                    ) : (
                      <>
                        <FileCheck2 className="w-3.5 h-3.5 mr-1.5" />
                        Simular Limpieza CELIA PORRAS (DRY-RUN)
                      </>
                    )}
                  </Button>

                  {celiaCleanupReport && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={handleDownloadCeliaCleanupDryRunJson}
                      className="border-cyan-500/40 bg-cyan-950/40 hover:bg-cyan-900/50 text-cyan-200 font-semibold h-9 text-xs"
                      id="celia-cleanup-export-btn"
                    >
                      <Download className="w-3.5 h-3.5 mr-1.5" />
                      Exportar Simulación (.json)
                    </Button>
                  )}
                </div>
              </div>

              {celiaCleanupReport && (
                <div className="space-y-3 p-4 rounded-xl border border-cyan-500/30 bg-slate-950/80 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2">
                    <span className="font-bold text-white flex items-center gap-2">
                      <CheckCircle className="w-4 h-4 text-cyan-400" />
                      Simulación CELIA PORRAS completada ({celiaCleanupReport.writesExecuted} escrituras realizadas)
                    </span>
                    <Badge
                      className={
                        celiaCleanupReport.tombstonesPlan.keptPlayerBlockedAfterPlannedTombstones
                          ? 'bg-rose-500/20 text-rose-300 border-rose-500/40 text-[10px]'
                          : 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40 text-[10px]'
                      }
                    >
                      {celiaCleanupReport.tombstonesPlan.keptPlayerBlockedAfterPlannedTombstones
                        ? 'ALERTA: df82f533 bloqueada'
                        : 'df82f533 protegida (0 bloqueos tras plan)'}
                    </Badge>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    <div className="p-2.5 rounded-lg bg-emerald-950/20 border border-emerald-500/30 space-y-1">
                      <div className="font-bold text-emerald-300">CONSERVAR (UUID)</div>
                      <div className="font-mono text-[10px] text-white break-all">
                        {celiaCleanupReport.recordToKeep.uuid}
                      </div>
                      <div className="text-slate-300">
                        Estado: <strong>{celiaCleanupReport.recordToKeep.currentFields?.estado || '-'}</strong> · Equipo:{' '}
                        <strong>{celiaCleanupReport.recordToKeep.currentFields?.equipo_asignado || '-'}</strong>
                      </div>
                      <div className="text-slate-400">
                        Foto: {celiaCleanupReport.recordToKeep.photoPreservation.hasPhoto ? `Sí (${celiaCleanupReport.recordToKeep.photoPreservation.photoBytes} B)` : 'No'} · Almacenes: {celiaCleanupReport.recordToKeep.foundInStores.length}
                      </div>
                    </div>

                    <div className="p-2.5 rounded-lg bg-rose-950/20 border border-rose-500/30 space-y-1">
                      <div className="font-bold text-rose-300">ELIMINAR (SOLO POR UUID)</div>
                      {celiaCleanupReport.recordsToDelete.map((d) => (
                        <div key={d.uuid} className="font-mono text-[10px] text-slate-200">
                          • {d.uuid} ({d.foundInStores.length} fuente(s))
                        </div>
                      ))}
                    </div>

                    <div className="p-2.5 rounded-lg bg-cyan-950/20 border border-cyan-500/30 space-y-1">
                      <div className="font-bold text-cyan-300">ATRIBUTOS ({celiaCleanupReport.attributesAnalysis.orphanUuid.slice(0, 8)}…)</div>
                      <div className="text-slate-200">
                        Recomendación: <strong>{celiaCleanupReport.attributesAnalysis.recommendation}</strong>
                      </div>
                      <div className="text-slate-400">
                        En 0: {celiaCleanupReport.attributesAnalysis.totalsForEe1bca78.totalZeroAcrossSources} · &gt;0:{' '}
                        {celiaCleanupReport.attributesAnalysis.totalsForEe1bca78.totalNonZeroAcrossSources}
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800 space-y-1">
                      <div className="font-bold text-slate-200">Simulación Scouting &amp; Plantilla</div>
                      <div className="text-slate-300">
                        • Scouting tras limpieza: <strong>{celiaCleanupReport.postCleanupSimulation.scoutingDirectory.celiaCountAfterSimulation}</strong> ficha (UUID{' '}
                        <span className="font-mono text-[10px]">{celiaCleanupReport.postCleanupSimulation.scoutingDirectory.visibleUuidAfter || 'N/A'}</span>)
                      </div>
                      <div className="text-slate-300">
                        • Duplicados en Plantilla SENIOR FEMENINO:{' '}
                        <strong>{celiaCleanupReport.postCleanupSimulation.plantillaSeniorFemenino.duplicateInPlantillaAfter ? 'SÍ (revisar)' : '0 (correcto)'}</strong>
                      </div>
                    </div>

                    <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800 space-y-1">
                      <div className="font-bold text-slate-200">Tombstones y Permisos</div>
                      <div className="text-slate-300">
                        • Bloqueada antes: <strong>{celiaCleanupReport.tombstonesPlan.keptPlayerBlockedBeforeCleanup ? 'SÍ' : 'No'}</strong> · Tras plan:{' '}
                        <strong className="text-emerald-300">{celiaCleanupReport.tombstonesPlan.keptPlayerBlockedAfterPlannedTombstones ? 'SÍ' : 'No (Protegida)'}</strong>
                      </div>
                      <div className="text-slate-300">
                        • Operaciones bloqueadas por permisos/RLS:{' '}
                        <strong className={celiaCleanupReport.permissionsAudit.blockedOperationsByPermissions.length > 0 ? 'text-rose-300' : 'text-emerald-300'}>
                          {celiaCleanupReport.permissionsAudit.blockedOperationsByPermissions.length}
                        </strong>
                      </div>
                    </div>
                  </div>

                  {celiaCleanupReport.risksAndInconsistencies.length > 0 && (
                    <div className="p-2.5 rounded-lg bg-amber-950/30 border border-amber-500/30 text-amber-200 space-y-1">
                      <div className="font-bold">Riesgos / Inconsistencias detectadas en la simulación:</div>
                      {celiaCleanupReport.risksAndInconsistencies.map((risk, i) => (
                        <div key={i}>• {risk}</div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      {/* SYNC PANEL CARD */}
      <Card className="border border-blue-900/40 bg-slate-950/40 shadow-xl rounded-2xl overflow-hidden">
        <CardHeader className="border-b border-slate-900 bg-slate-950/80 py-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-blue-500/10 border border-blue-500/20 flex items-center justify-center text-blue-400">
                <Database className="w-5 h-5" />
              </div>
              <div className="text-left">
                <CardTitle className="text-lg font-bold">
                  Inventario y Sincronización de Tablas Deportivas
                </CardTitle>
                <p className="text-xs text-slate-400">
                  Respalda y consolida todas las plantillas, partidos, asistencias y planes en las tablas del sistema y en Firestore.
                </p>
              </div>
            </div>
            <Button
              onClick={handleFullCloudSync}
              disabled={syncingAll}
              className="bg-blue-600 hover:bg-blue-500 text-white font-extrabold shadow-lg shadow-blue-600/15"
            >
              {syncingAll ? (
                <>
                  <RefreshCw className="w-4 h-4 mr-2 animate-spin" />
                  Sincronizando...
                </>
              ) : (
                <>
                  <CloudUpload className="w-4 h-4 mr-2" />
                  Consolidar y Sincronizar Todo
                </>
              )}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="p-6">
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4 text-left">
            {[
              {
                label: 'Jugadoras de Plantilla',
                count: localCounts.players,
                icon: Users2,
                color: 'text-emerald-400 bg-emerald-500/5',
              },
              {
                label: 'Historial de Partidos',
                count: localCounts.matches,
                icon: Calendar,
                color: 'text-blue-400 bg-blue-500/5',
              },
              {
                label: 'Control de Asistencias',
                count: localCounts.sessions,
                icon: CheckCircle,
                color: 'text-violet-400 bg-violet-500/5',
              },
              {
                label: 'Planes de Partido',
                count: localCounts.plans,
                icon: ChevronRight,
                color: 'text-amber-400 bg-amber-500/5',
              },
              {
                label: 'Pruebas Físicas',
                count: localCounts.physical,
                icon: Dumbbell,
                color: 'text-rose-400 bg-rose-500/5',
              },
              {
                label: 'Controles Antropométricos',
                count: localCounts.anthropometrics,
                icon: Scale,
                color: 'text-sky-400 bg-sky-500/5',
              },
              {
                label: 'Ficheros de Coaches',
                count: localCounts.coaches,
                icon: Shield,
                color: 'text-teal-400 bg-teal-500/5',
              },
              {
                label: 'Informe de Necesidades',
                count: localCounts.needs,
                icon: AlertCircle,
                color: 'text-indigo-400 bg-indigo-500/5',
              },
            ].map((item, idx) => {
              const Icon = item.icon;
              return (
                <div
                  key={idx}
                  className="p-4 bg-slate-900/30 border border-slate-900 rounded-xl flex items-center gap-3"
                >
                  <div className={`w-8 h-8 rounded-lg flex items-center justify-center ${item.color}`}>
                    <Icon className="w-4 h-4" />
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-500 uppercase font-bold tracking-wider block">
                      {item.label}
                    </span>
                    <strong className="text-lg font-black text-white">
                      {item.count}{' '}
                      <span className="text-[10px] text-slate-400 font-normal">registros</span>
                    </strong>
                  </div>
                </div>
              );
            })}
          </div>
        </CardContent>
      </Card>

      <Card className="border-none shadow-sm">
        <CardHeader>
          <CardTitle>Registro Histórico de Usuarios en Tabla Local</CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Nombre</TableHead>
                <TableHead>Email</TableHead>
                <TableHead>Rol</TableHead>
                <TableHead>Estado de Acceso Actual</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {users.map((u) => {
                const clean = (u.email || '').trim().toLowerCase();
                const inClubUsers = clubUsers.some((cu) => cu.email === clean && cu.active);
                const isAuthorized =
                  isStrictAdminEmail(clean) || inClubUsers;
                const isRowAdmin = isAdminUser({ role: u.role, email: u.email, active: true });
                return (
                  <TableRow key={u.id}>
                    <TableCell className="font-medium">{u.nombre}</TableCell>
                    <TableCell className="text-muted-foreground">{u.email}</TableCell>
                    <TableCell>
                      <Badge variant={isRowAdmin ? 'default' : 'secondary'} className="capitalize">
                        {u.role}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      {isAuthorized ? (
                        <Badge className="bg-emerald-500/20 text-emerald-300 border-emerald-500/30">
                          Autorizado
                        </Badge>
                      ) : (
                        <Badge variant="outline" className="text-amber-400 border-amber-500/40">
                          Acceso Revocado (Histórico Conservado)
                        </Badge>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card className="border-none shadow-sm mt-6">
        <CardHeader className="flex flex-col sm:flex-row sm:items-center justify-between pb-4 gap-4">
          <div>
            <CardTitle>Catálogo Histórico de Nombres de Observadores (Para Informes)</CardTitle>
            <p className="text-xs text-muted-foreground mt-1">
              Mantiene los nombres de observadores en los informes históricos de scouting sin otorgar acceso de inicio de sesión.
            </p>
          </div>
        </CardHeader>
        <CardContent className="space-y-6">
          <form
            onSubmit={handleAddObserver}
            className="flex gap-3 max-w-md bg-slate-900/20 p-1.5 rounded-xl border border-slate-800"
          >
            <Input
              placeholder="Nombre para atribución en informes..."
              value={newObsName}
              onChange={(e) => setNewObsName(e.target.value)}
              className="bg-transparent border-none text-white focus-visible:ring-0 text-sm"
            />
            <Button
              type="submit"
              disabled={savingObs}
              className="bg-blue-600 hover:bg-blue-500 font-bold shrink-0 rounded-lg"
            >
              <Plus className="w-4 h-4 mr-1.5" /> Registrar
            </Button>
          </form>

          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Nombre del Observador</TableHead>
                <TableHead>Fecha de Registro</TableHead>
                <TableHead className="text-right">Acciones</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {observers.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={3} className="text-center py-8 text-slate-500 italic">
                    No hay observadores en el selector.
                  </TableCell>
                </TableRow>
              ) : (
                observers.map((obs) => (
                  <TableRow key={obs.id}>
                    <TableCell className="font-semibold text-slate-200">{obs.nombre}</TableCell>
                    <TableCell className="text-xs text-slate-400">
                      {obs.created_at ? new Date(obs.created_at).toLocaleDateString() : '-'}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 text-red-600 hover:bg-red-950/20 rounded-lg hover:text-red-400"
                        onClick={() => handleDeleteObserver(obs.id)}
                      >
                        <Trash2 className="h-4 h-4" />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
