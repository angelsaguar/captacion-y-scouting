import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileSpreadsheet,
  Info,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { DataCompletenessLevel, StatisticalReportData } from '@/lib/statisticalReportBuilder';

export const STATISTICAL_REPORT_HEADER_LINES = [
  'ANÁLISIS Y SCOUTING',
  'INFORMES TÉCNICO-ESTADÍSTICOS',
  'ANÁLISIS DE RENDIMIENTO Y COMPETICIÓN',
] as const;

export const STATISTICAL_REPORT_PRINT_TITLE =
  'ANÁLISIS Y SCOUTING - INFORMES TÉCNICO-ESTADÍSTICOS - ANÁLISIS DE RENDIMIENTO Y COMPETICIÓN';

export interface PrintExecutionOptions {
  targetWindow?: Pick<Window, 'print' | 'focus' | 'addEventListener' | 'removeEventListener'>;
  targetDocument?: Pick<Document, 'body'> & { title?: string };
  printDocumentTitle?: string;
  enterPrintMode: () => void;
  exitPrintMode: () => void;
  onBlocked?: () => void;
  blockedDetectMs?: number;
}

export interface PrintExecutionResult {
  invokedSynchronously: boolean;
  beforePrintFired: boolean;
  threwError: boolean;
}

/**
 * Ejecuta window.print() de forma síncrona dentro de la interacción directa del usuario,
 * preservando el token de activación del navegador, gestionando beforeprint/afterprint
 * y restaurando el estado visual y el título del documento al finalizar o ante bloqueo por sandbox.
 */
export function executeStatisticalReportPrint(
  options: PrintExecutionOptions
): PrintExecutionResult {
  const win = options.targetWindow ?? (typeof window !== 'undefined' ? window : undefined);
  const doc = options.targetDocument ?? (typeof document !== 'undefined' ? document : undefined);

  if (!win || typeof win.print !== 'function') {
    options.exitPrintMode();
    options.onBlocked?.();
    return { invokedSynchronously: false, beforePrintFired: false, threwError: false };
  }

  let beforePrintFired = false;
  let cleanedUp = false;
  let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
  const hasMutableTitle = Boolean(doc && typeof doc.title === 'string');
  const previousTitle = hasMutableTitle ? doc!.title : undefined;

  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    if (fallbackTimer !== undefined) {
      clearTimeout(fallbackTimer);
    }
    win.removeEventListener('beforeprint', handleBeforePrint);
    win.removeEventListener('afterprint', handleAfterPrint);
    if (doc?.body) {
      doc.body.removeAttribute('data-stat-report-printing');
    }
    if (doc && previousTitle !== undefined) {
      doc.title = previousTitle;
    }
    options.exitPrintMode();
  };

  const handleBeforePrint = () => {
    beforePrintFired = true;
  };

  const handleAfterPrint = () => {
    cleanup();
  };

  win.addEventListener('beforeprint', handleBeforePrint);
  win.addEventListener('afterprint', handleAfterPrint);

  if (doc?.body) {
    doc.body.setAttribute('data-stat-report-printing', 'true');
  }
  if (doc && hasMutableTitle) {
    doc.title = options.printDocumentTitle ?? STATISTICAL_REPORT_PRINT_TITLE;
  }

  options.enterPrintMode();

  let threwError = false;
  try {
    if (typeof win.focus === 'function') {
      win.focus();
    }
    win.print();
  } catch {
    threwError = true;
    cleanup();
    options.onBlocked?.();
    return { invokedSynchronously: true, beforePrintFired, threwError: true };
  }

  // Si window.print() fue bloqueado silenciosamente (p.ej. iframe con sandbox sin allow-modals),
  // beforeprint nunca llega a dispararse: restauramos la vista y avisamos sin dejar estado colgado.
  const detectDelay = options.blockedDetectMs ?? 350;
  fallbackTimer = setTimeout(() => {
    if (!beforePrintFired && !cleanedUp) {
      cleanup();
      options.onBlocked?.();
    }
  }, detectDelay);

  return {
    invokedSynchronously: true,
    beforePrintFired,
    threwError,
  };
}

