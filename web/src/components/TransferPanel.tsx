"use client";

import {
  ArrowDownLeft,
  ArrowUpRight,
  Download,
  Lock,
  RefreshCw,
  ShieldOff,
  X,
  AlertTriangle,
  CheckCircle2,
} from "lucide-react";
import type { ActiveTransfer } from "@/lib/types";
import { formatBytes, formatEta, formatSpeed } from "@/lib/format";
import { SecurityBadge } from "./SecurityBadge";

interface TransferPanelProps {
  transfers: ActiveTransfer[];
  onCancel: (transferId: string) => void;
  onResume: (transferId: string) => void;
  onDismiss: (transferId: string) => void;
  onAcknowledgeRisk: (transferId: string, fileId: string) => void;
}

export function TransferPanel({
  transfers,
  onCancel,
  onResume,
  onDismiss,
  onAcknowledgeRisk,
}: TransferPanelProps) {
  if (transfers.length === 0) return null;

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-slate-200">Active & Recent Transfers</h2>
        <span className="text-xs text-slate-500">{transfers.length} session{transfers.length === 1 ? "" : "s"}</span>
      </div>

      <div className="space-y-3">
        {transfers.map((tx) => {
          const pct =
            tx.totalBytes > 0 ? Math.min(100, Math.round((tx.transferredBytes / tx.totalBytes) * 100)) : 0;
          const isRunning = tx.status === "transferring" || tx.status === "connecting" || tx.status === "awaiting_accept";
          const isDone = tx.status === "completed" || tx.status === "cancelled" || tx.status === "declined" || tx.status === "error";

          return (
            <div key={tx.transferId} className="card-glass rounded-2xl p-4 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div
                    className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                      tx.direction === "send"
                        ? "bg-indigo-500/20 text-indigo-300"
                        : "bg-cyan-500/20 text-cyan-300"
                    }`}
                  >
                    {tx.direction === "send" ? (
                      <ArrowUpRight className="w-4.5 h-4.5" />
                    ) : (
                      <ArrowDownLeft className="w-4.5 h-4.5" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-semibold text-white truncate">
                        {tx.direction === "send" ? `To ${tx.peerName}` : `From ${tx.peerName}`}
                      </span>
                      <span className="inline-flex items-center gap-1 rounded-full bg-slate-800 px-2 py-0.5 text-[10px] font-mono text-cyan-300 border border-slate-700">
                        <Lock className="w-2.5 h-2.5" /> {tx.sasCode.slice(0, 3)} {tx.sasCode.slice(3)}
                      </span>
                    </div>
                    <div className="text-xs text-slate-400">
                      {tx.status === "awaiting_accept" && "Waiting for receiver to accept & verify code…"}
                      {tx.status === "connecting" && "Establishing encrypted peer-to-peer tunnel…"}
                      {tx.status === "transferring" &&
                        `${formatBytes(tx.transferredBytes)} / ${formatBytes(tx.totalBytes)} · ${formatSpeed(tx.speedBps)} · ETA ${formatEta(tx.etaSeconds)}`}
                      {tx.status === "interrupted" && (tx.error || "Connection dropped. Resume when peer is online.")}
                      {tx.status === "completed" && `Completed · ${formatBytes(tx.totalBytes)} transferred directly`}
                      {tx.status === "declined" && (tx.error || "Receiver declined the transfer.")}
                      {tx.status === "cancelled" && (tx.error || "Transfer cancelled.")}
                      {tx.status === "error" && (tx.error || "Transfer error.")}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {tx.status === "interrupted" && (
                    <button
                      onClick={() => onResume(tx.transferId)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-medium transition-colors"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      Resume
                    </button>
                  )}
                  {isRunning && (
                    <button
                      onClick={() => onCancel(tx.transferId)}
                      className="px-2.5 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-200 text-xs font-medium transition-colors"
                    >
                      Cancel
                    </button>
                  )}
                  {isDone && (
                    <button
                      onClick={() => onDismiss(tx.transferId)}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
                      title="Dismiss"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>

              {/* Progress bar */}
              <div className="space-y-1">
                <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-150 ${
                      tx.status === "completed"
                        ? "bg-emerald-500"
                        : tx.status === "cancelled" || tx.status === "declined" || tx.status === "error"
                          ? "bg-rose-500"
                          : tx.status === "interrupted"
                            ? "bg-amber-500"
                            : "bg-gradient-to-r from-indigo-500 to-cyan-400"
                    }`}
                    style={{ width: `${tx.status === "completed" ? 100 : pct}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] text-slate-500">
                  <span>{tx.status === "completed" ? "100%" : `${pct}%`}</span>
                  <span>Direct P2P · E2EE</span>
                </div>
              </div>

              {/* Per-file status & download buttons (with security inspection gate) */}
              <div className="space-y-1.5 pt-1">
                {tx.files.map((f) => {
                  const scanStatus = f.inspection?.status;
                  const needsAck =
                    tx.direction === "receive" &&
                    f.downloadUrl &&
                    (scanStatus === "risky_type" || scanStatus === "not_scanned") &&
                    !f.riskAcknowledged;

                  return (
                    <div
                      key={f.id}
                      className="rounded-xl bg-slate-900/70 border border-slate-800 px-3 py-2 flex flex-wrap items-center justify-between gap-2"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-xs font-medium text-slate-200 truncate max-w-[240px]">
                            {f.name}
                          </span>
                          <span className="text-[11px] text-slate-500">{formatBytes(f.size)}</span>
                          {scanStatus && (
                            <SecurityBadge status={scanStatus} compact title={f.inspection?.summary} />
                          )}
                        </div>
                        {f.inspection?.summary && (
                          <div className="text-[11px] text-slate-400 mt-0.5">{f.inspection.summary}</div>
                        )}
                      </div>

                      {tx.direction === "receive" && f.status === "blocked" && (
                        <span className="inline-flex items-center gap-1 rounded-lg bg-rose-500/20 border border-rose-500/35 px-2.5 py-1 text-[11px] font-medium text-rose-200">
                          <ShieldOff className="w-3.5 h-3.5" />
                          Blocked for safety
                        </span>
                      )}

                      {tx.direction === "receive" && f.downloadUrl && (
                        <div className="flex items-center gap-2">
                          {needsAck ? (
                            <button
                              onClick={() => onAcknowledgeRisk(tx.transferId, f.id)}
                              className="inline-flex items-center gap-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/35 px-2.5 py-1 text-[11px] font-medium text-amber-200 transition-colors"
                            >
                              <AlertTriangle className="w-3.5 h-3.5" />
                              {scanStatus === "risky_type" ? "I trust this file" : "Proceed to save"}
                            </button>
                          ) : (
                            <a
                              href={f.downloadUrl}
                              download={f.name}
                              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 px-3 py-1.5 text-xs font-medium text-white transition-colors"
                            >
                              <Download className="w-3.5 h-3.5" />
                              Save
                            </a>
                          )}
                        </div>
                      )}

                      {tx.direction === "send" && f.status === "completed" && (
                        <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
