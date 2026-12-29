import { Router } from "express";
import { z } from "zod";
import { config } from "../config.js";
import { getDb, type LinkRow } from "../db.js";
import { hashIp, randomId } from "../crypto.js";
import { checkHashReputation, getScannerCapabilities } from "../scanner/index.js";
import { requireAuth, type AuthedRequest } from "../auth.js";

const router = Router();

// Transparent reporting of active security & storage integrations
router.get("/status", (_req, res) => {
  res.json({
    scanner: getScannerCapabilities(),
    storageProvider: config.storage.provider,
    googleOAuthEnabled: config.google.enabled,
    encryption: {
      inTransit: "TLS/HTTPS + WebRTC DTLS 1.3/1.2",
      p2pEnvelope: "ECDH P-256 + AES-256-GCM (with 6-digit SAS verification)",
      atRest: "AES-256-GCM per-file random IV",
    },
  });
});

// Privacy-preserving SHA-256 reputation check (used by P2P receivers without uploading file bytes)
router.post("/hash-check", async (req, res) => {
  const schema = z.object({
    sha256: z.string().regex(/^[a-fA-F0-9]{64}$/, "Expected 64-character hex SHA-256 hash"),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid hash" });
    return;
  }
  const report = await checkHashReputation(parsed.data.sha256);
  res.json({ report });
});

// Report a suspicious link
router.post("/reports", (req, res) => {
  const schema = z.object({
    token: z.string().min(4).max(128),
    reason: z.enum(["malware", "phishing", "spam", "illegal", "other"]),
    details: z.string().trim().max(500).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Please select a valid report reason." });
    return;
  }

  const db = getDb();
  const link = db.prepare(`SELECT * FROM links WHERE token = ?`).get(parsed.data.token) as LinkRow | undefined;
  if (!link) {
    res.status(404).json({ error: "Link not found." });
    return;
  }

  const ipHash = hashIp(req.ip || req.socket.remoteAddress || "unknown");
  const existing = db
    .prepare(`SELECT id FROM reports WHERE link_id = ? AND reporter_ip_hash = ?`)
    .get(link.id, ipHash);

  if (existing) {
    res.json({ ok: true, message: "You have already reported this link. Thank you." });
    return;
  }

  db.prepare(
    `INSERT INTO reports (id, link_id, reporter_ip_hash, reason, details, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(randomId(12), link.id, ipHash, parsed.data.reason, parsed.data.details || "", Date.now());

  const newCount = link.report_count + 1;
  const shouldFlag = config.reports.autoFlagThreshold > 0 && newCount >= config.reports.autoFlagThreshold;

  db.prepare(
    `UPDATE links SET report_count = ?, status = CASE WHEN ? = 1 AND status = 'active' THEN 'flagged' ELSE status END WHERE id = ?`
  ).run(newCount, shouldFlag ? 1 : 0, link.id);

  res.status(201).json({
    ok: true,
    flagged: shouldFlag,
    message: shouldFlag
      ? "Report recorded. This link has been flagged for safety review."
      : "Report submitted. Thank you for helping keep transfers safe.",
  });
});

// Account-synced blocked senders (in addition to local P2P device blocklist)
router.get("/blocked", requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const rows = db
    .prepare(`SELECT id, blocked_sender_id as senderId, label, created_at as createdAt FROM blocked_senders WHERE user_id = ? ORDER BY created_at DESC`)
    .all(req.user!.id);
  res.json({ blocked: rows });
});

router.post("/blocked", requireAuth, (req: AuthedRequest, res) => {
  const schema = z.object({
    senderId: z.string().trim().min(2).max(128),
    label: z.string().trim().max(80).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid sender ID." });
    return;
  }
  const db = getDb();
  db.prepare(
    `INSERT INTO blocked_senders (id, user_id, blocked_sender_id, label, created_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(user_id, blocked_sender_id) DO UPDATE SET label = excluded.label`
  ).run(randomId(12), req.user!.id, parsed.data.senderId, parsed.data.label || "Blocked sender", Date.now());
  res.status(201).json({ ok: true });
});

router.delete("/blocked/:senderId", requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  db.prepare(`DELETE FROM blocked_senders WHERE user_id = ? AND blocked_sender_id = ?`).run(
    req.user!.id,
    String(req.params.senderId || "")
  );
  res.json({ ok: true });
});

export default router;
