"use client";

import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import jsQR from "jsqr";
import { Camera, QrCode, X, ArrowRight, AlertCircle, Check, Copy } from "lucide-react";
import { formatPairCode } from "@/lib/format";

interface PairModalProps {
  open: boolean;
  onClose: () => void;
  myPairCode: string;
  onPairByCode: (code: string) => void;
  pairError: string | null;
}

export function PairModal({ open, onClose, myPairCode, onPairByCode, pairError }: PairModalProps) {
  const [tab, setTab] = useState<"enter" | "scan" | "show">("enter");
  const [code, setCode] = useState("");
  const [qrUrl, setQrUrl] = useState("");
  const [camError, setCamError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const sharePairUrl =
    typeof window !== "undefined" && myPairCode
      ? `${window.location.origin}/?pair=${myPairCode}`
      : myPairCode;

  useEffect(() => {
    if (!open || !sharePairUrl) return;
    QRCode.toDataURL(sharePairUrl, {
      width: 220,
      margin: 2,
      color: { dark: "#0f172a", light: "#ffffff" },
    })
      .then(setQrUrl)
      .catch(() => setQrUrl(""));
  }, [open, sharePairUrl]);

  useEffect(() => {
    if (!open || tab !== "scan") return;
    let active = true;
    let stream: MediaStream | null = null;
    let rafId = 0;

    async function startCam() {
      setCamError(null);
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        if (!active || !videoRef.current) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        videoRef.current.srcObject = stream;
        await videoRef.current.play();

        const tick = () => {
          if (!active || !videoRef.current || !canvasRef.current) return;
          const video = videoRef.current;
          const canvas = canvasRef.current;
          if (video.readyState === video.HAVE_ENOUGH_DATA) {
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;
            const ctx = canvas.getContext("2d");
            if (ctx) {
              ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
              const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
              const result = jsQR(imgData.data, imgData.width, imgData.height);
              if (result?.data) {
                let extracted = result.data.trim();
                try {
                  const u = new URL(extracted);
                  const param = u.searchParams.get("pair");
                  if (param) extracted = param;
                } catch {
                  // raw short code
                }
                const cleaned = extracted.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
                if (cleaned.length === 6) {
                  onPairByCode(cleaned);
                  onClose();
                  return;
                }
              }
            }
          }
          rafId = requestAnimationFrame(tick);
        };
        rafId = requestAnimationFrame(tick);
      } catch {
        setCamError("Camera access denied or unavailable. Enter the 6-character code manually.");
      }
    }
    void startCam();

    return () => {
      active = false;
      cancelAnimationFrame(rafId);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [open, tab, onPairByCode, onClose]);

  if (!open) return null;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = code.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
    if (cleaned.length === 6) {
      onPairByCode(cleaned);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="card-glass w-full max-w-md rounded-2xl p-6 shadow-2xl relative">
        <button
          onClick={onClose}
          className="absolute top-4 right-4 p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
          aria-label="Close"
        >
          <X className="w-5 h-5" />
        </button>

        <h3 className="text-lg font-semibold text-white">Connect with QR or short code</h3>
        <p className="text-xs text-slate-400 mt-1">
          Find a device that isn&apos;t showing automatically on your Wi-Fi network.
        </p>

        <div className="mt-4 grid grid-cols-3 gap-1 bg-slate-900/80 p-1 rounded-xl border border-slate-800">
          {[
            { id: "enter", label: "Enter Code", icon: ArrowRight },
            { id: "scan", label: "Scan QR", icon: Camera },
            { id: "show", label: "My QR", icon: QrCode },
          ].map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                onClick={() => setTab(t.id as typeof tab)}
                className={`flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-medium transition-colors ${
                  tab === t.id
                    ? "bg-indigo-600 text-white"
                    : "text-slate-400 hover:text-slate-100"
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {t.label}
              </button>
            );
          })}
        </div>

        {tab === "enter" && (
          <form onSubmit={submit} className="mt-5 space-y-4">
            <div>
              <label className="text-xs text-slate-300 font-medium block mb-2">
                6-character device code
              </label>
              <input
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase().slice(0, 7))}
                placeholder="e.g. K7M-29P"
                autoFocus
                className="input-dark w-full rounded-xl px-4 py-3 text-center font-mono text-2xl tracking-[0.22em] uppercase"
              />
            </div>

            {pairError && (
              <div className="flex items-start gap-2 rounded-xl bg-rose-500/15 border border-rose-500/30 p-3 text-xs text-rose-200">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{pairError}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={code.replace(/[^A-Za-z0-9]/g, "").length !== 6}
              className="w-full py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white text-sm font-medium transition-colors"
            >
              Connect to Device
            </button>
          </form>
        )}

        {tab === "scan" && (
          <div className="mt-5">
            {camError ? (
              <div className="rounded-xl bg-amber-500/10 border border-amber-500/30 p-4 text-xs text-amber-200">
                {camError}
              </div>
            ) : (
              <div className="relative overflow-hidden rounded-xl bg-black aspect-square">
                <video ref={videoRef} className="w-full h-full object-cover" muted playsInline />
                <canvas ref={canvasRef} className="hidden" />
                <div className="pointer-events-none absolute inset-8 rounded-2xl border-2 border-cyan-400/80 shadow-[0_0_0_9999px_rgba(0,0,0,0.4)]" />
              </div>
            )}
            <p className="text-[11px] text-slate-400 text-center mt-2">
              Point your camera at the other device&apos;s QR code to pair automatically.
            </p>
          </div>
        )}

        {tab === "show" && (
          <div className="mt-5 flex flex-col items-center">
            <div className="bg-white p-3 rounded-2xl">
              {qrUrl ? (
                <img src={qrUrl} alt="My device QR code" className="w-44 h-44" />
              ) : (
                <div className="w-44 h-44 flex items-center justify-center text-xs text-slate-500">
                  Loading…
                </div>
              )}
            </div>
            <div className="mt-3 text-center">
              <div className="text-[11px] uppercase tracking-wider text-slate-400">Your pairing code</div>
              <div className="font-mono text-2xl font-bold tracking-[0.2em] text-cyan-300 mt-0.5">
                {formatPairCode(myPairCode) || "------"}
              </div>
            </div>
            <button
              onClick={async () => {
                await navigator.clipboard.writeText(myPairCode);
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
              className="mt-3 flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? "Code copied" : "Copy code"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
