import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { inspectFileLocally } from "../scanner/local.js";
import { decryptBuffer, encryptBuffer, hashPassword, verifyPassword } from "../crypto.js";

const tempFiles: string[] = [];

function createTempFile(name: string, content: string | Buffer): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bd-test-"));
  const full = path.join(dir, name);
  fs.writeFileSync(full, content);
  tempFiles.push(dir);
  return full;
}

afterEach(() => {
  while (tempFiles.length) {
    const dir = tempFiles.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("crypto utilities", () => {
  it("hashes and verifies passwords with scrypt", async () => {
    const hash = await hashPassword("Sup3rS3cret!");
    assert.ok(hash.includes(":"));
    assert.equal(await verifyPassword("Sup3rS3cret!", hash), true);
    assert.equal(await verifyPassword("wrong-password", hash), false);
  });

  it("encrypts and decrypts buffers with AES-256-GCM", () => {
    const original = Buffer.from("Confidential peer-to-peer document payload");
    const enc = encryptBuffer(original);
    assert.notDeepEqual(enc.ciphertext, original);
    const dec = decryptBuffer(enc.ciphertext, enc.ivHex, enc.authTagHex);
    assert.deepEqual(dec, original);
  });

  it("rejects tampered ciphertext", () => {
    const enc = encryptBuffer(Buffer.from("Integrity check"));
    enc.ciphertext[0] ^= 0xff;
    assert.throws(() => decryptBuffer(enc.ciphertext, enc.ivHex, enc.authTagHex));
  });
});

describe("local malware & risky file inspector", () => {
  it("passes safe text files", async () => {
    const p = createTempFile("notes.txt", "Hello world, just normal meeting notes.");
    const res = await inspectFileLocally(p, "notes.txt");
    assert.equal(res.isMalware, false);
    assert.equal(res.isRiskyType, false);
  });

  it("blocks EICAR test signature", async () => {
    const eicar = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$" + "EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";
    const p = createTempFile("eicar.txt", eicar);
    const res = await inspectFileLocally(p, "eicar.txt");
    assert.equal(res.isMalware, true);
    assert.ok(res.summary.toLowerCase().includes("eicar"));
  });

  it("flags risky executable extensions and double extensions", async () => {
    const p = createTempFile("invoice.pdf.exe", "dummy content");
    const res = await inspectFileLocally(p, "invoice.pdf.exe");
    assert.equal(res.isRiskyType, true);
    assert.ok(res.reasons.some((r) => r.toLowerCase().includes("double extension")));
  });

  it("blocks disguised PE executable pretending to be a PDF", async () => {
    const mzHeader = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]);
    const p = createTempFile("statement.pdf", mzHeader);
    const res = await inspectFileLocally(p, "statement.pdf");
    assert.equal(res.isMalware, true);
    assert.ok(res.summary.toLowerCase().includes("disguised executable"));
  });

  it("flags obfuscated PowerShell script heuristics", async () => {
    const script = "powershell.exe -EncodedCommand UwB0AGEAcgB0AA==";
    const p = createTempFile("setup.ps1", script);
    const res = await inspectFileLocally(p, "setup.ps1");
    assert.equal(res.isRiskyType, true);
    assert.ok(res.reasons.some((r) => r.toLowerCase().includes("powershell")));
  });
});
