import { Router } from "express";
import { z } from "zod";
import { config } from "../config.js";
import { getDb, type UserRow } from "../db.js";
import {
  generatePkcePair,
  hashPassword,
  randomId,
  randomToken,
  verifyPassword,
} from "../crypto.js";
import {
  clearSessionCookie,
  createSession,
  extractSessionToken,
  getUserFromRequest,
  revokeSession,
  setSessionCookie,
  toPublicUser,
} from "../auth.js";

const router = Router();

const registerSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(8, "Password must be at least 8 characters").max(128),
  name: z.string().trim().min(1).max(80),
});

const loginSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(1).max(128),
});

router.get("/config", (_req, res) => {
  res.json({
    emailAuthEnabled: true,
    googleEnabled: config.google.enabled,
  });
});

router.get("/me", (req, res) => {
  const user = getUserFromRequest(req);
  if (!user) {
    res.json({ user: null });
    return;
  }
  res.json({ user: toPublicUser(user) });
});

router.post("/register", async (req, res) => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid input" });
    return;
  }

  const email = parsed.data.email.toLowerCase();
  const db = getDb();
  const existing = db.prepare(`SELECT id FROM users WHERE email = ?`).get(email);
  if (existing) {
    res.status(409).json({ error: "An account with this email already exists." });
    return;
  }

  const id = randomId(12);
  const passwordHash = await hashPassword(parsed.data.password);
  const now = Date.now();

  db.prepare(
    `INSERT INTO users (id, email, name, password_hash, created_at)
     VALUES (?, ?, ?, ?, ?)`
  ).run(id, email, parsed.data.name, passwordHash, now);

  const user = db.prepare(`SELECT * FROM users WHERE id = ?`).get(id) as unknown as UserRow;
  const session = createSession(user.id);
  setSessionCookie(res, session.token, session.expiresAt);

  res.status(201).json({ user: toPublicUser(user), token: session.token });
});

router.post("/login", async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid credentials" });
    return;
  }

  const email = parsed.data.email.toLowerCase();
  const db = getDb();
  const user = db.prepare(`SELECT * FROM users WHERE email = ?`).get(email) as UserRow | undefined;

  if (!user || !user.password_hash) {
    res.status(401).json({ error: "Invalid email or password." });
    return;
  }

  const valid = await verifyPassword(parsed.data.password, user.password_hash);
  if (!valid) {
    res.status(401).json({ error: "Invalid email or password." });
    return;
  }

  const session = createSession(user.id);
  setSessionCookie(res, session.token, session.expiresAt);
  res.json({ user: toPublicUser(user), token: session.token });
});

router.post("/logout", (req, res) => {
  const token = extractSessionToken(req);
  if (token) revokeSession(token);
  clearSessionCookie(res);
  res.json({ ok: true });
});

// Real Google OAuth 2.0 Authorization Code Flow with PKCE (S256)
router.get("/google", (req, res) => {
  if (!config.google.enabled) {
    const returnUrl = `${config.appUrl}/auth?error=${encodeURIComponent(
      "Google OAuth is not configured yet. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env."
    )}`;
    res.redirect(returnUrl);
    return;
  }

  const rawReturnTo = typeof req.query.returnTo === "string" ? req.query.returnTo : "/links";
  const returnTo = rawReturnTo.startsWith("/") && !rawReturnTo.startsWith("//") ? rawReturnTo : "/links";

  const state = randomToken(24);
  const { verifier, challenge } = generatePkcePair();
  const db = getDb();
  db.prepare(
    `INSERT INTO oauth_states (state, code_verifier, return_to, expires_at)
     VALUES (?, ?, ?, ?)`
  ).run(state, verifier, returnTo, Date.now() + 10 * 60 * 1000);

  const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  authUrl.searchParams.set("client_id", config.google.clientId);
  authUrl.searchParams.set("redirect_uri", config.google.redirectUri);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("scope", "openid email profile");
  authUrl.searchParams.set("state", state);
  authUrl.searchParams.set("code_challenge", challenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  authUrl.searchParams.set("prompt", "select_account");

  res.redirect(authUrl.toString());
});

router.get("/google/callback", async (req, res) => {
  const code = typeof req.query.code === "string" ? req.query.code : "";
  const state = typeof req.query.state === "string" ? req.query.state : "";
  const oauthErr = typeof req.query.error === "string" ? req.query.error : "";

  if (oauthErr || !code || !state) {
    res.redirect(`${config.appUrl}/auth?error=${encodeURIComponent(oauthErr || "Google sign-in cancelled.")}`);
    return;
  }

  const db = getDb();
  const stateRow = db
    .prepare(`SELECT * FROM oauth_states WHERE state = ? AND expires_at > ?`)
    .get(state, Date.now()) as { state: string; code_verifier: string; return_to: string } | undefined;

  if (!stateRow) {
    res.redirect(`${config.appUrl}/auth?error=${encodeURIComponent("OAuth session expired. Please try again.")}`);
    return;
  }
  db.prepare(`DELETE FROM oauth_states WHERE state = ?`).run(state);

  try {
    const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: config.google.clientId,
        client_secret: config.google.clientSecret,
        redirect_uri: config.google.redirectUri,
        grant_type: "authorization_code",
        code_verifier: stateRow.code_verifier,
      }),
    });

    if (!tokenRes.ok) {
      throw new Error(`Token exchange failed (HTTP ${tokenRes.status})`);
    }
    const tokenData = (await tokenRes.json()) as { access_token?: string };
    if (!tokenData.access_token) {
      throw new Error("Google did not return an access token.");
    }

    const userInfoRes = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });
    if (!userInfoRes.ok) {
      throw new Error(`Failed to fetch Google profile (HTTP ${userInfoRes.status})`);
    }

    const profile = (await userInfoRes.json()) as {
      sub: string;
      email: string;
      email_verified?: boolean;
      name?: string;
      picture?: string;
    };

    if (!profile.email || !profile.sub) {
      throw new Error("Google account missing required email or ID.");
    }
    const email = profile.email.toLowerCase();

    let user = db
      .prepare(`SELECT * FROM users WHERE google_id = ? OR email = ?`)
      .get(profile.sub, email) as UserRow | undefined;

    if (!user) {
      const id = randomId(12);
      db.prepare(
        `INSERT INTO users (id, email, name, google_id, avatar_url, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(id, email, profile.name || email.split("@")[0], profile.sub, profile.picture || null, Date.now());
      user = db.prepare(`SELECT * FROM users WHERE id = ?`).get(id) as unknown as UserRow;
    } else if (!user.google_id) {
      db.prepare(`UPDATE users SET google_id = ?, avatar_url = COALESCE(avatar_url, ?) WHERE id = ?`).run(
        profile.sub,
        profile.picture || null,
        user.id
      );
      user = db.prepare(`SELECT * FROM users WHERE id = ?`).get(user.id) as unknown as UserRow;
    }

    const session = createSession(user.id);
    setSessionCookie(res, session.token, session.expiresAt);
    res.redirect(`${config.appUrl}${stateRow.return_to}`);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Google authentication failed.";
    res.redirect(`${config.appUrl}/auth?error=${encodeURIComponent(msg)}`);
  }
});

export default router;
