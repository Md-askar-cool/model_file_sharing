import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getDb, closeDb } from "../db.js";
import { LocalEncryptedStorage } from "../storage.js";

describe("database & encrypted local storage", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bd-store-"));
  let dbHandle: ReturnType<typeof getDb> | null = null;

  after(() => {
    dbHandle?.close();
    closeDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("initializes schema and supports atomic link consumption", () => {
    const db = getDb(path.join(tmpDir, "test.sqlite"));
    dbHandle = db;
    const now = Date.now();
    db.prepare(
      `INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)`
    ).run("u1", "alice@example.com", "Alice", "salt:hash", now);

    db.prepare(
      `INSERT INTO links (
        id, token, owner_id, title, single_use, max_downloads, download_count, expires_at, status, scan_status, created_at
      ) VALUES (?, ?, ?, ?, 1, 1, 0, ?, 'active', 'scanned', ?)`
    ).run("l1", "tok1", "u1", "Single-use doc", now + 60_000, now);

    const first = db
      .prepare(
        `UPDATE links SET download_count = download_count + 1, status = 'consumed'
         WHERE id = 'l1' AND status = 'active' AND (single_use = 0 OR download_count < 1)`
      )
      .run();
    const second = db
      .prepare(
        `UPDATE links SET download_count = download_count + 1, status = 'consumed'
         WHERE id = 'l1' AND status = 'active' AND (single_use = 0 OR download_count < 1)`
      )
      .run();

    assert.equal(Number(first.changes), 1);
    assert.equal(Number(second.changes), 0);
  });

  it("encrypts files at rest on disk and decrypts identically", async () => {
    const storage = new LocalEncryptedStorage(path.join(tmpDir, "storage"));
    const src = path.join(tmpDir, "plain.bin");
    const payload = Buffer.from("Zero-knowledge style encrypted blob test 1234567890");
    fs.writeFileSync(src, payload);

    const meta = await storage.putEncryptedFile("link1/file1.enc", src);
    const rawDisk = fs.readFileSync(path.join(tmpDir, "storage", "link1/file1.enc"));
    assert.notDeepEqual(rawDisk, payload);

    const stream = await storage.getDecryptedStream(meta.storageKey, meta.ivHex, meta.authTagHex);
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    assert.deepEqual(Buffer.concat(chunks), payload);

    await storage.deleteObject(meta.storageKey);
    assert.equal(fs.existsSync(path.join(tmpDir, "storage", "link1/file1.enc")), false);
  });
});
