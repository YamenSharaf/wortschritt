import { sql } from "drizzle-orm";
import { blob, integer, primaryKey, real, sqliteTable, text } from "drizzle-orm/sqlite-core";
import type { ExerciseItem, FavoriteKind, Series, Settings, Story, StorySpot, WordDetails } from "@mdb/shared";

/** Per-user settings blob (one row per user). */
export const settings = sqliteTable("settings", {
  userId: integer("user_id").primaryKey(),
  data: text("data", { mode: "json" }).$type<Settings>().notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
});

/** One row per answered item — the raw event log progress is derived from. */
export const attempts = sqliteTable("attempts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id").notNull(),
  setId: text("set_id").notNull(),
  itemId: text("item_id").notNull(),
  correct: integer("correct", { mode: "boolean" }).notNull(),
  /** What the learner typed or chose (null on rows before v8). */
  response: text("response"),
  /** auto | ai | self | ungraded — see `answerGrading`. */
  grading: text("grading", { enum: ["auto", "ai", "self", "ungraded"] }).notNull().default("auto"),
  answeredAt: integer("answered_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
});

/** One row per completed practice run (a pass through an exercise set). */
export const exerciseRuns = sqliteTable("exercise_runs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id").notNull(),
  setId: text("set_id").notNull(),
  setTitle: text("set_title").notNull(),
  total: integer("total").notNull(),
  answered: integer("answered").notNull(),
  correct: integer("correct").notNull(),
  results: text("results", { mode: "json" })
    .$type<Record<string, boolean>>()
    .notNull(),
  finishedAt: integer("finished_at")
    .notNull()
    .default(sql`(unixepoch())`),
});

/** Extra items the server generated for a library set, kept per learner. */
export const generatedItems = sqliteTable(
  "generated_items",
  {
    userId: integer("user_id").notNull(),
    setId: text("set_id").notNull(),
    itemId: text("item_id").notNull(),
    item: text("item", { mode: "json" }).$type<ExerciseItem>().notNull(),
    createdAt: integer("created_at").notNull().default(sql`(unixepoch())`),
  },
  (t) => [primaryKey({ columns: [t.userId, t.setId, t.itemId] })],
);

/** Resumable in-progress position for an exercise set (one row per set;
 *  cleared when the set is finished). */
export const exerciseProgress = sqliteTable("exercise_progress", {
  userId: integer("user_id").notNull(),
  setId: text("set_id").notNull(),
  position: integer("position").notNull(),
  results: text("results", { mode: "json" })
    .$type<Record<string, boolean>>()
    .notNull(),
  responses: text("responses", { mode: "json" })
    .$type<Record<string, string>>()
    .notNull(),
  ungraded: text("ungraded", { mode: "json" })
    .$type<string[]>()
    .notNull()
    .default([]),
  /** Its answers are already in a run (until the next answer). */
  recorded: integer("recorded", { mode: "boolean" }).notNull().default(false),
  updatedAt: integer("updated_at")
    .notNull()
    .default(sql`(unixepoch())`),
}, (t) => [primaryKey({ columns: [t.userId, t.setId] })]);

/** Last-viewed timestamp per cheat sheet (one row per sheet). */
export const sheetViews = sqliteTable("sheet_views", {
  userId: integer("user_id").notNull(),
  sheetId: text("sheet_id").notNull(),
  title: text("title").notNull(),
  viewedAt: integer("viewed_at")
    .notNull()
    .default(sql`(unixepoch())`),
}, (t) => [primaryKey({ columns: [t.userId, t.sheetId] })]);

/** Saved vocabulary. `word` is the lowercased key; `display` keeps the form
 *  shown to the user. Translation + examples are cached so we don't re-query
 *  the AI on every view. */
export const vocab = sqliteTable("vocab", {
  userId: integer("user_id").notNull(),
  word: text("word").notNull(),
  display: text("display").notNull(),
  translation: text("translation").notNull(),
  examples: text("examples", { mode: "json" })
    .$type<{ de: string; en: string }[]>()
    .notNull(),
  /** AI-supplied grammatical forms (e.g. the perfect auxiliary). Offline data
   *  fills the rest at read time. Added by migration; null on older rows. */
  forms: text("forms", { mode: "json" }).$type<Record<string, string>>(),
  createdAt: integer("created_at")
    .notNull()
    .default(sql`(unixepoch())`),
}, (t) => [primaryKey({ columns: [t.userId, t.word] })]);

/** Named collections. A word can belong to several groups (many-to-many). */
export const vocabGroups = sqliteTable("vocab_groups", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id").notNull(),
  name: text("name").notNull(),
  createdAt: integer("created_at")
    .notNull()
    .default(sql`(unixepoch())`),
});

