import { supabase } from '@/lib/supabase';
import { JUGADORAS_ADJUNTAS } from '@/data/jugadorasData';
import { isDummyUnsplashPhoto } from '@/lib/utils';
import {
  ensureScoutingPlayersHydrated,
  getScoutingLocalPlayers,
  saveScoutingLocalPlayers,
} from '@/lib/scoutingPlayersStore';

import {
  getTeamRosterCloudMeta,
  getTeamRosterDeletedTombstones,
  isPlayerMarkedDeleted,
} from '@/lib/rosterSync';

export async function syncJugadorasToDatabaseAndLocalStorage() {
  try {
    // 1. Purge legacy dummy unsplash avatar photos from IndexedDB / local storage
    try {
      await ensureScoutingPlayersHydrated();
      const scList = getScoutingLocalPlayers();
      if (scList.length > 0) {
        let scChanged = false;
        const cleanedScList = scList.map((p) => {
          if (p.foto_url && isDummyUnsplashPhoto(p.foto_url)) {
            scChanged = true;
            return { ...p, foto_url: '' };
          }
          return p;
        });
        if (scChanged) {
          await saveScoutingLocalPlayers(cleanedScList);
        }
      }

      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith('team_roster_') && !k.startsWith('team_roster_cloud_meta_')) {
          const raw = localStorage.getItem(k);
          if (raw) {
            const parsed = JSON.parse(raw);
            if (!Array.isArray(parsed)) continue;
            let rosterChanged = false;
            const cleanedRoster = parsed.map(p => {
              if (p?.foto_url && isDummyUnsplashPhoto(p.foto_url)) {
                rosterChanged = true;
                return { ...p, foto_url: '' };
              }
              return p;
            });
            if (rosterChanged) {
              localStorage.setItem(k, JSON.stringify(cleanedRoster));
            }
          }
        }
      }
    } catch (cleanErr) {
      console.warn('Error during legacy photo purge:', cleanErr);
    }

    // 2. Clear any dummy unsplash photos in remote Supabase
    try {
      const { data: dbPlayersWithUnsplash } = await supabase
        .from('players')
        .select('id, foto_url')
        .ilike('foto_url', '%unsplash%');

      if (dbPlayersWithUnsplash && dbPlayersWithUnsplash.length > 0) {
        for (const p of dbPlayersWithUnsplash) {
          if (isDummyUnsplashPhoto(p.foto_url)) {
            await supabase
              .from('players')
              .update({ foto_url: null })
              .eq('id', p.id);
          }
        }
      }
    } catch (remoteCleanErr) {
      console.warn('Could not clean remote unsplash placeholders:', remoteCleanErr);
    }

    const isAlreadySeeded = localStorage.getItem('app_seeded_jugadoras_init_v2');
    const cloudMeta = getTeamRosterCloudMeta('SENIOR FEMENINO');
    const deletedTombstones = getTeamRosterDeletedTombstones('SENIOR FEMENINO');
    if (isAlreadySeeded || cloudMeta?.authoritative || deletedTombstones.length > 0) {
      localStorage.setItem('app_seeded_jugadoras_init_v2', 'true');
      return;
    }

    console.log('Iniciando inicialización de las jugadoras base...');

    const officialRoster = JUGADORAS_ADJUNTAS
      .filter((j) => !isPlayerMarkedDeleted(j, deletedTombstones))
      .map((j) => ({
        id: j.id,
        nombre: j.nombre,
        apellidos: j.apellidos,
        dorsal: j.dorsal,
        posicion: j.posicion,
        foto_url: '',
        anio_nacimiento: j.anio_nacimiento,
        fecha_nacimiento: j.fecha_nacimiento,
        lateralidad: j.lateralidad || 'Derecho',
        estado_fisico: 'Disponible',
        equipo_asignado: 'SENIOR FEMENINO',
        es_plantilla: true,
        origen: 'plantilla',
        email: `${j.nombre.toLowerCase().replace(/\s+/g, '')}@fundacionafe.es`
      }));

    const rosterKey = 'team_roster_SENIOR FEMENINO';
    const existing = localStorage.getItem(rosterKey);
    if (!existing || JSON.parse(existing).length === 0) {
      localStorage.setItem(rosterKey, JSON.stringify(officialRoster));
    }

    // 2. Sync initial records to Supabase `players` table only if empty
    try {
      const { data: existingDbPlayers } = await supabase
        .from('players')
        .select('id')
        .limit(1);

      if (!existingDbPlayers || existingDbPlayers.length === 0) {
        const { data: { user } } = await supabase.auth.getUser();

        const payloads = JUGADORAS_ADJUNTAS.map((j) => ({
          id: j.id,
          nombre: j.nombre,
          apellidos: j.apellidos,
          posicion: j.posicion,
          dorsal: j.dorsal,
          lateralidad: j.lateralidad || 'Derecho',
          anio_nacimiento: j.anio_nacimiento,
          fecha_nacimiento: j.fecha_nacimiento,
          foto_url: null,
          estado: 'Fichado',
          potencial: j.potencial,
          equipo_actual: j.equipo_actual || 'CLUB',
          equipo_asignado: 'SENIOR FEMENINO',
          created_by: user?.id || undefined,
          observaciones: `Posición principal: ${j.posicion_detalle}. Fecha nacimiento: ${j.fecha_nacimiento}`
        }));

        for (const payload of payloads) {
          try {
            const { error } = await supabase.from('players').upsert(payload);
            if (error) {
              const { fecha_nacimiento, equipo_asignado, ...fallback } = payload;
              await supabase.from('players').upsert(fallback);
            }
          } catch (err) {
            console.warn('Error seeding player to Supabase:', payload.nombre, err);
          }
        }
      }
    } catch (e) {
      console.warn('Supabase initial seed check failover:', e);
    }

    localStorage.setItem('app_seeded_jugadoras_init_v2', 'true');
    console.log('Inicialización completada con éxito.');
  } catch (err) {
    console.error('Error durante la inicialización de jugadoras:', err);
  }
}


