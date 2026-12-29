import React, { useMemo, useState } from 'react';
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Check, Search, TrendingUp, Users, X } from 'lucide-react';
import type { JornadaMatrixColumn, PlayerMinutesMatrixRow } from '@/lib/playerMinutesMatrix';

interface PlayerMinutesEvolutionChartProps {
  columns: JornadaMatrixColumn[];
  rows: PlayerMinutesMatrixRow[];
  matchDurationMinutes: number;
  selectedPlayerIds: string[];
  onChangeSelectedPlayerIds: (ids: string[]) => void;
}

const LINE_COLORS = [
  '#10b981', // emerald
  '#38bdf8', // sky
  '#f59e0b', // amber
  '#a855f7', // purple
  '#f43f5e', // rose
  '#22d3ee', // cyan
  '#84cc16', // lime
  '#fb923c', // orange
];

export default function PlayerMinutesEvolutionChart({
  columns,
  rows,
  matchDurationMinutes,
  selectedPlayerIds,
  onChangeSelectedPlayerIds,
}: PlayerMinutesEvolutionChartProps) {
  const [selectorQuery, setSelectorQuery] = useState('');

  // Effective selected players: if user hasn't picked anyone explicitly, default to Top 4 players with minutes
  const effectiveSelectedPlayers = useMemo(() => {
    const validIds = new Set(rows.map((r) => r.playerId));
    const filteredExplicit = selectedPlayerIds.filter((id) => validIds.has(id));
    if (filteredExplicit.length > 0) {
      return rows.filter((r) => filteredExplicit.includes(r.playerId));
    }
    const withMins = rows.filter((r) => r.totalMinutos > 0);
    return (withMins.length > 0 ? withMins : rows).slice(0, 4);
  }, [rows, selectedPlayerIds]);

  const effectiveIdSet = useMemo(
    () => new Set(effectiveSelectedPlayers.map((p) => p.playerId)),
    [effectiveSelectedPlayers]
  );

  const chartData = useMemo(() => {
    return columns.map((col) => {
      const point: Record<string, string | number | null> = {
        jornada: col.shortLabel,
        rival: col.rival,
        fecha: col.fecha,
        subLabel: col.subLabel || '',
      };
      effectiveSelectedPlayers.forEach((p) => {
        const cell = p.cellsByMatchKey[col.matchKey];
        point[p.playerId] = cell ? cell.minutos : null;
      });
      return point;
    });
  }, [columns, effectiveSelectedPlayers]);

  const filteredSelectorRows = useMemo(() => {
    const q = selectorQuery.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((r) =>
      `${r.fullName} ${r.dorsal} ${r.posicion}`.toLowerCase().includes(q)
    );
  }, [rows, selectorQuery]);

  const handleTogglePlayer = (playerId: string) => {
    const current =
      selectedPlayerIds.length > 0
        ? selectedPlayerIds
        : effectiveSelectedPlayers.map((p) => p.playerId);
    if (current.includes(playerId)) {
      const next = current.filter((id) => id !== playerId);
      onChangeSelectedPlayerIds(next);
    } else {
      onChangeSelectedPlayerIds([...current, playerId]);
    }
  };

  const handleSelectTop5 = () => {
    const withMins = rows.filter((r) => r.totalMinutos > 0);
    onChangeSelectedPlayerIds((withMins.length > 0 ? withMins : rows).slice(0, 5).map((r) => r.playerId));
  };

  const handleClearSelection = () => {
    onChangeSelectedPlayerIds([]);
  };

  return (
    <div className="bg-slate-900/40 border border-slate-800/80 p-5 rounded-3xl space-y-4 shadow-xl">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="p-2 bg-blue-500/10 border border-blue-500/20 rounded-xl">
            <TrendingUp className="w-5 h-5 text-blue-400" />
          </div>
          <div>
            <h5 className="font-extrabold text-sm text-white uppercase tracking-wider">
              Evolución de Minutos por Jornada
            </h5>
            <p className="text-[11px] text-slate-400 font-medium">
              Comparativa interactiva multi-jugador • Se actualiza automáticamente con los filtros activos
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleSelectTop5}
            className="text-[10px] font-black uppercase px-3 py-1.5 rounded-xl bg-blue-600/20 hover:bg-blue-600/30 text-blue-300 border border-blue-500/30 cursor-pointer transition-all"
          >
            Comparar Top 5
          </button>
          {selectedPlayerIds.length > 0 && (
            <button
              type="button"
              onClick={handleClearSelection}
              className="text-[10px] font-black uppercase px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 cursor-pointer transition-all"
            >
              Restablecer selección
            </button>
          )}
        </div>
      </div>

      {/* Interactive Player Comparison Picker */}
      <div className="bg-slate-950/60 border border-slate-800/80 rounded-2xl p-3 space-y-2.5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
            <Users className="w-3.5 h-3.5 text-cyan-400" />
            <span>
              Jugadores comparados ({effectiveSelectedPlayers.length}): haz clic para añadir o quitar
            </span>
          </span>
          <div className="relative w-full sm:w-56">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={selectorQuery}
              onChange={(e) => setSelectorQuery(e.target.value)}
              placeholder="Filtrar jugador..."
              className="w-full bg-slate-900 text-white text-xs font-medium border border-slate-800 rounded-xl pl-8 pr-7 py-1.5 focus:outline-none focus:border-blue-500 placeholder:text-slate-600"
            />
            {selectorQuery && (
              <button
                type="button"
                onClick={() => setSelectorQuery('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-white cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto pr-1">
          {filteredSelectorRows.map((row) => {
            const active = effectiveIdSet.has(row.playerId);
            const colorIdx = effectiveSelectedPlayers.findIndex(
              (p) => p.playerId === row.playerId
            );
            const lineColor =
              colorIdx >= 0 ? LINE_COLORS[colorIdx % LINE_COLORS.length] : undefined;

            return (
              <button
                key={row.playerId}
                type="button"
                onClick={() => handleTogglePlayer(row.playerId)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-[11px] font-bold border transition-all cursor-pointer ${
                  active
                    ? 'bg-slate-900 text-white border-slate-600 shadow-xs'
                    : 'bg-slate-950/60 text-slate-400 border-slate-800 hover:text-white hover:border-slate-700'
                }`}
              >
                {active ? (
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: lineColor }}
                  />
                ) : (
                  <span className="w-2.5 h-2.5 rounded-full border border-slate-600 shrink-0" />
                )}
                <span>
                  {row.dorsal ? `#${row.dorsal} ` : ''}
                  {row.displayName.replace(/^#\S+\s+/, '')}
                </span>
                <span className="text-[10px] text-slate-500 font-semibold">
                  ({row.totalMinutos}')
                </span>
                {active && <Check className="w-3 h-3 text-emerald-400" />}
              </button>
            );
          })}
        </div>
      </div>

      {/* Line Chart */}
      <div className="w-full h-[320px] text-xs">
        {columns.length > 0 && effectiveSelectedPlayers.length > 0 ? (
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={chartData} margin={{ top: 15, right: 20, left: -10, bottom: 10 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
              <XAxis
                dataKey="jornada"
                stroke="#94a3b8"
                tick={{ fontSize: 10, fontWeight: 700 }}
              />
              <YAxis
                stroke="#94a3b8"
                allowDecimals={false}
                domain={[0, matchDurationMinutes]}
                tick={{ fontSize: 10 }}
              />
              <Tooltip
                contentStyle={{
                  backgroundColor: '#0f172a',
                  borderColor: '#1e293b',
                  borderRadius: '12px',
                  boxShadow: '0 10px 25px -5px rgba(0,0,0,0.5)',
                }}
                labelFormatter={(label, payload) => {
                  const first = payload?.[0]?.payload;
                  if (!first) return String(label);
                  return `${label}${first.subLabel ? ` (${first.subLabel})` : ''} • vs ${first.rival} (${first.fecha})`;
                }}
                formatter={(value: any, name: any) => [
                  value === null || value === undefined ? 'Sin datos' : `${value} min`,
                  String(name),
                ]}
              />
              <Legend wrapperStyle={{ fontSize: '11px', paddingTop: '8px' }} />
              {effectiveSelectedPlayers.map((player, idx) => (
                <Line
                  key={player.playerId}
                  type="monotone"
                  dataKey={player.playerId}
                  name={player.dorsal ? `#${player.dorsal} ${player.fullName}` : player.fullName}
                  stroke={LINE_COLORS[idx % LINE_COLORS.length]}
                  strokeWidth={2.5}
                  dot={{ r: 3.5 }}
                  activeDot={{ r: 6 }}
                  connectNulls={false}
                />
              ))}
            </LineChart>
          </ResponsiveContainer>
        ) : (
          <div className="h-full flex items-center justify-center text-slate-500 text-xs font-bold uppercase border border-dashed border-slate-800 rounded-2xl text-center p-4">
            {columns.length === 0
              ? 'No hay jornadas disputadas para representar la evolución'
              : 'Selecciona al menos un jugador para ver su evolución'}
          </div>
        )}
      </div>
    </div>
  );
}