export const vocabGroupMembers = sqliteTable("vocab_group_members", {
  groupId: integer("group_id").notNull(),
  userId: integer("user_id").notNull(),
  word: text("word").notNull(),
}, (t) => [primaryKey({ columns: [t.groupId, t.word] })]);

/** Flashcard self-assessment tally per word (know / don't-know), kept across
 *  study sessions. `lastResult` is 1 = known, 0 = missed, null = never studied. */
export const vocabStats = sqliteTable("vocab_stats", {
  userId: integer("user_id").notNull(),
  word: text("word").notNull(),
  known: integer("known").notNull().default(0),
  missed: integer("missed").notNull().default(0),
  lastResult: integer("last_result"),
  lastStudiedAt: integer("last_studied_at"),
}, (t) => [primaryKey({ columns: [t.userId, t.word] })]);

/** One row per flashcard answer (the tally above is the running total). */
export const vocabReviews = sqliteTable("vocab_reviews", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id").notNull(),
  word: text("word").notNull(),
  known: integer("known", { mode: "boolean" }).notNull(),
  reviewedAt: integer("reviewed_at")
    .notNull()
    .default(sql`(unixepoch())`),
});

/** Free-form, categorized learning notes (Markdown), auto-saved. */
export const notes = sqliteTable("notes", {
  id: text("id").primaryKey(),
  userId: integer("user_id").notNull(),
  title: text("title").notNull().default("Untitled"),
  category: text("category").notNull().default(""),
  body: text("body").notNull().default(""),
  /** Shared by link: the link's code, or null (migration 26). */
  shareToken: text("share_token"),
  /** Editable by link: that link's code, or null (migration 28). */
  editToken: text("edit_token"),
  /** The live shared document's state (Yjs update), while it's been edited live. */
  ydoc: blob("ydoc", { mode: "buffer" }),
  createdAt: integer("created_at")
    .notNull()
    .default(sql`(unixepoch())`),
  updatedAt: integer("updated_at")
    .notNull()
    .default(sql`(unixepoch())`),
});

/** Files kept with a note; the bytes live on the data volume (migration 20). */
export const noteAttachments = sqliteTable("note_attachments", {
  id: text("id").primaryKey(),
  userId: integer("user_id").notNull(),
  noteId: text("note_id").notNull(),
  name: text("name").notNull(),
  type: text("type").notNull(),
  size: integer("size").notNull(),
  createdAt: integer("created_at")
    .notNull()
    .default(sql`(unixepoch())`),
});

/** A note's earlier versions (migration 27): the title and text as they were at `savedAt`. */
export const noteVersions = sqliteTable("note_versions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id").notNull(),
  noteId: text("note_id").notNull(),
  title: text("title").notNull(),
  body: text("body").notNull(),
  savedAt: integer("saved_at").notNull(),
  createdAt: integer("created_at")
    .notNull()
    .default(sql`(unixepoch())`),
});

/**
 * Content added at runtime via the import screen. Git-versioned JSON in
 * CONTENT_DIR is the other source; the API merges both.
 */
export const importedContent = sqliteTable("imported_content", {
  id: text("id").primaryKey(),
  kind: text("kind", { enum: ["exercise", "cheatsheet"] }).notNull(),
  data: text("data", { mode: "json" }).notNull(),
  /** Who imported it (null if that user was deleted). */
  createdBy: integer("created_by"),
  createdAt: integer("created_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
});

/** Accounts. `username` is unique case-insensitively (COLLATE NOCASE). */
export const users = sqliteTable("users", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  username: text("username").notNull(),
  passwordHash: text("password_hash").notNull(),
  role: text("role", { enum: ["admin", "user"] }).notNull(),
  disabled: integer("disabled", { mode: "boolean" }).notNull().default(false),
  lastLoginAt: integer("last_login_at"),
  createdAt: integer("created_at")
    .notNull()
    .default(sql`(unixepoch())`),
});

/** Server-side sessions. `id` is the SHA-256 (hex) of the cookie token. */
export const sessions = sqliteTable("sessions", {
  id: text("id").primaryKey(),
  userId: integer("user_id").notNull(),
  createdAt: integer("created_at")
    .notNull()
    .default(sql`(unixepoch())`),
  expiresAt: integer("expires_at").notNull(),
});

