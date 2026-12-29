import type { Request, Response, NextFunction } from "express";
import { config } from "./config.js";
import { getDb, type UserRow } from "./db.js";
import { randomId, randomToken, sha256Hex } from "./crypto.js";

export const SESSION_COOKIE_NAME = "bd_session";

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  provider: "email" | "google";
  createdAt: number;
}

export function toPublicUser(row: UserRow): PublicUser {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    avatarUrl: row.avatar_url,
    provider: row.google_id ? "google" : "email",
    createdAt: row.created_at,
  };
}

export function createSession(userId: string): { token: string; expiresAt: number } {
  const db = getDb();
  const id = randomId(12);
  const token = randomToken(32);
  const tokenHash = sha256Hex(token);
  const now = Date.now();
  const expiresAt = now + config.sessionTtlMs;

  db.prepare(
    `INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?)`
  ).run(id, userId, tokenHash, expiresAt, now);

  return { token, expiresAt };
}

export function setSessionCookie(res: Response, token: string, expiresAt: number): void {
  res.cookie(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: config.isProd ? "none" : "lax",
    secure: config.isProd,
    expires: new Date(expiresAt),
    path: "/",
  });
}

export function clearSessionCookie(res: Response): void {
  res.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    sameSite: config.isProd ? "none" : "lax",
    secure: config.isProd,
    path: "/",
  });
}

export function revokeSession(token: string): void {
  const db = getDb();
  const tokenHash = sha256Hex(token);
  db.prepare(`DELETE FROM sessions WHERE token_hash = ?`).run(tokenHash);
}

export function extractSessionToken(req: Request): string | null {
  const cookieToken = req.cookies?.[SESSION_COOKIE_NAME];
  if (typeof cookieToken === "string" && cookieToken.length > 0) return cookieToken;
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith("Bearer ")) {
    const bearer = authHeader.slice(7).trim();
    if (bearer.length > 0) return bearer;
  }
  return null;
}

export function getUserFromRequest(req: Request): UserRow | null {
  const token = extractSessionToken(req);
  if (!token) return null;
  const db = getDb();
  const tokenHash = sha256Hex(token);
  const row = db
    .prepare(
      `SELECT u.* FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`
    )
    .get(tokenHash, Date.now()) as UserRow | undefined;
  return row ?? null;
}

export interface AuthedRequest extends Request {
  user?: UserRow;
}

export function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const user = getUserFromRequest(req);
  if (!user) {
    res.status(401).json({ error: "Authentication required. Sign in with email or Google to continue." });
    return;
  }
  req.user = user;
  next();
}

export function optionalAuth(req: AuthedRequest, _res: Response, next: NextFunction): void {
  const user = getUserFromRequest(req);
  if (user) req.user = user;
  next();
}
