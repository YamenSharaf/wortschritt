import type { FastifyBaseLogger } from "fastify";
import * as Y from "yjs";
import * as syncProtocol from "y-protocols/sync";
import * as awarenessProtocol from "y-protocols/awareness";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import { liveState, onNoteBody, onNoteEditOff, saveLive } from "./notes";

/*
 * Editing a note together, live: one shared document (Yjs) per open note,
 * spoken over WebSocket in y-websocket's protocol (sync + awareness, i.e.
 * who's here and where their cursors are). The text is still plain Markdown:
 * the document holds it as one Y.Text ("body"), saved to the note shortly
 * after each change (versions as for any edit), with the document's state
 * kept beside it so editors reconnecting after a restart carry on instead of
 * adding their text twice. A change made elsewhere (the app, a restore, an
 * agent) is put into the document as the smallest edit, so editors see it.
 */

/** What's needed of a WebSocket (the `ws` socket @fastify/websocket hands over). */
export type Socket = {
  readonly readyState: number;
  readonly OPEN: number;
  send(data: Uint8Array, cb?: (err?: Error) => void): void;
  close(code?: number, reason?: string): void;
  on(event: "message", fn: (data: Buffer) => void): unknown;
  on(event: "close" | "error", fn: () => void): unknown;
};

const MESSAGE_SYNC = 0;
const MESSAGE_AWARENESS = 1;
/** Saved this long after the last change. */
const SAVE_AFTER_MS = 1000;
/** Origin of changes the server makes itself (from the stored note). */
const FROM_NOTE = Symbol("note");

type Conn = { socket: Socket; guest: boolean; clients: Set<number> };
type Room = {
  userId: number;
  noteId: string;
  doc: Y.Doc;
  text: Y.Text;
  awareness: awarenessProtocol.Awareness;
  conns: Set<Conn>;
  saveTimer: NodeJS.Timeout | null;
};

const rooms = new Map<string, Room>();
let log: FastifyBaseLogger | undefined;

/** Put `next` into the shared text as the smallest change (the same start and end kept). */
export function applyDiff(text: Y.Text, next: string, origin: unknown): void {
  const prev = text.toString();
  if (prev === next) return;
  let start = 0;
  while (start < prev.length && start < next.length && prev[start] === next[start]) start++;
  let end = 0;
  while (end < prev.length - start && end < next.length - start && prev[prev.length - 1 - end] === next[next.length - 1 - end]) end++;
  text.doc!.transact(() => {
    const removed = prev.length - start - end;
    if (removed > 0) text.delete(start, removed);
    const inserted = next.slice(start, next.length - end);
    if (inserted) text.insert(start, inserted);
  }, origin);
}

function room(userId: number, noteId: string): Room | null {
  const found = rooms.get(noteId);
  if (found) return found.userId === userId ? found : null;
  const state = liveState(userId, noteId);
  if (!state) return null;
  const doc = new Y.Doc();
  const text = doc.getText("body");
  if (state.ydoc) Y.applyUpdate(doc, new Uint8Array(state.ydoc), FROM_NOTE);
  // Changed elsewhere since it was last edited live (or never was): bring it up to date.
  applyDiff(text, state.body, FROM_NOTE);
  const awareness = new awarenessProtocol.Awareness(doc);
  awareness.setLocalState(null);
  const r: Room = { userId, noteId, doc, text, awareness, conns: new Set(), saveTimer: null };

  doc.on("update", (update: Uint8Array, origin: unknown) => {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_SYNC);
    syncProtocol.writeUpdate(encoder, update);
    const message = encoding.toUint8Array(encoder);
    for (const c of r.conns) if (c !== origin) send(c, message);
    scheduleSave(r);
  });
  awareness.on("update", ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
    const changed = [...added, ...updated, ...removed];
    const conn = origin as Conn | null;
    if (conn && r.conns.has(conn)) {
      for (const id of added) conn.clients.add(id);
      for (const id of removed) conn.clients.delete(id);
    }
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
    encoding.writeVarUint8Array(encoder, awarenessProtocol.encodeAwarenessUpdate(awareness, changed));
    const message = encoding.toUint8Array(encoder);
    for (const c of r.conns) send(c, message);
  });
  rooms.set(noteId, r);
  return r;
}