/** Instance-wide settings, key → value (e.g. `registration_open_until`). */
export const appSettings = sqliteTable("app_settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

/** A user's AI providers (OpenAI-compatible endpoints); key encrypted. */
export const aiProviders = sqliteTable("ai_providers", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id").notNull(),
  name: text("name").notNull(),
  baseUrl: text("base_url").notNull(),
  apiKeyEnc: text("api_key_enc"),
  createdAt: integer("created_at")
    .notNull()
    .default(sql`(unixepoch())`),
});

/** A user's ordered model list: tried in `position` order (fallback). */
export const aiModels = sqliteTable("ai_models", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id").notNull(),
  providerId: integer("provider_id").notNull(),
  model: text("model").notNull(),
  position: integer("position").notNull(),
});

/** Personal API tokens; `tokenHash` is the SHA-256 (hex) of the token. */
export const apiTokens = sqliteTable("api_tokens", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id").notNull(),
  name: text("name").notNull(),
  tokenHash: text("token_hash").notNull(),
  prefix: text("prefix").notNull(),
  createdAt: integer("created_at")
    .notNull()
    .default(sql`(unixepoch())`),
  lastUsedAt: integer("last_used_at"),
});

/** OAuth clients: dynamically registered, or cached Client ID Metadata Documents. */
export const oauthClients = sqliteTable("oauth_clients", {
  clientId: text("client_id").primaryKey(),
  clientName: text("client_name").notNull(),
  clientUri: text("client_uri"),
  redirectUris: text("redirect_uris", { mode: "json" }).$type<string[]>().notNull(),
  secretHash: text("secret_hash"),
  /** 1 = the client_id is a URL to its metadata document (CIMD). */
  metadataDocument: integer("metadata_document", { mode: "boolean" }).notNull().default(false),
  createdAt: integer("created_at")
    .notNull()
    .default(sql`(unixepoch())`),
  fetchedAt: integer("fetched_at"),
});

export const oauthCodes = sqliteTable("oauth_codes", {
  codeHash: text("code_hash").primaryKey(),
  clientId: text("client_id").notNull(),
  userId: integer("user_id").notNull(),
  redirectUri: text("redirect_uri").notNull(),
  codeChallenge: text("code_challenge").notNull(),
  resource: text("resource").notNull(),
  scope: text("scope").notNull(),
  expiresAt: integer("expires_at").notNull(),
});

/** One per approval: the current access + refresh token pair (rotated on refresh). */
export const oauthGrants = sqliteTable("oauth_grants", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id").notNull(),
  clientId: text("client_id").notNull(),
  scope: text("scope").notNull(),
  resource: text("resource").notNull(),
  accessHash: text("access_hash").notNull(),
  accessExpiresAt: integer("access_expires_at").notNull(),
  refreshHash: text("refresh_hash").notNull(),
  refreshExpiresAt: integer("refresh_expires_at").notNull(),
  /** The refresh token this grant replaced last, and until when it still works. */
  prevRefreshHash: text("prev_refresh_hash"),
  prevRefreshUntil: integer("prev_refresh_until"),
  createdAt: integer("created_at")
    .notNull()
    .default(sql`(unixepoch())`),
  lastUsedAt: integer("last_used_at"),
});

/** A learner's stories (private). `data` is a validated `story`. */
export const stories = sqliteTable("stories", {
  userId: integer("user_id").notNull(),
  id: text("id").notNull(),
  data: text("data", { mode: "json" }).$type<Story>().notNull(),
  /** How far they've scrolled, 0–1. */
  progress: real("progress").notNull().default(0),
  /** Exactly where that is (paragraph and character), when the client said. */
  spot: text("spot", { mode: "json" }).$type<StorySpot>(),
  readAt: integer("read_at"),
  /** When the read state last changed (read, or "Read again"). */
  readStateAt: integer("read_state_at"),
  /** Set for a chapter of a series (with its 1-based number and summary). */
  seriesId: text("series_id"),
  chapter: integer("chapter"),
  summary: text("summary"),
  /** Cover art: a checked SVG (see `checkCoverSvg`). */
  cover: text("cover"),
  createdAt: integer("created_at")
    .notNull()
    .default(sql`(unixepoch())`),
  updatedAt: integer("updated_at")
    .notNull()
    .default(sql`(unixepoch())`),
}, (t) => [primaryKey({ columns: [t.userId, t.id] })]);

/** Online dictionary lookups, cached (shared). `data` null = not found. */
export const dictCache = sqliteTable("dict_cache", {
  word: text("word").primaryKey(),
  data: text("data", { mode: "json" }).$type<WordDetails>(),
  fetchedAt: integer("fetched_at")
    .notNull()
    .default(sql`(unixepoch())`),
});

