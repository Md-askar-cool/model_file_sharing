import { Router } from "express";
import multer from "multer";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import archiver from "archiver";
import { z } from "zod";
import { config } from "../config.js";
import { getDb, type LinkFileRow, type LinkRow } from "../db.js";
import { hashPassword, randomId, randomToken, sha256File, verifyPassword } from "../crypto.js";
import { requireAuth, type AuthedRequest } from "../auth.js";
import { getStorage } from "../storage.js";
import { aggregateLinkScanStatus, scanFile } from "../scanner/index.js";
import { deleteLinkFilesFromStorage } from "../cleanup.js";

const router = Router();

const tempDir = path.join(os.tmpdir(), "beamdrop-uploads");
fs.mkdirSync(tempDir, { recursive: true });

const upload = multer({
  dest: tempDir,
  limits: {
    fileSize: config.storage.maxUploadSizeBytes,
    files: config.storage.maxFilesPerLink,
  },
});

const EXPIRY_PRESETS_MS: Record<string, number> = {
  "15m": 15 * 60 * 1000,
  "1h": 60 * 60 * 1000,
  "6h": 6 * 60 * 60 * 1000,
  "24h": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
  "30d": 30 * 24 * 60 * 60 * 1000,
};

function sanitizeFileName(raw: string): string {
  const base = path.basename(raw.replace(/\\/g, "/")).replace(/[\r\n\0]/g, "_").trim();
  return base || "file";
}

function sanitizeRelativePath(raw: string): string {
  const cleaned = raw
    .replace(/\\/g, "/")
    .split("/")
    .filter((seg) => seg && seg !== "." && seg !== "..")
    .join("/");
  return cleaned || "file";
}

function formatLinkResponse(link: LinkRow, files: LinkFileRow[], includeOwnerFields = false) {
  const totalBytes = files.reduce((acc, f) => acc + f.size_bytes, 0);
  return {
    id: link.id,
    token: link.token,
    shareUrl: `${config.appUrl}/d/${link.token}`,
    title: link.title,
    hasPassword: Boolean(link.password_hash),
    singleUse: Boolean(link.single_use),
    maxDownloads: link.max_downloads,
    downloadCount: link.download_count,
    expiresAt: link.expires_at,
    status: link.status,
    scanStatus: link.scan_status,
    totalBytes,
    fileCount: files.length,
    createdAt: link.created_at,
    ...(includeOwnerFields ? { reportCount: link.report_count } : {}),
    files: files.map((f) => ({
      id: f.id,
      name: f.original_name,
      relativePath: f.relative_path,
      mimeType: f.mime_type,
      sizeBytes: f.size_bytes,
      sha256: f.sha256,
      scanStatus: f.scan_status,
      scanEngine: f.scan_engine,
      scanSummary: f.scan_summary,
      riskyReasons: JSON.parse(f.risky_reasons_json || "[]") as string[],
    })),
  };
}

function getEffectiveLink(token: string): { link: LinkRow; files: LinkFileRow[] } | null {
  const db = getDb();
  const link = db.prepare(`SELECT * FROM links WHERE token = ?`).get(token) as LinkRow | undefined;
  if (!link) return null;

  // Lazy expiry transition
  if ((link.status === "active" || link.status === "flagged") && link.expires_at <= Date.now()) {
    db.prepare(`UPDATE links SET status = 'expired' WHERE id = ?`).run(link.id);
    link.status = "expired";
  }

  const files = db
    .prepare(`SELECT * FROM link_files WHERE link_id = ? ORDER BY created_at ASC`)
    .all(link.id) as unknown as LinkFileRow[];
  return { link, files };
}

