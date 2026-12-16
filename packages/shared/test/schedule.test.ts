import { describe, expect, it } from 'vitest';
import { ConnectorInput, cronDue, cronNextRuns, cronProblem, isTimeZone } from '../src/index.ts';

const base = {
  name: 'x',
  type: 'web',
  config: {},
  workspaceIds: ['00000000-0000-4000-8000-000000000000'],
  confirmReadableByAll: true,
} as const;

describe('cron schedules', () => {
  it('accepts five fields and refuses the rest', () => {
    expect(cronProblem('0 3 * * 1')).toBeNull();
    expect(cronProblem('*/15 6-18 * * 1-5')).toBeNull();
    expect(cronProblem('0 0 3 * * *')).toMatch(/5 Felder/);
    expect(cronProblem('0 3 * *')).toMatch(/5 Felder/);
    expect(cronProblem('61 * * * *')).toMatch(/Ungültig/);
  });

  it('refuses runs closer than 5 minutes', () => {
    expect(cronProblem('* * * * *')).toMatch(/5 Minuten/);
    expect(cronProblem('*/2 * * * *')).toMatch(/5 Minuten/);
    expect(cronProblem('*/5 * * * *')).toBeNull();
  });

  it('computes run times in the given time zone', () => {
    const from = new Date('2026-12-11T10:00:00Z');
    // Monday 03:00 in Berlin is 02:00 UTC in winter.
    expect(cronNextRuns('0 3 * * 1', 2, 'Europe/Berlin', from).map((d) => d.toISOString())).toEqual([
      '2026-12-14T02:00:00.000Z',
      '2026-12-21T02:00:00.000Z',
    ]);
    expect(cronNextRuns('0 3 * * 1', 1, 'UTC', from)[0]!.toISOString()).toBe('2026-12-14T03:00:00.000Z');
  });

  it('is due once a fire time has passed since the last start', () => {
    const last = new Date('2026-12-14T02:00:05Z');
    expect(cronDue('0 3 * * 1', last, new Date('2026-12-20T12:00:00Z'), 'Europe/Berlin')).toBe(false);
    expect(cronDue('0 3 * * 1', last, new Date('2026-12-21T02:00:30Z'), 'Europe/Berlin')).toBe(true);
    expect(cronDue('0 3 * * 1', null, new Date(), 'Europe/Berlin')).toBe(true);
  });

  it('checks time zones', () => {
    expect(isTimeZone('Europe/Berlin')).toBe(true);
    expect(isTimeZone('Mars/Olympus')).toBe(false);
  });

  it('validates scheduleCron in ConnectorInput', () => {
    expect(ConnectorInput.parse(base).scheduleCron).toBeNull();
    expect(ConnectorInput.parse({ ...base, scheduleCron: ' 0 3 * * 1 ' }).scheduleCron).toBe('0 3 * * 1');
    expect(ConnectorInput.parse({ ...base, scheduleCron: '' }).scheduleCron).toBeNull();
    expect(ConnectorInput.safeParse({ ...base, scheduleCron: '* * * * *' }).success).toBe(false);
  });
});
