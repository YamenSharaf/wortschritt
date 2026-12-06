import { useEffect, useRef, type ReactNode } from "react";
import { EditorSelection, EditorState, type Extension } from "@codemirror/state";
import { EditorView, keymap, placeholder as placeholderExt } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentLess, indentMore } from "@codemirror/commands";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { tags as t } from "@lezer/highlight";

/**
 * Writing Markdown with help: the text stays Markdown, but headings, bold,
 * italics, lists, quotes, code and links look like what they are (their
 * marks shown faintly), Enter continues a list, a toolbar and shortcuts put
 * the marks in, and Tab moves between a table's cells.
 *
 * Without `live` the text is `value` and changes go to `onChange`. With
 * `live` (an extension that keeps the text in step with others, e.g. a
 * shared document, and that document's text now) the shared text is the
 * text: the editor starts from it, `value` is ignored, and `onChange` still
 * hears every change (for the preview).
 */
export function MarkdownEditor({
  value,
  onChange,
  fontSize,
  placeholder,
  live,
  toolbarEnd,
}: {
  value: string;
  onChange: (text: string) => void;
  fontSize: number;
  placeholder?: string;
  live?: { extension: Extension; text: () => string };
  /** Shown at the end of the toolbar (e.g. who else is here). */
  toolbarEnd?: ReactNode;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const changed = useRef(onChange);
  changed.current = onChange;

  // One editor for the component's life (a new `live` makes a new one).
  useEffect(() => {
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        // Live: exactly the shared text as it is now (the binding only carries changes from here on).
        doc: live ? live.text() : value,
        extensions: [
          live ? live.extension : history(),
          markdown({ base: markdownLanguage, completeHTMLTags: false }),
          syntaxHighlighting(highlight),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({ spellcheck: "true", autocapitalize: "sentences", "aria-label": "Note text", lang: "de" }),
          theme,
          placeholderExt(placeholder ?? ""),
          keymap.of([
            { key: "Mod-b", run: (ed) => wrap(ed, "**") },
            { key: "Mod-i", run: (ed) => wrap(ed, "*") },
            { key: "Mod-k", run: link },
            { key: "Tab", run: (ed) => tableCell(ed, 1) || indentMore(ed) },
            { key: "Shift-Tab", run: (ed) => tableCell(ed, -1) || indentLess(ed) },
            ...(live ? [] : historyKeymap),
            ...defaultKeymap,
          ]),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) changed.current(u.state.doc.toString());
          }),
        ],
      }),
    });
    view.current = v;
    return () => {
      v.destroy();
      view.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live]);

  // A change from outside (clean-up, a restored version): replace the text.
  useEffect(() => {
    const v = view.current;
    if (!v || live || v.state.doc.toString() === value) return;
    v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: value } });
  }, [value, live]);

  const run = (cmd: (v: EditorView) => boolean) => () => {
    const v = view.current;
    if (v) {
      cmd(v);
      v.focus();
    }
  };

  return (
    <div className="overflow-hidden rounded-card border border-line bg-surface focus-within:border-focus">
      <div className="flex flex-wrap items-center gap-0.5 border-b border-line px-2 py-1" role="toolbar" aria-label="Formatting">
        <Tool label="Bold (Ctrl/⌘ B)" onClick={run((v) => wrap(v, "**"))}>
          <b>B</b>
        </Tool>
        <Tool label="Italic (Ctrl/⌘ I)" onClick={run((v) => wrap(v, "*"))}>
          <i className="font-serif">I</i>
        </Tool>
        <Tool label="Strikethrough" onClick={run((v) => wrap(v, "~~"))}>
          <s>S</s>
        </Tool>
        <Sep />
        <Tool label="Heading" onClick={run((v) => linePrefix(v, "## "))}>
          H
        </Tool>
        <Tool label="Bulleted list" onClick={run((v) => linePrefix(v, "- "))}>
          •
        </Tool>
        <Tool label="Numbered list" onClick={run((v) => linePrefix(v, "1. "))}>
          1.
        </Tool>
        <Tool label="Quote" onClick={run((v) => linePrefix(v, "> "))}>
          ❝
        </Tool>
        <Sep />
        <Tool label="Code" onClick={run((v) => wrap(v, "`"))}>
          <code className="text-[12px]">{"</>"}</code>
        </Tool>
        <Tool label="Link (Ctrl/⌘ K)" onClick={run(link)}>
          🔗
        </Tool>
        <Tool label="Table (Tab moves between cells)" onClick={run(table)}>
          ▦
        </Tool>
        {toolbarEnd && <div className="ml-auto flex items-center">{toolbarEnd}</div>}
      </div>
      <div ref={host} className="font-note" style={{ fontSize }} />
    </div>
  );
}

