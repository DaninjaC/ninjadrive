import React, {useEffect, useMemo, useState} from 'react';
import {
  AlertTriangle,
  BellRing,
  CalendarClock,
  CheckCircle2,
  Loader2,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import type {CheckInIntervalDays, InactivityStatus} from '../types/drive';
import {
  CHECKIN_INTERVAL_OPTIONS,
  computeInactivityStatus,
} from '../services/activityGuard';

interface InactivityModalProps {
  isOpen: boolean;
  status: InactivityStatus;
  scheduledReminderMsgId: number | null;
  reminderWarning?: string | null;
  onClose: () => void;
  onSelectInterval: (days: CheckInIntervalDays) => void;
  onConfirmActivity: (intervalDays: CheckInIntervalDays) => Promise<void>;
  onRetryScheduleReminder?: (intervalDays: CheckInIntervalDays) => Promise<void>;
  onTestAlert: (intervalDays: CheckInIntervalDays) => Promise<void>;
}

export const InactivityModal: React.FC<InactivityModalProps> = ({
  isOpen,
  status,
  scheduledReminderMsgId,
  reminderWarning,
  onClose,
  onSelectInterval,
  onConfirmActivity,
  onRetryScheduleReminder,
  onTestAlert,
}) => {
  const [selectedInterval, setSelectedInterval] = useState<CheckInIntervalDays>(
    status.checkInIntervalDays
  );
  const [confirming, setConfirming] = useState(false);
  const [retryingReminder, setRetryingReminder] = useState(false);
  const [testingAlert, setTestingAlert] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setSelectedInterval(status.checkInIntervalDays);
    setErrorMsg(null);
  }, [status.checkInIntervalDays, isOpen]);

  const previewStatus = useMemo(
    () => computeInactivityStatus(status.lastConfirmedAt, selectedInterval),
    [status.lastConfirmedAt, selectedInterval]
  );

  const formattedLastDate = useMemo(() => {
    return new Intl.DateTimeFormat('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(previewStatus.lastConfirmedAt));
  }, [previewStatus.lastConfirmedAt]);

  const formattedNextDate = useMemo(() => {
    return new Intl.DateTimeFormat('pt-BR', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    }).format(previewStatus.nextCheckInDate);
  }, [previewStatus.nextCheckInDate]);

  if (!isOpen) return null;

  const isBusy = confirming || retryingReminder || testingAlert;

  const badgeStyle =
    previewStatus.level === 'safe'
      ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300'
      : previewStatus.level === 'warning'
        ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
        : 'border-rose-500/50 bg-rose-500/15 text-rose-300';

  const StatusIcon =
    previewStatus.level === 'safe'
      ? ShieldCheck
      : previewStatus.level === 'warning'
        ? AlertTriangle
        : ShieldAlert;

  const handleIntervalChange = (days: CheckInIntervalDays) => {
    setSelectedInterval(days);
    onSelectInterval(days);
  };

  const handleConfirmClick = async () => {
    setConfirming(true);
    setErrorMsg(null);
    try {
      await onConfirmActivity(selectedInterval);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Não foi possível confirmar sua atividade.'
      );
    } finally {
      setConfirming(false);
    }
  };

  const handleRetryReminderClick = async () => {
    if (!onRetryScheduleReminder) return;
    setRetryingReminder(true);
    setErrorMsg(null);
    try {
      await onRetryScheduleReminder(selectedInterval);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Não foi possível reagendar o lembrete no Telegram.'
      );
    } finally {
      setRetryingReminder(false);
    }
  };

  const handleTestClick = async () => {
    setTestingAlert(true);
    setErrorMsg(null);
    try {
      await onTestAlert(selectedInterval);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Não foi possível executar o teste de alerta.'
      );
    } finally {
      setTestingAlert(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 sm:p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="inactivity-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isBusy) onClose();
      }}
    >
      <div className="w-full max-w-md rounded-xl border border-[#1F2A3D] bg-[#111827] p-4 sm:p-5 shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border ${badgeStyle}`}
            >
              <StatusIcon className="h-4 w-4" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h2
                id="inactivity-modal-title"
                className="font-display text-sm sm:text-base font-semibold text-slate-100"
              >
                {previewStatus.isOverdue
                  ? 'Confirmação Necessária'
                  : 'Vigia de Inatividade'}
              </h2>
              <p className="text-[11px] text-slate-400">
                Check-in manual com cobrança no Telegram
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={isBusy}
            onClick={onClose}
            aria-label="Fechar Vigia de Inatividade"
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-50 shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Overdue Alert Banner */}
        {previewStatus.isOverdue && (
          <div
            role="alert"
            className="mt-3 flex items-start gap-2 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-[11px] leading-snug text-rose-200"
          >
            <ShieldAlert
              className="h-3.5 w-3.5 shrink-0 text-rose-400 mt-0.5"
              aria-hidden="true"
            />
            <span>
              Ciclo vencido. Clique em{' '}
              <strong className="text-white">Confirmar Atividade Agora</strong>{' '}
              para renovar e agendar a próxima cobrança.
            </span>
          </div>
        )}

        {/* Metrics Summary */}
        <div className="mt-3 grid grid-cols-2 gap-3 border-y border-[#1F2A3D] py-3">
          <div>
            <p className="text-[11px] text-slate-400">Última confirmação</p>
            <p className="mt-0.5 font-mono text-xs sm:text-sm font-semibold tabular-nums text-slate-100">
              {formattedLastDate}
            </p>
            <p className="mt-0.5 text-[11px] text-slate-400">
              {previewStatus.daysSinceLastConfirmed === 0
                ? 'Confirmado hoje'
                : `Há ${previewStatus.daysSinceLastConfirmed} ${
                    previewStatus.daysSinceLastConfirmed === 1 ? 'dia' : 'dias'
                  }`}
            </p>
          </div>

          <div>
            <p className="text-[11px] text-slate-400">Próximo check-in</p>
            <p
              className={`mt-0.5 font-mono text-xs sm:text-sm font-semibold tabular-nums ${
                previewStatus.level === 'safe'
                  ? 'text-emerald-400'
                  : previewStatus.level === 'warning'
                    ? 'text-amber-400'
                    : 'text-rose-400'
              }`}
            >
              {previewStatus.isOverdue
                ? 'Prazo vencido'
                : `${previewStatus.daysRemaining} ${
                    previewStatus.daysRemaining === 1
                      ? 'dia restante'
                      : 'dias restantes'
                  }`}
            </p>
            <p className="mt-0.5 text-[11px] text-slate-400 truncate">
              {formattedNextDate}
            </p>
          </div>
        </div>

        {/* Interval Selector */}
        <div className="mt-3">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-xs font-medium text-slate-300">
              <CalendarClock
                className="h-3.5 w-3.5 text-sky-400"
                aria-hidden="true"
              />
              <span>Ciclo de verificação</span>
            </span>
            <span className="font-mono text-[10px] sm:text-[11px] tabular-nums text-slate-400">
              Padrão: 180 dias (6 meses)
            </span>
          </div>

          <div
            role="radiogroup"
            aria-label="Intervalo de check-in"
            className="mt-1.5 grid grid-cols-3 gap-2"
          >
            {CHECKIN_INTERVAL_OPTIONS.map((days) => {
              const active = selectedInterval === days;
              const periodSublabel =
                days === 90
                  ? '3 meses'
                  : days === 180
                    ? '6 meses'
                    : '~1 ano';
              return (
                <button
                  key={days}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  disabled={isBusy}
                  onClick={() => handleIntervalChange(days)}
                  className={`flex flex-col items-center justify-center rounded-lg border px-2 py-1.5 transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                    active
                      ? 'border-sky-500/60 bg-sky-500/15 text-sky-300'
                      : 'border-[#1F2A3D] bg-[#0B0F17] text-slate-300 hover:border-slate-600 hover:text-slate-100'
                  }`}
                >
                  <span className="font-mono text-xs font-semibold tabular-nums">
                    {days} dias
                  </span>
                  <span
                    className={`text-[10px] ${
                      active ? 'text-sky-300/80' : 'text-slate-500'
                    }`}
                  >
                    {periodSublabel}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Primary CTA + Subtle 1-Minute Test Button */}
        <div className="mt-3.5 space-y-2">
          <button
            type="button"
            disabled={isBusy}
            onClick={() => void handleConfirmClick()}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-sky-500 px-4 py-2.5 text-sm font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-60 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300"
          >
            {confirming ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                <span>Confirmando e agendando...</span>
              </>
            ) : (
              <>
                <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Confirmar Atividade Agora</span>
              </>
            )}
          </button>

          <button
            type="button"
            disabled={isBusy}
            onClick={() => void handleTestClick()}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-[#1F2A3D] bg-[#0B0F17] px-3 py-2 text-xs font-medium text-slate-300 hover:bg-[#161F30] hover:text-slate-100 disabled:opacity-60 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          >
            {testingAlert ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" aria-hidden="true" />
                <span>Agendando teste...</span>
              </>
            ) : (
              <>
                <BellRing className="h-3.5 w-3.5 shrink-0 text-sky-400" aria-hidden="true" />
                <span>Testar alerta agora (1 min)</span>
              </>
            )}
          </button>

          <p className="flex items-center justify-center gap-1.5 text-center text-[11px] text-slate-400">
            <Send className="h-3 w-3 shrink-0 text-sky-400" aria-hidden="true" />
            <span>
              {scheduledReminderMsgId
                ? `Agendado no Telegram (#${scheduledReminderMsgId})`
                : 'Agenda cobrança em Mensagens Salvas ao confirmar'}
            </span>
          </p>
        </div>

        {reminderWarning && (
          <div
            role="alert"
            className="mt-2.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-[11px] leading-relaxed text-amber-200"
          >
            <div className="flex items-start gap-2">
              <AlertTriangle
                className="h-3.5 w-3.5 shrink-0 text-amber-400 mt-0.5"
                aria-hidden="true"
              />
              <span>{reminderWarning}</span>
            </div>
            {onRetryScheduleReminder && (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleRetryReminderClick()}
                className="mt-2 inline-flex w-full items-center justify-center gap-1.5 rounded-md border border-amber-400/40 bg-amber-500/20 px-2.5 py-1.5 text-[11px] font-semibold text-amber-100 hover:bg-amber-500/30 disabled:opacity-60 transition-colors"
              >
                {retryingReminder ? (
                  <>
                    <Loader2
                      className="h-3 w-3 animate-spin"
                      aria-hidden="true"
                    />
                    <span>Agendando lembrete...</span>
                  </>
                ) : (
                  <>
                    <RefreshCw className="h-3 w-3" aria-hidden="true" />
                    <span>Tentar agendar lembrete novamente</span>
                  </>
                )}
              </button>
            )}
          </div>
        )}

        {errorMsg && (
          <div
            role="alert"
            className="mt-2.5 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-200"
          >
            {errorMsg}
          </div>
        )}

        {/* Telegram 2-Year Native Setting Reminder */}
        <div className="mt-3 rounded-lg border border-[#1F2A3D] bg-[#0B0F17] px-3 py-2.5 text-[11px] leading-relaxed text-slate-400">
          <strong className="text-slate-200">Dica no Telegram:</strong> ajuste{' '}
          <span className="text-slate-300">
            Configurações &gt; Privacidade e Segurança &gt; Apagar minha conta se
            estiver fora por
          </span>{' '}
          para <strong className="text-sky-300">2 anos</strong>.
        </div>
      </div>
    </div>
  );
};
