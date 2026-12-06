import { randomBytes, randomUUID } from "node:crypto";
import { and, desc, eq, gte, lt, sql } from "drizzle-orm";
import type { CreateNoteBody, Note, NoteVersion, NoteVersionSummary, PublicNote, SaveNoteBody } from "@mdb/shared";
import { db, schema } from "../db/client";
import { attachmentFile, attachmentsByNote, noteAttachments, removeNoteAttachments } from "./attachments";

/** Notes are private: every query is scoped to the owner. */
const owned = (userId: number, id: string) =>
  and(eq(schema.notes.userId, userId), eq(schema.notes.id, id));

/** Strip the owner column from API results, and add the note's files. */
function toNote(
  { userId: _owner, ydoc: _live, ...note }: typeof schema.notes.$inferSelect,
  attachments: Note["attachments"] = [],
): Note {
  return { ...note, attachments };
}

export function listNotes(userId: number): Note[] {
  const files = attachmentsByNote(userId);
  return db
    .select()
    .from(schema.notes)
    .where(eq(schema.notes.userId, userId))
    .orderBy(desc(schema.notes.updatedAt))
    .all()
    .map((row) => toNote(row, files.get(row.id)));
}

export function getNote(userId: number, id: string): Note | null {
  const row = db.select().from(schema.notes).where(owned(userId, id)).get();
  return row ? toNote(row, noteAttachments(userId, id)) : null;
}

export function createNote(userId: number, body: CreateNoteBody): Note {
  const id = randomUUID();
  db.insert(schema.notes)
    .values({ id, userId, title: body.title, category: body.category, body: body.body })
    .run();
  return getNote(userId, id)!;
}

/** At most one version per this many seconds of editing. */
const VERSION_GAP = 10 * 60;
/** Versions kept per note (the oldest go first). */
const VERSIONS_KEPT = 200;

/**
 * Keep the note's current title and text as a version, before they change:
 * unless one was kept within the last 10 minutes (one per stretch of
 * editing), or `always` (before a restore).
 */
function keepVersion(userId: number, before: Note, always = false) {
  const v = schema.noteVersions;
  // An empty text isn't worth going back to.
  if (!before.body.trim()) return;
  if (!always) {
    const recent = db
      .select({ id: v.id })
      .from(v)
      .where(and(eq(v.noteId, before.id), gte(v.createdAt, Math.floor(Date.now() / 1000) - VERSION_GAP)))
      .get();
    if (recent) return;
  }
  const last = db.select({ title: v.title, body: v.body }).from(v).where(eq(v.noteId, before.id)).orderBy(desc(v.id)).get();
  if (last && last.title === before.title && last.body === before.body) return;
  db.insert(v).values({ userId, noteId: before.id, title: before.title, body: before.body, savedAt: before.updatedAt }).run();
  const cut = db.select({ id: v.id }).from(v).where(eq(v.noteId, before.id)).orderBy(desc(v.id)).limit(1).offset(VERSIONS_KEPT).get();
  if (cut) db.delete(v).where(and(eq(v.noteId, before.id), lt(v.id, cut.id + 1))).run();
}

/** A note's earlier versions, newest first (without their text). */
export function noteVersions(userId: number, id: string): NoteVersionSummary[] | null {
  if (!getNote(userId, id)) return null;
  const v = schema.noteVersions;
  return db
    .select({ id: v.id, title: v.title, savedAt: v.savedAt, chars: sql<number>`length(${v.body})` })
    .from(v)
    .where(and(eq(v.userId, userId), eq(v.noteId, id)))
    .orderBy(desc(v.id))
    .all();
}

export function noteVersion(userId: number, id: string, versionId: number): NoteVersion | null {
  const v = schema.noteVersions;
  const row = db.select().from(v).where(and(eq(v.userId, userId), eq(v.noteId, id), eq(v.id, versionId))).get();
  return row ? { id: row.id, title: row.title, body: row.body, savedAt: row.savedAt, chars: row.body.length } : null;
}

/** Back to an earlier version (the current one is kept as a version first, so a restore can be undone). */
export function restoreNoteVersion(userId: number, id: string, versionId: number): Note | null {
  const version = noteVersion(userId, id, versionId);
  const current = getNote(userId, id);
  if (!version || !current) return null;
  keepVersion(userId, current, true);
  return updateNote(userId, id, { title: version.title, body: version.body }, { keep: false });
}

/**
 * Told when a note's text changes other than by live editing (the web, the
 * app's sync, a restore, an agent), so live editors see it too.
 */
const bodyListeners = new Set<(userId: number, id: string, body: string) => void>();
export function onNoteBody(fn: (userId: number, id: string, body: string) => void): () => void {
  bodyListeners.add(fn);
  return () => void bodyListeners.delete(fn);
}

