import dotenv from "dotenv";
import path from "node:path";
import crypto from "node:crypto";

dotenv.config({ path: path.resolve(process.cwd(), ".env") });
dotenv.config({ path: path.resolve(process.cwd(), "../.env") });

function parseBool(value: string | undefined, fallback = false): boolean {
  if (value === undefined || value === "") return fallback;
  return value === "1" || value.toLowerCase() === "true" || value.toLowerCase() === "yes";
}

function parseIntVal(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

const isProd = process.env.NODE_ENV === "production";

function resolveEncryptionKey(): Buffer {
  const raw = process.env.FILE_ENCRYPTION_KEY?.trim();
  if (raw && /^[0-9a-fA-F]{64}$/.test(raw)) {
    return Buffer.from(raw, "hex");
  }
  if (isProd) {
    throw new Error("FILE_ENCRYPTION_KEY must be a 64-character hex string (32 bytes) in production.");
  }
  // Deterministic dev fallback so encrypted files stay readable across dev restarts.
  return crypto.createHash("sha256").update(raw || "beamdrop-dev-file-key").digest();
}

function resolveSessionSecret(): string {
  const raw = process.env.SESSION_SECRET?.trim();
  if (raw && raw.length >= 24) return raw;
  if (isProd) {
    throw new Error("SESSION_SECRET must be at least 24 characters in production.");
  }
  return "beamdrop-dev-session-secret-not-for-production-use";
}

export const config = {
  port: parseIntVal(process.env.PORT, 4000),
  nodeEnv: process.env.NODE_ENV || "development",
  isProd,
  appUrl: (process.env.APP_URL || "http://localhost:3000").replace(/\/$/, ""),
  apiUrl: (process.env.API_URL || "http://localhost:4000").replace(/\/$/, ""),
  corsOrigins: (process.env.CORS_ORIGINS || "http://localhost:3000,http://127.0.0.1:3000")
    .split(",")
    .map((s) => s.trim().replace(/\/$/, ""))
    .filter(Boolean),
  trustProxy: parseIntVal(process.env.TRUST_PROXY, 0),

  sessionSecret: resolveSessionSecret(),
  fileEncryptionKey: resolveEncryptionKey(),
  sessionTtlMs: 7 * 24 * 60 * 60 * 1000, // 7 days

  sqlitePath: path.resolve(process.cwd(), process.env.SQLITE_PATH || "./data/beamdrop.sqlite"),

  google: {
    clientId: process.env.GOOGLE_CLIENT_ID?.trim() || "",
    clientSecret: process.env.GOOGLE_CLIENT_SECRET?.trim() || "",
    redirectUri:
      process.env.GOOGLE_REDIRECT_URI?.trim() ||
      `${(process.env.API_URL || "http://localhost:4000").replace(/\/$/, "")}/api/auth/google/callback`,
    get enabled() {
      return Boolean(this.clientId && this.clientSecret);
    },
  },

  storage: {
    provider: (process.env.STORAGE_PROVIDER || "local").toLowerCase() === "s3" ? "s3" : "local",
    localDir: path.resolve(process.cwd(), process.env.LOCAL_STORAGE_DIR || "./data/storage"),
    maxUploadSizeBytes: parseIntVal(process.env.MAX_UPLOAD_SIZE_BYTES, 500 * 1024 * 1024),
    maxFilesPerLink: parseIntVal(process.env.MAX_FILES_PER_LINK, 25),
    cleanupIntervalMs: Math.max(10_000, parseIntVal(process.env.CLEANUP_INTERVAL_MS, 60_000)),
    s3: {
      bucket: process.env.S3_BUCKET?.trim() || "",
      region: process.env.S3_REGION?.trim() || "auto",
      endpoint: process.env.S3_ENDPOINT?.trim() || "",
      accessKeyId: process.env.S3_ACCESS_KEY_ID?.trim() || "",
      secretAccessKey: process.env.S3_SECRET_ACCESS_KEY?.trim() || "",
      forcePathStyle: parseBool(process.env.S3_FORCE_PATH_STYLE, false),
      prefix: (process.env.S3_PREFIX || "beamdrop/").replace(/^\/+/, ""),
    },
  },

  scanner: {
    requireExternalAv: parseBool(process.env.REQUIRE_EXTERNAL_AV_SCAN, false),
    clamav: {
      host: process.env.CLAMAV_HOST?.trim() || "",
      port: parseIntVal(process.env.CLAMAV_PORT, 3310),
      timeoutMs: parseIntVal(process.env.CLAMAV_TIMEOUT_MS, 30_000),
      get enabled() {
        return Boolean(this.host);
      },
    },
    virustotal: {
      apiKey: process.env.VIRUSTOTAL_API_KEY?.trim() || "",
      uploadUnknown: parseBool(process.env.VIRUSTOTAL_UPLOAD_UNKNOWN, false),
      blockThreshold: Math.max(1, parseIntVal(process.env.VIRUSTOTAL_BLOCK_THRESHOLD, 1)),
      pollTimeoutMs: parseIntVal(process.env.VIRUSTOTAL_POLL_TIMEOUT_MS, 45_000),
      get enabled() {
        return Boolean(this.apiKey);
      },
    },
  },

  reports: {
    autoFlagThreshold: parseIntVal(process.env.REPORT_AUTO_FLAG_THRESHOLD, 3),
  },
} as const;
