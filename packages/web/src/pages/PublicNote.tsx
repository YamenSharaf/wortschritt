import { useEffect } from "react";
import Markdown from "markdown-to-jsx";
import { useParams } from "react-router-dom";
import { APP_NAME, type NoteAttachment } from "@mdb/shared";
import { useAsync } from "@mdb/client/react";
import { AppTitle } from "../components/AppTitle";
import { DownloadIcon, FileIcon } from "../components/icons";
import { api } from "../lib/api";

/** As in the note editor, but no HTML from the text (a stranger's page could hold any). */
const mdOptions = {
  forceBlock: true,
  disableParsingRawHTML: true,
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

/**
 * A note shared by link (/n/:token): read-only, for anyone, no sign-in — the
 * note as it is now with its files. Nothing else of the app shows, and search
 * engines are asked not to list it.
 */
export function PublicNote() {
  const { token = "" } = useParams();
  const note = useAsync(() => api.publicNote(token), [token]);

  useEffect(() => {
    const robots = document.createElement("meta");
    robots.name = "robots";
    robots.content = "noindex, nofollow";
    document.head.appendChild(robots);
    return () => robots.remove();
  }, []);
  useEffect(() => {
    document.title = note.status === "ready" ? `${note.data.title} · ${APP_NAME}` : APP_NAME;
  }, [note]);

  return (
    <div className="min-h-screen">
      <header className="mx-auto flex max-w-3xl items-center px-4 pt-5 sm:px-5">
        <span className="text-base font-semibold tracking-tight text-ink-muted">
          <AppTitle />
        </span>
      </header>
      <main className="mx-auto max-w-3xl px-4 pb-16 pt-6 sm:px-5">
        {note.status === "loading" && <p className="text-ink-muted">Loading…</p>}
        {note.status === "error" && (
          <div className="rounded-card border border-line bg-surface p-6">
            <h1 className="text-xl font-semibold">This note isn't shared</h1>
            <p className="mt-2 text-ink-muted">The link may be mistyped, or the note is no longer shared.</p>
          </div>
        )}
        {note.status === "ready" && (
          <article>
            <h1 className="text-3xl font-bold tracking-[-0.02em]">{note.data.title}</h1>
            <p className="mt-1 text-sm text-ink-subtle">
              Updated {new Date(note.data.updatedAt * 1000).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" })}
            </p>
            {note.data.body.trim() && (
              <div className="md mt-6 font-note text-[17px] leading-relaxed">
                <Markdown options={mdOptions}>{note.data.body}</Markdown>
              </div>
            )}
            {note.data.attachments.length > 0 && <Files token={token} files={note.data.attachments} />}
          </article>
        )}
      </main>
    </div>
  );
}

/** The note's files: pictures shown, the rest to open or download. */
function Files({ token, files }: { token: string; files: NoteAttachment[] }) {
  const images = files.filter((f) => f.type.startsWith("image/"));
  const others = files.filter((f) => !f.type.startsWith("image/"));
  return (
    <section className="mt-10 space-y-4">
      <h2 className="text-sm font-semibold uppercase tracking-[0.08em] text-ink-subtle">Files</h2>
      {images.map((f) => (
        <figure key={f.id}>
          <img src={api.publicAttachmentUrl(token, f.id)} alt={f.name} loading="lazy" className="max-w-full rounded-card border border-line" />
          <figcaption className="mt-1 text-xs text-ink-subtle">{f.name}</figcaption>
        </figure>
      ))}
      {others.length > 0 && (
        <ul className="divide-y divide-[var(--border)] overflow-hidden rounded-card border border-line bg-surface">
          {others.map((f) => (
            <li key={f.id} className="flex items-center gap-3 px-4 py-3">
              <FileIcon className="h-5 w-5 shrink-0 text-ink-subtle" />
              <a href={api.publicAttachmentUrl(token, f.id)} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate font-medium hover:underline">
                {f.name}
              </a>
              <span className="text-xs text-ink-subtle">{size(f.size)}</span>
              <a href={api.publicAttachmentUrl(token, f.id, true)} aria-label={`Download ${f.name}`} className="text-ink-muted hover:text-ink">
                <DownloadIcon className="h-4 w-4" />
              </a>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const size = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
