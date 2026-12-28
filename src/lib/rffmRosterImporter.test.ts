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
  PLAYER_POSITIONS_STORE,
  RFFM_PLAYER_STATS_STORE,
  resetRffmIndexedDbConnectionForTests,
  setRffmIndexedDbDriverForTests,
} from './fileStorage';
import {
  computePlayerStatsCacheChecksum,
  resetRffmPlayerStatsMemoryCacheForTests,
} from './rffmPlayerStatsStore';
import { resetPlayerPositionsMemoryCacheForTests } from './playerPositionsStore';
import { resetCompetitionMatchesMemoryCacheForTests } from './teamCompetitions';
import {
  buildDeterministicRffmPlayerUuid,
  importRayoVallecanoBActasToSeniorFemenino,
  isRayoVallecanoBTeamName,
  parseOfficialRffmPlayerName,
  SENIOR_FEMENINO_TARGET_TEAM,
} from './rffmRosterImporter';
import { PlayerMatchAppearance, TeamPlayerStatsCache } from '@/types/rffmPlayerStats';

const idbTables = new Map<string, Map<string, any>>();

function resetAllTestStorage(): void {
  mockLocalStorage.clear();
  idbTables.clear();
  idbTables.set(RFFM_PLAYER_STATS_STORE, new Map());
  idbTables.set(PLAYER_POSITIONS_STORE, new Map());
  resetRffmIndexedDbConnectionForTests();
  resetRffmPlayerStatsMemoryCacheForTests();
  resetPlayerPositionsMemoryCacheForTests();
  resetCompetitionMatchesMemoryCacheForTests();

  setRffmIndexedDbDriverForTests({
    isAvailable: () => true,
    get: async (storeName, key) => {
      const table = idbTables.get(storeName);
      return table?.has(key) ? JSON.parse(JSON.stringify(table.get(key))) : null;
    },
    getAll: async (storeName) => {
      const table = idbTables.get(storeName);
      return table ? Array.from(table.values()).map((v) => JSON.parse(JSON.stringify(v))) : [];
    },
    put: async (storeName, record: any) => {
      if (!idbTables.has(storeName)) idbTables.set(storeName, new Map());
      const key =
        record.scopeKey || record.calendarScopeKey || record.positionScopeKey || record.id;
      idbTables.get(storeName)!.set(key, JSON.parse(JSON.stringify(record)));
    },
    delete: async (storeName, key) => {
      idbTables.get(storeName)?.delete(key);
    },
  });
}

function makeAppearance(
  overrides: Partial<PlayerMatchAppearance> & {
    codjugador: string;
    authorizedName: string;
    dorsal: string;
  }
): PlayerMatchAppearance {
  return {
    playerKey: overrides.codjugador ? `rffm:${overrides.codjugador}` : `fallback:${overrides.dorsal}`,
    codjugador: overrides.codjugador,
    identitySource: overrides.codjugador ? 'codjugador' : 'nombre_dorsal_fallback',
    initials: overrides.initials || 'J. R.',
    dorsal: overrides.dorsal,
    authorizedName: overrides.authorizedName,
    esPortera: Boolean(overrides.esPortera),
    esCapitana: Boolean(overrides.esCapitana),
    titular: overrides.titular ?? true,
    suplente: overrides.suplente ?? false,
    partidoDisputado: overrides.partidoDisputado ?? true,
    minutosJugados: overrides.minutosJugados ?? 90,
    integrityStatus: 'completo',
    intervals: [],
    minutoEntrada: null,
    minutoSalida: null,
    goles: 0,
    tarjetasAmarillas: 0,
    doblesAmarillas: 0,
    tarjetasRojas: 0,
  };
}

function seedRayoCacheInIdb(cache: TeamPlayerStatsCache): void {
  const checksum = computePlayerStatsCacheChecksum(cache);
  idbTables.get(RFFM_PLAYER_STATS_STORE)!.set(cache.scopeKey, {
    ...cache,
    checksum,
  });
}

