import React, { useEffect, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import {
  PLAYER_POSITION_OPTIONS,
  PlayerPositionCode,
} from '@/lib/playerPositionsStore';

interface PlayerPositionSelectProps {
  value: PlayerPositionCode | null;
  playerLabel: string;
  onChange: (nextPosition: PlayerPositionCode | null) => Promise<boolean | void> | boolean | void;
  compact?: boolean;
  showLabelPrefix?: boolean;
}

export const PlayerPositionSelect: React.FC<PlayerPositionSelectProps> = ({
  value,
  playerLabel,
  onChange,
  compact = false,
  showLabelPrefix = false,
}) => {
  const [justSaved, setJustSaved] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
      }
    };
  }, []);

  const handleSelectChange = async (e: React.ChangeEvent<HTMLSelectElement>) => {
    e.stopPropagation();
    const raw = e.target.value;
    const nextPos: PlayerPositionCode | null = raw ? (raw as PlayerPositionCode) : null;
    setIsSaving(true);
    try {
      const ok = await onChange(nextPos);
      if (ok !== false) {
        setJustSaved(true);
        if (timerRef.current) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => {
          setJustSaved(false);
        }, 1800);
      }
    } finally {
      setIsSaving(false);
    }
  };

  const isAssigned = value !== null;

  return (
    <div
      className="inline-flex items-center gap-1.5"
      onClick={(e) => e.stopPropagation()}
    >
      {showLabelPrefix && (
        <span className="text-[9px] font-black uppercase tracking-wider text-slate-400 print:hidden">
          POSICIÓN
        </span>
      )}
      <select
        aria-label={`Posición de ${playerLabel}`}
        title="Asignar posición habitual (se guarda automáticamente en IndexedDB)"
        value={value ?? ''}
        disabled={isSaving}
        onChange={handleSelectChange}
        onClick={(e) => e.stopPropagation()}
        className={`${
          compact ? 'h-7 text-[10px] px-1.5 max-w-[148px]' : 'h-7 text-[11px] px-2 max-w-[172px]'
        } rounded-lg border font-bold transition-colors cursor-pointer focus:outline-none focus:ring-1 focus:ring-cyan-400 print:hidden ${
          isAssigned
            ? 'bg-cyan-950/60 border-cyan-500/45 text-cyan-200 hover:border-cyan-400'
            : 'bg-slate-950 border-slate-700 text-amber-300/90 hover:border-slate-500'
        }`}
      >
        <option value="" className="bg-slate-950 text-amber-300">
          POSICIÓN SIN ASIGNAR
        </option>
        {PLAYER_POSITION_OPTIONS.map((opt) => (
          <option key={opt.code} value={opt.code} className="bg-slate-950 text-slate-100">
            {opt.label}
          </option>
        ))}
      </select>

      {/* Static badge for A4 PDF print mode */}
      <span
        className={`hidden print:inline-flex items-center px-1.5 py-0.5 rounded border text-[9px] font-black ${
          isAssigned
            ? 'bg-cyan-100 text-cyan-900 border-cyan-300'
            : 'bg-amber-50 text-amber-900 border-amber-300'
        }`}
      >
        {value ?? 'POSICIÓN SIN ASIGNAR'}
      </span>

      {justSaved && (
        <span
          role="status"
          className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 text-[9px] font-bold print:hidden"
        >
          <Check className="w-2.5 h-2.5" />
          <span>Guardado</span>
        </span>
      )}
    </div>
  );
};
