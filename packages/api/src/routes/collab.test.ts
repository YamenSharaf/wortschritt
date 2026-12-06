import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import type { FastifyInstance, InjectOptions } from "fastify";

// See auth.test.ts: configure a throwaway database before importing the app.
const dir = mkdtempSync(join(tmpdir(), "mdb-collab-"));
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

import * as Y from "yjs";
import * as syncProtocol from "y-protocols/sync";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function cookieOf(username: string, password: string) {
  const res = await app.inject({ method: "POST", url: "/api/auth/login", payload: { username, password } });
  return `mdb_session=${res.cookies.find((c) => c.name === "mdb_session")!.value}`;
}

/** An editor as y-websocket would be: a document kept in step over the socket. */
function editor(ws: Awaited<ReturnType<FastifyInstance["injectWS"]>>) {
  const doc = new Y.Doc();
  let closed: number | null = null;
  ws.on("close", (code: number) => void (closed = code));
  ws.on("message", (data: Buffer) => {
    const decoder = decoding.createDecoder(new Uint8Array(data));
    if (decoding.readVarUint(decoder) !== 0) return;
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 0);
    syncProtocol.readSyncMessage(decoder, encoder, doc, "server");
    if (encoding.length(encoder) > 1) ws.send(encoding.toUint8Array(encoder));
  });
  doc.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin === "server") return;
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 0);
    syncProtocol.writeUpdate(encoder, update);
    ws.send(encoding.toUint8Array(encoder));
  });
  // As the client does on connecting: its state vector (step 1).
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, 0);
  syncProtocol.writeSyncStep1(encoder, doc);
  ws.send(encoding.toUint8Array(encoder));
  return { doc, text: doc.getText("body"), ws, closed: () => closed };
}

test("live editing: owner and guest edit the same note together; outside edits reach them; the edit link can be withdrawn", async () => {
  const note = (await me("POST", "/api/notes", { title: "Gemeinsam", body: "Hallo" })).json();
  const cookie = await cookieOf("yamen", "admin-password");
  const origin = "http://localhost";
  const headers = { cookie, origin, host: "localhost" };

  // The owner's live connection needs a sign-in and this app's own page.
  await assert.rejects(app.injectWS(`/api/collab/note/${note.id}`, { headers: { origin, host: "localhost" } }), /401/);
  await assert.rejects(app.injectWS(`/api/collab/note/${note.id}`, { headers: { cookie, origin: "https://evil.example", host: "localhost" } }), /403/);

  const owner = editor(await app.injectWS(`/api/collab/note/${note.id}`, { headers }));
  await sleep(100);
  assert.equal(owner.text.toString(), "Hallo", "starts from the note's text");

  // A guest needs the edit link.
  const off = editor(await app.injectWS("/api/collab/edit/not-a-real-edit-code"));
  await sleep(100);
  assert.equal(off.closed(), 4403);
  const link = (await me("POST", `/api/notes/${note.id}/edit-link`)).json().editToken as string;
  assert.ok(link && link.length >= 20);
  assert.equal((await app.inject({ method: "GET", url: `/api/public/edit/${link}` })).json().title, "Gemeinsam");
  assert.equal((await anna("POST", `/api/notes/${note.id}/edit-link`)).statusCode, 404, "only the owner makes one");
  const guest = editor(await app.injectWS(`/api/collab/edit/${link}`));
  await sleep(100);
  assert.equal(guest.text.toString(), "Hallo");

  // Both type; both see both; the note is saved shortly after.
  guest.text.insert(5, ", Welt");
  owner.text.insert(0, "# ");
  await sleep(150);
  assert.equal(owner.text.toString(), "# Hallo, Welt");
  assert.equal(guest.text.toString(), "# Hallo, Welt");
  await sleep(1300);
  assert.equal((await me("GET", `/api/notes/${note.id}`)).json().body, "# Hallo, Welt");

  // An edit made elsewhere (the app, a restore) reaches the live editors.
  await me("PUT", `/api/notes/${note.id}`, { body: "# Hallo, Welt!\nNeu aus der App" });
  await sleep(150);
  assert.equal(guest.text.toString(), "# Hallo, Welt!\nNeu aus der App");

  // Withdrawn: the guest is sent away (and can't come back), the owner stays.
  await me("DELETE", `/api/notes/${note.id}/edit-link`);
  await sleep(150);
  assert.equal(guest.closed(), 4403);
  assert.equal(owner.closed(), null);
  assert.equal((await app.inject({ method: "GET", url: `/api/public/edit/${link}` })).statusCode, 404);

  // Everyone gone, then back (as after a restart): the same text, not twice.
  owner.ws.terminate();
  await sleep(200);
  const again = editor(await app.injectWS(`/api/collab/note/${note.id}`, { headers }));
  await sleep(150);
  assert.equal(again.text.toString(), "# Hallo, Welt!\nNeu aus der App");
  again.ws.terminate();
  await sleep(100);
});
