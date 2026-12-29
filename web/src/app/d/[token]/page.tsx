"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import {
  Download,
  Lock,
  ShieldOff,
  ShieldAlert,
  Flag,
  Flame,
  Clock,
  FileIcon,
  Loader2,
  AlertCircle,
  CheckCircle2,
  Ban,
} from "lucide-react";
import { API_URL, api } from "@/lib/api";
import type { SharedLink } from "@/lib/types";
import { formatBytes, formatCountdown } from "@/lib/format";
import { SecurityBadge } from "@/components/SecurityBadge";
import { useAuth } from "@/components/AuthProvider";

export default function DownloadLinkPage() {
  const params = useParams<{ token: string }>();
  const token = params.token;
  const { user } = useAuth();

  const [link, setLink] = useState<SharedLink | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [password, setPassword] = useState("");
  const [unlocked, setUnlocked] = useState(false);
  const [unlockError, setUnlockError] = useState<string | null>(null);

  const [ackRisk, setAckRisk] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [dlError, setDlError] = useState<string | null>(null);
  const [dlDone, setDlDone] = useState(false);

  const [reportOpen, setReportOpen] = useState(false);
  const [reportReason, setReportReason] = useState("malware");
  const [reportDetails, setReportDetails] = useState("");
  const [reportMsg, setReportMsg] = useState<string | null>(null);
  const [blockedMsg, setBlockedMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;
    setLoading(true);
    api
      .getPublicLink(token)
      .then((res) => {
        setLink(res.link);
        setUnlocked(!res.link.hasPassword);
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Link not found."))
      .finally(() => setLoading(false));
  }, [token]);

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    setUnlockError(null);
    try {
      const res = await api.unlockPublicLink(token, password);
      setLink(res.link);
      setUnlocked(true);
    } catch (err) {
      setUnlockError(err instanceof Error ? err.message : "Incorrect password.");
    }
  };

  const handleDownload = async (fileId?: string) => {
    if (!link) return;
    setDownloading(true);
    setDlError(null);
    try {
      const res = await fetch(`${API_URL}/api/links/public/${encodeURIComponent(token)}/download`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          password: password || undefined,
          acknowledgeRisk: ackRisk,
          fileId,
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `Download failed (${res.status})`);
      }

      const disposition = res.headers.get("Content-Disposition") || "";
      const match = disposition.match(/filename="([^"]+)"/);
      const fileName = match?.[1] || (link.files.length === 1 ? link.files[0].name : `${link.title}.zip`);

      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      setDlDone(true);

      // Refresh metadata to reflect incremented download count or consumed single-use status
      const refreshed = await api.getPublicLink(token).catch(() => null);
      if (refreshed) setLink(refreshed.link);
    } catch (err) {
      setDlError(err instanceof Error ? err.message : "Download failed.");
    } finally {
      setDownloading(false);
    }
  };

  const handleReport = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await api.reportLink({ token, reason: reportReason, details: reportDetails });
      setReportMsg(res.message);
      setReportOpen(false);
    } catch (err) {
      setReportMsg(err instanceof Error ? err.message : "Could not submit report.");
    }
  };

  const handleBlockSender = async () => {
    if (!link?.ownerId) return;
    if (!user) {
      setBlockedMsg("Sign in to save blocked senders to your account.");
      return;
    }
    try {
      await api.blockSender(link.ownerId, `Sender of "${link.title}"`);
      setBlockedMsg("Sender added to your blocked list.");
    } catch {
      setBlockedMsg("Failed to block sender.");
    }
  };

  if (loading) {
    return (
      <div className="py-24 flex flex-col items-center gap-3 text-slate-400">
        <Loader2 className="w-6 h-6 animate-spin text-cyan-400" />
        <span className="text-sm">Checking encrypted transfer &amp; scan status…</span>
      </div>
    );
  }

  if (error || !link) {
    return (
      <div className="max-w-md mx-auto py-16 text-center card-glass rounded-2xl p-8 space-y-3">
        <AlertCircle className="w-10 h-10 text-rose-400 mx-auto" />
        <h1 className="text-lg font-semibold text-white">Link unavailable</h1>
        <p className="text-sm text-slate-400">{error || "This link does not exist or has been removed."}</p>
      </div>
    );
  }

  const isUnavailable = link.status === "expired" || link.status === "consumed" || link.status === "deleted";
  const isBlocked = link.status === "blocked" || link.scanStatus === "blocked";
  const needsRiskConfirm = link.scanStatus === "risky_type" || link.scanStatus === "not_scanned";

  return (
    <div className="max-w-2xl mx-auto py-6 space-y-5">
      <div className="card-glass rounded-2xl p-6 space-y-5 shadow-2xl">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-xl font-semibold text-white">{link.title}</h1>
              <SecurityBadge status={link.scanStatus} />
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-400">
              <span>{link.fileCount} file{link.fileCount === 1 ? "" : "s"} · {formatBytes(link.totalBytes)}</span>
              <span className="inline-flex items-center gap-1">
                <Clock className="w-3.5 h-3.5" />
                {formatCountdown(link.expiresAt)}
              </span>
              {link.singleUse && (
                <span className="inline-flex items-center gap-1 text-amber-300">
                  <Flame className="w-3.5 h-3.5" /> Single-use link
                </span>
              )}
              <span className="inline-flex items-center gap-1 text-cyan-300">
                <Lock className="w-3 h-3" /> AES-256-GCM encrypted
              </span>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            {link.ownerId && (
              <button
                onClick={() => void handleBlockSender()}
                className="p-2 rounded-lg text-slate-400 hover:text-rose-300 hover:bg-rose-500/10 transition-colors"
                title="Block sender"
              >
                <Ban className="w-4 h-4" />
              </button>
            )}
            <button
              onClick={() => setReportOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs text-slate-400 hover:text-amber-300 hover:bg-amber-500/10 transition-colors"
            >
              <Flag className="w-3.5 h-3.5" />
              Report
            </button>
          </div>
        </div>

        {reportMsg && (
          <div className="rounded-xl bg-cyan-500/15 border border-cyan-500/30 px-3.5 py-2.5 text-xs text-cyan-200">
            {reportMsg}
          </div>
        )}
        {blockedMsg && (
          <div className="rounded-xl bg-slate-800 border border-slate-700 px-3.5 py-2.5 text-xs text-slate-200">
            {blockedMsg}
          </div>
        )}

        {reportOpen && (
          <form onSubmit={(e) => void handleReport(e)} className="rounded-xl bg-slate-900/90 border border-amber-500/30 p-4 space-y-3">
            <div className="text-xs font-semibold text-amber-200">Report a suspicious link</div>
            <select
              value={reportReason}
              onChange={(e) => setReportReason(e.target.value)}
              className="input-dark w-full rounded-lg px-3 py-2 text-xs"
            >
              <option value="malware">Suspected malware or virus</option>
              <option value="phishing">Phishing or deceptive files</option>
              <option value="spam">Unwanted spam</option>
              <option value="illegal">Illegal or abusive content</option>
              <option value="other">Other safety concern</option>
            </select>
            <textarea
              value={reportDetails}
              onChange={(e) => setReportDetails(e.target.value)}
              placeholder="Optional details…"
              rows={2}
              className="input-dark w-full rounded-lg px-3 py-2 text-xs"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setReportOpen(false)}
                className="px-3 py-1.5 rounded-lg text-xs text-slate-400 hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-medium"
              >
                Submit Report
              </button>
            </div>
          </form>
        )}

        {link.status === "flagged" && (
          <div className="rounded-xl bg-amber-500/15 border border-amber-500/35 p-3.5 text-xs text-amber-200 flex items-start gap-2.5">
            <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
            <span>This link has been reported by other users and flagged for safety review. Proceed with extreme caution.</span>
          </div>
        )}

        {isBlocked ? (
          <div className="rounded-xl bg-rose-500/15 border border-rose-500/35 p-5 text-center space-y-2">
            <ShieldOff className="w-9 h-9 text-rose-400 mx-auto" />
            <h2 className="text-base font-semibold text-rose-200">Download blocked — malware detected</h2>
            <p className="text-xs text-rose-300/90">
              {link.files.find((f) => f.scanStatus === "blocked")?.scanSummary ||
                "Security scanning identified malicious content and removed the files to protect your device."}
            </p>
          </div>
        ) : isUnavailable ? (
          <div className="rounded-xl bg-slate-900 border border-slate-700 p-5 text-center space-y-2">
            <AlertCircle className="w-8 h-8 text-slate-400 mx-auto" />
            <h2 className="text-base font-semibold text-slate-200">
              {link.status === "consumed" ? "Single-use link already downloaded" : "This link has expired"}
            </h2>
            <p className="text-xs text-slate-400">
              The encrypted files have been automatically deleted from storage.
            </p>
          </div>
        ) : !unlocked ? (
          <form onSubmit={(e) => void handleUnlock(e)} className="rounded-xl bg-slate-900/80 border border-slate-800 p-5 space-y-4">
            <div className="flex items-center gap-2 text-sm font-medium text-white">
              <Lock className="w-4 h-4 text-cyan-400" />
              This transfer is password-protected
            </div>
            <input
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter password to unlock files"
              className="input-dark w-full rounded-xl px-4 py-2.5 text-sm"
            />
            {unlockError && <p className="text-xs text-rose-300">{unlockError}</p>}
            <button
              type="submit"
              className="w-full py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-semibold"
            >
              Unlock Files
            </button>
          </form>
        ) : (
          <div className="space-y-4">
            <div className="space-y-2">
              {link.files.map((f) => (
                <div
                  key={f.id}
                  className="rounded-xl bg-slate-900/70 border border-slate-800 p-3 flex flex-wrap items-center justify-between gap-2"
                >
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    <FileIcon className="w-4 h-4 text-slate-400 shrink-0" />
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-slate-100 truncate">{f.relativePath || f.name}</div>
                      <div className="text-[11px] text-slate-400">
                        {formatBytes(f.sizeBytes)} · {f.scanSummary}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <SecurityBadge status={f.scanStatus} compact title={f.scanEngine} />
                    {link.files.length > 1 && !needsRiskConfirm && (
                      <button
                        onClick={() => void handleDownload(f.id)}
                        disabled={downloading}
                        className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200"
                        title="Download this file"
                      >
                        <Download className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>

            {needsRiskConfirm && (
              <label className="flex items-start gap-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 p-3.5 text-xs text-amber-200 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={ackRisk}
                  onChange={(e) => setAckRisk(e.target.checked)}
                  className="mt-0.5 rounded border-amber-500/60 bg-slate-900 text-amber-500"
                />
                <span>
                  {link.scanStatus === "risky_type"
                    ? "Warning: One or more files are a risky executable or script type. I trust this sender and accept the risk."
                    : "Note: External antivirus scanning (ClamAV / VirusTotal) is not configured for this file. Only local heuristic checks ran. I want to download anyway."}
                </span>
              </label>
            )}

            {dlError && (
              <div className="rounded-xl bg-rose-500/15 border border-rose-500/30 p-3 text-xs text-rose-200">
                {dlError}
              </div>
            )}

            {dlDone && (
              <div className="rounded-xl bg-emerald-500/15 border border-emerald-500/30 p-3 text-xs text-emerald-200 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                Download started.
              </div>
            )}

            <button
              onClick={() => void handleDownload()}
              disabled={downloading || (needsRiskConfirm && !ackRisk)}
              className="w-full py-3 rounded-xl bg-gradient-to-r from-indigo-600 to-cyan-600 hover:from-indigo-500 hover:to-cyan-500 disabled:opacity-40 text-white text-sm font-semibold shadow-lg shadow-indigo-500/20 flex items-center justify-center gap-2 transition-all"
            >
              {downloading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Decrypting &amp; Downloading…
                </>
              ) : (
                <>
                  <Download className="w-4 h-4" />
                  {link.files.length > 1 ? `Download All (${link.files.length} files as ZIP)` : "Download File"}
                </>
              )}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
