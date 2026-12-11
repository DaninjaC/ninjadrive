import type {
  CheckInIntervalDays,
  DriveIndex,
  InactivityGuardConfig,
  InactivityLevel,
  InactivityStatus,
} from '../types/drive';

export const DEFAULT_CHECKIN_INTERVAL_DAYS: CheckInIntervalDays = 180;
export const CHECKIN_INTERVAL_OPTIONS: CheckInIntervalDays[] = [90, 180, 360];
export const WARNING_THRESHOLD_DAYS = 15;

const GUARD_STORAGE_KEY = 'ninjadrive_inactivity_guard_v2';
const LEGACY_ACTIVITY_STORAGE_KEY = 'ninjadrive_last_activity_at';
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export function normalizeCheckInInterval(
  value: unknown
): CheckInIntervalDays {
  if (value === 90 || value === 180 || value === 360) {
    return value;
  }
  if (value === 365) {
    return 360;
  }
  return DEFAULT_CHECKIN_INTERVAL_DAYS;
}

/**
 * Calculates the exact next required check-in Date from a confirmation timestamp and interval.
 */
export function computeNextCheckInDate(
  lastConfirmedAtIso: string,
  checkInIntervalDays: CheckInIntervalDays = DEFAULT_CHECKIN_INTERVAL_DAYS
): Date {
  const parsed = new Date(lastConfirmedAtIso);
  const baseMs = Number.isNaN(parsed.getTime()) ? Date.now() : parsed.getTime();
  return new Date(baseMs + checkInIntervalDays * MS_PER_DAY);
}

/**
 * Computes explicit check-in status from `lastConfirmedAt` and `checkInIntervalDays` (90/180/360).
 * Thresholds:
 *  - safe (emerald): > 15 days remaining -> "Ativo • Xd"
 *  - warning (amber): 1–15 days remaining -> "Check-in • Xd"
 *  - critical (pulsing red): now >= nextCheckInDate (overdue) -> "Confirmar!"
 */
export function computeInactivityStatus(
  lastConfirmedAtIso: string | null | undefined,
  checkInIntervalDays: number = DEFAULT_CHECKIN_INTERVAL_DAYS,
  now: Date = new Date()
): InactivityStatus {
  const interval = normalizeCheckInInterval(checkInIntervalDays);
  const parsed = lastConfirmedAtIso ? new Date(lastConfirmedAtIso) : now;
  const lastDate = Number.isNaN(parsed.getTime()) ? now : parsed;

  const nextCheckInDate = new Date(lastDate.getTime() + interval * MS_PER_DAY);
  const elapsedMs = Math.max(0, now.getTime() - lastDate.getTime());
  const daysSinceLastConfirmed = Math.floor(elapsedMs / MS_PER_DAY);

  const remainingMs = nextCheckInDate.getTime() - now.getTime();
  const isOverdue = remainingMs <= 0;
  const daysRemaining = isOverdue ? 0 : Math.ceil(remainingMs / MS_PER_DAY);

  let level: InactivityLevel = 'safe';
  if (isOverdue) {
    level = 'critical';
  } else if (daysRemaining <= WARNING_THRESHOLD_DAYS) {
    level = 'warning';
  }

  const compactLabel = isOverdue
    ? 'Confirmar!'
    : level === 'warning'
      ? `Check-in • ${daysRemaining}d`
      : `Ativo • ${daysRemaining}d`;

  const detailedLabel = isOverdue
    ? 'Prazo de verificação vencido — confirme sua atividade agora para renovar o ciclo.'
    : `Faltam ${daysRemaining} ${
        daysRemaining === 1 ? 'dia' : 'dias'
      } para a próxima confirmação obrigatória.`;

  return {
    lastConfirmedAt: lastDate.toISOString(),
    checkInIntervalDays: interval,
    daysSinceLastConfirmed,
    daysRemaining,
    nextCheckInDate,
    isOverdue,
    level,
    compactLabel,
    detailedLabel,
  };
}

/**
 * Persists explicit check-in guard state to device localStorage.
 * Only call this when the user explicitly confirms activity, updates their interval,
 * or syncs an existing remote index.json — never to auto-reset on app open.
 */
export function saveLocalGuardConfig(config: InactivityGuardConfig): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(GUARD_STORAGE_KEY, JSON.stringify(config));
    }
  } catch {
    // Ignore storage quota errors in restricted environments
  }
}

