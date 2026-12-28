import test from 'node:test';
import assert from 'node:assert/strict';
import { Player } from '@/types';
import {
  filterScoutingPlayers,
  normalizeFilterValue,
  resolveAssignedClubTeamKey,
} from '@/lib/playersFilter';

const SAMPLE_PLAYERS: Player[] = [
  {
    id: 'p1',
    nombre: 'Laura',
    apellidos: 'Gutiérrez',
    posicion: 'PIVOTE',
    potencial: 5,
    estado: 'Fichado',
    equipo_asignado: 'SENIOR FEMENINO',
    equipo_actual: 'CLUB',
    lateralidad: 'Derecho',
    anio_nacimiento: 2005,
    observador: 'Ángel',
  },
  {
    id: 'p2',
    nombre: 'Lucía',
    apellidos: 'Sánchez',
    posicion: 'DELANTERO',
    potencial: 4,
    estado: 'Interesa',
    equipo_asignado: 'SENIOR FEMENINO',
    equipo_actual: 'Rayo Vallecano',
    lateralidad: 'Izquierdo',
    anio_nacimiento: 2006,
    observador: 'Alejandro',
  },
  {
    id: 'p3',
    nombre: 'Paula',
    apellidos: 'Martín',
    posicion: 'LATERAL DERECHO',
    potencial: 4,
    estado: 'Fichado',
    equipo_asignado: 'INFANTIL B',
    equipo_actual: 'SENIOR FEMENINO', // Origen distinto al asignado: nunca debe mezclarse
    lateralidad: 'Derecho',
    anio_nacimiento: 2012,
    observador: 'Ángel',
  },
  {
    id: 'p4',
    nombre: 'Sofía',
    apellidos: 'López',
    posicion: 'EXTREMO IZQUIERDO',
    potencial: 3,
    estado: 'Fichado',
    equipo_asignado: 'CADETE A',
    equipo_actual: 'Madrid CFF',
    lateralidad: 'Izquierdo',
    anio_nacimiento: 2010,
    observador: '',
  },
  {
    id: 'p5',
    nombre: 'Elena',
    apellidos: 'Ruiz',
    posicion: 'PORTERO',
    potencial: 2,
    estado: 'Rechazado',
    equipo_asignado: '',
    equipo_actual: 'SENIOR FEMENINO',
    lateralidad: 'Ambidiestro',
    anio_nacimiento: 2004,
    observador: 'Alejandro',
  },
  {
    id: 'p6',
    nombre: 'Claudia',
    apellidos: 'Pérez',
    posicion: 'CENTRAL',
    potencial: 5,
    estado: 'Fichado' as any,
    equipo_asignado: '  senior femenino  ',
    equipo_actual: 'Getafe Femenino',
    lateralidad: 'Derecho',
    anio_nacimiento: 2003,
    observador: 'Ángel',
  },
];

test('PRUEBA 1: Filtro Estado "Fichado" excluye cualquier jugador Interesa, Rechazado u otro estado', () => {
  const result = filterScoutingPlayers(SAMPLE_PLAYERS, { status: 'Fichado' });
  assert.deepEqual(
    result.map((p) => p.id),
    ['p1', 'p3', 'p4', 'p6']
  );
  assert.ok(result.every((p) => normalizeFilterValue(p.estado) === 'fichado'));
  assert.equal(
    result.some((p) => p.estado === 'Interesa' || p.estado === 'Rechazado'),
    false
  );
});

test('PRUEBA 2: Filtro Equipo Asignado "SENIOR FEMENINO" excluye INFANTIL B, CADETE A y no mezcla equipo_actual', () => {
  const result = filterScoutingPlayers(SAMPLE_PLAYERS, {
    equipoAsignado: 'SENIOR FEMENINO',
  });
  assert.deepEqual(
    result.map((p) => p.id),
    ['p1', 'p2', 'p6']
  );
  assert.equal(
    result.some((p) => p.id === 'p3' || p.id === 'p4' || p.id === 'p5'),
    false
  );
  assert.ok(
    result.every(
      (p) =>
        resolveAssignedClubTeamKey(p.equipo_asignado) ===
        resolveAssignedClubTeamKey('SENIOR FEMENINO')
    )
  );
});

