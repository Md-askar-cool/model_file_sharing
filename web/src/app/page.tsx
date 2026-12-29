"use client";

import { useEffect, useState, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import {
  Laptop,
  Smartphone,
  Tablet,
  QrCode,
  Eye,
  EyeOff,
  Send,
  ShieldCheck,
  Pencil,
  Check,
  Wifi,
  Ban,
  CheckCircle2,
  Lock,
} from "lucide-react";
import { getBeamDropEngine, type BeamDropEngineState } from "@/lib/webrtc";
import { getTrustedDevices } from "@/lib/device";
import { formatPairCode } from "@/lib/format";
import type { SelectedFileItem } from "@/lib/zip";
import { FileDropzone } from "@/components/FileDropzone";
import { PairModal } from "@/components/PairModal";
import { OfferModal } from "@/components/OfferModal";
import { TransferPanel } from "@/components/TransferPanel";

function NearbyContent() {
  const searchParams = useSearchParams();
  const [engineState, setEngineState] = useState<BeamDropEngineState | null>(null);
  const [selectedPeerIds, setSelectedPeerIds] = useState<string[]>([]);
  const [selectedFiles, setSelectedFiles] = useState<SelectedFileItem[]>([]);
  const [pairModalOpen, setPairModalOpen] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const [trustedIds, setTrustedIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    const engine = getBeamDropEngine();
    const unsub = engine.subscribe((next) => {
      setEngineState(next);
      setTrustedIds(new Set(getTrustedDevices().map((d) => d.deviceId)));
    });
    void engine.start();

    const pairParam = searchParams.get("pair");
    if (pairParam) {
      const cleaned = pairParam.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
      if (cleaned.length === 6) {
        setTimeout(() => engine.pairByCode(cleaned), 800);
      }
    }

    return () => {
      unsub();
    };
  }, [searchParams]);

  // Keep selectedPeerIds in sync with online peers
  useEffect(() => {
    if (!engineState) return;
    const online = new Set(engineState.peers.map((p) => p.deviceId));
    setSelectedPeerIds((prev) => prev.filter((id) => online.has(id)));
  }, [engineState?.peers]);

  if (!engineState) {
    return (
      <div className="py-20 text-center text-sm text-slate-400">
        Initializing encrypted nearby sharing…
      </div>
    );
  }

  const engine = getBeamDropEngine();

  const togglePeer = (deviceId: string) => {
    setSelectedPeerIds((prev) =>
      prev.includes(deviceId) ? prev.filter((id) => id !== deviceId) : [...prev, deviceId]
    );
  };

  const handleSend = async () => {
    const targets = engineState.peers.filter((p) => selectedPeerIds.includes(p.deviceId));
    if (targets.length === 0 || selectedFiles.length === 0) return;
    await engine.sendFilesToPeers(
      selectedFiles.map((s) => ({ file: s.file, relativePath: s.relativePath })),
      targets
    );
    setSelectedFiles([]);
  };

  const saveName = () => {
    if (nameDraft.trim()) engine.updateDeviceName(nameDraft);
    setEditingName(false);
  };

  const DeviceIcon = ({ type }: { type: string }) => {
    if (type === "mobile") return <Smartphone className="w-5 h-5" />;
    if (type === "tablet") return <Tablet className="w-5 h-5" />;
    return <Laptop className="w-5 h-5" />;
  };

  return (
    <div className="space-y-6">
      {/* Hero / Device Identity Bar */}
      <section className="card-glass rounded-2xl p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-5">
        <div className="flex items-start sm:items-center gap-4 min-w-0">
          <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-indigo-500/30 to-cyan-500/30 border border-indigo-400/30 flex items-center justify-center text-cyan-300 shrink-0">
            <DeviceIcon type={engineState.deviceType} />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              {editingName ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    saveName();
                  }}
                  className="flex items-center gap-1.5"
                >
                  <input
                    value={nameDraft}
                    onChange={(e) => setNameDraft(e.target.value)}
                    maxLength={48}
                    autoFocus
                    className="input-dark rounded-lg px-2.5 py-1 text-sm font-semibold w-48"
                  />
                  <button
                    type="submit"
                    className="p-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white"
                    aria-label="Save name"
                  >
                    <Check className="w-3.5 h-3.5" />
                  </button>
                </form>
              ) : (
                <>
                  <h1 className="text-lg sm:text-xl font-semibold text-white truncate">
                    {engineState.deviceName}
                  </h1>
                  <button
                    onClick={() => {
                      setNameDraft(engineState.deviceName);
                      setEditingName(true);
                    }}
                    className="p-1 rounded-md text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
                    title="Rename device"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                </>
              )}
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium border ${
                  engineState.connected
                    ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                    : "bg-amber-500/15 text-amber-300 border-amber-500/30"
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    engineState.connected ? "bg-emerald-400" : "bg-amber-400 animate-pulse"
                  }`}
                />
                {engineState.connected ? engineState.roomLabel : "Reconnecting…"}
              </span>
            </div>
            <p className="text-xs text-slate-400 mt-1 flex items-center gap-1.5 flex-wrap">
              <Lock className="w-3 h-3 text-cyan-400" />
              No sign-up needed · Direct E2EE transfer · Pairing code:{" "}
              <button
                onClick={() => setPairModalOpen(true)}
                className="font-mono text-cyan-300 font-semibold hover:underline"
              >
                {formatPairCode(engineState.pairCode) || "------"}
              </button>
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            onClick={() =>
              engine.updateVisibility(engineState.visibility === "everyone" ? "hidden" : "everyone")
            }
            className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-medium border transition-colors ${
              engineState.visibility === "everyone"
                ? "bg-slate-800/80 border-slate-700 text-slate-200 hover:bg-slate-700"
                : "bg-amber-500/15 border-amber-500/35 text-amber-200 hover:bg-amber-500/25"
            }`}
            title="Choose who can find this device"
          >
            {engineState.visibility === "everyone" ? (
              <>
                <Eye className="w-4 h-4 text-emerald-400" />
                Visible: Everyone on network
              </>
            ) : (
              <>
                <EyeOff className="w-4 h-4 text-amber-400" />
                Visible: No one (Hidden)
              </>
            )}
          </button>

          <button
            onClick={() => setPairModalOpen(true)}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium transition-colors shadow-md shadow-indigo-500/20"
          >
            <QrCode className="w-4 h-4" />
            QR / Short Code
          </button>
        </div>
      </section>

      {engineState.pairedToast && (
        <div className="rounded-xl bg-emerald-500/15 border border-emerald-500/35 px-4 py-2.5 text-sm text-emerald-200 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          {engineState.pairedToast}
        </div>
      )}

      {/* Main Two-Column Grid: Discovery + Send Dropzone */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Nearby Devices Radar */}
        <section className="lg:col-span-5 card-glass rounded-2xl p-5 flex flex-col">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="text-sm font-semibold text-white">Devices Nearby</h2>
              <p className="text-xs text-slate-400">
                Select one or more devices to send files directly
              </p>
            </div>
            <span className="text-xs font-mono text-slate-400">{engineState.peers.length} online</span>
          </div>

          {engineState.peers.length === 0 ? (
            <div className="flex-1 min-h-[260px] flex flex-col items-center justify-center relative overflow-hidden rounded-xl bg-slate-950/40 border border-slate-800/60 p-6 text-center">
              <div className="relative w-24 h-24 flex items-center justify-center mb-4">
                <div className="absolute inset-0 rounded-full border border-indigo-400/40 radar-ring" />
                <div className="absolute inset-0 rounded-full border border-cyan-400/35 radar-ring-delayed" />
                <div className="w-12 h-12 rounded-full bg-indigo-500/20 border border-indigo-400/40 flex items-center justify-center text-cyan-300 z-10">
                  <Wifi className="w-6 h-6" />
                </div>
              </div>
              <p className="text-sm font-medium text-slate-200">Scanning your Wi-Fi network…</p>
              <p className="text-xs text-slate-400 mt-1 max-w-[260px]">
                Open BeamDrop on another device or browser tab, or connect directly using a QR / short code.
              </p>
              <button
                onClick={() => setPairModalOpen(true)}
                className="mt-4 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-medium text-cyan-300 border border-slate-700 transition-colors"
              >
                <QrCode className="w-3.5 h-3.5" />
                Connect with code
              </button>
            </div>
          ) : (
            <div className="space-y-2.5 flex-1">
              {engineState.peers.map((peer) => {
                const isSelected = selectedPeerIds.includes(peer.deviceId);
                const isTrusted = trustedIds.has(peer.deviceId);
                return (
                  <div
                    key={peer.deviceId}
                    onClick={() => togglePeer(peer.deviceId)}
                    className={`cursor-pointer rounded-xl p-3.5 border transition-all flex items-center justify-between gap-3 ${
                      isSelected
                        ? "bg-indigo-500/20 border-indigo-400/60 shadow-md shadow-indigo-500/10"
                        : "bg-slate-900/60 border-slate-800 hover:border-slate-600"
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div
                        className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                          isSelected
                            ? "bg-indigo-600 text-white"
                            : "bg-slate-800 text-cyan-300"
                        }`}
                      >
                        <DeviceIcon type={peer.deviceType} />
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-sm font-medium text-white truncate">{peer.name}</span>
                          {isTrusted && (
                            <span
                              title="Trusted device"
                              className="inline-flex items-center gap-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 px-1.5 py-0.5 text-[10px] text-emerald-300"
                            >
                              <ShieldCheck className="w-2.5 h-2.5" /> Trusted
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-400 font-mono">
                          Code {formatPairCode(peer.pairCode)}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          engine.blockPeer(peer.deviceId, peer.name);
                        }}
                        className="p-1.5 rounded-lg text-slate-500 hover:text-rose-300 hover:bg-rose-500/10 transition-colors"
                        title="Block sender"
                      >
                        <Ban className="w-3.5 h-3.5" />
                      </button>
                      <div
                        className={`w-5 h-5 rounded-full border flex items-center justify-center ${
                          isSelected
                            ? "bg-indigo-500 border-indigo-400 text-white"
                            : "border-slate-600"
                        }`}
                      >
                        {isSelected && <Check className="w-3 h-3" />}
                      </div>
                    </div>
                  </div>
                );
              })}

              {engineState.peers.length > 1 && (
                <button
                  onClick={() =>
                    setSelectedPeerIds(
                      selectedPeerIds.length === engineState.peers.length
                        ? []
                        : engineState.peers.map((p) => p.deviceId)
                    )
                  }
                  className="text-xs text-indigo-300 hover:text-indigo-200 pt-1"
                >
                  {selectedPeerIds.length === engineState.peers.length ? "Deselect all" : "Select all devices"}
                </button>
              )}
            </div>
          )}
        </section>

        {/* Send Files Panel */}
        <section className="lg:col-span-7 card-glass rounded-2xl p-5 flex flex-col justify-between gap-4">
          <div className="space-y-4">
            <div>
              <h2 className="text-sm font-semibold text-white">Send Files Directly</h2>
              <p className="text-xs text-slate-400">
                Files travel peer-to-peer between devices without ever being uploaded or stored online.
              </p>
            </div>

            <FileDropzone items={selectedFiles} onChange={setSelectedFiles} />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-800/80">
            <div className="text-xs text-slate-400">
              {selectedPeerIds.length === 0
                ? "Select at least one nearby device"
                : `${selectedPeerIds.length} recipient${selectedPeerIds.length === 1 ? "" : "s"} selected`}
            </div>
            <button
              onClick={() => void handleSend()}
              disabled={selectedFiles.length === 0 || selectedPeerIds.length === 0}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-cyan-600 hover:from-indigo-500 hover:to-cyan-500 disabled:opacity-40 disabled:cursor-not-allowed text-white text-sm font-semibold shadow-lg shadow-indigo-500/20 transition-all"
            >
              <Send className="w-4 h-4" />
              Send {selectedFiles.length > 0 ? `${selectedFiles.length} item${selectedFiles.length === 1 ? "" : "s"}` : "Now"}
            </button>
          </div>
        </section>
      </div>

      {/* Active & Recent Transfers */}
      <TransferPanel
        transfers={engineState.transfers}
        onCancel={(id) => engine.cancelTransfer(id)}
        onResume={(id) => void engine.resumeTransfer(id)}
        onDismiss={(id) => engine.dismissTransfer(id)}
        onAcknowledgeRisk={(tid, fid) => engine.acknowledgeFileRisk(tid, fid)}
      />

      <PairModal
        open={pairModalOpen}
        onClose={() => {
          setPairModalOpen(false);
          engine.clearMessages();
        }}
        myPairCode={engineState.pairCode}
        onPairByCode={(code) => engine.pairByCode(code)}
        pairError={engineState.pairError}
      />

      <OfferModal
        offer={engineState.pendingOffer}
        onAccept={(offer, trust) => void engine.acceptOffer(offer, trust)}
        onDecline={(offer) => engine.declineOffer(offer)}
        onBlock={(id, name) => engine.blockPeer(id, name)}
      />
    </div>
  );
}

export default function NearbyPage() {
  return (
    <Suspense fallback={<div className="py-20 text-center text-sm text-slate-400">Loading BeamDrop…</div>}>
      <NearbyContent />
    </Suspense>
  );
}
