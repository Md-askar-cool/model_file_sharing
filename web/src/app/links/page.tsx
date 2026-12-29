"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  Link2,
  Lock,
  Trash2,
  Copy,
  Check,
  QrCode,
  Flame,
  Clock,
  Download,
  Loader2,
  ShieldAlert,
  LogIn,
  Upload,
} from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import { API_URL, api } from "@/lib/api";
import type { SharedLink } from "@/lib/types";
import type { SelectedFileItem } from "@/lib/zip";
import { formatBytes, formatCountdown } from "@/lib/format";
import { FileDropzone } from "@/components/FileDropzone";
import { SecurityBadge } from "@/components/SecurityBadge";
import { QRCodeModal } from "@/components/QRCodeModal";

export default function LinksPage() {
  const { user, loading: authLoading } = useAuth();
  const [links, setLinks] = useState<SharedLink[]>([]);
  const [loadingLinks, setLoadingLinks] = useState(false);

  const [files, setFiles] = useState<SelectedFileItem[]>([]);
  const [title, setTitle] = useState("");
  const [expiresIn, setExpiresIn] = useState("24h");
  const [password, setPassword] = useState("");
  const [singleUse, setSingleUse] = useState(false);
  const [maxDownloads, setMaxDownloads] = useState("");
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [qrLink, setQrLink] = useState<SharedLink | null>(null);

  const fetchLinks = useCallback(async () => {
    if (!user) return;
    setLoadingLinks(true);
    try {
      const res = await api.listLinks();
      setLinks(res.links);
    } catch {
      // handled cleanly
    } finally {
      setLoadingLinks(false);
    }
  }, [user]);

  useEffect(() => {
    if (user) void fetchLinks();
  }, [user, fetchLinks]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (files.length === 0) return;
    setUploading(true);
    setUploadError(null);

    try {
      const form = new FormData();
      files.forEach((f) => form.append("files", f.file, f.file.name));
      form.append("relativePaths", JSON.stringify(files.map((f) => f.relativePath || f.file.name)));
      if (title.trim()) form.append("title", title.trim());
      form.append("expiresIn", expiresIn);
      if (password.trim()) form.append("password", password.trim());
      form.append("singleUse", String(singleUse));
      if (!singleUse && maxDownloads.trim()) form.append("maxDownloads", maxDownloads.trim());

      const res = await fetch(`${API_URL}/api/links`, {
        method: "POST",
        body: form,
        credentials: "include",
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Upload failed");
      }

      const created = data.link as SharedLink;
      setLinks((prev) => [created, ...prev]);
      setFiles([]);
      setTitle("");
      setPassword("");
      setSingleUse(false);
      setMaxDownloads("");
      if (created.scanStatus !== "blocked") {
        setQrLink(created);
      }
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : "Failed to create share link.");
    } finally {
      setUploading(false);
    }
  };

  const handleDelete = async (id: string) => {
    await api.deleteLink(id);
    setLinks((prev) => prev.filter((l) => l.id !== id));
  };

  const copyUrl = async (id: string, url: string) => {
    await navigator.clipboard.writeText(url);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1600);
  };

  if (authLoading) {
    return <div className="py-20 text-center text-sm text-slate-400">Checking session…</div>;
  }

  if (!user) {
    return (
      <div className="max-w-lg mx-auto py-16 text-center space-y-5 card-glass rounded-2xl p-8">
        <div className="w-14 h-14 mx-auto rounded-2xl bg-indigo-500/20 border border-indigo-400/30 flex items-center justify-center text-indigo-300">
          <Lock className="w-7 h-7" />
        </div>
        <h1 className="text-xl font-semibold text-white">Sign in required for Link Transfer</h1>
        <p className="text-sm text-slate-400">
          To create encrypted expiring links for long-distance sharing, please sign in with your email or Google account.
          Nearby Wi-Fi sharing remains free with no sign-up required.
        </p>
        <div className="flex items-center justify-center gap-3 pt-2">
          <Link
            href="/auth?returnTo=/links"
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-semibold shadow-lg shadow-indigo-500/20"
          >
            <LogIn className="w-4 h-4" />
            Sign in or Create Account
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold text-white flex items-center gap-2.5">
          <Link2 className="w-6 h-6 text-cyan-400" />
          Encrypted Link Transfer
        </h1>
        <p className="text-sm text-slate-400 mt-1">
          Upload files encrypted at rest (AES-256-GCM), scanned for malware before download, and auto-deleted when expired.
        </p>
      </div>

      {/* Create Link Form */}
      <form onSubmit={(e) => void handleCreate(e)} className="card-glass rounded-2xl p-6 space-y-5">
        <FileDropzone
          items={files}
          onChange={setFiles}
          bundleFolders={false}
          label="Drop files or folders to generate a secure share link"
        />

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="lg:col-span-2">
            <label className="text-xs text-slate-300 font-medium block mb-1.5">Link title (optional)</label>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Q4 Design Assets"
              maxLength={120}
              className="input-dark w-full rounded-xl px-3.5 py-2.5 text-sm"
            />
          </div>

          <div>
            <label className="text-xs text-slate-300 font-medium block mb-1.5">Expiry time</label>
            <select
              value={expiresIn}
              onChange={(e) => setExpiresIn(e.target.value)}
              className="input-dark w-full rounded-xl px-3.5 py-2.5 text-sm"
            >
              <option value="15m">15 minutes</option>
              <option value="1h">1 hour</option>
              <option value="6h">6 hours</option>
              <option value="24h">24 hours</option>
              <option value="7d">7 days</option>
              <option value="30d">30 days</option>
            </select>
          </div>

          <div>
            <label className="text-xs text-slate-300 font-medium block mb-1.5">Password (optional)</label>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Protect with password"
              className="input-dark w-full rounded-xl px-3.5 py-2.5 text-sm"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4 pt-2 border-t border-slate-800">
          <div className="flex flex-wrap items-center gap-5">
            <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={singleUse}
                onChange={(e) => setSingleUse(e.target.checked)}
                className="rounded border-slate-600 bg-slate-900 text-indigo-500"
              />
              <Flame className="w-4 h-4 text-amber-400" />
              Single-use link (burn after 1 download)
            </label>

            {!singleUse && (
              <div className="flex items-center gap-2 text-xs text-slate-300">
                <span>Max downloads:</span>
                <input
                  type="number"
                  min={1}
                  max={10000}
                  value={maxDownloads}
                  onChange={(e) => setMaxDownloads(e.target.value)}
                  placeholder="Unlimited"
                  className="input-dark w-24 rounded-lg px-2.5 py-1 text-xs"
                />
              </div>
            )}
          </div>

          <button
            type="submit"
            disabled={files.length === 0 || uploading}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-cyan-600 hover:from-indigo-500 hover:to-cyan-500 disabled:opacity-40 text-white text-sm font-semibold shadow-lg shadow-indigo-500/20"
          >
            {uploading ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Encrypting & Scanning…
              </>
            ) : (
              <>
                <Upload className="w-4 h-4" />
                Upload & Create Link
              </>
            )}
          </button>
        </div>

        {uploadError && (
          <div className="rounded-xl bg-rose-500/15 border border-rose-500/35 px-4 py-3 text-xs text-rose-200 flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 shrink-0" />
            {uploadError}
          </div>
        )}
      </form>

      {/* Active Links Dashboard */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-white">Your Links ({links.length})</h2>
          <button
            onClick={() => void fetchLinks()}
            className="text-xs text-cyan-300 hover:underline"
          >
            Refresh
          </button>
        </div>

        {loadingLinks ? (
          <div className="card-glass rounded-2xl p-8 text-center text-sm text-slate-400">
            Loading your links…
          </div>
        ) : links.length === 0 ? (
          <div className="card-glass rounded-2xl p-10 text-center text-sm text-slate-400">
            No active links yet. Upload files above to generate a shareable link and QR code.
          </div>
        ) : (
          <div className="space-y-3">
            {links.map((link) => {
              const url = link.shareUrl || `${typeof window !== "undefined" ? window.location.origin : ""}/d/${link.token}`;
              const isActive = link.status === "active" || link.status === "flagged";

              return (
                <div key={link.id || link.token} className="card-glass rounded-2xl p-4 sm:p-5 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="text-sm font-semibold text-white truncate max-w-[300px]">
                          {link.title}
                        </h3>
                        <SecurityBadge status={link.scanStatus} compact />
                        {link.hasPassword && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-slate-800 border border-slate-700 px-2 py-0.5 text-[10px] text-slate-300">
                            <Lock className="w-2.5 h-2.5" /> Password
                          </span>
                        )}
                        {link.singleUse && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 border border-amber-500/30 px-2 py-0.5 text-[10px] text-amber-300">
                            <Flame className="w-2.5 h-2.5" /> Single-use
                          </span>
                        )}
                        {link.status !== "active" && (
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide ${
                              link.status === "blocked"
                                ? "bg-rose-500/20 text-rose-300"
                                : link.status === "flagged"
                                  ? "bg-amber-500/20 text-amber-300"
                                  : "bg-slate-700 text-slate-300"
                            }`}
                          >
                            {link.status}
                          </span>
                        )}
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-400">
                        <span>{link.fileCount} file{link.fileCount === 1 ? "" : "s"} · {formatBytes(link.totalBytes)}</span>
                        <span className="inline-flex items-center gap-1">
                          <Download className="w-3.5 h-3.5 text-cyan-400" />
                          {link.downloadCount}
                          {link.maxDownloads ? ` / ${link.maxDownloads}` : ""} download{link.downloadCount === 1 ? "" : "s"}
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <Clock className="w-3.5 h-3.5" />
                          {formatCountdown(link.expiresAt)}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {isActive && link.scanStatus !== "blocked" && (
                        <>
                          <button
                            onClick={() => void copyUrl(link.id || link.token, url)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium transition-colors"
                          >
                            {copiedId === (link.id || link.token) ? (
                              <>
                                <Check className="w-3.5 h-3.5" /> Copied
                              </>
                            ) : (
                              <>
                                <Copy className="w-3.5 h-3.5" /> Copy
                              </>
                            )}
                          </button>
                          <button
                            onClick={() => setQrLink(link)}
                            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700"
                            title="Show QR code"
                          >
                            <QrCode className="w-4 h-4" />
                          </button>
                        </>
                      )}
                      {link.id && (
                        <button
                          onClick={() => void handleDelete(link.id!)}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-rose-300 hover:bg-rose-500/10 transition-colors"
                          title="Delete link and purge files"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>

                  {link.scanStatus === "blocked" && (
                    <div className="rounded-lg bg-rose-500/15 border border-rose-500/30 px-3 py-2 text-xs text-rose-200">
                      Blocked by malware scan: {link.files.find((f) => f.scanStatus === "blocked")?.scanSummary || "Malware detected and files purged."}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      <QRCodeModal
        open={Boolean(qrLink)}
        onClose={() => setQrLink(null)}
        title={qrLink?.title || "Share Link"}
        subtitle="Scan this QR code on any device to open the secure download page."
        value={qrLink?.shareUrl || (qrLink ? `${typeof window !== "undefined" ? window.location.origin : ""}/d/${qrLink.token}` : "")}
      />
    </div>
  );
}