function Tool({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      // Keep the editor's selection: don't take the focus on mousedown.
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className="grid h-8 min-w-8 place-items-center rounded-control px-1.5 text-sm text-ink-muted transition-colors hover:bg-surface-sunken hover:text-ink"
    >
      {children}
    </button>
  );
}

const Sep = () => <span className="mx-1 h-5 w-px bg-[var(--border)]" aria-hidden />;

// --- commands -----------------------------------------------------------------

/** Put `mark` around each selection (or take it away if it's there); with nothing selected, the cursor lands between. */
function wrap(view: EditorView, mark: string): boolean {
  const { state } = view;
  view.dispatch(
    state.changeByRange((range) => {
      const before = state.sliceDoc(range.from - mark.length, range.from);
      const after = state.sliceDoc(range.to, range.to + mark.length);
      if (!range.empty && before === mark && after === mark) {
        return {
          changes: [
            { from: range.from - mark.length, to: range.from },
            { from: range.to, to: range.to + mark.length },
          ],
          range: EditorSelection.range(range.from - mark.length, range.to - mark.length),
        };
      }
      return {
        changes: [
          { from: range.from, insert: mark },
          { from: range.to, insert: mark },
        ],
        range: EditorSelection.range(range.from + mark.length, range.to + mark.length),
      };
    }),
  );
  return true;
}

