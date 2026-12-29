import { ShieldAlert, ShieldCheck, ShieldOff, ShieldQuestion, Loader2 } from "lucide-react";
import type { ScanStatus } from "@/lib/types";

interface SecurityBadgeProps {
  status: ScanStatus;
  title?: string;
  compact?: boolean;
}

const META: Record<
  ScanStatus,
  { label: string; className: string; icon: React.ComponentType<{ className?: string }> }
> = {
  scanned: {
    label: "Scanned",
    className: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
    icon: ShieldCheck,
  },
  not_scanned: {
    label: "Not scanned",
    className: "bg-slate-500/15 text-slate-300 border-slate-500/30",
    icon: ShieldQuestion,
  },
  risky_type: {
    label: "Risky type",
    className: "bg-amber-500/15 text-amber-300 border-amber-500/35",
    icon: ShieldAlert,
  },
  blocked: {
    label: "Malware blocked",
    className: "bg-rose-500/15 text-rose-300 border-rose-500/35",
    icon: ShieldOff,
  },
  pending: {
    label: "Scanning…",
    className: "bg-cyan-500/15 text-cyan-300 border-cyan-500/30",
    icon: Loader2,
  },
};

export function SecurityBadge({ status, title, compact }: SecurityBadgeProps) {
  const m = META[status] || META.not_scanned;
  const Icon = m.icon;
  return (
    <span
      title={title}
      className={`inline-flex items-center gap-1 rounded-full border font-medium whitespace-nowrap ${m.className} ${
        compact ? "px-2 py-0.5 text-[11px]" : "px-2.5 py-0.5 text-xs"
      }`}
    >
      <Icon className={`w-3.5 h-3.5 ${status === "pending" ? "animate-spin" : ""}`} />
      {m.label}
    </span>
  );
}
