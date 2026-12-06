import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { publicNote } from "@mdb/shared";
import { editableNote, publicAttachmentFile, publicNote as findPublicNote } from "../services/notes";
import { sendAttachment } from "./attachments";

const failure = z.object({ error: z.string() });

/**
 * Notes shared by link, for anyone who has it: no sign-in, read-only, the
 * note as it is now and only its own files. Not for search engines.
 */
export async function publicNotesRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  r.addHook("onSend", async (_req, reply) => {
    reply.header("x-robots-tag", "noindex, nofollow");
  });

  r.get(
    "/api/public/notes/:token",
    { schema: { tags: ["notes"], params: z.object({ token: z.string().min(1).max(100) }), response: { 200: publicNote, 404: failure } } },
    async (req, reply) => {
      const note = findPublicNote(req.params.token);
      if (!note) return reply.code(404).send({ error: "This note isn't shared (any more)." });
      // Live: always the note as it is now.
      reply.header("cache-control", "no-store");
      return note;
    },
  );

  // A note editable by link: its title (the text comes live, over /api/collab/edit/:code).
  r.get(
    "/api/public/edit/:token",
    {
      schema: {
        tags: ["notes"],
        params: z.object({ token: z.string().min(1).max(100) }),
        response: { 200: z.object({ title: z.string(), updatedAt: z.number().int() }), 404: failure },
      },
    },
    async (req, reply) => {
      const note = editableNote(req.params.token);
      if (!note) return reply.code(404).send({ error: "This note can't be edited by link (any more)." });
      reply.header("cache-control", "no-store");
      return { title: note.title, updatedAt: note.updatedAt };
    },
  );

  r.get(
    "/api/public/notes/:token/attachments/:id",
    {
      schema: {
        tags: ["notes"],
        params: z.object({ token: z.string().min(1).max(100), id: z.string().min(1) }),
        querystring: z.object({ download: z.string().optional() }),
      },
    },
    async (req, reply) => {
      const file = publicAttachmentFile(req.params.token, req.params.id);
      if (!file) return reply.code(404).send({ error: "not found" });
      // Not kept long: once the note is unshared, its files should stop showing too.
      return sendAttachment(req, reply, file, Boolean(req.query.download), "private, max-age=300");
    },
  );
}