/** Start each selected line with `prefix` (or take it away if every line has it). */
function linePrefix(view: EditorView, prefix: string): boolean {
  const { state } = view;
  const lines = new Set<number>();
  for (const r of state.selection.ranges) {
    for (let n = state.doc.lineAt(r.from).number; n <= state.doc.lineAt(r.to).number; n++) lines.add(n);
  }
  const all = [...lines].map((n) => state.doc.line(n));
  const has = all.every((l) => l.text.startsWith(prefix));
  view.dispatch({
    changes: all.map((l) =>
      has
        ? { from: l.from, to: l.from + prefix.length }
        : // Replace another heading/list/quote mark rather than stacking them.
          { from: l.from, to: l.from + (/^(#{1,6} |[-*+] |\d+\. |> )/.exec(l.text)?.[0].length ?? 0), insert: prefix },
    ),
  });
  return true;
}

/** Make the selection a link (the address selected for typing over). */
function link(view: EditorView): boolean {
  const { state } = view;
  view.dispatch(
    state.changeByRange((range) => {
      const text = state.sliceDoc(range.from, range.to) || "text";
      const insert = `[${text}](https://)`;
      const urlFrom = range.from + text.length + 3;
      return { changes: { from: range.from, to: range.to, insert }, range: EditorSelection.range(urlFrom, urlFrom + 8) };
    }),
  );
  return true;
}

/** A small table on its own lines, the first cell selected. */
function table(view: EditorView): boolean {
  const { state } = view;
  const line = state.doc.lineAt(state.selection.main.head);
  // A table needs an empty line between it and the text before it.
  const above = line.number > 1 ? state.doc.line(line.number - 1).text.trim() : "";
  const lead = line.length ? "\n\n" : above ? "\n" : "";
  const insert = `${lead}| Column | Column |\n| --- | --- |\n|  |  |\n`;
  const at = line.length ? line.to : line.from;
  const first = at + lead.length + 2;
  view.dispatch({ changes: { from: at, insert }, selection: EditorSelection.range(first, first + 6) });
  return true;
}

/**
 * In a table row, Tab goes to the next cell (Shift-Tab the one before),
 * skipping the |---| line; past the last cell a new row is added.
 */
function tableCell(view: EditorView, dir: 1 | -1): boolean {
  const { state } = view;
  const head = state.selection.main.head;
  const line = state.doc.lineAt(head);
  if (!line.text.trimStart().startsWith("|")) return false;
  // The |---|---| line under the header (dashes needed: an empty row isn't one).
  const isRule = (text: string) => /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(text);
  // Cell starts (just after each "|" that has a cell after it) across the table's rows.
  const cells: number[] = [];
  let first = line.number;
  while (first > 1 && state.doc.line(first - 1).text.trimStart().startsWith("|")) first--;
  let last = line.number;
  while (last < state.doc.lines && state.doc.line(last + 1).text.trimStart().startsWith("|")) last++;
  for (let n = first; n <= last; n++) {
    const l = state.doc.line(n);
    if (isRule(l.text)) continue;
    const pipes = [...l.text.matchAll(/\|/g)].map((m) => l.from + m.index!);
    for (let i = 0; i < pipes.length - 1; i++) cells.push(pipes[i]! + 1);
  }
  const current = cells.filter((c) => c <= head).length - 1;
  const next = current + dir;
  if (next < 0) return true;
  if (next >= cells.length) {
    // A new row like the last one.
    const lastLine = state.doc.line(last);
    const count = Math.max(1, (lastLine.text.match(/\|/g)?.length ?? 2) - 1);
    const row = `\n|${"  |".repeat(count)}`;
    view.dispatch({ changes: { from: lastLine.to, insert: row }, selection: EditorSelection.cursor(lastLine.to + 3) });
    return true;
  }
  // Select the cell's text (without the padding), to type over.
  const from = cells[next]!;
  const rest = state.doc.lineAt(from);
  const end = rest.text.indexOf("|", from - rest.from);
  const raw = state.sliceDoc(from, end < 0 ? rest.to : rest.from + end);
  const lead = raw.length - raw.trimStart().length;
  const text = raw.trim();
  view.dispatch({ selection: text ? EditorSelection.range(from + lead, from + lead + text.length) : EditorSelection.cursor(from + Math.min(1, raw.length)) });
  return true;
}

// --- look ---------------------------------------------------------------------

/** What the Markdown means, shown: sizes for headings, weight, slant; the marks themselves faint. */
const highlight = HighlightStyle.define([
  { tag: t.heading1, fontSize: "1.5em", fontWeight: "700" },
  { tag: t.heading2, fontSize: "1.3em", fontWeight: "700" },
  { tag: t.heading3, fontSize: "1.15em", fontWeight: "650" },
  { tag: [t.heading4, t.heading5, t.heading6], fontWeight: "650" },
  { tag: t.strong, fontWeight: "700" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strikethrough, textDecoration: "line-through" },
  { tag: t.link, color: "var(--brand-ink)", textDecoration: "underline" },
  { tag: t.url, color: "var(--ink-subtle)" },
  { tag: t.monospace, fontFamily: "var(--font-mono, ui-monospace, monospace)", fontSize: "0.92em", backgroundColor: "var(--surface-sunken)", borderRadius: "4px" },
  { tag: t.quote, color: "var(--ink-muted)", fontStyle: "italic" },
  { tag: [t.processingInstruction, t.contentSeparator], color: "var(--ink-subtle)", opacity: "0.7" },
  { tag: t.list, color: "var(--ink)" },
]);

const theme = EditorView.theme({
  "&": { minHeight: "60vh", backgroundColor: "transparent", color: "var(--ink)" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "inherit", lineHeight: "1.65" },
  ".cm-content": { padding: "16px", caretColor: "var(--brand)" },
  ".cm-line": { padding: "0" },
  ".cm-placeholder": { color: "var(--ink-subtle)", whiteSpace: "pre-wrap" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": { backgroundColor: "var(--brand-soft)" },
  ".cm-cursor": { borderLeftColor: "var(--brand)" },
});
