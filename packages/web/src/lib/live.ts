import { useEffect, useMemo, useState } from "react";
import type { Extension } from "@codemirror/state";
import { keymap } from "@codemirror/view";
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";
import { yCollab, yUndoManagerKeymap } from "y-codemirror.next";

/** Someone in the note now, as their cursor shows them. */
export type Peer = { id: number; name: string; color: string; me: boolean };
export type LiveStatus = "connecting" | "live" | "offline" | "closed";

/** Cursor colours, picked by name so a person keeps theirs. */
const COLORS = ["#2b6cb0", "#c05621", "#2f855a", "#b83280", "#6b46c1", "#c53030", "#2c7a7b", "#975a16"];
const colorFor = (name: string) => COLORS[[...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % COLORS.length]!;

/** Where live editing's WebSockets are, on this page's server. */
const wsBase = (path: string) => `${window.location.protocol === "https:" ? "wss" : "ws"}://${window.location.host}${path}`;

/**
 * A note's text shared live with whoever else has it open: an editor
 * extension (CodeMirror, kept in step with the others, with their cursors and
 * an undo of your own changes only), the connection's state, and who's there.
 * `room`: "note/<id>" for the owner, "edit/<code>" for a guest. Null: off.
 */
export function useLiveText(
  room: string | null,
  name: string,
): { live: { extension: Extension; text: () => string } | null; status: LiveStatus; peers: Peer[]; synced: boolean } {
  const [status, setStatus] = useState<LiveStatus>("connecting");
  const [peers, setPeers] = useState<Peer[]>([]);
  const [synced, setSynced] = useState(false);

  const live = useMemo(() => {
    if (!room) return null;
    const doc = new Y.Doc();
    const slash = room.indexOf("/");
    const provider = new WebsocketProvider(wsBase(`/api/collab/${room.slice(0, slash)}`), room.slice(slash + 1), doc);
    const text = doc.getText("body");
    const undoManager = new Y.UndoManager(text);
    const extension: Extension = [yCollab(text, provider.awareness, { undoManager }), keymap.of(yUndoManagerKeymap)];
    // One handle per room, so an editor built on it isn't rebuilt on every render.
    return { doc, provider, handle: { extension, text: () => text.toString() } };
  }, [room]);

  useEffect(() => {
    if (!live) return;
    const { provider, doc } = live;
    const onStatus = ({ status: s }: { status: string }) => setStatus(s === "connected" ? "live" : s === "connecting" ? "connecting" : "offline");
    const onSync = (s: boolean) => setSynced(s);
    // The server closed for good (the edit link was withdrawn, the note is gone).
    const onClosed = () => setStatus("closed");
    const onPeers = () => {
      const me = provider.awareness.clientID;
      setPeers(
        [...provider.awareness.getStates().entries()]
          .filter(([, s]) => s.user)
          .map(([id, s]) => ({ id, name: String(s.user.name), color: String(s.user.color), me: id === me })),
      );
    };
    provider.on("status", onStatus);
    provider.on("sync", onSync);
    provider.on("closed", onClosed);
    provider.awareness.on("change", onPeers);
    onPeers();
    return () => {
      provider.awareness.off("change", onPeers);
      provider.off("status", onStatus);
      provider.off("sync", onSync);
      provider.off("closed", onClosed);
      provider.destroy();
      doc.destroy();
    };
  }, [live]);

  // Who I am, for the others' view of my cursor.
  useEffect(() => {
    if (!live) return;
    const color = colorFor(name);
    live.provider.awareness.setLocalStateField("user", { name, color, colorLight: `${color}33` });
  }, [live, name]);

  return { live: live?.handle ?? null, status: live ? status : "closed", peers, synced };
}

/** Who's here, and whether the connection holds: for an editor's toolbar. */
export function livePeersLabel(status: LiveStatus): string {
  return status === "live" ? "Live" : status === "connecting" ? "Connecting…" : status === "offline" ? "Reconnecting…" : "Not live";
}