export function loadLocalGuardConfig(): Partial<InactivityGuardConfig> | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(GUARD_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<InactivityGuardConfig>;
      if (parsed && typeof parsed === 'object') {
        return {
          lastConfirmedAt:
            typeof parsed.lastConfirmedAt === 'string'
              ? parsed.lastConfirmedAt
              : undefined,
          checkInIntervalDays:
            parsed.checkInIntervalDays !== undefined
              ? normalizeCheckInInterval(parsed.checkInIntervalDays)
              : undefined,
          scheduledReminderMsgId:
            typeof parsed.scheduledReminderMsgId === 'number'
              ? parsed.scheduledReminderMsgId
              : parsed.scheduledReminderMsgId === null
                ? null
                : undefined,
        };
      }
    }

    // Backwards compatibility with legacy timestamp key
    const legacy = localStorage.getItem(LEGACY_ACTIVITY_STORAGE_KEY);
    if (legacy) {
      return {
        lastConfirmedAt: legacy,
        checkInIntervalDays: DEFAULT_CHECKIN_INTERVAL_DAYS,
        scheduledReminderMsgId: null,
      };
    }
  } catch {
    // Ignore storage read errors
  }
  return null;
}

/**
 * Merges remote index.json guard fields with localStorage without resetting the timer.
 * Picks the most recent valid explicit confirmation timestamp across devices.
 */
export function resolveGuardConfig(
  index: Pick<
    DriveIndex,
    | 'lastActivityAt'
    | 'lastConfirmedAt'
    | 'checkInIntervalDays'
    | 'scheduledReminderMsgId'
  > | null,
  local: Partial<InactivityGuardConfig> | null,
  fallbackNowIso: string = new Date().toISOString()
): InactivityGuardConfig {
  const indexConfirmed = index?.lastConfirmedAt || index?.lastActivityAt;
  const localConfirmed = local?.lastConfirmedAt;

  const parseMs = (iso?: string): number | null => {
    if (!iso) return null;
    const ms = new Date(iso).getTime();
    return Number.isNaN(ms) ? null : ms;
  };

  const indexMs = parseMs(indexConfirmed);
  const localMs = parseMs(localConfirmed);

  let useLocal = false;
  let resolvedConfirmedAt = fallbackNowIso;

  if (indexMs !== null && localMs !== null) {
    if (localMs > indexMs) {
      useLocal = true;
      resolvedConfirmedAt = localConfirmed!;
    } else {
      resolvedConfirmedAt = indexConfirmed!;
    }
  } else if (indexMs !== null) {
    resolvedConfirmedAt = indexConfirmed!;
  } else if (localMs !== null) {
    useLocal = true;
    resolvedConfirmedAt = localConfirmed!;
  }

  const resolvedInterval = useLocal
    ? normalizeCheckInInterval(
        local?.checkInIntervalDays ?? index?.checkInIntervalDays
      )
    : normalizeCheckInInterval(
        index?.checkInIntervalDays ?? local?.checkInIntervalDays
      );

  const resolvedScheduledId = useLocal
    ? (local?.scheduledReminderMsgId ?? index?.scheduledReminderMsgId ?? null)
    : (index?.scheduledReminderMsgId ?? local?.scheduledReminderMsgId ?? null);

  return {
    lastConfirmedAt: resolvedConfirmedAt,
    checkInIntervalDays: resolvedInterval,
    scheduledReminderMsgId: resolvedScheduledId,
  };
}

/**
 * Formats a Date as UTC basic ISO string required by Google Calendar URLs (YYYYMMDDTHHMMSSZ).
 */