beforeEach(() => {
  resetAllTestStorage();
});

test('parseOfficialRffmPlayerName splits APELLIDOS, NOMBRE preserving accents, ñ, and Spanish connectors', () => {
  assert.deepEqual(parseOfficialRffmPlayerName('GUTIÉRREZ VALDERICEDA, LAURA'), {
    nombre: 'Laura',
    apellidos: 'Gutiérrez Valdericeda',
  });
  assert.deepEqual(parseOfficialRffmPlayerName('PARIS DE LA PEÑA PREIRA, CANDELA'), {
    nombre: 'Candela',
    apellidos: 'Paris de la Peña Preira',
  });
  assert.deepEqual(parseOfficialRffmPlayerName('DE LA CRUZ NUÑEZ, MARÍA ÁNGELES'), {
    nombre: 'María Ángeles',
    apellidos: 'De la Cruz Nuñez',
  });
  assert.deepEqual(parseOfficialRffmPlayerName('MARINA'), {
    nombre: 'Marina',
    apellidos: '',
  });
});

test('isRayoVallecanoBTeamName strictly matches Rayo Vallecano B and rejects other teams', () => {
  assert.equal(isRayoVallecanoBTeamName("S.A.D. FUNDACIÓN RAYO VALLECANO 'B'"), true);
  assert.equal(isRayoVallecanoBTeamName("S.A.D. FUNDACION RAYO VALLECANO 'B'"), true);
  assert.equal(isRayoVallecanoBTeamName('RAYO VALLECANO B'), true);
  assert.equal(isRayoVallecanoBTeamName("S.A.D. FUNDACIÓN RAYO VALLECANO 'A'"), false);
  assert.equal(isRayoVallecanoBTeamName('C.D. SAMPER'), false);
  assert.equal(isRayoVallecanoBTeamName('OLÍMPICO DE MADRID'), false);
});

