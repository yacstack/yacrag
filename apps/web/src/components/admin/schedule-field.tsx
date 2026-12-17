import { useMemo } from 'react';
import {
  CRON_MIN_GAP_MINUTES,
  CRON_PRESETS,
  DEFAULT_SCHEDULE_TIMEZONE,
  SCHEDULE_ONCE,
  WEB_MIN_SCHEDULE_MINUTES,
  cronNextRuns,
  cronProblem,
} from '@yacrag/shared';
import { AppSelect } from '@/components/app-select';
import { scheduleLabel } from '@/lib/admin-connectors';
import { INTL_LOCALE, defineMessages, useLocale, useT } from '@/lib/i18n';
import { useSettings } from '@/lib/queries';

const M = defineMessages({
  de: {
    interval: 'Intervall',
    cron: 'Cron (crontab)',
    fields: ['Minute', 'Stunde', 'Tag', 'Monat', 'Wochentag'],
    ranges: ['0–59', '0–23', '1–31', '1–12', '0–6, So = 0'],
    presets: 'Vorlagen',
    syntax:
      '* jeder Wert · */15 alle 15 · 1-5 von bis · 1,15 Liste. Ein ganzer Ausdruck kann in ein Feld eingefügt werden.',
    next: (tz: string) => `Nächste Läufe (${tz})`,
    skip: 'Läuft ein Sync noch, wird der Termin übersprungen.',
    summary: (cron: string) => `Cron ${cron}`,
    onceHint: 'Einmalig: Die Quelle wird beim Anlegen abgerufen, danach nur über „Jetzt synchronisieren“.',
    webHint: 'Webseiten werden höchstens stündlich abgerufen.',
  },
  en: {
    interval: 'Interval',
    cron: 'Cron (crontab)',
    fields: ['Minute', 'Hour', 'Day', 'Month', 'Weekday'],
    ranges: ['0–59', '0–23', '1–31', '1–12', '0–6, Sun = 0'],
    presets: 'Presets',
    syntax: '* every value · */15 every 15 · 1-5 range · 1,15 list. A whole expression can be pasted into a field.',
    next: (tz: string) => `Next runs (${tz})`,
    skip: 'If a sync is still running, the scheduled run is skipped.',
    summary: (cron: string) => `Cron ${cron}`,
    onceHint: 'Once: the source is fetched when it is created, after that only through “Sync now”.',
    webHint: 'Websites are fetched at most hourly.',
  },
});

export const SCHEDULE_INTERVALS = [5, 15, 30, 60, 240, 1440, 10080];

/** Limits per source type: website sources offer „once“ and run at most hourly. */
export const scheduleRules = (type: string) =>
  type === 'web'
    ? { once: true, minMinutes: WEB_MIN_SCHEDULE_MINUTES }
    : { once: false, minMinutes: CRON_MIN_GAP_MINUTES };
type Rules = ReturnType<typeof scheduleRules>;

/** What a new source starts with: website sources fetch once, everything else every 15 minutes. */
export const defaultSchedule = (type: string): Schedule => ({
  minutes: type === 'web' ? SCHEDULE_ONCE : 15,
  cron: null,
});
const DEFAULT_CRON = CRON_PRESETS[0].cron;

export interface Schedule {
  minutes: number;
  /** null = the interval applies. */
  cron: string | null;
}

/** Short text for lists and the overview: interval label or the cron expression. */
export function useScheduleText() {
  const t = useT(M);
  return (s: Schedule) => (s.cron ? t.summary(s.cron) : scheduleLabel(s.minutes));
}

/**
 * Whether the schedule can be saved. `stored`: the source's saved schedule, which may stay even if it is more
 * frequent than the rules allow now.
 */
export const scheduleValid = (s: Schedule, rules: Rules = scheduleRules(''), stored?: Schedule) => {
  if (stored && s.minutes === stored.minutes && s.cron === stored.cron) return !s.cron || !cronProblem(s.cron);
  if (s.cron) return !cronProblem(s.cron, undefined, rules.minMinutes);
  return (rules.once && s.minutes === SCHEDULE_ONCE) || s.minutes >= rules.minMinutes;
};

