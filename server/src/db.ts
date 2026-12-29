import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";

export type ScanStatus = "pending" | "scanned" | "not_scanned" | "risky_type" | "blocked";
export type LinkStatus = "active" | "expired" | "consumed" | "deleted" | "blocked" | "flagged";

export interface UserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string | null;
  google_id: string | null;
  avatar_url: string | null;
  created_at: number;
}

export interface LinkRow {
  id: string;
  token: string;
  owner_id: string;
  title: string;
  password_hash: string | null;
  single_use: number;
  max_downloads: number | null;
  download_count: number;
  expires_at: number;
  status: LinkStatus;
  scan_status: ScanStatus;
  report_count: number;
  created_at: number;
  deleted_at: number | null;
}

export interface LinkFileRow {
  id: string;
  link_id: string;
  original_name: string;
  relative_path: string;
  mime_type: string;
  size_bytes: number;
  sha256: string;
  storage_key: string;
  iv_hex: string;
  auth_tag_hex: string;
  scan_status: ScanStatus;
  scan_engine: string;
  scan_summary: string;
  risky_reasons_json: string;
  created_at: number;
}

let dbInstance: DatabaseSync | null = null;

export function getDb(customPath?: string): DatabaseSync {
  if (dbInstance && !customPath) return dbInstance;
  const dbPath = customPath || config.sqlitePath;
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  initSchema(db);
  if (!customPath) dbInstance = db;
  return db;
}

export function initSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      password_hash TEXT,
      google_id TEXT UNIQUE,
      avatar_url TEXT,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

    CREATE TABLE IF NOT EXISTS oauth_states (
      state TEXT PRIMARY KEY,
      code_verifier TEXT NOT NULL,
      return_to TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS links (
      id TEXT PRIMARY KEY,
      token TEXT NOT NULL UNIQUE,
      owner_id TEXT NOT NULL,
      title TEXT NOT NULL,
      password_hash TEXT,
      single_use INTEGER NOT NULL DEFAULT 0,
      max_downloads INTEGER,
      download_count INTEGER NOT NULL DEFAULT 0,
      expires_at INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      scan_status TEXT NOT NULL DEFAULT 'pending',
      report_count INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      deleted_at INTEGER,
      FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_links_owner ON links(owner_id);
    CREATE INDEX IF NOT EXISTS idx_links_expires ON links(expires_at);

    CREATE TABLE IF NOT EXISTS link_files (
      id TEXT PRIMARY KEY,
      link_id TEXT NOT NULL,
      original_name TEXT NOT NULL,
      relative_path TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      storage_key TEXT NOT NULL,
      iv_hex TEXT NOT NULL,
      auth_tag_hex TEXT NOT NULL,
      scan_status TEXT NOT NULL DEFAULT 'pending',
      scan_engine TEXT NOT NULL DEFAULT 'pending',
      scan_summary TEXT NOT NULL DEFAULT 'Queued for malware scan',
      risky_reasons_json TEXT NOT NULL DEFAULT '[]',
      created_at INTEGER NOT NULL,
      FOREIGN KEY (link_id) REFERENCES links(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_link_files_link ON link_files(link_id);

    CREATE TABLE IF NOT EXISTS scan_cache (
      sha256 TEXT PRIMARY KEY,
      verdict TEXT NOT NULL,
      engine TEXT NOT NULL,
      summary TEXT NOT NULL,
      detections INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS reports (
      id TEXT PRIMARY KEY,
      link_id TEXT NOT NULL,
      reporter_ip_hash TEXT NOT NULL,
      reason TEXT NOT NULL,
      details TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      FOREIGN KEY (link_id) REFERENCES links(id) ON DELETE CASCADE
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_reports_unique ON reports(link_id, reporter_ip_hash);

    CREATE TABLE IF NOT EXISTS blocked_senders (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      blocked_sender_id TEXT NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_blocked_unique ON blocked_senders(user_id, blocked_sender_id);
  `);
}

export function closeDb(): void {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}