export const REPORT_SECTIONS_INDEX = [
  { id: 'sec-a', code: 'A', title: 'Portada y ficha del equipo' },
  { id: 'sec-b', code: 'B', title: 'Resumen ejecutivo' },
  { id: 'sec-c', code: 'C', title: 'Rendimiento colectivo' },
  { id: 'sec-d', code: 'D', title: 'Análisis temporal' },
  { id: 'sec-e', code: 'E', title: 'Disciplina y juego limpio' },
  { id: 'sec-f', code: 'F', title: 'Rendimiento individual' },
  { id: 'sec-g', code: 'G', title: 'Alineaciones y sustituciones' },
  { id: 'sec-h', code: 'H', title: 'Posible alineación titular del próximo partido' },
  { id: 'sec-i', code: 'I', title: 'Conclusiones y diagnóstico deportivo' },
] as const;

export function DataQualityBadge({
  level,
  label,
}: {
  level: DataCompletenessLevel;
  label?: string;
}) {
  if (level === 'completo') {
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 print:bg-emerald-50 print:text-emerald-800 print:border-emerald-300">
        <CheckCircle2 className="w-3 h-3" />
        <span>{label || 'Datos completos'}</span>
      </span>
    );
  }
  if (level === 'parcial') {
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-amber-500/15 text-amber-300 border border-amber-500/30 print:bg-amber-50 print:text-amber-800 print:border-amber-300">
        <AlertTriangle className="w-3 h-3" />
        <span>{label || 'Datos parciales'}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-slate-800 text-slate-300 border border-slate-700 print:bg-slate-100 print:text-slate-700 print:border-slate-300">
      <XCircle className="w-3 h-3" />
      <span>{label || 'No disponible'}</span>
    </span>
  );
}

export function PrintSectionHeader({
  id,
  code,
  title,
  subtitle,
  quality,
  qualityLabel,
}: {
  id: string;
  code: string;
  title: string;
  subtitle?: string;
  quality?: DataCompletenessLevel;
  qualityLabel?: string;
}) {
  return (
    <div
      id={id}
      className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b-2 border-slate-800 print:border-slate-900 print:break-after-avoid scroll-mt-6"
    >
      <div className="flex items-center gap-3">
        <span className="w-8 h-8 rounded-xl bg-blue-600 text-white font-black text-sm flex items-center justify-center flex-shrink-0 print:bg-slate-900 print:text-white">
          {code}
        </span>
        <div>
          <h3 className="text-base sm:text-lg font-black text-white print:text-slate-950 uppercase tracking-tight">
            {title}
          </h3>
          {subtitle && (
            <p className="text-xs text-slate-400 print:text-slate-600 font-medium">{subtitle}</p>
          )}
        </div>
      </div>
      {quality && <DataQualityBadge level={quality} label={qualityLabel} />}
    </div>
  );
}

export function PrintInstitutionalHeader({
  teamName,
  categoryName,
  temporada,
  stretchLabel,
  generatedAtFormatted,
}: {
  teamName: string;
  categoryName: string;
  temporada: string;
  stretchLabel: string;
  generatedAtFormatted: string;
}) {
  return (
    <header className="w-full border-b-2 border-slate-900 pb-2.5 flex items-end justify-between gap-4">
      <div className="space-y-0.5 text-left">
        <p className="text-[8.5px] font-black uppercase tracking-[0.22em] text-slate-600 leading-none">
          {STATISTICAL_REPORT_HEADER_LINES[0]}
        </p>
        <p className="text-[13px] font-black uppercase tracking-tight text-slate-950 leading-tight">
          {STATISTICAL_REPORT_HEADER_LINES[1]}
        </p>
        <p className="text-[9.5px] font-bold uppercase tracking-[0.12em] text-blue-800 leading-none">
          {STATISTICAL_REPORT_HEADER_LINES[2]}
        </p>
      </div>
      <div className="text-right space-y-0.5 flex-shrink-0">
        <p className="text-[10px] font-black text-slate-900 leading-tight">
          {teamName} • {categoryName}
        </p>
        <p className="text-[9px] font-semibold text-slate-600 leading-tight">
          Temp. {temporada} • {stretchLabel} • {generatedAtFormatted}
        </p>
      </div>
    </header>
  );
}

