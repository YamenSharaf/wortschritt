import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  buildImportPrompt,
  buildCoverGuide,
  buildSeriesGuide,
  coverSvg,
  buildStoryPrompt,
  cheatsheet,
  createNoteBody,
  exerciseSet,
  importBody,
  saveNoteBody,
  saveVocabBody,
  series as seriesSchema,
  story as storySchema,
} from "@mdb/shared";
import type { AuthUser } from "../auth/users";
import { builtInIds, loadCheatsheets, loadExerciseSets } from "../content/loader";
import { latestRunsPerSet } from "../services/activity";
import { getActivity, getMistakes, getSetHistory } from "../services/history";
import { deleteImport, listImports, saveImport } from "../services/library";
import { createNote, getNote, listNotes, noteVersion, noteVersions, removeNote, restoreNoteVersion, setNoteShared, updateNote } from "../services/notes";
import { addAttachment, AttachmentError, attachmentText, removeAttachment } from "../services/attachments";
import { lookupWord } from "../services/dict";
import { getProgressSummary } from "../services/progress";
import { wordDetails } from "../services/wiktionary";
import { deleteStory, getStory, listStories, saveStory } from "../services/stories";
import { buildStoryContext } from "../services/storyGen";
import { coverFor, setCover } from "../services/covers";
import { APP_GUIDE } from "./appGuide";
import { deleteSeries, getSeriesForWriting, listSeries, saveChapter, saveSeries } from "../services/series";
import { getStoryTranslations, saveStoryTranslations } from "../services/storyTranslations";
import {
  addWordToGroup,
  createGroup,
  deleteGroup,
  getVocab,
  listGroups,
  listVocab,
  ownsGroup,
  removeVocab,
  removeWordFromGroup,
  upsertVocab,
} from "../services/vocab";

/**
 * The MCP server: the app's functionality as tools for AI agents. One server
 * per request, bound to the user behind the API token, so every tool acts as
 * that user — the same per-user rules as the REST API (private vocab, notes
 * and progress; a shared content library where only an item's importer or an
 * admin may replace or delete it).
 *
 * Content tools take the shared Zod schemas as their input schemas, and the
 * authoring guide is the same text the Import page gives LLMs, so an agent
 * sees exactly the format the app validates.
 */

export const INSTRUCTIONS = `Wortschritt is a German-learning app. You act as one signed-in user. New here? get_app_guide explains what the app does, where things are in it, and how practice, vocab and the reader work.

- Shared library (every user sees it): exercise sets and cheat sheets. Some are built in (read-only); the rest were imported by users. You can replace or delete only items you imported — an admin can delete anyone's.
- Private to this user: stories (reading texts with comprehension questions) and series (books whose chapters are stories; get_authoring_guide kind "series" explains how to write one, also split across sub-agents; kind "cover" how to draw cover art), vocabulary (with groups), notes, and practice progress and history.

Targeted practice: get_mistakes returns the items this user still gets wrong, with what they answered and the item itself — a good basis for a new exercise set on the same weak points.

Writing content (exercise sets, cheat sheets, stories, series): call get_authoring_guide first and follow it exactly — the app validates every set and sheet against its schema and rejects anything malformed. Use validate_content for a dry run, check list_exercise_sets / list_cheatsheets so you don't reuse an id, then save with save_exercise_set or save_cheatsheet. Everything the learner reads is simple German at the set's level.`;

const json = (value: unknown): CallToolResult => ({
  content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
});
const fail = (message: string): CallToolResult => ({
  content: [{ type: "text", text: message }],
  isError: true,
});

const READ = { readOnlyHint: true, openWorldHint: false } as const;
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const;
const DELETE = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false } as const;

/** "items.3.answer.accept: Required" — one line per issue. */
function formatIssues(error: z.ZodError): string[] {
  return error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`);
}

function guide(kind: "exercise" | "cheatsheet" | "story" | "series" | "cover"): string {
  if (kind === "cover") return buildCoverGuide();
  if (kind === "series") {
    return `${buildSeriesGuide()}

Each chapter is a story — its format and item rules:

${guide("story")}`;
  }
  // The Import page's prompt, minus its chat-only ending ("output only JSON",
  // the topic placeholder): here the JSON goes into a tool argument.
  const body = (kind === "story" ? buildStoryPrompt() : buildImportPrompt(kind))
    .split("\n")
    .filter((line) => !/Output ONLY the JSON|^Topic\b/.test(line))
    .join("\n")
    .trimEnd();
  if (kind === "story") {
    return `${body}

Saving: pass the object (not a JSON string) to save_story (argument \`story\`). Stories are private to this user. Saving never replaces an existing id unless you pass overwrite: true (which keeps the reading progress). Call validate_content with kind "story" first if you are unsure.

Optional, after saving: add line-by-line English with save_story_translations (get_story lists each paragraph's sentences).`;
  }
  const tool = kind === "exercise" ? "save_exercise_set (argument `set`)" : "save_cheatsheet (argument `sheet`)";
  return `${body}

Saving: pass the object (not a JSON string) to ${tool}. Saving never replaces an existing id unless you pass overwrite: true, and you can only replace your own imports. Call validate_content first if you are unsure.`;
}

