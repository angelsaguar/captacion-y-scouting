import { applyApiCors, authorizeClubRequest } from "../../src/server/clubAuth.ts";
import { extractCalendarData, parseRffmUrlParams } from "../../src/server/rffmCollectiveEngine.ts";
import { validateRffmParams, validateRffmTeamName, validateRffmCalendarUrl } from "../../src/server/rffmValidation.ts";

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

    const parsed = parseRffmUrlParams({
      calendarUrl,
      temporada: (body.temporada || query.temporada || "").toString(),
      competicion: (body.competicion || query.competicion || "").toString(),
      grupo: (body.grupo || query.grupo || "").toString(),
      tipojuego: (body.tipojuego || query.tipojuego || "").toString(),
    });

    if (!parsed.competicion || !parsed.grupo) {
      return res.status(400).json({
        error:
          "No se pudieron identificar los parámetros de 'competicion' y 'grupo' en la URL proporcionada. Asegúrate de pegar la URL completa del calendario o resultados de la RFFM.",
      });
    }

    const paramsError = validateRffmParams(parsed);
    if (paramsError) return res.status(400).json({ error: paramsError });

    const result = await extractCalendarData({
      calendarUrl,
      temporada: parsed.temporada,
      competicion: parsed.competicion,
      grupo: parsed.grupo,
      tipojuego: parsed.tipojuego,
      teamName: targetTeamName,
    });

    return res.status(200).json(result);
  } catch (err: any) {
    console.error("Error in /api/rffm/extract-calendar:", err);
    return res.status(err?.statusCode || 500).json({
      error: err?.message || "Error al extraer los datos de la federación.",
    });
  }
}
