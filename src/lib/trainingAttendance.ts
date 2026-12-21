import {
  DeletedSessionTombstone,
  extractRecordCanonicalTeamId,
  getStrictFullSessionDeduplicationKey,
  hasMarkedAttendanceStatus,
  isSessionAllowedForActiveTeamView,
  isSessionDeletedByTombstones,
  resolveCanonicalTeamId,
} from './trainingIsolation';
import { normalizePlayerNameKey } from './utils';

export interface AttendancePlayerRef {
  id?: string | null;
  nombre?: string | null;
  apellidos?: string | null;
}

export interface PlayerTrainingAttendanceResult {
  attendedTrainings: number;
  absentTrainings: number;
  countedTrainings: number;
  percentage: number;
}

export interface TeamPlayerAttendanceRankItem {
  id: string;
  name: string;
  attendedTrainings: number;
  countedTrainings: number;
  absentTrainings: number;
  Asistencia: number;
}

export interface TeamTrainingAttendanceSummary {
  countedSessions: any[];
  attendanceData: Array<{ name: string; value: number }>;
  overallAttendanceRate: number;
  sessionTrendData: Array<{ fecha: string; Asistencia: number; tipo: string }>;
  playerAttendanceRank: TeamPlayerAttendanceRankItem[];
}

export type AttendanceDistributionBucket =
  | 'Presente'
  | 'Retraso'
  | 'No Justificó'
  | 'Justificado'
  | 'Lesionado';

function normalizeStatusToken(status: unknown): string {
  if (status === undefined || status === null) return '';
  return String(status)
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ');
}

/**
 * Only 'Presente' and 'Retraso' count as attended trainings.
 * Any absence ('No Justificó', 'Justificado', 'Lesionado', 'Ausente', etc.)
 * counts as not attended (never as attended) and remains in the denominator.
 */
export function isAttendedStatus(status: unknown): boolean {
  const token = normalizeStatusToken(status);
  return token === 'presente' || token === 'retraso';
}

export function normalizeAttendanceDistributionKey(
  status: unknown
): AttendanceDistributionBucket | null {
  const token = normalizeStatusToken(status);
  if (!token || token === 'pendiente') return null;
  if (token === 'presente') return 'Presente';
  if (token === 'retraso') return 'Retraso';
  if (
    token === 'no justifico' ||
    token === 'no justificado' ||
    token === 'ausente' ||
    token === 'falta' ||
    token === 'injustificada' ||
    token === 'injustificado'
  ) {
    return 'No Justificó';
  }
  if (token === 'justificado' || token === 'justificada') return 'Justificado';
  if (token === 'lesionado' || token === 'lesionada') return 'Lesionado';
  return null;
}

function isTruthyCancellationFlag(val: unknown): boolean {
  if (val === true) return true;
  if (typeof val === 'string') {
    const t = val.trim().toLowerCase();
    return t === 'true' || t === '1' || t === 'si' || t === 'sí';
  }
  return false;
}

/**
 * Identifies cancelled, suspended, unheld, or non-training sessions so they are
 * excluded from counted training sessions.
 */
export function isCancelledOrUnheldTrainingSession(session: any): boolean {
  if (!session || typeof session !== 'object') return true;
  if (session.tipo === 'CalendarioMensual') return true;
  if (
    typeof session.descripcion === 'string' &&
    session.descripcion.trim().startsWith('{')
  ) {
    return true;
  }
  if (session.unverifiedOrigin === true) return true;

  // Must be a training session ('Entrenamiento')
  const tipoToken = normalizeStatusToken(session.tipo || session.type || 'Entrenamiento');
  if (tipoToken !== 'entrenamiento') return true;

  // Explicit cancellation / unheld flags
  if (
    isTruthyCancellationFlag(session.cancelado) ||
    isTruthyCancellationFlag(session.cancelled) ||
    isTruthyCancellationFlag(session.isCancelled) ||
    isTruthyCancellationFlag(session.anulado) ||
    isTruthyCancellationFlag(session.anulada) ||
    isTruthyCancellationFlag(session.suspendido) ||
    isTruthyCancellationFlag(session.suspended) ||
    isTruthyCancellationFlag(session.noCelebrado) ||
    isTruthyCancellationFlag(session.no_celebrado) ||
    session.celebrado === false
  ) {
    return true;
  }

  const sessionEstado = normalizeStatusToken(session.estado || session.status || '');
  if (
    sessionEstado &&
    /(cancelad|cancelled|anulad|suspendid|suspended|no[\s_-]*celebrad|aplazad|descanso)/.test(
      sessionEstado
    )
  ) {
    return true;
  }

  if (!Array.isArray(session.records) || session.records.length === 0) {
    return true;
  }

  // Sessions with zero marked attendance records ("Sin registrar") are planned/unheld
  const hasAnyMarkedRecord = session.records.some(
    (rec: any) => rec && typeof rec === 'object' && hasMarkedAttendanceStatus(rec.status)
  );
  if (!hasAnyMarkedRecord) {
    return true;
  }

  return false;
}

