import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import type { FastifyInstance, InjectOptions } from "fastify";
import { EXAMPLE_SERIES, EXAMPLE_SET, EXAMPLE_STORY } from "@mdb/shared";

// See auth.test.ts: configure a throwaway database before importing the app.
const dir = mkdtempSync(join(tmpdir(), "mdb-sync-"));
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
type Client = (method: InjectOptions["method"], url: string, payload?: unknown) => Promise<Res>;
async function login(username: string, password: string): Promise<Client> {
  const res = await app.inject({ method: "POST", url: "/api/auth/login", payload: { username, password } });
  const cookie = `mdb_session=${res.cookies.find((c) => c.name === "mdb_session")!.value}`;
  return (method, url, payload) =>
    app.inject({ method, url, headers: { cookie }, ...(payload === undefined ? {} : { payload: payload as object }) });
}
let me: Client;
let anna: Client;
before(async () => {
  const { buildApp } = await import("../app");
  app = await buildApp();
  me = await login("yamen", "admin-password");
  await me("PUT", "/api/admin/registration", { open: true });
  await app.inject({ method: "POST", url: "/api/auth/register", payload: { username: "anna", password: "anna-password" } });
  anna = await login("anna", "anna-password");
});
after(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

type Changes = {
  cursor: string;
  full: boolean;
  more: boolean;
  library: { version: string; exerciseSets: { id: string }[]; cheatsheets: unknown[]; builtIn: string[] } | null;
  stories: { story: { id: string; title: string }; progress: number; cover: string | null; translations: unknown; words: number }[];
  series: { id: string; chapters: { progress: number }[] }[];
  vocab: { word: string; groups: number[] }[];
  groups: { id: number; name: string }[];
  notes: { id: string; title: string; body: string; updatedAt: number }[];
  settings: unknown;
  deleted: Record<"stories" | "series" | "vocab" | "groups" | "notes", string[]>;
  stats: {
    progress: { totalAnswered: number; answeredToday: number };
    runs: { setId: string }[];
    sheetViews: { sheetId: string }[];
    exerciseProgress: { setId: string; index: number; updatedAt: number }[];
  };
};
const changes = async (who: Client, since?: string, library?: string) => {
  const q = new URLSearchParams({ ...(since ? { since } : {}), ...(library ? { library } : {}) });
  const res = await who("GET", `/api/sync/changes?${q}`);
  assert.equal(res.statusCode, 200, res.body);
  return res.json() as Changes;
};
const push = async (who: Client, ops: unknown[]) => {
  const res = await who("POST", "/api/sync/push", { ops });
  assert.equal(res.statusCode, 200, res.body);
  return res.json().results as { opId: string; ok: boolean; duplicate: boolean; error?: string; noteId?: string; conflict?: boolean; stale?: boolean }[];
};

let cursor = "";
let libraryVersion = "";

test("first sync: a full snapshot with the library", async () => {
  await me("POST", "/api/stories", { story: EXAMPLE_STORY });
  const c = await changes(me);
  assert.equal(c.full, true);
  assert.ok(c.library && c.library.exerciseSets.length > 0 && c.library.builtIn.length > 0);
  assert.deepEqual(c.stories.map((s) => s.story.id), [EXAMPLE_STORY.id]);
  assert.ok(c.stories[0]!.translations, "with its paragraphs for English lines");
  assert.ok(c.stories[0]!.words > 0, "with its word count, as in the story list");
  assert.ok(c.settings);
  cursor = c.cursor;
  libraryVersion = c.library!.version;

  const again = await changes(me, cursor, libraryVersion);
  assert.equal(again.full, false);
  assert.equal(again.library, null, "unchanged library isn't resent");
  assert.equal(again.stories.length + again.notes.length + again.vocab.length, 0);
});

test("incremental: changes from any write path, deletions, and books follow their chapters", async () => {
  const note = (await me("POST", "/api/notes", { title: "Wortstellung", body: "Verb an zweiter Stelle" })).json();
  await me("POST", "/api/vocab", { word: "verstecken", translation: "to hide" });
  const group = (await me("POST", "/api/vocab-groups", { name: "Pablo" })).json();
  await me("POST", `/api/vocab-groups/${group.id}/words`, { word: "verstecken" });
  await me("POST", "/api/series", { series: EXAMPLE_SERIES });
  await me("PUT", `/api/series/${EXAMPLE_SERIES.id}/chapters/1`, { story: EXAMPLE_STORY, summary: "s" });
  await me("PUT", `/api/stories/${EXAMPLE_STORY.id}/progress`, { progress: 0.5 });

  const c = await changes(me, cursor, libraryVersion);
  assert.equal(c.full, false);
  assert.deepEqual(c.notes.map((n) => n.id), [note.id]);
  assert.equal(c.vocab[0]?.word, "verstecken");
  assert.deepEqual(c.vocab[0]?.groups, [group.id]);
  assert.deepEqual(c.groups.map((g) => g.name), ["Pablo"]);
  assert.deepEqual(c.stories.map((s) => s.story.id).sort(), [`${EXAMPLE_SERIES.id}-01`, EXAMPLE_STORY.id].sort());
  assert.equal(c.stories.find((s) => s.story.id === EXAMPLE_STORY.id)!.progress, 0.5);
  assert.deepEqual(c.series.map((s) => s.id), [EXAMPLE_SERIES.id]);
  cursor = c.cursor;

  // Reading a chapter changes its book's progress too; a cover change counts.
  await me("POST", `/api/stories/${EXAMPLE_SERIES.id}-01/read`);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 900"><rect width="600" height="900" fill="#fff"/></svg>`;
  await me("PUT", `/api/stories/${EXAMPLE_STORY.id}/cover`, { svg });
  const c2 = await changes(me, cursor, libraryVersion);
  assert.ok(c2.series.find((s) => s.id === EXAMPLE_SERIES.id)!.chapters[0]!.progress === 1);
  assert.ok(c2.stories.find((s) => s.story.id === EXAMPLE_STORY.id)!.cover, "cover version");
  cursor = c2.cursor;

  // Deletions show up as ids.
  await me("DELETE", `/api/notes/${note.id}`);
  await me("DELETE", `/api/series/${EXAMPLE_SERIES.id}`);
  await me("DELETE", `/api/vocab-groups/${group.id}`);
  const c3 = await changes(me, cursor, libraryVersion);
  assert.deepEqual(c3.deleted.notes, [note.id]);
  assert.deepEqual(c3.deleted.series, [EXAMPLE_SERIES.id]);
  assert.deepEqual(c3.deleted.stories, [`${EXAMPLE_SERIES.id}-01`]);
  assert.deepEqual(c3.deleted.groups, [String(group.id)]);
  assert.deepEqual(c3.vocab.map((v) => [v.word, v.groups]), [["verstecken", []]], "the word left the group");
  cursor = c3.cursor;
});

test("the library is resent when it changes", async () => {
  await me("POST", "/api/import", { kind: "exercise", data: { ...EXAMPLE_SET, id: "sync-test-set" } });
  const c = await changes(me, cursor, libraryVersion);
  assert.ok(c.library?.exerciseSets.some((s) => s.id === "sync-test-set"));
  assert.notEqual(c.library!.version, libraryVersion);
});

const SET = "sync-test-set";
const mc = (choice: number) => ({ setId: SET, itemId: "q1", response: { type: "multiple_choice", choice } });
const nowS = () => Math.floor(Date.now() / 1000);

test("push: applied once per op id; progress only moves forward; answers are recorded", async () => {
  await me("PUT", `/api/stories/${EXAMPLE_STORY.id}/progress`, { progress: 0.6 });
  const r1 = await push(me, [
    { opId: "op-progress-1", type: "storyProgress", storyId: EXAMPLE_STORY.id, progress: 0.3, at: nowS() },
    { opId: "op-attempt-1", type: "answer", at: nowS(), data: mc(1) },
  ]);
  assert.deepEqual(r1.map((r) => [r.ok, r.duplicate]), [[true, false], [true, false]]);
  assert.equal((await me("GET", `/api/stories/${EXAMPLE_STORY.id}`)).json().progress, 0.6, "the further position wins");

  const before = (await me("GET", "/api/progress")).json();
  const r2 = await push(me, [{ opId: "op-attempt-1", type: "answer", at: nowS(), data: mc(1) }]);
  assert.deepEqual(r2.map((r) => [r.ok, r.duplicate]), [[true, true]]);
  assert.deepEqual((await me("GET", "/api/progress")).json(), before, "a replay isn't counted twice");

  await push(me, [{ opId: "op-progress-2", type: "storyProgress", storyId: EXAMPLE_STORY.id, progress: 0.9, at: nowS() }]);
  assert.equal((await me("GET", `/api/stories/${EXAMPLE_STORY.id}`)).json().progress, 0.9);
  await push(me, [{ opId: "op-read-1", type: "storyRead", storyId: EXAMPLE_STORY.id, read: true, at: nowS() }]);
  const story = (await me("GET", `/api/stories/${EXAMPLE_STORY.id}`)).json();
  assert.deepEqual([story.progress, story.status], [1, "read"]);
  assert.ok(story.readAt);

  await push(me, [
    { opId: "op-vocab-1", type: "vocabSave", data: { word: "plötzlich", translation: "suddenly" } },
    { opId: "op-vocab-2", type: "vocabStudy", word: "plötzlich", known: true },
    { opId: "op-vocab-3", type: "vocabStudy", word: "nichtda", known: true },
  ]).then((r) => assert.deepEqual(r.map((x) => x.ok), [true, true, false]));
});

test("push: note edits from two devices keep both versions", async () => {
  const [created] = await push(me, [{ opId: "op-note-1", type: "noteCreate", data: { title: "Als/Wenn", body: "v1" } }]);
  const id = created!.noteId!;
  const base = (await me("GET", `/api/notes/${id}`)).json().updatedAt as number;

  const [ok] = await push(me, [{ opId: "op-note-2", type: "noteUpdate", id, baseUpdatedAt: base, data: { body: "v2 from the phone" } }]);
  assert.equal(ok!.conflict, undefined);
  assert.equal((await me("GET", `/api/notes/${id}`)).json().body, "v2 from the phone");

  // Edited on the web in the meantime (a later updatedAt): the app's version becomes a copy.
  await new Promise((r) => setTimeout(r, 1100));
  await me("PUT", `/api/notes/${id}`, { body: "v3 from the web" });
  const [conflict] = await push(me, [{ opId: "op-note-3", type: "noteUpdate", id, baseUpdatedAt: base, data: { body: "v3 from the phone" } }]);
  assert.equal(conflict!.conflict, true);
  assert.equal((await me("GET", `/api/notes/${id}`)).json().body, "v3 from the web");
  const copy = (await me("GET", `/api/notes/${conflict!.noteId}`)).json();
  assert.equal(copy.body, "v3 from the phone");
  assert.match(copy.title, /conflict copy/);

  // Deleted elsewhere: the app's text comes back as a new note.
  await me("DELETE", `/api/notes/${id}`);
  const [revived] = await push(me, [{ opId: "op-note-4", type: "noteUpdate", id, baseUpdatedAt: base, data: { title: "Als/Wenn", body: "still mine" } }]);
  assert.equal((await me("GET", `/api/notes/${revived!.noteId}`)).json().body, "still mine");
});

test("private: another user's sync and pushes never touch your data", async () => {
  const c = await changes(anna);
  assert.equal(c.stories.length + c.notes.length + c.vocab.length + c.series.length, 0);
  const myNote = (await me("POST", "/api/notes", { title: "Privat", body: "x" })).json();
  const later = await changes(anna, c.cursor, c.library!.version);
  assert.equal(later.notes.length + later.deleted.notes.length, 0, "my changes aren't in Anna's log");

  const r = await push(anna, [
    { opId: "anna-op-1", type: "storyProgress", storyId: EXAMPLE_STORY.id, progress: 0.1, at: nowS() },
    { opId: "anna-op-2", type: "noteDelete", id: myNote.id },
    { opId: "anna-op-3", type: "noteUpdate", id: myNote.id, baseUpdatedAt: 0, data: { body: "hacked" } },
  ]);
  assert.equal(r[0]!.ok, false);
  assert.equal((await me("GET", `/api/notes/${myNote.id}`)).json().body, "x", "not deleted or changed");
  // Op ids are per user: the same id from me is a new op.
  const mine = await push(me, [{ opId: "anna-op-1", type: "storyProgress", storyId: EXAMPLE_STORY.id, progress: 0.95, at: nowS() }]);
  assert.equal(mine[0]!.duplicate, false);
});

test("push: read state applies in time order; reading before \"Read again\" doesn't count", async () => {
  const id = EXAMPLE_STORY.id;
  const story = async () => (await me("GET", `/api/stories/${id}`)).json();
  // The web: read, then "Read again" (now). An older read from the phone is stale.
  await me("POST", `/api/stories/${id}/read`);
  await me("DELETE", `/api/stories/${id}/read`);
  const old = nowS() - 600;
  let r = await push(me, [
    { opId: "op-read-old", type: "storyRead", storyId: id, read: true, at: old },
    { opId: "op-progress-old", type: "storyProgress", storyId: id, progress: 0.8, at: old },
  ]);
  assert.deepEqual(r.map((x) => [x.ok, x.stale]), [[true, true], [true, true]]);
  assert.deepEqual([(await story()).progress, (await story()).status], [0, "unread"]);
  // Newer reading on the phone counts, and so does marking read after.
  const later = nowS() + 1;
  r = await push(me, [
    { opId: "op-progress-new", type: "storyProgress", storyId: id, progress: 0.4, at: later },
    { opId: "op-read-new", type: "storyRead", storyId: id, read: true, at: later },
  ]);
  assert.deepEqual(r.map((x) => [x.ok, x.stale]), [[true, undefined], [true, undefined]]);
  assert.equal((await story()).status, "read");
  r = await push(me, [{ opId: "op-read-missing", type: "storyRead", storyId: "nope", read: true, at: later }]);
  assert.equal(r[0]!.ok, false);
});

test("stats: every pull carries the server's numbers, the same as the web's", async () => {
  // Answered offline: the server grades them by the item's own rules and scores the run.
  const r = await push(me, [
    { opId: "op-stats-wrong", type: "answer", at: nowS(), data: { setId: SET, itemId: "q2", response: { type: "cloze", blanks: { 1: "stehe", 2: "an" } } } },
    { opId: "op-stats-run", type: "finish", data: { setId: SET, done: true } },
    { opId: "op-stats-sheet", type: "sheetView", data: { sheetId: "stats-sheet", title: "Stats sheet" } },
    { opId: "op-stats-gone", type: "answer", at: nowS(), data: { setId: SET, itemId: "nope", response: { type: "multiple_choice", choice: 0 } } },
  ]);
  assert.deepEqual(r.map((x) => x.ok), [true, true, true, false], "an answer to an unknown item is refused, not retried");
  const run = (await me("GET", `/api/runs/${SET}`)).json();
  assert.deepEqual([run.answered, run.correct, run.results], [2, 1, { q1: true, q2: false }]);
  const full = await changes(me);
  assert.deepEqual(full.stats.progress, (await me("GET", "/api/progress")).json());
  assert.deepEqual(full.stats.runs, (await me("GET", "/api/runs")).json());
  assert.equal(full.stats.sheetViews[0]!.sheetId, "stats-sheet");
  // Nothing else changed: the stats still come, current.
  const quiet = await changes(me, full.cursor, full.library!.version);
  assert.equal(quiet.notes.length + quiet.stories.length, 0);
  assert.deepEqual(quiet.stats, full.stats);
  // The app never adds answers up itself: a pushed answer shows up in the next pull.
  await push(me, [{ opId: "op-stats-again", type: "answer", at: nowS(), data: mc(1) }]);
  const after = await changes(me, quiet.cursor, full.library!.version);
  assert.equal(after.stats.progress.totalAnswered, full.stats.progress.totalAnswered + 1);
  assert.equal(after.stats.progress.answeredToday, full.stats.progress.answeredToday + 1);
});

test("push: where you stopped in a set; the newest position wins", async () => {
  const now = Math.floor(Date.now() / 1000);
  const saved = (index: number) => ({ index });
  const position = async () => (await changes(me)).stats.exerciseProgress.find((p) => p.setId === "resume-set");

  let r = await push(me, [{ opId: "op-pos-1", type: "exerciseProgressSave", setId: "resume-set", at: now - 100, data: saved(3) }]);
  assert.deepEqual([r[0]!.ok, r[0]!.stale], [true, undefined]);
  assert.deepEqual([(await position())?.index, (await position())?.updatedAt], [3, now - 100]);

  // Practised further on the web; an older save from the phone doesn't undo it.
  await me("PUT", "/api/exercise-progress/resume-set", saved(7));
  r = await push(me, [{ opId: "op-pos-2", type: "exerciseProgressSave", setId: "resume-set", at: now - 50, data: saved(4) }]);
  assert.deepEqual([r[0]!.ok, r[0]!.stale], [true, true]);
  assert.equal((await position())?.index, 7);
  r = await push(me, [{ opId: "op-pos-2", type: "exerciseProgressSave", setId: "resume-set", at: now - 50, data: saved(4) }]);
  assert.deepEqual([r[0]!.duplicate, r[0]!.stale], [true, true], "a replay returns the first result");

  // A clock ahead of the server's can't push a save into the future.
  await push(me, [{ opId: "op-pos-3", type: "exerciseProgressSave", setId: "resume-set", at: now + 86_400, data: saved(8) }]);
  const p = await position();
  assert.equal(p?.index, 8);
  assert.ok(p!.updatedAt <= Math.floor(Date.now() / 1000));

  // Offline, answers come before the position that follows them: both apply.
  r = await push(me, [
    { opId: "op-pos-fresh", type: "exerciseProgressClear", setId: SET, at: nowS() },
    { opId: "op-pos-answer", type: "answer", at: now - 30, data: mc(0) },
    { opId: "op-pos-after", type: "exerciseProgressSave", setId: SET, at: now - 20, data: saved(1) },
  ]);
  assert.deepEqual(r.map((x) => [x.ok, x.stale]), [[true, undefined], [true, undefined], [true, undefined]]);
  const s = (await changes(me)).stats.exerciseProgress.find((p) => p.setId === SET);
  assert.deepEqual([s?.index, s?.updatedAt], [1, now - 20]);

  // Finishing the set clears it.
  r = await push(me, [{ opId: "op-pos-4", type: "exerciseProgressClear", setId: "resume-set", at: Math.floor(Date.now() / 1000) }]);
  assert.equal(r[0]!.ok, true);
  assert.equal(await position(), undefined);
});

test("a cursor older than the kept log gets a full snapshot", async () => {
  const { db, schema } = await import("../db/client");
  db.insert(schema.appSettings).values({ key: "sync.horizon", value: "999999999" }).onConflictDoUpdate({ target: schema.appSettings.key, set: { value: "999999999" } }).run();
  assert.equal((await changes(me, cursor, libraryVersion)).full, true);
  db.insert(schema.appSettings).values({ key: "sync.horizon", value: "0" }).onConflictDoUpdate({ target: schema.appSettings.key, set: { value: "0" } }).run();
});

test("favourites: starred per learner, synced whole, and the later change wins", async () => {
  const sheet = (await me("GET", "/api/cheatsheets")).json()[0].id as string;
  const SET = (await me("GET", "/api/exercises")).json()[0].id as string;
  const base = (await me("GET", "/api/sync/changes")).json() as Changes & { favorites: unknown };
  assert.deepEqual(base.favorites, [], "a snapshot carries the (empty) list");

  let res = await me("PUT", `/api/favorites/exercise/${SET}`);
  assert.equal(res.statusCode, 200, res.body);
  res = await me("PUT", `/api/favorites/cheatsheet/${encodeURIComponent(sheet)}`);
  const list = res.json() as { kind: string; id: string }[];
  assert.deepEqual(list.map((f) => f.id).sort(), [SET, sheet].sort());
  assert.equal((await me("PUT", "/api/favorites/exercise/no-such-set")).statusCode, 404);
  // An empty PUT that still says it carries a form or bytes (as iOS sends one) works too.
  const login2 = await app.inject({ method: "POST", url: "/api/auth/login", payload: { username: "yamen", password: "admin-password" } });
  const cookie = `mdb_session=${login2.cookies.find((c) => c.name === "mdb_session")!.value}`;
  for (const type of ["application/x-www-form-urlencoded", "application/octet-stream", "text/plain"]) {
    const empty = await app.inject({ method: "PUT", url: `/api/favorites/exercise/${SET}`, headers: { cookie, "content-type": type, "content-length": "0" } });
    assert.equal(empty.statusCode, 200, `${type}: ${empty.body}`);
    const chunked = await app.inject({ method: "PUT", url: `/api/favorites/exercise/${SET}`, headers: { cookie, "content-type": type, "transfer-encoding": "chunked" }, payload: "" });
    assert.equal(chunked.statusCode, 200, `${type}, chunked: ${chunked.body}`);
  }
  assert.deepEqual((await anna("GET", "/api/favorites")).json(), [], "only yours");

  // The change feed sends the whole list when it changed, and nothing otherwise.
  const c1 = (await me("GET", `/api/sync/changes?since=${base.cursor}`)).json() as Changes & { favorites: { id: string }[] | null };
  assert.equal(c1.favorites?.length, 2);
  const c2 = (await me("GET", `/api/sync/changes?since=${c1.cursor}`)).json() as Changes & { favorites: unknown };
  assert.equal(c2.favorites, null);

  // Offline: an unstar from the app applies; an older star after it is stale.
  const now = Math.floor(Date.now() / 1000);
  const push = (ops: unknown[]) => me("POST", "/api/sync/push", { ops });
  let r = (await push([{ opId: "fav-op-0001", type: "favorite", kind: "exercise", id: SET, on: false, at: now + 1 }])).json();
  assert.equal(r.results[0].ok, true);
  r = (await push([{ opId: "fav-op-0002", type: "favorite", kind: "exercise", id: SET, on: true, at: now - 60 }])).json();
  assert.equal(r.results[0].stale, true);
  assert.deepEqual(((await me("GET", "/api/favorites")).json() as { id: string }[]).map((f) => f.id), [sheet]);

  await me("DELETE", `/api/favorites/cheatsheet/${encodeURIComponent(sheet)}`);
});