function send(conn: Conn, message: Uint8Array): void {
  if (conn.socket.readyState === conn.socket.OPEN) conn.socket.send(message, (err?: Error) => err && conn.socket.close());
}

function scheduleSave(r: Room): void {
  if (r.saveTimer) clearTimeout(r.saveTimer);
  r.saveTimer = setTimeout(() => save(r), SAVE_AFTER_MS);
  r.saveTimer.unref?.();
}

function save(r: Room): void {
  if (r.saveTimer) clearTimeout(r.saveTimer);
  r.saveTimer = null;
  try {
    saveLive(r.userId, r.noteId, r.text.toString(), Y.encodeStateAsUpdate(r.doc));
  } catch (err) {
    log?.warn({ err, noteId: r.noteId }, "live note couldn't be saved");
  }
}

function leave(r: Room, conn: Conn): void {
  if (!r.conns.delete(conn)) return;
  awarenessProtocol.removeAwarenessStates(r.awareness, [...conn.clients], null);
  if (r.conns.size === 0) {
    save(r);
    r.doc.destroy();
    rooms.delete(r.noteId);
  }
}

/**
 * Join a note's live document: its owner (`guest` false) or someone with its
 * edit link. Returns false when the note doesn't exist (the socket is closed).
 */
export function joinNote(socket: Socket, userId: number, noteId: string, guest: boolean): boolean {
  const r = room(userId, noteId);
  if (!r) {
    socket.close(4404, "no such note");
    return false;
  }
  const conn: Conn = { socket, guest, clients: new Set() };
  r.conns.add(conn);

  socket.on("message", (data: Buffer) => {
    try {
      const decoder = decoding.createDecoder(new Uint8Array(data));
      const encoder = encoding.createEncoder();
      const type = decoding.readVarUint(decoder);
      if (type === MESSAGE_SYNC) {
        encoding.writeVarUint(encoder, MESSAGE_SYNC);
        syncProtocol.readSyncMessage(decoder, encoder, r.doc, conn);
        if (encoding.length(encoder) > 1) send(conn, encoding.toUint8Array(encoder));
      } else if (type === MESSAGE_AWARENESS) {
        awarenessProtocol.applyAwarenessUpdate(r.awareness, decoding.readVarUint8Array(decoder), conn);
      }
    } catch (err) {
      log?.warn({ err, noteId }, "bad live-editing message");
      socket.close(1003, "bad message");
    }
  });
  socket.on("close", () => leave(r, conn));
  socket.on("error", () => leave(r, conn));

  // Start: what the server has (step 1), and who's here.
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_SYNC);
  syncProtocol.writeSyncStep1(encoder, r.doc);
  send(conn, encoding.toUint8Array(encoder));
  const states = [...r.awareness.getStates().keys()];
  if (states.length) {
    const aw = encoding.createEncoder();
    encoding.writeVarUint(aw, MESSAGE_AWARENESS);
    encoding.writeVarUint8Array(aw, awarenessProtocol.encodeAwarenessUpdate(r.awareness, states));
    send(conn, encoding.toUint8Array(aw));
  }
  return true;
}

/** How many are editing a note live now (for tests and the log). */
export function liveEditors(noteId: string): number {
  return rooms.get(noteId)?.conns.size ?? 0;
}

/** Wire live editing to the notes: outside changes go in; an edit link turned off sends its guests away. */
export function startCollab(logger: FastifyBaseLogger): () => void {
  log = logger;
  const offBody = onNoteBody((userId, id, body) => {
    const r = rooms.get(id);
    if (r && r.userId === userId) applyDiff(r.text, body, FROM_NOTE);
  });
  const offEdit = onNoteEditOff((id) => {
    const r = rooms.get(id);
    // 4403: y-websocket doesn't reconnect after a 44xx close.
    if (r) for (const c of [...r.conns]) if (c.guest) c.socket.close(4403, "no longer editable by link");
  });
  return () => {
    offBody();
    offEdit();
    for (const r of rooms.values()) save(r);
  };
}
