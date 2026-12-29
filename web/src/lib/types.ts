export type ScanStatus = "pending" | "scanned" | "not_scanned" | "risky_type" | "blocked";
export type Visibility = "everyone" | "hidden";
export type DeviceType = "desktop" | "mobile" | "tablet";

export interface PeerInfo {
  deviceId: string;
  name: string;
  deviceType: DeviceType;
  visibility: Visibility;
  pairCode: string;
  publicKeyJwk: JsonWebKey | null;
  joinedAt: number;
}

export interface TrustedDevice {
  deviceId: string;
  name: string;
  deviceType: DeviceType;
  keyFingerprint: string;
  trustedAt: number;
  lastSeen: number;
  autoAccept: boolean;
}

export interface BlockedDevice {
  deviceId: string;
  name: string;
  blockedAt: number;
}

export interface FileManifestItem {
  id: string;
  name: string;
  relativePath: string;
  size: number;
  mimeType: string;
  totalChunks: number;
  isRiskyType?: boolean;
  riskReasons?: string[];
}

export interface InspectedFileResult {
  status: ScanStatus;
  reasons: string[];
  summary: string;
  sha256: string;
  engine: string;
}

export interface ActiveTransferFile {
  id: string;
  name: string;
  relativePath: string;
  size: number;
  mimeType: string;
  transferredBytes: number;
  totalChunks: number;
  receivedChunks: number;
  status: "queued" | "transferring" | "paused" | "completed" | "failed" | "cancelled" | "blocked";
  inspection?: InspectedFileResult;
  downloadUrl?: string;
  riskAcknowledged?: boolean;
}

export interface ActiveTransfer {
  transferId: string;
  direction: "send" | "receive";
  peerId: string;
  peerName: string;
  sasCode: string;
  encrypted: boolean;
  status:
    | "awaiting_accept"
    | "connecting"
    | "transferring"
    | "interrupted"
    | "completed"
    | "declined"
    | "cancelled"
    | "error";
  error?: string;
  files: ActiveTransferFile[];
  totalBytes: number;
  transferredBytes: number;
  speedBps: number;
  etaSeconds: number | null;
  startedAt: number;
  completedAt?: number;
}

export interface PendingOffer {
  transferId: string;
  from: string;
  fromName: string;
  fromDeviceType: DeviceType;
  fromPublicKeyJwk: JsonWebKey | null;
  files: FileManifestItem[];
  totalBytes: number;
  sasCode: string;
  isTrusted: boolean;
  keyFingerprint: string;
}

export interface HistoryEntry {
  id: string;
  transferId: string;
  direction: "send" | "receive";
  channel: "nearby" | "link";
  peerName: string;
  peerId?: string;
  files: Array<{
    name: string;
    size: number;
    scanStatus: ScanStatus;
    summary?: string;
  }>;
  totalBytes: number;
  status: "completed" | "cancelled" | "declined" | "blocked" | "failed";
  scanStatus: ScanStatus;
  durationMs: number;
  timestamp: number;
}

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  provider: "email" | "google";
  createdAt: number;
}

export interface LinkFileMeta {
  id: string;
  name: string;
  relativePath?: string;
  mimeType?: string;
  sizeBytes: number;
  sha256?: string;
  scanStatus: ScanStatus;
  scanEngine: string;
  scanSummary: string;
  riskyReasons: string[];
}

export interface SharedLink {
  id?: string;
  token: string;
  shareUrl?: string;
  title: string;
  hasPassword: boolean;
  singleUse: boolean;
  maxDownloads: number | null;
  downloadCount: number;
  expiresAt: number;
  status: "active" | "expired" | "consumed" | "deleted" | "blocked" | "flagged";
  scanStatus: ScanStatus;
  totalBytes: number;
  fileCount: number;
  createdAt: number;
  reportCount?: number;
  ownerId?: string;
  files: LinkFileMeta[];
}

export interface SecurityStatus {
  scanner: {
    localHeuristics: boolean;
    clamavEnabled: boolean;
    virustotalEnabled: boolean;
    virustotalUploadUnknown: boolean;
    requireExternalAv: boolean;
  };
  storageProvider: "local" | "s3";
  googleOAuthEnabled: boolean;
  encryption: {
    inTransit: string;
    p2pEnvelope: string;
    atRest: string;
  };
}