function toGoogleCalendarUtc(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getUTCFullYear()}` +
    `${pad(date.getUTCMonth() + 1)}` +
    `${pad(date.getUTCDate())}T` +
    `${pad(date.getUTCHours())}` +
    `${pad(date.getUTCMinutes())}` +
    `${pad(date.getUTCSeconds())}Z`
  );
}

/**
 * Builds a pre-filled Google Calendar reminder URL for the target check-in date.
 */
export function buildGoogleCalendarReminderUrl(
  nextCheckInDate: Date,
  appUrl: string = typeof window !== 'undefined' ? window.location.origin : '',
  intervalDays: CheckInIntervalDays = DEFAULT_CHECKIN_INTERVAL_DAYS
): string {
  const start = new Date(nextCheckInDate.getTime());
  start.setUTCHours(13, 0, 0, 0);
  const end = new Date(start.getTime() + 30 * 60 * 1000);

  const title = 'Check-in NinjaDrive (Proteger conta Telegram)';
  const details = [
    `Lembrete automático de ${intervalDays} dias do Vigia de Inatividade do NinjaDrive.`,
    '',
    'Abra o NinjaDrive e clique em "Confirmar Atividade Agora" para renovar seu ciclo e impedir a exclusão automática da conta Telegram.',
    appUrl ? `\nAcesso direto: ${appUrl}` : '',
    '\nDica de segurança: mantenha a configuração do Telegram em Configurações > Privacidade e Segurança > Apagar minha conta se estiver fora por -> 2 anos.',
  ]
    .filter((line, idx, arr) => !(line === '' && arr[idx - 1] === ''))
    .join('\n');

  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: title,
    dates: `${toGoogleCalendarUtc(start)}/${toGoogleCalendarUtc(end)}`,
    details,
  });

  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

interface CapacitorLocalNotificationsPlugin {
  requestPermissions?: () => Promise<{display: string}>;
  cancel?: (options: {notifications: Array<{id: number}>}) => Promise<void>;
  schedule: (options: {
    notifications: Array<{
      id: number;
      title: string;
      body: string;
      schedule: {at: Date};
      extra?: Record<string, string>;
    }>;
  }) => Promise<void>;
}

interface CapacitorWindow extends Window {
  Capacitor?: {
    isNativePlatform?: () => boolean;
    Plugins?: {
      LocalNotifications?: CapacitorLocalNotificationsPlugin;
    };
  };
}

export interface NotificationScheduleResult {
  scheduled: boolean;
  platform: 'capacitor' | 'web';
  scheduledFor: string;
  message: string;
}

/**
 * Reschedules a local push notification for `nextCheckInDate` via @capacitor/local-notifications
 * when running inside Capacitor Android/iOS.
 */
export async function scheduleCapacitorInactivityNotification(
  nextCheckInDate: Date,
  intervalDays: CheckInIntervalDays = DEFAULT_CHECKIN_INTERVAL_DAYS
): Promise<NotificationScheduleResult> {
  const targetDate = new Date(nextCheckInDate.getTime());
  const scheduledFor = targetDate.toISOString();

  const capWindow =
    typeof window !== 'undefined' ? (window as CapacitorWindow) : null;
  const localNotifications = capWindow?.Capacitor?.Plugins?.LocalNotifications;

  if (localNotifications && typeof localNotifications.schedule === 'function') {
    try {
      if (typeof localNotifications.requestPermissions === 'function') {
        await localNotifications.requestPermissions();
      }
      if (typeof localNotifications.cancel === 'function') {
        await localNotifications.cancel({notifications: [{id: 9090}]});
      }
      await localNotifications.schedule({
        notifications: [
          {
            id: 9090,
            title: `Vigia NinjaDrive — Check-in (${intervalDays} dias)`,
            body: 'Seu prazo de verificação venceu. Abra o NinjaDrive e clique em "Confirmar Atividade Agora".',
            schedule: {at: targetDate},
            extra: {type: 'inactivity_guard'},
          },
        ],
      });
      return {
        scheduled: true,
        platform: 'capacitor',
        scheduledFor,
        message: 'Notificação local reagendada no Android.',
      };
    } catch (error) {
      return {
        scheduled: false,
        platform: 'capacitor',
        scheduledFor,
        message: `Não foi possível agendar a notificação local: ${
          error instanceof Error ? error.message : 'erro desconhecido'
        }`,
      };
    }
  }

  return {
    scheduled: false,
    platform: 'web',
    scheduledFor,
    message:
      'Notificação local pronta para Android (@capacitor/local-notifications).',
  };
}

/**
 * Schedules a one-off 10-second test notification via @capacitor/local-notifications (ID 9091)
 * without touching the official inactivity guard schedule (ID 9090).
 */
export async function scheduleCapacitorTestNotification(
  delaySeconds: number = 10
): Promise<NotificationScheduleResult> {
  const targetDate = new Date(Date.now() + Math.max(1, delaySeconds) * 1000);
  const scheduledFor = targetDate.toISOString();

  const capWindow =
    typeof window !== 'undefined' ? (window as CapacitorWindow) : null;
  const localNotifications = capWindow?.Capacitor?.Plugins?.LocalNotifications;

  if (localNotifications && typeof localNotifications.schedule === 'function') {
    try {
      if (typeof localNotifications.requestPermissions === 'function') {
        await localNotifications.requestPermissions();
      }
      if (typeof localNotifications.cancel === 'function') {
        await localNotifications.cancel({notifications: [{id: 9091}]});
      }
      await localNotifications.schedule({
        notifications: [
          {
            id: 9091,
            title: 'Teste NinjaDrive — Alerta de Inatividade',
            body: 'Alerta de inatividade funcionando! Seu agendamento oficial continua ativo.',
            schedule: {at: targetDate},
            extra: {type: 'inactivity_guard_test'},
          },
        ],
      });
      return {
        scheduled: true,
        platform: 'capacitor',
        scheduledFor,
        message: 'Notificação de teste agendada para 10 segundos no Android.',
      };
    } catch (error) {
      return {
        scheduled: false,
        platform: 'capacitor',
        scheduledFor,
        message: `Falha ao agendar notificação de teste: ${
          error instanceof Error ? error.message : 'erro desconhecido'
        }`,
      };
    }
  }

  return {
    scheduled: false,
    platform: 'web',
    scheduledFor,
    message: 'Notificação de teste disponível no app Android (Capacitor).',
  };
}