/** Interval or cron expression for a source, with presets, a check and the next run times. */
export function ScheduleField({
  value,
  onChange,
  id = 'schedule',
  type = '',
}: {
  value: Schedule;
  onChange: (s: Schedule) => void;
  id?: string;
  /** Source type: website sources offer „once“ and run at most hourly. */
  type?: string;
}) {
  const rules = scheduleRules(type);
  const t = useT(M);
  const locale = useLocale();
  const settings = useSettings();
  const tz = settings.data?.scheduleTimezone ?? DEFAULT_SCHEDULE_TIMEZONE;
  const isCron = value.cron !== null;
  const parts = (value.cron ?? '').split(/\s+/);
  while (parts.length < 5) parts.push('');

  const problem = isCron ? cronProblem(value.cron!, tz, rules.minMinutes) : null;
  const runs = useMemo(
    () => (isCron && !problem ? cronNextRuns(value.cron!, 3, tz) : []),
    [isCron, problem, value.cron, tz],
  );
  const fmt = useMemo(
    () =>
      new Intl.DateTimeFormat(INTL_LOCALE[locale], {
        timeZone: tz,
        weekday: 'short',
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      }),
    [locale, tz],
  );

  const setPart = (i: number, raw: string) => {
    // A pasted whole expression fills all five fields.
    const pasted = raw.trim().split(/\s+/);
    if (pasted.length === 5) return onChange({ ...value, cron: pasted.join(' ') });
    const next = [...parts];
    next[i] = raw.replace(/\s+/g, '');
    onChange({ ...value, cron: next.join(' ') });
  };

  // A stored interval outside the list (or below the minimum, from before the rule) stays selectable.
  const allowed = [...(rules.once ? [SCHEDULE_ONCE] : []), ...SCHEDULE_INTERVALS.filter((m) => m >= rules.minMinutes)];
  const intervals = allowed.includes(value.minutes) ? allowed : [...allowed, value.minutes].sort((a, b) => a - b);

  return (
    <div>
      <div className="row small" style={{ gap: 0, marginBottom: 8 }}>
        <button
          type="button"
          className={`chip ${!isCron ? 'on' : ''}`}
          onClick={() => onChange({ ...value, cron: null })}
        >
          {t.interval}
        </button>
        <button
          type="button"
          className={`chip ${isCron ? 'on' : ''}`}
          onClick={() => !isCron && onChange({ ...value, cron: DEFAULT_CRON })}
        >
          {t.cron}
        </button>
      </div>

      {!isCron ? (
        <div className="field" style={{ maxWidth: 300 }}>
          <AppSelect
            id={id}
            className="select"
            aria-label={t.interval}
            value={String(value.minutes)}
            onChange={(v) => onChange({ ...value, minutes: Number(v) })}
            options={intervals.map((m) => ({ value: String(m), label: scheduleLabel(m) }))}
          />
        </div>
      ) : (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, minmax(0, 110px))', gap: 8 }}>
            {t.fields.map((label, i) => (
              <div className="field" key={label} style={{ marginBottom: 0 }}>
                <label htmlFor={`${id}-${i}`}>{label}</label>
                <input
                  id={`${id}-${i}`}
                  className="input mono"
                  value={parts[i]}
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(e) => setPart(i, e.target.value)}
                />
                <div className="small muted" style={{ marginTop: 2 }}>
                  {t.ranges[i]}
                </div>
              </div>
            ))}
          </div>
          <div className="small muted" style={{ marginTop: 6 }}>
            {t.syntax}
          </div>
          <div className="row small" style={{ gap: 0, marginTop: 8, alignItems: 'center' }}>
            <span className="muted" style={{ marginRight: 6 }}>
              {t.presets}
            </span>
            {CRON_PRESETS.map((p) => (
              <button
                key={p.cron}
                type="button"
                className={`chip ${value.cron === p.cron ? 'on' : ''}`}
                title={p.cron}
                onClick={() => onChange({ ...value, cron: p.cron })}
              >
                {p[locale]}
              </button>
            ))}
          </div>
          {problem ? (
            <div className="notice err small" style={{ marginTop: 8 }}>
              {problem}
            </div>
          ) : (
            <div className="small" style={{ marginTop: 8 }}>
              <span className="muted">{t.next(tz)}: </span>
              {runs.map((d) => fmt.format(d)).join(' · ')}
            </div>
          )}
        </>
      )}
      <div className="small muted" style={{ marginTop: 6 }}>
        {!isCron && value.minutes === SCHEDULE_ONCE ? t.onceHint : t.skip}
        {rules.once ? ` ${t.webHint}` : ''}
      </div>
    </div>
  );
}