// Create a new encrypted long-distance link transfer (sign-in required)
router.post("/", requireAuth, upload.array("files", config.storage.maxFilesPerLink), async (req: AuthedRequest, res) => {
  const uploaded = (req.files as Express.Multer.File[] | undefined) || [];
  const cleanupTemp = async () => {
    await Promise.all(
      uploaded.map((f) => fs.promises.unlink(f.path).catch(() => undefined))
    );
  };

  if (uploaded.length === 0) {
    res.status(400).json({ error: "Please attach at least one file to upload." });
    return;
  }

  const schema = z.object({
    title: z.string().trim().max(120).optional(),
    expiresIn: z.string().optional(),
    expiresAt: z.string().optional(),
    password: z.string().max(128).optional(),
    singleUse: z.union([z.boolean(), z.string()]).optional(),
    maxDownloads: z.union([z.number(), z.string()]).optional(),
    relativePaths: z.string().optional(),
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    await cleanupTemp();
    res.status(400).json({ error: "Invalid link settings." });
    return;
  }

  const now = Date.now();
  let expiresAt = now + EXPIRY_PRESETS_MS["24h"];
  if (parsed.data.expiresIn && EXPIRY_PRESETS_MS[parsed.data.expiresIn]) {
    expiresAt = now + EXPIRY_PRESETS_MS[parsed.data.expiresIn];
  } else if (parsed.data.expiresAt) {
    const customTs = new Date(parsed.data.expiresAt).getTime();
    if (Number.isFinite(customTs) && customTs > now + 60_000 && customTs <= now + 30 * 24 * 60 * 60 * 1000) {
      expiresAt = customTs;
    }
  }

  const singleUse = parsed.data.singleUse === true || parsed.data.singleUse === "true" || parsed.data.singleUse === "1";
  let maxDownloads: number | null = singleUse ? 1 : null;
  if (!singleUse && parsed.data.maxDownloads !== undefined && parsed.data.maxDownloads !== "") {
    const n = Number(parsed.data.maxDownloads);
    if (Number.isInteger(n) && n >= 1 && n <= 10_000) {
      maxDownloads = n;
    }
  }

  let relativePaths: string[] = [];
  if (parsed.data.relativePaths) {
    try {
      const arr = JSON.parse(parsed.data.relativePaths);
      if (Array.isArray(arr)) relativePaths = arr.map((x) => String(x));
    } catch {
      relativePaths = [];
    }
  }

  const passwordRaw = parsed.data.password?.trim() || "";
  const passwordHash = passwordRaw ? await hashPassword(passwordRaw) : null;

  const linkId = randomId(12);
  const token = randomToken(16);
  const title =
    parsed.data.title?.trim() ||
    (uploaded.length === 1 ? sanitizeFileName(uploaded[0].originalname) : `${uploaded.length} shared files`);

  const db = getDb();
  const storage = getStorage();

  db.prepare(
    `INSERT INTO links (
      id, token, owner_id, title, password_hash, single_use, max_downloads,
      download_count, expires_at, status, scan_status, report_count, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 'active', 'pending', 0, ?)`
  ).run(linkId, token, req.user!.id, title, passwordHash, singleUse ? 1 : 0, maxDownloads, expiresAt, now);

  const insertedFiles: Array<{ fileId: string; tempPath: string; originalName: string; sha256: string }> = [];

  try {
    for (let i = 0; i < uploaded.length; i++) {
      const f = uploaded[i];
      const fileId = randomId(12);
      const originalName = sanitizeFileName(f.originalname);
      const relPath = sanitizeRelativePath(relativePaths[i] || originalName);
      const sha256 = await sha256File(f.path);
      const storageKey = `${linkId}/${fileId}.enc`;

      const stored = await storage.putEncryptedFile(storageKey, f.path);

      db.prepare(
        `INSERT INTO link_files (
          id, link_id, original_name, relative_path, mime_type, size_bytes, sha256,
          storage_key, iv_hex, auth_tag_hex, scan_status, scan_engine, scan_summary, risky_reasons_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 'pending', 'Queued for malware scan', '[]', ?)`
      ).run(
        fileId,
        linkId,
        originalName,
        relPath,
        f.mimetype || "application/octet-stream",
        f.size,
        sha256,
        stored.storageKey,
        stored.ivHex,
        stored.authTagHex,
        now
      );

      insertedFiles.push({ fileId, tempPath: f.path, originalName, sha256 });
    }

    // Run mandatory malware scan BEFORE link can be downloaded.
    // Scan synchronously here so callers immediately see verdict; temp files are deleted right after.
    const statuses: LinkFileRow["scan_status"][] = [];
    for (const item of insertedFiles) {
      const report = await scanFile(item.tempPath, item.originalName, item.sha256);
      statuses.push(report.status);

      if (report.status === "blocked") {
        // Quarantine & immediately purge infected file from encrypted storage
        const row = db.prepare(`SELECT storage_key FROM link_files WHERE id = ?`).get(item.fileId) as {
          storage_key: string;
        };
        if (row) {
          await storage.deleteObject(row.storage_key).catch(() => undefined);
        }
      }

      db.prepare(
        `UPDATE link_files
         SET scan_status = ?, scan_engine = ?, scan_summary = ?, risky_reasons_json = ?
         WHERE id = ?`
      ).run(report.status, report.engine, report.summary, JSON.stringify(report.riskyReasons), item.fileId);
    }

    const overallScan = aggregateLinkScanStatus(statuses);
    const linkStatus = overallScan === "blocked" ? "blocked" : "active";
    db.prepare(`UPDATE links SET scan_status = ?, status = ? WHERE id = ?`).run(overallScan, linkStatus, linkId);

    if (overallScan === "blocked") {
      await deleteLinkFilesFromStorage(linkId);
    }

    const link = db.prepare(`SELECT * FROM links WHERE id = ?`).get(linkId) as unknown as LinkRow;
    const files = db.prepare(`SELECT * FROM link_files WHERE link_id = ?`).all(linkId) as unknown as LinkFileRow[];

    await cleanupTemp();

    res.status(201).json({ link: formatLinkResponse(link, files, true) });
  } catch (err) {
    await cleanupTemp();
    await deleteLinkFilesFromStorage(linkId).catch(() => undefined);
    db.prepare(`DELETE FROM links WHERE id = ?`).run(linkId);
    console.error("[links] Upload failed:", err);
    res.status(500).json({ error: "Failed to store uploaded files securely." });
  }
});

// List owner's links
router.get("/", requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const links = db
    .prepare(`SELECT * FROM links WHERE owner_id = ? AND deleted_at IS NULL ORDER BY created_at DESC`)
    .all(req.user!.id) as unknown as LinkRow[];

  const now = Date.now();
  const payload = links.map((link) => {
    if ((link.status === "active" || link.status === "flagged") && link.expires_at <= now) {
      db.prepare(`UPDATE links SET status = 'expired' WHERE id = ?`).run(link.id);
      link.status = "expired";
    }
    const files = db
      .prepare(`SELECT * FROM link_files WHERE link_id = ? ORDER BY created_at ASC`)
      .all(link.id) as unknown as LinkFileRow[];
    return formatLinkResponse(link, files, true);
  });

  res.json({ links: payload });
});

