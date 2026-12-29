import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from "@aws-sdk/client-s3";
import { config } from "./config.js";
import { createDecryptDecipher, createEncryptCipher } from "./crypto.js";

export interface StoredObjectMeta {
  storageKey: string;
  ivHex: string;
  authTagHex: string;
  provider: "local" | "s3";
}

export interface StorageAdapter {
  readonly provider: "local" | "s3";
  putEncryptedFile(storageKey: string, sourceFilePath: string): Promise<StoredObjectMeta>;
  getDecryptedStream(storageKey: string, ivHex: string, authTagHex: string): Promise<Readable>;
  deleteObject(storageKey: string): Promise<void>;
}

function sanitizeKey(key: string): string {
  const cleaned = key.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!cleaned || cleaned.includes("..") || cleaned.includes("\0")) {
    throw new Error("Invalid storage key");
  }
  return cleaned;
}

export class LocalEncryptedStorage implements StorageAdapter {
  readonly provider = "local" as const;
  private readonly baseDir: string;

  constructor(baseDir = config.storage.localDir) {
    this.baseDir = path.resolve(baseDir);
    fs.mkdirSync(this.baseDir, { recursive: true });
  }

  private resolvePath(storageKey: string): string {
    const safeKey = sanitizeKey(storageKey);
    const full = path.resolve(this.baseDir, safeKey);
    if (!full.startsWith(this.baseDir + path.sep)) {
      throw new Error("Storage path traversal blocked");
    }
    return full;
  }

  async putEncryptedFile(storageKey: string, sourceFilePath: string): Promise<StoredObjectMeta> {
    const targetPath = this.resolvePath(storageKey);
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    const { cipher, ivHex } = createEncryptCipher();
    await pipeline(
      fs.createReadStream(sourceFilePath),
      cipher,
      fs.createWriteStream(targetPath)
    );
    const authTagHex = cipher.getAuthTag().toString("hex");
    return { storageKey, ivHex, authTagHex, provider: "local" };
  }

  async getDecryptedStream(storageKey: string, ivHex: string, authTagHex: string): Promise<Readable> {
    const targetPath = this.resolvePath(storageKey);
    if (!fs.existsSync(targetPath)) {
      throw new Error("Stored file not found");
    }
    const decipher = createDecryptDecipher(ivHex, authTagHex);
    return fs.createReadStream(targetPath).pipe(decipher);
  }

  async deleteObject(storageKey: string): Promise<void> {
    const targetPath = this.resolvePath(storageKey);
    try {
      await fs.promises.unlink(targetPath);
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== "ENOENT") throw err;
    }
  }
}

export class S3EncryptedStorage implements StorageAdapter {
  readonly provider = "s3" as const;
  private readonly client: S3Client;
  private readonly bucket: string;
  private readonly prefix: string;

  constructor() {
    const s3 = config.storage.s3;
    if (!s3.bucket || !s3.accessKeyId || !s3.secretAccessKey) {
      throw new Error(
        "STORAGE_PROVIDER=s3 requires S3_BUCKET, S3_ACCESS_KEY_ID, and S3_SECRET_ACCESS_KEY."
      );
    }
    this.bucket = s3.bucket;
    this.prefix = s3.prefix;
    this.client = new S3Client({
      region: s3.region,
      endpoint: s3.endpoint || undefined,
      forcePathStyle: s3.forcePathStyle,
      credentials: {
        accessKeyId: s3.accessKeyId,
        secretAccessKey: s3.secretAccessKey,
      },
    });
  }

  private objectKey(storageKey: string): string {
    return `${this.prefix}${sanitizeKey(storageKey)}`;
  }

  async putEncryptedFile(storageKey: string, sourceFilePath: string): Promise<StoredObjectMeta> {
    const { cipher, ivHex } = createEncryptCipher();
    const chunks: Buffer[] = [];
    await new Promise<void>((resolve, reject) => {
      const src = fs.createReadStream(sourceFilePath);
      src.on("error", reject);
      cipher.on("error", reject);
      cipher.on("data", (c: Buffer) => chunks.push(c));
      cipher.on("end", () => resolve());
      src.pipe(cipher);
    });
    const encryptedBody = Buffer.concat(chunks);
    const authTagHex = cipher.getAuthTag().toString("hex");

    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: this.objectKey(storageKey),
        Body: encryptedBody,
        ContentType: "application/octet-stream",
        Metadata: {
          "beamdrop-enc": "aes-256-gcm",
        },
      })
    );
    return { storageKey, ivHex, authTagHex, provider: "s3" };
  }

  async getDecryptedStream(storageKey: string, ivHex: string, authTagHex: string): Promise<Readable> {
    const res = await this.client.send(
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: this.objectKey(storageKey),
      })
    );
    if (!res.Body) {
      throw new Error("S3 object body missing");
    }
    const decipher = createDecryptDecipher(ivHex, authTagHex);
    const bodyStream = res.Body as Readable;
    return bodyStream.pipe(decipher);
  }

  async deleteObject(storageKey: string): Promise<void> {
    await this.client.send(
      new DeleteObjectCommand({
        Bucket: this.bucket,
        Key: this.objectKey(storageKey),
      })
    );
  }
}

let cachedAdapter: StorageAdapter | null = null;

export function getStorage(): StorageAdapter {
  if (cachedAdapter) return cachedAdapter;
  if (config.storage.provider === "s3") {
    cachedAdapter = new S3EncryptedStorage();
  } else {
    cachedAdapter = new LocalEncryptedStorage();
  }
  return cachedAdapter;
}

export function setStorageForTests(adapter: StorageAdapter | null): void {
  cachedAdapter = adapter;
}