test('PRUEBA 3: Combinación AND Fichado + SENIOR FEMENINO devuelve solo quienes cumplen ambas condiciones', () => {
  const result = filterScoutingPlayers(SAMPLE_PLAYERS, {
    status: 'Fichado',
    equipoAsignado: 'SENIOR FEMENINO',
  });
  assert.deepEqual(
    result.map((p) => p.id),
    ['p1', 'p6']
  );
  // p2 es SENIOR FEMENINO pero Interesa -> excluida
  // p3 es Fichado pero INFANTIL B -> excluida
  // p4 es Fichado pero CADETE A -> excluida
  assert.equal(result.length, 2);
});

test('PRUEBA 4: Limpieza de filtros restablece todos los resultados generales sin alterar registros', () => {
  const filtered = filterScoutingPlayers(SAMPLE_PLAYERS, {
    status: 'Fichado',
    equipoAsignado: 'SENIOR FEMENINO',
    position: 'PORTERO',
  });
  assert.equal(filtered.length, 0);

  const cleared = filterScoutingPlayers(SAMPLE_PLAYERS, {
    search: '',
    status: '',
    position: '',
    lateralidad: '',
    birthYear: '',
    equipoAsignado: '',
    equipoActual: '',
    observador: '',
  });
  assert.deepEqual(
    cleared.map((p) => p.id),
    SAMPLE_PLAYERS.map((p) => p.id)
  );
});

test('PRUEBA 5: Combinación AND de demarcación, equipo de origen, observador, sin asignar y búsqueda normalizada', () => {
  // Demarcación LATERAL incluye LATERAL DERECHO
  const laterals = filterScoutingPlayers(SAMPLE_PLAYERS, { position: 'LATERAL' });
  assert.deepEqual(
    laterals.map((p) => p.id),
    ['p3']
  );

  // Demarcación MEDIO CENTRO DEFENSIVO incluye PIVOTE
  const mcd = filterScoutingPlayers(SAMPLE_PLAYERS, {
    position: 'MEDIO CENTRO DEFENSIVO',
  });
  assert.deepEqual(
    mcd.map((p) => p.id),
    ['p1']
  );

  // Equipo de origen filtra exclusivamente equipo_actual (no equipo_asignado)
  const originRayo = filterScoutingPlayers(SAMPLE_PLAYERS, {
    equipoActual: 'rayo',
  });
  assert.deepEqual(
    originRayo.map((p) => p.id),
    ['p2']
  );

  // Sin asignar equipo
  const sinEquipo = filterScoutingPlayers(SAMPLE_PLAYERS, {
    equipoAsignado: 'SIN_ASIGNAR',
  });
  assert.deepEqual(
    sinEquipo.map((p) => p.id),
    ['p5']
  );

  // Sin asignar observador
  const sinObs = filterScoutingPlayers(SAMPLE_PLAYERS, {
    observador: 'SIN_ASIGNAR',
  });
  assert.deepEqual(
    sinObs.map((p) => p.id),
    ['p4']
  );

  // Búsqueda con acentos ignorados y varias palabras
  const bySearch = filterScoutingPlayers(SAMPLE_PLAYERS, {
    search: 'claudia getafe',
    status: 'fichado',
    equipoAsignado: 'SENIOR FEMENINO',
  });
  assert.deepEqual(
    bySearch.map((p) => p.id),
    ['p6']
  );
});

test('PRUEBA 6: Regresión de fusión local (scouting_local_players sobrescribiendo estado/equipo no rompe el filtro)', () => {
  // Simula un registro en BD con estado Fichado y SENIOR FEMENINO que fue editado localmente a Interesa + CADETE A
  const dbRow: Player = {
    id: 'p-edit',
    nombre: 'Ana',
    apellidos: 'Torres',
    posicion: 'INTERIOR',
    potencial: 4,
    estado: 'Fichado',
    equipo_asignado: 'SENIOR FEMENINO',
  };
  const localOverride: Player = {
    ...dbRow,
    estado: 'Interesa',
    equipo_asignado: 'CADETE A',
  };
  const merged = [{ ...dbRow, ...localOverride }];

  assert.equal(
    filterScoutingPlayers(merged, { status: 'Fichado' }).length,
    0
  );
  assert.equal(
    filterScoutingPlayers(merged, { equipoAsignado: 'SENIOR FEMENINO' }).length,
    0
  );
  assert.deepEqual(
    filterScoutingPlayers(merged, {
      status: 'Interesa',
      equipoAsignado: 'CADETE A',
    }).map((p) => p.id),
    ['p-edit']
  );
});
