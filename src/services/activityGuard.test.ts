import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHECKIN_INTERVAL_OPTIONS,
  DEFAULT_CHECKIN_INTERVAL_DAYS,
  WARNING_THRESHOLD_DAYS,
  buildGoogleCalendarReminderUrl,
  computeInactivityStatus,
  computeNextCheckInDate,
  normalizeCheckInInterval,
  resolveGuardConfig,
} from './activityGuard';

test('computeInactivityStatus handles emerald (>15d), amber (<=15d), and pulsing red (overdue) across 90/180/360d intervals', () => {
  assert.equal(DEFAULT_CHECKIN_INTERVAL_DAYS, 180);
  assert.deepEqual(CHECKIN_INTERVAL_OPTIONS, [90, 180, 360]);
  assert.equal(WARNING_THRESHOLD_DAYS, 15);
  assert.equal(normalizeCheckInInterval(360), 360);
  assert.equal(normalizeCheckInInterval(365), 360); // legacy migration

  const now = new Date('2026-12-10T12:00:00Z');

  // Freshly confirmed with default 180-day interval -> emerald "Ativo • 180d"
  const fresh180 = computeInactivityStatus('2026-12-10T11:55:00Z', 180, now);
  assert.equal(fresh180.level, 'safe');
  assert.equal(fresh180.isOverdue, false);
  assert.equal(fresh180.daysRemaining, 180);
  assert.equal(fresh180.compactLabel, 'Ativo • 180d');

  // 16 days remaining -> still emerald
  const sixteenLeft = computeInactivityStatus(
    new Date(now.getTime() - 164 * 86400000 - 1000).toISOString(),
    180,
    now
  );
  assert.equal(sixteenLeft.level, 'safe');
  assert.equal(sixteenLeft.daysRemaining, 16);
  assert.equal(sixteenLeft.compactLabel, 'Ativo • 16d');

  // 15 days remaining -> turns amber "Check-in • 15d"
  const fifteenLeft = computeInactivityStatus(
    new Date(now.getTime() - 165 * 86400000 - 1000).toISOString(),
    180,
    now
  );
  assert.equal(fifteenLeft.level, 'warning');
  assert.equal(fifteenLeft.isOverdue, false);
  assert.equal(fifteenLeft.daysRemaining, 15);
  assert.equal(fifteenLeft.compactLabel, 'Check-in • 15d');

  // 360-day cycle with 10 days remaining -> amber "Check-in • 10d"
  const tenLeftAnnual = computeInactivityStatus(
    new Date(now.getTime() - 350 * 86400000 - 1000).toISOString(),
    360,
    now
  );
  assert.equal(tenLeftAnnual.level, 'warning');
  assert.equal(tenLeftAnnual.daysRemaining, 10);
  assert.equal(tenLeftAnnual.compactLabel, 'Check-in • 10d');

  // Overdue with 90-day interval -> critical "Confirmar!"
  const overdue90 = computeInactivityStatus(
    new Date(now.getTime() - 90 * 86400000).toISOString(),
    90,
    now
  );
  assert.equal(overdue90.level, 'critical');
  assert.equal(overdue90.isOverdue, true);
  assert.equal(overdue90.daysRemaining, 0);
  assert.equal(overdue90.compactLabel, 'Confirmar!');
});

test('resolveGuardConfig preserves older confirmation date without auto-resetting on app open', () => {
  const twoHundredDaysAgo = '2026-05-24T10:00:00.000Z';
  const nowIso = '2026-12-10T12:00:00.000Z';

  const resolved = resolveGuardConfig(
    {
      lastActivityAt: twoHundredDaysAgo,
      lastConfirmedAt: twoHundredDaysAgo,
      checkInIntervalDays: 180,
      scheduledReminderMsgId: 4421,
    },
    null,
    nowIso
  );

  assert.equal(resolved.lastConfirmedAt, twoHundredDaysAgo);
  assert.equal(resolved.checkInIntervalDays, 180);
  assert.equal(resolved.scheduledReminderMsgId, 4421);

  const status = computeInactivityStatus(
    resolved.lastConfirmedAt,
    resolved.checkInIntervalDays,
    new Date(nowIso)
  );
  assert.equal(status.isOverdue, true);
  assert.equal(status.compactLabel, 'Confirmar!');
});

test('buildGoogleCalendarReminderUrl schedules a Google Calendar event on nextCheckInDate', () => {
  const base = '2026-01-01T10:00:00Z';
  const nextDate = computeNextCheckInDate(base, 180);
  const url = buildGoogleCalendarReminderUrl(
    nextDate,
    'https://ninjadrive.app',
    180
  );

  assert.ok(url.startsWith('https://calendar.google.com/calendar/render?'));
  const parsed = new URL(url);
  assert.equal(parsed.searchParams.get('action'), 'TEMPLATE');
  // Jan 1 + 180 days = June 30, 2026
  assert.equal(
    parsed.searchParams.get('dates'),
    '20260630T130000Z/20260630T133000Z'
  );
  assert.ok(parsed.searchParams.get('text')?.includes('NinjaDrive'));
  assert.ok(parsed.searchParams.get('details')?.includes('2 anos'));
});
