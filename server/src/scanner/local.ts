import fs from "node:fs";
import path from "node:path";

export const RISKY_EXTENSIONS = new Set([
  ".exe", ".msi", ".msp", ".com", ".scr", ".pif", ".bat", ".cmd", ".ps1", ".psm1",
  ".vbs", ".vbe", ".js", ".jse", ".wsf", ".wsh", ".hta", ".cpl", ".reg", ".inf",
  ".dll", ".sys", ".drv", ".apk", ".apkm", ".xapk", ".dex", ".ipa", ".dmg", ".pkg",
  ".app", ".deb", ".rpm", ".appimage", ".sh", ".bash", ".zsh", ".jar", ".war",
  ".docm", ".dotm", ".xlsm", ".xltm", ".xlam", ".pptm", ".potm", ".ppsm",
  ".lnk", ".url", ".iso", ".img", ".vhd", ".vhdx", ".chm", ".swf", ".gadget",
]);

const SAFE_DOC_OR_MEDIA_EXTS = new Set([
  ".pdf", ".txt", ".md", ".csv", ".json", ".xml", ".png", ".jpg", ".jpeg",
  ".gif", ".webp", ".svg", ".mp3", ".wav", ".ogg", ".mp4", ".webm", ".mov",
  ".docx", ".xlsx", ".pptx", ".odt", ".ods", ".odp", ".rtf",
]);

// Split EICAR standard antivirus test string so static AV on the dev host never flags source code.
const EICAR_PART_A = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$";
const EICAR_PART_B = "EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";
const EICAR_SIGNATURE = EICAR_PART_A + EICAR_PART_B;