/** Patch whichever fields were sent; always bumps updatedAt. Returns null if
 *  the note doesn't exist. A change to the title or text keeps the version
 *  before it (see keepVersion), unless `keep` is false. `live`: the change
 *  comes from live editing (which has it already). */
export function updateNote(userId: number, id: string, body: SaveNoteBody, opts: { keep?: boolean; live?: boolean } = {}): Note | null {
  const before = getNote(userId, id);
  if (!before) return null;
  const changes = (body.title !== undefined && body.title !== before.title) || (body.body !== undefined && body.body !== before.body);
  if (changes && opts.keep !== false) keepVersion(userId, before);
  const set: Record<string, unknown> = { updatedAt: sql`(unixepoch())` };
  if (body.title !== undefined) set.title = body.title;
  if (body.category !== undefined) set.category = body.category;
  if (body.body !== undefined) set.body = body.body;
  db.update(schema.notes).set(set).where(owned(userId, id)).run();
  if (!opts.live && body.body !== undefined && body.body !== before.body) for (const fn of bodyListeners) fn(userId, id, body.body);
  return getNote(userId, id);
}

/**
 * Edit by link (a new long random code, unless it's editable already) or stop
 * (the code is gone: guests editing now are disconnected, and the old link
 * never comes back). Returns the note, or null if it isn't theirs.
 */
const editOffListeners = new Set<(id: string) => void>();
export function onNoteEditOff(fn: (id: string) => void): () => void {
  editOffListeners.add(fn);
  return () => void editOffListeners.delete(fn);
}
export function setNoteEditable(userId: number, id: string, editable: boolean): Note | null {
  const note = getNote(userId, id);
  if (!note) return null;
  if (editable === Boolean(note.editToken)) return note;
  db.update(schema.notes)
    .set({ editToken: editable ? randomBytes(24).toString("base64url") : null })
    .where(owned(userId, id))
    .run();
  if (!editable) for (const fn of editOffListeners) fn(id);
  return getNote(userId, id);
}

/** The note an edit link opens (its owner and id), or null if it isn't editable by link (any more). */
export function editableNote(token: string): { userId: number; id: string; title: string; updatedAt: number } | null {
  if (token.length < 16) return null;
  const row = db
    .select({ userId: schema.notes.userId, id: schema.notes.id, title: schema.notes.title, updatedAt: schema.notes.updatedAt })
    .from(schema.notes)
    .where(eq(schema.notes.editToken, token))
    .get();
  return row ?? null;
}

/** What live editing starts from: the text, and the shared document's state when there is one. */
export function liveState(userId: number, id: string): { body: string; ydoc: Buffer | null } | null {
  const row = db.select({ body: schema.notes.body, ydoc: schema.notes.ydoc }).from(schema.notes).where(owned(userId, id)).get();
  return row ? { body: row.body, ydoc: row.ydoc ?? null } : null;
}

/** Save what live editing made: the text (as an edit, with versions) and the shared document's state (not an edit). */
export function saveLive(userId: number, id: string, body: string, ydoc: Uint8Array): void {
  const note = getNote(userId, id);
  if (!note) return;
  if (note.body !== body) updateNote(userId, id, { body }, { live: true });
  db.update(schema.notes).set({ ydoc: Buffer.from(ydoc) }).where(owned(userId, id)).run();
}

/**
 * Share a note by link (a new long random code, unless it's shared already)
 * or stop sharing it (the code is gone; sharing again makes a new one, so an
 * old link never comes back). Returns the note, or null if it isn't theirs.
 */
export function setNoteShared(userId: number, id: string, shared: boolean): Note | null {
  const note = getNote(userId, id);
  if (!note) return null;
  if (shared === Boolean(note.shareToken)) return note;
  // Sharing doesn't count as an edit: updatedAt stays.
  db.update(schema.notes)
    .set({ shareToken: shared ? randomBytes(24).toString("base64url") : null })
    .where(owned(userId, id))
    .run();
  return getNote(userId, id);
}

/** The shared note behind a link's code, as it is now; null if it isn't shared (any more). */
function sharedRow(token: string) {
  return token.length >= 16 ? (db.select().from(schema.notes).where(eq(schema.notes.shareToken, token)).get() ?? null) : null;
}

export function publicNote(token: string): PublicNote | null {
  const row = sharedRow(token);
  if (!row) return null;
  return { title: row.title, body: row.body, updatedAt: row.updatedAt, attachments: noteAttachments(row.userId, row.id) };
}

/** One of a shared note's files (only that note's), for anyone with its link. */
export function publicAttachmentFile(token: string, attachmentId: string) {
  const row = sharedRow(token);
  if (!row) return null;
  const file = attachmentFile(row.userId, attachmentId);
  return file && file.attachment.noteId === row.id ? file : null;
}

export function removeNote(userId: number, id: string): void {
  removeNoteAttachments(userId, id);
  db.delete(schema.notes).where(owned(userId, id)).run();
}
