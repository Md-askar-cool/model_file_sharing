"use client";

import { api, WS_URL } from "./api";
import {
  computeKeyFingerprint,
  deriveSasCode,
  deriveTransferAesKey,
  decryptChunk,
  encryptChunk,
  getOrCreateDeviceKeyPair,
  type DeviceKeyPair,
} from "./crypto";
import {
  blockDevice,
  detectDeviceType,
  getBlockedDevices,
  getDeviceName,
  getOrCreateDeviceId,
  getVisibility,
  isTrustedDevice,
  saveTrustedDevice,
  setDeviceName as persistDeviceName,
  setVisibility as persistVisibility,
} from "./device";
import { inspectReceivedBlob, quickCheckFileName } from "./inspector";
import {
  addHistoryEntry,
  assembleReceivedFile,
  clearTransferChunks,
  getReceivedChunkIndices,
  saveReceivedChunk,
} from "./store";
import type {
  ActiveTransfer,
  ActiveTransferFile,
  DeviceType,
  FileManifestItem,
  PeerInfo,
  PendingOffer,
  ScanStatus,
  Visibility,
} from "./types";

const CHUNK_SIZE = 64 * 1024; // 64 KB
const MAX_BUFFERED_AMOUNT = 1024 * 1024; // 1 MB backpressure limit

function getIceServers(): RTCIceServer[] {
  const raw = process.env.NEXT_PUBLIC_ICE_SERVERS;
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed as RTCIceServer[];
    } catch {
      // fallback
    }
  }
  return [
    {
      urls: [
        "stun:stun.l.google.com:19302",
        "stun:stun1.l.google.com:19302",
        "stun:stun.cloudflare.com:3478",
      ],
    },
  ];
}

function makeId(prefix: string): string {
  const arr = new Uint8Array(8);
  crypto.getRandomValues(arr);
  return `${prefix}_${Array.from(arr)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")}`;
}

// Binary frame format: [4B transferIdLen][transferId UTF-8][4B fileIdLen][fileId UTF-8][4B chunkIndex][encryptedPayload]
function packChunkFrame(transferId: string, fileId: string, chunkIndex: number, payload: ArrayBuffer): ArrayBuffer {
  const enc = new TextEncoder();
  const tid = enc.encode(transferId);
  const fid = enc.encode(fileId);
  const headerLen = 12 + tid.byteLength + fid.byteLength;
  const out = new Uint8Array(headerLen + payload.byteLength);
  const view = new DataView(out.buffer);
  let offset = 0;
  view.setUint32(offset, tid.byteLength, false);
  offset += 4;
  out.set(tid, offset);
  offset += tid.byteLength;
  view.setUint32(offset, fid.byteLength, false);
  offset += 4;
  out.set(fid, offset);
  offset += fid.byteLength;
  view.setUint32(offset, chunkIndex, false);
  offset += 4;
  out.set(new Uint8Array(payload), offset);
  return out.buffer;
}

function unpackChunkFrame(buf: ArrayBuffer): {
  transferId: string;
  fileId: string;
  chunkIndex: number;
  payload: ArrayBuffer;
} {
  const dec = new TextDecoder();
  const view = new DataView(buf);
  let offset = 0;
  const tidLen = view.getUint32(offset, false);
  offset += 4;
  const transferId = dec.decode(new Uint8Array(buf, offset, tidLen));
  offset += tidLen;
  const fidLen = view.getUint32(offset, false);
  offset += 4;
  const fileId = dec.decode(new Uint8Array(buf, offset, fidLen));
  offset += fidLen;
  const chunkIndex = view.getUint32(offset, false);
  offset += 4;
  const payload = buf.slice(offset);
  return { transferId, fileId, chunkIndex, payload };
}

interface OutgoingSession {
  transferId: string;
  peerId: string;
  peerName: string;
  files: Map<string, File>;
  manifest: FileManifestItem[];
  aesKey: CryptoKey | null;
  pc: RTCPeerConnection | null;
  dc: RTCDataChannel | null;
  cancelled: boolean;
  sending: boolean;
  lastTickBytes: number;
  lastTickTime: number;
}

interface IncomingSession {
  transferId: string;
  peerId: string;
  peerName: string;
  manifest: FileManifestItem[];
  aesKey: CryptoKey | null;
  pc: RTCPeerConnection | null;
  receivedChunkSets: Map<string, Set<number>>;
  inspectedCount: number;
  lastTickBytes: number;
  lastTickTime: number;
}

export interface BeamDropEngineState {
  connected: boolean;
  reconnecting: boolean;
  deviceId: string;
  deviceName: string;
  deviceType: DeviceType;
  visibility: Visibility;
  pairCode: string;
  roomLabel: string;
  keyFingerprint: string;
  peers: PeerInfo[];
  transfers: ActiveTransfer[];
  pendingOffer: PendingOffer | null;
  pairError: string | null;
  pairedToast: string | null;
}

