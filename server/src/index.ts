import http from "node:http";
import express, { type Request, type Response, type NextFunction } from "express";
import cors from "cors";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import rateLimit from "express-rate-limit";
import { config } from "./config.js";
import { closeDb, getDb } from "./db.js";
import { attachSignalingServer } from "./signaling.js";
import { startCleanupScheduler, stopCleanupScheduler } from "./cleanup.js";
import authRoutes from "./routes/auth.js";
import linksRoutes from "./routes/links.js";
import securityRoutes from "./routes/security.js";

const app = express();

if (config.trustProxy > 0) {
  app.set("trust proxy", config.trustProxy);
}

app.use(
  helmet({
    crossOriginResourcePolicy: { policy: "cross-origin" },
  })
);

app.use(
  cors({
    origin(origin, callback) {
      if (!origin || config.corsOrigins.includes(origin) || !config.isProd) {
        callback(null, true);
        return;
      }
      callback(new Error(`CORS blocked for origin: ${origin}`));
    },
    credentials: true,
    exposedHeaders: ["Content-Disposition", "X-BeamDrop-Scan-Status"],
  })
);

app.use(cookieParser());
app.use(express.json({ limit: "1mb" }));

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 600,
  standardHeaders: true,
  legacyHeaders: false,
});
app.use("/api", apiLimiter);

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  message: { error: "Too many authentication attempts. Please try again later." },
});
app.use("/api/auth/login", authLimiter);
app.use("/api/auth/register", authLimiter);

app.get("/api/health", (_req, res) => {
  res.json({
    status: "ok",
    service: "beamdrop-server",
    storageProvider: config.storage.provider,
    googleOAuth: config.google.enabled,
    clamav: config.scanner.clamav.enabled,
    virustotal: config.scanner.virustotal.enabled,
    timestamp: Date.now(),
  });
});

app.use("/api/auth", authRoutes);
app.use("/api/links", linksRoutes);
app.use("/api/security", securityRoutes);

// Global error handler
app.use((err: Error & { code?: string; status?: number }, _req: Request, res: Response, _next: NextFunction) => {
  if (err.code === "LIMIT_FILE_SIZE") {
    res.status(413).json({ error: `File exceeds max upload limit of ${Math.round(config.storage.maxUploadSizeBytes / 1024 / 1024)} MB.` });
    return;
  }
  if (err.code === "LIMIT_FILE_COUNT") {
    res.status(400).json({ error: `Maximum ${config.storage.maxFilesPerLink} files per link.` });
    return;
  }
  console.error("[server] Unhandled error:", err);
  res.status(err.status || 500).json({ error: config.isProd ? "Internal server error" : err.message });
});

// Initialize DB & start server
getDb();
const server = http.createServer(app);
attachSignalingServer(server);
startCleanupScheduler();

server.listen(config.port, () => {
  console.log(`BeamDrop server listening on ${config.apiUrl} (PORT=${config.port})`);
  console.log(`  WebSocket signaling: ws://localhost:${config.port}/ws`);
  console.log(`  Storage provider:    ${config.storage.provider}`);
  console.log(`  Google OAuth:        ${config.google.enabled ? "enabled" : "not configured"}`);
  console.log(`  ClamAV daemon:       ${config.scanner.clamav.enabled ? `${config.scanner.clamav.host}:${config.scanner.clamav.port}` : "not configured"}`);
  console.log(`  VirusTotal API:      ${config.scanner.virustotal.enabled ? "enabled" : "not configured"}`);
});

const shutdown = () => {
  console.log("\nShutting down BeamDrop server...");
  stopCleanupScheduler();
  server.close(() => {
    closeDb();
    process.exit(0);
  });
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
