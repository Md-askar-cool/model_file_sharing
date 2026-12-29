"use client";

import { useState } from "react";
import { ShieldAlert, ShieldCheck, Lock, Ban, Laptop, Smartphone, Tablet, FileIcon } from "lucide-react";
import type { PendingOffer } from "@/lib/types";
import { formatBytes } from "@/lib/format";
import { SecurityBadge } from "./SecurityBadge";

interface OfferModalProps {
  offer: PendingOffer | null;
  onAccept: (offer: PendingOffer, trustSender: boolean) => void;
  onDecline: (offer: PendingOffer) => void;
  onBlock: (deviceId: string, name: string) => void;
}

export function OfferModal({ offer, onAccept, onDecline, onBlock }: OfferModalProps) {
  const [trustChecked, setTrustChecked] = useState(false);

  if (!offer) return null;

  const hasRisky = offer.files.some((f) => f.isRiskyType);
  const DeviceIcon =
    offer.fromDeviceType === "mobile" ? Smartphone : offer.fromDeviceType === "tablet" ? Tablet : Laptop;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
      <div className="card-glass w-full max-w-md rounded-2xl p-6 shadow-2xl border border-indigo-500/30">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-indigo-500/20 border border-indigo-400/30 flex items-center justify-center text-indigo-300">
              <DeviceIcon className="w-6 h-6" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-base font-semibold text-white">{offer.fromName}</h3>
                {offer.isTrusted && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                    <ShieldCheck className="w-3 h-3" /> Trusted
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-400">
                wants to send {offer.files.length} file{offer.files.length === 1 ? "" : "s"} ({formatBytes(offer.totalBytes)})
              </p>
            </div>
          </div>
          <button
            onClick={() => onBlock(offer.from, offer.fromName)}
            className="p-2 rounded-lg text-slate-400 hover:text-rose-300 hover:bg-rose-500/10 transition-colors"
            title="Block this sender"
          >
            <Ban className="w-4 h-4" />
          </button>
        </div>

        {/* Matching 6-digit SAS verification code */}
        <div className="mt-4 rounded-xl bg-slate-900/90 border border-cyan-500/25 p-3.5 text-center">
          <div className="flex items-center justify-center gap-1.5 text-[11px] uppercase tracking-wider text-cyan-300">
            <Lock className="w-3.5 h-3.5" /> Confirm matching code on both screens
          </div>
          <div className="mt-1 font-mono text-3xl font-bold tracking-[0.28em] text-white">
            {offer.sasCode.slice(0, 3)} {offer.sasCode.slice(3)}
          </div>
          <div className="text-[10px] text-slate-500 mt-1">
            End-to-end encrypted (WebRTC DTLS + ECDH AES-256-GCM)
          </div>
        </div>

        {hasRisky && (
          <div className="mt-3 rounded-xl bg-amber-500/15 border border-amber-500/35 p-3 flex items-start gap-2.5 text-xs text-amber-200">
            <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
            <span>
              This transfer includes a risky file type (executable, script, or installer). Only accept if you fully trust the sender.
            </span>
          </div>
        )}

        <div className="mt-4 max-h-40 overflow-y-auto space-y-1.5 pr-1">
          {offer.files.map((f) => (
            <div
              key={f.id}
              className="flex items-center justify-between gap-2 rounded-lg bg-slate-900/60 border border-slate-800 px-3 py-2"
            >
              <div className="flex items-center gap-2 min-w-0">
                <FileIcon className="w-4 h-4 text-slate-400 shrink-0" />
                <div className="min-w-0">
                  <div className="text-xs font-medium text-slate-200 truncate">{f.relativePath || f.name}</div>
                  <div className="text-[11px] text-slate-500">{formatBytes(f.size)}</div>
                </div>
              </div>
              {f.isRiskyType ? (
                <SecurityBadge status="risky_type" compact title={f.riskReasons?.join(" ")} />
              ) : (
                <span className="text-[10px] text-slate-500">Checked on arrival</span>
              )}
            </div>
          ))}
        </div>

        {!offer.isTrusted && (
          <label className="mt-4 flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={trustChecked}
              onChange={(e) => setTrustChecked(e.target.checked)}
              className="rounded border-slate-600 bg-slate-900 text-indigo-500 focus:ring-indigo-500"
            />
            Remember as a trusted device for quicker reconnection
          </label>
        )}

        <div className="mt-5 grid grid-cols-2 gap-3">
          <button
            onClick={() => {
              setTrustChecked(false);
              onDecline(offer);
            }}
            className="py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-sm font-medium transition-colors"
          >
            Decline
          </button>
          <button
            onClick={() => {
              const t = trustChecked;
              setTrustChecked(false);
              onAccept(offer, t);
            }}
            className="py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-medium transition-colors shadow-lg shadow-indigo-500/20"
          >
            Accept Transfer
          </button>
        </div>
      </div>
    </div>
  );
}
