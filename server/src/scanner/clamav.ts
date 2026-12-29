import fs from "node:fs";
import net from "node:net";
import { config } from "../config.js";

export interface ClamAvScanResult {
  status: "clean" | "infected" | "unavailable";
  signature?: string;
  detail: string;
}

const CHUNK_SIZE = 64 * 1024;

export async function scanWithClamAv(filePath: string): Promise<ClamAvScanResult> {
  if (!config.scanner.clamav.enabled) {
    return { status: "unavailable", detail: "ClamAV is not configured (set CLAMAV_HOST)." };
  }

  const { host, port, timeoutMs } = config.scanner.clamav;

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: ClamAvScanResult) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };

    const socket = net.createConnection({ host, port });
    socket.setTimeout(timeoutMs);

    let response = "";

    socket.on("timeout", () => {
      finish({ status: "unavailable", detail: `ClamAV timed out after ${timeoutMs}ms.` });
    });

    socket.on("error", (err) => {
      finish({ status: "unavailable", detail: `ClamAV unreachable: ${err.message}` });
    });

    socket.on("data", (chunk) => {
      response += chunk.toString("utf8");
    });

    socket.on("end", () => {
      const cleaned = response.replace(/\0/g, "").trim();
      if (/:\s*OK$/i.test(cleaned)) {
        finish({ status: "clean", detail: "ClamAV reported no threats." });
      } else if (/FOUND$/i.test(cleaned)) {
        const match = cleaned.match(/:\s*(.+?)\s+FOUND$/i);
        const signature = match?.[1] || "Unknown.Malware";
        finish({ status: "infected", signature, detail: `ClamAV detected malware signature: ${signature}` });
      } else {
        finish({ status: "unavailable", detail: cleaned || "Unexpected ClamAV response." });
      }
    });

    socket.on("connect", () => {
      socket.write("zINSTREAM\0");
      const stream = fs.createReadStream(filePath, { highWaterMark: CHUNK_SIZE });

      stream.on("data", (chunk: string | Buffer) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        const lenHeader = Buffer.alloc(4);
        lenHeader.writeUInt32BE(buf.length, 0);
        const ok = socket.write(lenHeader) && socket.write(buf);
        if (!ok) {
          stream.pause();
          socket.once("drain", () => stream.resume());
        }
      });

      stream.on("end", () => {
        socket.write(Buffer.from([0, 0, 0, 0]));
      });

      stream.on("error", (err) => {
        finish({ status: "unavailable", detail: `Error streaming file to ClamAV: ${err.message}` });
      });
    });
  });
}
