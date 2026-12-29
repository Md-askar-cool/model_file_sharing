import type { PublicUser, SecurityStatus, SharedLink } from "./types";

export const API_URL = (process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000").replace(/\/$/, "");
export const WS_URL =
  process.env.NEXT_PUBLIC_WS_URL ||
  `${API_URL.replace(/^http/i, "ws")}/ws`;

export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !(init.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const res = await fetch(`${API_URL}${path}`, {
    ...init,
    headers,
    credentials: "include",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error((data as { error?: string }).error || `Request failed (${res.status})`) as Error & {
      status?: number;
      data?: Record<string, unknown>;
    };
    err.status = res.status;
    err.data = data as Record<string, unknown>;
    throw err;
  }
  return data as T;
}

export const api = {
  getAuthConfig: () => apiFetch<{ emailAuthEnabled: boolean; googleEnabled: boolean }>("/api/auth/config"),
  getMe: () => apiFetch<{ user: PublicUser | null }>("/api/auth/me"),
  register: (payload: { email: string; password: string; name: string }) =>
    apiFetch<{ user: PublicUser; token: string }>("/api/auth/register", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  login: (payload: { email: string; password: string }) =>
    apiFetch<{ user: PublicUser; token: string }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  logout: () => apiFetch<{ ok: boolean }>("/api/auth/logout", { method: "POST" }),
  googleLoginUrl: (returnTo = "/links") => `${API_URL}/api/auth/google?returnTo=${encodeURIComponent(returnTo)}`,

  listLinks: () => apiFetch<{ links: SharedLink[] }>("/api/links"),
  deleteLink: (id: string) => apiFetch<{ ok: boolean }>(`/api/links/${encodeURIComponent(id)}`, { method: "DELETE" }),
  getPublicLink: (token: string) => apiFetch<{ link: SharedLink }>(`/api/links/public/${encodeURIComponent(token)}`),
  unlockPublicLink: (token: string, password: string) =>
    apiFetch<{ link: SharedLink }>(`/api/links/public/${encodeURIComponent(token)}/unlock`, {
      method: "POST",
      body: JSON.stringify({ password }),
    }),

  getSecurityStatus: () => apiFetch<SecurityStatus>("/api/security/status"),
  checkHashReputation: (sha256: string) =>
    apiFetch<{
      report: { status: string; engine: string; summary: string; detections: number };
    }>("/api/security/hash-check", {
      method: "POST",
      body: JSON.stringify({ sha256 }),
    }),
  reportLink: (payload: { token: string; reason: string; details?: string }) =>
    apiFetch<{ ok: boolean; flagged?: boolean; message: string }>("/api/security/reports", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  getBlockedSenders: () =>
    apiFetch<{ blocked: Array<{ id: string; senderId: string; label: string; createdAt: number }> }>(
      "/api/security/blocked"
    ),
  blockSender: (senderId: string, label: string) =>
    apiFetch<{ ok: boolean }>("/api/security/blocked", {
      method: "POST",
      body: JSON.stringify({ senderId, label }),
    }),
  unblockSender: (senderId: string) =>
    apiFetch<{ ok: boolean }>(`/api/security/blocked/${encodeURIComponent(senderId)}`, {
      method: "DELETE",
    }),
};
