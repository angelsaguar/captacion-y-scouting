import React, { useState, useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Textarea } from '@/components/ui/textarea';
import { 
  Users, 
  Settings, 
  Trash2, 
  Upload, 
  Shuffle, 
  Bookmark, 
  BookOpen, 
  Download, 
  Award, 
  ArrowRightLeft, 
  HelpCircle, 
  Plus, 
  Copy, 
  Check, 
  Undo,
  Clipboard,
  FileText,
  HelpCircle as QuestionIcon,
  Cloud,
  CloudLightning,
  CloudOff,
  Database,
  Pencil,
  RotateCcw,
  Move,
  X,
  FileDown,
  Loader2,
  Printer
} from 'lucide-react';
import { toast } from 'sonner';
import { useAuthStore } from '@/store/useAuthStore';
import {
  canCreateOrEditRecords,
  canDeleteRecords,
  DENY_DELETE_TOOLTIP,
} from '@/lib/permissions';
import { supabase } from '@/lib/supabase';
import {
  ensureScoutingPlayersHydrated,
  getScoutingLocalPlayers,
  SCOUTING_PLAYERS_UPDATED_EVENT,
} from '@/lib/scoutingPlayersStore';
import * as XLSX from 'xlsx';
import { jsPDF } from 'jspdf';
import html2canvas from 'html2canvas';
import { format } from 'date-fns';
import { JUGADORAS_ADJUNTAS } from '@/data/jugadorasData';
import { cleanPhotoUrl, normalizePlayerNameKey } from '@/lib/utils';
import {
  getPlayerUpdatedAtMs,
  getTeamRosterCloudMeta,
  getTeamRosterDeletedTombstones,
  hasExplicitConflictingTeam,
  isDemoOrCorruptedRosterPlayer,
  isPlayerMarkedDeleted,
  isStrictScopedPlayerMatch,
  normalizeDeletedPlayerTombstones,
  saveTeamRosterDeletedTombstones,
} from '@/lib/rosterSync';
import { syncAllClubDataWithFirestore } from '@/lib/clubAccessAndSync';

// Constants for teams as specified by the user
const TEAMS_F11 = [
  'SENIOR FEMENINO',
  'SENIOR MASCULINO',
  'JUVENIL A',
  'JUVENIL B',
  'CADETE A',
  'CADETE B',
  'INFANTIL A',
  'INFANTIL B',
  'INFANTIL C',
  'ALEVIN A F11'
];

const TEAMS_F7 = [
  'ALEVIN A F7',
  'ALEVIN B F7',
  'BENJAMIN A',
  'BENJAMIN B',
  'BENJAMIN C',
  'PRE BENJAMIN A',
  'PREBENJAMIN B'
];

// Combine all teams for general operations
const ALL_TEAMS = [...TEAMS_F11, ...TEAMS_F7];

export interface PlayerRoster {
  id: string;
  nombre: string;
  apellidos?: string;
  dorsal?: string | number;
  posicion?: string;
  posicionOriginal?: string;
  lateralidad?: string;
  foto_url?: string;
}

export function getTacticalPositionAffinity(
  playerPosStr: string,
  pos: TacticalPosition,
  playerLateralidad?: string
): number {
  if (!playerPosStr) return 500;
  
  const raw = playerPosStr
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
  
  const posLabel = pos.label
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
  const posId = pos.id.toUpperCase();

  // 1. Portero / Portera / Arquero / Guardameta
  const isGoalkeeper = raw.includes('porter') || raw.includes('arquer') || raw.includes('guardameta') || raw === 'por' || raw === 'gk';
  const isPosGk = posId === 'GK' || posLabel.includes('porter');
  if (isGoalkeeper) {
    return isPosGk ? 10000 : -10000;
  }
  if (isPosGk) {
    return -10000;
  }

  // Exact match with label or short label
  if (posLabel === raw || pos.shortLabel.toLowerCase() === raw) {
    return 9800;
  }

  // 2. Lateral Izquierdo / Carrilero Zurdo
  const isLatIzq = (raw.includes('lateral') || raw.includes('carril') || raw === 'li' || raw === 'lci' || raw === 'cri') && 
                   (raw.includes('izq') || raw.includes('zur') || playerLateralidad === 'Izquierdo');
  if (isLatIzq) {
    if (posId === 'LI' || posId === 'CAR_I' || posLabel.includes('lateral izquierdo') || posLabel.includes('carrilero izquierdo')) return 9500;
    if (posId === 'DFC1' || posId === 'DFC_I' || posLabel.includes('central izquierdo') || posLabel.includes('cierre izquierdo')) return 4000;
    if (posId.startsWith('DFC') || posId === 'DFC') return 2500;
    if (posId === 'LD' || posId === 'CAR_D' || posLabel.includes('derech')) return -2000;
    return 1000;
  }

  // 3. Lateral Derecho / Carrilero Diestro
  const isLatDer = (raw.includes('lateral') || raw.includes('carril') || raw === 'ld' || raw === 'lcd' || raw === 'crd') && 
                   (raw.includes('der') || raw.includes('die') || playerLateralidad === 'Derecho');
  if (isLatDer) {
    if (posId === 'LD' || posId === 'CAR_D' || posLabel.includes('lateral derecho') || posLabel.includes('carrilero derecho')) return 9500;
    if (posId === 'DFC2' || posId === 'DFC_D' || posLabel.includes('central derecho') || posLabel.includes('cierre derecho')) return 4000;
    if (posId.startsWith('DFC') || posId === 'DFC') return 2500;
    if (posId === 'LI' || posId === 'CAR_I' || posLabel.includes('izquierd')) return -2000;
    return 1000;
  }

  // 4. Lateral genérico (sin banda específica)
  if (raw.includes('lateral') || raw.includes('carril') || raw === 'lat') {
    if (posId === 'LI' || posId === 'LD' || posId === 'CAR_I' || posId === 'CAR_D' || posLabel.includes('lateral')) return 9000;
    if (posId.startsWith('DFC') || posId === 'DFC') return 3500;
    return 1000;
  }

  // 5. Central Zurdo / Central Izquierdo
  const isCentZurdo = (raw.includes('central') || raw.includes('cierre') || raw === 'dfc' || raw === 'cz') && 
                      (raw.includes('zur') || raw.includes('izq') || playerLateralidad === 'Izquierdo');
  if (isCentZurdo) {
    if (posId === 'DFC1' || posId === 'DFC_I' || posLabel.includes('central izquierdo') || posLabel.includes('cierre izquierdo')) return 9500;
    if (posId === 'DFC_C' || posId === 'DFC' || posLabel.includes('libero') || posLabel.includes('cierre')) return 8000;
    if (posId === 'DFC2' || posId === 'DFC_D') return 6500;
    if (posId === 'LI') return 3500;
    if (posId === 'MCD' || posId === 'MCD1') return 3000;
    return 1000;
  }

  // 6. Central Diestro / Central Derecho
  const isCentDiestro = (raw.includes('central') || raw.includes('cierre') || raw === 'dfc' || raw === 'cd') && 
                        (raw.includes('die') || raw.includes('der') || playerLateralidad === 'Derecho');
  if (isCentDiestro) {
    if (posId === 'DFC2' || posId === 'DFC_D' || posLabel.includes('central derecho') || posLabel.includes('cierre derecho')) return 9500;
    if (posId === 'DFC_C' || posId === 'DFC' || posLabel.includes('libero') || posLabel.includes('cierre')) return 8000;
    if (posId === 'DFC1' || posId === 'DFC_I') return 6500;
    if (posId === 'LD') return 3500;
    if (posId === 'MCD' || posId === 'MCD2') return 3000;
    return 1000;
  }

  // 7. Central genérico / Cierre / Líbero
  if (raw.includes('central') || raw.includes('cierre') || raw.includes('libero') || raw === 'dfc' || raw === 'cb') {
    if (posId.startsWith('DFC') || posId === 'DFC' || posLabel.includes('central') || posLabel.includes('cierre') || posLabel.includes('libero')) return 9000;
    if (posId === 'LI' || posId === 'LD') return 3000;
    if (posId.startsWith('MCD')) return 2500;
    return 1000;
  }

  // 8. Defensa genérica
  if (raw.includes('defensa') || raw === 'def') {
    if (posId.startsWith('DFC') || posId === 'DFC' || posId === 'LI' || posId === 'LD' || posLabel.includes('central') || posLabel.includes('lateral')) return 8000;
    if (posId.startsWith('MCD')) return 2500;
    return 1000;
  }

  // 9. Pivote / Medio Centro Defensivo / MCD
  const isPivote = raw.includes('pivote') || raw.includes('defensivo') || raw === 'mcd' || raw.includes('medio defensivo');
  if (isPivote) {
    if (posId === 'MCD' || posId === 'MCD1' || posId === 'MCD2' || posLabel.includes('pivote') || posLabel.includes('defensivo')) return 9500;
    if (posId === 'MC' || posId === 'MC1' || posId === 'MC2' || posLabel.includes('medio centro')) return 6500;
    if (posId.startsWith('DFC') || posId === 'DFC') return 3000;
    return 1500;
  }

  // 10. Interior Izquierdo / Interior Zurdo / Medio Izquierdo
  const isIntIzq = (raw.includes('interior') || raw.includes('medio izq') || raw === 'mi' || raw === 'mci' || raw === 'ii') && 
                   (raw.includes('izq') || raw.includes('zur') || playerLateralidad === 'Izquierdo');
  if (isIntIzq) {
    if (posId === 'MC1' || posId === 'MCI' || (posId === 'MI' && pos.y >= 35) || posLabel.includes('interior izquierdo') || posLabel.includes('medio izquierdo')) return 9500;
    if (posId === 'EI') return 6000;
    if (posId === 'MC' || posLabel.includes('medio centro')) return 5000;
    if (posId === 'MC2' || posId === 'MD' || posLabel.includes('derech')) return 1000;
    return 1500;
  }

  // 11. Interior Derecho / Interior Diestro / Medio Derecho
  const isIntDer = (raw.includes('interior') || raw.includes('medio der') || raw === 'md' || (raw === 'mcd' && posLabel.includes('medio derecho')) || raw === 'id') && 
                   (raw.includes('der') || raw.includes('die') || playerLateralidad === 'Derecho');
  if (isIntDer) {
    if (posId === 'MC2' || (posId === 'MCD' && posLabel.includes('medio derecho')) || (posId === 'MD' && pos.y >= 35) || posLabel.includes('interior derecho') || posLabel.includes('medio derecho')) return 9500;
    if (posId === 'ED') return 6000;
    if (posId === 'MC' || posLabel.includes('medio centro')) return 5000;
    if (posId === 'MC1' || posId === 'MI' || posLabel.includes('izquierd')) return 1000;
    return 1500;
  }

  // 12. Interior genérico
  if (raw.includes('interior')) {
    if (posId === 'MC1' || posId === 'MC2' || posId === 'MCI' || posId === 'MI' || posId === 'MD' || posLabel.includes('interior')) return 9000;
    if (posId === 'MC' || posLabel.includes('medio centro')) return 7000;
    if (posId === 'MCO') return 6000;
    return 2000;
  }

  // 13. Mediapunta / Enganche / MCO
  if (raw.includes('mediapunta') || raw.includes('media punta') || raw.includes('enganche') || raw === 'mco' || raw === 'mp') {
    if (posId === 'MCO' || posLabel.includes('mediapunta') || posLabel.includes('enganche')) return 9500;
    if (posId === 'MI' || posId === 'MD') return 6500;
    if (posId === 'MC' || posId === 'MC1' || posId === 'MC2') return 6000;
    if (posId.startsWith('DC') || posId === 'DC') return 5500;
    return 2000;
  }

  // 14. Medio Centro / Mediocentro / Centrocampista / Volante
  if (raw.includes('medio') || raw.includes('centro') || raw.includes('centrocampista') || raw.includes('volante') || raw === 'mc') {
    if (posId === 'MC' || posId === 'MC1' || posId === 'MC2' || posLabel.includes('medio centro') || posLabel.includes('medio')) return 8800;
    if (posId.startsWith('MCD')) return 7000;
    if (posId === 'MCO') return 6500;
    return 2000;
  }

  // 15. Extremo Izquierdo / Extrema Izquierda
  const isExtIzq = (raw.includes('extremo') || raw.includes('extrema') || raw === 'ei') && 
                   (raw.includes('izq') || raw.includes('zur') || playerLateralidad === 'Izquierdo');
  if (isExtIzq) {
    if (posId === 'EI' || posLabel.includes('extremo izquierdo') || posLabel.includes('extrema izquierda')) return 9500;
    if (posId === 'MI' && pos.y < 45) return 8000;
    if (posId === 'DC1' || posId === 'DC') return 5500;
    if (posId === 'ED' || posLabel.includes('derech')) return -2000;
    return 1500;
  }

  // 16. Extremo Derecho / Extrema Derecha
  const isExtDer = (raw.includes('extremo') || raw.includes('extrema') || raw === 'ed') && 
                   (raw.includes('der') || raw.includes('die') || playerLateralidad === 'Derecho');
  if (isExtDer) {
    if (posId === 'ED' || posLabel.includes('extremo derecho') || posLabel.includes('extrema derecha')) return 9500;
    if (posId === 'MD' && pos.y < 45) return 8000;
    if (posId === 'DC2' || posId === 'DC') return 5500;
    if (posId === 'EI' || posLabel.includes('izquierd')) return -2000;
    return 1500;
  }

  // 17. Extremo genérico
  if (raw.includes('extremo') || raw.includes('extrema')) {
    if (posId === 'EI' || posId === 'ED' || posLabel.includes('extremo')) return 9000;
    if (posId.startsWith('DC') || posId === 'DC') return 6000;
    if (posId === 'MI' || posId === 'MD') return 6000;
    return 2000;
  }

  // 18. Delantero / Delantera / Delantero Centro / Punta / Ariete
  if (raw.includes('delanter') || raw.includes('punta') || raw.includes('ariete') || raw === 'dc') {
    if (posId === 'DC' || posId === 'DC1' || posId === 'DC2' || posLabel.includes('delanter') || posLabel.includes('punta')) return 9500;
    if (posId === 'MCO') return 5500;
    if (posId === 'EI' || posId === 'ED') return 5000;
    return 1500;
  }

  return 1000;
}

export interface TacticalPosition {
  id: string;
  label: string;
  shortLabel: string;
  x: number; // Percentage from left (0 to 100)
  y: number; // Percentage from top (0 to 100)
}