test('imports starters and unused substitutes by codjugador, resolves latest dorsal, preserves existing data, flags missing codjugador, excludes rivals, and is strictly idempotent', async () => {
  // Pre-seed custom roster with existing photo & stats for Laura Gutiérrez Valdericeda, plus another team INFANTIL B
  localStorage.setItem(
    `team_roster_${SENIOR_FEMENINO_TARGET_TEAM}`,
    JSON.stringify([
      {
        id: '10000000-0000-4000-8000-000000000001',
        nombre: 'Laura',
        apellidos: 'Gutiérrez Valdericeda',
        dorsal: '6',
        posicion: 'PIVOTE',
        foto_url: 'https://example.com/laura-manual.jpg',
        anio_nacimiento: 2005,
        telefono: '600111222',
        estado_fisico: 'Disponible',
        ritmo: 88,
      },
    ])
  );
  localStorage.setItem(
    'team_roster_INFANTIL B',
    JSON.stringify([{ id: 'inf-1', nombre: 'Asier', apellidos: 'García', dorsal: '1', posicion: 'PORTERO' }])
  );

  // Seed Rayo Vallecano B cache in IndexedDB (temporada 22, comp 27786100, grupo 27786685)
  const rayoCache: TeamPlayerStatsCache = {
    scopeKey: 't22::c27786100::g27786685::cod_24214439',
    temporadaId: '22',
    competicionId: '27786100',
    grupoId: '27786685',
    canonicalTeamKey: 'cod_24214439',
    teamDisplayName: "S.A.D. FUNDACIÓN RAYO VALLECANO 'B'",
    matchDurationMinutes: 90,
    updatedAt: '2026-12-20T10:00:00.000Z',
    actasByCodacta: {
      // Jornada 10 loaded first in object keys intentionally to prove chronological sorting by jornada!
      '5688600': {
        codacta: '5688600',
        actaUrl: 'https://www.rffm.es/acta-partido/5688600',
        jornada: 10,
        fecha: '06/12/2026',
        local: "S.A.D. FUNDACIÓN RAYO VALLECANO 'B'",
        visitante: 'C.D. SAMPER',
        targetTeamSide: 'local',
        targetTeamNameInActa: "S.A.D. FUNDACIÓN RAYO VALLECANO 'B'",
        rivalTeamNameInActa: 'C.D. SAMPER',
        golesLocal: 2,
        golesVisitante: 1,
        golesEquipo: 2,
        golesRival: 1,
        actaCerrada: true,
        matchDurationMinutes: 90,
        teamIntegrityStatus: 'completo',
        substitutionsRecordedCount: 2,
        extractedAt: '2026-12-20T10:00:00.000Z',
        players: [
          // Existing player in JUGADORAS_ADJUNTAS (with preserved manual photo & phone)
          makeAppearance({
            codjugador: '900100',
            authorizedName: 'GUTIÉRREZ VALDERICEDA, LAURA',
            dorsal: '6',
            titular: true,
          }),
          // Single-surname match to Marta Pulido in JUGADORAS_ADJUNTAS
          makeAppearance({
            codjugador: '900101',
            authorizedName: 'PULIDO GARCÍA, MARTA',
            dorsal: '10',
            titular: true,
          }),
          // New player who changed dorsal from 16 (J.1) to 21 (J.10) — unused sub with 0 minutes!
          makeAppearance({
            codjugador: '900201',
            authorizedName: 'ALONSO PEÑA, CLAUDIA',
            dorsal: '21',
            titular: false,
            suplente: true,
            partidoDisputado: false,
            minutosJugados: 0,
          }),
          // Record missing codjugador (must be reported for review, NOT added via dorsal)
          makeAppearance({
            codjugador: '',
            authorizedName: 'SIN CÓDIGO, JUGADORA',
            dorsal: '99',
            titular: false,
            suplente: true,
            partidoDisputado: false,
            minutosJugados: 0,
          }),
        ],
      },
      '5688501': {
        codacta: '5688501',
        actaUrl: 'https://www.rffm.es/acta-partido/5688501',
        jornada: 1,
        fecha: '20/09/2026',
        local: 'OLÍMPICO DE MADRID',
        visitante: "S.A.D. FUNDACIÓN RAYO VALLECANO 'B'",
        targetTeamSide: 'visitante',
        targetTeamNameInActa: "S.A.D. FUNDACIÓN RAYO VALLECANO 'B'",
        rivalTeamNameInActa: 'OLÍMPICO DE MADRID',
        golesLocal: 0,
        golesVisitante: 3,
        golesEquipo: 3,
        golesRival: 0,
        actaCerrada: true,
        matchDurationMinutes: 90,
        teamIntegrityStatus: 'completo',
        substitutionsRecordedCount: 1,
        extractedAt: '2026-12-20T10:00:00.000Z',
        players: [
          // Claudia had dorsal 16 in Jornada 1 -> must NOT duplicate and must end up with latest dorsal 21!
          makeAppearance({
            codjugador: '900201',
            authorizedName: 'ALONSO PEÑA, CLAUDIA',
            dorsal: '16',
            titular: true,
          }),
          // New goalkeeper identified by esPortera: true
          makeAppearance({
            codjugador: '900202',
            authorizedName: 'NAVARRO RUÍZ, ELENA',
            dorsal: '25',
            esPortera: true,
            titular: false,
            suplente: true,
            partidoDisputado: false,
            minutosJugados: 0,
          }),
        ],
      },
    },
  };
  seedRayoCacheInIdb(rayoCache);

  // Also seed a DIFFERENT team in the exact same competition/group — must NEVER leak into SENIOR FEMENINO!
  const rivalCache: TeamPlayerStatsCache = {
    scopeKey: 't22::c27786100::g27786685::cod_999999',
    temporadaId: '22',
    competicionId: '27786100',
    grupoId: '27786685',
    canonicalTeamKey: 'cod_999999',
    teamDisplayName: 'C.D. SAMPER',
    matchDurationMinutes: 90,
    updatedAt: '2026-12-20T10:00:00.000Z',
    actasByCodacta: {
      '5688600': {
        codacta: '5688600',
        actaUrl: 'https://www.rffm.es/acta-partido/5688600',
        jornada: 10,
        fecha: '06/12/2026',
        local: "S.A.D. FUNDACIÓN RAYO VALLECANO 'B'",
        visitante: 'C.D. SAMPER',
        targetTeamSide: 'visitante',
        targetTeamNameInActa: 'C.D. SAMPER',
        rivalTeamNameInActa: "S.A.D. FUNDACIÓN RAYO VALLECANO 'B'",
        golesLocal: 2,
        golesVisitante: 1,
        golesEquipo: 1,
        golesRival: 2,
        actaCerrada: true,
        matchDurationMinutes: 90,
        teamIntegrityStatus: 'completo',
        substitutionsRecordedCount: 0,
        extractedAt: '2026-12-20T10:00:00.000Z',
        players: [
          makeAppearance({
            codjugador: '777777',
            authorizedName: 'RIVAL AJENA, JUGADORA',
            dorsal: '9',
            titular: true,
          }),
        ],
      },
    },
  };
  seedRayoCacheInIdb(rivalCache);

  // Manual position stored for Claudia (900201) -> ED => EXTREMO DERECHO
  idbTables.get(PLAYER_POSITIONS_STORE)!.set('pos::t22::c27786100::g27786685::cod_24214439', {
    positionScopeKey: 'pos::t22::c27786100::g27786685::cod_24214439',
    temporadaId: '22',
    competicionId: '27786100',
    grupoId: '27786685',
    canonicalTeamKey: 'cod_24214439',
    teamDisplayName: "S.A.D. FUNDACIÓN RAYO VALLECANO 'B'",
    positionsByCodjugador: {
      '900201': { codjugador: '900201', position: 'ED', updatedAt: '2026-12-20T10:00:00.000Z' },
    },
    updatedAt: '2026-12-20T10:00:00.000Z',
  });

  // 1st Run
  const res1 = await importRayoVallecanoBActasToSeniorFemenino({ skipCloudPush: true });
  assert.equal(res1.processedActasCount, 2);
  assert.equal(res1.uniquePlayersFound, 4); // 900100, 900101, 900201, 900202
  assert.equal(res1.addedCount, 2); // Claudia (900201) + Elena (900202)
  assert.equal(res1.existingRecognizedCount, 2); // Laura (900100) + Marta Pulido (900101)
  assert.equal(res1.missingCodjugadorCount, 1);
  assert.equal(res1.missingCodjugadorRecords[0].dorsal, '99');
  assert.equal(res1.changed, true);

  const savedRoster = JSON.parse(
    localStorage.getItem(`team_roster_${SENIOR_FEMENINO_TARGET_TEAM}`) || '[]'
  );
  // 15 baseline players from JUGADORAS_ADJUNTAS + 2 newly added = 17
  assert.equal(savedRoster.length, 17);

  // Verify Laura's manual data preserved + codjugador linked
  const laura = savedRoster.find((p: any) => p.codjugador === '900100');
  assert.ok(laura);
  assert.equal(laura.id, '10000000-0000-4000-8000-000000000001');
  assert.equal(laura.foto_url, 'https://example.com/laura-manual.jpg');
  assert.equal(laura.telefono, '600111222');
  assert.equal(laura.ritmo, 88);
  assert.equal(laura.posicion, 'PIVOTE');

  // Verify Marta Pulido matched without duplicating
  const martas = savedRoster.filter((p: any) => p.nombre === 'Marta' && p.apellidos.startsWith('Pulido'));
  assert.equal(martas.length, 1);
  assert.equal(martas[0].codjugador, '900101');

  // Verify Claudia (unused sub) uses latest dorsal 21 from J.10 (not 16 from J.1), deterministic UUID, and mapped position
  const claudias = savedRoster.filter((p: any) => p.codjugador === '900201');
  assert.equal(claudias.length, 1);
  assert.equal(claudias[0].id, buildDeterministicRffmPlayerUuid('900201'));
  assert.equal(claudias[0].nombre, 'Claudia');
  assert.equal(claudias[0].apellidos, 'Alonso Peña');
  assert.equal(claudias[0].dorsal, '21');
  assert.equal(claudias[0].posicion, 'EXTREMO DERECHO');

  // Verify Elena goalkeeper detected
  const elena = savedRoster.find((p: any) => p.codjugador === '900202');
  assert.ok(elena);
  assert.equal(elena.posicion, 'PORTERO');
  assert.equal(elena.dorsal, '25');

  // Verify C.D. SAMPER rival was NEVER imported
  assert.equal(savedRoster.some((p: any) => p.codjugador === '777777'), false);

  // Verify INFANTIL B roster untouched
  const infantilRoster = JSON.parse(localStorage.getItem('team_roster_INFANTIL B') || '[]');
  assert.equal(infantilRoster.length, 1);
  assert.equal(infantilRoster[0].nombre, 'Asier');

  // 2nd Run -> strictly idempotent (zero changes, zero duplicates)
  const res2 = await importRayoVallecanoBActasToSeniorFemenino({ skipCloudPush: true });
  assert.equal(res2.addedCount, 0);
  assert.equal(res2.updatedCount, 0);
  assert.equal(res2.existingRecognizedCount, 4);
  assert.equal(res2.changed, false);
  assert.equal(res2.totalRosterAfter, 17);
});

