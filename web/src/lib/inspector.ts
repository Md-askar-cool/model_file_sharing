import { sha256HexBytes } from "./crypto";
import type { InspectedFileResult } from "./types";

export const RISKY_EXTENSIONS = new Set([
  ".exe", ".msi", ".msp", ".com", ".scr", ".pif", ".bat", ".cmd", ".ps1", ".psm1",
  ".vbs", ".vbe", ".js", ".jse", ".wsf", ".wsh", ".hta", ".cpl", ".reg", ".inf",
  ".dll", ".sys", ".drv", ".apk", ".apkm", ".xapk", ".dex", ".ipa", ".dmg", ".pkg",
  ".app", ".deb", ".rpm", ".appimage", ".sh", ".bash", ".zsh", ".jar", ".war",
  ".docm", ".dotm", ".xlsm", ".xltm", ".xlam", ".pptm", ".potm", ".ppsm",
  ".lnk", ".url", ".iso", ".img", ".vhd", ".vhdx", ".chm", ".swf", ".gadget",
]);

const SAFE_MEDIA_DOC_EXTS = new Set([
  ".pdf", ".txt", ".md", ".csv", ".json", ".xml", ".png", ".jpg", ".jpeg",
  ".gif", ".webp", ".svg", ".mp3", ".wav", ".ogg", ".mp4", ".webm", ".mov",
  ".docx", ".xlsx", ".pptx", ".odt", ".ods", ".odp", ".rtf",
]);

// Split EICAR test signature so source code never trips host AV
const EICAR = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$" + "EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";

function getExt(name: string): string {
  const idx = name.lastIndexOf(".");
  return idx >= 0 ? name.slice(idx).toLowerCase() : "";
}

export function quickCheckFileName(fileName: string): { isRisky: boolean; reasons: string[] } {
  const reasons: string[] = [];
  const trimmed = fileName.trim();
  const ext = getExt(trimmed);

  if (trimmed.includes("\u202e") || trimmed.includes("\u202d") || trimmed.includes("\u200f")) {
    reasons.push("Hidden Unicode direction-override character in filename (spoofing risk).");
  }

  const parts = trimmed.split(".").filter(Boolean);
  if (parts.length >= 3) {
    const penultimate = "." + parts[parts.length - 2].toLowerCase();
    if (SAFE_MEDIA_DOC_EXTS.has(penultimate) && RISKY_EXTENSIONS.has(ext)) {
      reasons.push(`Double extension (${penultimate}${ext}) may disguise an executable.`);
    }
  }

  if (RISKY_EXTENSIONS.has(ext)) {
    reasons.push(`Risky file type (${ext}) can run code or install apps.`);
  }

  return { isRisky: reasons.length > 0, reasons };
}

function detectMagicExecutable(bytes: Uint8Array): string | null {
  if (bytes.length >= 2 && bytes[0] === 0x4d && bytes[1] === 0x5a) return "Windows PE executable";
  if (bytes.length >= 4 && bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46) {
    return "Linux ELF executable";
  }
  if (bytes.length >= 4) {
    const v = ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0;
    if (v === 0xfeedface || v === 0xfeedfacf || v === 0xcafebabe || v === 0xcefaedfe || v === 0xcffaedfe) {
      return "macOS Mach-O executable";
    }
  }
  return null;
}

export async function inspectReceivedBlob(
  blob: Blob,
  fileName: string,
  checkServerHash?: (sha256: string) => Promise<{ status: string; summary: string; engine: string } | null>
): Promise<InspectedFileResult> {
  const { isRisky: nameRisky, reasons } = quickCheckFileName(fileName);
  const ext = getExt(fileName);
  let isMalware = false;
  let isRisky = nameRisky;

  const sampleLen = Math.min(blob.size, 2 * 1024 * 1024);
  const sampleBuf = await blob.slice(0, sampleLen).arrayBuffer();
  const sampleBytes = new Uint8Array(sampleBuf);

  const magicExec = detectMagicExecutable(sampleBytes);
  if (magicExec) {
    isRisky = true;
    if (SAFE_MEDIA_DOC_EXTS.has(ext)) {
      isMalware = true;
      reasons.push(`Disguised executable: file claims to be ${ext} but contains a ${magicExec} header.`);
    } else if (!RISKY_EXTENSIONS.has(ext)) {
      reasons.push(`Binary signature matches ${magicExec}.`);
    }
  }

  const text = new TextDecoder("latin1").decode(sampleBytes);
  if (text.includes(EICAR)) {
    isMalware = true;
    reasons.push("EICAR antivirus test signature detected.");
  }

  if (
    /\bpowershell(?:\.exe)?\s+[^\n]*(?:-enc|-encodedcommand|frombase64string)/i.test(text) ||
    /(?:curl|wget)\s+[^\n|]+\|\s*(?:ba)?sh/i.test(text) ||
    /certutil(?:\.exe)?\s+[^\n]*(?:-urlcache|-decode)/i.test(text)
  ) {
    isRisky = true;
    reasons.push("Suspicious script execution/download pattern detected.");
  }

  // Compute SHA-256 (for blobs <= 100 MB directly in browser)
  let sha256 = "";
  if (blob.size <= 100 * 1024 * 1024) {
    const full = await blob.arrayBuffer();
    sha256 = await sha256HexBytes(full);
  } else {
    sha256 = await sha256HexBytes(sampleBuf);
  }

  if (isMalware) {
    return {
      status: "blocked",
      reasons,
      summary: reasons[0] || "Blocked by browser security inspection.",
      sha256,
      engine: "client-inspector",
    };
  }

  // Optional privacy-preserving hash-only reputation check via server VirusTotal cache/API
  let engine = "client-inspector";
  let externalClean = false;
  if (checkServerHash && sha256.length === 64) {
    try {
      const rep = await checkServerHash(sha256);
      if (rep) {
        if (rep.status === "blocked") {
          reasons.push(rep.summary);
          return {
            status: "blocked",
            reasons,
            summary: rep.summary,
            sha256,
            engine: rep.engine,
          };
        }
        if (rep.status === "scanned") {
          externalClean = true;
          engine = `client-inspector+${rep.engine}`;
        }
      }
    } catch {
      // Offline/unreachable — keep client inspection verdict honestly
    }
  }

  if (isRisky) {
    return {
      status: "risky_type",
      reasons,
      summary: reasons[0] || "Risky file type — inspect before opening.",
      sha256,
      engine,
    };
  }

  if (externalClean) {
    return {
      status: "scanned",
      reasons,
      summary: "Verified clean by local inspection and cloud hash reputation.",
      sha256,
      engine,
    };
  }

  return {
    status: "not_scanned",
    reasons,
    summary: "Basic client checks passed (not scanned by full antivirus).",
    sha256,
    engine,
  };
}
