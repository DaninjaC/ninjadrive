import React from 'react';
import {AlertTriangle, ShieldAlert, ShieldCheck} from 'lucide-react';
import type {InactivityStatus} from '../types/drive';

interface InactivityBadgeProps {
  status: InactivityStatus;
  onClick: () => void;
}

export const InactivityBadge: React.FC<InactivityBadgeProps> = ({
  status,
  onClick,
}) => {
  const badgeStyle =
    status.level === 'safe'
      ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
      : status.level === 'warning'
        ? 'border-amber-500/40 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25'
        : 'border-rose-500/55 bg-rose-500/20 text-rose-200 hover:bg-rose-500/30 animate-pulse';

  const StatusIcon =
    status.level === 'safe'
      ? ShieldCheck
      : status.level === 'warning'
        ? AlertTriangle
        : ShieldAlert;

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`Vigia de Inatividade: ${status.compactLabel}`}
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 sm:px-3 sm:py-1.5 text-[11px] sm:text-xs font-medium font-mono tabular-nums transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${badgeStyle}`}
    >
      <StatusIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>{status.compactLabel}</span>
    </button>
  );
};
