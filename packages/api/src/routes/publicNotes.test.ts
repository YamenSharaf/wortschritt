import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import type { FastifyInstance, InjectOptions } from "fastify";

// See auth.test.ts: configure a throwaway database before importing the app.
const dir = mkdtempSync(join(tmpdir(), "mdb-public-notes-"));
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

const upload = (who: Client, noteId: string, name: string, data: string | Buffer, type: string) =>
  who("POST", `/api/notes/${noteId}/attachments?name=${encodeURIComponent(name)}`, data, { "content-type": type });
/** Anyone, signed in or not. */
const anyone = (url: string) => app.inject({ method: "GET", url });

test("a note shared by link: anyone reads it as it is now, with its files; unsharing kills the link", async () => {
  const note = (await me("POST", "/api/notes", { title: "Wechselpräpositionen", category: "Grammatik", body: "# Wo? Dativ\n\nWohin? Akkusativ" })).json();
  assert.equal(note.shareToken ?? null, null, "private to start with");
  const file = (await upload(me, note.id, "Tafel.txt", "in, an, auf", "text/plain")).json();
  const other = (await me("POST", "/api/notes", { title: "Privat" })).json();
  const otherFile = (await upload(me, other.id, "geheim.txt", "nur für mich", "text/plain")).json();

  const shared = await me("POST", `/api/notes/${note.id}/share`);
  assert.equal(shared.statusCode, 200, shared.body);
  const token = shared.json().shareToken as string;
  assert.ok(token && token.length >= 20, "a long random code");
  assert.equal((await me("POST", `/api/notes/${note.id}/share`)).json().shareToken, token, "sharing again keeps the link");
  assert.equal(note.updatedAt, shared.json().updatedAt, "sharing isn't an edit");

  // Anyone (no session): the note, read-only, without its category or owner.
  let pub = await anyone(`/api/public/notes/${token}`);
  assert.equal(pub.statusCode, 200, pub.body);
  assert.equal(pub.headers["x-robots-tag"], "noindex, nofollow");
  assert.equal(pub.headers["cache-control"], "no-store");
  assert.deepEqual(Object.keys(pub.json()).sort(), ["attachments", "body", "title", "updatedAt"]);
  assert.equal(pub.json().attachments[0].id, file.id);
  // Live: an edit shows at once.
  await me("PUT", `/api/notes/${note.id}`, { body: "Neu" });
  assert.equal((await anyone(`/api/public/notes/${token}`)).json().body, "Neu");

  // Its files, and only its own.
  const got = await anyone(`/api/public/notes/${token}/attachments/${file.id}`);
  assert.equal(got.statusCode, 200);
  assert.equal(got.body, "in, an, auf");
  assert.equal(got.headers["x-robots-tag"], "noindex, nofollow");
  assert.equal((await anyone(`/api/public/notes/${token}/attachments/${otherFile.id}`)).statusCode, 404, "another note's file");
  assert.equal((await anyone(`/api/attachments/${file.id}`)).statusCode, 401, "the private address still needs a sign-in");

  // Someone else can't share or unshare it; a made-up code finds nothing.
  assert.equal((await anna("POST", `/api/notes/${note.id}/share`)).statusCode, 404);
  assert.equal((await anna("DELETE", `/api/notes/${note.id}/share`)).statusCode, 404);
  assert.equal((await anyone("/api/public/notes/not-a-real-code-at-all")).statusCode, 404);
  assert.equal((await anyone("/api/public/notes/x")).statusCode, 404);

  // Unshared: the link is dead, files too; sharing again gives a new link.
  const off = await me("DELETE", `/api/notes/${note.id}/share`);
  assert.equal(off.json().shareToken, null);
  assert.equal((await anyone(`/api/public/notes/${token}`)).statusCode, 404);
  assert.equal((await anyone(`/api/public/notes/${token}/attachments/${file.id}`)).statusCode, 404);
  const again = (await me("POST", `/api/notes/${note.id}/share`)).json().shareToken;
  assert.ok(again && again !== token, "a new link, the old one stays dead");

  // A deleted note's link goes with it.
  await me("DELETE", `/api/notes/${note.id}`);
  assert.equal((await anyone(`/api/public/notes/${again}`)).statusCode, 404);
});