// Delete a link at any time (owner only)
router.delete("/:id", requireAuth, async (req: AuthedRequest, res) => {
  const db = getDb();
  const linkId = String(req.params.id || "");
  const link = db
    .prepare(`SELECT * FROM links WHERE id = ? AND owner_id = ?`)
    .get(linkId, req.user!.id) as LinkRow | undefined;

  if (!link) {
    res.status(404).json({ error: "Link not found." });
    return;
  }

  await deleteLinkFilesFromStorage(link.id);
  db.prepare(`UPDATE links SET status = 'deleted', deleted_at = ? WHERE id = ?`).run(Date.now(), link.id);
  res.json({ ok: true });
});

// Public metadata for recipient download page
router.get("/public/:token", (req, res) => {
  const found = getEffectiveLink(String(req.params.token || ""));
  if (!found || found.link.status === "deleted") {
    res.status(404).json({ error: "This link does not exist or has been deleted." });
    return;
  }
  const { link, files } = found;
  res.json({
    link: {
      token: link.token,
      title: link.title,
      hasPassword: Boolean(link.password_hash),
      singleUse: Boolean(link.single_use),
      maxDownloads: link.max_downloads,
      downloadCount: link.download_count,
      expiresAt: link.expires_at,
      status: link.status,
      scanStatus: link.scan_status,
      totalBytes: files.reduce((a, f) => a + f.size_bytes, 0),
      fileCount: files.length,
      createdAt: link.created_at,
      ownerId: link.owner_id,
      // Do not expose raw file names if password-protected until unlocked
      files: link.password_hash
        ? files.map((f) => ({
            id: f.id,
            name: "Protected file",
            sizeBytes: f.size_bytes,
            scanStatus: f.scan_status,
            scanEngine: f.scan_engine,
            scanSummary: f.scan_summary,
            riskyReasons: [],
          }))
        : files.map((f) => ({
            id: f.id,
            name: f.original_name,
            relativePath: f.relative_path,
            mimeType: f.mime_type,
            sizeBytes: f.size_bytes,
            sha256: f.sha256,
            scanStatus: f.scan_status,
            scanEngine: f.scan_engine,
            scanSummary: f.scan_summary,
            riskyReasons: JSON.parse(f.risky_reasons_json || "[]") as string[],
          })),
    },
  });
});

// Verify password & reveal file list
router.post("/public/:token/unlock", async (req, res) => {
  const found = getEffectiveLink(String(req.params.token || ""));
  if (!found || found.link.status === "deleted") {
    res.status(404).json({ error: "This link does not exist or has been deleted." });
    return;
  }
  const { link, files } = found;
  if (link.password_hash) {
    const pw = typeof req.body?.password === "string" ? req.body.password : "";
    const ok = await verifyPassword(pw, link.password_hash);
    if (!ok) {
      res.status(401).json({ error: "Incorrect password." });
      return;
    }
  }
  res.json({ link: formatLinkResponse(link, files, false) });
});