// Tactical systems definitions
const SYSTEMS_F11: Record<string, TacticalPosition[]> = {
  '1-4-3-3': [
    { id: 'GK', label: 'Portero', shortLabel: 'POR', x: 50, y: 88 },
    { id: 'LI', label: 'Lateral Izquierdo', shortLabel: 'LI', x: 15, y: 70 },
    { id: 'DFC1', label: 'Central Izquierdo', shortLabel: 'CTI', x: 38, y: 75 },
    { id: 'DFC2', label: 'Central Derecho', shortLabel: 'CTD', x: 62, y: 75 },
    { id: 'LD', label: 'Lateral Derecho', shortLabel: 'LD', x: 85, y: 70 },
    { id: 'MCD', label: 'Pivote Defensivo', shortLabel: 'MCD', x: 50, y: 56 },
    { id: 'MC1', label: 'Interior Izquierdo', shortLabel: 'MCI', x: 28, y: 44 },
    { id: 'MC2', label: 'Interior Derecho', shortLabel: 'MCD', x: 72, y: 44 },
    { id: 'EI', label: 'Extremo Izquierdo', shortLabel: 'EI', x: 18, y: 22 },
    { id: 'ED', label: 'Extremo Derecho', shortLabel: 'ED', x: 82, y: 22 },
    { id: 'DC', label: 'Delantero Centro', shortLabel: 'DC', x: 50, y: 15 }
  ],
  '1-4-4-2': [
    { id: 'GK', label: 'Portero', shortLabel: 'POR', x: 50, y: 88 },
    { id: 'LI', label: 'Lateral Izquierdo', shortLabel: 'LI', x: 15, y: 70 },
    { id: 'DFC1', label: 'Central Izquierdo', shortLabel: 'CTI', x: 38, y: 75 },
    { id: 'DFC2', label: 'Central Derecho', shortLabel: 'CTD', x: 62, y: 75 },
    { id: 'LD', label: 'Lateral Derecho', shortLabel: 'LD', x: 85, y: 70 },
    { id: 'MCI', label: 'Medio Izquierdo', shortLabel: 'MI', x: 18, y: 48 },
    { id: 'MC1', label: 'Medio Centro 1', shortLabel: 'MC1', x: 38, y: 52 },
    { id: 'MC2', label: 'Medio Centro 2', shortLabel: 'MC2', x: 62, y: 52 },
    { id: 'MCD', label: 'Medio Derecho', shortLabel: 'MD', x: 82, y: 48 },
    { id: 'DC1', label: 'Delantero Centro Izquierdo', shortLabel: 'DC1', x: 33, y: 20 },
    { id: 'DC2', label: 'Delantero Centro Derecho', shortLabel: 'DC2', x: 67, y: 20 }
  ],
  '1-4-4-2 (en rombo)': [
    { id: 'GK', label: 'Portero', shortLabel: 'POR', x: 50, y: 88 },
    { id: 'LI', label: 'Lateral Izquierdo', shortLabel: 'LI', x: 15, y: 70 },
    { id: 'DFC1', label: 'Central Izquierdo', shortLabel: 'CTI', x: 38, y: 75 },
    { id: 'DFC2', label: 'Central Derecho', shortLabel: 'CTD', x: 62, y: 75 },
    { id: 'LD', label: 'Lateral Derecho', shortLabel: 'LD', x: 85, y: 70 },
    { id: 'MCD', label: 'Pivote Defensivo', shortLabel: 'MCD', x: 50, y: 58 },
    { id: 'MC1', label: 'Interior Izquierdo', shortLabel: 'MCI', x: 26, y: 44 },
    { id: 'MC2', label: 'Interior Derecho', shortLabel: 'MCD', x: 74, y: 44 },
    { id: 'MCO', label: 'Mediapunta / Enganche', shortLabel: 'MCO', x: 50, y: 30 },
    { id: 'DC1', label: 'Delantero Izquierdo', shortLabel: 'DC1', x: 35, y: 16 },
    { id: 'DC2', label: 'Delantero Derecho', shortLabel: 'DC2', x: 65, y: 16 }
  ],
  '1-4-2-3-1': [
    { id: 'GK', label: 'Portero', shortLabel: 'POR', x: 50, y: 88 },
    { id: 'LI', label: 'Lateral Izquierdo', shortLabel: 'LI', x: 15, y: 70 },
    { id: 'DFC1', label: 'Central Izquierdo', shortLabel: 'CTI', x: 38, y: 75 },
    { id: 'DFC2', label: 'Central Derecho', shortLabel: 'CTD', x: 62, y: 75 },
    { id: 'LD', label: 'Lateral Derecho', shortLabel: 'LD', x: 85, y: 70 },
    { id: 'MCD1', label: 'Pivote Izquierdo', shortLabel: 'PIV I', x: 35, y: 56 },
    { id: 'MCD2', label: 'Pivote Derecho', shortLabel: 'PIV D', x: 65, y: 56 },
    { id: 'MI', label: 'Mediapunta Izquierda', shortLabel: 'MI', x: 18, y: 34 },
    { id: 'MCO', label: 'Mediapunta Centro', shortLabel: 'MCO', x: 50, y: 32 },
    { id: 'MD', label: 'Mediapunta Derecha', shortLabel: 'MD', x: 82, y: 34 },
    { id: 'DC', label: 'Delantero Centro', shortLabel: 'DC', x: 50, y: 15 }
  ],
  '1-3-2-3-2': [
    { id: 'GK', label: 'Portero', shortLabel: 'POR', x: 50, y: 88 },
    { id: 'DFC1', label: 'Central Izquierdo', shortLabel: 'DFC I', x: 25, y: 74 },
    { id: 'DFC_C', label: 'Central Líbero', shortLabel: 'LIB', x: 50, y: 78 },
    { id: 'DFC2', label: 'Central Derecho', shortLabel: 'DFC D', x: 75, y: 74 },
    { id: 'MCD1', label: 'Pivote Izquierdo', shortLabel: 'PIV I', x: 35, y: 58 },
    { id: 'MCD2', label: 'Pivote Derecho', shortLabel: 'PIV D', x: 65, y: 58 },
    { id: 'MI', label: 'Interior / Extremo Izq', shortLabel: 'MI', x: 18, y: 38 },
    { id: 'MCO', label: 'Mediapunta / Enganche', shortLabel: 'MCO', x: 50, y: 34 },
    { id: 'MD', label: 'Interior / Extremo Der', shortLabel: 'MD', x: 82, y: 38 },
    { id: 'DC1', label: 'Delantero Izquierdo', shortLabel: 'DC1', x: 35, y: 16 },
    { id: 'DC2', label: 'Delantero Derecho', shortLabel: 'DC2', x: 65, y: 16 }
  ],
  '1-3-5-2': [
    { id: 'GK', label: 'Portero', shortLabel: 'POR', x: 50, y: 88 },
    { id: 'DFC_I', label: 'Central Izquierdo', shortLabel: 'DFC I', x: 25, y: 74 },
    { id: 'DFC_C', label: 'Líbero / Central', shortLabel: 'LIB', x: 50, y: 78 },
    { id: 'DFC_D', label: 'Central Derecho', shortLabel: 'DFC D', x: 75, y: 74 },
    { id: 'CAR_I', label: 'Carrilero Izquierdo', shortLabel: 'CRI', x: 12, y: 50 },
    { id: 'MCD', label: 'Pivote', shortLabel: 'MCV', x: 50, y: 58 },
    { id: 'MC1', label: 'Interior Izquierdo', shortLabel: 'MCI', x: 33, y: 43 },
    { id: 'MC2', label: 'Interior Derecho', shortLabel: 'MCD', x: 67, y: 43 },
    { id: 'CAR_D', label: 'Carrilero Derecho', shortLabel: 'CRD', x: 88, y: 50 },
    { id: 'DC1', label: 'Delantero Izquierdo', shortLabel: 'DC1', x: 33, y: 20 },
    { id: 'DC2', label: 'Delantero Derecho', shortLabel: 'DC2', x: 67, y: 20 }
  ],
  '1-5-3-2': [
    { id: 'GK', label: 'Portero', shortLabel: 'POR', x: 50, y: 88 },
    { id: 'CAR_I', label: 'Lateral Carrilero Izquierdo', shortLabel: 'LCI', x: 12, y: 64 },
    { id: 'DFC_I', label: 'Central Izquierdo', shortLabel: 'CTI', x: 32, y: 74 },
    { id: 'DFC_C', label: 'Líbero / Central', shortLabel: 'LIB', x: 50, y: 78 },
    { id: 'DFC_D', label: 'Central Derecho', shortLabel: 'CTD', x: 68, y: 74 },
    { id: 'CAR_D', label: 'Lateral Carrilero Derecho', shortLabel: 'LCD', x: 88, y: 64 },
    { id: 'MC1', label: 'Interior Izquierdo', shortLabel: 'MCI', x: 28, y: 45 },
    { id: 'MCD', label: 'Pivote / MCD', shortLabel: 'MCD', x: 50, y: 52 },
    { id: 'MC2', label: 'Interior Derecho', shortLabel: 'MCD', x: 72, y: 45 },
    { id: 'DC1', label: 'Delantero Izquierdo', shortLabel: 'DC1', x: 35, y: 18 },
    { id: 'DC2', label: 'Delantero Derecho', shortLabel: 'DC2', x: 65, y: 18 }
  ]
};

const SYSTEMS_F7: Record<string, TacticalPosition[]> = {
  '1-3-2-1': [
    { id: 'GK', label: 'Portero', shortLabel: 'POR', x: 50, y: 88 },
    { id: 'LI', label: 'Lateral Izquierdo', shortLabel: 'LI', x: 22, y: 68 },
    { id: 'DFC', label: 'Cierre', shortLabel: 'CIE', x: 50, y: 72 },
    { id: 'LD', label: 'Lateral Derecho', shortLabel: 'LD', x: 78, y: 68 },
    { id: 'MC1', label: 'Medio Izquierdo', shortLabel: 'MCI', x: 32, y: 44 },
    { id: 'MC2', label: 'Medio Derecho', shortLabel: 'MCD', x: 68, y: 44 },
    { id: 'DC', label: 'Delantero', shortLabel: 'DEL', x: 50, y: 18 }
  ],
  '1-3-1-2': [
    { id: 'GK', label: 'Portero', shortLabel: 'POR', x: 50, y: 88 },
    { id: 'LI', label: 'Lateral Izquierdo', shortLabel: 'LI', x: 22, y: 68 },
    { id: 'DFC', label: 'Cierre', shortLabel: 'CIE', x: 50, y: 72 },
    { id: 'LD', label: 'Lateral Derecho', shortLabel: 'LD', x: 78, y: 68 },
    { id: 'MC', label: 'Medio Centro', shortLabel: 'MED', x: 50, y: 45 },
    { id: 'DC1', label: 'Delantero Izquierdo', shortLabel: 'DL1', x: 33, y: 20 },
    { id: 'DC2', label: 'Delantero Derecho', shortLabel: 'DL2', x: 67, y: 20 }
  ],
  '1-2-3-1': [
    { id: 'GK', label: 'Portero', shortLabel: 'POR', x: 50, y: 88 },
    { id: 'DFC1', label: 'Cierre Izquierdo', shortLabel: 'CI', x: 32, y: 70 },
    { id: 'DFC2', label: 'Cierre Derecho', shortLabel: 'CD', x: 68, y: 70 },
    { id: 'MI', label: 'Interior Izquierdo', shortLabel: 'II', x: 18, y: 44 },
    { id: 'MC', label: 'Medio Centro', shortLabel: 'MED', x: 50, y: 48 },
    { id: 'MD', label: 'Interior Derecho', shortLabel: 'ID', x: 82, y: 44 },
    { id: 'DC', label: 'Delantero', shortLabel: 'DEL', x: 50, y: 18 }
  ],
  '1-2-2-2': [
    { id: 'GK', label: 'Portero', shortLabel: 'POR', x: 50, y: 88 },
    { id: 'DFC1', label: 'Cierre Izquierdo', shortLabel: 'CI', x: 32, y: 70 },
    { id: 'DFC2', label: 'Cierre Derecho', shortLabel: 'CD', x: 68, y: 70 },
    { id: 'MC1', label: 'Medio Centro Izquierdo', shortLabel: 'MI', x: 32, y: 45 },
    { id: 'MC2', label: 'Medio Centro Derecho', shortLabel: 'MD', x: 68, y: 45 },
    { id: 'DC1', label: 'Delantero Izquierdo', shortLabel: 'DL1', x: 32, y: 20 },
    { id: 'DC2', label: 'Delantero Derecho', shortLabel: 'DL2', x: 68, y: 20 }
  ]
};

// Default backups and sample player names (CLUB theme)
const SAMPLE_PLAYERS: Record<string, PlayerRoster[]> = {
  F11: [
    { id: 'p1', nombre: 'Gonzalo Robles', dorsal: 1, posicionOriginal: 'Portero' },
    { id: 'p2', nombre: 'Sergio Marcos', dorsal: 4, posicionOriginal: 'Central' },
    { id: 'p3', nombre: 'Diego López', dorsal: 3, posicionOriginal: 'Lateral Izquierdo' },
    { id: 'p4', nombre: 'Álvaro Martín', dorsal: 2, posicionOriginal: 'Lateral Derecho' },
    { id: 'p5', nombre: 'Carlos Sanz', dorsal: 5, posicionOriginal: 'Central' },
    { id: 'p6', nombre: 'Manuel Guerrero', dorsal: 6, posicionOriginal: 'Pivote' },
    { id: 'p7', nombre: 'Iván Gómez', dorsal: 8, posicionOriginal: 'Interior' },
    { id: 'p8', nombre: 'Jaime Ruiz', dorsal: 10, posicionOriginal: 'Interior' },
    { id: 'p9', nombre: 'Mateo Fernández', dorsal: 11, posicionOriginal: 'Extremo Izquierdo' },
    { id: 'p10', nombre: 'Hugo Ortega', dorsal: 7, posicionOriginal: 'Extremo Derecho' },
    { id: 'p11', nombre: 'Alejandro Ramos', dorsal: 9, posicionOriginal: 'Delantero' },
    { id: 'p12', nombre: 'Roberto Torres', dorsal: 13, posicionOriginal: 'Portero' },
    { id: 'p13', nombre: 'Sandro Navarro', dorsal: 14, posicionOriginal: 'Defensa' },
    { id: 'p14', nombre: 'Marcos Alonso', dorsal: 15, posicionOriginal: 'Centrocampista' },
    { id: 'p15', nombre: 'Víctor Soler', dorsal: 16, posicionOriginal: 'Delantero' }
  ],
  F7: [
    { id: 'f7-1', nombre: 'Lucas Garrido', dorsal: 1, posicionOriginal: 'Portero' },
    { id: 'f7-2', nombre: 'Eric Blanco', dorsal: 3, posicionOriginal: 'Cierre' },
    { id: 'f7-3', nombre: 'Gael Morán', dorsal: 2, posicionOriginal: 'Lateral' },
    { id: 'f7-4', nombre: 'Leo Pastor', dorsal: 4, posicionOriginal: 'Lateral' },
    { id: 'f7-5', nombre: 'Unai Crespo', dorsal: 6, posicionOriginal: 'Medio' },
    { id: 'f7-6', nombre: 'Nico Navarro', dorsal: 8, posicionOriginal: 'Medio' },
    { id: 'f7-7', nombre: 'Iker Salgado', dorsal: 9, posicionOriginal: 'Delantero' },
    { id: 'f7-8', nombre: 'Joel Méndez', dorsal: 13, posicionOriginal: 'Portero' },
    { id: 'f7-9', nombre: 'Álex Delgado', dorsal: 7, posicionOriginal: 'Extremo' }
  ]
};

