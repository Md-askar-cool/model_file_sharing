"use client";

import { useEffect, useState } from "react";
import { ShieldCheck, Lock, Trash2, Ban, CheckCircle2, AlertCircle, Server, KeyRound } from "lucide-react";
import { api } from "@/lib/api";
import { useAuth } from "@/components/AuthProvider";
import {
  getBlockedDevices,
  getTrustedDevices,
  removeTrustedDevice,
  toggleTrustedAutoAccept,
  unblockDevice,
} from "@/lib/device";
import { getBeamDropEngine } from "@/lib/webrtc";
import type { BlockedDevice, SecurityStatus, TrustedDevice } from "@/lib/types";
import { formatRelativeTime } from "@/lib/format";

export default function SecurityPage() {
  const { user } = useAuth();
  const [status, setStatus] = useState<SecurityStatus | null>(null);
  const [trusted, setTrusted] = useState<TrustedDevice[]>([]);
  const [blockedLocal, setBlockedLocal] = useState<BlockedDevice[]>([]);
  const [blockedAccount, setBlockedAccount] = useState<
    Array<{ id: string; senderId: string; label: string; createdAt: number }>
  >([]);

  useEffect(() => {
    setTrusted(getTrustedDevices());
    setBlockedLocal(getBlockedDevices());
    api.getSecurityStatus().then(setStatus).catch(() => setStatus(null));
  }, []);

  useEffect(() => {
    if (user) {
      api
        .getBlockedSenders()
        .then((res) => setBlockedAccount(res.blocked))
        .catch(() => setBlockedAccount([]));
    }
  }, [user]);

  const StatusRow = ({ label, active, detail }: { label: string; active: boolean; detail: string }) => (
    <div className="flex items-start justify-between gap-3 rounded-xl bg-slate-900/60 border border-slate-800 p-3.5">
      <div>
        <div className="text-xs font-semibold text-slate-200">{label}</div>
        <div className="text-[11px] text-slate-400 mt-0.5">{detail}</div>
      </div>
      <span
        className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium shrink-0 border ${
          active
            ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
            : "bg-slate-800 text-slate-400 border-slate-700"
        }`}
      >
        {active ? <CheckCircle2 className="w-3 h-3" /> : <AlertCircle className="w-3 h-3" />}
        {active ? "Active" : "Not configured"}
      </span>
    </div>
  );

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold text-white flex items-center gap-2.5">
          <ShieldCheck className="w-6 h-6 text-emerald-400" />
          Security &amp; Trust Center
        </h1>
        <p className="text-sm text-slate-400 mt-1">
          Manage trusted devices, blocked senders, and inspect live malware scanning &amp; encryption engines.
        </p>
      </div>

      {/* Live Security Engines */}
      <section className="card-glass rounded-2xl p-6 space-y-4">
        <div className="flex items-center gap-2 text-sm font-semibold text-white">
          <Server className="w-4 h-4 text-cyan-400" />
          Active Protection &amp; Integrations
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <StatusRow
            label="Local Heuristics & EICAR Inspector"
            active={true}
            detail="Checks extensions, double extensions, magic bytes, zip-bombs, path traversal, and script patterns."
          />
          <StatusRow
            label="ClamAV Real-time Daemon"
            active={Boolean(status?.scanner.clamavEnabled)}
            detail="Streams uploaded files via clamd TCP INSTREAM protocol (configure CLAMAV_HOST)."
          />
          <StatusRow
            label="VirusTotal API v3"
            active={Boolean(status?.scanner.virustotalEnabled)}
            detail="SHA-256 hash reputation checks for links and P2P receivers (configure VIRUSTOTAL_API_KEY)."
          />
          <StatusRow
            label="Google OAuth 2.0 (PKCE)"
            active={Boolean(status?.googleOAuthEnabled)}
            detail="Production OAuth sign-in flow for link transfers (configure GOOGLE_CLIENT_ID / SECRET)."
          />
          <StatusRow
            label="Encrypted Storage Backend"
            active={true}
            detail={
              status?.storageProvider === "s3"
                ? "S3-compatible cloud object storage with AES-256-GCM encryption at rest."
                : "Local disk storage with AES-256-GCM encryption at rest (switch to STORAGE_PROVIDER=s3 for cloud)."
            }
          />
          <StatusRow
            label="Transfer Encryption"
            active={true}
            detail={status?.encryption.p2pEnvelope || "WebRTC DTLS + ECDH P-256 + AES-256-GCM with 6-digit SAS code."}
          />
        </div>
      </section>

      {/* Trusted Devices */}
      <section className="card-glass rounded-2xl p-6 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <KeyRound className="w-4 h-4 text-emerald-400" />
            Trusted Nearby Devices ({trusted.length})
          </div>
        </div>

        {trusted.length === 0 ? (
          <p className="text-xs text-slate-400">
            No trusted devices saved yet. When accepting a nearby transfer, check &ldquo;Remember as a trusted device&rdquo; for faster reconnection.
          </p>
        ) : (
          <div className="space-y-2.5">
            {trusted.map((d) => (
              <div
                key={d.deviceId}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-slate-900/60 border border-slate-800 p-3.5"
              >
                <div>
                  <div className="text-sm font-medium text-white">{d.name}</div>
                  <div className="text-[11px] text-slate-400 font-mono">
                    Key: {d.keyFingerprint} · Last seen {formatRelativeTime(d.lastSeen)}
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <label className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={d.autoAccept}
                      onChange={(e) => setTrusted(toggleTrustedAutoAccept(d.deviceId, e.target.checked))}
                      className="rounded border-slate-600 bg-slate-900 text-emerald-500"
                    />
                    Auto-accept safe files
                  </label>
                  <button
                    onClick={() => setTrusted(removeTrustedDevice(d.deviceId))}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs text-rose-300 hover:bg-rose-500/15 border border-rose-500/25 transition-colors"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Remove
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Blocked Senders */}
      <section className="card-glass rounded-2xl p-6 space-y-4">
        <div className="flex items-center gap-2 text-sm font-semibold text-white">
          <Ban className="w-4 h-4 text-rose-400" />
          Blocked Senders ({blockedLocal.length + blockedAccount.length})
        </div>

        {blockedLocal.length === 0 && blockedAccount.length === 0 ? (
          <p className="text-xs text-slate-400">You haven&apos;t blocked any nearby devices or link senders.</p>
        ) : (
          <div className="space-y-2">
            {blockedLocal.map((b) => (
              <div
                key={b.deviceId}
                className="flex items-center justify-between gap-3 rounded-xl bg-slate-900/60 border border-slate-800 p-3"
              >
                <div>
                  <div className="text-xs font-medium text-white">{b.name}</div>
                  <div className="text-[11px] text-slate-500">Nearby device · Blocked {formatRelativeTime(b.blockedAt)}</div>
                </div>
                <button
                  onClick={() => {
                    const next = unblockDevice(b.deviceId);
                    setBlockedLocal(next);
                    getBeamDropEngine().syncBlockedList();
                  }}
                  className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200"
                >
                  Unblock
                </button>
              </div>
            ))}
            {blockedAccount.map((b) => (
              <div
                key={b.id}
                className="flex items-center justify-between gap-3 rounded-xl bg-slate-900/60 border border-slate-800 p-3"
              >
                <div>
                  <div className="text-xs font-medium text-white">{b.label}</div>
                  <div className="text-[11px] text-slate-500">Link sender · Blocked {formatRelativeTime(b.createdAt)}</div>
                </div>
                <button
                  onClick={async () => {
                    await api.unblockSender(b.senderId);
                    setBlockedAccount((prev) => prev.filter((x) => x.senderId !== b.senderId));
                  }}
                  className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200"
                >
                  Unblock
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      <div className="rounded-xl bg-indigo-500/10 border border-indigo-500/25 p-4 flex items-start gap-3 text-xs text-indigo-200">
        <Lock className="w-4 h-4 shrink-0 mt-0.5 text-indigo-400" />
        <div>
          <span className="font-semibold">Encryption note:</span> Nearby WebRTC transfers use mandatory DTLS plus an
          ephemeral ECDH P-256 → AES-256-GCM application envelope verified by the 6-digit code shown on both screens.
          Long-distance link uploads are protected by TLS in transit and AES-256-GCM encryption at rest with a unique
          IV per file.
        </div>
      </div>
    </div>
  );
}
