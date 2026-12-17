import { Cron } from 'croner';

/**
 * Cron schedules of sources: five fields (minute, hour, day of month, month, weekday), evaluated in the instance's
 * time zone. The worker checks every minute, so seconds are not allowed, and two runs must be at least
 * CRON_MIN_GAP_MINUTES apart, like the shortest interval.
 */
export const CRON_MIN_GAP_MINUTES = 5;
/** Interval `0`: the source syncs once when it is created (and by hand), never on a schedule. */
export const SCHEDULE_ONCE = 0;
/** Website sources: once by default; when scheduled, at most hourly (interval or cron). */
export const WEB_MIN_SCHEDULE_MINUTES = 60;
export const DEFAULT_SCHEDULE_TIMEZONE = 'Europe/Berlin';

/** Ready-made expressions for the form. */
export const CRON_PRESETS = [
  { cron: '0 3 * * *', de: 'Täglich um 03:00', en: 'Daily at 03:00' },
  { cron: '0 6 * * 1-5', de: 'Werktags um 06:00', en: 'Weekdays at 06:00' },
  { cron: '0 */6 * * *', de: 'Alle 6 Stunden', en: 'Every 6 hours' },
  { cron: '0 3 * * 1', de: 'Montags um 03:00', en: 'Mondays at 03:00' },
  { cron: '0 3 1 * *', de: 'Am 1. des Monats um 03:00', en: 'On the 1st of the month at 03:00' },
] as const;

function cronOf(expr: string, timezone: string) {
  return new Cron(expr, { timezone, paused: true, mode: '5-part' });
}

/** A valid IANA time zone such as `Europe/Berlin`. */
export function isTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Why an expression is not usable, in German (API errors are German); null = fine. */
export function cronProblem(
  expr: string,
  timezone = DEFAULT_SCHEDULE_TIMEZONE,
  minGapMinutes = CRON_MIN_GAP_MINUTES,
): string | null {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) return 'Genau 5 Felder: Minute Stunde Tag Monat Wochentag';
  let runs: Date[];
  try {
    runs = cronOf(expr.trim(), timezone).nextRuns(12);
  } catch (e) {
    return `Ungültiger Ausdruck: ${(e as Error).message.replace(/^CronPattern:\s*/, '')}`;
  }
  if (!runs.length) return 'Der Ausdruck trifft nie zu';
  for (let i = 1; i < runs.length; i++) {
    if (runs[i]!.getTime() - runs[i - 1]!.getTime() < minGapMinutes * 60_000)
      return `Zwischen zwei Läufen müssen mindestens ${minGapMinutes} Minuten liegen`;
  }
  return null;
}

/** The next `n` run times after `from`; empty for an invalid expression. */
export function cronNextRuns(expr: string, n: number, timezone = DEFAULT_SCHEDULE_TIMEZONE, from?: Date): Date[] {
  try {
    return cronOf(expr.trim(), timezone).nextRuns(n, from);
  } catch {
    return [];
  }
}

/**
 * Whether a run is due: a fire time lies after the last start and is not in the future. A source that never ran is
 * due at once (a new source gets its first sync right away anyway).
 */
export function cronDue(
  expr: string,
  lastStart: Date | null | undefined,
  now: Date,
  timezone = DEFAULT_SCHEDULE_TIMEZONE,
): boolean {
  if (!lastStart) return true;
  const next = cronNextRuns(expr, 1, timezone, lastStart)[0];
  return Boolean(next && next.getTime() <= now.getTime());
}