test('respects deleted player tombstones in SENIOR FEMENINO during automatic import', async () => {
  localStorage.setItem(
    `team_deleted_players_${SENIOR_FEMENINO_TARGET_TEAM}`,
    JSON.stringify([{ id: buildDeterministicRffmPlayerUuid('900300'), fullName: 'baja manual' }])
  );

  seedRayoCacheInIdb({
    scopeKey: 't22::c27786100::g27786685::cod_24214439',
    temporadaId: '22',
    competicionId: '27786100',
    grupoId: '27786685',
    canonicalTeamKey: 'cod_24214439',
    teamDisplayName: "S.A.D. FUNDACIÓN RAYO VALLECANO 'B'",
    matchDurationMinutes: 90,
    updatedAt: '2026-12-20T10:00:00.000Z',
    actasByCodacta: {
      '5688700': {
        codacta: '5688700',
        actaUrl: 'https://www.rffm.es/acta-partido/5688700',
        jornada: 12,
        fecha: '13/12/2026',
        local: "S.A.D. FUNDACIÓN RAYO VALLECANO 'B'",
        visitante: 'RIVAL X',
        targetTeamSide: 'local',
        targetTeamNameInActa: "S.A.D. FUNDACIÓN RAYO VALLECANO 'B'",
        rivalTeamNameInActa: 'RIVAL X',
        golesLocal: 1,
        golesVisitante: 0,
        golesEquipo: 1,
        golesRival: 0,
        actaCerrada: true,
        matchDurationMinutes: 90,
        teamIntegrityStatus: 'completo',
        substitutionsRecordedCount: 0,
        extractedAt: '2026-12-20T10:00:00.000Z',
        players: [
          makeAppearance({
            codjugador: '900300',
            authorizedName: 'MANUAL, BAJA',
            dorsal: '18',
          }),
        ],
      },
    },
  });

  const res = await importRayoVallecanoBActasToSeniorFemenino({ skipCloudPush: true });
  assert.equal(res.addedCount, 0);
  assert.equal(res.skippedDeletedCount, 1);
});
