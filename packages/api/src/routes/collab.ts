import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { requireAuth } from "../auth/session";
import { joinNote, startCollab } from "../services/collab";
import { editableNote } from "../services/notes";

/**
 * A signed-in WebSocket must come from this app's own pages: browsers send
 * cookies with a WebSocket from any site (no CORS), so another page could
 * otherwise edit a learner's notes in their name.
 */
async function sameSite(req: FastifyRequest, reply: FastifyReply) {
  const origin = req.headers.origin;
  const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.split(",")[0]?.trim();
  const host = first(req.headers["x-forwarded-host"]) ?? req.headers.host ?? "";
  try {
    if (origin && new URL(origin).hostname === host.replace(/:\d+$/, "")) return;
  } catch {
    /* not a URL: refused below */
  }
  return reply.code(403).send({ error: "not from this app" });
}

/**
 * Editing notes together, live (services/collab): the owner signed in, at
 * /api/collab/note/:id; anyone with the note's edit link at
 * /api/collab/edit/:code. Each speaks y-websocket's protocol.
 */
export async function collabRoutes(app: FastifyInstance) {
  const stop = startCollab(app.log);
  app.addHook("onClose", async () => stop());

  app.get<{ Params: { id: string } }>(
    "/api/collab/note/:id",
    { websocket: true, preHandler: [sameSite, requireAuth], schema: { hide: true } },
    (socket, req) => {
      joinNote(socket, req.user!.id, req.params.id, false);
    },
  );

  app.get<{ Params: { token: string } }>("/api/collab/edit/:token", { websocket: true, schema: { hide: true } }, (socket, req) => {
    const note = editableNote(req.params.token);
    // 4403: the client doesn't keep retrying a link that no longer works.
    if (!note) return socket.close(4403, "not editable by link");
    joinNote(socket, note.userId, note.id, true);
  });
}
