import { applyApiCors, authorizeClubRequest } from "../../src/server/clubAuth.ts";
import { parseRffmUrlParams, syncActasDetailedData } from "../../src/server/rffmCollectiveEngine.ts";
import {
  validateRffmCalendarUrl,
  validateRffmCodactasBatch,
  validateRffmMatchDuration,
  validateRffmParams,
  validateRffmTeamName,
} from "../../src/server/rffmValidation.ts";

export default async function handler(req: any, res: any) {
  if (!applyApiCors(req, res, ["GET", "POST"])) {
    return res.status(403).json({ error: "Origen no autorizado." });
  }
  if (req.method === "OPTIONS") return res.status(204).end();
  if (!["GET", "POST"].includes(req.method)) {
    res.setHeader("Allow", "GET, POST, OPTIONS");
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
    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
    const query = req.query || {};

    const calendarUrl = (body.calendarUrl || query.calendarUrl || body.url || query.url || "").toString();
    const urlError = validateRffmCalendarUrl(calendarUrl);
    if (urlError) return res.status(400).json({ error: urlError });

    const targetTeamName = (body.teamName || query.teamName || "").toString().trim();
    const teamNameError = validateRffmTeamName(targetTeamName);
    if (teamNameError) return res.status(400).json({ error: teamNameError });

    const categoryName = (body.categoryName || query.categoryName || "").toString().trim().slice(0, 140);

    const parsed = parseRffmUrlParams({
      calendarUrl,
      temporada: (body.temporada || query.temporada || "").toString(),
      competicion: (body.competicion || query.competicion || "").toString(),
      grupo: (body.grupo || query.grupo || "").toString(),
      tipojuego: (body.tipojuego || query.tipojuego || "").toString(),
    });

    const rawMatches = Array.isArray(body.matches)
      ? body.matches.map((m: any) => ({
          codacta: String(m?.codacta || "").trim(),
          jornada: typeof m?.jornada === "number" ? m.jornada : parseInt(String(m?.jornada || "0"), 10) || 0,
          fecha: typeof m?.fecha === "string" ? m.fecha.slice(0, 40) : "",
        }))
      : Array.isArray(body.codactas)
        ? body.codactas.map((c: unknown) => ({ codacta: String(c || "").trim(), jornada: 0 }))
        : undefined;

    if (rawMatches && rawMatches.length > 0) {
      const batchErr = validateRffmCodactasBatch(
        rawMatches.map((m: { codacta: string }) => m.codacta),
        25
      );
      if (batchErr) return res.status(400).json({ error: batchErr });
    }

    if (parsed.competicion || parsed.grupo) {
      const paramsError = validateRffmParams(parsed);
      if (paramsError) return res.status(400).json({ error: paramsError });
    } else if (!rawMatches || rawMatches.length === 0) {
      return res.status(400).json({
        error: "Debe indicarse competicion y grupo (o calendarUrl), o un lote válido de actas.",
      });
    }

    let matchDurationMinutes: number | undefined = undefined;
    if (body.matchDurationMinutes !== undefined && body.matchDurationMinutes !== null) {
      const durErr = validateRffmMatchDuration(Number(body.matchDurationMinutes));
      if (durErr) return res.status(400).json({ error: durErr });
      matchDurationMinutes = Number(body.matchDurationMinutes);
    }

    const maxActasRaw = body.maxActas !== undefined ? Number(body.maxActas) : undefined;
    const maxActas =
      typeof maxActasRaw === "number" && Number.isInteger(maxActasRaw) && maxActasRaw > 0
        ? Math.min(25, maxActasRaw)
        : undefined;

    const data = await syncActasDetailedData({
      calendarUrl,
      temporada: parsed.temporada,
      competicion: parsed.competicion,
      grupo: parsed.grupo,
      tipojuego: parsed.tipojuego,
      teamName: targetTeamName,
      categoryName,
      matchDurationMinutes,
      matches: rawMatches,
      maxActas,
    });

    return res.status(200).json({ ok: true, data });
  } catch (err: any) {
    console.error("Error in /api/rffm/sync-actas-detailed:", err);
    return res.status(err?.statusCode || 500).json({
      error: err?.message || "Error al procesar actas arbitrales.",
    });
  }
}
