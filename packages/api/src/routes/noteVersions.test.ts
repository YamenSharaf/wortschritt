import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import type { FastifyInstance, InjectOptions } from "fastify";

// See auth.test.ts: configure a throwaway database before importing the app.
const dir = mkdtempSync(join(tmpdir(), "mdb-note-versions-"));
Object.assign(process.env, {
  APP_PASSWORD: "admin-password",
  SESSION_SECRET: "test-session-secret",
  ADMIN_USERNAME: "yamen",
  DATABASE_PATH: join(dir, "app.db"),
  CONTENT_DIR: resolve(import.meta.dirname, "../../../../content"),
  NODE_ENV: "test",
  ASSISTANT_API_KEY: "",
  DICTIONARY_API_URL: "off",
});

let app: FastifyInstance;
type Res = Awaited<ReturnType<FastifyInstance["inject"]>>;
type Client = (method: InjectOptions["method"], url: string, payload?: unknown, headers?: Record<string, string>) => Promise<Res>;
async function login(username: string, password: string): Promise<Client> {
  const res = await app.inject({ method: "POST", url: "/api/auth/login", payload: { username, password } });
  const cookie = `mdb_session=${res.cookies.find((c) => c.name === "mdb_session")!.value}`;
  return (method, url, payload, headers = {}) =>
    app.inject({ method, url, headers: { cookie, ...headers }, ...(payload === undefined ? {} : { payload: payload as string }) });
}
let me: Client;
let anna: Client;
before(async () => {
  const { buildApp } = await import("../app");
  app = await buildApp();
  me = await login("yamen", "admin-password");
  await me("PUT", "/api/admin/registration", { open: true });
  const res = await app.inject({ method: "POST", url: "/api/auth/register", payload: { username: "anna", password: "anna-password" } });
  assert.equal(res.statusCode, 200, res.body);
  anna = await login("anna", "anna-password");
});
after(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

/** As if this note's last version were kept longer ago than the 10-minute spacing. */
async function later(noteId: string) {
  const { db, schema } = await import("../db/client");
  const { eq, sql } = await import("drizzle-orm");
  db.update(schema.noteVersions).set({ createdAt: sql`created_at - 3600` }).where(eq(schema.noteVersions.noteId, noteId)).run();
}

test("versions: kept as a note is edited (one per stretch of editing), listed, shown and restored", async () => {
  const note = (await me("POST", "/api/notes", { title: "Plan", body: "erste Fassung" })).json();
  const versions = async () => (await me("GET", `/api/notes/${note.id}/versions`)).json() as { id: number; title: string; chars: number }[];
  assert.deepEqual(await versions(), [], "a new note has none");

  // The first edit keeps what was there; more edits soon after don't add any.
  await me("PUT", `/api/notes/${note.id}`, { body: "zweite Fassung" });
  await me("PUT", `/api/notes/${note.id}`, { body: "dritte Fassung" });
  let list = await versions();
  assert.equal(list.length, 1);
  assert.equal(list[0]!.chars, "erste Fassung".length);
  // Saving the category, or the same text again, isn't a change worth a version.
  await later(note.id);
  await me("PUT", `/api/notes/${note.id}`, { category: "Kurs", body: "dritte Fassung" });
  assert.equal((await versions()).length, 1);

  // A while later, the next edit keeps the text as it was then.
  await me("PUT", `/api/notes/${note.id}`, { body: "vierte Fassung" });
  list = await versions();
  assert.equal(list.length, 2);
  const third = (await me("GET", `/api/notes/${note.id}/versions/${list[0]!.id}`)).json();
  assert.equal(third.body, "dritte Fassung");

  // Restoring one keeps the current text as a version first, so it can be undone.
  const first = list[1]!.id;
  const restored = await me("POST", `/api/notes/${note.id}/versions/${first}/restore`);
  assert.equal(restored.statusCode, 200, restored.body);
  assert.equal(restored.json().body, "erste Fassung");
  list = await versions();
  assert.equal(list.length, 3);
  assert.equal((await me("GET", `/api/notes/${note.id}/versions/${list[0]!.id}`)).json().body, "vierte Fassung");

  // Only the owner's; gone with the note.
  assert.equal((await anna("GET", `/api/notes/${note.id}/versions`)).statusCode, 404);
  assert.equal((await anna("GET", `/api/notes/${note.id}/versions/${first}`)).statusCode, 404);
  assert.equal((await anna("POST", `/api/notes/${note.id}/versions/${first}/restore`)).statusCode, 404);
  await me("DELETE", `/api/notes/${note.id}`);
  const { db, schema } = await import("../db/client");
  const { eq } = await import("drizzle-orm");
  assert.equal(db.select().from(schema.noteVersions).where(eq(schema.noteVersions.noteId, note.id)).all().length, 0);
});
