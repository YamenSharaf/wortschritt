import { useEffect, useState } from "react";
import Markdown from "markdown-to-jsx";
import type { NoteVersion } from "@mdb/shared";
import { timeAgo } from "@mdb/client";
import { useAsync } from "@mdb/client/react";
import { api } from "../lib/api";
import { CrossIcon, RetryIcon } from "./icons";
import { btn } from "./ui";

const mdOptions = { forceBlock: true, disableParsingRawHTML: true };

/**
 * A note's earlier versions (kept as it's edited, at most one per 10 minutes
 * of editing): pick one to read it, and restore it. Restoring keeps the
 * current text as a version too, so it can be undone the same way.
 */
export function NoteHistory({ noteId, onRestore, onClose }: { noteId: string; onRestore: (version: number) => Promise<boolean>; onClose: () => void }) {
  const [reload, setReload] = useState(0);
  const list = useAsync(() => api.noteVersions(noteId), [noteId, reload]);
  const [picked, setPicked] = useState<NoteVersion | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const when = (t: number) => new Date(t * 1000).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

  return (
    <>
      <div className="ws-scrim fixed inset-0 z-40" onClick={onClose} aria-hidden />
      <div role="dialog" aria-label="Earlier versions" className="ws-sheet fixed inset-x-3 bottom-3 top-16 z-50 flex flex-col overflow-hidden md:inset-x-auto md:right-4 md:top-4 md:bottom-4 md:w-[min(720px,calc(100vw-2rem))]">
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <h2 className="font-semibold">Earlier versions</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="text-ink-muted hover:text-ink">
            <CrossIcon className="h-5 w-5" />
          </button>
        </div>
        <div className="grid min-h-0 flex-1 md:grid-cols-[220px_1fr]">
          <ul className="min-h-0 overflow-y-auto border-b border-line md:border-b-0 md:border-r">
            {list.status === "loading" && <li className="px-4 py-3 text-sm text-ink-muted">Loading…</li>}
            {list.status === "error" && <li className="px-4 py-3 text-sm text-danger">Couldn't load them.</li>}
            {list.status === "ready" && list.data.length === 0 && (
              <li className="px-4 py-3 text-sm text-ink-muted">None yet. Versions are kept as you edit: at most one every 10 minutes.</li>
            )}
            {list.status === "ready" &&
              list.data.map((v) => (
                <li key={v.id}>
                  <button
                    type="button"
                    onClick={() => void api.noteVersion(noteId, v.id).then(setPicked)}
                    className={`w-full px-4 py-2.5 text-left text-sm transition-colors hover:bg-surface-sunken ${picked?.id === v.id ? "bg-surface-sunken" : ""}`}
                  >
                    <span className="block font-medium">{when(v.savedAt)}</span>
                    <span className="block truncate text-xs text-ink-subtle">
                      {timeAgo(v.savedAt)} · {v.chars} characters
                    </span>
                  </button>
                </li>
              ))}
          </ul>
          <div className="min-h-0 overflow-y-auto p-4">
            {picked ? (
              <>
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm text-ink-muted">
                    <span className="font-medium text-ink">{picked.title || "Untitled"}</span> · {when(picked.savedAt)}
                  </p>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      const ok = await onRestore(picked.id);
                      setBusy(false);
                      if (ok) {
                        setPicked(null);
                        setReload((n) => n + 1);
                        onClose();
                      }
                    }}
                    className={`${btn.secondary} ${btn.sm}`}
                  >
                    <RetryIcon className="h-4 w-4" />
                    {busy ? "Restoring…" : "Restore this version"}
                  </button>
                </div>
                {picked.body.trim() ? (
                  <div className="md font-note leading-relaxed">
                    <Markdown options={mdOptions}>{picked.body}</Markdown>
                  </div>
                ) : (
                  <p className="italic text-ink-subtle">Empty.</p>
                )}
              </>
            ) : (
              <p className="text-sm text-ink-muted">Pick a version to read it. Restoring one keeps the current text as a version too, so you can go back.</p>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
