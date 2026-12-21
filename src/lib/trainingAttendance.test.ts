import { beforeEach, test } from 'node:test';
import * as assert from 'node:assert/strict';

const memoryStore = new Map<string, string>();
const mockLocalStorage: Storage = {
  get length() {
    return memoryStore.size;
  },
  clear() {
    memoryStore.clear();
  },
  getItem(key: string) {
    return memoryStore.has(key) ? memoryStore.get(key)! : null;
  },
  key(index: number) {
    return Array.from(memoryStore.keys())[index] ?? null;
  },
  removeItem(key: string) {
    memoryStore.delete(key);
  },
  setItem(key: string, value: string) {
    memoryStore.set(key, String(value));
  },
};

Object.defineProperty(globalThis, 'localStorage', {
  value: mockLocalStorage,
  configurable: true,
  writable: true,
});

import {
  computePlayerTrainingAttendance,
  computeTeamTrainingAttendanceSummary,
  getCountedTrainingSessions,
  isAttendedStatus,
  isCancelledOrUnheldTrainingSession,
  loadCountedTrainingSessionsForTeam,
} from './trainingAttendance';

beforeEach(() => {
  mockLocalStorage.clear();
});

function makeTrainingSession(
  id: string,
  fecha: string,
  records: Array<{
    playerId: string;
    playerName: string;
    playerLastName: string;
    status?: string;
  }>,
  overrides: Record<string, any> = {}
) {
  return {
    id,
    team: 'INFANTIL B',
    teamId: 'team_08_infantil_b',
    fecha,
    tipo: 'Entrenamiento',
    descripcion: 'Sesión de entrenamiento',
    records,
    ...overrides,
  };
}

test('isAttendedStatus only counts Presente and Retraso as attended', () => {
  assert.equal(isAttendedStatus('Presente'), true);
  assert.equal(isAttendedStatus('Retraso'), true);
  assert.equal(isAttendedStatus(' presente '), true);

  assert.equal(isAttendedStatus('No Justificó'), false);
  assert.equal(isAttendedStatus('Justificado'), false);
  assert.equal(isAttendedStatus('Lesionado'), false);
  assert.equal(isAttendedStatus('Ausente'), false);
  assert.equal(isAttendedStatus('Pendiente'), false);
  assert.equal(isAttendedStatus(undefined), false);
  assert.equal(isAttendedStatus(null), false);
});

test('Asier García case: chart summary and individual profile produce exact 92% regardless of absence type', () => {
  const players = [
    { id: 'p-asier-g', nombre: 'Asier', apellidos: 'García' },
    { id: 'p-hugo-m', nombre: 'Hugo', apellidos: 'Martín' },
  ];

  for (const absenceStatus of ['Justificado', 'Lesionado', 'No Justificó'] as const) {
    const sessions = Array.from({ length: 12 }, (_, idx) => {
      const day = String(idx + 1).padStart(2, '0');
      const asierStatus = idx === 4 ? absenceStatus : idx === 2 ? 'Retraso' : 'Presente';
      return makeTrainingSession(`sess-${idx + 1}`, `2026-10-${day}`, [
        {
          playerId: 'p-asier-g',
          playerName: 'Asier',
          playerLastName: 'García',
          status: asierStatus,
        },
        {
          playerId: 'p-hugo-m',
          playerName: 'Hugo',
          playerLastName: 'Martín',
          status: 'Presente',
        },
      ]);
    });

    mockLocalStorage.setItem('team_sessions_INFANTIL B', JSON.stringify(sessions));

    const summary = computeTeamTrainingAttendanceSummary(sessions, players, 'INFANTIL B');
    const chartAsier = summary.playerAttendanceRank.find((p) => p.id === 'p-asier-g');
    const chartHugo = summary.playerAttendanceRank.find((p) => p.id === 'p-hugo-m');

    const countedForProfile = loadCountedTrainingSessionsForTeam('INFANTIL B');
    const profileAsier = computePlayerTrainingAttendance(countedForProfile, players[0], {
      alreadyFiltered: true,
    });
    const profileHugo = computePlayerTrainingAttendance(countedForProfile, players[1], {
      alreadyFiltered: true,
    });

    assert.equal(chartAsier?.Asistencia, 92);
    assert.equal(profileAsier.percentage, 92);
    assert.equal(profileAsier.attendedTrainings, 11);
    assert.equal(profileAsier.countedTrainings, 12);
    assert.equal(profileAsier.absentTrainings, 1);

    assert.equal(chartHugo?.Asistencia, 100);
    assert.equal(profileHugo.percentage, 100);
    assert.equal(profileHugo.countedTrainings, 12);
  }
});