export function PrintCoverPage({
  report,
  privacyNoticeText,
  onJumpToSection,
}: {
  report: StatisticalReportData;
  privacyNoticeText: string;
  onJumpToSection?: (sectionId: string) => void;
}) {
  const { scope, cover, executive } = report;

  return (
    <section
      id="sec-a"
      className="bg-slate-900 border border-slate-800 rounded-3xl p-5 sm:p-8 shadow-2xl space-y-6 print:bg-white print:text-slate-950 print:border-slate-300 print:shadow-none print:rounded-none print:p-6 print:block print:break-after-page"
    >
      <div className="space-y-6">
        {/* Top editorial banner */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b-2 border-blue-500/40 pb-5 print:border-slate-900">
          <div className="flex items-center gap-2 text-xs font-black uppercase tracking-widest text-blue-400 print:text-slate-800">
            <FileSpreadsheet className="w-4 h-4" />
            <span>Informe Estadístico Oficial RFFM • Análisis Integral</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <DataQualityBadge
              level={cover.overallQuality}
              label={
                cover.overallQuality === 'completo'
                  ? 'Cobertura completa'
                  : cover.overallQuality === 'parcial'
                    ? 'Cobertura parcial'
                    : 'Sin datos en caché'
              }
            />
            <span className="text-[11px] font-bold text-slate-400 print:text-slate-600">
              Generado: {scope.generatedAtFormatted}
            </span>
          </div>
        </div>

        {/* Team Hero Identification */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-5 bg-slate-950/80 border border-slate-800 rounded-2xl p-5 print:bg-slate-50 print:border-slate-300">
          <div className="flex items-center gap-4 min-w-0">
            {scope.teamLogo ? (
              <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-2xl bg-white p-2 flex items-center justify-center border border-slate-700 print:border-slate-300 flex-shrink-0">
                <img
                  src={scope.teamLogo}
                  alt={scope.teamName}
                  className="w-full h-full object-contain"
                />
              </div>
            ) : (
              <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-2xl bg-blue-600/20 border border-blue-500/30 flex items-center justify-center text-blue-300 font-black text-2xl flex-shrink-0 print:bg-slate-200 print:text-slate-900">
                {scope.teamShortName.slice(0, 2).toUpperCase()}
              </div>
            )}
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2 mb-1">
                <span className="text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 print:bg-slate-200 print:text-slate-800 print:border-slate-300">
                  Equipo club referencia: {scope.clubTeamName}
                </span>
                {scope.isMyTeam && (
                  <span className="text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 print:bg-emerald-100 print:text-emerald-900 print:border-emerald-300">
                    Equipo Propio
                  </span>
                )}
              </div>
              <h1 className="text-2xl sm:text-3xl font-black text-white print:text-slate-950 tracking-tight break-words">
                {scope.teamName}
              </h1>
              <p className="text-xs sm:text-sm text-slate-300 print:text-slate-700 font-semibold mt-1">
                {scope.categoryName} • Temporada {scope.temporada}
              </p>
              <p className="text-[11px] text-slate-400 print:text-slate-600 mt-0.5">
                Tramo analizado: <strong className="text-slate-200 print:text-slate-900">{scope.stretchLabel}</strong> • Reglamentación: {scope.matchDurationMinutes}&apos; ({scope.halfDurationMinutes}&apos; + {scope.halfDurationMinutes}&apos;)
              </p>
            </div>
          </div>

          <div className="sm:text-right bg-slate-900 border border-slate-800 rounded-xl px-4 py-3 print:bg-white print:border-slate-300 flex-shrink-0">
            <span className="text-[10px] font-bold uppercase text-slate-400 print:text-slate-600 block">
              Clasificación Actual
            </span>
            <span className="text-2xl font-black text-blue-400 print:text-slate-950 block">
              {executive.officialPosition ? `${executive.officialPosition}º Puesto` : 'N/D'}
            </span>
            <span className="text-xs font-bold text-slate-300 print:text-slate-700">
              {executive.puntos} pts • {executive.pj} PJ
            </span>
          </div>
        </div>

        {/* Metadata & Calendar Coverage Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3 print:bg-slate-50 print:border-slate-300">
            <span className="text-[10px] uppercase font-bold text-slate-400 print:text-slate-600 block">
              Competición / Grupo
            </span>
            <span className="text-xs font-black text-white print:text-slate-950 block mt-0.5">
              C:{scope.competicionId || 'N/D'} / G:{scope.grupoId || 'N/D'}
            </span>
          </div>
          <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3 print:bg-slate-50 print:border-slate-300">
            <span className="text-[10px] uppercase font-bold text-slate-400 print:text-slate-600 block">
              Jornadas y Partidos
            </span>
            <span className="text-xs font-black text-white print:text-slate-950 block mt-0.5">
              {cover.playedCount} jugados ({cover.totalGroupRoundsLoaded} jornadas cargadas)
            </span>
          </div>
          <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3 print:bg-slate-50 print:border-slate-300">
            <span className="text-[10px] uppercase font-bold text-slate-400 print:text-slate-600 block">
              Última Actualización
            </span>
            <span className="text-xs font-black text-white print:text-slate-950 block mt-0.5">
              {scope.lastSync
                ? new Date(scope.lastSync).toLocaleString('es-ES', {
                    day: '2-digit',
                    month: '2-digit',
                    year: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                  })
                : 'Sin fecha de sincronización'}
            </span>
          </div>
          <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3 print:bg-slate-50 print:border-slate-300">
            <span className="text-[10px] uppercase font-bold text-slate-400 print:text-slate-600 block">
              Estado Calendario Equipo
            </span>
            <span className="text-xs font-black text-white print:text-slate-950 block mt-0.5">
              {cover.pendingCount} pend. • {cover.postponedCount} aplaz. • {cover.byeCount} desc.
            </span>
          </div>
        </div>

        {/* Data Quality & Privacy Card */}
        <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 space-y-3 print:bg-white print:border-slate-300">
          <div className="flex items-center gap-2 text-xs font-black uppercase tracking-wider text-slate-200 print:text-slate-900">
            <Info className="w-4 h-4 text-blue-400 print:text-slate-800" />
            <span>Auditoría de Cobertura y Fiabilidad de Datos</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-xs">
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-3 print:bg-slate-50 print:border-slate-300 space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold text-slate-300 print:text-slate-700">Actas Colectivas</span>
                <DataQualityBadge level={cover.collectiveQuality} />
              </div>
              <p className="text-[11px] text-slate-400 print:text-slate-600">
                {cover.coverage.syncedActasCount} actas detalladas de {Math.max(cover.coverage.totalPlayedWithCodacta, executive.pj)} partidos disputados del grupo.
              </p>
            </div>
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-3 print:bg-slate-50 print:border-slate-300 space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold text-slate-300 print:text-slate-700">Plantilla Individual</span>
                <DataQualityBadge level={cover.individualQuality} />
              </div>
              <p className="text-[11px] text-slate-400 print:text-slate-600">
                {report.individual.actasCachedCount} de {report.individual.totalPlayedWithCodacta} actas del equipo almacenadas en caché local.
              </p>
            </div>
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-3 print:bg-slate-50 print:border-slate-300 space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold text-slate-300 print:text-slate-700">Integridad Minutos</span>
                <DataQualityBadge level={cover.minutesQuality} />
              </div>
              <p className="text-[11px] text-slate-400 print:text-slate-600">
                {report.individual.completeMinutesMatchesCount} actas con minutaje completo y {report.individual.incompleteMinutesMatchesCount} incompletas (no estimadas).
              </p>
            </div>
          </div>

          <div className="flex items-start gap-2 pt-1 text-[11px] text-slate-300 print:text-slate-700">
            <ShieldCheck className="w-4 h-4 text-emerald-400 print:text-slate-800 flex-shrink-0 mt-0.5" />
            <span>{privacyNoticeText}</span>
          </div>
        </div>

        {/* Structured Report Index */}
        <div className="bg-slate-950/60 border border-slate-800 rounded-2xl p-4 print:bg-slate-50 print:border-slate-300">
          <span className="text-[10px] font-black uppercase tracking-widest text-slate-400 print:text-slate-700 block mb-3">
            Índice de Contenidos del Informe
          </span>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
            {REPORT_SECTIONS_INDEX.map((sec) => (
              <button
                key={sec.id}
                type="button"
                onClick={() => onJumpToSection?.(sec.id)}
                className="flex items-center gap-2.5 text-left px-3 py-2 rounded-xl bg-slate-900/90 hover:bg-slate-800 border border-slate-800 text-xs text-slate-200 transition-colors cursor-pointer print:bg-white print:border-slate-300 print:text-slate-900"
              >
                <span className="w-6 h-6 rounded-lg bg-blue-600/20 text-blue-300 border border-blue-500/30 font-black text-[11px] flex items-center justify-center flex-shrink-0 print:bg-slate-900 print:text-white print:border-slate-900">
                  {sec.code}
                </span>
                <span className="font-bold truncate">{sec.title}</span>
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Print Cover Footer */}
      <div className="hidden print:flex items-center justify-between pt-4 mt-8 border-t border-slate-300 text-[10px] text-slate-600">
        <span>
          {scope.teamName} • {scope.categoryName} ({scope.temporada})
        </span>
        <span>Fuente exclusiva: Actas oficiales RFFM en caché local • {scope.generatedAtFormatted}</span>
      </div>
    </section>
  );
}
