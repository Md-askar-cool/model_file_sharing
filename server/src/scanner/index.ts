import { config } from "../config.js";
import { getDb, type ScanStatus } from "../db.js";
import { inspectFileLocally } from "./local.js";
import { scanWithClamAv } from "./clamav.js";
import { lookupVirusTotalHash, uploadAndScanWithVirusTotal } from "./virustotal.js";

export interface ScanReport {
  status: ScanStatus;
  engine: string;
  summary: string;
  riskyReasons: string[];
  detections: number;
  externalAvChecked: boolean;
}

const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

export function getScannerCapabilities() {
  return {
    localHeuristics: true,
    clamavEnabled: config.scanner.clamav.enabled,
    virustotalEnabled: config.scanner.virustotal.enabled,
    virustotalUploadUnknown: config.scanner.virustotal.uploadUnknown,
    requireExternalAv: config.scanner.requireExternalAv,
  };
}

function getCachedScan(sha256: string) {
  const db = getDb();
  const row = db
    .prepare(`SELECT * FROM scan_cache WHERE sha256 = ? AND updated_at > ?`)
    .get(sha256, Date.now() - CACHE_TTL_MS) as
    | { verdict: string; engine: string; summary: string; detections: number }
    | undefined;
  return row ?? null;
}

function setCachedScan(sha256: string, verdict: string, engine: string, summary: string, detections: number) {
  const db = getDb();
  db.prepare(
    `INSERT INTO scan_cache (sha256, verdict, engine, summary, detections, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(sha256) DO UPDATE SET
       verdict = excluded.verdict,
       engine = excluded.engine,
       summary = excluded.summary,
       detections = excluded.detections,
       updated_at = excluded.updated_at`
  ).run(sha256, verdict, engine, summary, detections, Date.now());
}

export async function scanFile(
  filePath: string,
  originalName: string,
  sha256: string
): Promise<ScanReport> {
  // 1. Always run fast local static inspection (extensions, double ext, magic bytes, EICAR, heuristics, zip check)
  const local = await inspectFileLocally(filePath, originalName);
  const reasons = [...local.reasons];

  if (local.isMalware) {
    setCachedScan(sha256, "blocked", "local-heuristics", local.summary, 1);
    return {
      status: "blocked",
      engine: "local-heuristics",
      summary: local.summary,
      riskyReasons: reasons,
      detections: 1,
      externalAvChecked: false,
    };
  }

  // 2. Check recent external AV cache for identical SHA-256
  const cached = getCachedScan(sha256);
  if (cached && cached.verdict === "blocked") {
    return {
      status: "blocked",
      engine: `${cached.engine} (cached)`,
      summary: cached.summary,
      riskyReasons: [...reasons, cached.summary],
      detections: cached.detections,
      externalAvChecked: cached.engine !== "local-heuristics",
    };
  }

  const enginesChecked: string[] = ["local-heuristics"];
  let externalAvChecked = false;

  // 3. ClamAV real-time daemon scan (if configured)
  if (config.scanner.clamav.enabled) {
    const clam = await scanWithClamAv(filePath);
    if (clam.status === "infected") {
      setCachedScan(sha256, "blocked", "clamav", clam.detail, 1);
      return {
        status: "blocked",
        engine: "clamav",
        summary: clam.detail,
        riskyReasons: [...reasons, clam.detail],
        detections: 1,
        externalAvChecked: true,
      };
    }
    if (clam.status === "clean") {
      enginesChecked.push("clamav");
      externalAvChecked = true;
    } else {
      reasons.push(clam.detail);
    }
  }

  // 4. VirusTotal API v3 hash lookup (+ optional upload if configured)
  if (config.scanner.virustotal.enabled) {
    let vt = await lookupVirusTotalHash(sha256);
    if (vt.status === "not_found" && config.scanner.virustotal.uploadUnknown) {
      vt = await uploadAndScanWithVirusTotal(filePath, originalName);
    }
    if (vt.status === "infected") {
      setCachedScan(sha256, "blocked", "virustotal", vt.detail, vt.detections);
      return {
        status: "blocked",
        engine: "virustotal",
        summary: vt.detail,
        riskyReasons: [...reasons, vt.detail],
        detections: vt.detections,
        externalAvChecked: true,
      };
    }
    if (vt.status === "clean") {
      enginesChecked.push("virustotal");
      externalAvChecked = true;
    }
  }

  if (local.isRiskyType) {
    const engineLabel = enginesChecked.join("+");
    return {
      status: "risky_type",
      engine: engineLabel,
      summary: local.summary,
      riskyReasons: reasons,
      detections: 0,
      externalAvChecked,
    };
  }

  if (externalAvChecked) {
    const engineLabel = enginesChecked.join("+");
    const summary = `Clean — verified by ${engineLabel}.`;
    setCachedScan(sha256, "scanned", engineLabel, summary, 0);
    return {
      status: "scanned",
      engine: engineLabel,
      summary,
      riskyReasons: reasons,
      detections: 0,
      externalAvChecked: true,
    };
  }

  // Honest labeling: local heuristics ran, external AV engines not configured/unavailable
  const summary = config.scanner.clamav.enabled || config.scanner.virustotal.enabled
    ? "External antivirus temporarily unavailable. Local checks passed."
    : "Local checks passed. External antivirus (ClamAV / VirusTotal) is not configured.";

  return {
    status: "not_scanned",
    engine: "local-heuristics",
    summary,
    riskyReasons: reasons,
    detections: 0,
    externalAvChecked: false,
  };
}

export async function checkHashReputation(sha256: string): Promise<ScanReport> {
  const normalized = sha256.trim().toLowerCase();
  const cached = getCachedScan(normalized);
  if (cached) {
    return {
      status: cached.verdict === "blocked" ? "blocked" : cached.verdict === "scanned" ? "scanned" : "not_scanned",
      engine: `${cached.engine} (cached)`,
      summary: cached.summary,
      riskyReasons: cached.verdict === "blocked" ? [cached.summary] : [],
      detections: cached.detections,
      externalAvChecked: cached.engine !== "local-heuristics",
    };
  }

  if (config.scanner.virustotal.enabled) {
    const vt = await lookupVirusTotalHash(normalized);
    if (vt.status === "infected") {
      setCachedScan(normalized, "blocked", "virustotal", vt.detail, vt.detections);
      return {
        status: "blocked",
        engine: "virustotal",
        summary: vt.detail,
        riskyReasons: [vt.detail],
        detections: vt.detections,
        externalAvChecked: true,
      };
    }
    if (vt.status === "clean") {
      setCachedScan(normalized, "scanned", "virustotal", vt.detail, 0);
      return {
        status: "scanned",
        engine: "virustotal",
        summary: vt.detail,
        riskyReasons: [],
        detections: 0,
        externalAvChecked: true,
      };
    }
    return {
      status: "not_scanned",
      engine: "virustotal",
      summary: vt.detail,
      riskyReasons: [],
      detections: 0,
      externalAvChecked: false,
    };
  }

  return {
    status: "not_scanned",
    engine: "none",
    summary: "No cloud reputation scanner configured (set VIRUSTOTAL_API_KEY).",
    riskyReasons: [],
    detections: 0,
    externalAvChecked: false,
  };
}

export function aggregateLinkScanStatus(statuses: ScanStatus[]): ScanStatus {
  if (statuses.length === 0) return "pending";
  if (statuses.includes("blocked")) return "blocked";
  if (statuses.includes("pending")) return "pending";
  if (statuses.includes("risky_type")) return "risky_type";
  if (statuses.includes("not_scanned")) return "not_scanned";
  return "scanned";
}