test('Cancelled, suspended, unheld, and non-training sessions are excluded from counted trainings', () => {
  const players = [{ id: 'p-1', nombre: 'Asier', apellidos: 'García' }];
  const baseRecords = [
    {
      playerId: 'p-1',
      playerName: 'Asier',
      playerLastName: 'García',
      status: 'Presente',
    },
  ];

  const sessions = [
    // 2 valid held trainings (1 attended, 1 justified absence -> 50%)
    makeTrainingSession('s-1', '2026-10-01', baseRecords),
    makeTrainingSession('s-2', '2026-10-03', [
      { playerId: 'p-1', playerName: 'Asier', playerLastName: 'García', status: 'Justificado' },
    ]),
    // Cancelled via boolean flag
    makeTrainingSession('s-cancel-bool', '2026-10-05', baseRecords, { cancelado: true }),
    // Cancelled via estado string
    makeTrainingSession('s-cancel-str', '2026-10-06', baseRecords, { estado: 'Cancelado' }),
    // Suspended / unheld
    makeTrainingSession('s-susp', '2026-10-07', baseRecords, { estado: 'Suspendido' }),
    makeTrainingSession('s-no-cel', '2026-10-08', baseRecords, { noCelebrado: true }),
    // Planned future session with no marked statuses ("Sin registrar")
    makeTrainingSession('s-unmarked', '2026-10-20', [
      { playerId: 'p-1', playerName: 'Asier', playerLastName: 'García', status: undefined },
    ]),
    // Empty calendar placeholder session
    makeTrainingSession('s-empty', '2026-10-21', []),
    // Non-training sessions (Partido, Reunión)
    makeTrainingSession('s-match', '2026-10-10', baseRecords, { tipo: 'Partido' }),
    makeTrainingSession('s-meeting', '2026-10-11', baseRecords, { tipo: 'Reunión' }),
  ];

  assert.equal(isCancelledOrUnheldTrainingSession(sessions[2]), true);
  assert.equal(isCancelledOrUnheldTrainingSession(sessions[3]), true);
  assert.equal(isCancelledOrUnheldTrainingSession(sessions[6]), true);
  assert.equal(isCancelledOrUnheldTrainingSession(sessions[8]), true);

  const counted = getCountedTrainingSessions(sessions, 'INFANTIL B');
  assert.equal(counted.length, 2);

  const profile = computePlayerTrainingAttendance(sessions, players[0], {
    teamName: 'INFANTIL B',
  });
  const summary = computeTeamTrainingAttendanceSummary(sessions, players, 'INFANTIL B');

  assert.equal(profile.countedTrainings, 2);
  assert.equal(profile.attendedTrainings, 1);
  assert.equal(profile.percentage, 50);
  assert.equal(summary.playerAttendanceRank[0].Asistencia, 50);
});

test('Team isolation prevents cross-team sessions and same-first-name collisions', () => {
  const playerInfantil = { id: 'p-asier-g', nombre: 'Asier', apellidos: 'García' };
  const playerSameFirstName = { id: 'p-asier-p', nombre: 'Asier', apellidos: 'Pérez' };

  const infantilSessions = [
    makeTrainingSession('inf-1', '2026-10-01', [
      { playerId: 'p-asier-g', playerName: 'Asier', playerLastName: 'García', status: 'Presente' },
      { playerId: 'p-asier-p', playerName: 'Asier', playerLastName: 'Pérez', status: 'No Justificó' },
    ]),
    // Contaminated record belonging to another team stored inside array
    {
      id: 'cadete-leak',
      team: 'CADETE A',
      teamId: 'team_06_cadete_a',
      fecha: '2026-10-02',
      tipo: 'Entrenamiento',
      records: [
        { playerId: 'p-asier-g', playerName: 'Asier', playerLastName: 'García', status: 'No Justificó' },
      ],
    },
  ];

  // Separate team storage that must NEVER be mixed into INFANTIL B
  const cadeteSessions = [
    {
      id: 'cad-1',
      team: 'CADETE A',
      teamId: 'team_06_cadete_a',
      fecha: '2026-10-04',
      tipo: 'Entrenamiento',
      records: [
        { playerId: 'p-asier-g', playerName: 'Asier', playerLastName: 'García', status: 'No Justificó' },
      ],
    },
  ];

  mockLocalStorage.setItem('team_sessions_INFANTIL B', JSON.stringify(infantilSessions));
  mockLocalStorage.setItem('team_sessions_CADETE A', JSON.stringify(cadeteSessions));

  const countedInfantil = loadCountedTrainingSessionsForTeam('INFANTIL B');
  assert.equal(countedInfantil.length, 1);

  const asierG = computePlayerTrainingAttendance(countedInfantil, playerInfantil, {
    alreadyFiltered: true,
  });
  const asierP = computePlayerTrainingAttendance(countedInfantil, playerSameFirstName, {
    alreadyFiltered: true,
  });

  assert.equal(asierG.percentage, 100);
  assert.equal(asierP.percentage, 0);
});

test('Zero counted trainings consistently produces 0% across chart and profile', () => {
  const players = [{ id: 'p-1', nombre: 'Asier', apellidos: 'García' }];
  const summary = computeTeamTrainingAttendanceSummary([], players, 'INFANTIL B');
  const profile = computePlayerTrainingAttendance([], players[0], { teamName: 'INFANTIL B' });

  assert.equal(summary.overallAttendanceRate, 0);
  assert.equal(summary.playerAttendanceRank[0].Asistencia, 0);
  assert.equal(profile.percentage, 0);
  assert.equal(profile.countedTrainings, 0);
});
