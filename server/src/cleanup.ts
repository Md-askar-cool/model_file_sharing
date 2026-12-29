import { config } from "./config.js";
import { getDb, type LinkFileRow, type LinkRow } from "./db.js";
import { getStorage } from "./storage.js";

export async function deleteLinkFilesFromStorage(linkId: string): Promise<number> {
  const db = getDb();
  const storage = getStorage();
  const files = db
    .prepare(`SELECT * FROM link_files WHERE link_id = ?`)
    .all(linkId) as unknown as LinkFileRow[];

  let deleted = 0;
  for (const file of files) {
    try {
      await storage.deleteObject(file.storage_key);
      deleted++;
    } catch (err) {
      console.error(`[cleanup] Failed to delete object ${file.storage_key}:`, err);
    }
  }
  return deleted;
}

export async function cleanupExpiredAndConsumedLinks(): Promise<{ linksCleaned: number; filesDeleted: number }> {
  const db = getDb();
  const now = Date.now();

  const expiredLinks = db
    .prepare(
      `SELECT * FROM links
       WHERE deleted_at IS NULL
         AND (
           (status IN ('active', 'flagged') AND expires_at <= ?)
           OR (status = 'consumed' AND expires_at <= ?)
         )`
    )
    .all(now, now) as unknown as LinkRow[];

  // Also purge files immediately for consumed links or expired links that still have storage records
  const consumedLinks = db
    .prepare(
      `SELECT * FROM links
       WHERE deleted_at IS NULL AND status = 'consumed'`
    )
    .all() as unknown as LinkRow[];

  const toClean = new Map<string, LinkRow>();
  for (const l of expiredLinks) toClean.set(l.id, l);
  for (const l of consumedLinks) toClean.set(l.id, l);

  let filesDeleted = 0;
  for (const link of toClean.values()) {
    filesDeleted += await deleteLinkFilesFromStorage(link.id);
    const nextStatus = link.status === "consumed" ? "consumed" : "expired";
    db.prepare(
      `UPDATE links SET status = ?, deleted_at = ? WHERE id = ?`
    ).run(nextStatus, now, link.id);
  }

  // Cleanup expired sessions & oauth states
  db.prepare(`DELETE FROM sessions WHERE expires_at <= ?`).run(now);
  db.prepare(`DELETE FROM oauth_states WHERE expires_at <= ?`).run(now);

  return { linksCleaned: toClean.size, filesDeleted };
}

let cleanupTimer: NodeJS.Timeout | null = null;

export function startCleanupScheduler(): void {
  if (cleanupTimer) return;
  const run = async () => {
    try {
      const result = await cleanupExpiredAndConsumedLinks();
      if (result.linksCleaned > 0) {
        console.log(
          `[cleanup] Purged ${result.linksCleaned} expired/consumed link(s), removed ${result.filesDeleted} file(s).`
        );
      }
    } catch (err) {
      console.error("[cleanup] Scheduler error:", err);
    }
  };
  void run();
  cleanupTimer = setInterval(run, config.storage.cleanupIntervalMs);
  cleanupTimer.unref();
}

export function stopCleanupScheduler(): void {
  if (cleanupTimer) {
    clearInterval(cleanupTimer);
    cleanupTimer = null;
  }
}
