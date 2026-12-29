"use client";

import { useEffect, useState } from "react";
import { ArrowDownLeft, ArrowUpRight, History, Search, Trash2 } from "lucide-react";
import { clearHistoryEntries, getHistoryEntries } from "@/lib/store";
import type { HistoryEntry } from "@/lib/types";
import { formatBytes, formatRelativeTime } from "@/lib/format";
import { SecurityBadge } from "@/components/SecurityBadge";

export default function HistoryPage() {
  const [entries, setEntries] = useState<HistoryEntry[]>([]);
  const [filter, setFilter] = useState<"all" | "send" | "receive">("all");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    getHistoryEntries()
      .then(setEntries)
      .finally(() => setLoading(false));
  }, []);

  const filtered = entries.filter((e) => {
    if (filter !== "all" && e.direction !== filter) return false;
    if (query.trim()) {
      const q = query.toLowerCase();
      const matchPeer = e.peerName.toLowerCase().includes(q);
      const matchFile = e.files.some((f) => f.name.toLowerCase().includes(q));
      if (!matchPeer && !matchFile) return false;
    }
    return true;
  });

  const handleClear = async () => {
    await clearHistoryEntries();
    setEntries([]);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-white flex items-center gap-2.5">
            <History className="w-6 h-6 text-indigo-400" />
            Transfer History
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Stored locally on this device only (IndexedDB) — sent and received files never touch a central log.
          </p>
        </div>

        {entries.length > 0 && (
          <button
            onClick={() => void handleClear()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-rose-500/20 text-slate-300 hover:text-rose-200 border border-slate-700 hover:border-rose-500/30 text-xs font-medium transition-colors"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Clear History
          </button>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex bg-slate-900/80 p-1 rounded-xl border border-slate-800">
          {(["all", "send", "receive"] as const).map((tab) => (
            <button
              key={tab}
              onClick={() => setFilter(tab)}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-medium capitalize transition-colors ${
                filter === tab ? "bg-indigo-600 text-white" : "text-slate-400 hover:text-white"
              }`}
            >
              {tab === "all" ? "All" : tab === "send" ? "Sent" : "Received"}
            </button>
          ))}
        </div>

        <div className="relative w-full sm:w-64">
          <Search className="w-4 h-4 text-slate-500 absolute left-3 top-2.5" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search files or devices…"
            className="input-dark w-full rounded-xl pl-9 pr-3 py-2 text-xs"
          />
        </div>
      </div>

      {loading ? (
        <div className="card-glass rounded-2xl p-10 text-center text-sm text-slate-400">Loading history…</div>
      ) : filtered.length === 0 ? (
        <div className="card-glass rounded-2xl p-12 text-center space-y-2">
          <History className="w-9 h-9 text-slate-600 mx-auto" />
          <p className="text-sm font-medium text-slate-300">No transfers recorded yet</p>
          <p className="text-xs text-slate-500">
            Completed, cancelled, declined, and blocked transfers on this device will appear here.
          </p>
        </div>
      ) : (
        <div className="space-y-2.5">
          {filtered.map((entry) => (
            <div key={entry.id} className="card-glass rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0 flex-1">
                <div
                  className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                    entry.direction === "send"
                      ? "bg-indigo-500/20 text-indigo-300"
                      : "bg-cyan-500/20 text-cyan-300"
                  }`}
                >
                  {entry.direction === "send" ? (
                    <ArrowUpRight className="w-4 h-4" />
                  ) : (
                    <ArrowDownLeft className="w-4 h-4" />
                  )}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-medium text-white truncate">
                      {entry.direction === "send" ? `Sent to ${entry.peerName}` : `Received from ${entry.peerName}`}
                    </span>
                    <SecurityBadge status={entry.scanStatus} compact />
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-medium capitalize ${
                        entry.status === "completed"
                          ? "bg-emerald-500/15 text-emerald-300"
                          : entry.status === "blocked"
                            ? "bg-rose-500/20 text-rose-300"
                            : "bg-slate-700 text-slate-300"
                      }`}
                    >
                      {entry.status}
                    </span>
                  </div>
                  <div className="text-xs text-slate-400 mt-1 truncate max-w-[520px]">
                    {entry.files.map((f) => f.name).join(", ")}
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    {formatBytes(entry.totalBytes)} · {entry.files.length} file{entry.files.length === 1 ? "" : "s"} ·{" "}
                    {formatRelativeTime(entry.timestamp)}
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
