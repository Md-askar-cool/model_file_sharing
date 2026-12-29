import type { Server as HttpServer } from "node:http";
import type { IncomingMessage } from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import crypto from "node:crypto";

type Visibility = "everyone" | "hidden";
type DeviceType = "desktop" | "mobile" | "tablet";

interface ConnectedPeer {
  ws: WebSocket;
  deviceId: string;
  name: string;
  deviceType: DeviceType;
  visibility: Visibility;
  room: string;
  pairCode: string;
  publicKeyJwk: JsonWebKey | null;
  blockedIds: Set<string>;
  isAlive: boolean;
  joinedAt: number;
}

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function generatePairCode(existing: Set<string>): string {
  for (let attempt = 0; attempt < 50; attempt++) {
    const bytes = crypto.randomBytes(6);
    let code = "";
    for (let i = 0; i < 6; i++) {
      code += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
    }
    if (!existing.has(code)) return code;
  }
  return crypto.randomBytes(4).toString("hex").toUpperCase().slice(0, 6);
}

function normalizeClientIp(req: IncomingMessage): string {
  const forwarded = req.headers["x-forwarded-for"];
  let raw = "";
  if (typeof forwarded === "string" && forwarded.trim()) {
    raw = forwarded.split(",")[0].trim();
  } else if (Array.isArray(forwarded) && forwarded[0]) {
    raw = forwarded[0].trim();
  } else {
    raw = req.socket.remoteAddress || "127.0.0.1";
  }
  // Strip IPv6-mapped IPv4 prefix
  if (raw.startsWith("::ffff:")) return raw.slice(7);
  return raw;
}

function deriveLanRoom(ip: string): string {
  if (ip === "127.0.0.1" || ip === "::1" || ip === "localhost") {
    return "lan:local";
  }
  // IPv4 subnet bucket (/24)
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) {
    const parts = ip.split(".");
    // Group common private LAN /24s accurately
    if (
      parts[0] === "10" ||
      parts[0] === "192" ||
      (parts[0] === "172" && Number(parts[1]) >= 16 && Number(parts[1]) <= 31)
    ) {
      return `lan:${parts[0]}.${parts[1]}.${parts[2]}`;
    }
    return `wan:${parts[0]}.${parts[1]}.${parts[2]}`;
  }
  // IPv6 /64 prefix
  if (ip.includes(":")) {
    const segs = ip.split(":").slice(0, 4).join(":");
    return `lan6:${segs}`;
  }
  return "lan:local";
}

function safeSend(ws: WebSocket, payload: unknown): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function serializePeer(p: ConnectedPeer) {
  return {
    deviceId: p.deviceId,
    name: p.name,
    deviceType: p.deviceType,
    visibility: p.visibility,
    pairCode: p.pairCode,
    publicKeyJwk: p.publicKeyJwk,
    joinedAt: p.joinedAt,
  };
}

