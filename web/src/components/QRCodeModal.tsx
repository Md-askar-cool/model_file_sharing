"use client";

import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { Check, Copy, X } from "lucide-react";

interface QRCodeModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  value: string;
  displayCode?: string;
}

export function QRCodeModal({ open, onClose, title, subtitle, value, displayCode }: QRCodeModalProps) {
  const [dataUrl, setDataUrl] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open || !value) return;
    QRCode.toDataURL(value, {
      width: 240,
      margin: 2,
      color: { dark: "#0f172a", light: "#ffffff" },
    })
      .then(setDataUrl)
      .catch(() => setDataUrl(""));
  }, [open, value]);

  if (!open) return null;

  const copy = async () => {
    await navigator.clipboard.writeText(value);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="card-glass w-full max-w-sm rounded-2xl p-6 shadow-2xl relative">
        <button
          onClick={onClose}
          className="absolute top-4 right-4 p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
          aria-label="Close"
        >
          <X className="w-5 h-5" />
        </button>

        <h3 className="text-lg font-semibold text-white">{title}</h3>
        {subtitle && <p className="text-sm text-slate-400 mt-1">{subtitle}</p>}

        <div className="mt-5 flex justify-center">
          <div className="bg-white p-3 rounded-2xl shadow-inner">
            {dataUrl ? (
              <img src={dataUrl} alt="QR Code" className="w-48 h-48 block" />
            ) : (
              <div className="w-48 h-48 flex items-center justify-center text-slate-500 text-xs">
                Generating QR…
              </div>
            )}
          </div>
        </div>

        {displayCode && (
          <div className="mt-4 text-center">
            <span className="text-xs uppercase tracking-wider text-slate-400 block">Short code</span>
            <span className="font-mono text-2xl font-bold tracking-[0.2em] text-cyan-300">
              {displayCode}
            </span>
          </div>
        )}

        <div className="mt-5 flex items-center gap-2">
          <input
            readOnly
            value={value}
            className="input-dark flex-1 rounded-xl px-3 py-2 text-xs font-mono truncate"
          />
          <button
            onClick={() => void copy()}
            className="shrink-0 flex items-center gap-1.5 px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium transition-colors"
          >
            {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
      </div>
    </div>
  );
}
