import React, { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Download, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { toast } from 'sonner';
import { TeamCompetitionConfig } from '@/types/competitions';
import { getTeamActasCoverageStatus } from '@/lib/liveRivalStats';
import { syncTeamActasFromFederation } from '@/lib/actasArbitrales';

interface ActasCoverageAlertProps {
  selectedClubTeam?: string;
  competitionConfig?: TeamCompetitionConfig;
  onDataUpdated?: () => void;
  contextHint?: 'substitutions' | 'goals' | 'discipline' | 'general';
}

export const ActasCoverageAlert: React.FC<ActasCoverageAlertProps> = ({
  selectedClubTeam,
  competitionConfig,
  onDataUpdated,
  contextHint = 'general',
}) => {
  const effectiveTeam = selectedClubTeam || competitionConfig?.teamName || '';
  const [isDownloading, setIsDownloading] = useState(false);
  const [progressText, setProgressText] = useState('');

  const coverage = useMemo(
    () => getTeamActasCoverageStatus(effectiveTeam, competitionConfig),
    [effectiveTeam, competitionConfig]
  );

  if (!effectiveTeam || coverage.status === 'unconfigured' || coverage.status === 'baseline') {
    return null;
  }

  const handleDownloadPending = async () => {
    const calendarUrl = competitionConfig?.urlCalendario?.trim() || '';
    if (!calendarUrl && (!competitionConfig?.matches || competitionConfig.matches.length === 0)) {
      toast.error(`Vincula primero la URL del calendario RFFM de ${effectiveTeam}.`);
      return;
    }

    setIsDownloading(true);
    const totalToSync = Math.max(coverage.pendingCount + coverage.failedCount, coverage.totalPlayedWithCodacta);
    const toastId = toast.loading(
      `Descargando actas oficiales RFFM de ${effectiveTeam} (${totalToSync} partidos)...`
    );

    try {
      const db = await syncTeamActasFromFederation(effectiveTeam, calendarUrl, {
        competitionConfig,
        onProgress: (synced, total) => {
          const msg = `Actas sincronizadas: ${synced} de ${total}...`;
          setProgressText(msg);
          toast.loading(msg, { id: toastId });
        },
      });

      const failedLen = db.failedCodactas?.length || 0;
      if (failedLen > 0) {
        toast.warning(
          `Descargadas ${db.actas.length} actas. Quedan ${failedLen} actas pendientes o no disponibles temporalmente en RFFM.`,
          { id: toastId }
        );
      } else {
        toast.success(
          `¡Actas al día! ${db.actas.length} actas oficiales procesadas para ${competitionConfig?.categoryName || effectiveTeam}.`,
          { id: toastId }
        );
      }
      onDataUpdated?.();
    } catch (err: any) {
      toast.error(err?.message || 'Error al descargar las actas oficiales de la RFFM.', {
        id: toastId,
      });
    } finally {
      setIsDownloading(false);
      setProgressText('');
    }
  };

  if (coverage.status === 'pending_download') {
    return (
      <div className="bg-amber-950/30 border border-amber-500/40 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-lg">
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400 shrink-0 mt-0.5">
            <AlertTriangle className="w-5 h-5" />
          </div>
          <div className="space-y-0.5">
            <h4 className="text-xs font-black uppercase tracking-wider text-amber-300">
              Actas Oficiales Pendientes de Descarga ({coverage.totalPlayedWithCodacta} partidos disputados)
            </h4>
            <p className="text-xs text-slate-300 leading-relaxed">
              Los valores a <strong>0</strong> en sustituciones, franjas de gol, cronometría y detalle disciplinario indican que aún no se han descargado las{' '}
              <strong>{coverage.totalPlayedWithCodacta} actas</strong> de esta competición (no equivalen a cero real).
            </p>
          </div>
        </div>

        <Button
          type="button"
          onClick={handleDownloadPending}
          disabled={isDownloading}
          className="bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs rounded-xl px-4 h-9 gap-2 shrink-0 cursor-pointer"
        >
          {isDownloading ? (
            <>
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              <span>{progressText || 'Descargando actas...'}</span>
            </>
          ) : (
            <>
              <Download className="w-3.5 h-3.5" />
              <span>Descargar {coverage.totalPlayedWithCodacta} Actas RFFM</span>
            </>
          )}
        </Button>
      </div>
    );
  }

  if (coverage.status === 'partial') {
    const remaining = coverage.pendingCount + coverage.failedCount;
    return (
      <div className="bg-blue-950/30 border border-blue-500/35 rounded-2xl p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <p className="text-xs text-slate-300 leading-relaxed">
            <strong className="text-white">Cobertura parcial de actas:</strong>{' '}
            {coverage.syncedActasCount} de {coverage.totalPlayedWithCodacta} actas descargadas.
            {coverage.pendingCount > 0 && ` ${coverage.pendingCount} pendientes de descarga.`}
            {coverage.failedCount > 0 && ` ${coverage.failedCount} sin respuesta temporal de RFFM (reintentable).`}
          </p>
        </div>

        <Button
          type="button"
          size="sm"
          onClick={handleDownloadPending}
          disabled={isDownloading}
          className="bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs rounded-xl px-3.5 h-8 gap-1.5 shrink-0 cursor-pointer"
        >
          {isDownloading ? (
            <>
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              <span>{progressText || 'Sincronizando...'}</span>
            </>
          ) : (
            <>
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Completar ({remaining})</span>
            </>
          )}
        </Button>
      </div>
    );
  }

  if (
    coverage.status === 'complete' &&
    contextHint === 'substitutions' &&
    coverage.syncedActasCount > 0 &&
    coverage.actasWithSubstitutionsCount === 0
  ) {
    return (
      <div className="bg-slate-950/70 border border-emerald-500/25 rounded-2xl p-3 flex items-center gap-2.5 text-xs text-slate-300">
        <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
        <span>
          <strong className="text-emerald-300">Cero confirmado en acta:</strong> Se han verificado las{' '}
          <strong>{coverage.syncedActasCount}</strong> actas oficiales disponibles de esta competición y la RFFM no reporta sustituciones registradas en ellas.
        </span>
      </div>
    );
  }

  return null;
};

export default ActasCoverageAlert;
