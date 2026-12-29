const KEYPAIR_STORAGE_KEY = "beamdrop_ecdh_keypair_v1";

function toHex(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export interface DeviceKeyPair {
  privateKey: CryptoKey;
  publicKey: CryptoKey;
  publicKeyJwk: JsonWebKey;
  fingerprint: string;
}

let cachedKeyPair: DeviceKeyPair | null = null;

export async function sha256HexBytes(data: ArrayBuffer | Uint8Array): Promise<string> {
  const input: BufferSource =
    data instanceof Uint8Array
      ? (data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer)
      : data;
  const digest = await crypto.subtle.digest("SHA-256", input);
  return toHex(digest);
}

export async function computeKeyFingerprint(jwk: JsonWebKey | null): Promise<string> {
  if (!jwk) return "unknown";
  const canonical = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y });
  const hash = await sha256HexBytes(new TextEncoder().encode(canonical));
  return hash.slice(0, 16).toUpperCase().match(/.{1,4}/g)?.join("-") || hash.slice(0, 16);
}

export async function getOrCreateDeviceKeyPair(): Promise<DeviceKeyPair> {
  if (cachedKeyPair) return cachedKeyPair;

  const saved = typeof window !== "undefined" ? localStorage.getItem(KEYPAIR_STORAGE_KEY) : null;
  if (saved) {
    try {
      const parsed = JSON.parse(saved) as { privateKeyJwk: JsonWebKey; publicKeyJwk: JsonWebKey };
      const privateKey = await crypto.subtle.importKey(
        "jwk",
        parsed.privateKeyJwk,
        { name: "ECDH", namedCurve: "P-256" },
        true,
        ["deriveKey", "deriveBits"]
      );
      const publicKey = await crypto.subtle.importKey(
        "jwk",
        parsed.publicKeyJwk,
        { name: "ECDH", namedCurve: "P-256" },
        true,
        []
      );
      const fingerprint = await computeKeyFingerprint(parsed.publicKeyJwk);
      cachedKeyPair = { privateKey, publicKey, publicKeyJwk: parsed.publicKeyJwk, fingerprint };
      return cachedKeyPair;
    } catch {
      // Regenerate below if corrupted
    }
  }

  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveKey",
    "deriveBits",
  ]);
  const publicKeyJwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const privateKeyJwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  if (typeof window !== "undefined") {
    localStorage.setItem(KEYPAIR_STORAGE_KEY, JSON.stringify({ publicKeyJwk, privateKeyJwk }));
  }
  const fingerprint = await computeKeyFingerprint(publicKeyJwk);
  cachedKeyPair = { privateKey: pair.privateKey, publicKey: pair.publicKey, publicKeyJwk, fingerprint };
  return cachedKeyPair;
}

/**
 * Computes an identical 6-digit Short Authentication String (SAS) on both sender and receiver
 * so users can visually confirm they are connected to the right device with no MITM.
 */
export async function deriveSasCode(
  localId: string,
  remoteId: string,
  localKey: JsonWebKey | null,
  remoteKey: JsonWebKey | null,
  transferId: string
): Promise<string> {
  const entries = [
    `${localId}:${localKey?.x || ""}:${localKey?.y || ""}`,
    `${remoteId}:${remoteKey?.x || ""}:${remoteKey?.y || ""}`,
  ].sort();
  const payload = `${entries[0]}|${entries[1]}|${transferId}`;
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload))
  );
  const num =
    (((digest[0] << 24) | (digest[1] << 16) | (digest[2] << 8) | digest[3]) >>> 0) % 1_000_000;
  return String(num).padStart(6, "0");
}

export async function deriveTransferAesKey(
  localPrivateKey: CryptoKey,
  remotePublicKeyJwk: JsonWebKey,
  transferId: string
): Promise<CryptoKey> {
  const remotePublicKey = await crypto.subtle.importKey(
    "jwk",
    remotePublicKeyJwk,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    []
  );
  const sharedBits = await crypto.subtle.deriveBits(
    { name: "ECDH", public: remotePublicKey },
    localPrivateKey,
    256
  );
  const hkdfKey = await crypto.subtle.importKey("raw", sharedBits, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new TextEncoder().encode(`beamdrop-e2ee:${transferId}`),
      info: new TextEncoder().encode("chunk-aes-256-gcm"),
    },
    hkdfKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

export async function encryptChunk(aesKey: CryptoKey, plain: ArrayBuffer): Promise<ArrayBuffer> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, aesKey, plain);
  const out = new Uint8Array(12 + ct.byteLength);
  out.set(iv, 0);
  out.set(new Uint8Array(ct), 12);
  return out.buffer;
}

export async function decryptChunk(aesKey: CryptoKey, encrypted: ArrayBuffer): Promise<ArrayBuffer> {
  const bytes = new Uint8Array(encrypted);
  const iv = bytes.slice(0, 12);
  const ct = bytes.slice(12);
  return crypto.subtle.decrypt({ name: "AES-GCM", iv }, aesKey, ct);
}
