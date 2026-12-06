import { livePeersLabel, type LiveStatus, type Peer } from "../lib/live";

/** Who's editing now (a dot in their cursor's colour) and whether the connection holds. */
export function LivePeers({ status, peers }: { status: LiveStatus; peers: Peer[] }) {
  return (
    <div className="flex items-center gap-2 pr-1 text-xs" aria-live="polite">
      <span className={`flex items-center gap-1 font-medium ${status === "live" ? "text-success" : "text-ink-subtle"}`}>
        <span className={`h-1.5 w-1.5 rounded-full ${status === "live" ? "bg-[var(--success)]" : "bg-[var(--ink-subtle)]"}`} aria-hidden />
        {livePeersLabel(status)}
      </span>
      <span className="flex -space-x-1">
        {peers.map((p) => (
          <span
            key={p.id}
            title={p.me ? `${p.name} (you)` : p.name}
            className="grid h-6 w-6 place-items-center rounded-full border-2 border-[var(--surface)] text-[10px] font-semibold text-white"
            style={{ backgroundColor: p.color }}
          >
            {p.name.slice(0, 1).toUpperCase()}
          </span>
        ))}
      </span>
    </div>
  );
}