const SUSPICIOUS_SCRIPT_PATTERNS: Array<{ label: string; regex: RegExp; severe?: boolean }> = [
  { label: "Encoded PowerShell command execution", regex: /powershell(?:\.exe)?\s+[^\n]*(?:-enc|-encodedcommand|frombase64string)/i, severe: true },
  { label: "Dynamic Invoke-Expression script execution", regex: /\b(?:invoke-expression|iex)\s*\(/i },
  { label: "Windows Script Host shell invocation", regex: /wscript\.shell|shell\.application|activexobject\s*\(/i },
  { label: "Suspicious certutil download/decode", regex: /certutil(?:\.exe)?\s+[^\n]*(?:-urlcache|-decode)/i, severe: true },
  { label: "Remote shell pipe execution (curl/wget | sh)", regex: /(?:curl|wget)\s+[^\n|]+\|\s*(?:ba)?sh/i, severe: true },
  { label: "Obfuscated eval(atob(...)) payload", regex: /eval\s*\(\s*atob\s*\(/i },
  { label: "Hidden command prompt dropper pattern", regex: /cmd(?:\.exe)?\s+\/c\s+(?:powershell|certutil|bitsadmin|mshta)/i, severe: true },
];

export interface LocalInspectionResult {
  isMalware: boolean;
  isRiskyType: boolean;
  reasons: string[];
  detectedType: string | null;
  summary: string;
}

function detectMagicType(header: Buffer): string | null {
  if (header.length >= 2 && header[0] === 0x4d && header[1] === 0x5a) {
    return "windows-pe-executable";
  }
  if (header.length >= 4 && header[0] === 0x7f && header[1] === 0x45 && header[2] === 0x4c && header[3] === 0x46) {
    return "linux-elf-executable";
  }
  if (header.length >= 4) {
    const u32 = header.readUInt32BE(0);
    if (u32 === 0xfeedface || u32 === 0xfeedfacf || u32 === 0xcafebabe || u32 === 0xcefaedfe || u32 === 0xcffaedfe) {
      return "macos-macho-executable";
    }
  }
  if (header.length >= 4 && header[0] === 0x25 && header[1] === 0x50 && header[2] === 0x44 && header[3] === 0x46) {
    return "pdf";
  }
  if (header.length >= 4 && header[0] === 0x50 && header[1] === 0x4b && (header[2] === 0x03 || header[2] === 0x05)) {
    return "zip-container";
  }
  if (header.length >= 8 && header[0] === 0x89 && header[1] === 0x50 && header[2] === 0x4e && header[3] === 0x47) {
    return "png";
  }
  if (header.length >= 3 && header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) {
    return "jpeg";
  }
  if (header.length >= 4 && header[0] === 0x47 && header[1] === 0x49 && header[2] === 0x46 && header[3] === 0x38) {
    return "gif";
  }
  if (header.length >= 12 && header.subarray(0, 4).toString("ascii") === "RIFF" && header.subarray(8, 12).toString("ascii") === "WEBP") {
    return "webp";
  }
  if (header.length >= 8 && header[0] === 0xd0 && header[1] === 0xcf && header[2] === 0x11 && header[3] === 0xe0) {
    return "ole2-document";
  }
  return null;
}

function inspectZipEntries(buf: Buffer): { suspiciousEntries: string[]; zipBomb: boolean; pathTraversal: boolean } {
  const suspiciousEntries: string[] = [];
  let zipBomb = false;
  let pathTraversal = false;

  // Walk ZIP local file headers (PK\x03\x04) lightly without extracting to disk.
  let offset = 0;
  let count = 0;
  let totalUncompressed = 0;
  let totalCompressed = 0;

  while (offset + 30 <= buf.length && count < 2000) {
    if (buf.readUInt32LE(offset) !== 0x04034b50) {
      offset += 1;
      // Only scan forward within central directory / early headers
      if (count > 0 && buf.readUInt32LE(offset - 1) === 0x02014b50) break;
      continue;
    }
    const compSize = buf.readUInt32LE(offset + 18);
    const uncompSize = buf.readUInt32LE(offset + 22);
    const nameLen = buf.readUInt16LE(offset + 26);
    const extraLen = buf.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const nameEnd = nameStart + nameLen;
    if (nameEnd > buf.length) break;

    const entryName = buf.subarray(nameStart, nameEnd).toString("utf8");
    count++;
    totalCompressed += compSize;
    totalUncompressed += uncompSize;

    if (entryName.includes("../") || entryName.includes("..\\") || entryName.startsWith("/")) {
      pathTraversal = true;
    }
    const entryExt = path.extname(entryName).toLowerCase();
    if (RISKY_EXTENSIONS.has(entryExt) && suspiciousEntries.length < 5) {
      suspiciousEntries.push(path.basename(entryName));
    }

    offset = nameEnd + extraLen + compSize;
  }

  if (totalCompressed > 1024 && totalUncompressed / totalCompressed > 150 && totalUncompressed > 50 * 1024 * 1024) {
    zipBomb = true;
  }

  return { suspiciousEntries, zipBomb, pathTraversal };
}

export async function inspectFileLocally(filePath: string, originalName: string): Promise<LocalInspectionResult> {
  const reasons: string[] = [];
  let isMalware = false;
  let isRiskyType = false;

  const normalizedName = originalName.trim();
  const ext = path.extname(normalizedName).toLowerCase();

  // Unicode Right-to-Left Override spoofing check (e.g. "invoice\u202Efdp.exe")
  if (normalizedName.includes("\u202e") || normalizedName.includes("\u202d") || normalizedName.includes("\u200f")) {
    isRiskyType = true;
    reasons.push("Filename contains hidden Unicode direction-override characters (extension spoofing risk).");
  }

  // Double extension check (e.g. photo.jpg.exe)
  const parts = normalizedName.split(".").filter(Boolean);
  if (parts.length >= 3) {
    const penultimate = "." + parts[parts.length - 2].toLowerCase();
    if (SAFE_DOC_OR_MEDIA_EXTS.has(penultimate) && RISKY_EXTENSIONS.has(ext)) {
      isRiskyType = true;
      reasons.push(`Double extension detected (${penultimate}${ext}), commonly used to disguise executables.`);
    }
  }

  if (RISKY_EXTENSIONS.has(ext)) {
    isRiskyType = true;
    reasons.push(`Risky file extension (${ext}) can execute code or install software on your device.`);
  }

  // Read up to 2 MB for header, EICAR, script heuristics, and lightweight archive inspection
  const stat = await fs.promises.stat(filePath);
  const readSize = Math.min(stat.size, 2 * 1024 * 1024);
  const buffer = Buffer.alloc(readSize);
  const fh = await fs.promises.open(filePath, "r");
  try {
    await fh.read(buffer, 0, readSize, 0);
  } finally {
    await fh.close();
  }

  const detectedType = detectMagicType(buffer.subarray(0, 16));

  // Flag disguised executables (e.g. PE/ELF/Mach-O pretending to be image/PDF/txt)
  if (
    detectedType === "windows-pe-executable" ||
    detectedType === "linux-elf-executable" ||
    detectedType === "macos-macho-executable"
  ) {
    isRiskyType = true;
    if (SAFE_DOC_OR_MEDIA_EXTS.has(ext)) {
      isMalware = true;
      reasons.push(`Disguised executable: file claims to be ${ext} but starts with ${detectedType} binary signature.`);
    } else if (!RISKY_EXTENSIONS.has(ext)) {
      reasons.push(`File binary header indicates an executable (${detectedType}).`);
    }
  }

  // Check EICAR test string (exact match against entire file or initial window)
  const sampleText = buffer.toString("latin1");
  if (sampleText.includes(EICAR_SIGNATURE)) {
    isMalware = true;
    reasons.push("EICAR antivirus test signature detected (blocked as malware test).");
  }

  // Heuristic script scan on text/script-like content
  const isTextLike =
    detectedType === null ||
    [".ps1", ".bat", ".cmd", ".sh", ".bash", ".js", ".vbs", ".hta", ".txt", ".html", ".htm", ".svg", ".xml"].includes(ext);
  if (isTextLike && readSize > 0) {
    for (const pat of SUSPICIOUS_SCRIPT_PATTERNS) {
      if (pat.regex.test(sampleText)) {
        isRiskyType = true;
        reasons.push(`Heuristic warning: ${pat.label}.`);
      }
    }
  }

  // Lightweight ZIP check for executables, path traversal, or zip-bombs
  if (detectedType === "zip-container" && [".zip", ".jar", ".apk", ".docx", ".xlsx", ".pptx"].includes(ext)) {
    const zipInfo = inspectZipEntries(buffer);
    if (zipInfo.zipBomb) {
      isMalware = true;
      reasons.push("Archive rejected: extreme compression ratio indicates a potential zip-bomb.");
    }
    if (zipInfo.pathTraversal) {
      isMalware = true;
      reasons.push("Archive rejected: contains path-traversal entries (../) that could overwrite system files.");
    }
    if (ext === ".zip" && zipInfo.suspiciousEntries.length > 0) {
      isRiskyType = true;
      reasons.push(`Archive contains executable or script files: ${zipInfo.suspiciousEntries.join(", ")}.`);
    }
  }

  let summary = "Local checks passed";
  if (isMalware) {
    summary = reasons[0] || "Blocked by local malware detection";
  } else if (isRiskyType) {
    summary = reasons[0] || "Risky file type — review carefully before opening";
  }

  return {
    isMalware,
    isRiskyType,
    reasons,
    detectedType,
    summary,
  };
}
