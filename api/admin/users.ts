import { applyApiCors } from "../../src/server/clubAuth.ts";
import {
  handleGetAdminUsers,
  handleUpsertAdminUser,
} from "../../src/server/clubAdminUsers.ts";

export default async function handler(req: any, res: any) {
  if (!applyApiCors(req, res, ["GET", "POST"])) {
    return res.status(403).json({ ok: false, error: "Origen no autorizado." });
  }

  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }

  if (req.method === "GET") {
    const result = await handleGetAdminUsers(req.headers?.authorization);
    return res.status(result.statusCode).json(result.body);
  }

  if (req.method === "POST") {
    let parsedBody: unknown = req.body;
    if (typeof req.body === "string") {
      try {
        parsedBody = JSON.parse(req.body || "{}");
      } catch {
        return res.status(400).json({ ok: false, error: "Cuerpo JSON inválido." });
      }
    }
    const result = await handleUpsertAdminUser(req.headers?.authorization, parsedBody);
    return res.status(result.statusCode).json(result.body);
  }

  res.setHeader("Allow", "GET, POST, OPTIONS");
  return res.status(405).json({ ok: false, error: "Method not allowed" });
}
