import Markdown from "markdown-to-jsx";
import { Link, useNavigate, useParams } from "react-router-dom";
import { NOTE_FONT_SIZE, preferences } from "@mdb/client";
import { useAuth, useNoteEditor, usePreference, type NoteSaveState } from "@mdb/client/react";
import { NoteAttachments } from "../components/NoteAttachments";
import { NoteHistory } from "../components/NoteHistory";
import { MarkdownEditor } from "../components/MarkdownEditor";
import { LivePeers } from "../components/LivePeers";
import { useLiveText } from "../lib/live";
import { TapToTranslate } from "../components/TapToTranslate";
import { CheckIcon, ChevronLeftIcon, ClockIcon, CopyIcon, LinkIcon, SheetsIcon, SparklesIcon } from "../components/icons";
import { api } from "../lib/api";
import { useState } from "react";
import { btn } from "../components/ui";

const mdOptions = {
  forceBlock: true,
  overrides: {
    table: {
      component: ({ children, ...props }: { children?: React.ReactNode }) => (
        <div className="overflow-x-auto">
          <table {...props}>{children}</table>
        </div>
      ),
    },
  },
};

const { min: MIN_FONT, max: MAX_FONT } = NOTE_FONT_SIZE;

export function NoteEditor() {
  const { id } = useParams();
  const note = useNoteEditor(id!, { liveWhenEditable: true });
  const [history, setHistory] = useState(false);
  // With an edit link, the text is edited live (with anyone who has the link).
  const { user } = useAuth();
  const live = useLiveText(note.live ? `note/${id}` : null, user?.username ?? "You");
  const { title, category, body, mode, saveState, categories, aiBusy, savingSheet, undoBody } = note;
  const aiError = note.error;
  const navigate = useNavigate();
  // Reading size for the note body, remembered per device.
  const [fontSize, setFontSize] = usePreference(preferences.noteFontSize);

  function changeFont(delta: number) {
    setFontSize((s) => Math.min(MAX_FONT, Math.max(MIN_FONT, s + delta)));
  }

  async function saveAsCheatsheet() {
    const sheetId = await note.saveAsCheatsheet();
    if (sheetId) navigate(`/cheatsheets/${sheetId}`);
  }

  async function del() {
    if (!confirm("Delete this note? This can't be undone.")) return;
    await note.remove();
    navigate("/notes");
  }

  if (note.status === "loading") {
    return <p className="text-ink-muted">Loading…</p>;
  }
  if (note.status === "error" || note.status === "missing") {
    return (
      <div>
        <Link to="/notes" className="inline-flex items-center gap-1 text-sm font-medium text-ink-muted hover:text-ink">
          <ChevronLeftIcon className="h-4 w-4" />
          Notes
        </Link>
        <p className="mt-4 text-danger">Note not found.</p>
      </div>
    );
  }

  return (
    <div>
      {history && <NoteHistory noteId={id!} onRestore={note.restore} onClose={() => setHistory(false)} />}
      <div className="flex items-center justify-between gap-3">
        <Link to="/notes" className="inline-flex items-center gap-1 text-sm font-medium text-ink-muted hover:text-ink">
          <ChevronLeftIcon className="h-4 w-4" />
          Notes
        </Link>
        <div className="flex items-center gap-3">
          <SaveIndicator state={saveState} />
          <button type="button" onClick={() => setHistory(true)} className="inline-flex items-center gap-1.5 rounded-control px-2 py-1 text-sm font-medium text-ink-muted hover:text-ink">
            <ClockIcon className="h-4 w-4" />
            History
          </button>
          <ShareButton note={note} />
        </div>
      </div>

      <input
        value={title}
        onChange={(e) => note.setTitle(e.target.value)}
        placeholder="Title"
        className="mt-3 w-full border-0 bg-transparent p-0 text-2xl font-bold outline-none placeholder:text-ink-subtle "
      />

      <div className="mt-2 flex flex-wrap items-center gap-2">
        <input
          value={category}
          onChange={(e) => note.setCategory(e.target.value)}
          placeholder="Category (optional)"
          list="note-categories"
          className="rounded-control border border-line-control bg-transparent px-3 py-1 text-sm outline-none focus:border-focus "
        />
        <datalist id="note-categories">
          {categories.map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <div className="inline-flex gap-1 rounded-card border border-line p-1 ">
          <TabBtn active={mode === "write"} onClick={() => note.setMode("write")}>
            Write
          </TabBtn>
          <TabBtn active={mode === "preview"} onClick={() => note.setMode("preview")}>
            Preview
          </TabBtn>
        </div>
        <div className="inline-flex items-center gap-0.5 rounded-card border border-line p-1 ">
          <FontBtn
            label="Smaller text"
            disabled={fontSize <= MIN_FONT}
            onClick={() => changeFont(-1)}
          >
            <span className="text-xs">A</span>
            <span aria-hidden>−</span>
          </FontBtn>
          <FontBtn
            label="Larger text"
            disabled={fontSize >= MAX_FONT}
            onClick={() => changeFont(1)}
          >
            <span className="text-base leading-none">A</span>
            <span aria-hidden>+</span>
          </FontBtn>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {undoBody !== null && !note.live && (
            <button
              type="button"
              onClick={note.undoCleanUp}
              className="rounded-control border border-line-control px-3 py-1.5 text-sm hover:border-line-strong "
            >
              ↶ Undo cleanup
            </button>
          )}
          <button
            type="button"
            onClick={() => void note.cleanUp()}
            disabled={aiBusy || !body.trim() || note.live}
            title={note.live ? "Not while the note is edited live" : undefined}
            className={`${btn.secondary} ${btn.sm}`}
          >
            {!aiBusy && <SparklesIcon className="h-4 w-4" />}
            {aiBusy ? "Cleaning…" : "Clean up"}
          </button>
          <button
            type="button"
            onClick={saveAsCheatsheet}
            disabled={savingSheet || !body.trim()}
            className={`${btn.secondary} ${btn.sm}`}
          >
            {!savingSheet && <SheetsIcon className="h-4 w-4" />}
            {savingSheet ? "Saving…" : "Save as cheat sheet"}
          </button>
        </div>
      </div>

      {aiError && (
        <p className="mt-2 rounded-control border border-transparent bg-danger-soft px-3 py-1.5 text-xs text-danger ">
          {aiError}
        </p>
      )}

      <div className="mt-3">
        {mode === "write" ? (
          <MarkdownEditor
            value={body}
            onChange={note.setBody}
            fontSize={fontSize}
            live={note.live ? (live.live ?? undefined) : undefined}
            toolbarEnd={note.live ? <LivePeers status={live.status} peers={live.peers} /> : undefined}
            placeholder={"Write your notes here. Markdown works, and the buttons above help:\n\n# Heading\n- point one\n- **bold** and `code`"}
          />
        ) : (
          <div
            style={{ fontSize }}
            className="min-h-[60vh] rounded-card border border-line p-4 "
          >
            {body.trim() ? (
              <TapToTranslate className="md font-note leading-relaxed">
                <Markdown options={mdOptions}>{body}</Markdown>
              </TapToTranslate>
            ) : (
              <p className="italic text-ink-subtle">Nothing to preview yet.</p>
            )}
          </div>
        )}
      </div>

      <NoteAttachments
        attachments={note.attachments}
        attaching={note.attaching}
        onAttach={(files) => void note.attach(files.map((f) => ({ name: f.name, type: f.type, size: f.size, body: f })))}
        onRemove={(attachmentId) => void note.removeAttachment(attachmentId)}
      />

      <div className="mt-4">
        <button
          type="button"
          onClick={del}
          className="rounded-control border border-line-control px-3 py-1.5 text-sm font-medium text-danger hover:border-danger "
        >
          Delete note
        </button>
      </div>
    </div>
  );
}

function TabBtn({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-control px-3 py-1.5 text-sm font-medium ${
        active
          ? "bg-surface-raised text-ink shadow-card"
          : "text-ink-muted hover:text-ink"
      }`}
    >
      {children}
    </button>
  );
}

function FontBtn({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="flex h-7 items-center gap-0.5 rounded-control px-2 text-ink-muted hover:bg-surface-sunken disabled:opacity-40 "
    >
      {children}
    </button>
  );
}

function SaveIndicator({ state }: { state: NoteSaveState }) {
  const map: Record<NoteSaveState, { text: string; cls: string }> = {
    idle: { text: "", cls: "" },
    saving: { text: "Saving…", cls: "text-ink-subtle" },
    saved: { text: "Saved", cls: "text-success" },
    error: { text: "Save failed", cls: "text-danger" },
  };
  const { text, cls } = map[state];
  if (!text) return null;
  return <span className={`text-xs ${cls}`}>{text}</span>;
}

/**
 * Share by link: anyone with it can read the note (and its files) as it is
 * now, without signing in. Shared, it shows the link to copy and "Stop
 * sharing" (the link stops working; sharing again makes a new one).
 */
function ShareButton({ note }: { note: ReturnType<typeof useNoteEditor> }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const link = note.shareToken ? new URL(api.noteShareUrl(note.shareToken), window.location.origin).href : null;
  const copy = async (url: string) => {
    await navigator.clipboard?.writeText(url).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className={`inline-flex items-center gap-1.5 rounded-control px-2 py-1 text-sm font-medium ${note.shareToken || note.editToken ? "text-brand-ink" : "text-ink-muted hover:text-ink"}`}
      >
        <LinkIcon className="h-4 w-4" />
        {note.shareToken || note.editToken ? "Shared" : "Share"}
      </button>
      {open && (
        <div className="ws-sheet absolute right-0 top-full z-20 mt-2 w-80 space-y-3 p-4 text-sm">
          {link ? (
            <>
              <p className="text-ink-muted">Anyone with this link can read the note and its files, always as it is now. Search engines are asked not to list it.</p>
              <div className="flex gap-2">
                <input readOnly value={link} onFocus={(e) => e.target.select()} className="input min-w-0 flex-1 text-xs" aria-label="Link to the note" />
                <button type="button" onClick={() => void copy(link)} className={`${btn.secondary} ${btn.sm}`} aria-label="Copy the link">
                  {copied ? <CheckIcon className="h-4 w-4" /> : <CopyIcon className="h-4 w-4" />}
                </button>
              </div>
              <button type="button" disabled={note.sharing} onClick={() => void note.setShared(false)} className="text-sm font-medium text-danger hover:underline">
                Stop sharing
              </button>
            </>
          ) : (
            <>
              <p className="text-ink-muted">Make a link anyone can open to read this note and its files, without signing in. You can stop sharing at any time.</p>
              <button
                type="button"
                disabled={note.sharing}
                onClick={async () => {
                  const token = await note.setShared(true);
                  if (token) void copy(new URL(api.noteShareUrl(token), window.location.origin).href);
                }}
                className={`${btn.primary} ${btn.sm}`}
              >
                <LinkIcon className="h-4 w-4" />
                {note.sharing ? "Sharing…" : "Share and copy link"}
              </button>
            </>
          )}
          <EditLink note={note} copy={copy} copied={copied} />
        </div>
      )}
    </div>
  );
}

/** Editing together: an edit link of its own, for anyone to edit the text live with you (until withdrawn). */
function EditLink({ note, copy, copied }: { note: ReturnType<typeof useNoteEditor>; copy: (url: string) => Promise<void>; copied: boolean }) {
  const link = note.editToken ? new URL(api.noteEditUrl(note.editToken), window.location.origin).href : null;
  return (
    <div className="space-y-2 border-t border-line pt-3">
      <p className="font-medium">Edit together</p>
      {link ? (
        <>
          <p className="text-ink-muted">Anyone with this link can edit the text with you, live. Earlier versions stay in History.</p>
          <div className="flex gap-2">
            <input readOnly value={link} onFocus={(e) => e.target.select()} className="input min-w-0 flex-1 text-xs" aria-label="Edit link" />
            <button type="button" onClick={() => void copy(link)} className={`${btn.secondary} ${btn.sm}`} aria-label="Copy the edit link">
              {copied ? <CheckIcon className="h-4 w-4" /> : <CopyIcon className="h-4 w-4" />}
            </button>
          </div>
          <button type="button" disabled={note.sharing} onClick={() => void note.setEditable(false)} className="text-sm font-medium text-danger hover:underline">
            Withdraw the edit link
          </button>
        </>
      ) : (
        <>
          <p className="text-ink-muted">A separate link that lets someone edit the text with you, live, without signing in.</p>
          <button
            type="button"
            disabled={note.sharing}
            onClick={async () => {
              const token = await note.setEditable(true);
              if (token) void copy(new URL(api.noteEditUrl(token), window.location.origin).href);
            }}
            className={`${btn.secondary} ${btn.sm}`}
          >
            Make an edit link and copy it
          </button>
        </>
      )}
    </div>
  );
}
