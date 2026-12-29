import type { BlockedDevice, DeviceType, TrustedDevice, Visibility } from "./types";

const DEVICE_ID_KEY = "beamdrop_device_id_v1";
const DEVICE_NAME_KEY = "beamdrop_device_name_v1";
const VISIBILITY_KEY = "beamdrop_visibility_v1";
const TRUSTED_KEY = "beamdrop_trusted_devices_v1";
const BLOCKED_KEY = "beamdrop_blocked_devices_v1";

const ADJECTIVES = ["Swift", "Bright", "Calm", "Clever", "Crisp", "Nova", "Silver", "Solar", "Amber", "Azure"];
const NOUNS = ["Falcon", "Comet", "Cedar", "Harbor", "Orbit", "Prism", "Beacon", "River", "Spark", "Pulse"];

export function detectDeviceType(): DeviceType {
  if (typeof navigator === "undefined") return "desktop";
  const ua = navigator.userAgent.toLowerCase();
  if (/ipad|tablet/.test(ua)) return "tablet";
  if (/mobi|android|iphone/.test(ua)) return "mobile";
  return "desktop";
}

function generateDefaultName(): string {
  const a = ADJECTIVES[Math.floor(Math.random() * ADJECTIVES.length)];
  const n = NOUNS[Math.floor(Math.random() * NOUNS.length)];
  const type = detectDeviceType();
  const suffix = type === "mobile" ? "Phone" : type === "tablet" ? "Tablet" : "PC";
  return `${a} ${n} ${suffix}`;
}

export function getOrCreateDeviceId(): string {
  if (typeof window === "undefined") return "ssr-device";
  let id = localStorage.getItem(DEVICE_ID_KEY);
  if (!id || id.length < 8) {
    const arr = new Uint8Array(12);
    crypto.getRandomValues(arr);
    id = Array.from(arr)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    localStorage.setItem(DEVICE_ID_KEY, id);
  }
  return id;
}

export function getDeviceName(): string {
  if (typeof window === "undefined") return "My Device";
  let name = localStorage.getItem(DEVICE_NAME_KEY);
  if (!name || !name.trim()) {
    name = generateDefaultName();
    localStorage.setItem(DEVICE_NAME_KEY, name);
  }
  return name;
}

export function setDeviceName(name: string): string {
  const cleaned = name.trim().slice(0, 48) || generateDefaultName();
  if (typeof window !== "undefined") {
    localStorage.setItem(DEVICE_NAME_KEY, cleaned);
  }
  return cleaned;
}

export function getVisibility(): Visibility {
  if (typeof window === "undefined") return "everyone";
  return localStorage.getItem(VISIBILITY_KEY) === "hidden" ? "hidden" : "everyone";
}

export function setVisibility(v: Visibility): void {
  if (typeof window !== "undefined") {
    localStorage.setItem(VISIBILITY_KEY, v);
  }
}

export function getTrustedDevices(): TrustedDevice[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(TRUSTED_KEY);
    return raw ? (JSON.parse(raw) as TrustedDevice[]) : [];
  } catch {
    return [];
  }
}

export function saveTrustedDevice(device: TrustedDevice): TrustedDevice[] {
  const list = getTrustedDevices();
  const idx = list.findIndex((d) => d.deviceId === device.deviceId);
  if (idx >= 0) {
    list[idx] = { ...list[idx], ...device, lastSeen: Date.now() };
  } else {
    list.unshift(device);
  }
  localStorage.setItem(TRUSTED_KEY, JSON.stringify(list));
  return list;
}

export function removeTrustedDevice(deviceId: string): TrustedDevice[] {
  const next = getTrustedDevices().filter((d) => d.deviceId !== deviceId);
  localStorage.setItem(TRUSTED_KEY, JSON.stringify(next));
  return next;
}

export function toggleTrustedAutoAccept(deviceId: string, autoAccept: boolean): TrustedDevice[] {
  const next = getTrustedDevices().map((d) => (d.deviceId === deviceId ? { ...d, autoAccept } : d));
  localStorage.setItem(TRUSTED_KEY, JSON.stringify(next));
  return next;
}

export function isTrustedDevice(deviceId: string): TrustedDevice | undefined {
  return getTrustedDevices().find((d) => d.deviceId === deviceId);
}

export function getBlockedDevices(): BlockedDevice[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(BLOCKED_KEY);
    return raw ? (JSON.parse(raw) as BlockedDevice[]) : [];
  } catch {
    return [];
  }
}

export function blockDevice(deviceId: string, name: string): BlockedDevice[] {
  const list = getBlockedDevices().filter((b) => b.deviceId !== deviceId);
  list.unshift({ deviceId, name, blockedAt: Date.now() });
  localStorage.setItem(BLOCKED_KEY, JSON.stringify(list));
  // Also remove from trusted if previously trusted
  removeTrustedDevice(deviceId);
  return list;
}

export function unblockDevice(deviceId: string): BlockedDevice[] {
  const next = getBlockedDevices().filter((b) => b.deviceId !== deviceId);
  localStorage.setItem(BLOCKED_KEY, JSON.stringify(next));
  return next;
}