// Download all files (single file direct stream, multiple files as ZIP) or specific file via ?fileId=...
router.post("/public/:token/download", async (req, res) => {
  const found = getEffectiveLink(String(req.params.token || ""));
  if (!found || found.link.status === "deleted") {
    res.status(404).json({ error: "This link does not exist or has been deleted." });
    return;
  }

  const { link, files } = found;
  if (link.status === "expired") {
    res.status(410).json({ error: "This link has expired and its files have been removed." });
    return;
  }
  if (link.status === "consumed") {
    res.status(410).json({ error: "This single-use link has already been downloaded and purged." });
    return;
  }
  if (link.status === "blocked" || link.scan_status === "blocked") {
    res.status(403).json({ error: "Download blocked: malware was detected in this transfer." });
    return;
  }
  if (link.scan_status === "pending") {
    res.status(423).json({ error: "Files are still being scanned for malware. Please wait a moment." });
    return;
  }
  if (config.scanner.requireExternalAv && link.scan_status === "not_scanned") {
    res.status(423).json({ error: "Strict security mode requires external antivirus verification before download." });
    return;
  }

  // Verify password if protected
  if (link.password_hash) {
    const pw = typeof req.body?.password === "string" ? req.body.password : "";
    const ok = await verifyPassword(pw, link.password_hash);
    if (!ok) {
      res.status(401).json({ error: "Incorrect password." });
      return;
    }
  }

  // Check risky / not_scanned acknowledgement
  if ((link.scan_status === "risky_type" || link.scan_status === "not_scanned") && req.body?.acknowledgeRisk !== true) {
    res.status(409).json({
      error:
        link.scan_status === "risky_type"
          ? "Confirm you trust this risky file type before downloading."
          : "Confirm you wish to download a file that was not scanned by an external antivirus.",
      requiresAcknowledgement: true,
      scanStatus: link.scan_status,
    });
    return;
  }

  const requestedFileId = typeof req.body?.fileId === "string" ? req.body.fileId : null;
  const targetFiles = requestedFileId ? files.filter((f) => f.id === requestedFileId) : files;
  if (targetFiles.length === 0) {
    res.status(404).json({ error: "File not found in this link." });
    return;
  }

  // Atomic conditional increment so concurrent downloads cannot bypass single-use or max_downloads
  const db = getDb();
  const updateResult = db
    .prepare(
      `UPDATE links
       SET download_count = download_count + 1,
           status = CASE
             WHEN (single_use = 1 AND download_count + 1 >= 1)
               OR (max_downloads IS NOT NULL AND download_count + 1 >= max_downloads)
             THEN 'consumed'
             ELSE status
           END
       WHERE id = ?
         AND status IN ('active', 'flagged')
         AND expires_at > ?
         AND (single_use = 0 OR download_count < 1)
         AND (max_downloads IS NULL OR download_count < max_downloads)`
    )
    .run(link.id, Date.now());

  if (Number(updateResult.changes) === 0) {
    res.status(410).json({ error: "This link is no longer available for download." });
    return;
  }

  const updated = db.prepare(`SELECT status FROM links WHERE id = ?`).get(link.id) as { status: string };
  const shouldPurgeAfter = updated.status === "consumed";
  const storage = getStorage();

  try {
    if (targetFiles.length === 1) {
      const file = targetFiles[0];
      const stream = await storage.getDecryptedStream(file.storage_key, file.iv_hex, file.auth_tag_hex);
      const safeDownloadName = file.original_name.replace(/["\\\r\n]/g, "_");
      res.setHeader("Content-Type", file.mime_type || "application/octet-stream");
      res.setHeader("Content-Disposition", `attachment; filename="${safeDownloadName}"`);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("X-BeamDrop-Scan-Status", file.scan_status);

      stream.on("end", () => {
        if (shouldPurgeAfter) {
          void deleteLinkFilesFromStorage(link.id);
        }
      });
      stream.on("error", (err) => {
        console.error("[download] Stream error:", err);
        if (!res.headersSent) res.status(500).end("Download stream error");
        else res.end();
      });
      stream.pipe(res);
      return;
    }

    // Multiple files: stream as ZIP without buffering entire archive in RAM
    const zipName = `${link.title.replace(/[^a-zA-Z0-9._-]+/g, "_") || "beamdrop-files"}.zip`;
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename="${zipName}"`);
    res.setHeader("X-Content-Type-Options", "nosniff");

    const archive = archiver("zip", { zlib: { level: 5 } });
    archive.on("error", (err) => {
      console.error("[download] ZIP archive error:", err);
      res.end();
    });
    archive.on("end", () => {
      if (shouldPurgeAfter) {
        void deleteLinkFilesFromStorage(link.id);
      }
    });
    archive.pipe(res);

    for (const file of targetFiles) {
      const stream = await storage.getDecryptedStream(file.storage_key, file.iv_hex, file.auth_tag_hex);
      archive.append(stream, { name: file.relative_path || file.original_name });
    }
    await archive.finalize();
  } catch (err) {
    console.error("[download] Failed to decrypt/stream:", err);
    if (!res.headersSent) {
      res.status(500).json({ error: "Failed to retrieve encrypted file." });
    }
  }
});

export default router;