function getDeletedTombstonesSafe(teamName?: string): DeletedSessionTombstone[] {
  if (!teamName || typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(`team_deleted_sessions_${teamName}`);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * Filters raw sessions into deduplicated, team-isolated, held training sessions.
 */
export function getCountedTrainingSessions(
  rawSessions: any[],
  teamName?: string
): any[] {
  if (!Array.isArray(rawSessions) || rawSessions.length === 0) return [];

  const canonicalTeamId = teamName ? resolveCanonicalTeamId(teamName) : '';
  const deletedTombstones = getDeletedTombstonesSafe(teamName);
  const seenOccurrences = new Map<string, number>();
  const seenDedupKeys = new Set<string>();
  const counted: any[] = [];

  for (const session of rawSessions) {
    if (!session || typeof session !== 'object') continue;

    if (canonicalTeamId) {
      const sTeamId = extractRecordCanonicalTeamId(session);
      if (sTeamId && sTeamId !== canonicalTeamId) continue;
      if (!isSessionAllowedForActiveTeamView(session, canonicalTeamId)) continue;
    }

    const dedupInfo = getStrictFullSessionDeduplicationKey(session, seenOccurrences);
    if (
      teamName &&
      deletedTombstones.length > 0 &&
      isSessionDeletedByTombstones(session, deletedTombstones, teamName, dedupInfo)
    ) {
      continue;
    }

    if (seenDedupKeys.has(dedupInfo.dedupKey)) continue;
    seenDedupKeys.add(dedupInfo.dedupKey);

    if (isCancelledOrUnheldTrainingSession(session)) continue;

    counted.push(session);
  }

  return counted;
}

/**
 * Reads `team_sessions_${teamName}` from localStorage (read-only) and returns
 * the counted training sessions for that team.
 */
export function loadCountedTrainingSessionsForTeam(teamName: string): any[] {
  if (!teamName || typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(`team_sessions_${teamName}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return getCountedTrainingSessions(Array.isArray(parsed) ? parsed : [], teamName);
  } catch {
    return [];
  }
}

/**
 * Matches a player's attendance record within a session strictly by ID first,
 * and falls back to exact normalized full name (never first name alone).
 */
export function findPlayerAttendanceRecord(
  records: any[],
  player: AttendancePlayerRef
): any | undefined {
  if (!Array.isArray(records) || !player) return undefined;

  const targetId = String(player.id ?? '').trim();
  if (targetId) {
    const byId = records.find((r) => {
      if (!r || typeof r !== 'object') return false;
      const rId = String(r.playerId ?? r.id ?? '').trim();
      return rId !== '' && rId === targetId;
    });
    if (byId) return byId;
  }

  const targetNameKey = normalizePlayerNameKey(
    player.nombre || '',
    player.apellidos || ''
  );
  if (!targetNameKey) return undefined;

  const hasTargetLastName = Boolean(String(player.apellidos || '').trim());

  return records.find((r) => {
    if (!r || typeof r !== 'object') return false;
    const recNombre = r.nombre ?? r.playerName ?? '';
    const recApellidos = r.apellidos ?? r.playerLastName ?? '';
    const recNameKey = normalizePlayerNameKey(recNombre, recApellidos);
    if (!recNameKey) return false;
    if (hasTargetLastName && !String(recApellidos).trim() && !String(recNombre).trim().includes(' ')) {
      return false;
    }
    return recNameKey === targetNameKey;
  });
}

/**
 * Unified formula:
 *   percentage = Math.round((attendedTrainings / countedTrainings) * 100)
 * Returns 0 when countedTrainings === 0.
 */
export function computePlayerTrainingAttendance(
  rawSessions: any[],
  player: AttendancePlayerRef,
  options?: { teamName?: string; alreadyFiltered?: boolean }
): PlayerTrainingAttendanceResult {
  const countedSessions = options?.alreadyFiltered
    ? Array.isArray(rawSessions)
      ? rawSessions
      : []
    : getCountedTrainingSessions(rawSessions, options?.teamName);

  let countedTrainings = 0;
  let attendedTrainings = 0;

  for (const session of countedSessions) {
    const record = findPlayerAttendanceRecord(session?.records, player);
    if (!record) continue;

    countedTrainings += 1;
    if (isAttendedStatus(record.status)) {
      attendedTrainings += 1;
    }
  }

  const absentTrainings = countedTrainings - attendedTrainings;
  const percentage =
    countedTrainings > 0
      ? Math.round((attendedTrainings / countedTrainings) * 100)
      : 0;

  return {
    attendedTrainings,
    absentTrainings,
    countedTrainings,
    percentage,
  };
}

/**
 * Computes the complete team attendance summary (chart rankings, status distribution,
 * session trend, and overall rate) using the exact same counted sessions and formula
 * as `computePlayerTrainingAttendance`.
 */
export function computeTeamTrainingAttendanceSummary(
  rawSessions: any[],
  players: Array<{ id: string; nombre: string; apellidos?: string }>,
  teamName?: string
): TeamTrainingAttendanceSummary {
  const countedSessions = getCountedTrainingSessions(rawSessions, teamName);

  let totalAttendanceRecords = 0;
  let presentRecords = 0;
  const statusCounts: Record<AttendanceDistributionBucket, number> = {
    Presente: 0,
    Retraso: 0,
    'No Justificó': 0,
    Justificado: 0,
    Lesionado: 0,
  };

  for (const s of countedSessions) {
    for (const r of s.records || []) {
      totalAttendanceRecords += 1;
      const bucket = normalizeAttendanceDistributionKey(r?.status);
      if (bucket) {
        statusCounts[bucket] += 1;
      }
      if (isAttendedStatus(r?.status)) {
        presentRecords += 1;
      }
    }
  }

  const attendanceData = Object.entries(statusCounts).map(([name, value]) => ({
    name,
    value,
  }));

  const overallAttendanceRate =
    totalAttendanceRecords > 0
      ? Math.round((presentRecords / totalAttendanceRecords) * 100)
      : 0;

  const sessionTrendData = countedSessions
    .map((s) => {
      const total = Array.isArray(s.records) ? s.records.length : 0;
      const present = Array.isArray(s.records)
        ? s.records.filter((r: any) => isAttendedStatus(r?.status)).length
        : 0;
      const rate = total > 0 ? Math.round((present / total) * 100) : 0;
      return {
        fecha: s.fecha ? String(s.fecha).split('-').slice(1).join('/') : '',
        Asistencia: rate,
        tipo: s.tipo,
      };
    })
    .reverse();

  const playerAttendanceRank = (players || [])
    .map((p) => {
      const res = computePlayerTrainingAttendance(countedSessions, p, {
        alreadyFiltered: true,
      });
      const shortName = `${p.nombre} ${
        p.apellidos ? `${p.apellidos.substring(0, 1)}.` : ''
      }`.trim();

      return {
        id: p.id,
        name: shortName,
        attendedTrainings: res.attendedTrainings,
        countedTrainings: res.countedTrainings,
        absentTrainings: res.absentTrainings,
        Asistencia: res.percentage,
      };
    })
    .sort((a, b) => b.Asistencia - a.Asistencia || a.name.localeCompare(b.name));

  return {
    countedSessions,
    attendanceData,
    overallAttendanceRate,
    sessionTrendData,
    playerAttendanceRank,
  };
}