type Listener = (state: BeamDropEngineState) => void;

export class BeamDropEngine {
  private ws: WebSocket | null = null;
  private keyPair: DeviceKeyPair | null = null;
  private reconnectTimer: number | null = null;
  private destroyed = false;

  private listeners = new Set<Listener>();
  private outgoing = new Map<string, OutgoingSession>();
  private incoming = new Map<string, IncomingSession>();
  private pendingOffers = new Map<string, PendingOffer>();
  private transferMap = new Map<string, ActiveTransfer>();
  private objectUrls: string[] = [];

  private state: BeamDropEngineState = {
    connected: false,
    reconnecting: false,
    deviceId: "",
    deviceName: "My Device",
    deviceType: "desktop",
    visibility: "everyone",
    pairCode: "",
    roomLabel: "Connecting…",
    keyFingerprint: "",
    peers: [],
    transfers: [],
    pendingOffer: null,
    pairError: null,
    pairedToast: null,
  };

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }

  private emit(partial?: Partial<BeamDropEngineState>) {
    if (partial) {
      this.state = { ...this.state, ...partial };
    }
    const transfers = Array.from(this.transferMap.values()).sort((a, b) => b.startedAt - a.startedAt);
    this.state = { ...this.state, transfers };
    for (const l of this.listeners) l(this.state);
  }

  private updateTransfer(transferId: string, updater: (t: ActiveTransfer) => ActiveTransfer) {
    const cur = this.transferMap.get(transferId);
    if (!cur) return;
    this.transferMap.set(transferId, updater(cur));
    this.emit();
  }

  async start(): Promise<void> {
    if (typeof window === "undefined") return;
    this.destroyed = false;
    const deviceId = getOrCreateDeviceId();
    const deviceName = getDeviceName();
    const deviceType = detectDeviceType();
    const visibility = getVisibility();
    this.keyPair = await getOrCreateDeviceKeyPair();

    this.emit({
      deviceId,
      deviceName,
      deviceType,
      visibility,
      keyFingerprint: this.keyPair.fingerprint,
    });

    this.connectWs();
  }

  destroy(): void {
    this.destroyed = true;
    if (this.reconnectTimer !== null) window.clearTimeout(this.reconnectTimer);
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    for (const out of this.outgoing.values()) out.pc?.close();
    for (const inc of this.incoming.values()) inc.pc?.close();
    for (const url of this.objectUrls) URL.revokeObjectURL(url);
    this.objectUrls = [];
  }

  private connectWs(): void {
    if (this.destroyed || typeof window === "undefined") return;
    try {
      const ws = new WebSocket(WS_URL);
      this.ws = ws;

      ws.onopen = () => {
        if (this.destroyed) return;
        this.emit({ connected: true, reconnecting: false });
        ws.send(
          JSON.stringify({
            type: "hello",
            deviceId: this.state.deviceId,
            name: this.state.deviceName,
            deviceType: this.state.deviceType,
            visibility: this.state.visibility,
            publicKeyJwk: this.keyPair?.publicKeyJwk || null,
            blockedIds: getBlockedDevices().map((b) => b.deviceId),
          })
        );
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(String(event.data)) as Record<string, unknown>;
          void this.handleSignalMessage(msg);
        } catch {
          // ignore malformed frames
        }
      };

      ws.onclose = () => {
        if (this.destroyed) return;
        this.emit({ connected: false, reconnecting: true });
        this.reconnectTimer = window.setTimeout(() => this.connectWs(), 2500);
      };

      ws.onerror = () => {
        ws.close();
      };
    } catch {
      this.emit({ connected: false, reconnecting: true });
      this.reconnectTimer = window.setTimeout(() => this.connectWs(), 3000);
    }
  }

  private sendSignal(payload: Record<string, unknown>): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  updateDeviceName(name: string): void {
    const cleaned = persistDeviceName(name);
    this.emit({ deviceName: cleaned });
    this.sendSignal({ type: "update-profile", name: cleaned });
  }

  updateVisibility(visibility: Visibility): void {
    persistVisibility(visibility);
    this.emit({ visibility });
    this.sendSignal({ type: "update-profile", visibility });
  }

  syncBlockedList(): void {
    this.sendSignal({
      type: "update-profile",
      blockedIds: getBlockedDevices().map((b) => b.deviceId),
    });
  }

  blockPeer(peerId: string, peerName: string): void {
    blockDevice(peerId, peerName);
    this.syncBlockedList();
    this.emit({
      peers: this.state.peers.filter((p) => p.deviceId !== peerId),
      pendingOffer: this.state.pendingOffer?.from === peerId ? null : this.state.pendingOffer,
    });
  }

  pairByCode(code: string): void {
    this.emit({ pairError: null });
    this.sendSignal({ type: "pair-by-code", code });
  }

  clearMessages(): void {
    this.emit({ pairError: null, pairedToast: null });
  }

  private async handleSignalMessage(msg: Record<string, unknown>): Promise<void> {
    const type = String(msg.type || "");

    if (type === "welcome") {
      this.emit({
        pairCode: String(msg.pairCode || ""),
        roomLabel: String(msg.room || "Same Wi-Fi Network"),
        peers: (msg.peers as PeerInfo[]) || [],
      });
      return;
    }

    if (type === "peers") {
      this.emit({ peers: (msg.peers as PeerInfo[]) || [] });
      return;
    }

    if (type === "paired") {
      const peer = msg.peer as PeerInfo;
      this.emit({ pairedToast: `Paired with ${peer.name}`, pairError: null });
      window.setTimeout(() => {
        if (this.state.pairedToast === `Paired with ${peer.name}`) {
          this.emit({ pairedToast: null });
        }
      }, 4000);
      return;
    }

    if (type === "pair-error") {
      this.emit({ pairError: String(msg.message || "Could not pair with device.") });
      return;
    }

    if (type === "transfer-offer") {
      const transferId = String(msg.transferId || "");
      const from = String(msg.from || "");
      const fromName = String(msg.fromName || "Unknown device");
      const fromDeviceType = (msg.fromDeviceType as DeviceType) || "desktop";
      const fromPublicKeyJwk = (msg.fromPublicKeyJwk as JsonWebKey) || null;
      const files = (msg.files as FileManifestItem[]) || [];
      const totalBytes = files.reduce((a, f) => a + f.size, 0);

      const sasCode = await deriveSasCode(
        this.state.deviceId,
        from,
        this.keyPair?.publicKeyJwk || null,
        fromPublicKeyJwk,
        transferId
      );
      const keyFingerprint = await computeKeyFingerprint(fromPublicKeyJwk);
      const trusted = isTrustedDevice(from);
      const hasRisky = files.some((f) => f.isRiskyType);

      const offer: PendingOffer = {
        transferId,
        from,
        fromName,
        fromDeviceType,
        fromPublicKeyJwk,
        files,
        totalBytes,
        sasCode,
        isTrusted: Boolean(trusted),
        keyFingerprint,
      };

      // Auto-accept only if device is trusted AND explicitly enabled AND no risky files
      if (trusted?.autoAccept && !hasRisky) {
        await this.acceptOffer(offer, true);
        return;
      }

      this.pendingOffers.set(transferId, offer);
      this.emit({ pendingOffer: offer });
      return;
    }

    if (type === "transfer-accept") {
      const transferId = String(msg.transferId || "");
      const fromPublicKeyJwk = (msg.fromPublicKeyJwk as JsonWebKey) || null;
      const resumeMap = (msg.resumeMap as Record<string, number[]>) || {};
      const out = this.outgoing.get(transferId);
      if (!out || out.cancelled) return;

      if (this.keyPair && fromPublicKeyJwk) {
        out.aesKey = await deriveTransferAesKey(this.keyPair.privateKey, fromPublicKeyJwk, transferId);
      }

      this.updateTransfer(transferId, (t) => ({ ...t, status: "connecting" }));
      await this.initiateWebRtcOffer(out, resumeMap);
      return;
    }

    if (type === "transfer-decline") {
      const transferId = String(msg.transferId || "");
      const reason = msg.reason === "blocked" ? "Recipient declined the transfer." : "Receiver declined the transfer.";
      const out = this.outgoing.get(transferId);
      if (out) {
        out.cancelled = true;
        out.pc?.close();
        this.updateTransfer(transferId, (t) => ({ ...t, status: "declined", error: reason }));
        const cur = this.transferMap.get(transferId);
        if (cur) {
          void addHistoryEntry({
            id: makeId("hist"),
            transferId,
            direction: "send",
            channel: "nearby",
            peerName: cur.peerName,
            peerId: cur.peerId,
            files: cur.files.map((f) => ({ name: f.name, size: f.size, scanStatus: "not_scanned" })),
            totalBytes: cur.totalBytes,
            status: "declined",
            scanStatus: "not_scanned",
            durationMs: Date.now() - cur.startedAt,
            timestamp: Date.now(),
          });
        }
      }
      return;
    }

    if (type === "transfer-cancel") {
      const transferId = String(msg.transferId || "");
      this.handleRemoteCancel(transferId);
      return;
    }

    if (type === "transfer-resume") {
      const transferId = String(msg.transferId || "");
      const resumeMap = (msg.resumeMap as Record<string, number[]>) || {};
      const fromPublicKeyJwk = (msg.fromPublicKeyJwk as JsonWebKey) || null;
      const out = this.outgoing.get(transferId);
      if (out && !out.cancelled) {
        if (this.keyPair && fromPublicKeyJwk && !out.aesKey) {
          out.aesKey = await deriveTransferAesKey(this.keyPair.privateKey, fromPublicKeyJwk, transferId);
        }
        out.pc?.close();
        this.updateTransfer(transferId, (t) => ({ ...t, status: "connecting", error: undefined }));
        await this.initiateWebRtcOffer(out, resumeMap);
      }
      return;
    }

    if (type === "signal") {
      const transferId = String(msg.transferId || "");
      const payload = msg.signal as { sdp?: RTCSessionDescriptionInit; candidate?: RTCIceCandidateInit };
      const out = this.outgoing.get(transferId);
      const inc = this.incoming.get(transferId);
      const pc = out?.pc || inc?.pc;

      if (!pc && payload.sdp?.type === "offer" && inc) {
        await this.handleWebRtcOffer(inc, payload.sdp);
        return;
      }

      if (!pc) return;
      if (payload.sdp) {
        await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
        if (payload.sdp.type === "offer") {
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          this.sendSignal({
            type: "signal",
            to: String(msg.from),
            transferId,
            signal: { sdp: pc.localDescription },
          });
        }
      } else if (payload.candidate) {
        await pc.addIceCandidate(new RTCIceCandidate(payload.candidate)).catch(() => undefined);
      }
      return;
    }

    if (type === "peer-offline") {
      const transferId = msg.transferId ? String(msg.transferId) : "";
      if (transferId && this.transferMap.has(transferId)) {
        this.updateTransfer(transferId, (t) =>
          t.status === "completed" || t.status === "cancelled"
            ? t
            : { ...t, status: "interrupted", error: "Peer went offline. You can resume once they reconnect." }
        );
      }
    }
  }

  /**
   * Sends multiple files to one or more selected peers simultaneously via direct WebRTC P2P.
   */
  async sendFilesToPeers(files: Array<{ file: File; relativePath: string }>, peers: PeerInfo[]): Promise<void> {
    if (files.length === 0 || peers.length === 0) return;

    for (const peer of peers) {
      const transferId = makeId("tx");
      const fileMap = new Map<string, File>();
      const manifest: FileManifestItem[] = files.map((item) => {
        const fid = makeId("f");
        fileMap.set(fid, item.file);
        const quick = quickCheckFileName(item.file.name);
        return {
          id: fid,
          name: item.file.name,
          relativePath: item.relativePath || item.file.name,
          size: item.file.size,
          mimeType: item.file.type || "application/octet-stream",
          totalChunks: Math.max(1, Math.ceil(item.file.size / CHUNK_SIZE)),
          isRiskyType: quick.isRisky,
          riskReasons: quick.reasons,
        };
      });

      const totalBytes = manifest.reduce((a, f) => a + f.size, 0);
      const sasCode = await deriveSasCode(
        this.state.deviceId,
        peer.deviceId,
        this.keyPair?.publicKeyJwk || null,
        peer.publicKeyJwk,
        transferId
      );

      const session: OutgoingSession = {
        transferId,
        peerId: peer.deviceId,
        peerName: peer.name,
        files: fileMap,
        manifest,
        aesKey: null,
        pc: null,
        dc: null,
        cancelled: false,
        sending: false,
        lastTickBytes: 0,
        lastTickTime: Date.now(),
      };
      this.outgoing.set(transferId, session);

      this.transferMap.set(transferId, {
        transferId,
        direction: "send",
        peerId: peer.deviceId,
        peerName: peer.name,
        sasCode,
        encrypted: true,
        status: "awaiting_accept",
        files: manifest.map((m) => ({
          id: m.id,
          name: m.name,
          relativePath: m.relativePath,
          size: m.size,
          mimeType: m.mimeType,
          transferredBytes: 0,
          totalChunks: m.totalChunks,
          receivedChunks: 0,
          status: "queued",
        })),
        totalBytes,
        transferredBytes: 0,
        speedBps: 0,
        etaSeconds: null,
        startedAt: Date.now(),
      });
      this.emit();

      this.sendSignal({
        type: "transfer-offer",
        to: peer.deviceId,
        transferId,
        files: manifest,
      });
    }
  }

  async acceptOffer(offer: PendingOffer, trustSender = false): Promise<void> {
    this.pendingOffers.delete(offer.transferId);
    const nextPending = this.pendingOffers.values().next().value || null;
    this.emit({ pendingOffer: nextPending });

    if (trustSender) {
      saveTrustedDevice({
        deviceId: offer.from,
        name: offer.fromName,
        deviceType: offer.fromDeviceType,
        keyFingerprint: offer.keyFingerprint,
        trustedAt: Date.now(),
        lastSeen: Date.now(),
        autoAccept: false,
      });
    }

    const aesKey =
      this.keyPair && offer.fromPublicKeyJwk
        ? await deriveTransferAesKey(this.keyPair.privateKey, offer.fromPublicKeyJwk, offer.transferId)
        : null;

    // Check IndexedDB for any previously received chunks to resume cleanly
    const resumeMap: Record<string, number[]> = {};
    const receivedSets = new Map<string, Set<number>>();
    for (const f of offer.files) {
      try {
        const idx = await getReceivedChunkIndices(offer.transferId, f.id);
        receivedSets.set(f.id, new Set(idx));
        if (idx.length > 0) resumeMap[f.id] = idx;
      } catch {
        receivedSets.set(f.id, new Set());
      }
    }

    const inc: IncomingSession = {
      transferId: offer.transferId,
      peerId: offer.from,
      peerName: offer.fromName,
      manifest: offer.files,
      aesKey,
      pc: null,
      receivedChunkSets: receivedSets,
      inspectedCount: 0,
      lastTickBytes: 0,
      lastTickTime: Date.now(),
    };
    this.incoming.set(offer.transferId, inc);

    this.transferMap.set(offer.transferId, {
      transferId: offer.transferId,
      direction: "receive",
      peerId: offer.from,
      peerName: offer.fromName,
      sasCode: offer.sasCode,
      encrypted: true,
      status: "connecting",
      files: offer.files.map((m) => ({
        id: m.id,
        name: m.name,
        relativePath: m.relativePath,
        size: m.size,
        mimeType: m.mimeType,
        transferredBytes: (receivedSets.get(m.id)?.size || 0) * CHUNK_SIZE,
        totalChunks: m.totalChunks,
        receivedChunks: receivedSets.get(m.id)?.size || 0,
        status: "queued",
      })),
      totalBytes: offer.totalBytes,
      transferredBytes: 0,
      speedBps: 0,
      etaSeconds: null,
      startedAt: Date.now(),
    });
    this.emit();

    this.sendSignal({
      type: "transfer-accept",
      to: offer.from,
      transferId: offer.transferId,
      resumeMap,
    });
  }

  declineOffer(offer: PendingOffer): void {
    this.pendingOffers.delete(offer.transferId);
    const nextPending = this.pendingOffers.values().next().value || null;
    this.emit({ pendingOffer: nextPending });
    this.sendSignal({
      type: "transfer-decline",
      to: offer.from,
      transferId: offer.transferId,
    });
  }

  async resumeTransfer(transferId: string): Promise<void> {
    const inc = this.incoming.get(transferId);
    if (inc) {
      const resumeMap: Record<string, number[]> = {};
      for (const f of inc.manifest) {
        const set = inc.receivedChunkSets.get(f.id) || new Set();
        resumeMap[f.id] = Array.from(set).sort((a, b) => a - b);
      }
      this.updateTransfer(transferId, (t) => ({ ...t, status: "connecting", error: undefined }));
      this.sendSignal({
        type: "transfer-resume",
        to: inc.peerId,
        transferId,
        resumeMap,
      });
      return;
    }
    const out = this.outgoing.get(transferId);
    if (out && !out.cancelled) {
      this.updateTransfer(transferId, (t) => ({ ...t, status: "connecting", error: undefined }));
      await this.initiateWebRtcOffer(out, {});
    }
  }

  cancelTransfer(transferId: string): void {
    const out = this.outgoing.get(transferId);
    if (out) {
      out.cancelled = true;
      out.pc?.close();
      this.sendSignal({ type: "transfer-cancel", to: out.peerId, transferId });
    }
    const inc = this.incoming.get(transferId);
    if (inc) {
      inc.pc?.close();
      this.sendSignal({ type: "transfer-cancel", to: inc.peerId, transferId });
      void clearTransferChunks(transferId);
    }
    this.updateTransfer(transferId, (t) => ({ ...t, status: "cancelled", speedBps: 0, etaSeconds: null }));
    const cur = this.transferMap.get(transferId);
    if (cur) {
      void addHistoryEntry({
        id: makeId("hist"),
        transferId,
        direction: cur.direction,
        channel: "nearby",
        peerName: cur.peerName,
        peerId: cur.peerId,
        files: cur.files.map((f) => ({ name: f.name, size: f.size, scanStatus: f.inspection?.status || "not_scanned" })),
        totalBytes: cur.totalBytes,
        status: "cancelled",
        scanStatus: "not_scanned",
        durationMs: Date.now() - cur.startedAt,
        timestamp: Date.now(),
      });
    }
  }

  dismissTransfer(transferId: string): void {
    const cur = this.transferMap.get(transferId);
    if (cur) {
      for (const f of cur.files) {
        if (f.downloadUrl) URL.revokeObjectURL(f.downloadUrl);
      }
    }
    this.transferMap.delete(transferId);
    this.outgoing.delete(transferId);
    this.incoming.delete(transferId);
    this.emit();
  }

  acknowledgeFileRisk(transferId: string, fileId: string): void {
    this.updateTransfer(transferId, (t) => ({
      ...t,
      files: t.files.map((f) => (f.id === fileId ? { ...f, riskAcknowledged: true } : f)),
    }));
  }

  private handleRemoteCancel(transferId: string): void {
    const out = this.outgoing.get(transferId);
    if (out) {
      out.cancelled = true;
      out.pc?.close();
    }
    const inc = this.incoming.get(transferId);
    if (inc) {
      inc.pc?.close();
      void clearTransferChunks(transferId);
    }
    this.updateTransfer(transferId, (t) => ({ ...t, status: "cancelled", error: "Cancelled by remote device." }));
  }

  private async initiateWebRtcOffer(
    out: OutgoingSession,
    resumeMap: Record<string, number[]>
  ): Promise<void> {
    const pc = new RTCPeerConnection({ iceServers: getIceServers() });
    out.pc = pc;

    pc.onicecandidate = (e) => {
      if (e.candidate) {
        this.sendSignal({
          type: "signal",
          to: out.peerId,
          transferId: out.transferId,
          signal: { candidate: e.candidate },
        });
      }
    };

    pc.onconnectionstatechange = () => {
      if (out.cancelled) return;
      if (pc.connectionState === "disconnected" || pc.connectionState === "failed") {
        this.updateTransfer(out.transferId, (t) =>
          t.status === "completed" || t.status === "cancelled"
            ? t
            : {
                ...t,
                status: "interrupted",
                speedBps: 0,
                etaSeconds: null,
                error: "Connection dropped. Click Resume when peer is back online.",
              }
        );
      }
    };

    const dc = pc.createDataChannel("beamdrop-file-stream", { ordered: true });
    dc.binaryType = "arraybuffer";
    dc.bufferedAmountLowThreshold = 256 * 1024;
    out.dc = dc;

    dc.onopen = () => {
      if (out.cancelled || out.sending) return;
      out.sending = true;
      void this.streamOutgoingFiles(out, dc, resumeMap);
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    this.sendSignal({
      type: "signal",
      to: out.peerId,
      transferId: out.transferId,
      signal: { sdp: pc.localDescription },
    });
  }

  private async handleWebRtcOffer(inc: IncomingSession, sdp: RTCSessionDescriptionInit): Promise<void> {
    const pc = new RTCPeerConnection({ iceServers: getIceServers() });
    inc.pc = pc;

    pc.onicecandidate = (e) => {
      if (e.candidate) {
        this.sendSignal({
          type: "signal",
          to: inc.peerId,
          transferId: inc.transferId,
          signal: { candidate: e.candidate },
        });
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "disconnected" || pc.connectionState === "failed") {
        this.updateTransfer(inc.transferId, (t) =>
          t.status === "completed" || t.status === "cancelled"
            ? t
            : {
                ...t,
                status: "interrupted",
                speedBps: 0,
                etaSeconds: null,
                error: "Connection dropped — received chunks saved locally. Click Resume to continue.",
              }
        );
      }
    };

    pc.ondatachannel = (event) => {
      const dc = event.channel;
      dc.binaryType = "arraybuffer";
      dc.onmessage = (msgEvent) => {
        if (typeof msgEvent.data === "string") {
          try {
            const ctrl = JSON.parse(msgEvent.data) as { type: string; fileId?: string };
            if (ctrl.type === "file-done" && ctrl.fileId) {
              void this.finalizeIncomingFile(inc, ctrl.fileId);
            }
          } catch {
            // ignore
          }
          return;
        }
        void this.handleIncomingBinary(inc, msgEvent.data as ArrayBuffer);
      };
    };

    await pc.setRemoteDescription(new RTCSessionDescription(sdp));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    this.sendSignal({
      type: "signal",
      to: inc.peerId,
      transferId: inc.transferId,
      signal: { sdp: pc.localDescription },
    });
  }

  private async streamOutgoingFiles(
    out: OutgoingSession,
    dc: RTCDataChannel,
    resumeMap: Record<string, number[]>
  ): Promise<void> {
    this.updateTransfer(out.transferId, (t) => ({ ...t, status: "transferring" }));
    let totalSent = 0;
    const totalBytes = out.manifest.reduce((a, f) => a + f.size, 0);
    let emaSpeed = 0;
    out.lastTickTime = Date.now();
    out.lastTickBytes = 0;

    try {
      for (const meta of out.manifest) {
        if (out.cancelled) break;
        const file = out.files.get(meta.id);
        if (!file) continue;

        const alreadyHave = new Set(resumeMap[meta.id] || []);
        this.updateTransfer(out.transferId, (t) => ({
          ...t,
          files: t.files.map((f) => (f.id === meta.id ? { ...f, status: "transferring" } : f)),
        }));

        let fileSent = 0;
        for (let chunkIdx = 0; chunkIdx < meta.totalChunks; chunkIdx++) {
          if (out.cancelled) break;
          if (dc.readyState !== "open") {
            throw new Error("DataChannel closed mid-transfer.");
          }

          const start = chunkIdx * CHUNK_SIZE;
          const end = Math.min(start + CHUNK_SIZE, file.size);
          const chunkLen = end - start;

          if (alreadyHave.has(chunkIdx)) {
            fileSent += chunkLen;
            totalSent += chunkLen;
            continue;
          }

          // Backpressure wait so we never overwhelm WebRTC SCTP buffer
          if (dc.bufferedAmount > MAX_BUFFERED_AMOUNT) {
            await new Promise<void>((resolve) => {
              const timer = window.setTimeout(resolve, 100);
              dc.addEventListener(
                "bufferedamountlow",
                () => {
                  window.clearTimeout(timer);
                  resolve();
                },
                { once: true }
              );
            });
          }

          const sliceBuf = await file.slice(start, end).arrayBuffer();
          const encrypted = out.aesKey ? await encryptChunk(out.aesKey, sliceBuf) : sliceBuf;
          const frame = packChunkFrame(out.transferId, meta.id, chunkIdx, encrypted);
          dc.send(frame);

          fileSent += chunkLen;
          totalSent += chunkLen;

          const now = Date.now();
          if (now - out.lastTickTime >= 150 || chunkIdx === meta.totalChunks - 1) {
            const dt = Math.max(0.05, (now - out.lastTickTime) / 1000);
            const instant = (totalSent - out.lastTickBytes) / dt;
            emaSpeed = emaSpeed === 0 ? instant : emaSpeed * 0.65 + instant * 0.35;
            const remaining = Math.max(0, totalBytes - totalSent);
            const eta = emaSpeed > 0 ? remaining / emaSpeed : null;
            out.lastTickTime = now;
            out.lastTickBytes = totalSent;

            this.updateTransfer(out.transferId, (t) => ({
              ...t,
              transferredBytes: totalSent,
              speedBps: emaSpeed,
              etaSeconds: eta,
              files: t.files.map((f) =>
                f.id === meta.id ? { ...f, transferredBytes: fileSent, receivedChunks: chunkIdx + 1 } : f
              ),
            }));
          }
        }

        if (!out.cancelled) {
          dc.send(JSON.stringify({ type: "file-done", fileId: meta.id }));
          this.updateTransfer(out.transferId, (t) => ({
            ...t,
            files: t.files.map((f) =>
              f.id === meta.id ? { ...f, status: "completed", transferredBytes: f.size } : f
            ),
          }));
        }
      }

      if (!out.cancelled) {
        const completedAt = Date.now();
        this.updateTransfer(out.transferId, (t) => ({
          ...t,
          status: "completed",
          transferredBytes: t.totalBytes,
          speedBps: 0,
          etaSeconds: 0,
          completedAt,
        }));
        const cur = this.transferMap.get(out.transferId);
        if (cur) {
          void addHistoryEntry({
            id: makeId("hist"),
            transferId: out.transferId,
            direction: "send",
            channel: "nearby",
            peerName: cur.peerName,
            peerId: cur.peerId,
            files: cur.files.map((f) => ({ name: f.name, size: f.size, scanStatus: "not_scanned" })),
            totalBytes: cur.totalBytes,
            status: "completed",
            scanStatus: "not_scanned",
            durationMs: completedAt - cur.startedAt,
            timestamp: completedAt,
          });
        }
      }
    } catch (err) {
      out.sending = false;
      this.updateTransfer(out.transferId, (t) => ({
        ...t,
        status: "interrupted",
        speedBps: 0,
        etaSeconds: null,
        error: err instanceof Error ? err.message : "Transfer interrupted.",
      }));
    }
  }

  private async handleIncomingBinary(inc: IncomingSession, raw: ArrayBuffer): Promise<void> {
    try {
      const { fileId, chunkIndex, payload } = unpackChunkFrame(raw);
      const plain = inc.aesKey ? await decryptChunk(inc.aesKey, payload) : payload;
      await saveReceivedChunk(inc.transferId, fileId, chunkIndex, plain);

      let set = inc.receivedChunkSets.get(fileId);
      if (!set) {
        set = new Set();
        inc.receivedChunkSets.set(fileId, set);
      }
      set.add(chunkIndex);

      const meta = inc.manifest.find((m) => m.id === fileId);
      const cur = this.transferMap.get(inc.transferId);
      if (!cur || !meta) return;

      const transferredTotal = inc.manifest.reduce((acc, m) => {
        const count = inc.receivedChunkSets.get(m.id)?.size || 0;
        return acc + Math.min(m.size, count * CHUNK_SIZE);
      }, 0);

      const now = Date.now();
      let speed = cur.speedBps;
      let eta = cur.etaSeconds;
      if (now - inc.lastTickTime >= 150 || set.size === meta.totalChunks) {
        const dt = Math.max(0.05, (now - inc.lastTickTime) / 1000);
        const instant = Math.max(0, transferredTotal - inc.lastTickBytes) / dt;
        speed = speed === 0 ? instant : speed * 0.65 + instant * 0.35;
        eta = speed > 0 ? Math.max(0, cur.totalBytes - transferredTotal) / speed : null;
        inc.lastTickTime = now;
        inc.lastTickBytes = transferredTotal;
      }

      this.updateTransfer(inc.transferId, (t) => ({
        ...t,
        status: "transferring",
        transferredBytes: transferredTotal,
        speedBps: speed,
        etaSeconds: eta,
        files: t.files.map((f) =>
          f.id === fileId
            ? {
                ...f,
                status: "transferring",
                receivedChunks: set!.size,
                transferredBytes: Math.min(f.size, set!.size * CHUNK_SIZE),
              }
            : f
        ),
      }));
    } catch (err) {
      this.updateTransfer(inc.transferId, (t) => ({
        ...t,
        status: "error",
        error: err instanceof Error ? err.message : "Failed to decrypt incoming chunk.",
      }));
    }
  }

  private async finalizeIncomingFile(inc: IncomingSession, fileId: string): Promise<void> {
    const meta = inc.manifest.find((m) => m.id === fileId);
    if (!meta) return;

    const blob = await assembleReceivedFile(inc.transferId, fileId, meta.mimeType);
    const inspection = await inspectReceivedBlob(blob, meta.name, async (sha256) => {
      const res = await api.checkHashReputation(sha256);
      return res.report;
    });

    let downloadUrl: string | undefined;
    let fileStatus: ActiveTransferFile["status"] = "completed";
    if (inspection.status === "blocked") {
      fileStatus = "blocked";
    } else {
      downloadUrl = URL.createObjectURL(blob);
      this.objectUrls.push(downloadUrl);
    }

    inc.inspectedCount++;
    const allDone = inc.inspectedCount >= inc.manifest.length;

    this.updateTransfer(inc.transferId, (t) => ({
      ...t,
      status: allDone ? "completed" : t.status,
      completedAt: allDone ? Date.now() : t.completedAt,
      speedBps: allDone ? 0 : t.speedBps,
      etaSeconds: allDone ? 0 : t.etaSeconds,
      files: t.files.map((f) =>
        f.id === fileId
          ? {
              ...f,
              status: fileStatus,
              transferredBytes: f.size,
              inspection,
              downloadUrl,
            }
          : f
      ),
    }));

    if (allDone) {
      await clearTransferChunks(inc.transferId);
      const cur = this.transferMap.get(inc.transferId);
      if (cur) {
        const statuses = cur.files.map((f) => f.inspection?.status || "not_scanned");
        const aggregate: ScanStatus = statuses.includes("blocked")
          ? "blocked"
          : statuses.includes("risky_type")
            ? "risky_type"
            : statuses.includes("not_scanned")
              ? "not_scanned"
              : "scanned";
        void addHistoryEntry({
          id: makeId("hist"),
          transferId: inc.transferId,
          direction: "receive",
          channel: "nearby",
          peerName: cur.peerName,
          peerId: cur.peerId,
          files: cur.files.map((f) => ({
            name: f.name,
            size: f.size,
            scanStatus: f.inspection?.status || "not_scanned",
            summary: f.inspection?.summary,
          })),
          totalBytes: cur.totalBytes,
          status: aggregate === "blocked" ? "blocked" : "completed",
          scanStatus: aggregate,
          durationMs: Date.now() - cur.startedAt,
          timestamp: Date.now(),
        });
      }
    }
  }
}

let singletonEngine: BeamDropEngine | null = null;

export function getBeamDropEngine(): BeamDropEngine {
  if (!singletonEngine) {
    singletonEngine = new BeamDropEngine();
  }
  return singletonEngine;
}
