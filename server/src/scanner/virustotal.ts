import fs from "node:fs";
import path from "node:path";
import { config } from "../config.js";

export interface VirusTotalResult {
  status: "clean" | "infected" | "not_found" | "unavailable";
  detections: number;
  totalEngines: number;
  detail: string;
}

const VT_BASE = "https://www.virustotal.com/api/v3";

function evaluateStats(stats: Record<string, number> | undefined): VirusTotalResult {
  const malicious = Number(stats?.malicious || 0);
  const suspicious = Number(stats?.suspicious || 0);
  const harmless = Number(stats?.harmless || 0);
  const undetected = Number(stats?.undetected || 0);
  const totalEngines = malicious + suspicious + harmless + undetected;
  const detections = malicious + suspicious;

  if (malicious >= config.scanner.virustotal.blockThreshold) {
    return {
      status: "infected",
      detections,
      totalEngines,
      detail: `VirusTotal flagged this file (${malicious} malicious, ${suspicious} suspicious of ${totalEngines} engines).`,
    };
  }
  if (suspicious > 0) {
    return {
      status: "infected",
      detections,
      totalEngines,
      detail: `VirusTotal reported ${suspicious} suspicious engine warning(s) of ${totalEngines} engines.`,
    };
  }
  return {
    status: "clean",
    detections: 0,
    totalEngines,
    detail: `VirusTotal clean (${totalEngines} engines checked).`,
  };
}

export async function lookupVirusTotalHash(sha256: string): Promise<VirusTotalResult> {
  if (!config.scanner.virustotal.enabled) {
    return {
      status: "unavailable",
      detections: 0,
      totalEngines: 0,
      detail: "VirusTotal API key is not configured (set VIRUSTOTAL_API_KEY).",
    };
  }

  try {
    const res = await fetch(`${VT_BASE}/files/${encodeURIComponent(sha256)}`, {
      headers: {
        "x-apikey": config.scanner.virustotal.apiKey,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(15_000),
    });

    if (res.status === 404) {
      return {
        status: "not_found",
        detections: 0,
        totalEngines: 0,
        detail: "File hash not previously seen by VirusTotal.",
      };
    }

    if (!res.ok) {
      return {
        status: "unavailable",
        detections: 0,
        totalEngines: 0,
        detail: `VirusTotal lookup failed (HTTP ${res.status}).`,
      };
    }

    const json = (await res.json()) as {
      data?: { attributes?: { last_analysis_stats?: Record<string, number> } };
    };
    return evaluateStats(json.data?.attributes?.last_analysis_stats);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      status: "unavailable",
      detections: 0,
      totalEngines: 0,
      detail: `VirusTotal error: ${msg}`,
    };
  }
}

export async function uploadAndScanWithVirusTotal(
  filePath: string,
  originalName: string
): Promise<VirusTotalResult> {
  if (!config.scanner.virustotal.enabled) {
    return {
      status: "unavailable",
      detections: 0,
      totalEngines: 0,
      detail: "VirusTotal API key is not configured.",
    };
  }

  const stat = await fs.promises.stat(filePath);
  if (stat.size > 32 * 1024 * 1024) {
    return {
      status: "unavailable",
      detections: 0,
      totalEngines: 0,
      detail: "File exceeds VirusTotal 32 MB direct upload limit.",
    };
  }

  try {
    const fileBuf = await fs.promises.readFile(filePath);
    const form = new FormData();
    form.append("file", new Blob([fileBuf]), path.basename(originalName));

    const uploadRes = await fetch(`${VT_BASE}/files`, {
      method: "POST",
      headers: {
        "x-apikey": config.scanner.virustotal.apiKey,
      },
      body: form,
      signal: AbortSignal.timeout(30_000),
    });

    if (!uploadRes.ok) {
      return {
        status: "unavailable",
        detections: 0,
        totalEngines: 0,
        detail: `VirusTotal upload failed (HTTP ${uploadRes.status}).`,
      };
    }

    const uploadJson = (await uploadRes.json()) as { data?: { id?: string } };
    const analysisId = uploadJson.data?.id;
    if (!analysisId) {
      return {
        status: "unavailable",
        detections: 0,
        totalEngines: 0,
        detail: "VirusTotal did not return an analysis ID.",
      };
    }

    const deadline = Date.now() + config.scanner.virustotal.pollTimeoutMs;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 3000));
      const pollRes = await fetch(`${VT_BASE}/analyses/${encodeURIComponent(analysisId)}`, {
        headers: { "x-apikey": config.scanner.virustotal.apiKey },
        signal: AbortSignal.timeout(15_000),
      });
      if (!pollRes.ok) continue;
      const pollJson = (await pollRes.json()) as {
        data?: { attributes?: { status?: string; stats?: Record<string, number> } };
      };
      if (pollJson.data?.attributes?.status === "completed") {
        return evaluateStats(pollJson.data.attributes.stats);
      }
    }

    return {
      status: "unavailable",
      detections: 0,
      totalEngines: 0,
      detail: "VirusTotal analysis timed out before completion.",
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      status: "unavailable",
      detections: 0,
      totalEngines: 0,
      detail: `VirusTotal upload error: ${msg}`,
    };
  }
}
