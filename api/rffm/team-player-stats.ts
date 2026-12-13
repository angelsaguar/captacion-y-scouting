import { applyApiCors, authorizeClubRequest } from "../../src/server/clubAuth.ts";
import {
  DEFAULT_BATCH_ACTA_BUDGET_MS,
  DEFAULT_SINGLE_ACTA_BUDGET_MS,
  fetchAndExtractTeamActas,
  type RffmTeamActaRequestItem,
} from "../../src/server/rffmPlayerStats.ts";
import {
  validateRffmActaCode,
  validateRffmCodactasBatch,
  validateRffmMatchDuration,
  validateRffmOptionalNumericId,
  validateRffmTeamCode,
  validateRffmTeamName,
} from "../../src/server/rffmValidation.ts";

export default async function handler(req: any, res: any) {
  if (!applyApiCors(req, res, ["POST"])) {
    return res.status(403).json({ error: "Origen no autorizado." });
  }
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST, OPTIONS");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const authorization = await authorizeClubRequest(
    req.headers?.authorization,
    ["estadisticas-rivales", "gestion-equipo"]
  );
  if (authorization.ok === false) {
    return res.status(authorization.statusCode).json({ error: authorization.error });
  }

  try {
    const startedAt = Date.now();
    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
    const teamName = String(body.teamName || "").trim();
    const teamCodequipo = String(body.teamCodequipo || "").trim();
    const temporadaId = String(body.temporadaId || "").trim();
    const competicionId = String(body.competicionId || "").trim();
    const grupoId = String(body.grupoId || "").trim();
    const matchDurationMinutes = Number(body.matchDurationMinutes);

    const teamNameErr = validateRffmTeamName(teamName);
    if (teamNameErr) return res.status(400).json({ error: teamNameErr });

    const teamCodeErr = validateRffmTeamCode(teamCodequipo);
    if (teamCodeErr) return res.status(400).json({ error: teamCodeErr });

    const tempErr = validateRffmOptionalNumericId(temporadaId, "temporadaId");
    if (tempErr) return res.status(400).json({ error: tempErr });
    const compErr = validateRffmOptionalNumericId(competicionId, "competicionId");
    if (compErr) return res.status(400).json({ error: compErr });
    const grpErr = validateRffmOptionalNumericId(grupoId, "grupoId");
    if (grpErr) return res.status(400).json({ error: grpErr });

    if (!teamName && !teamCodequipo) {
      return res.status(400).json({ error: "Debe indicarse teamName o teamCodequipo del equipo." });
    }

    const durationErr = validateRffmMatchDuration(matchDurationMinutes);
    if (durationErr) return res.status(400).json({ error: durationErr });

    const rawMatches: RffmTeamActaRequestItem[] = Array.isArray(body.matches)
      ? body.matches.map((m: any) => ({
          codacta: String(m?.codacta || "").trim(),
          jornada: typeof m?.jornada === "number" ? m.jornada : parseInt(String(m?.jornada || "0"), 10) || 0,
          fecha: typeof m?.fecha === "string" ? m.fecha.slice(0, 40) : "",
          local: typeof m?.local === "string" ? m.local.slice(0, 120) : "",
          visitante: typeof m?.visitante === "string" ? m.visitante.slice(0, 120) : "",
        }))
      : Array.isArray(body.codactas)
        ? body.codactas.map((c: unknown) => ({ codacta: String(c || "").trim() }))
        : [];

    const codactasList = rawMatches.map((m) => m.codacta);
    const batchErr = validateRffmCodactasBatch(codactasList, 40);
    if (batchErr) return res.status(400).json({ error: batchErr });

    for (const c of codactasList) {
      const cErr = validateRffmActaCode(c);
      if (cErr) return res.status(400).json({ error: cErr });
    }

    const totalBudgetMs =
      rawMatches.length <= 1 ? DEFAULT_SINGLE_ACTA_BUDGET_MS : DEFAULT_BATCH_ACTA_BUDGET_MS;

    const result = await fetchAndExtractTeamActas({
      matches: rawMatches,
      teamCodequipo,
      teamName,
      temporadaId,
      competicionId,
      grupoId,
      matchDurationMinutes,
      totalBudgetMs,
    });

    return res.status(200).json({
      ok: true,
      matchDurationMinutes,
      elapsedMs: Date.now() - startedAt,
      budgetMs: totalBudgetMs,
      extractedActas: result.extractedActas,
      skippedCodactas: result.skippedCodactas,
    });
  } catch (err: any) {
    console.error("Error in /api/rffm/team-player-stats:", err);
    return res.status(500).json({ error: err?.message || "Error procesando estadísticas individuales RFFM." });
  }
}
