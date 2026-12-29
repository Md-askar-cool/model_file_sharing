# BeamDrop — Secure Nearby & Link File Sharing System

A full-stack web application implementing all features from the **File Sharing System: Feature and Requirement List**:

- **Nearby sharing (no sign-up)**: Zero-account Wi-Fi discovery via WebSocket signaling, editable device name, visibility toggle (`Everyone on network` / `No one`), QR code & 6-character short code pairing, receiver Accept/Decline gate with matching **6-digit SAS verification code**, and trusted device memory with removal & optional auto-accept.
- **Sending and receiving files**: Photos, videos, documents, apps, and folders (auto-bundled to ZIP preserving directory structure), multi-file & multi-recipient concurrent sending, direct **WebRTC DataChannel** transfers (files never stored online), live progress/speed/ETA with Cancel, **chunk-level resume** after connection drops (IndexedDB persistence), direct download, and local sent/received **transfer history**.
- **Link transfer for long distance (sign-in required)**: Email (`scrypt` + HttpOnly sessions) and real **Google OAuth 2.0 (PKCE)** authentication, encrypted upload & shareable link/QR code, configurable expiry time & password protection, **single-use (burn after download)** atomic enforcement, instant link deletion, active links dashboard with download counters, and **automated expiry cleanup** deleting stored objects.
- **Malware detection and security**: Mandatory pre-download scanning on link uploads (local static/heuristic + EICAR + magic-byte/MIME mismatch + double-extension + Unicode RTL override + zip-bomb/path-traversal check, plus real **ClamAV daemon** and **VirusTotal API v3** integrations), client-side pre-download inspection + privacy-preserving SHA-256 hash reputation check on P2P transfers, honest status labels (`Scanned`, `Not scanned`, `Risky type`, `Malware blocked`), hard blocking of confirmed malware, **encryption everywhere** (WebRTC DTLS + ECDH P-256 → AES-256-GCM P2P envelope; TLS + AES-256-GCM at rest for links), suspicious link reporting, and sender blocking.

---

## Project Structure

```
file_sharing/
├── .env.example        # Full production environment variable template
├── package.json        # Root npm workspaces scripts
├── server/             # Node.js + Express 5 + ws + SQLite (node:sqlite) API & signaling server
└── web/                # Next.js 15 (App Router, TypeScript, Tailwind CSS v4) frontend
```

---

## Quick Start (Local Development)

Requires **Node.js 22.5+** (verified on `v24.18.0`, using built-in `node:sqlite`).

```bash
# 1. Install dependencies
npm install

# 2. Start both server (http://localhost:4000) and web app (http://localhost:3000)
npm run dev
```

Default development configs are already created at `server/.env` and `web/.env.local`.

### Run Checks & Tests

```bash
npm run typecheck
npm run test
npm run build
```

---

## Production Integrations (`.env`)

Copy `.env.example` to `server/.env` and configure the services you want enabled:

| Integration | Required Env Vars | Notes |
|---|---|---|
| **Google OAuth 2.0** | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` | Uses Authorization Code Flow + PKCE (`S256`). Callback URI: `{API_URL}/api/auth/google/callback`. |
| **ClamAV Daemon** | `CLAMAV_HOST`, `CLAMAV_PORT=3310` | Streams uploaded files over `zINSTREAM` TCP protocol. Example: `docker run -d -p 3310:3310 clamav/clamav:stable`. |
| **VirusTotal API v3** | `VIRUSTOTAL_API_KEY`, `VIRUSTOTAL_UPLOAD_UNKNOWN=false` | Hash-only lookup by default (privacy-preserving). Works for both link uploads and P2P receiver checks. |
| **S3-Compatible Storage** | `STORAGE_PROVIDER=s3`, `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Works with AWS S3, Cloudflare R2, MinIO, Backblaze B2, and DigitalOcean Spaces. All objects are AES-256-GCM encrypted before upload. |
| **Strict AV Mode** | `REQUIRE_EXTERNAL_AV_SCAN=true` | Blocks link downloads unless ClamAV or VirusTotal confirms clean. |
| **STUN/TURN (NAT)** | `NEXT_PUBLIC_ICE_SERVERS` | Add TURN servers for P2P transfers across restrictive corporate/symmetric NATs. |

---

## Notes on Security & Honesty

- **No silent fake scans**: If neither ClamAV nor VirusTotal is configured, local heuristic/EICAR/magic-byte checks still run, and clean files are honestly labeled **`Not scanned`** (requiring user confirmation before download, or hard-blocked when `REQUIRE_EXTERNAL_AV_SCAN=true`).
- **Malware quarantine**: Any file matching EICAR, disguised executable headers, zip-bombs/path-traversal, ClamAV signatures, or VirusTotal detections is immediately **blocked and purged** from storage.
- **No sign-up for nearby sharing**: Users can open `/` on two tabs or two devices on the same Wi-Fi network and transfer directly without creating an account.
