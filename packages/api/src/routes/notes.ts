import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { createNoteBody, note, noteVersion, noteVersionSummary, saveNoteBody } from "@mdb/shared";
import { requireAuth } from "../auth/session";
import {
  createNote,
  getNote,
  listNotes,
  noteVersion as findVersion,
  noteVersions,
  removeNote,
  restoreNoteVersion,
  setNoteEditable,
  setNoteShared,
  updateNote,
} from "../services/notes";

const ok = z.object({ ok: z.literal(true) });

export async function notesRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    "/api/notes",
    {
      preHandler: requireAuth,
      schema: { tags: ["notes"], response: { 200: z.array(note) } },
    },
    async (req) => listNotes(req.user!.id),
  );

  r.get(
    "/api/notes/:id",
    {
      preHandler: requireAuth,
      schema: {
        tags: ["notes"],
        params: z.object({ id: z.string().min(1) }),
        response: { 200: note.nullable() },
      },
    },
    async (req) => getNote(req.user!.id, req.params.id),
  );

  r.post(
    "/api/notes",
    {
      preHandler: requireAuth,
      schema: {
        tags: ["notes"],
        body: createNoteBody,
        response: { 200: note },
      },
    },
    async (req) => createNote(req.user!.id, req.body),
  );

  r.put(
    "/api/notes/:id",
    {
      preHandler: requireAuth,
      schema: {
        tags: ["notes"],
        params: z.object({ id: z.string().min(1) }),
        body: saveNoteBody,
        response: {
          200: note,
          404: z.object({ error: z.string() }),
        },
      },
    },
    async (req, reply) => {
      const updated = updateNote(req.user!.id, req.params.id, req.body);
      if (!updated) return reply.code(404).send({ error: "note not found" });
      return updated;
    },
  );

  // Share by link (a new code unless shared already) / stop sharing (the link dies).
  for (const [method, shared] of [["POST", true], ["DELETE", false]] as const) {
    r.route({
      method,
      url: "/api/notes/:id/share",
      preHandler: requireAuth,
      schema: {
        tags: ["notes"],
        params: z.object({ id: z.string().min(1) }),
        response: { 200: note, 404: z.object({ error: z.string() }) },
      },
      handler: async (req, reply) => {
        const n = setNoteShared(req.user!.id, req.params.id, shared);
        if (!n) return reply.code(404).send({ error: "note not found" });
        return n;
      },
    });
  }

  // Editable by link, live (a code of its own) / not any more (guests are sent away).
  for (const [method, editable] of [["POST", true], ["DELETE", false]] as const) {
    r.route({
      method,
      url: "/api/notes/:id/edit-link",
      preHandler: requireAuth,
      schema: {
        tags: ["notes"],
        params: z.object({ id: z.string().min(1) }),
        response: { 200: note, 404: z.object({ error: z.string() }) },
      },
      handler: async (req, reply) => {
        const n = setNoteEditable(req.user!.id, req.params.id, editable);
        if (!n) return reply.code(404).send({ error: "note not found" });
        return n;
      },
    });
  }

  // Earlier versions: the list (newest first), one with its text, and going back to one.
  const versionParams = z.object({ id: z.string().min(1), version: z.coerce.number().int() });
  const notFound = z.object({ error: z.string() });
  r.get(
    "/api/notes/:id/versions",
    { preHandler: requireAuth, schema: { tags: ["notes"], params: z.object({ id: z.string().min(1) }), response: { 200: z.array(noteVersionSummary), 404: notFound } } },
    async (req, reply) => noteVersions(req.user!.id, req.params.id) ?? reply.code(404).send({ error: "note not found" }),
  );
  r.get(
    "/api/notes/:id/versions/:version",
    { preHandler: requireAuth, schema: { tags: ["notes"], params: versionParams, response: { 200: noteVersion, 404: notFound } } },
    async (req, reply) => findVersion(req.user!.id, req.params.id, req.params.version) ?? reply.code(404).send({ error: "version not found" }),
  );
  r.post(
    "/api/notes/:id/versions/:version/restore",
    { preHandler: requireAuth, schema: { tags: ["notes"], params: versionParams, response: { 200: note, 404: notFound } } },
    async (req, reply) => restoreNoteVersion(req.user!.id, req.params.id, req.params.version) ?? reply.code(404).send({ error: "version not found" }),
  );

  r.delete(
    "/api/notes/:id",
    {
      preHandler: requireAuth,
      schema: {
        tags: ["notes"],
        params: z.object({ id: z.string().min(1) }),
        response: { 200: ok },
      },
    },
    async (req) => {
      removeNote(req.user!.id, req.params.id);
      return { ok: true as const };
    },
  );
}