export default function Campograma() {
  const { user } = useAuthStore();
  const isAdminOrScout = canCreateOrEditRecords(user);
  const canDelete = canDeleteRecords(user);

  // Helper to format/retrieve display dorsal safely (recovers from duplicate name columns in legacy or malformed imports)
  const getDisplayDorsal = (p?: PlayerRoster) => {
    if (!p || !p.dorsal) return '';
    const cleanD = String(p.dorsal).trim();
    if (!cleanD) return '';
    if (cleanD.toLowerCase() === p.nombre.toLowerCase() || cleanD.length > 5) {
      return '';
    }
    return cleanD;
  };

  // Helper to format/retrieve display name containing only first name and first last name, to keep it compact on the pitch
  const formatCompactName = (fullName: string): string => {
    if (!fullName) return '';
    const parts = fullName.trim().split(/\s+/).filter(Boolean);
    if (parts.length <= 2) return parts.join(' ');

    const first = parts[0];
    const second = parts[1];
    const third = parts[2] || '';
    const fourth = parts[3] || '';

    const particles = ['de', 'del', 'la', 'las', 'los', 'da', 'do', 'y'];
    const compoundSeconds = [
      'carlos', 'antonio', 'manuel', 'luis', 'jose', 'josé', 'maría', 'maria', 
      'miguel', 'angel', 'ángel', 'javier', 'david', 'alberto', 'francisco', 
      'ramon', 'ramón', 'jesus', 'jesús', 'ignacio', 'fernando', 'alejandro'
    ];

    // Case 1: First name is compound, e.g. "Juan Carlos García Pérez" (length >= 3)
    if (compoundSeconds.includes(second.toLowerCase()) && !particles.includes(second.toLowerCase())) {
      if (third && particles.includes(third.toLowerCase())) {
        if (fourth && particles.includes(fourth.toLowerCase()) && parts[4]) {
          return `${first} ${second} ${third} ${fourth} ${parts[4]}`;
        }
        if (fourth) {
          return `${first} ${second} ${third} ${fourth}`;
        }
      }
      return `${first} ${second} ${third}`;
    }

    // Case 2: Particles in the first surname, e.g. "Juan de la Rosa"
    if (particles.includes(second.toLowerCase())) {
      if (third && particles.includes(third.toLowerCase()) && fourth) {
        return `${first} ${second} ${third} ${fourth}`;
      }
      return `${first} ${second} ${third}`;
    }

    // Case 3: Standard 3+ words like "Alejandro Ramos Fernández" -> "Alejandro Ramos"
    return `${first} ${second}`;
  };

  // Selected state
  const [selectedSeason, setSelectedSeason] = useState<string>(() => {
    return localStorage.getItem('ud_lapoveda_tactics_selected_season_v1') || '25/26';
  });
  const [selectedTeam, setSelectedTeam] = useState<string>(() => {
    return localStorage.getItem('ud_lapoveda_tactics_selected_team_v1') || 'SENIOR FEMENINO';
  });
  const [selectedFormation, setSelectedFormation] = useState<string>('1-4-3-3');

  // Roster lists for each team (mapped by teamName)
  const [rosters, setRosters] = useState<Record<string, PlayerRoster[]>>({});

  // Tactical arrangements for each team (mapped by teamName)
  // Inside, it holds a record of: { [positionId]: playerRosterId[] }
  const [lineups, setLineups] = useState<Record<string, Record<string, string[]>>>({});

  // Active slot being customized (modal / select picker anchor)
  const [activeSlotId, setActiveSlotId] = useState<string | null>(null);

  // Manual player form
  const [customName, setCustomName] = useState('');
  const [customDorsal, setCustomDorsal] = useState('');
  const [customPos, setCustomPos] = useState('');

  // Editing player states
  const [editingPlayerId, setEditingPlayerId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editDorsal, setEditDorsal] = useState('');
  const [editPos, setEditPos] = useState('');

  // Bulk paste text state
  const [bulkText, setBulkText] = useState('');

  // Active tab state in the right side roster box
  const [activeRosterTab, setActiveRosterTab] = useState<'roster' | 'bulk' | 'manual'>('roster');

  const isF11Mode = TEAMS_F11.includes(selectedTeam);
  const currentSystems = isF11Mode ? SYSTEMS_F11 : SYSTEMS_F7;
  const currentPositions = currentSystems[selectedFormation] || [];

  // Custom manual coordinates for player markers on the pitch
  const [customCoords, setCustomCoords] = useState<Record<string, { x: number; y: number }>>({});
  const pitchRef = useRef<HTMLDivElement>(null);
  const [draggingPosId, setDraggingPosId] = useState<string | null>(null);
  const dragTrackerRef = useRef<{ startX: number; startY: number; moved: boolean; posId: string | null }>({
    startX: 0,
    startY: 0,
    moved: false,
    posId: null
  });

  // Load custom coordinates whenever season, team or formation changes
  useEffect(() => {
    const coordsKey = `ud_lapoveda_custom_coords_v1_${selectedSeason}_${selectedTeam}_${selectedFormation}`;
    const saved = localStorage.getItem(coordsKey);
    if (saved) {
      try {
        setCustomCoords(JSON.parse(saved));
      } catch (e) {
        setCustomCoords({});
      }
    } else {
      setCustomCoords({});
    }
  }, [selectedSeason, selectedTeam, selectedFormation]);

  // Pointer drag handlers for repositioning players freely on the pitch
  const handlePointerDown = (e: React.PointerEvent, posId: string) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    dragTrackerRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      moved: false,
      posId
    };
    setDraggingPosId(posId);
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {}
  };

  const handlePointerMove = (e: React.PointerEvent, posId: string) => {
    if (draggingPosId !== posId || !pitchRef.current) return;
    const dx = Math.abs(e.clientX - dragTrackerRef.current.startX);
    const dy = Math.abs(e.clientY - dragTrackerRef.current.startY);
    if (dx > 3 || dy > 3) {
      dragTrackerRef.current.moved = true;
    }
    if (dragTrackerRef.current.moved) {
      const rect = pitchRef.current.getBoundingClientRect();
      const rawX = ((e.clientX - rect.left) / rect.width) * 100;
      const rawY = ((e.clientY - rect.top) / rect.height) * 100;
      const clampedX = Math.max(6, Math.min(94, Math.round(rawX * 10) / 10));
      const clampedY = Math.max(6, Math.min(94, Math.round(rawY * 10) / 10));
      setCustomCoords(prev => ({
        ...prev,
        [posId]: { x: clampedX, y: clampedY }
      }));
    }
  };

  const handlePointerUp = (e: React.PointerEvent, posId: string) => {
    if (draggingPosId !== posId) return;
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {}

    if (dragTrackerRef.current.moved && pitchRef.current) {
      const coordsKey = `ud_lapoveda_custom_coords_v1_${selectedSeason}_${selectedTeam}_${selectedFormation}`;
      const rect = pitchRef.current.getBoundingClientRect();
      const rawX = ((e.clientX - rect.left) / rect.width) * 100;
      const rawY = ((e.clientY - rect.top) / rect.height) * 100;
      const clampedX = Math.max(6, Math.min(94, Math.round(rawX * 10) / 10));
      const clampedY = Math.max(6, Math.min(94, Math.round(rawY * 10) / 10));
      setCustomCoords(prev => {
        const next = { ...prev, [posId]: { x: clampedX, y: clampedY } };
        localStorage.setItem(coordsKey, JSON.stringify(next));
        return next;
      });
    } else if (!dragTrackerRef.current.moved) {
      setActiveSlotId(prev => prev === posId ? null : posId);
    }

    setDraggingPosId(null);
    dragTrackerRef.current = { startX: 0, startY: 0, moved: false, posId: null };
  };

  const handleResetPositions = () => {
    setCustomCoords({});
    const coordsKey = `ud_lapoveda_custom_coords_v1_${selectedSeason}_${selectedTeam}_${selectedFormation}`;
    localStorage.removeItem(coordsKey);
    toast.success('Posiciones restablecidas a la formación base');
  };

  const hasCustomPositions = Object.keys(customCoords).length > 0;

  // Helper to load roster directly from Plantilla's database/localStorage for the team
  const loadTeamRosterFromPlantilla = (teamName: string): PlayerRoster[] => {
    const key = `team_roster_${teamName}`;
    const saved = localStorage.getItem(key);
    const deletedPlayers = getTeamRosterDeletedTombstones(teamName);
    const cloudMeta = getTeamRosterCloudMeta(teamName);
    const hasCloudAuthority = Boolean(cloudMeta?.authoritative);
    const isSeniorFemenino = teamName === 'SENIOR FEMENINO';

    const officialTeamPlayers = isSeniorFemenino && !hasCloudAuthority ? JUGADORAS_ADJUNTAS : [];

    let currentList: any[] = [];
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) currentList = parsed;
      } catch {}
    }

    // Filter out foreign-team leaks, deleted & demo players
    currentList = currentList.filter(p => {
      if (hasExplicitConflictingTeam(p, teamName)) return false;
      if (isDemoOrCorruptedRosterPlayer(p, teamName)) return false;
      return !isPlayerMarkedDeleted(p, deletedPlayers);
    });

    // Merge official players for Senior Femenino only if cloud snapshot has not established authority
    officialTeamPlayers.forEach(oj => {
      if (!isPlayerMarkedDeleted(oj, deletedPlayers)) {
        const exists = currentList.some(p => isStrictScopedPlayerMatch(p, oj, teamName));
        if (!exists) {
          currentList.push({
            id: oj.id,
            nombre: oj.nombre,
            apellidos: oj.apellidos,
            dorsal: oj.dorsal,
            posicion: oj.posicion,
            lateralidad: oj.lateralidad,
            foto_url: cleanPhotoUrl(oj.foto_url),
            equipo_asignado: teamName,
          });
        }
      }
    });

    // Include signed players explicitly assigned to this team (no unassigned -> SENIOR FEMENINO fallback)
    let signedList: any[] = [];
    try {
      const signedSaved = localStorage.getItem('signed_players');
      if (signedSaved) {
        const parsedSigned = JSON.parse(signedSaved);
        if (Array.isArray(parsedSigned)) {
          signedList = parsedSigned;
          signedList.forEach(sp => {
            if (!sp?.equipo_asignado) return;
            if (sp.equipo_asignado.trim().toUpperCase() !== teamName.trim().toUpperCase()) return;
            if (isDemoOrCorruptedRosterPlayer(sp, teamName)) return;
            if (isPlayerMarkedDeleted(sp, deletedPlayers)) return;
            const exists = currentList.some(p => isStrictScopedPlayerMatch(p, sp, teamName));
            if (!exists) {
              currentList.push({
                id: sp.id,
                codjugador: sp.codjugador,
                nombre: (sp.nombre || '').trim(),
                apellidos: (sp.apellidos || '').trim(),
                dorsal: sp.dorsal || '',
                posicion: sp.posicion || 'JUGADORA',
                lateralidad: sp.lateralidad,
                foto_url: cleanPhotoUrl(sp.foto_url),
                equipo_asignado: teamName,
                _updatedAtMs: getPlayerUpdatedAtMs(sp, 0) || undefined,
              });
            }
          });
        }
      }
    } catch {}

    // Include IndexedDB-backed local scouting players explicitly assigned to this team
    const scList = getScoutingLocalPlayers();
    if (scList.length > 0) {
      try {
        scList.forEach(sp => {
          if (!sp?.equipo_asignado) return;
          if (sp.equipo_asignado.trim().toUpperCase() !== teamName.trim().toUpperCase()) return;
          if (isDemoOrCorruptedRosterPlayer(sp, teamName)) return;
          if (isPlayerMarkedDeleted(sp, deletedPlayers)) return;
          const exists = currentList.some(p => isStrictScopedPlayerMatch(p, sp, teamName));
          if (!exists && (sp.estado === 'Fichado' || (sp as any).es_plantilla)) {
            currentList.push({
              id: sp.id,
              codjugador: (sp as any).codjugador,
              nombre: sp.nombre,
              apellidos: sp.apellidos,
              dorsal: sp.dorsal || '',
              posicion: sp.posicion || 'JUGADORA',
              lateralidad: sp.lateralidad,
              foto_url: cleanPhotoUrl(sp.foto_url),
              equipo_asignado: teamName,
              _updatedAtMs: getPlayerUpdatedAtMs(sp, 0) || undefined,
            });
          }
        });
      } catch {}
    }

    let plantillaList: any[] = [];
    try {
      const plantSaved = localStorage.getItem('plantilla_players');
      if (plantSaved) {
        const parsed = JSON.parse(plantSaved);
        if (Array.isArray(parsed)) plantillaList = parsed;
      }
    } catch {}

    // Helper to resolve the player's true official ficha data strictly scoped to `teamName`
    const resolveTrueFichaData = (p: any) => {
      let truePos: string | undefined = undefined;
      let trueLat: string | undefined = undefined;
      let trueDorsal: string | undefined = undefined;
      let trueFoto: string | undefined = undefined;
      const baseTs = getPlayerUpdatedAtMs(p, 0);

      // 1. Signed players (scoped to teamName)
      const foundSigned = signedList.find(sp => isStrictScopedPlayerMatch(sp, p, teamName));
      if (foundSigned) {
        if (foundSigned.posicion && foundSigned.posicion !== 'JUGADORA' && foundSigned.posicion !== 'Campo' && foundSigned.posicion !== 'MEDIOCENTRO') truePos = foundSigned.posicion;
        if (foundSigned.lateralidad) trueLat = foundSigned.lateralidad;
        if (foundSigned.dorsal) trueDorsal = String(foundSigned.dorsal);
        const signedFoto = cleanPhotoUrl(foundSigned.foto_url);
        if (signedFoto && (!cleanPhotoUrl(p.foto_url) || getPlayerUpdatedAtMs(foundSigned, 0) >= baseTs)) {
          trueFoto = signedFoto;
        }
      }

      // 2. Scouting local players (IndexedDB-backed, scoped to teamName)
      const foundSc = scList.find(sp => isStrictScopedPlayerMatch(sp, p, teamName));
      if (foundSc) {
        if (!truePos && foundSc.posicion && foundSc.posicion !== 'JUGADORA' && foundSc.posicion !== 'Campo' && foundSc.posicion !== 'MEDIOCENTRO') truePos = foundSc.posicion;
        if (!trueLat && foundSc.lateralidad) trueLat = foundSc.lateralidad;
        if (!trueDorsal && foundSc.dorsal) trueDorsal = String(foundSc.dorsal);
        const scFoto = cleanPhotoUrl(foundSc.foto_url);
        if (scFoto && (!cleanPhotoUrl(p.foto_url) || getPlayerUpdatedAtMs(foundSc, 0) > baseTs)) {
          trueFoto = scFoto;
        }
      }

      // 3. Official team players (ONLY for SENIOR FEMENINO)
      if (isSeniorFemenino) {
        const oj = JUGADORAS_ADJUNTAS.find(j => isStrictScopedPlayerMatch(j, p, teamName));
        if (oj) {
          if (!truePos && oj.posicion) truePos = oj.posicion;
          if (!trueLat && oj.lateralidad) trueLat = oj.lateralidad;
          if (!trueDorsal && oj.dorsal) trueDorsal = String(oj.dorsal);
          if (!trueFoto && !cleanPhotoUrl(p.foto_url) && oj.foto_url) trueFoto = oj.foto_url;
        }
      }

      // 4. Plantilla cached players (scoped to teamName)
      const foundPlant = plantillaList.find(pl => isStrictScopedPlayerMatch(pl, p, teamName));
      if (foundPlant) {
        if (!truePos && foundPlant.posicion && foundPlant.posicion !== 'JUGADORA' && foundPlant.posicion !== 'Campo' && foundPlant.posicion !== 'MEDIOCENTRO') truePos = foundPlant.posicion;
        if (!trueLat && foundPlant.lateralidad) trueLat = foundPlant.lateralidad;
        if (!trueDorsal && foundPlant.dorsal) trueDorsal = String(foundPlant.dorsal);
        if (!trueFoto && !cleanPhotoUrl(p.foto_url) && foundPlant.foto_url) trueFoto = foundPlant.foto_url;
      }

      // Fallback to existing valid position
      if (!truePos && p.posicion && p.posicion !== 'JUGADORA' && p.posicion !== 'Campo') {
        truePos = p.posicion;
      }
      if (!truePos && p.posicionOriginal && p.posicionOriginal !== 'MEDIOCENTRO' && p.posicionOriginal !== 'JUGADORA') {
        truePos = p.posicionOriginal;
      }

      return {
        posicion: truePos || p.posicion || p.posicionOriginal || 'MEDIOCENTRO',
        lateralidad: trueLat || p.lateralidad,
        dorsal: trueDorsal !== undefined ? trueDorsal : (p.dorsal !== undefined && p.dorsal !== null ? String(p.dorsal) : ''),
        foto_url: trueFoto ? cleanPhotoUrl(trueFoto) : cleanPhotoUrl(p.foto_url)
      };
    };

    // Deduplicate and format to PlayerRoster with authentic ficha position
    const cleanDeduplicated: PlayerRoster[] = [];
    const seenKeys = new Set<string>();

    currentList.forEach(p => {
      const cleanNombre = (p.nombre || '').trim();
      const cleanApellidos = (p.apellidos || '').trim() === 'Marta Pulido' ? 'Pulido' : (p.apellidos || '').trim();
      const fullName = cleanApellidos ? `${cleanNombre} ${cleanApellidos}` : cleanNombre;
      const cod = String(p.codjugador || '').trim();
      const keyStr = cod
        ? `cod:${cod}`
        : cleanApellidos
          ? `name:${normalizePlayerNameKey(cleanNombre, cleanApellidos)}`
          : `id:${String(p.id || normalizePlayerNameKey(cleanNombre, ''))}`;

      if (!seenKeys.has(keyStr) && !isPlayerMarkedDeleted(p, deletedPlayers)) {
        seenKeys.add(keyStr);
        const resolved = resolveTrueFichaData(p);
        cleanDeduplicated.push({
          id: p.id,
          nombre: fullName,
          apellidos: cleanApellidos,
          dorsal: resolved.dorsal,
          posicion: resolved.posicion,
          posicionOriginal: resolved.posicion,
          lateralidad: resolved.lateralidad,
          foto_url: resolved.foto_url
        });
      }
    });

    return cleanDeduplicated;
  };

  // Sync Supabase registered players strictly filtered by `equipo_asignado`
  const syncSupabasePlayersToRoster = async (teamName: string) => {
    try {
      const { data, error } = await supabase
        .from('players')
        .select('*')
        .eq('equipo_asignado', teamName);

      if (!error && data && data.length > 0) {
        const deletedPlayers = getTeamRosterDeletedTombstones(teamName);
        const currentLocal = loadTeamRosterFromPlantilla(teamName);
        const updatedLocal = [...currentLocal];
        let hasChanges = false;

        data.forEach(dbP => {
          if (hasExplicitConflictingTeam(dbP, teamName)) return;
          if (isPlayerMarkedDeleted(dbP, deletedPlayers)) return;
          const existingIdx = updatedLocal.findIndex(p => isStrictScopedPlayerMatch(p, dbP, teamName));
          if (existingIdx >= 0) {
            const currentP = updatedLocal[existingIdx];
            const dbFoto = cleanPhotoUrl(dbP.foto_url);
            const curFoto = cleanPhotoUrl(currentP.foto_url);
            const dbTs = getPlayerUpdatedAtMs(dbP, 0);
            const curTs = getPlayerUpdatedAtMs(currentP, 0);
            const nextFoto = dbFoto && (!curFoto || dbTs > curTs) ? dbFoto : currentP.foto_url;
            if (
              (dbP.posicion && (currentP.posicionOriginal !== dbP.posicion || !currentP.lateralidad)) ||
              nextFoto !== currentP.foto_url
            ) {
              updatedLocal[existingIdx] = {
                ...currentP,
                posicion: dbP.posicion || currentP.posicion,
                posicionOriginal: dbP.posicion || currentP.posicionOriginal,
                lateralidad: dbP.lateralidad || currentP.lateralidad,
                dorsal: dbP.dorsal || currentP.dorsal,
                foto_url: nextFoto
              };
              hasChanges = true;
            }
          } else {
            const cleanN = (dbP.nombre || '').trim();
            const cleanA = (dbP.apellidos || '').trim();
            if (!cleanN) return;
            const fullName = cleanA ? `${cleanN} ${cleanA}` : cleanN;
            updatedLocal.push({
              id: dbP.id,
              nombre: fullName,
              apellidos: cleanA,
              dorsal: dbP.dorsal || '',
              posicion: dbP.posicion || 'MEDIOCENTRO',
              posicionOriginal: dbP.posicion || 'MEDIOCENTRO',
              lateralidad: dbP.lateralidad,
              foto_url: cleanPhotoUrl(dbP.foto_url)
            });
            hasChanges = true;
          }
        });

        if (hasChanges) {
          setRosters(prev => ({ ...prev, [teamName]: updatedLocal }));
          try {
            const existingRaw = localStorage.getItem(`team_roster_${teamName}`);
            const existingArr: any[] = existingRaw ? JSON.parse(existingRaw) : [];
            const persisted = updatedLocal.map(item => {
              const prevMatch = Array.isArray(existingArr)
                ? existingArr.find(e => e.id === item.id || isStrictScopedPlayerMatch(e, item, teamName))
                : undefined;
              const parts = (item.nombre || '').trim().split(/\s+/);
              const apellidos = item.apellidos || prevMatch?.apellidos || (parts.length > 1 ? parts.slice(1).join(' ') : '');
              const nombre = item.apellidos
                ? item.nombre.replace(item.apellidos, '').trim()
                : (prevMatch?.nombre || (parts.length > 1 ? parts[0] : item.nombre));
              return {
                ...(prevMatch || {}),
                id: item.id,
                nombre: nombre || item.nombre,
                apellidos,
                dorsal: item.dorsal !== undefined ? String(item.dorsal) : '',
                posicion: item.posicionOriginal || prevMatch?.posicion || 'MEDIOCENTRO',
                lateralidad: item.lateralidad || prevMatch?.lateralidad,
                foto_url: cleanPhotoUrl(item.foto_url),
                equipo_asignado: teamName,
                estado_fisico: prevMatch?.estado_fisico || 'Disponible',
              };
            });
            localStorage.setItem(`team_roster_${teamName}`, JSON.stringify(persisted));
          } catch {}
        }
      }
    } catch (e) {
      console.warn("Error syncing Supabase players to Campograma:", e);
    }
  };

  // Load from local storage and sync with Plantilla + Firestore cloud on mount or when season/team changes
  useEffect(() => {
    let active = true;
    const syncCurrentTeamRoster = () => {
      if (!active) return;
      const plantRoster = loadTeamRosterFromPlantilla(selectedTeam);
      setRosters(prev => {
        const next = { ...prev, [selectedTeam]: plantRoster };
        localStorage.setItem(`ud_lapoveda_tactics_rosters_v1_${selectedSeason}`, JSON.stringify(next));
        return next;
      });
    };

    const savedRosters = localStorage.getItem(`ud_lapoveda_tactics_rosters_v1_${selectedSeason}`);
    const savedLineups = localStorage.getItem(`ud_lapoveda_tactics_lineups_v1_${selectedSeason}`);
    const savedFormations = localStorage.getItem(`ud_lapoveda_tactics_formations_v1_${selectedSeason}`);

    let initialRosters: Record<string, PlayerRoster[]> = {};
    if (savedRosters) {
      try { 
        initialRosters = JSON.parse(savedRosters); 
      } catch (e) { 
        console.error(e); 
      }
    }
    
    // Always guarantee that selected team gets fresh live data from Plantilla
    const currentLiveRoster = loadTeamRosterFromPlantilla(selectedTeam);
    initialRosters[selectedTeam] = currentLiveRoster;
    setRosters(initialRosters);
    localStorage.setItem(`ud_lapoveda_tactics_rosters_v1_${selectedSeason}`, JSON.stringify(initialRosters));

    // Pull authoritative roster/scouting updates from Firestore first, then supplement from Supabase
    syncAllClubDataWithFirestore({
      direction: 'pull',
      scopes: ['rosters', 'scouting'],
      teams: [selectedTeam],
    })
      .then((res) => {
        if (active && res.pulled > 0) {
          syncCurrentTeamRoster();
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) syncSupabasePlayersToRoster(selectedTeam);
      });

    if (savedLineups) {
      try { 
        const parsed = JSON.parse(savedLineups);
        // Normalize legacy string values to arrays of player IDs for full backward compatibility
        const normalized: Record<string, Record<string, string[]>> = {};
        Object.keys(parsed).forEach(teamKey => {
          normalized[teamKey] = {};
          const teamLineup = parsed[teamKey];
          if (teamLineup && typeof teamLineup === 'object') {
            Object.keys(teamLineup).forEach(posKey => {
              const val = teamLineup[posKey];
              if (Array.isArray(val)) {
                normalized[teamKey][posKey] = val.filter(item => typeof item === 'string');
              } else if (typeof val === 'string' && val) {
                normalized[teamKey][posKey] = [val];
              } else {
                normalized[teamKey][posKey] = [];
              }
            });
          }
        });
        setLineups(normalized);
      } catch (e) { 
        setLineups({});
        console.error(e); 
      }
    } else {
      setLineups({});
    }

    if (savedFormations) {
      try {
        const parsed = JSON.parse(savedFormations);
        if (parsed[selectedTeam]) {
          setSelectedFormation(parsed[selectedTeam]);
        } else {
          const isF11 = TEAMS_F11.includes(selectedTeam);
          const availableFormations = Object.keys(isF11 ? SYSTEMS_F11 : SYSTEMS_F7);
          setSelectedFormation(availableFormations[0]);
        }
      } catch (e) { 
        console.error(e); 
      }
    } else {
      const isF11 = TEAMS_F11.includes(selectedTeam);
      const availableFormations = Object.keys(isF11 ? SYSTEMS_F11 : SYSTEMS_F7);
      setSelectedFormation(availableFormations[0]);
    }

    ensureScoutingPlayersHydrated().catch(() => []);

    // Listen to real-time events from Plantilla or other tabs
    window.addEventListener('player-updated', syncCurrentTeamRoster);
    window.addEventListener('storage', syncCurrentTeamRoster);
    window.addEventListener(SCOUTING_PLAYERS_UPDATED_EVENT, syncCurrentTeamRoster);
    return () => {
      window.removeEventListener('player-updated', syncCurrentTeamRoster);
      window.removeEventListener('storage', syncCurrentTeamRoster);
      window.removeEventListener(SCOUTING_PLAYERS_UPDATED_EVENT, syncCurrentTeamRoster);
    };
  }, [selectedSeason, selectedTeam]);

  // Supabase states for cloud persistence
  const [isSupabaseSynced, setIsSupabaseSynced] = useState(true);
  const [isSavingSupabase, setIsSavingSupabase] = useState(false);
  const [isLoadingSupabase, setIsLoadingSupabase] = useState(false);
  const [supabaseErrorMsg, setSupabaseErrorMsg] = useState<string | null>(null);

  // Load tactics from Supabase to local state
  const loadTacticsFromSupabase = async (silent = false) => {
    setIsLoadingSupabase(true);
    setSupabaseErrorMsg(null);
    try {
      const { data, error } = await supabase
        .from('tactics')
        .select('*')
        .eq('season', selectedSeason)
        .eq('team', selectedTeam)
        .maybeSingle();

      if (error) {
        console.error("Supabase load error:", error);
        setSupabaseErrorMsg(`Error de carga: ${error.message} (${error.code || ''})`);
        if (!silent) {
          toast.error('Error al conectar con Supabase. Revisa si has creado la tabla o si tu conexión es correcta.');
        }
        return;
      }

      if (data) {
        // Lineup and formation from cloud
        setLineups(prev => {
          const updated = { ...prev, [selectedTeam]: data.lineup || {} };
          localStorage.setItem(`ud_lapoveda_tactics_lineups_v1_${selectedSeason}`, JSON.stringify(updated));
          return updated;
        });

        setSelectedFormation(data.formation || (TEAMS_F11.includes(selectedTeam) ? '1-4-3-3' : '1-2-3-1'));
        
        // Save formation in localstorage preferred formations
        const savedFormations = localStorage.getItem(`ud_lapoveda_tactics_formations_v1_${selectedSeason}`);
        let parsed: Record<string, string> = {};
        if (savedFormations) {
          try { parsed = JSON.parse(savedFormations); } catch {}
        }
        parsed[selectedTeam] = data.formation || (TEAMS_F11.includes(selectedTeam) ? '1-4-3-3' : '1-2-3-1');
        localStorage.setItem(`ud_lapoveda_tactics_formations_v1_${selectedSeason}`, JSON.stringify(parsed));

        setIsSupabaseSynced(true);
        setSupabaseErrorMsg(null);
        if (!silent) {
          toast.success('¡Alineación y sistema táctico cargados con éxito desde Supabase!');
        }
      } else {
        if (!silent) {
          toast.info('No se encontraron alineaciones en la nube para este equipo, usando datos locales.');
        }
      }
    } catch (err: any) {
      console.error("Catch in loading:", err);
      setSupabaseErrorMsg(err?.message || 'Error de conexión');
      if (!silent) {
        toast.error('No se pudo establecer conexión con tu Supabase para cargar.');
      }
    } finally {
      setIsLoadingSupabase(false);
    }
  };

  const saveTacticsToSupabase = async () => {
    setIsSavingSupabase(true);
    setSupabaseErrorMsg(null);
    try {
      const { error } = await supabase
        .from('tactics')
        .upsert(
          {
            season: selectedSeason,
            team: selectedTeam,
            roster: rosters[selectedTeam] || [],
            lineup: lineups[selectedTeam] || {},
            formation: selectedFormation,
            updated_at: new Date().toISOString(),
            updated_by: user?.id || null
          },
          { onConflict: 'season,team' }
        );

      let actualError = error;

      if (actualError && actualError.code === '23503') {
        console.warn("Detected foreign key violation for updated_by. Retrying upsert without updated_by field...");
        const { error: retryError } = await supabase
          .from('tactics')
          .upsert(
            {
              season: selectedSeason,
              team: selectedTeam,
              roster: rosters[selectedTeam] || [],
              lineup: lineups[selectedTeam] || {},
              formation: selectedFormation,
              updated_at: new Date().toISOString()
            },
            { onConflict: 'season,team' }
          );
        actualError = retryError;
      }

      if (actualError) {
        console.error("Supabase upsert error:", actualError);
        let errorMsgTxt = actualError.message || 'Error desconocido';
        if (actualError.code === '42P01') {
          errorMsgTxt = 'La tabla "tactics" no existe en Supabase. Por favor ejecute la SQL.';
          toast.error(
            'La tabla "tactics" no existe en Supabase. Ejecuta el archivo "supabase_schema.sql" en tu consola.',
            { duration: 8000 }
          );
        } else if (actualError.code === '42501') {
          errorMsgTxt = 'RLS denegado. Revisa tus políticas de Supabase.';
          toast.error('Permiso denegado por políticas RLS. Asegúrate de estar autenticado o de configurar políticas públicas.');
        } else {
          toast.error(`Error al guardar en Supabase: ${actualError.message}`);
        }
        setSupabaseErrorMsg(errorMsgTxt);
        return;
      }

      setIsSupabaseSynced(true);
      setSupabaseErrorMsg(null);
      toast.success('¡Alineación y plantilla guardadas correctamente en Supabase!');
    } catch (err: any) {
      console.error("Catch in saving:", err);
      setSupabaseErrorMsg(err?.message || 'Error de conexión');
      toast.error('No se pudo establecer conexión con tu Supabase para guardar.');
    } finally {
      setIsSavingSupabase(false);
    }
  };

  // Synchronize on team or season change automatically
  useEffect(() => {
    loadTacticsFromSupabase(true);
  }, [selectedTeam, selectedSeason]);

  // Sync state changes to localStorage and synchronize with Plantilla + Firestore cloud
  const saveRostersToStorage = (
    updated: Record<string, PlayerRoster[]>,
    changedPlayerIds?: string[]
  ) => {
    setRosters(updated);
    setIsSupabaseSynced(false);
    localStorage.setItem(`ud_lapoveda_tactics_rosters_v1_${selectedSeason}`, JSON.stringify(updated));

    // Also persist to Plantilla's storage key while preserving rich player fields and existing timestamps
    const changedSet = new Set((changedPlayerIds || []).map((id) => String(id).trim()).filter(Boolean));
    const currentTeamList = updated[selectedTeam] || [];
    let existingArr: any[] = [];
    try {
      const raw = localStorage.getItem(`team_roster_${selectedTeam}`);
      const parsed = raw ? JSON.parse(raw) : [];
      if (Array.isArray(parsed)) existingArr = parsed;
    } catch {}
    const nowMs = Date.now();
    const formattedForPlantilla = currentTeamList.map(p => {
      const existing = existingArr.find(
        e => e.id === p.id || isStrictScopedPlayerMatch(e, p, selectedTeam)
      );
      const parts = (p.nombre || '').trim().split(/\s+/);
      const apellidos = p.apellidos || existing?.apellidos || (parts.length > 1 ? parts.slice(1).join(' ') : '');
      const nombre = p.apellidos
        ? p.nombre.replace(p.apellidos, '').trim()
        : (existing?.nombre || (parts.length > 1 ? parts[0] : p.nombre));
      const finalNombre = nombre || p.nombre;
      const finalDorsal = p.dorsal !== undefined ? String(p.dorsal) : '';
      const finalPos = p.posicionOriginal || existing?.posicion || 'MEDIOCENTRO';
      const finalLat = p.lateralidad || existing?.lateralidad;
      const finalFoto = cleanPhotoUrl(p.foto_url);

      const isExplicitlyChanged = changedSet.has(String(p.id || '').trim());
      const hasFieldDiff = !existing
        || isExplicitlyChanged
        || String(existing.nombre || '').trim() !== String(finalNombre || '').trim()
        || String(existing.apellidos || '').trim() !== String(apellidos || '').trim()
        || String(existing.dorsal ?? '').trim() !== String(finalDorsal ?? '').trim()
        || String(existing.posicion || '').trim() !== String(finalPos || '').trim()
        || String(existing.lateralidad || '').trim() !== String(finalLat || '').trim()
        || cleanPhotoUrl(existing.foto_url) !== finalFoto;

      const preservedTimestamp = existing?._updatedAtMs ? Number(existing._updatedAtMs) : undefined;
      const nextUpdatedAtMs = hasFieldDiff ? nowMs : preservedTimestamp;

      return {
        ...(existing || {}),
        id: p.id,
        nombre: finalNombre,
        apellidos,
        dorsal: finalDorsal,
        posicion: finalPos,
        lateralidad: finalLat,
        foto_url: finalFoto,
        equipo_asignado: selectedTeam,
        estado_fisico: existing?.estado_fisico || 'Disponible',
        ...(nextUpdatedAtMs ? { _updatedAtMs: nextUpdatedAtMs } : {}),
      };
    });
    localStorage.setItem(`team_roster_${selectedTeam}`, JSON.stringify(formattedForPlantilla));
    window.dispatchEvent(new CustomEvent('player-updated', { detail: { team: selectedTeam } }));
    window.dispatchEvent(new Event('storage'));
    syncAllClubDataWithFirestore({
      direction: 'push',
      scopes: ['rosters'],
      teams: [selectedTeam],
    }).catch(() => {});
  };

  const saveLineupsToStorage = (updated: Record<string, Record<string, string[]>>) => {
    setLineups(updated);
    setIsSupabaseSynced(false);
    localStorage.setItem(`ud_lapoveda_tactics_lineups_v1_${selectedSeason}`, JSON.stringify(updated));
  };

  // When team changes, adapt active formation to first available
  const handleTeamChange = (teamName: string) => {
    setSelectedTeam(teamName);
    localStorage.setItem('ud_lapoveda_tactics_selected_team_v1', teamName);
    const isF11 = TEAMS_F11.includes(teamName);
    const availableFormations = Object.keys(isF11 ? SYSTEMS_F11 : SYSTEMS_F7);
    
    // Check if team has a saved preferred formation
    const savedFormations = localStorage.getItem(`ud_lapoveda_tactics_formations_v1_${selectedSeason}`);
    let targetFormation = availableFormations[0];
    if (savedFormations) {
      try {
        const parsed = JSON.parse(savedFormations);
        if (parsed[teamName]) {
          targetFormation = parsed[teamName];
        }
      } catch (e) { console.error(e); }
    }
    
    setSelectedFormation(targetFormation);
    setActiveSlotId(null);
  };

  const handleFormationChange = (formation: string) => {
    setSelectedFormation(formation);
    setIsSupabaseSynced(false);
    setActiveSlotId(null);
    
    // Save preference
    const savedFormations = localStorage.getItem(`ud_lapoveda_tactics_formations_v1_${selectedSeason}`);
    let parsed: Record<string, string> = {};
    if (savedFormations) {
      try { parsed = JSON.parse(savedFormations); } catch (e) {}
    }
    parsed[selectedTeam] = formation;
    localStorage.setItem(`ud_lapoveda_tactics_formations_v1_${selectedSeason}`, JSON.stringify(parsed));
  };

  const currentRoster: PlayerRoster[] = rosters[selectedTeam] || [];
  const currentLineup: Record<string, string[]> = (lineups[selectedTeam] || {}) as Record<string, string[]>;

  // Assign player to a slot on the pitch (supports multi-selection!)
  const assignPlayerToPosition = (positionId: string, playerId: string) => {
    const updatedLineup = { ...currentLineup };

    if (playerId === 'CLEARED') {
      delete updatedLineup[positionId];
    } else {
      // Find and remove this player from any other slot in this team's lineup
      Object.keys(updatedLineup).forEach(posKey => {
        const val = updatedLineup[posKey];
        if (Array.isArray(val)) {
          updatedLineup[posKey] = val.filter(id => id !== playerId);
        } else if (typeof val === 'string' && val === playerId) {
          delete updatedLineup[posKey];
        }
      });

      // Get current list of players in this slot
      let currentVal = updatedLineup[positionId];
      if (!Array.isArray(currentVal)) {
        if (typeof currentVal === 'string' && currentVal) {
          currentVal = [currentVal];
        } else {
          currentVal = [];
        }
      }

      // Toggle selection list: if already in this slot, remove. Otherwise, add.
      if (currentVal.includes(playerId)) {
        updatedLineup[positionId] = currentVal.filter(id => id !== playerId);
      } else {
        updatedLineup[positionId] = [...currentVal, playerId];
      }
    }

    const nextLineups = {
      ...lineups,
      [selectedTeam]: updatedLineup
    };
    saveLineupsToStorage(nextLineups);
    
    // For cleaner multi-selection UX, we don't automatically close the custom picker popover when selecting a player,
    // only when the position is fully cleared
    if (playerId === 'CLEARED') {
      setActiveSlotId(null);
    }
    toast.success('Pizarra actualizada');
  };

  // Generate lists of available players (not in lineup yet)
  const isPlayerAssigned = (playerId: string) => {
    return Object.values(currentLineup).some(val => {
      if (Array.isArray(val)) {
        return val.includes(playerId);
      }
      return val === playerId;
    });
  };

  // Add individual manual player to roster
  const handleAddManualPlayer = (e: React.FormEvent) => {
    e.preventDefault();
    if (!customName.trim()) {
      toast.error('Indique el nombre del jugador');
      return;
    }

    const newPlayer: PlayerRoster = {
      id: 'custom-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7),
      nombre: customName.trim(),
      dorsal: customDorsal.trim() || undefined,
      posicionOriginal: customPos || undefined
    };

    const updatedRoster = [...currentRoster, newPlayer];
    const nextRosters = {
      ...rosters,
      [selectedTeam]: updatedRoster
    };
    saveRostersToStorage(nextRosters, [newPlayer.id]);
    
    // Clear manual inputs
    setCustomName('');
    setCustomDorsal('');
    setCustomPos('');
    toast.success(`Se ha añadido a ${newPlayer.nombre} a la plantilla de ${selectedTeam}`);
  };

  // Edit individual player handlers
  const handleStartEditPlayer = (player: PlayerRoster) => {
    setEditingPlayerId(player.id);
    setEditName(player.nombre);
    setEditDorsal(player.dorsal ? String(player.dorsal) : '');
    setEditPos(player.posicionOriginal || '');
  };

  const handleSavePlayerEdit = (playerId: string) => {
    if (!editName.trim()) {
      toast.error('El nombre no puede estar vacío');
      return;
    }

    const updatedRoster = currentRoster.map(p => {
      if (p.id === playerId) {
        return {
          ...p,
          nombre: editName.trim(),
          dorsal: editDorsal.trim() || undefined,
          posicionOriginal: editPos.trim() || undefined
        };
      }
      return p;
    });

    const nextRosters = {
      ...rosters,
      [selectedTeam]: updatedRoster
    };
    saveRostersToStorage(nextRosters, [playerId]);
    setEditingPlayerId(null);
    toast.success('Jugador actualizado');
  };

  // Delete individual player from roster
  const handleDeleteFromRoster = (playerId: string) => {
    if (!canDelete) {
      toast.error(DENY_DELETE_TOOLTIP);
      return;
    }
    // If assigned, remove first
    const updatedLineup = { ...currentLineup };
    let wasAssigned = false;
    Object.keys(updatedLineup).forEach(posKey => {
      const val = updatedLineup[posKey];
      if (Array.isArray(val)) {
        if (val.includes(playerId)) {
          updatedLineup[posKey] = val.filter(id => id !== playerId);
          wasAssigned = true;
        }
      } else if (typeof val === 'string' && val === playerId) {
        delete updatedLineup[posKey];
        wasAssigned = true;
      }
    });

    const targetPlayer = currentRoster.find(p => p.id === playerId);
    if (targetPlayer) {
      const existingTombstones = getTeamRosterDeletedTombstones(selectedTeam);
      const nowMs = Date.now();
      const normKey = normalizePlayerNameKey(targetPlayer.nombre, targetPlayer.apellidos || '');
      const simpleFullName = targetPlayer.nombre.toLowerCase().trim();
      const nextTombstones = normalizeDeletedPlayerTombstones([
        ...existingTombstones,
        {
          id: targetPlayer.id,
          codjugador: (targetPlayer as any).codjugador,
          fullName: normKey,
          deletedAtMs: nowMs,
        },
        ...(simpleFullName && simpleFullName !== normKey
          ? [{ id: targetPlayer.id, fullName: simpleFullName, deletedAtMs: nowMs }]
          : []),
      ]);
      saveTeamRosterDeletedTombstones(selectedTeam, nextTombstones);
    }

    const updatedRoster = currentRoster.filter(p => p.id !== playerId);
    const nextRosters = {
      ...rosters,
      [selectedTeam]: updatedRoster
    };
    saveRostersToStorage(nextRosters);

    if (wasAssigned) {
      const nextLineups = {
        ...lineups,
        [selectedTeam]: updatedLineup
      };
      saveLineupsToStorage(nextLineups);
    }

    toast.success('Jugador eliminado de la plantilla');
  };

  // Clear team roster entirely after confirmation
  const handleClearRoster = () => {
    if (!canDelete) {
      toast.error(DENY_DELETE_TOOLTIP);
      return;
    }
    if (!confirm('¿Estás seguro de vaciar por completo la plantilla de este equipo? Se desasignarán de la pizarra tactica.')) return;

    if (currentRoster.length > 0) {
      const existingTombstones = getTeamRosterDeletedTombstones(selectedTeam);
      const nowMs = Date.now();
      const clearedTombstones = currentRoster.flatMap((p) => {
        const normKey = normalizePlayerNameKey(p.nombre, p.apellidos || '');
        const simpleFullName = p.nombre.toLowerCase().trim();
        return [
          {
            id: p.id,
            codjugador: (p as any).codjugador,
            fullName: normKey,
            deletedAtMs: nowMs,
          },
          ...(simpleFullName && simpleFullName !== normKey
            ? [{ id: p.id, fullName: simpleFullName, deletedAtMs: nowMs }]
            : []),
        ];
      });
      saveTeamRosterDeletedTombstones(
        selectedTeam,
        normalizeDeletedPlayerTombstones([...existingTombstones, ...clearedTombstones])
      );
    }

    const nextRosters = {
      ...rosters,
      [selectedTeam]: []
    };
    saveRostersToStorage(nextRosters, []);

    const nextLineups = {
      ...lineups,
      [selectedTeam]: {}
    };
    saveLineupsToStorage(nextLineups);

    toast.success('Plantilla vaciada');
  };

  // Standard Excel/CSV uploader integration
  const handleExcelImport = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (evt) => {
      try {
        const arrayBuffer = evt.target?.result as ArrayBuffer;
        const uint8Data = new Uint8Array(arrayBuffer);
        const workbook = XLSX.read(uint8Data, { type: 'array' });
        const sheetName = workbook.SheetNames[0];
        const worksheet = workbook.Sheets[sheetName];
        const data = XLSX.utils.sheet_to_json<any>(worksheet);
        
        if (!data || data.length === 0) {
          toast.error('El archivo no contiene filas o está vacío');
          return;
        }

        const imported: PlayerRoster[] = [];
        data.forEach((row: any, i: number) => {
          const keys = Object.keys(row);
          if (keys.length === 0) return;

          // Normalize strings: lowercase, strip accents, keep alphanumeric
          const normalizeStr = (s: string) => {
            return s.toLowerCase()
              .normalize("NFD")
              .replace(/[\u0300-\u036f]/g, "") // remove Spanish accents / tildes
              .trim();
          };

          // Robust key search by matching normalized typical names
          const nameKey = keys.find(k => {
            const nk = normalizeStr(k);
            const hasNombre = nk.includes('nombre') || 
                              nk.includes('name') || 
                              nk.includes('jugador') || 
                              nk.includes('player') || 
                              nk.includes('nick') || 
                              nk.includes('atleta') || 
                              nk === 'nom';
            const hasApellidoOnly = (nk.includes('apellido') || nk.includes('lastn') || nk.includes('lasts') || nk.includes('surname')) && !nk.includes('nombre') && !nk.includes('name');
            return hasNombre && !hasApellidoOnly;
          });

          const lastNameKey = keys.find(k => {
            const nk = normalizeStr(k);
            return nk.includes('apellido') || 
                   nk.includes('lastname') || 
                   nk.includes('last name') || 
                   nk.includes('cognom') || 
                   nk.includes('sur_name') || 
                   nk.includes('surname');
          });

          const dorsalKey = keys.find(k => {
            const nk = normalizeStr(k);
            if (nk === 'nombre' || nk.includes('nombre') || nk.includes('name') || nk.includes('apellido') || nk.includes('jugador') || nk.includes('player')) {
              return false;
            }
            return nk.includes('dorsal') || 
                   nk.includes('numero') || 
                   nk.includes('num') || 
                   nk === 'd' || 
                   nk.includes('nº') || 
                   nk === 'no' || 
                   nk === 'no.' || 
                   nk.includes('jersey') || 
                   nk.includes('shirt') || 
                   nk.includes('camiseta');
          });

          const positionKey = keys.find(k => {
            const nk = normalizeStr(k);
            return nk.includes('posicion') || 
                   nk.includes('position') || 
                   nk.includes('pos') || 
                   nk.includes('demarcacion') || 
                   nk.includes('puesto');
          });

          // Fallback: If no explicit Name key was found, guess the first column that isn't dorsal or position as the Name
          let resolvedNameKey = nameKey;
          if (!resolvedNameKey && keys.length > 0) {
            const likelyNameKey = keys.find(k => {
              const nk = normalizeStr(k);
              const isDorsal = nk.includes('dorsal') || nk.includes('numero') || nk.includes('num') || nk === 'd' || nk === 'no' || nk === 'no.' || nk.includes('jersey') || nk.includes('shirt') || nk.includes('camiseta');
              const isPosition = nk.includes('posicion') || nk.includes('position') || nk.includes('pos') || nk.includes('demarcacion') || nk.includes('puesto');
              const isLastName = nk.includes('apellido') || nk.includes('lastname') || nk.includes('last name') || nk.includes('cognom') || nk.includes('sur_name') || nk.includes('surname');
              return !isDorsal && !isPosition && !isLastName;
            });
            resolvedNameKey = likelyNameKey || keys[0];
          }

          const nombreVal = resolvedNameKey ? String(row[resolvedNameKey]).trim() : '';
          const apellidoVal = (lastNameKey && lastNameKey !== resolvedNameKey) ? String(row[lastNameKey]).trim() : '';
          const dorsalVal = dorsalKey ? String(row[dorsalKey]).trim() : '';
          const posVal = positionKey ? String(row[positionKey]).trim() : '';

          // Combine name and surname when separate
          let finalNombre = nombreVal;
          if (apellidoVal && apellidoVal.toLowerCase() !== 'null' && apellidoVal.toLowerCase() !== 'undefined') {
            if (nombreVal && nombreVal.toLowerCase() !== 'null' && nombreVal.toLowerCase() !== 'undefined') {
              if (nombreVal.toLowerCase() !== apellidoVal.toLowerCase()) {
                finalNombre = `${nombreVal} ${apellidoVal}`.trim();
              }
            } else {
              finalNombre = apellidoVal;
            }
          }

          // Only import if there's actually a non-empty name value
          if (finalNombre && finalNombre.toLowerCase() !== 'null' && finalNombre.toLowerCase() !== 'undefined') {
            imported.push({
              id: 'imp-' + Date.now() + '-' + i + '-' + Math.random().toString(36).substring(2, 5),
              nombre: finalNombre,
              dorsal: dorsalVal || undefined,
              posicionOriginal: posVal || undefined
            });
          }
        });

        if (imported.length > 0) {
          const nextRosters = {
            ...rosters,
            [selectedTeam]: [...currentRoster, ...imported]
          };
          saveRostersToStorage(nextRosters);
          toast.success(`Se han importado ${imported.length} jugadores con éxito desde el archivo`);
        } else {
          toast.error('No se pudo mapear ninguna columna de "Nombre" ni pudimos identificar una columna válida de textos en el archivo.');
        }
      } catch (err) {
        toast.error('Fallo al procesar archivo de hoja de cálculo');
        console.error(err);
      }
    };
    reader.readAsArrayBuffer(file);
    // Reset file input value
    e.target.value = '';
  };

  // WhatsApp Convocatoria / Matchday briefing output generator
  const getWhatsAppBreifing = () => {
    let text = `📋 *Alineación Oficial CLUB* 📋\n`;
    text += `⚽ *Equipo:* ${selectedTeam} (${selectedSeason})\n`;
    text += `📐 *Sistema:* ${selectedFormation}\n`;
    text += `━━━━━━━━━━━━━━━━━━━━━━\n\n`;
    text += `*TITULARES:*\n`;

    // Map positions in strategic order (from GK to FW if possible, let's just go over currentPositions)
    currentPositions.forEach((pos) => {
      const pIdsRaw = currentLineup[pos.id] || [];
      const pIds = Array.isArray(pIdsRaw) ? pIdsRaw : (pIdsRaw ? [pIdsRaw] : []);
      const players = currentRoster.filter(p => pIds.includes(p.id));
      if (players.length > 0) {
        const playersText = players.map(p => {
          const displayD = getDisplayDorsal(p);
          const dorsalText = displayD ? `[${displayD}]` : '';
          return `${dorsalText} ${p.nombre}`;
        }).join(' / ');
        text += `• *${pos.shortLabel}:* ${playersText}\n`;
      } else {
        text += `• *${pos.shortLabel}:* _⚠️ (Captación / Vacío)_\n`;
      }
    });

    text += `\n*SUPLENTES O RESERVAS:*\n`;
    const unassigned = currentRoster.filter(p => !isPlayerAssigned(p.id));
    if (unassigned.length > 0) {
      unassigned.forEach((p) => {
        const displayD = getDisplayDorsal(p);
        const dorsalText = displayD ? `[${displayD}] ` : '';
        text += `- ${dorsalText}${p.nombre}\n`;
      });
    } else {
      text += `_No se hallaron reservas en la plantilla o todos juegan._\n`;
    }

    text += `\n📅 _Creado por el portal de scouting del CLUB._`;
    return text;
  };

  const copyWhatsAppToClipboard = () => {
    const briefing = getWhatsAppBreifing();
    navigator.clipboard.writeText(briefing);
    toast.success('🗒️ Convocatoria y alineación copiada para enviar por WhatsApp');
  };

  // Load bulk copy paste text
  const handleBulkImport = () => {
    if (!bulkText.trim()) {
      toast.error('Introduce algún texto primero');
      return;
    }

    const lines = bulkText.split('\n');
    const imported: PlayerRoster[] = [];
    
    lines.forEach((line, index) => {
      const trimmedLine = line.trim();
      if (!trimmedLine) return;

      // Check if line starts with a number (e.g. "10 - Messi", "7 Cristiano", "1. Casillas")
      const numMatch = trimmedLine.match(/^(\d+)\s*[\.\-\s:]+\s*(.+)$/) || trimmedLine.match(/^(\d+)\s+(.+)$/);
      
      let dorsal: string | undefined = undefined;
      let name = trimmedLine;

      if (numMatch) {
        dorsal = numMatch[1];
        name = numMatch[2].trim();
      }

      // Check for position in parenthesis, e.g. "Marcos (DFC)" or "Pepe - Central"
      const posMatch = name.match(/\(([^)]+)\)$/) || name.match(/-\s*([A-Za-z\s]+)$/);
      let pos: string | undefined = undefined;
      if (posMatch) {
        pos = posMatch[1].trim();
        name = name.replace(posMatch[0], '').trim();
      }

      if (name) {
        imported.push({
          id: 'bulk-' + Date.now() + '-' + index + '-' + Math.random().toString(36).substring(2, 5),
          nombre: name,
          dorsal: dorsal,
          posicionOriginal: pos
        });
      }
    });

    if (imported.length > 0) {
      const nextRosters = {
        ...rosters,
        [selectedTeam]: [...currentRoster, ...imported]
      };
      saveRostersToStorage(nextRosters);
      setBulkText('');
      toast.success(`Se han procesado ${imported.length} jugadores y añadido a la plantilla.`);
    } else {
      toast.error('No se pudo identificar ningún jugador. Introduce uno por línea.');
    }
  };

  // Populate list with demo backup players for easy instant visualization
  const handleLoadSampleRoster = () => {
    const isTeamF11 = TEAMS_F11.includes(selectedTeam);
    const defaults = isTeamF11 ? [...SAMPLE_PLAYERS.F11] : [...SAMPLE_PLAYERS.F7];
    
    const nextRosters = {
      ...rosters,
      [selectedTeam]: defaults
    };
    saveRostersToStorage(nextRosters);
    toast.success('Se ha cargado la plantilla predeterminada e inicial para pruebas');
  };

  // Auto assign players based on position/order (assigns starting XI / 7 to their exact natural tactical positions)
  const handleAutoAssign = () => {
    const nextLineup: Record<string, string[]> = {};
    
    currentPositions.forEach(pos => {
      nextLineup[pos.id] = [];
    });

    const assignedPlayers = new Set<string>();
    const assignedSlots = new Set<string>();

    // 1. First assign Goalkeeper (isolated role)
    const gkPos = currentPositions.find(p => p.id === 'GK' || p.label.toLowerCase().includes('portero'));
    if (gkPos) {
      let bestGk: PlayerRoster | null = null;
      let bestGkScore = 0;
      currentRoster.forEach(player => {
        const score = getTacticalPositionAffinity(player.posicionOriginal || player.posicion || '', gkPos, player.lateralidad);
        if (score > bestGkScore) {
          bestGkScore = score;
          bestGk = player;
        }
      });
      if (bestGk) {
        nextLineup[gkPos.id] = [(bestGk as PlayerRoster).id];
        assignedPlayers.add((bestGk as PlayerRoster).id);
        assignedSlots.add(gkPos.id);
      }
    }

    // 2. Greedily match outfield positions by highest affinity across all available (slot, player) pairs
    while (assignedSlots.size < currentPositions.length && assignedPlayers.size < currentRoster.length) {
      let bestPair: { posId: string; playerId: string; score: number } | null = null;

      currentPositions.forEach(pos => {
        if (assignedSlots.has(pos.id)) return;
        currentRoster.forEach(player => {
          if (assignedPlayers.has(player.id)) return;
          const score = getTacticalPositionAffinity(player.posicionOriginal || player.posicion || '', pos, player.lateralidad);
          if (score > 0 && (!bestPair || score > bestPair.score)) {
            bestPair = { posId: pos.id, playerId: player.id, score };
          }
        });
      });

      if (!bestPair) break;

      const bp: { posId: string; playerId: string; score: number } = bestPair;
      nextLineup[bp.posId] = [bp.playerId];
      assignedSlots.add(bp.posId);
      assignedPlayers.add(bp.playerId);
    }

    // 3. If there are still empty tactical slots and unassigned players, fill remaining empty slots
    if (assignedSlots.size < currentPositions.length && assignedPlayers.size < currentRoster.length) {
      currentPositions.forEach(pos => {
        if (assignedSlots.has(pos.id)) return;
        const availablePlayer = currentRoster.find(p => 
          !assignedPlayers.has(p.id) && 
          !p.posicionOriginal?.toLowerCase().includes('porter') &&
          !p.posicion?.toLowerCase().includes('porter')
        );
        if (availablePlayer) {
          nextLineup[pos.id] = [availablePlayer.id];
          assignedSlots.add(pos.id);
          assignedPlayers.add(availablePlayer.id);
        }
      });
    }

    const nextLineups = {
      ...lineups,
      [selectedTeam]: nextLineup
    };
    saveLineupsToStorage(nextLineups);
    toast.success('Pizarra autocompletada: Cada jugadora ha sido colocada en su posición exacta de la ficha.');
  };

  const handleClearLineup = () => {
    const nextLineups = {
      ...lineups,
      [selectedTeam]: {}
    };
    saveLineupsToStorage(nextLineups);
    toast.success('Pizarra despejada. Todos los jugadores han sido devueltos al banquillo.');
  };

  // Helper to draw the tactical pitch onto a high-resolution Canvas for PDF export
  const createTacticalPitchCanvas = (): HTMLCanvasElement => {
    const canvas = document.createElement('canvas');
    // High-definition canvas: 1000 x 1380
    const width = 1000;
    const height = 1380;
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return canvas;

    // 1. Field Background & Lawn Pattern
    ctx.fillStyle = '#022c22'; // Emerald 950
    ctx.fillRect(0, 0, width, height);

    // Alternating lawn grass stripes
    const stripeHeight = height / 8;
    for (let i = 0; i < 8; i++) {
      if (i % 2 === 0) {
        ctx.fillStyle = 'rgba(16, 185, 129, 0.08)';
        ctx.fillRect(0, i * stripeHeight, width, stripeHeight);
      }
    }

    // Outer Pitch Border
    const pad = 36;
    ctx.strokeStyle = 'rgba(52, 211, 153, 0.4)';
    ctx.lineWidth = 3.5;
    ctx.strokeRect(pad, pad, width - pad * 2, height - pad * 2);

    // Halfway Line
    const midY = height / 2;
    ctx.beginPath();
    ctx.moveTo(pad, midY);
    ctx.lineTo(width - pad, midY);
    ctx.stroke();

    // Center Circle
    ctx.beginPath();
    ctx.arc(width / 2, midY, width * 0.16, 0, Math.PI * 2);
    ctx.stroke();

    // Center Spot
    ctx.fillStyle = 'rgba(52, 211, 153, 0.6)';
    ctx.beginPath();
    ctx.arc(width / 2, midY, 5, 0, Math.PI * 2);
    ctx.fill();

    // Penalty Area Top
    const penWidth = (width - pad * 2) * 0.58;
    const penHeight = (height - pad * 2) * 0.16;
    const penX = (width - penWidth) / 2;
    ctx.strokeRect(penX, pad, penWidth, penHeight);

    // 6-yard Box Top
    const sixWidth = penWidth * 0.48;
    const sixHeight = penHeight * 0.36;
    const sixX = (width - sixWidth) / 2;
    ctx.strokeRect(sixX, pad, sixWidth, sixHeight);

    // Penalty Spot Top
    const spotTopY = pad + penHeight * 0.68;
    ctx.beginPath();
    ctx.arc(width / 2, spotTopY, 4.5, 0, Math.PI * 2);
    ctx.fill();

    // Penalty Arc Top
    ctx.beginPath();
    ctx.arc(width / 2, spotTopY, width * 0.12, 0.18 * Math.PI, 0.82 * Math.PI, false);
    ctx.stroke();

    // Penalty Area Bottom
    const penBottomY = height - pad - penHeight;
    ctx.strokeRect(penX, penBottomY, penWidth, penHeight);

    // 6-yard Box Bottom
    const sixBottomY = height - pad - sixHeight;
    ctx.strokeRect(sixX, sixBottomY, sixWidth, sixHeight);

    // Penalty Spot Bottom
    const spotBottomY = height - pad - penHeight * 0.68;
    ctx.beginPath();
    ctx.arc(width / 2, spotBottomY, 4.5, 0, Math.PI * 2);
    ctx.fill();

    // Penalty Arc Bottom
    ctx.beginPath();
    ctx.arc(width / 2, spotBottomY, width * 0.12, 1.18 * Math.PI, 1.82 * Math.PI, false);
    ctx.stroke();

    // Goals Top & Bottom
    const goalWidth = penWidth * 0.38;
    const goalX = (width - goalWidth) / 2;
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(goalX, pad - 8, goalWidth, 8);
    ctx.fillRect(goalX, height - pad, goalWidth, 8);

    // Helper function for rounded rectangles
    const drawRoundedRect = (x: number, y: number, w: number, h: number, r: number) => {
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.lineTo(x + w - r, y);
      ctx.quadraticCurveTo(x + w, y, x + w, y + r);
      ctx.lineTo(x + w, y + h - r);
      ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
      ctx.lineTo(x + r, y + h);
      ctx.quadraticCurveTo(x, y + h, x, y + h - r);
      ctx.lineTo(x, y + r);
      ctx.quadraticCurveTo(x, y, x + r, y);
      ctx.closePath();
    };

    // 2. Draw Positions & Placed Players
    currentPositions.forEach((pos) => {
      const assignedIdsRaw = currentLineup[pos.id] || [];
      const assignedIds = Array.isArray(assignedIdsRaw)
        ? assignedIdsRaw
        : (typeof assignedIdsRaw === 'string' && assignedIdsRaw ? [assignedIdsRaw] : []);
      const assignedPlayers = currentRoster.filter(p => assignedIds.includes(p.id));

      const curCoord = customCoords[pos.id];
      const posX = curCoord?.x ?? pos.x;
      const posY = curCoord?.y ?? pos.y;

      const cx = (posX / 100) * width;
      const cy = (posY / 100) * height;
      const circleRadius = 38;

      if (assignedPlayers.length > 0) {
        // Player Blue Circle
        ctx.save();
        ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
        ctx.shadowBlur = 10;
        ctx.shadowOffsetY = 4;

        const grad = ctx.createLinearGradient(cx - circleRadius, cy - circleRadius, cx + circleRadius, cy + circleRadius);
        grad.addColorStop(0, '#2563eb');
        grad.addColorStop(1, '#1d4ed8');

        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(cx, cy, circleRadius, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 3.5;
        ctx.stroke();
        ctx.restore();

        // Dorsal Number or Count
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 24px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        if (assignedPlayers.length === 1) {
          const dorsal = getDisplayDorsal(assignedPlayers[0]);
          ctx.fillText(dorsal || '•', cx, cy);
        } else {
          ctx.fillText(`x${assignedPlayers.length}`, cx, cy);
        }

        // Yellow Position Badge
        const badgeW = 44;
        const badgeH = 22;
        const badgeX = cx + circleRadius - 14;
        const badgeY = cy - circleRadius - 2;

        ctx.save();
        ctx.fillStyle = '#facc15'; // Yellow 400
        drawRoundedRect(badgeX, badgeY, badgeW, badgeH, 5);
        ctx.fill();
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = 1.5;
        ctx.stroke();

        ctx.fillStyle = '#0f172a';
        ctx.font = '900 13px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(pos.shortLabel, badgeX + badgeW / 2, badgeY + badgeH / 2 + 0.5);
        ctx.restore();

        // Player Name Pills
        let labelY = cy + circleRadius + 15;
        assignedPlayers.forEach((p) => {
          const dText = getDisplayDorsal(p);
          const nameStr = `${dText ? `[${dText}] ` : ''}${formatCompactName(p.nombre)}`;

          ctx.font = 'bold 15px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
          const textWidth = ctx.measureText(nameStr).width;
          const pillW = Math.max(textWidth + 26, 115);
          const pillH = 28;
          const pillX = cx - pillW / 2;

          ctx.save();
          ctx.shadowColor = 'rgba(0, 0, 0, 0.4)';
          ctx.shadowBlur = 6;
          ctx.shadowOffsetY = 2;

          ctx.fillStyle = '#020617'; // Slate 950
          drawRoundedRect(pillX, labelY - pillH / 2, pillW, pillH, 8);
          ctx.fill();

          ctx.strokeStyle = '#3b82f6'; // Blue 500
          ctx.lineWidth = 1.5;
          ctx.stroke();

          ctx.fillStyle = '#ffffff';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(nameStr, cx, labelY);
          ctx.restore();

          labelY += 32;
        });

      } else {
        // Empty Slot (Dashed Red Circle)
        ctx.save();
        ctx.fillStyle = 'rgba(69, 10, 10, 0.35)';
        ctx.beginPath();
        ctx.arc(cx, cy, circleRadius - 4, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = 'rgba(239, 68, 68, 0.7)';
        ctx.lineWidth = 2.5;
        ctx.setLineDash([6, 5]);
        ctx.beginPath();
        ctx.arc(cx, cy, circleRadius - 4, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.fillStyle = '#f87171';
        ctx.font = '900 15px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(pos.shortLabel, cx, cy);
        ctx.restore();

        // Red Pill: "⚠️ CAPTACIÓN"
        const capText = '⚠️ CAPTACIÓN';
        ctx.font = '900 13px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
        const capW = ctx.measureText(capText).width + 24;
        const capH = 26;
        const capX = cx - capW / 2;
        const capY = cy + circleRadius + 8;

        ctx.save();
        ctx.fillStyle = 'rgba(69, 10, 10, 0.9)';
        drawRoundedRect(capX, capY, capW, capH, 6);
        ctx.fill();

        ctx.strokeStyle = 'rgba(239, 68, 68, 0.4)';
        ctx.lineWidth = 1.5;
        ctx.stroke();

        ctx.fillStyle = '#fca5a5';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(capText, cx, capY + capH / 2 + 0.5);
        ctx.restore();
      }
    });

    return canvas;
  };

  // PDF Export State & Handler
  const [isExportingPdf, setIsExportingPdf] = useState(false);

  const handleExportPDF = async () => {
    // Close any active player slot popover so it's not rendered
    setActiveSlotId(null);
    setIsExportingPdf(true);
    const toastId = toast.loading('Generando PDF del campograma y pizarra táctica...');

    try {
      // 1. Generate ultra-crisp pitch image from high-res Canvas
      const pitchCanvas = createTacticalPitchCanvas();
      const pitchImgData = pitchCanvas.toDataURL('image/png');

      // 2. Initialize jsPDF Document (A4 Portrait)
      const doc = new jsPDF({
        orientation: 'portrait',
        unit: 'mm',
        format: 'a4'
      });

      const pageWidth = doc.internal.pageSize.getWidth(); // 210mm
      const pageHeight = doc.internal.pageSize.getHeight(); // 297mm

      // 1. Header Banner
      doc.setFillColor(4, 30, 66); // #041E42 navy
      doc.rect(10, 10, 190, 24, 'F');

      // Accent turquoise strip
      doc.setFillColor(0, 180, 216); // #00B4D8 turquoise
      doc.rect(10, 33.5, 190, 1.5, 'F');

      // Club Title
      doc.setFont('Helvetica', 'bold');
      doc.setFontSize(14);
      doc.setTextColor(255, 255, 255);
      doc.text('GESTIÓN GLOBAL DE EQUIPO', 15, 19);

      doc.setFontSize(8.5);
      doc.setFont('Helvetica', 'bold');
      doc.setTextColor(125, 211, 252); // Sky/Cyan-300
      doc.text('DEPARTAMENTO DE DIRECCIÓN TÉCNICA Y METODOLOGÍA', 15, 24.5);

      doc.setFont('Helvetica', 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(203, 213, 225);
      doc.text('Pizarra Táctica y Distribución de Posiciones en Campograma', 15, 29.5);

      // Header Right Info
      doc.setFont('Helvetica', 'bold');
      doc.setFontSize(9.5);
      doc.setTextColor(255, 255, 255);
      doc.text(`TEMPORADA ${selectedSeason}`, 195, 19, { align: 'right' });

      doc.setFont('Helvetica', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(203, 213, 225);
      doc.text(isF11Mode ? 'MODALIDAD FÚTBOL 11' : 'MODALIDAD FÚTBOL 7', 195, 24.5, { align: 'right' });

      const dateStr = format(new Date(), "dd/MM/yyyy HH:mm");
      doc.setFontSize(7.5);
      doc.setTextColor(148, 163, 184);
      doc.text(`Generado: ${dateStr}`, 195, 29.5, { align: 'right' });

      // 2. Info Bar (Team & Formation)
      doc.setFillColor(241, 245, 249); // Slate-100
      doc.roundedRect(10, 38, 190, 10, 2, 2, 'F');
      doc.setDrawColor(203, 213, 225);
      doc.setLineWidth(0.3);
      doc.roundedRect(10, 38, 190, 10, 2, 2, 'D');

      doc.setFont('Helvetica', 'bold');
      doc.setFontSize(9.5);
      doc.setTextColor(30, 58, 138); // Blue-900
      doc.text(`EQUIPO: ${selectedTeam}`, 15, 44.5);

      doc.setTextColor(15, 23, 42);
      doc.text(`SISTEMA TÁCTICO: ${selectedFormation}`, 105, 44.5);

      const placedCount = Object.values(currentLineup).reduce(
        (acc, val) => acc + (Array.isArray(val) ? val.length : (val ? 1 : 0)),
        0
      );
      doc.setFont('Helvetica', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(71, 85, 105);
      doc.text(`Plantilla: ${currentRoster.length} | En Campo: ${placedCount}`, 195, 44.5, { align: 'right' });

      // 3. Pitch Image (Left column)
      const pitchWidth = 98;
      const pitchHeight = pitchWidth * (pitchCanvas.height / pitchCanvas.width);
      const pitchX = 10;
      const pitchY = 51;

      // Pitch container frame
      doc.setFillColor(2, 44, 34); // Emerald-950
      doc.roundedRect(pitchX, pitchY, pitchWidth, pitchHeight, 3, 3, 'F');
      doc.setDrawColor(30, 41, 59);
      doc.setLineWidth(0.8);
      doc.roundedRect(pitchX, pitchY, pitchWidth, pitchHeight, 3, 3, 'D');

      doc.addImage(pitchImgData, 'PNG', pitchX, pitchY, pitchWidth, pitchHeight);

      // 4. Right Column: Tactical Summary & Starting Lineup List
      const rightX = 112;
      const rightWidth = 88;
      let curY = 51;

      // Card 1: Tactical Summary Box
      doc.setFillColor(248, 250, 252);
      doc.roundedRect(rightX, curY, rightWidth, 20, 2, 2, 'F');
      doc.setDrawColor(226, 232, 240);
      doc.setLineWidth(0.3);
      doc.roundedRect(rightX, curY, rightWidth, 20, 2, 2, 'D');

      doc.setFont('Helvetica', 'bold');
      doc.setFontSize(8.5);
      doc.setTextColor(15, 23, 42);
      doc.text('RESUMEN TÁCTICO DE POSICIONES', rightX + 4, curY + 5.5);

      doc.setFont('Helvetica', 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(71, 85, 105);
      doc.text(`• Formación: ${selectedFormation} (${isF11Mode ? '11 jugadoras/es' : '7 jugadoras/es'})`, rightX + 4, curY + 10);
      
      const unassignedCount = currentRoster.filter(p => !isPlayerAssigned(p.id)).length;
      const emptyPositions = currentPositions.filter(pos => {
        const assigned = currentLineup[pos.id];
        return !assigned || (Array.isArray(assigned) && assigned.length === 0);
      }).length;

      doc.text(`• Jugadores colocados en campo: ${placedCount} de ${currentRoster.length}`, rightX + 4, curY + 14);
      doc.text(`• En banquillo: ${unassignedCount} | Posiciones en captación: ${emptyPositions}`, rightX + 4, curY + 18);

      curY += 23;

      // Card 2: Lineup Breakdown (Positions and players)
      const lineupBoxHeight = pitchHeight - 23;
      doc.setFillColor(248, 250, 252);
      doc.roundedRect(rightX, curY, rightWidth, lineupBoxHeight, 2, 2, 'F');
      doc.setDrawColor(226, 232, 240);
      doc.setLineWidth(0.3);
      doc.roundedRect(rightX, curY, rightWidth, lineupBoxHeight, 2, 2, 'D');

      doc.setFillColor(15, 23, 42);
      doc.roundedRect(rightX, curY, rightWidth, 6.5, 2, 2, 'F');
      doc.setFont('Helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(255, 255, 255);
      doc.text('DISTRIBUCIÓN EN EL CAMPO', rightX + 4, curY + 4.5);

      let slotY = curY + 10.5;
      const maxSlotsY = curY + lineupBoxHeight - 3;

      currentPositions.forEach((pos) => {
        if (slotY > maxSlotsY) return;

        const assignedIdsRaw = currentLineup[pos.id] || [];
        const assignedIds = Array.isArray(assignedIdsRaw)
          ? assignedIdsRaw
          : (typeof assignedIdsRaw === 'string' && assignedIdsRaw ? [assignedIdsRaw] : []);
        const assignedPlayers = currentRoster.filter(p => assignedIds.includes(p.id));

        // Position Badge Box
        doc.setFillColor(234, 179, 8); // Yellow badge
        doc.roundedRect(rightX + 3, slotY - 3, 9, 4.5, 1, 1, 'F');
        doc.setFont('Helvetica', 'bold');
        doc.setFontSize(6.5);
        doc.setTextColor(15, 23, 42);
        doc.text(pos.shortLabel, rightX + 7.5, slotY + 0.2, { align: 'center' });

        // Position Name
        doc.setFont('Helvetica', 'bold');
        doc.setFontSize(7);
        doc.setTextColor(30, 41, 59);
        doc.text(`${pos.label}:`, rightX + 13.5, slotY);

        if (assignedPlayers.length === 0) {
          doc.setFont('Helvetica', 'bold');
          doc.setFontSize(6.8);
          doc.setTextColor(220, 38, 38); // Red-600
          doc.text('⚠️ EN CAPTACIÓN', rightX + 45, slotY);
          slotY += 5.2;
        } else {
          doc.setFont('Helvetica', 'normal');
          doc.setFontSize(7);
          doc.setTextColor(15, 23, 42);

          assignedPlayers.forEach((p, pIdx) => {
            if (pIdx > 0) {
              slotY += 4.5;
              if (slotY > maxSlotsY) return;
            }
            const dText = getDisplayDorsal(p);
            const pNameStr = `${dText ? `[${dText}] ` : ''}${formatCompactName(p.nombre)}`;
            doc.text(pNameStr, rightX + (pIdx > 0 ? 18 : 45), slotY);
          });
          slotY += 5.2;
        }
      });

      // 5. Bottom Section: Bench / Substitutes & Notes
      const bottomY = pitchY + pitchHeight + 4;
      const bottomHeight = pageHeight - bottomY - 14;

      if (bottomHeight >= 26) {
        // Bench Box (left half)
        const benchWidth = 110;
        doc.setFillColor(248, 250, 252);
        doc.roundedRect(10, bottomY, benchWidth, bottomHeight, 2, 2, 'F');
        doc.setDrawColor(226, 232, 240);
        doc.setLineWidth(0.3);
        doc.roundedRect(10, bottomY, benchWidth, bottomHeight, 2, 2, 'D');

        doc.setFillColor(30, 41, 59);
        doc.roundedRect(10, bottomY, benchWidth, 6, 2, 2, 'F');
        doc.setFont('Helvetica', 'bold');
        doc.setFontSize(8);
        doc.setTextColor(255, 255, 255);
        doc.text(`BANQUILLO / SUPLENTES (${unassignedCount})`, 14, bottomY + 4.2);

        const benchPlayers = currentRoster.filter(p => !isPlayerAssigned(p.id));
        const bY = bottomY + 10;
        if (benchPlayers.length === 0) {
          doc.setFont('Helvetica', 'italic');
          doc.setFontSize(7.5);
          doc.setTextColor(100, 116, 139);
          doc.text('Todos los jugadores están asignados a puestos en el campo.', 14, bY);
        } else {
          doc.setFont('Helvetica', 'normal');
          doc.setFontSize(7);
          doc.setTextColor(15, 23, 42);

          const colWidth = 50;
          benchPlayers.slice(0, 16).forEach((bp, bIdx) => {
            const col = bIdx % 2;
            const row = Math.floor(bIdx / 2);
            const itemX = 14 + col * colWidth;
            const itemY = bY + row * 4.2;
            if (itemY < bottomY + bottomHeight - 2) {
              const dText = getDisplayDorsal(bp);
              doc.text(`• ${dText ? `[${dText}] ` : ''}${formatCompactName(bp.nombre)}`, itemX, itemY);
            }
          });
        }

        // Coach Notes Box (right half)
        const notesX = 124;
        const notesWidth = 76;
        doc.setFillColor(248, 250, 252);
        doc.roundedRect(notesX, bottomY, notesWidth, bottomHeight, 2, 2, 'F');
        doc.setDrawColor(226, 232, 240);
        doc.setLineWidth(0.3);
        doc.roundedRect(notesX, bottomY, notesWidth, bottomHeight, 2, 2, 'D');

        doc.setFillColor(30, 41, 59);
        doc.roundedRect(notesX, bottomY, notesWidth, 6, 2, 2, 'F');
        doc.setFont('Helvetica', 'bold');
        doc.setFontSize(8);
        doc.setTextColor(255, 255, 255);
        doc.text('INSTRUCCIONES / OBSERVACIONES TÁCTICAS', notesX + 4, bottomY + 4.2);

        doc.setDrawColor(226, 232, 240);
        doc.setLineWidth(0.2);
        for (let lineY = bottomY + 13; lineY < bottomY + bottomHeight - 3; lineY += 5.5) {
          doc.line(notesX + 4, lineY, notesX + notesWidth - 4, lineY);
        }
      }

      // 6. Page Footer
      doc.setDrawColor(203, 213, 225);
      doc.setLineWidth(0.3);
      doc.line(10, pageHeight - 9, 200, pageHeight - 9);

      doc.setFont('Helvetica', 'normal');
      doc.setFontSize(7);
      doc.setTextColor(100, 116, 139);
      doc.text('CLUB • Sistema de Gestión y Metodología Táctica', 10, pageHeight - 5);
      doc.text('Página 1 de 1', 200, pageHeight - 5, { align: 'right' });

      // Save PDF file
      const cleanTeam = selectedTeam.replace(/\s+/g, '_').toLowerCase();
      const cleanFormation = selectedFormation.replace(/[^a-zA-Z0-9-]/g, '_');
      const cleanSeason = selectedSeason.replace(/[^a-zA-Z0-9]/g, '-');
      const filename = `Campograma_${cleanTeam}_${cleanFormation}_${cleanSeason}.pdf`;

      doc.save(filename);
      toast.dismiss(toastId);
      toast.success('¡Campograma exportado en PDF correctamente!');
    } catch (err: any) {
      console.error('Error generating PDF:', err);
      toast.dismiss(toastId);
      toast.error('Error al generar el PDF: ' + (err.message || 'Error desconocido'));
    } finally {
      setIsExportingPdf(false);
    }
  };

  return (
    <div className="space-y-6 md:space-y-8 max-w-6xl mx-auto px-4 md:px-0">
      {/* Page Title & Information */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-black text-white italic uppercase tracking-tight flex items-center gap-2">
            <Award className="w-8 h-8 text-blue-500" />
            Campograma de Equipos
          </h1>
          <p className="text-slate-400 text-sm mt-1 font-sans">
            Planifica sistemas tácticos de Fútbol 11 y Fútbol 7. Gestiona las plantillas de los equipos del club y colócalas en la pizarra táctica.
          </p>
        </div>
        
        {/* Quick share actions */}
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            onClick={handleAutoAssign}
            disabled={currentRoster.length === 0}
            variant="outline"
            className="border-slate-800 text-slate-300 text-xs font-bold hover:bg-slate-900 cursor-pointer"
          >
            <Shuffle className="w-4 h-4 mr-1.5 text-blue-500" />
            Auto-Alinear
          </Button>

          <Button
            size="sm"
            onClick={handleExportPDF}
            disabled={isExportingPdf}
            className="bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold cursor-pointer shadow-lg shadow-emerald-950/40 flex items-center gap-1.5 transition-all"
          >
            {isExportingPdf ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin text-white" />
                Exportando PDF...
              </>
            ) : (
              <>
                <FileDown className="w-4 h-4 text-white" />
                Descargar PDF
              </>
            )}
          </Button>
        </div>
      </div>

      {/* Selectors Panel (Team and formation) */}
      <Card className="glass-card p-5">
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          {/* Season Button Selector */}
          <div className="space-y-1.5">
            <label className="text-xs font-bold uppercase text-slate-400">Temporada</label>
            <div className="grid grid-cols-3 gap-1">
              {['25/26', '26/27', '27/28'].map((season) => (
                <Button
                  key={season}
                  onClick={() => {
                    setSelectedSeason(season);
                    localStorage.setItem('ud_lapoveda_tactics_selected_season_v1', season);
                  }}
                  variant={selectedSeason === season ? 'default' : 'outline'}
                  size="sm"
                  className={`font-black h-10 text-xs border uppercase cursor-pointer ${
                    selectedSeason === season 
                      ? 'bg-blue-600 hover:bg-blue-500 text-white border-blue-600' 
                      : 'bg-slate-900 border-slate-800 text-slate-300 hover:text-white hover:bg-slate-800'
                  }`}
                >
                  {season}
                </Button>
              ))}
            </div>
          </div>

          {/* Team Select */}
          <div className="space-y-1.5">
            <label className="text-xs font-bold uppercase text-slate-400">Equipo a Programar</label>
            <select
              value={selectedTeam}
              onChange={(e) => handleTeamChange(e.target.value)}
              className="w-full bg-slate-900 border border-slate-800 h-10 px-3 rounded-lg text-white text-sm focus:outline-none focus:ring-2 focus:ring-blue-600 font-bold cursor-pointer"
            >
              <optgroup label="Fútbol 11 (11 Jugadores)">
                {TEAMS_F11.map(t => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </optgroup>
              <optgroup label="Fútbol 7 (7 Jugadores)">
                {TEAMS_F7.map(t => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </optgroup>
            </select>
          </div>

          {/* Tactical Formation Select */}
          <div className="space-y-1.5">
            <label className="text-xs font-bold uppercase text-slate-400">Sistema Tactico (Formación)</label>
            <div className="flex gap-2">
              <select
                value={selectedFormation}
                onChange={(e) => handleFormationChange(e.target.value)}
                className="flex-1 bg-slate-900 border border-slate-800 h-10 px-3 rounded-lg text-white text-sm focus:outline-none focus:ring-2 focus:ring-blue-600 font-bold cursor-pointer"
              >
                {Object.keys(currentSystems).map(sys => (
                  <option key={sys} value={sys}>{sys}</option>
                ))}
              </select>
              <Badge className="bg-blue-600/10 text-blue-400 border border-blue-500/25 justify-center items-center h-10 px-3 flex font-black uppercase text-xs rounded-lg">
                ⚽ F{isF11Mode ? '11' : '7'}
              </Badge>
            </div>
          </div>

          {/* Statistics summary */}
          <div className="flex flex-col justify-end">
            <div className="bg-slate-900/40 border border-slate-850 p-2.5 rounded-lg flex items-center justify-between text-xs text-slate-400 font-medium font-mono h-10">
              <div>
                <span>Plantilla:</span>{' '}
                <strong className="text-white font-bold">{currentRoster.length}</strong>{' '}
                <span>jugadores</span>
              </div>
              <div className="text-right">
                <span>En campo:</span>{' '}
                <strong className="text-blue-400 font-bold">
                  {Object.values(currentLineup).reduce((acc, val) => acc + (Array.isArray(val) ? val.length : (val ? 1 : 0)), 0)} / {isF11Mode ? 11 : 7}
                </strong>
              </div>
            </div>
          </div>
        </div>

        {/* Supabase Cloud Sync Actions */}
        <div className="border-t border-slate-900/60 pt-4 mt-4 flex flex-col sm:flex-row items-center justify-between gap-3">
          <div className="flex flex-col items-start gap-1">
            <div className="flex items-center gap-2 text-xs text-slate-400 font-medium">
              {isLoadingSupabase ? (
                <span className="flex items-center gap-1.5 text-blue-400">
                  <Database className="w-3.5 h-3.5 animate-pulse" />
                  Conectando a Supabase...
                </span>
              ) : isSupabaseSynced ? (
                <span className="flex items-center gap-1.5 text-emerald-400 font-semibold">
                  <Cloud className="w-3.5 h-3.5" />
                  Supabase: Guardado en la nube
                </span>
              ) : (
                <span className="flex items-center gap-1.5 text-amber-400 font-semibold animate-pulse">
                  <CloudOff className="w-3.5 h-3.5" />
                  Supabase: Tienes cambios locales pendientes de guardar
                </span>
              )}
            </div>
            {supabaseErrorMsg && (
              <span className="text-[11px] text-red-400 font-sans font-medium">
                ⚠️ {supabaseErrorMsg}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 w-full sm:w-auto">
            <Button
              size="sm"
              variant="outline"
              onClick={() => loadTacticsFromSupabase(false)}
              disabled={isLoadingSupabase || isSavingSupabase}
              className="border-slate-850 bg-slate-900/50 text-slate-300 text-xs font-bold hover:bg-slate-850 hover:text-white cursor-pointer px-3.5 h-9 rounded-lg uppercase transition-colors"
            >
              <Download className="w-3.5 h-3.5 mr-1.5 text-blue-400" />
              Cargar de Nube
            </Button>
            <Button
              size="sm"
              disabled={isLoadingSupabase || isSavingSupabase}
              onClick={saveTacticsToSupabase}
              className="bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs px-4 h-9 rounded-lg uppercase flex items-center justify-center gap-1.5 cursor-pointer transition-colors shadow-lg shadow-blue-900/20"
            >
              <Upload className="w-3.5 h-3.5 mr-0.5 text-white" />
              {isSavingSupabase ? 'Guardando...' : 'Guardar'}
            </Button>
          </div>
        </div>
      </Card>

      {/* Main Grid: Campograma + Roster controls */}
      <div className="grid gap-6 lg:grid-cols-12">
        
        {/* LEFT COLUMN: Visual Football Field */}
        <div className="lg:col-span-7 flex flex-col gap-4">
          <Card className="glass-card overflow-hidden">
            <CardHeader className="pb-3 border-b border-slate-900 flex flex-row items-center justify-between flex-wrap gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <CardTitle className="text-white text-base font-black uppercase tracking-tight">
                    Pizarra de Juego ({selectedFormation})
                  </CardTitle>
                  {hasCustomPositions && (
                    <Badge className="bg-amber-500/20 text-amber-300 border-amber-500/30 text-[9px] font-bold uppercase">
                      Posiciones Personalizadas
                    </Badge>
                  )}
                </div>
                <CardDescription className="text-slate-400 text-xs mt-0.5">
                  Arrastra los círculos para mover las fichas manualmente. Haz clic para asignar jugador.
                </CardDescription>
              </div>
              <div className="flex items-center gap-1.5">
                {hasCustomPositions && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={handleResetPositions}
                    className="h-8 px-2.5 text-xs text-amber-400 border-amber-500/30 hover:bg-amber-950/20 cursor-pointer font-bold uppercase rounded-lg flex items-center gap-1"
                    title="Restablecer fichas a las coordenadas estándar de la formación"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Restablecer
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={handleClearLineup}
                  className="h-8 px-2.5 text-xs text-red-400 hover:text-red-300 hover:bg-red-950/20 cursor-pointer font-bold uppercase rounded-lg"
                >
                  Limpiar Pizarra
                </Button>
              </div>
            </CardHeader>
            <CardContent className="p-4 md:p-6 flex flex-col items-center gap-3">
              
              {/* THE PITCH CONTAINER */}
              <div 
                ref={pitchRef}
                className="w-full max-w-[430px] aspect-[1/1.38] bg-emerald-950 border-4 border-slate-900 rounded-2xl relative shadow-2xl select-none overflow-hidden touch-none" 
                style={{ minHeight: '440px' }}
              >
                
                {/* Visual grass pattern (horizontal stripes) */}
                <div className="absolute inset-0 pointer-events-none" style={{
                  backgroundImage: 'linear-gradient(rgba(16, 185, 129, 0.05) 50%, rgba(5,  150, 105, 0.04) 50%)',
                  backgroundSize: '100% 12.5%'
                }} />

                {/* Tactical chalkboard grid markings */}
                <div className="absolute inset-2 border border-emerald-400/25 pointer-events-none" />
                <div className="absolute top-2 left-1/2 -translate-x-1/2 w-1/2 h-[12%] border-b border-l border-r border-emerald-400/25 pointer-events-none" />
                <div className="absolute top-2 left-1/2 -translate-x-1/2 w-1/4 h-[4%] border-b border-l border-r border-emerald-400/25 pointer-events-none" />
                <div className="absolute bottom-2 left-1/2 -translate-x-1/2 w-1/2 h-[12%] border-t border-l border-r border-emerald-400/25 pointer-events-none" />
                <div className="absolute bottom-2 left-1/2 -translate-x-1/2 w-1/4 h-[4%] border-t border-l border-r border-emerald-400/25 pointer-events-none" />
                
                {/* Center circle and line */}
                <div className="absolute top-1/2 left-0 w-full h-[1px] bg-emerald-400/25 pointer-events-none" />
                <div className="absolute top-1/2 left-1/2 w-[24%] aspect-square rounded-full border border-emerald-400/25 -translate-x-1/2 -translate-y-1/2 pointer-events-none" />
                <div className="absolute top-1/2 left-1/2 w-1.5 h-1.5 bg-emerald-400/40 rounded-full -translate-x-1/2 -translate-y-1/2 pointer-events-none" />
                
                {/* Goals */}
                <div className="absolute -top-[5px] left-1/2 -translate-x-1/2 w-[20%] h-[4px] bg-slate-100 rounded-sm pointer-events-none" />
                <div className="absolute -bottom-[5px] left-1/2 -translate-x-1/2 w-[20%] h-[4px] bg-slate-100 rounded-sm pointer-events-none" />

                {/* Click-outside backdrop when a player slot selector is open */}
                {activeSlotId && (
                  <div 
                    className="absolute inset-0 z-30 bg-black/10 cursor-pointer" 
                    onClick={() => setActiveSlotId(null)} 
                  />
                )}

                {/* PLACED PLAYER DOTS */}
                {currentPositions.map((pos) => {
                  const assignedIdsRaw = currentLineup[pos.id] || [];
                  const assignedIds = Array.isArray(assignedIdsRaw) 
                    ? assignedIdsRaw 
                    : (typeof assignedIdsRaw === 'string' && assignedIdsRaw ? [assignedIdsRaw] : []);
                  
                  const players = currentRoster.filter(p => assignedIds.includes(p.id));
                  const isSlotActive = activeSlotId === pos.id;
                  const isDraggingThis = draggingPosId === pos.id;

                  const curCoord = customCoords[pos.id];
                  const posX = curCoord?.x ?? pos.x;
                  const posY = curCoord?.y ?? pos.y;

                  // Dynamic alignment classes to prevent the selector box from getting clipped near the pitch edges
                  let alignmentHClass = "left-1/2 -translate-x-1/2";
                  if (posX < 28) {
                    alignmentHClass = "left-0 translate-x-2"; // align left and move slightly right to stay on pitch
                  } else if (posX > 72) {
                    alignmentHClass = "right-0 -translate-x-2"; // align right and move slightly left to stay on pitch
                  }

                  // If player is in upper half of the field (< 50%), always open selector downwards so header and X are completely visible
                  let alignmentVClass = "bottom-14 animate-in slide-in-from-bottom-2";
                  if (posY < 50) {
                    alignmentVClass = "top-14 animate-in slide-in-from-top-2"; // show below the circle in the top half of pitch
                  }

                  return (
                    <div
                      key={pos.id}
                      className={`absolute -translate-x-1/2 -translate-y-1/2 flex flex-col items-center group touch-none select-none transition-[transform,shadow] ${
                        isDraggingThis 
                          ? 'z-50 cursor-grabbing scale-125' 
                          : isSlotActive 
                            ? 'z-40 cursor-grab scale-110' 
                            : 'z-10 hover:z-30 cursor-grab duration-150'
                      }`}
                      style={{ left: `${posX}%`, top: `${posY}%` }}
                      onPointerDown={(e) => handlePointerDown(e, pos.id)}
                      onPointerMove={(e) => handlePointerMove(e, pos.id)}
                      onPointerUp={(e) => handlePointerUp(e, pos.id)}
                    >
                      {/* Player Circle/Jersey */}
                      <div 
                        className={`w-10 h-10 rounded-full flex flex-col items-center justify-center font-bold text-xs shadow-lg relative border-2 ${
                          players.length > 0
                            ? 'bg-white text-emerald-900 border-emerald-500 scale-105 group-hover:scale-110 shadow-emerald-950/40' 
                            : 'bg-red-950/20 text-red-400/80 border-dashed border-red-500/40 hover:border-red-400 hover:text-red-350 hover:bg-red-900/10'
                        } ${isSlotActive ? ' ring-4 ring-yellow-400 border-yellow-400 scale-110' : ''} ${
                          isDraggingThis ? ' ring-4 ring-cyan-400 border-cyan-300 shadow-cyan-500/50 shadow-2xl' : ''
                        }`}
                      >
                        {players.length > 0 ? (
                          <span className="text-[11px] font-black leading-none">
                            {players.length === 1 ? (getDisplayDorsal(players[0]) || '•') : `x${players.length}`}
                          </span>
                        ) : (
                          <span className="text-[10px] font-black uppercase text-red-400/60 leading-none">{pos.shortLabel}</span>
                        )}

                        {/* Position badge overlay */}
                        {players.length > 0 && (
                          <Badge className="absolute -top-2.5 -right-2 px-1 py-0 h-4 bg-yellow-400 text-slate-950 font-black text-[8px] border border-slate-900 rounded min-w-[16px] flex justify-center uppercase">
                            {pos.shortLabel}
                          </Badge>
                        )}
                      </div>

                      {/* Display Label below circle */}
                      <div className="mt-1 flex flex-col items-center gap-0.5 z-10 pointer-events-none">
                        {players.length > 0 ? (
                          players.map((p) => {
                            const dText = getDisplayDorsal(p);
                            return (
                              <span 
                                key={p.id} 
                                className="px-1.5 py-0.5 rounded text-[9px] uppercase font-bold tracking-wide border bg-slate-950 text-white border-blue-500/30 align-middle flex items-center justify-center gap-1 shadow-md whitespace-nowrap"
                              >
                                {dText ? `[${dText}] ` : ''}{formatCompactName(p.nombre)}
                              </span>
                            );
                          })
                        ) : (
                          <span className="px-1.5 py-0.5 rounded text-[8px] uppercase font-black tracking-wide border bg-red-950/80 text-red-400 border-red-500/20 align-middle flex items-center justify-center gap-1 shadow-md whitespace-nowrap leading-tight">
                            ⚠️ CAPTACIÓN
                          </span>
                        )}
                      </div>

                      {/* Selector Bubble Overlay triggered on click */}
                      {isSlotActive && !isDraggingThis && (
                        <div 
                          className={`absolute ${alignmentVClass} ${alignmentHClass} bg-slate-900 border-2 border-slate-700 rounded-xl p-2.5 shadow-2xl w-[220px] z-50 fade-in duration-200 pointer-events-auto`}
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => e.stopPropagation()} // stop parent click
                        >
                          <div className="flex items-center justify-between border-b border-slate-800 pb-2 mb-2 gap-1">
                            <span className="text-[10px] uppercase font-black text-slate-300 truncate">Escoger: {pos.label}</span>
                            <button 
                              onClick={() => setActiveSlotId(null)} 
                              className="text-slate-400 hover:text-white p-1 hover:bg-slate-800 rounded-md transition-colors shrink-0 bg-slate-800/80 cursor-pointer"
                              title="Cerrar selector"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                          
                          <div className="space-y-1 max-h-[180px] overflow-y-auto custom-scrollbar pr-0.5">
                            {players.length > 0 && (
                              <button
                                onClick={() => {
                                  assignPlayerToPosition(pos.id, 'CLEARED');
                                }}
                                className="w-full text-left text-[10px] font-black text-red-400 hover:bg-red-950/20 p-1.5 rounded uppercase block border border-red-900/20 mb-1 cursor-pointer"
                              >
                                ❌ Vaciar posición
                              </button>
                            )}

                            {currentRoster.length === 0 ? (
                              <div className="text-[10px] text-slate-500 italic p-1">Plantilla vacía</div>
                            ) : (
                              [...currentRoster]
                                .sort((a, b) => {
                                  const affA = getTacticalPositionAffinity(a.posicionOriginal || a.posicion || '', pos, a.lateralidad);
                                  const affB = getTacticalPositionAffinity(b.posicionOriginal || b.posicion || '', pos, b.lateralidad);
                                  return affB - affA;
                                })
                                .map((rosterPlayer) => {
                                  const isAssignedToThis = assignedIds.includes(rosterPlayer.id);
                                  const isAssignedElsewhere = isPlayerAssigned(rosterPlayer.id) && !isAssignedToThis;
                                  const dText = getDisplayDorsal(rosterPlayer);
                                  const affScore = getTacticalPositionAffinity(rosterPlayer.posicionOriginal || rosterPlayer.posicion || '', pos, rosterPlayer.lateralidad);
                                  const isNaturalPos = affScore >= 8000;
                                  return (
                                    <button
                                      key={rosterPlayer.id}
                                      onClick={() => {
                                        assignPlayerToPosition(pos.id, rosterPlayer.id);
                                      }}
                                      className={`w-full text-left font-semibold text-xs py-1.5 px-2 rounded flex items-center justify-between hover:bg-slate-800 text-white transition-all cursor-pointer ${
                                        isAssignedToThis 
                                          ? 'bg-blue-600/25 border border-blue-500/30 text-blue-200 font-bold' 
                                          : isNaturalPos
                                            ? 'bg-slate-900/60 border border-emerald-500/20 hover:border-emerald-500/40'
                                            : 'border border-transparent'
                                      }`}
                                    >
                                      <div className="flex flex-col min-w-0 pr-1">
                                        <span className="truncate flex items-center gap-1">
                                          {isAssignedToThis && <Check className="w-3 h-3 text-blue-400 shrink-0" />}
                                          {dText ? `[${dText}] ` : ''}{rosterPlayer.nombre}
                                        </span>
                                        <span className="text-[9px] text-slate-400 font-medium truncate">
                                          {rosterPlayer.posicionOriginal || rosterPlayer.posicion || 'Sin posición'}
                                          {isNaturalPos && <span className="ml-1 text-emerald-400 font-bold">★ Ideal</span>}
                                        </span>
                                      </div>
                                      {isAssignedToThis ? (
                                        <span className="text-[8px] bg-blue-500 text-white font-bold px-1 rounded uppercase shrink-0">Puesto</span>
                                      ) : isAssignedElsewhere ? (
                                        <span className="text-[8px] bg-slate-900 text-slate-500 border border-slate-850 px-1 rounded uppercase shrink-0">Otro</span>
                                      ) : (
                                        <span className="text-[8px] bg-slate-950 text-slate-400 border border-slate-850 px-1 rounded uppercase shrink-0">Libre</span>
                                      )}
                                    </button>
                                  );
                                })
                            )}
                          </div>

                          <div className="pt-2 mt-2 border-t border-slate-800 flex justify-end">
                            <button
                              onClick={() => setActiveSlotId(null)}
                              className="text-[10px] uppercase font-bold text-slate-400 hover:text-white px-2 py-1 bg-slate-800/80 hover:bg-slate-700 rounded transition-colors cursor-pointer"
                            >
                              Cerrar
                            </button>
                          </div>
                        </div>
                      )}

                    </div>
                  );
                })}

              </div>

              {/* Informative helper below the pitch */}
              <div className="flex items-center gap-2 text-[11px] text-slate-400 bg-slate-900/60 border border-slate-800/80 px-3 py-1.5 rounded-lg w-full max-w-[430px] justify-center">
                <Move className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                <span><strong>Arrastre activo:</strong> Mantén pulsado y mueve a cualquier jugador a la posición deseada.</span>
              </div>
            </CardContent>
          </Card>
        </div>

        {/* RIGHT COLUMN: Squad/Roster and loading operations */}
        <div className="lg:col-span-5 flex flex-col gap-4">
          <Card className="glass-card flex-1 flex flex-col min-h-[480px]">
            <CardHeader className="pb-2 border-b border-slate-900">
              <div className="flex items-center justify-between">
                <CardTitle className="text-white text-base font-black uppercase tracking-tight flex items-center gap-1.5">
                  <Users className="w-4 h-4 text-blue-500" />
                  Rúbrica de Plantilla
                </CardTitle>
                {currentRoster.length > 0 && canDelete && (
                  <Button
                    size="icon"
                    variant="ghost"
                    onClick={handleClearRoster}
                    className="h-8 w-8 text-red-400 hover:text-red-300 hover:bg-red-950/20 cursor-pointer"
                    title="Vaciar plantilla de este equipo"
                  >
                    <Trash2 className="w-4 h-4" />
                  </Button>
                )}
              </div>
              <CardDescription className="text-slate-400 text-xs">
                Administra los integrantes del equipo {selectedTeam}.
              </CardDescription>

              {/* Sub tabs in sidebar */}
              <div className="flex border-b border-slate-800 mt-4 gap-1">
                <button
                  onClick={() => setActiveRosterTab('roster')}
                  className={`flex-1 pb-2 text-xs font-bold uppercase tracking-wider border-b-2 text-center transition-all ${
                    activeRosterTab === 'roster' 
                      ? 'border-blue-500 text-white font-extrabold' 
                      : 'border-transparent text-slate-400 hover:text-white'
                  }`}
                >
                  Rúbrica ({currentRoster.length})
                </button>
                <button
                  onClick={() => setActiveRosterTab('bulk')}
                  className={`flex-1 pb-2 text-xs font-bold uppercase tracking-wider border-b-2 text-center transition-all ${
                    activeRosterTab === 'bulk' 
                      ? 'border-blue-500 text-white font-extrabold' 
                      : 'border-transparent text-slate-400 hover:text-white'
                  }`}
                >
                  Importar
                </button>
                <button
                  onClick={() => setActiveRosterTab('manual')}
                  className={`flex-1 pb-2 text-xs font-bold uppercase tracking-wider border-b-2 text-center transition-all ${
                    activeRosterTab === 'manual' 
                      ? 'border-blue-500 text-white font-extrabold' 
                      : 'border-transparent text-slate-400 hover:text-white'
                  }`}
                >
                  + Manual
                </button>
              </div>
            </CardHeader>

            <CardContent className="p-4 flex-1 flex flex-col bg-slate-950/20">
              
              {/* TAB 1: PLUGGED PLAYERS LIST */}
              {activeRosterTab === 'roster' && (() => {
                return (
                  <div className="flex-1 flex flex-col space-y-3.5">
                    {currentRoster.length === 0 ? (
                      <div className="flex-1 flex flex-col items-center justify-center text-center p-6 space-y-4 border border-dashed border-slate-800 rounded-xl bg-slate-900/10 min-h-[260px]">
                        <HelpCircle className="w-8 h-8 text-slate-500" />
                        <div>
                          <p className="text-sm font-bold text-slate-300">No hay jugadores dados de alta en la plantilla de {selectedTeam}</p>
                          <p className="text-[11px] text-slate-500 mt-1 max-w-[280px] mx-auto">
                            Puedes gestionar y dar de alta jugadores desde el apartado de Plantilla, importarlos o añadirlos manualmente.
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                          <Link to="/gestion/plantilla">
                            <Button
                              size="sm"
                              className="bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold cursor-pointer rounded-lg flex items-center gap-1.5 shadow-lg shadow-blue-900/20"
                            >
                              <Users className="w-3.5 h-3.5" />
                              Ir a Plantilla
                            </Button>
                          </Link>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setActiveRosterTab('manual')}
                            className="bg-slate-900/80 border-slate-700 text-slate-300 hover:text-white text-xs font-semibold cursor-pointer rounded-lg"
                          >
                            + Añadir manual
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-2 max-h-[380px] overflow-y-auto pr-1">
                        {currentRoster.map((player) => {
                          const assigned = isPlayerAssigned(player.id);
                          const isEditing = editingPlayerId === player.id;

                          if (isEditing) {
                            return (
                              <div 
                                key={player.id} 
                                className="bg-slate-900 border-2 border-blue-500/50 p-3 rounded-xl flex flex-col gap-2.5 animate-in fade-in zoom-in-95 duration-150"
                              >
                                <div className="space-y-1">
                                  <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Nombre</label>
                                  <Input 
                                    value={editName}
                                    onChange={(e) => setEditName(e.target.value)}
                                    className="bg-slate-950 border-slate-800 text-xs h-8 text-white focus:ring-1 focus:ring-blue-500"
                                    placeholder="Nombre del jugador"
                                  />
                                </div>
                                <div className="grid grid-cols-2 gap-2">
                                  <div className="space-y-1">
                                    <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Dorsal</label>
                                    <Input 
                                      value={editDorsal}
                                      onChange={(e) => setEditDorsal(e.target.value)}
                                      className="bg-slate-950 border-slate-800 text-xs h-8 text-white font-mono focus:ring-1 focus:ring-blue-500"
                                      placeholder="Nº"
                                      type="number"
                                      min="1"
                                      max="99"
                                    />
                                  </div>
                                  <div className="space-y-1">
                                    <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Demarcación</label>
                                    <Input 
                                      value={editPos}
                                      onChange={(e) => setEditPos(e.target.value)}
                                      className="bg-slate-950 border-slate-800 text-xs h-8 text-white focus:ring-1 focus:ring-blue-500"
                                      placeholder="Puesto"
                                    />
                                  </div>
                                </div>
                                <div className="flex justify-end gap-1.5 pt-1.5 border-t border-slate-800">
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    type="button"
                                    onClick={() => setEditingPlayerId(null)}
                                    className="h-7 px-2.5 text-[10px] font-bold uppercase text-slate-400 hover:text-white hover:bg-slate-850"
                                  >
                                    Cancelar
                                  </Button>
                                  <Button
                                    size="sm"
                                    type="button"
                                    onClick={() => handleSavePlayerEdit(player.id)}
                                    className="h-7 px-3 text-[10px] font-bold uppercase bg-blue-600 hover:bg-blue-500 text-white"
                                  >
                                    Guardar
                                  </Button>
                                </div>
                              </div>
                            );
                          }

                          return (
                            <div 
                              key={player.id} 
                              className="bg-slate-950/40 border border-slate-850 p-2.5 rounded-xl flex items-center justify-between group hover:border-slate-800 transition-colors"
                            >
                              <div className="flex items-center gap-2.5 min-w-0 flex-1">
                                {/* Jersey/Dorsal icon */}
                                <div className="w-7 h-7 rounded bg-slate-900 text-slate-400 border border-slate-800 flex justify-center items-center text-xs font-bold font-mono shrink-0">
                                  {getDisplayDorsal(player) || '—'}
                                </div>
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-1.5">
                                    <p className="text-xs font-extrabold text-white truncate">{player.nombre}</p>
                                    {assigned ? (
                                      <span className="text-[8px] bg-emerald-500/15 text-emerald-400 border border-emerald-500/20 px-1 rounded uppercase font-bold tracking-wider shrink-0">
                                        En Campo
                                      </span>
                                    ) : (
                                      <span className="text-[8px] bg-slate-900 text-slate-400 border border-slate-800 px-1 rounded uppercase font-bold tracking-wider shrink-0">
                                        Banquillo
                                      </span>
                                    )}
                                  </div>
                                  {player.posicionOriginal && (
                                    <p className="text-[9px] text-slate-500 uppercase tracking-wider font-bold mt-0.5">{player.posicionOriginal}</p>
                                  )}
                                </div>
                              </div>
                              
                              <div className="flex items-center gap-1.5 shrink-0 ml-2">
                                {!assigned ? (
                                  <button
                                    onClick={() => {
                                      let bestSlot = currentPositions[0];
                                      let bestScore = -10000;
                                      currentPositions.forEach(slot => {
                                        const score = getTacticalPositionAffinity(player.posicionOriginal || player.posicion || '', slot, player.lateralidad);
                                        if (score > bestScore) {
                                          bestScore = score;
                                          bestSlot = slot;
                                        }
                                      });
                                      assignPlayerToPosition(bestSlot.id, player.id);
                                      toast.success(`${player.nombre} colocada en ${bestSlot.label}`);
                                    }}
                                    className="text-[10px] text-blue-400 hover:text-white px-2 py-0.5 rounded bg-blue-950/40 hover:bg-blue-600 border border-blue-500/30 transition-all font-bold flex items-center gap-1 cursor-pointer"
                                    title={`Colocar a ${player.nombre} en ${player.posicionOriginal || 'el campo'}`}
                                  >
                                    <Plus className="w-3 h-3" />
                                    Alinear
                                  </button>
                                ) : (
                                  <button
                                    onClick={() => {
                                      const updatedLineup = { ...currentLineup };
                                      Object.keys(updatedLineup).forEach(posKey => {
                                        const val = updatedLineup[posKey];
                                        if (Array.isArray(val)) {
                                          updatedLineup[posKey] = val.filter(id => id !== player.id);
                                        } else if (val === player.id) {
                                          delete updatedLineup[posKey];
                                        }
                                      });
                                      const nextLineups = { ...lineups, [selectedTeam]: updatedLineup };
                                      saveLineupsToStorage(nextLineups);
                                      toast.info(`${player.nombre} devuelta al banquillo`);
                                    }}
                                    className="text-[10px] text-slate-400 hover:text-red-300 px-1.5 py-0.5 rounded bg-slate-900 hover:bg-red-950/30 border border-slate-800 transition-all font-semibold cursor-pointer"
                                    title="Quitar del campo y enviar al banquillo"
                                  >
                                    Al Banquillo
                                  </button>
                                )}

                                {isAdminOrScout && (
                                  <>
                                    <button
                                      onClick={() => handleStartEditPlayer(player)}
                                      className="text-slate-400 hover:text-blue-400 p-1 rounded hover:bg-slate-900 transition-colors"
                                      title="Editar jugador"
                                    >
                                      <Pencil className="w-3.5 h-3.5" />
                                    </button>
                                    {canDelete && (
                                      <button
                                        onClick={() => handleDeleteFromRoster(player.id)}
                                        className="text-slate-600 hover:text-red-400 p-1 rounded hover:bg-red-950/20 transition-colors"
                                        title="Quitar jugador de la plantilla"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                      </button>
                                    )}
                                  </>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  
                  {/* Backup utility banner / tips */}
                  {currentRoster.length > 0 && (
                    <div className="bg-slate-900/40 border border-slate-850 p-3 rounded-lg flex items-start gap-2.5 mt-auto">
                      <HelpCircle className="w-5 h-5 text-indigo-400 shrink-0 mt-0.5" />
                      <div className="text-[10px] text-slate-400 leading-normal">
                        <strong className="text-white block font-bold mb-0.5">💡 ¿Cómo funciona la alineación?</strong>
                        Haz clic en los círculos tácticos en el campo para asignar a estos jugadores. Los no asignados quedarán rotulados como suplentes.
                      </div>
                    </div>
                  )}
                </div>
                );
              })()}

              {/* TAB 2: BULK EXCEL/CSV/TXT IMPORT AREA */}
              {activeRosterTab === 'bulk' && (
                <div className="flex-1 flex flex-col space-y-4">
                  {/* Excel file uploader */}
                  <div className="space-y-2">
                    <label className="text-xs font-bold uppercase text-slate-400">Opción A: Importar archivo Excel o CSV</label>
                    <div className="border-2 border-dashed border-slate-800 hover:border-slate-700 transition-colors rounded-xl p-6 text-center bg-slate-950/30 flex flex-col items-center justify-center gap-3 relative">
                      <Upload className="w-8 h-8 text-blue-500" />
                      <div>
                        <span className="text-xs text-slate-300 font-bold block">Pincha aquí o arrastra un archivo</span>
                        <span className="text-[10px] text-slate-500 mt-1 block">Soporta hojas de cálculo .xlsx, .xls y .csv</span>
                      </div>
                      <input 
                        type="file" 
                        accept=".xlsx,.xls,.csv" 
                        onChange={handleExcelImport}
                        className="absolute inset-0 opacity-0 cursor-pointer" 
                      />
                    </div>
                  </div>

                  <div className="relative text-center py-1">
                    <hr className="border-slate-850" />
                    <span className="bg-slate-950 text-slate-500 text-[10px] uppercase font-bold tracking-widest px-2 absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2">Ó</span>
                  </div>

                  {/* Manual Paste list */}
                  <div className="flex-1 flex flex-col space-y-2 min-h-[160px]">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-bold uppercase text-slate-400">Opción B: Pegar lista de texto</label>
                      <QuestionIcon className="w-3.5 h-3.5 text-slate-500 cursor-help" title="Ejemplos válidos:\n1 - Gonzalo (GK)\n2 - Sergio Central\n10 - Messi (DEL)" />
                    </div>
                    
                    <Textarea
                      placeholder="Pega listados de nombres en líneas separadas.&#10;Ejemplos:&#10;1 - Gonzalo Robles&#10;4 - Sergio Marcos (Central)&#10;9 - Iker Salgado (Delantero)"
                      value={bulkText}
                      onChange={(e) => setBulkText(e.target.value)}
                      className="bg-slate-900 border-slate-800 text-xs text-white placeholder-slate-600 flex-1 min-h-[110px]"
                    />

                    <Button
                      onClick={handleBulkImport}
                      className="w-full bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs uppercase cursor-pointer"
                    >
                      Procesar y Añadir Lista
                    </Button>
                  </div>
                </div>
              )}

              {/* TAB 3: SINGLE MANUAL JUGADOR FORM */}
              {activeRosterTab === 'manual' && (
                <form onSubmit={handleAddManualPlayer} className="flex-1 flex flex-col space-y-4">
                  <div className="space-y-1.5">
                    <label className="text-xs font-bold uppercase text-slate-400">Nombre del Jugador</label>
                    <Input
                      placeholder="Ej. Martín García"
                      value={customName}
                      onChange={(e) => setCustomName(e.target.value)}
                      className="bg-slate-900 border-slate-800 text-white text-sm"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <label className="text-xs font-bold uppercase text-slate-400">Dorsal (Número)</label>
                      <Input
                        placeholder="Ej. 10"
                        type="number"
                        min="1"
                        max="99"
                        value={customDorsal}
                        onChange={(e) => setCustomDorsal(e.target.value)}
                        className="bg-slate-900 border-slate-800 text-white text-sm font-mono"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-xs font-bold uppercase text-slate-400">Demarcación / Posición</label>
                      <Input
                        placeholder="Ej. Delantero"
                        value={customPos}
                        onChange={(e) => setCustomPos(e.target.value)}
                        className="bg-slate-900 border-slate-800 text-white text-sm"
                      />
                    </div>
                  </div>

                  <Button
                    type="submit"
                    className="w-full bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs uppercase cursor-pointer mt-2"
                  >
                    Añadir Jugador Individual
                  </Button>

                  <div className="border border-indigo-500/10 rounded-xl p-3.5 bg-indigo-950/10 text-[10px] text-slate-400 leading-normal mt-auto">
                    <strong className="text-indigo-400 block font-bold mb-0.5">ℹ️ Acerca del Campograma:</strong>
                    Tanto las plantillas como las alineaciones se guardan localmente en tu terminal de manera automática. Puedes vaciar perfiles o reestablecerlos en cualquier momento.
                  </div>
                </form>
              )}

            </CardContent>
          </Card>
        </div>

      </div>
    </div>
  );
}