/** English lines for a story paragraph (per learner, like the story). */
export const storyTranslations = sqliteTable("story_translations", {
  userId: integer("user_id").notNull(),
  storyId: text("story_id").notNull(),
  paragraphHash: text("paragraph_hash").notNull(),
  lines: text("lines", { mode: "json" }).$type<string[]>().notNull(),
  createdAt: integer("created_at")
    .notNull()
    .default(sql`(unixepoch())`),
}, (t) => [primaryKey({ columns: [t.userId, t.storyId, t.paragraphHash] })]);

/** A learner's series (books). `data` is a validated `series`. */
export const series = sqliteTable("series", {
  userId: integer("user_id").notNull(),
  id: text("id").notNull(),
  data: text("data", { mode: "json" }).$type<Series>().notNull(),
  /** Cover art: a checked SVG (see `checkCoverSvg`). */
  cover: text("cover"),
  createdAt: integer("created_at")
    .notNull()
    .default(sql`(unixepoch())`),
  updatedAt: integer("updated_at")
    .notNull()
    .default(sql`(unixepoch())`),
}, (t) => [primaryKey({ columns: [t.userId, t.id] })]);

/** Starred sets and sheets; `on` false is an unstar kept for its time (migration 19). */
export const favorites = sqliteTable(
  "favorites",
  {
    userId: integer("user_id").notNull(),
    kind: text("kind").$type<FavoriteKind>().notNull(),
    itemId: text("item_id").notNull(),
    on: integer("on_", { mode: "boolean" }).notNull(),
    at: integer("at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.kind, t.itemId] })],
);

/** Stories waiting for their audio (migration 21): due at next_try_at; null with an error = failed. */
export const storyAudioQueue = sqliteTable("story_audio_queue", {
  key: text("key").primaryKey(),
  userId: integer("user_id").notNull(),
  storyId: text("story_id").notNull(),
  voice: text("voice").notNull(),
  queuedAt: integer("queued_at").notNull(),
  nextTryAt: integer("next_try_at"),
  done: integer("done").notNull().default(0),
  total: integer("total").notNull().default(0),
  error: text("error"),
  /** While it waits: which limit (as the provider says it). */
  waitReason: text("wait_reason"),
  /** Queued by the server itself (background audio): after the ones someone asked for. */
  auto: integer("auto", { mode: "boolean" }).notNull().default(false),
});

/** Gemini keys (migration 23); user_id null: the server's (the admin's). */
export const ttsKeys = sqliteTable("tts_keys", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id"),
  provider: text("provider", { enum: ["gemini", "azure"] }).notNull().default("gemini"),
  region: text("region"),
  label: text("label").notNull(),
  kind: text("kind", { enum: ["free", "paid"] }).notNull().default("free"),
  keyEnc: text("key_enc").notNull(),
  createdAt: integer("created_at")
    .notNull()
    .default(sql`(unixepoch())`),
});

/** The order Gemini keys + models are tried in, and what each may be used for. */
export const ttsEntries = sqliteTable("tts_entries", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id"),
  keyId: integer("key_id").notNull(),
  model: text("model").notNull(),
  position: integer("position").notNull(),
  useBackground: integer("use_background", { mode: "boolean" }).notNull().default(true),
  useWaiting: integer("use_waiting", { mode: "boolean" }).notNull().default(true),
  useTaps: integer("use_taps", { mode: "boolean" }).notNull().default(true),
  dailyLimit: integer("daily_limit").notNull().default(100),
  limitedUntil: integer("limited_until"),
  limitReason: text("limit_reason"),
});

/** Requests and seconds of audio per entry per day (Google's day, Pacific). */
export const ttsUsage = sqliteTable(
  "tts_usage",
  {
    entryId: integer("entry_id").notNull(),
    day: text("day").notNull(),
    requests: integer("requests").notNull().default(0),
    seconds: real("seconds").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.entryId, t.day] })],
);

/** Which of a learner's items changed (filled by triggers, see migration 14). */
export const syncLog = sqliteTable("sync_log", {
  seq: integer("seq").primaryKey({ autoIncrement: true }),
  userId: integer("user_id").notNull(),
  kind: text("kind").notNull(),
  itemId: text("item_id").notNull(),
  at: integer("at")
    .notNull()
    .default(sql`(unixepoch())`),
});

/** Pushed offline actions already applied (idempotency), with their result. */
export const syncOps = sqliteTable("sync_ops", {
  userId: integer("user_id").notNull(),
  opId: text("op_id").notNull(),
  result: text("result").notNull(),
  createdAt: integer("created_at")
    .notNull()
    .default(sql`(unixepoch())`),
}, (t) => [primaryKey({ columns: [t.userId, t.opId] })]);
