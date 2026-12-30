import { applyApiCors } from "../../src/server/clubAuth.ts";
import { handleClubSessionSync } from "../../src/server/clubAdminUsers.ts";

export default async function handler(req: any, res: any) {
  if (!applyApiCors(req, res, ["POST", "GET"])) {
    return res.status(403).json({ ok: false, error: "Origen no autorizado." });
  }

  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }

  if (req.method !== "POST" && req.method !== "GET") {
    res.setHeader("Allow", "POST, GET, OPTIONS");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  // Note: request body is ignored on purpose so no client can supply roles or privileges.
  const result = await handleClubSessionSync(req.headers?.authorization);
  return res.status(result.statusCode).json(result.body);
}