export function createMcpServer(user: AuthUser, origin = ""): McpServer {
  const server = new McpServer(
    { name: "wortschritt", title: "Wortschritt — German practice", version: "0.1.0" },
    { instructions: INSTRUCTIONS },
  );
  const tool = server.registerTool.bind(server);

  /** Who imported what, for the library listings. */
  const owners = () => new Map(listImports(user).map((i) => [i.id, i]));
  const source = (id: string, imports: ReturnType<typeof owners>) => {
    const imp = imports.get(id);
    return imp
      ? { source: "imported" as const, createdBy: imp.createdBy, canDelete: imp.canDelete }
      : { source: "built-in" as const, createdBy: null, canDelete: false };
  };

  // --- account ---------------------------------------------------------------
  tool(
    "get_app_guide",
    {
      title: "How the app works",
      description: "What this app is: its areas and where things are in the UI, how practice, vocab and the reader work, what data you can use, and typical tasks with their tools.",
      annotations: READ,
    },
    async () => ({ content: [{ type: "text", text: APP_GUIDE }] }),
  );

  tool(
    "whoami",
    { title: "Who am I", description: "The user this connection acts as, and their role (user or admin).", annotations: READ },
    async () => json({ username: user.username, role: user.role }),
  );

  // --- library: reading ------------------------------------------------------
  tool(
    "get_authoring_guide",
    {
      title: "Content format guide",
      description:
        "The exact JSON format for exercise sets, cheat sheets, stories or series (books in chapters, with the workflow for writing them, also across sub-agents): a complete valid example, every item type, and the rules the app checks. Read it before creating or editing content. Kind \"cover\": how to draw cover art (SVG) for set_cover.",
      inputSchema: { kind: z.enum(["exercise", "cheatsheet", "story", "series", "cover"]) },
      annotations: READ,
    },
    async ({ kind }) => ({ content: [{ type: "text", text: guide(kind) }] }),
  );

  tool(
    "list_exercise_sets",
    {
      title: "List exercise sets",
      description:
        "The shared exercise library, newest first: id, title, level, tags, item count and types, and whether it's built in or imported (and by whom). Use get_exercise_set for the items.",
      inputSchema: {
        level: z.enum(["A1", "A2", "B1", "B2", "C1", "C2"]).optional(),
        tag: z.string().optional().describe("Only sets with this tag"),
      },
      annotations: READ,
    },
    async ({ level, tag }) => {
      const imports = owners();
      return json(
        loadExerciseSets()
          .filter((s) => (!level || s.level === level) && (!tag || s.tags.includes(tag)))
          .map((s) => ({
            id: s.id,
            title: s.title,
            subtitle: s.subtitle,
            level: s.level,
            tags: s.tags,
            items: s.items.length,
            itemTypes: [...new Set(s.items.map((i) => i.type))],
            createdAt: s.createdAt,
            ...source(s.id, imports),
          })),
      );
    },
  );

  tool(
    "get_exercise_set",
    {
      title: "Get an exercise set",
      description: "One exercise set with all its items, in the import format (so it can be edited and saved back).",
      inputSchema: { id: z.string().min(1) },
      annotations: READ,
    },
    async ({ id }) => {
      const set = loadExerciseSets().find((s) => s.id === id);
      return set ? json(set) : fail(`No exercise set "${id}". Use list_exercise_sets to see the ids.`);
    },
  );

  tool(
    "list_cheatsheets",
    {
      title: "List cheat sheets",
      description: "The shared cheat sheets, newest first: id, title, category, section headings, and built-in or imported.",
      annotations: READ,
    },
    async () => {
      const imports = owners();
      return json(
        loadCheatsheets().map((s) => ({
          id: s.id,
          title: s.title,
          subtitle: s.subtitle,
          category: s.category,
          sections: s.sections.map((x) => x.heading),
          createdAt: s.createdAt,
          ...source(s.id, imports),
        })),
      );
    },
  );

  tool(
    "get_cheatsheet",
    {
      title: "Get a cheat sheet",
      description: "One cheat sheet with its Markdown sections, in the import format.",
      inputSchema: { id: z.string().min(1) },
      annotations: READ,
    },
    async ({ id }) => {
      const sheet = loadCheatsheets().find((s) => s.id === id);
      return sheet ? json(sheet) : fail(`No cheat sheet "${id}". Use list_cheatsheets to see the ids.`);
    },
  );

  // --- library: writing ------------------------------------------------------
  tool(
    "validate_content",
    {
      title: "Validate content (dry run)",
      description:
        "Check an exercise set, cheat sheet or story against the app's schema without saving it. Returns every problem with its path (e.g. items.3.answer.accept), and whether saving its id would be allowed.",
      inputSchema: {
        kind: z.enum(["exercise", "cheatsheet", "story", "series"]),
        data: z.unknown().describe("The exercise set, cheat sheet, story or series object"),
      },
      annotations: READ,
    },
    async ({ kind, data }) => {
      if (kind === "series") {
        const r = seriesSchema.safeParse(data);
        if (!r.success) return json({ valid: false, errors: formatIssues(r.error) });
        const taken = listSeries(user.id).some((x) => x.id === r.data.id);
        return json({
          valid: true,
          id: r.data.id,
          id_status: taken ? `you already have a series "${r.data.id}"; saving needs overwrite: true` : `"${r.data.id}" is free`,
        });
      }
      if (kind === "story") {
        const r = storySchema.safeParse(data);
        if (!r.success) return json({ valid: false, errors: formatIssues(r.error) });
        const taken = Boolean(getStory(user.id, r.data.id));
        return json({
          valid: true,
          id: r.data.id,
          id_status: taken ? `you already have a story "${r.data.id}"; saving needs overwrite: true` : `"${r.data.id}" is free`,
        });
      }
      const parsed = importBody.safeParse({ kind, data });
      if (!parsed.success) {
        return json({ valid: false, errors: formatIssues(parsed.error).map((e) => e.replace(/^data\.?/, "") || "(root)") });
      }
      const id = parsed.data.data.id;
      const existing = listImports(user).find((i) => i.id === id);
      let id_status: string;
      if (existing) {
        id_status = existing.canDelete
          ? `"${id}" exists (${existing.createdBy === user.username ? "your import" : `imported by ${existing.createdBy ?? "a deleted user"}`}); saving needs overwrite: true`
          : `"${id}" was imported by someone else; choose a different id`;
      } else if (builtInIds(kind).has(id)) {
        id_status =
          user.role === "admin"
            ? `"${id}" is built in; saving would shadow the built-in version`
            : `"${id}" is built-in content; choose a different id`;
      } else {
        id_status = `"${id}" is free`;
      }
      return json({ valid: true, id, id_status });
    },
  );

  tool(
    "save_exercise_set",
    {
      title: "Save an exercise set",
      description:
        "Add an exercise set to the shared library (validated against the schema). Read get_authoring_guide first. Fails if the id exists unless overwrite is true; you can only replace your own imports (admins: any).",
      inputSchema: {
        set: exerciseSet,
        overwrite: z.boolean().default(false).describe("Replace an existing import with the same id"),
      },
      annotations: WRITE,
    },
    async ({ set, overwrite }) => {
      const res = saveImport(user, { kind: "exercise", data: set }, { overwrite });
      return res.ok ? json({ saved: res.id, replaced: res.replaced, items: set.items.length }) : fail(res.error);
    },
  );

  tool(
    "save_cheatsheet",
    {
      title: "Save a cheat sheet",
      description:
        "Add a cheat sheet to the shared library (validated against the schema). Read get_authoring_guide first. Fails if the id exists unless overwrite is true; you can only replace your own imports (admins: any).",
      inputSchema: {
        sheet: cheatsheet,
        overwrite: z.boolean().default(false).describe("Replace an existing import with the same id"),
      },
      annotations: WRITE,
    },
    async ({ sheet, overwrite }) => {
      const res = saveImport(user, { kind: "cheatsheet", data: sheet }, { overwrite });
      return res.ok ? json({ saved: res.id, replaced: res.replaced }) : fail(res.error);
    },
  );

  tool(
    "delete_content",
    {
      title: "Delete imported content",
      description:
        "Remove an imported exercise set or cheat sheet from the shared library, for everyone. Only its importer or an admin may; built-in items can't be deleted. Learners' past results stay in their history.",
      inputSchema: { id: z.string().min(1) },
      annotations: DELETE,
    },
    async ({ id }) => {
      const res = deleteImport(user, id);
      if (res.ok) return json({ deleted: id });
      if (res.status === 404 && (builtInIds("exercise").has(id) || builtInIds("cheatsheet").has(id))) {
        return fail(`"${id}" is built-in content and can't be deleted`);
      }
      return fail(res.error);
    },
  );

  // --- stories (private) -----------------------------------------------------
  tool(
    "list_stories",
    {
      title: "List stories",
      description:
        "This user's stories (private reading texts), newest first: id, title, level, tags, word and question counts, reading progress (0–1) and when they finished it.",
      annotations: READ,
    },
    async () => json(listStories(user.id)),
  );

  tool(
    "get_story",
    {
      title: "Get a story",
      description:
        "One story in the save format (body in Markdown, glossary, questions), plus reading progress, and its paragraphs as the reader splits them into sentences, with any English lines (for save_story_translations).",
      inputSchema: { id: z.string().min(1) },
      annotations: READ,
    },
    async ({ id }) => {
      const view = getStory(user.id, id);
      return view
        ? json({ ...view, translations: getStoryTranslations(user.id, id)!.paragraphs })
        : fail(`No story "${id}". Use list_stories.`);
    },
  );

  tool(
    "save_story",
    {
      title: "Save a story",
      description:
        "Add a story for this user to read (validated against the schema). Read get_authoring_guide with kind \"story\" first. Fails if the id exists unless overwrite is true (which keeps the reading progress). Answers to its questions go into the user's history as set \"story:<id>\".",
      inputSchema: {
        story: storySchema,
        overwrite: z.boolean().default(false).describe("Replace the user's story with the same id"),
      },
      annotations: WRITE,
    },
    async ({ story, overwrite }) => {
      const res = saveStory(user.id, story, { overwrite });
      return res.ok
        ? json({ saved: story.id, replaced: res.replaced, questions: story.questions.length })
        : fail(res.error);
    },
  );

  tool(
    "get_story_context",
    {
      title: "Context for a tailored story",
      description:
        "What to keep in mind when writing a story for this user — the same context the app's own story generator uses: their level, exercise items they still get wrong (task, right answer, what they wrote), saved words to work in (weakest first) and recently practised topics. Then write the story (get_authoring_guide kind \"story\") and save it with save_story.",
      inputSchema: {
        mistakes: z.boolean().default(true),
        vocab: z.boolean().default(true),
        topics: z.boolean().default(true),
      },
      annotations: READ,
    },
    async (opts) => json(buildStoryContext(user.id, opts)),
  );

  tool(
    "save_story_translations",
    {
      title: "Add line-by-line English to a story",
      description:
        "Store English translations for a story's paragraphs, shown under each German sentence in the reader. Call get_story first: its \"translations\" lists every paragraph's sentences. Per paragraph, send exactly one natural English line per sentence, in order (or a single line for the whole paragraph). Replaces existing lines for those paragraphs.",
      inputSchema: {
        id: z.string().min(1),
        paragraphs: z
          .array(z.object({ index: z.number().int().min(0), lines: z.array(z.string().min(1).max(1000)).min(1) }))
          .min(1),
      },
      annotations: { ...WRITE, idempotentHint: true },
    },
    async ({ id, paragraphs }) => {
      const res = saveStoryTranslations(user.id, id, paragraphs);
      if (!res.ok) return fail(res.status === 404 ? `No story "${id}". Use list_stories.` : res.error);
      const done = res.view.paragraphs.filter((p) => p.lines).length;
      return json({ saved: paragraphs.length, translated: done, of: res.view.paragraphs.length });
    },
  );

  tool(
    "delete_story",
    {
      title: "Delete a story",
      description: "Delete one of this user's stories. Past answers to its questions stay in their history.",
      inputSchema: { id: z.string().min(1) },
      annotations: DELETE,
    },
    async ({ id }) => (deleteStory(user.id, id) ? json({ deleted: id }) : fail(`No story "${id}". Use list_stories.`)),
  );

  tool(
    "lookup_word",
    {
      title: "Look up a German word",
      description:
        "Dictionary lookup, as when the learner taps a word: the base form, part of speech, article, plural and Partizip II (offline), plus English definitions, pronunciation (IPA) and examples from Wiktionary when available. Use it to check vocabulary before saving it or writing a glossary.",
      inputSchema: { word: z.string().min(1).max(64) },
      annotations: { ...READ, openWorldHint: true },
    },
    async ({ word }) => {
      const offline = lookupWord(word);
      const details = await wordDetails([offline?.lemma ?? word, word]);
      if (!offline && !details) return fail(`"${word}" wasn't found.`);
      return json({ offline, details });
    },
  );

  // --- series (books in chapters, private) -------------------------------------
  tool(
    "list_series",
    {
      title: "List series",
      description: "This user's series (books in chapters): chapters written and planned, chapters read, and how much of the book they've read.",
      annotations: READ,
    },
    async () => json(listSeries(user.id)),
  );

  tool(
    "get_series",
    {
      title: "Get a series (for writing the next chapter)",
      description:
        "Everything needed to write a chapter consistently: the series (story bible, outline), every chapter with its continuity summary and whether it's written, the next unwritten chapter number, and the end of the latest written chapter. Call this before each save_chapter (each sub-agent should call it itself).",
      inputSchema: { id: z.string().min(1) },
      annotations: READ,
    },
    async ({ id }) => {
      const s = getSeriesForWriting(user.id, id);
      return s ? json(s) : fail(`No series "${id}". Use list_series.`);
    },
  );

  tool(
    "save_series",
    {
      title: "Save a series",
      description:
        "Create a series (book) for this user: metadata, story bible and chapter outline. Read get_authoring_guide kind \"series\" first. With overwrite: true, replaces the series' bible/outline/metadata (e.g. to add chapters to the outline); its chapters stay.",
      inputSchema: {
        series: seriesSchema,
        overwrite: z.boolean().default(false).describe("Replace the user's series with the same id"),
      },
      annotations: WRITE,
    },
    async ({ series, overwrite }) => {
      const res = saveSeries(user.id, series, { overwrite });
      return res.ok
        ? json({ saved: series.id, replaced: res.replaced, chapters_planned: series.outline.length })
        : fail(res.error);
    },
  );

  tool(
    "save_chapter",
    {
      title: "Save a chapter",
      description:
        "Save chapter `chapter` (1-based) of a series: a story in the story format (its id is set automatically) plus a continuity summary — what happens, who appears, what later chapters must stay consistent with. Chapters may be saved in any order. Fails if the chapter exists unless overwrite is true (reading progress is kept).",
      inputSchema: {
        series_id: z.string().min(1),
        chapter: z.number().int().min(1).max(200),
        story: storySchema,
        summary: z.string().min(1).max(1500).describe("2–4 sentences for later chapters' continuity"),
        overwrite: z.boolean().default(false),
      },
      annotations: WRITE,
    },
    async ({ series_id, chapter, story, summary, overwrite }) => {
      const res = saveChapter(user.id, series_id, chapter, story, summary, { overwrite });
      if (!res.ok) return fail(res.status === 404 ? `No series "${series_id}". Use list_series or save_series.` : res.error);
      const info = res.view.series!;
      return json({ saved: res.view.story.id, chapter, of: info.total, replaced: res.replaced });
    },
  );

  tool(
    "get_cover",
    {
      title: "Get cover art",
      description:
        "The cover SVG of one of this user's stories, chapters (id \"<series id>-01\") or series, and whether it is drawn or generated from the title (generated = no art yet).",
      inputSchema: { kind: z.enum(["story", "series"]), id: z.string().min(1) },
      annotations: READ,
    },
    async ({ kind, id }) => {
      const cover = coverFor(user.id, kind, id);
      return cover ? json(cover) : fail(`No ${kind} "${id}". Use list_${kind === "story" ? "stories" : "series"}.`);
    },
  );

  tool(
    "set_cover",
    {
      title: "Set cover art",
      description:
        "Set (or with svg null, remove) the cover art of one of this user's stories, chapters (id \"<series id>-01\") or series: an SVG illustration. Read get_authoring_guide kind \"cover\" first — the SVG is checked against its rules.",
      inputSchema: { kind: z.enum(["story", "series"]), id: z.string().min(1), svg: coverSvg.nullable() },
      annotations: WRITE,
    },
    async ({ kind, id, svg }) =>
      setCover(user.id, kind, id, svg)
        ? json({ saved: id, kind, cover: svg ? "drawn" : "generated" })
        : fail(`No ${kind} "${id}". Use list_${kind === "story" ? "stories" : "series"}.`),
  );

  tool(
    "delete_series",
    {
      title: "Delete a series",
      description: "Delete one of this user's series and all its chapters. Past answers to chapter questions stay in their history.",
      inputSchema: { id: z.string().min(1) },
      annotations: DELETE,
    },
    async ({ id }) => (deleteSeries(user.id, id) ? json({ deleted: id }) : fail(`No series "${id}". Use list_series.`)),
  );

  // --- vocabulary (private) --------------------------------------------------
  tool(
    "list_vocab",
    {
      title: "List saved words",
      description: "This user's saved vocabulary: word, translation, examples, groups, forms and flashcard stats.",
      inputSchema: { group_id: z.number().int().optional().describe("Only words in this group") },
      annotations: READ,
    },
    async ({ group_id }) =>
      json(listVocab(user.id).filter((w) => group_id === undefined || w.groups.includes(group_id))),
  );

  tool(
    "get_vocab",
    {
      title: "Get a saved word",
      description: "One saved word (case-insensitive), or null if it isn't saved.",
      inputSchema: { word: z.string().min(1) },
      annotations: READ,
    },
    async ({ word }) => json(getVocab(user.id, word)),
  );

  tool(
    "save_vocab",
    {
      title: "Save a word",
      description:
        'Add or update a word in this user\'s vocabulary (keyed case-insensitively by "word"). Save the dictionary base form: infinitive for verbs, nominative singular for nouns. "display" is how it\'s shown, e.g. "das Haus"; "translation" is English; examples are short German sentences with an English translation.',
      inputSchema: saveVocabBody.shape,
      annotations: { ...WRITE, idempotentHint: true },
    },
    async (body) => json(upsertVocab(user.id, body)),
  );

  tool(
    "delete_vocab",
    {
      title: "Delete a saved word",
      description: "Remove a word from this user's vocabulary (and its groups and flashcard stats).",
      inputSchema: { word: z.string().min(1) },
      annotations: DELETE,
    },
    async ({ word }) => {
      if (!getVocab(user.id, word)) return fail(`"${word}" isn't saved`);
      removeVocab(user.id, word);
      return json({ deleted: word });
    },
  );

  tool(
    "list_vocab_groups",
    { title: "List word groups", description: "This user's vocabulary groups with their word counts.", annotations: READ },
    async () => json(listGroups(user.id)),
  );

  tool(
    "create_vocab_group",
    {
      title: "Create a word group",
      description: "Create a vocabulary group (e.g. a topic like \"Küche\"). Returns its id.",
      inputSchema: { name: z.string().min(1).max(60) },
      annotations: WRITE,
    },
    async ({ name }) => json(createGroup(user.id, name)),
  );

  tool(
    "delete_vocab_group",
    {
      title: "Delete a word group",
      description: "Delete a vocabulary group. The words themselves stay saved.",
      inputSchema: { group_id: z.number().int() },
      annotations: DELETE,
    },
    async ({ group_id }) => {
      if (!ownsGroup(user.id, group_id)) return fail(`No group ${group_id}. Use list_vocab_groups.`);
      deleteGroup(user.id, group_id);
      return json({ deleted: group_id });
    },
  );

  tool(
    "add_words_to_group",
    {
      title: "Add words to a group",
      description: "Add saved words to a vocabulary group. Save words with save_vocab first; unknown words are reported, not added.",
      inputSchema: { group_id: z.number().int(), words: z.array(z.string().min(1).max(80)).min(1) },
      annotations: { ...WRITE, idempotentHint: true },
    },
    async ({ group_id, words }) => {
      if (!ownsGroup(user.id, group_id)) return fail(`No group ${group_id}. Use list_vocab_groups.`);
      const added: string[] = [];
      const notSaved: string[] = [];
      for (const word of words) {
        if (getVocab(user.id, word)) {
          addWordToGroup(user.id, group_id, word);
          added.push(word);
        } else notSaved.push(word);
      }
      return json({ added, notSaved });
    },
  );

  tool(
    "remove_word_from_group",
    {
      title: "Remove a word from a group",
      description: "Take a word out of a vocabulary group (the word stays saved).",
      inputSchema: { group_id: z.number().int(), word: z.string().min(1) },
      annotations: { ...WRITE, idempotentHint: true },
    },
    async ({ group_id, word }) => {
      if (!ownsGroup(user.id, group_id)) return fail(`No group ${group_id}. Use list_vocab_groups.`);
      removeWordFromGroup(user.id, group_id, word);
      return json({ removed: word, group_id });
    },
  );

  // --- notes (private) -------------------------------------------------------
  tool(
    "list_notes",
    {
      title: "List notes",
      description: "This user's notes (Markdown), newest first.",
      inputSchema: { category: z.string().optional().describe("Only notes in this category") },
      annotations: READ,
    },
    async ({ category }) => json(listNotes(user.id).filter((n) => category === undefined || n.category === category)),
  );

  tool(
    "get_note",
    { title: "Get a note", description: "One note by id.", inputSchema: { id: z.string().min(1) }, annotations: READ },
    async ({ id }) => {
      const note = getNote(user.id, id);
      return note ? json(note) : fail(`No note "${id}". Use list_notes.`);
    },
  );

  tool(
    "create_note",
    {
      title: "Create a note",
      description: "Create a note for this user. The body is Markdown; category is a free-form label.",
      inputSchema: createNoteBody.shape,
      annotations: WRITE,
    },
    async (body) => json(createNote(user.id, body)),
  );

  tool(
    "update_note",
    {
      title: "Update a note",
      description: "Change a note's title, category and/or body; fields left out stay as they are. The body is replaced, not appended to.",
      inputSchema: { id: z.string().min(1), ...saveNoteBody.shape },
      annotations: { ...WRITE, idempotentHint: true },
    },
    async ({ id, ...body }) => {
      const note = updateNote(user.id, id, body);
      return note ? json(note) : fail(`No note "${id}". Use list_notes.`);
    },
  );

  tool(
    "delete_note",
    { title: "Delete a note", description: "Delete one of this user's notes.", inputSchema: { id: z.string().min(1) }, annotations: DELETE },
    async ({ id }) => {
      if (!getNote(user.id, id)) return fail(`No note "${id}". Use list_notes.`);
      removeNote(user.id, id);
      return json({ deleted: id });
    },
  );

  tool(
    "share_note",
    {
      title: "Share a note by link (or stop)",
      description:
        "Share one of this user's notes by a public link: anyone with the link can read it (and its attachments) without signing in, always as it is now; search engines are asked not to index it. shared: false stops sharing (the link stops working; sharing again makes a new link). Only when the user asks for it.",
      inputSchema: { id: z.string().min(1), shared: z.boolean() },
      annotations: WRITE,
    },
    async ({ id, shared }) => {
      const n = setNoteShared(user.id, id, shared);
      if (!n) return fail(`No note "${id}". Use list_notes.`);
      return json({ id, shared: Boolean(n.shareToken), link: n.shareToken ? `${origin}/n/${n.shareToken}` : null });
    },
  );

  tool(
    "get_note_versions",
    {
      title: "A note's earlier versions",
      description:
        "Earlier versions of one of this user's notes (kept as it's edited, at most one per 10 minutes of editing), newest first: id, title, when, length. With version_id: that version's full text.",
      inputSchema: { id: z.string().min(1), version_id: z.number().int().optional() },
      annotations: READ,
    },
    async ({ id, version_id }) => {
      if (version_id !== undefined) {
        const v = noteVersion(user.id, id, version_id);
        return v ? json(v) : fail(`No version ${version_id} of note "${id}". Use get_note_versions without version_id.`);
      }
      const list = noteVersions(user.id, id);
      return list ? json(list) : fail(`No note "${id}". Use list_notes.`);
    },
  );

  tool(
    "restore_note_version",
    {
      title: "Restore an earlier version of a note",
      description: "Put one of this user's notes back to an earlier version (title and text; its files stay). The current version is kept as a version first, so this can be undone. Only when the user asks for it.",
      inputSchema: { id: z.string().min(1), version_id: z.number().int() },
      annotations: WRITE,
    },
    async ({ id, version_id }) => {
      const n = restoreNoteVersion(user.id, id, version_id);
      return n ? json(n) : fail(`No version ${version_id} of note "${id}". Use get_note_versions.`);
    },
  );

  // --- note attachments (private) --------------------------------------------
  // get_note / list_notes list each note's attachments (id, name, type, size).
  tool(
    "add_note_attachment",
    {
      title: "Attach text to a note",
      description:
        "Keep a text file with a note (a transcript, a word list, raw material the note is based on). The note's body stays as it is. To move text that is already in the note's body, use move_note_text_to_attachment instead of sending it again.",
      inputSchema: {
        note_id: z.string().min(1),
        name: z.string().min(1).max(200).describe('File name shown in the app, e.g. "Transcript 11.10.txt"'),
        content: z.string().min(1),
        type: z.enum(["text/plain", "text/markdown"]).default("text/plain"),
      },
      annotations: WRITE,
    },
    async ({ note_id, name, content, type }) => {
      try {
        return json(addAttachment(user.id, note_id, { name, type, data: Buffer.from(content, "utf8") }));
      } catch (err) {
        if (err instanceof AttachmentError) return fail(err.message === "note not found" ? `No note "${note_id}". Use list_notes.` : err.message);
        throw err;
      }
    },
  );

  tool(
    "move_note_text_to_attachment",
    {
      title: "Move part of a note into an attachment",
      description:
        "Cut lines start_line..end_line (1-based, inclusive; end_line defaults to the last line) out of a note's body and keep them as a text attachment of that note. Use get_note first and count lines in its body. Returns the attachment and the note's new body.",
      inputSchema: {
        note_id: z.string().min(1),
        start_line: z.number().int().min(1),
        end_line: z.number().int().min(1).optional(),
        name: z.string().min(1).max(200).describe('File name shown in the app, e.g. "Transcript.txt"'),
        type: z.enum(["text/plain", "text/markdown"]).default("text/plain"),
      },
      annotations: WRITE,
    },
    async ({ note_id, start_line, end_line, name, type }) => {
      const note = getNote(user.id, note_id);
      if (!note) return fail(`No note "${note_id}". Use list_notes.`);
      const lines = note.body.split("\n");
      const end = Math.min(end_line ?? lines.length, lines.length);
      if (start_line > end) return fail(`The note has ${lines.length} lines; start_line must be at most end_line.`);
      const moved = lines.slice(start_line - 1, end).join("\n").trim();
      if (!moved) return fail("Those lines are empty.");
      const attachment = addAttachment(user.id, note_id, { name, type, data: Buffer.from(moved + "\n", "utf8") });
      const body = [...lines.slice(0, start_line - 1), ...lines.slice(end)].join("\n").replace(/\n{3,}/g, "\n\n").trimEnd();
      const updated = updateNote(user.id, note_id, { body });
      return json({ attachment, note: updated });
    },
  );

  tool(
    "read_note_attachment",
    {
      title: "Read a note attachment",
      description: "The text of a text attachment (get_note lists a note's attachments). Long files come in parts: pass offset (in characters) to read on.",
      inputSchema: {
        id: z.string().min(1),
        offset: z.number().int().min(0).default(0),
        limit: z.number().int().min(1).max(100_000).default(40_000),
      },
      annotations: READ,
    },
    async ({ id, offset, limit }) => {
      const file = attachmentText(user.id, id);
      if (!file) return fail(`No text attachment "${id}". Use get_note to list a note's attachments.`);
      const text = file.text.slice(offset, offset + limit);
      const next = offset + text.length;
      return json({ ...file.attachment, offset, length: file.text.length, text, ...(next < file.text.length ? { next_offset: next } : {}) });
    },
  );

  tool(
    "delete_note_attachment",
    { title: "Delete a note attachment", description: "Delete one attachment of a note.", inputSchema: { id: z.string().min(1) }, annotations: DELETE },
    async ({ id }) => (removeAttachment(user.id, id) ? json({ deleted: id }) : fail(`No attachment "${id}".`)),
  );

  // --- progress (private, read-only) -----------------------------------------
  tool(
    "get_progress",
    {
      title: "Practice progress",
      description:
        "This user's practice stats: answers overall and today vs. the daily goal, per-set totals, and the latest run of each recently practised set. Useful for picking what to practise or generate next.",
      annotations: READ,
    },
    async () => json({ ...getProgressSummary(user.id), recentRuns: latestRunsPerSet(user.id, 20) }),
  );

  tool(
    "get_mistakes",
    {
      title: "Mistakes",
      description:
        "Exercise items this user got wrong, newest first: the item (prompt, accepted answers, explanation), their recent wrong answers, how often, and whether they've since got it right (resolved). By default only unresolved ones. Open answers nobody could grade aren't counted.",
      inputSchema: {
        set_id: z.string().min(1).optional().describe("Only this exercise set"),
        days: z.number().int().min(1).max(3650).optional().describe("Only mistakes from the last N days"),
        include_resolved: z.boolean().default(false).describe("Also items answered correctly since"),
        limit: z.number().int().min(1).max(200).default(50),
      },
      annotations: READ,
    },
    async ({ set_id, days, include_resolved, limit }) =>
      json(
        getMistakes(user.id, {
          setId: set_id,
          since: days ? Math.floor(Date.now() / 1000) - days * 86400 : undefined,
          includeResolved: include_resolved,
          limit,
        }),
      ),
  );

  tool(
    "get_activity",
    {
      title: "Activity timeline",
      description:
        "What this user did between two dates (default: the last 7 days; at most 92): per day answers, correct answers, words added and flashcards reviewed, plus events (finished exercise runs, words added, notes created or last edited, sheets last viewed). Dates are YYYY-MM-DD in the server's time zone.",
      inputSchema: {
        from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      },
      annotations: READ,
    },
    async ({ from, to }) => json(getActivity(user.id, { from, to })),
  );

  tool(
    "get_set_history",
    {
      title: "History of one exercise set",
      description:
        "Every finished run of one exercise set (score and per-item results, newest first), and per item: attempts, correct answers, the last result and the last answer given.",
      inputSchema: { set_id: z.string().min(1) },
      annotations: READ,
    },
    async ({ set_id }) => json(getSetHistory(user.id, set_id)),
  );

  return server;
}