export function attachSignalingServer(server: HttpServer): WebSocketServer {
  const wss = new WebSocketServer({ server, path: "/ws", maxPayload: 1024 * 1024 });

  const peersById = new Map<string, ConnectedPeer>();
  const codeToDeviceId = new Map<string, string>();
  const pairedLinks = new Map<string, Set<string>>(); // deviceId -> explicitly paired deviceIds

  function getVisiblePeersFor(target: ConnectedPeer) {
    const explicit = pairedLinks.get(target.deviceId) || new Set<string>();
    const list: ReturnType<typeof serializePeer>[] = [];
    for (const peer of peersById.values()) {
      if (peer.deviceId === target.deviceId) continue;
      // Hide peers who blocked target or whom target blocked
      if (target.blockedIds.has(peer.deviceId)) continue;
      if (peer.blockedIds.has(target.deviceId)) continue;
      const sameRoomVisible = peer.room === target.room && peer.visibility === "everyone";
      const isPaired = explicit.has(peer.deviceId);
      if (sameRoomVisible || isPaired) {
        list.push(serializePeer(peer));
      }
    }
    return list;
  }

  function broadcastRoom(room: string) {
    for (const peer of peersById.values()) {
      if (peer.room === room) {
        safeSend(peer.ws, { type: "peers", peers: getVisiblePeersFor(peer) });
      }
    }
  }

  function notifyPairedPeers(deviceId: string) {
    const paired = pairedLinks.get(deviceId);
    if (!paired) return;
    for (const otherId of paired) {
      const other = peersById.get(otherId);
      if (other) {
        safeSend(other.ws, { type: "peers", peers: getVisiblePeersFor(other) });
      }
    }
  }

  function removePeer(deviceId: string, ws?: WebSocket) {
    const current = peersById.get(deviceId);
    if (!current) return;
    if (ws && current.ws !== ws) return;
    peersById.delete(deviceId);
    codeToDeviceId.delete(current.pairCode);
    broadcastRoom(current.room);
    notifyPairedPeers(deviceId);
  }

  // Heartbeat keepalive
  const heartbeat = setInterval(() => {
    for (const peer of peersById.values()) {
      if (!peer.isAlive) {
        peer.ws.terminate();
        removePeer(peer.deviceId, peer.ws);
        continue;
      }
      peer.isAlive = false;
      peer.ws.ping();
    }
  }, 30_000);

  wss.on("close", () => clearInterval(heartbeat));

  wss.on("connection", (ws, req) => {
    const ip = normalizeClientIp(req);
    const room = deriveLanRoom(ip);
    let registeredDeviceId: string | null = null;

    ws.on("pong", () => {
      if (registeredDeviceId) {
        const p = peersById.get(registeredDeviceId);
        if (p) p.isAlive = true;
      }
    });

    ws.on("message", (raw) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(raw.toString("utf8"));
      } catch {
        safeSend(ws, { type: "error", message: "Invalid JSON message." });
        return;
      }

      const type = String(msg.type || "");

      if (type === "hello") {
        const deviceId = String(msg.deviceId || "").trim().slice(0, 64);
        if (!deviceId || deviceId.length < 8) {
          safeSend(ws, { type: "error", message: "Invalid deviceId." });
          return;
        }
        const name = String(msg.name || "Unnamed Device").trim().slice(0, 48) || "Unnamed Device";
        const deviceTypeRaw = String(msg.deviceType || "desktop");
        const deviceType: DeviceType =
          deviceTypeRaw === "mobile" || deviceTypeRaw === "tablet" ? deviceTypeRaw : "desktop";
        const visibility: Visibility = msg.visibility === "hidden" ? "hidden" : "everyone";
        const publicKeyJwk = (msg.publicKeyJwk as JsonWebKey) || null;
        const blockedList = Array.isArray(msg.blockedIds)
          ? msg.blockedIds.map((x) => String(x)).filter(Boolean).slice(0, 500)
          : [];

        // If reconnecting with same deviceId, replace old socket
        const prev = peersById.get(deviceId);
        if (prev && prev.ws !== ws) {
          codeToDeviceId.delete(prev.pairCode);
          prev.ws.close(1000, "Replaced by new connection");
        }

        const pairCode = prev?.pairCode || generatePairCode(new Set(codeToDeviceId.keys()));
        const peer: ConnectedPeer = {
          ws,
          deviceId,
          name,
          deviceType,
          visibility,
          room,
          pairCode,
          publicKeyJwk,
          blockedIds: new Set(blockedList),
          isAlive: true,
          joinedAt: Date.now(),
        };

        registeredDeviceId = deviceId;
        peersById.set(deviceId, peer);
        codeToDeviceId.set(pairCode, deviceId);

        safeSend(ws, {
          type: "welcome",
          deviceId,
          pairCode,
          room: room === "lan:local" ? "Same Network (Local)" : "Same Wi-Fi Network",
          peers: getVisiblePeersFor(peer),
        });

        broadcastRoom(room);
        notifyPairedPeers(deviceId);
        return;
      }

      if (!registeredDeviceId) {
        safeSend(ws, { type: "error", message: "Send hello before signaling." });
        return;
      }

      const sender = peersById.get(registeredDeviceId);
      if (!sender) return;

      if (type === "update-profile") {
        if (typeof msg.name === "string" && msg.name.trim()) {
          sender.name = msg.name.trim().slice(0, 48);
        }
        if (msg.visibility === "hidden" || msg.visibility === "everyone") {
          sender.visibility = msg.visibility;
        }
        if (msg.deviceType === "desktop" || msg.deviceType === "mobile" || msg.deviceType === "tablet") {
          sender.deviceType = msg.deviceType;
        }
        if (Array.isArray(msg.blockedIds)) {
          sender.blockedIds = new Set(msg.blockedIds.map((x) => String(x)).filter(Boolean).slice(0, 500));
        }
        broadcastRoom(sender.room);
        notifyPairedPeers(sender.deviceId);
        return;
      }

      if (type === "pair-by-code") {
        const code = String(msg.code || "")
          .toUpperCase()
          .replace(/[^A-Z0-9]/g, "");
        if (code.length !== 6) {
          safeSend(ws, { type: "pair-error", message: "Enter a valid 6-character pairing code." });
          return;
        }
        const targetId = codeToDeviceId.get(code);
        if (!targetId) {
          safeSend(ws, { type: "pair-error", message: `No online device found with code ${code}.` });
          return;
        }
        if (targetId === sender.deviceId) {
          safeSend(ws, { type: "pair-error", message: "That is your own device code." });
          return;
        }
        const target = peersById.get(targetId);
        if (!target) {
          safeSend(ws, { type: "pair-error", message: "Target device went offline." });
          return;
        }
        if (target.blockedIds.has(sender.deviceId) || sender.blockedIds.has(target.deviceId)) {
          safeSend(ws, { type: "pair-error", message: "Connection declined (device is blocked)." });
          return;
        }

        // Link both devices so they see each other regardless of room or visibility
        if (!pairedLinks.has(sender.deviceId)) pairedLinks.set(sender.deviceId, new Set());
        if (!pairedLinks.has(target.deviceId)) pairedLinks.set(target.deviceId, new Set());
        pairedLinks.get(sender.deviceId)!.add(target.deviceId);
        pairedLinks.get(target.deviceId)!.add(sender.deviceId);

        safeSend(sender.ws, { type: "paired", peer: serializePeer(target) });
        safeSend(target.ws, { type: "paired", peer: serializePeer(sender) });
        safeSend(sender.ws, { type: "peers", peers: getVisiblePeersFor(sender) });
        safeSend(target.ws, { type: "peers", peers: getVisiblePeersFor(target) });
        return;
      }

      // Direct peer-to-peer signaling relay
      if (
        type === "signal" ||
        type === "transfer-offer" ||
        type === "transfer-accept" ||
        type === "transfer-decline" ||
        type === "transfer-cancel" ||
        type === "transfer-resume"
      ) {
        const to = String(msg.to || "");
        const target = peersById.get(to);
        if (!target) {
          safeSend(ws, { type: "peer-offline", targetId: to, transferId: msg.transferId });
          return;
        }
        if (target.blockedIds.has(sender.deviceId)) {
          if (type === "transfer-offer") {
            safeSend(ws, {
              type: "transfer-decline",
              from: target.deviceId,
              transferId: msg.transferId,
              reason: "blocked",
            });
          }
          return;
        }
        safeSend(target.ws, {
          ...msg,
          from: sender.deviceId,
          fromName: sender.name,
          fromDeviceType: sender.deviceType,
          fromPublicKeyJwk: sender.publicKeyJwk,
        });
        return;
      }
    });

    ws.on("close", () => {
      if (registeredDeviceId) {
        removePeer(registeredDeviceId, ws);
      }
    });

    ws.on("error", () => {
      if (registeredDeviceId) {
        removePeer(registeredDeviceId, ws);
      }
    });
  });

  return wss;
}
