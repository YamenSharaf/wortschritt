import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { APP_NAME } from "@mdb/shared";
import { useAsync } from "@mdb/client/react";
import { AppTitle } from "../components/AppTitle";
import { LivePeers } from "../components/LivePeers";
import { MarkdownEditor } from "../components/MarkdownEditor";
import { api } from "../lib/api";
import { useLiveText } from "../lib/live";

const NAME_KEY = "mdb-guest-name";
const readName = () => {
  try {
    return localStorage.getItem(NAME_KEY) || "";
  } catch {
    return "";
  }
};

/**
 * A note opened by its edit link (/e/:token): anyone edits its text live with
 * the owner and whoever else is in, no sign-in. The title stays the owner's.
 * A name (kept in this browser) labels the cursor; "Guest" until given.
 */
export function PublicEdit() {
  const { token = "" } = useParams();
  const info = useAsync(() => api.editableNote(token), [token]);
  const [name, setName] = useState(readName);
  const live = useLiveText(info.status === "ready" ? `edit/${token}` : null, name.trim() || "Guest");

  useEffect(() => {
    const robots = document.createElement("meta");
    robots.name = "robots";
    robots.content = "noindex, nofollow";
    document.head.appendChild(robots);
    return () => robots.remove();
  }, []);
  useEffect(() => {
    document.title = info.status === "ready" ? `${info.data.title} · ${APP_NAME}` : APP_NAME;
  }, [info]);

  const gone = info.status === "error" || live.status === "closed";
  return (
    <div className="min-h-screen">
      <header className="mx-auto flex max-w-4xl items-center justify-between gap-3 px-4 pt-5 sm:px-5">
        <span className="text-base font-semibold tracking-tight text-ink-muted">
          <AppTitle />
        </span>
        {!gone && (
          <label className="flex items-center gap-2 text-sm text-ink-muted">
            Your name
            <input
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                try {
                  localStorage.setItem(NAME_KEY, e.target.value);
                } catch {
                  /* not kept */
                }
              }}
              placeholder="Guest"
              maxLength={40}
              className="input h-8 w-36 text-sm"
            />
          </label>
        )}
      </header>
      <main className="mx-auto max-w-4xl px-4 pb-16 pt-6 sm:px-5">
        {info.status === "loading" && <p className="text-ink-muted">Loading…</p>}
        {gone && (
          <div className="rounded-card border border-line bg-surface p-6">
            <h1 className="text-xl font-semibold">This note can't be edited by link</h1>
            <p className="mt-2 text-ink-muted">The link may be mistyped, or the owner has withdrawn it.</p>
          </div>
        )}
        {info.status === "ready" && !gone && (
          <>
            <h1 className="mb-4 text-3xl font-bold tracking-[-0.02em]">{info.data.title}</h1>
            {live.live && live.synced && (
              <MarkdownEditor
                value=""
                onChange={() => {}}
                fontSize={17}
                live={live.live}
                placeholder={live.synced ? "Write here. Markdown works, and the buttons above help." : "Connecting…"}
                toolbarEnd={<LivePeers status={live.status} peers={live.peers} />}
              />
            )}
            <p className="mt-2 text-xs text-ink-subtle">
              Changes are saved as you type. The owner can see earlier versions and withdraw this link at any time.
            </p>
          </>
        )}
      </main>
    </div>
  );
}
