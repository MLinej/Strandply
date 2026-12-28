// Admin → Number series: restarting a running number never gives two records the same one.
import { describe, expect, it } from 'vitest';
import { NUMBER_SERIES } from '../src/domain/numbering';
import type { NumberSeriesView } from '../src/contracts/admin';
import { makeTestApp } from './helpers';

const N = '/api/sampletrack/settings/numbering';

async function admin() {
  const t = await makeTestApp();
  const cookie = await t.login('admin');
  const call = (method: string, path: string, body?: unknown) => t.request(method, path, { cookie, body });
  const json = async (method: string, path: string, body?: unknown) => (await call(method, path, body)).json();
  const chip = async () => (await json('POST', '/api/production/chipping', { date: '2026-09-25', shift: 'Day', lots: [{ purchaseEntryId: 'pe-1', qty: 10 }] })) as { id: string; docNo: string };
  const series = async (key: string) => ((await json('GET', N)) as { rows: NumberSeriesView[] }).rows.find((s) => s.key === key)!;
  return { t, call, json, chip, series };
}

describe('number series', () => {
  it('has one counter and one key per series', () => {
    expect(new Set(NUMBER_SERIES.map((s) => s.key)).size).toBe(NUMBER_SERIES.length);
    expect(new Set(NUMBER_SERIES.map((s) => s.counter('2026-27'))).size).toBe(NUMBER_SERIES.length);
  });

  it('restarts chipping at 1, skipping reports that still exist', async () => {
    const { call, json, chip, series } = await admin();
    const [two, three] = [await chip(), await chip()];
    expect([two.docNo, three.docNo]).toEqual(['CHR-0002', 'CHR-0003']);
    expect(await series('chipping')).toMatchObject({ nextNo: 'CHR-0004', restarts: null });

    // CHR-0001 and CHR-0003 stay; 2 is deleted, so it is free again.
    expect((await call('DELETE', `/api/production/chipping/${two.id}`)).status).toBeLessThan(300);
    expect(await json('GET', `${N}/chipping/preview?from=1`)).toEqual({ askedNo: 'CHR-0001', nextNo: 'CHR-0002', next: 2 });
    expect(await json('PUT', `${N}/chipping`, { next: 1 })).toMatchObject({ nextNo: 'CHR-0002' });
    expect((await chip()).docNo).toBe('CHR-0002');
    expect((await chip()).docNo).toBe('CHR-0004');

    const log = await json('GET', '/api/sampletrack/activity?entityType=number_series');
    expect(log.rows[0]).toMatchObject({ entityId: 'chipping', details: 'Set the Chipping report number to CHR-0001 (in use, so the next is CHR-0002); it was going to be CHR-0004' });
  });

  it('can jump ahead, and leaves the other series alone', async () => {
    const { call, chip, series } = await admin();
    const before = await series('hotpress');
    expect((await call('PUT', `${N}/chipping`, { next: 500 })).status).toBe(200);
    expect((await chip()).docNo).toBe('CHR-0500');
    expect(await series('hotpress')).toEqual(before);
  });

  it('never reuses the number of a deleted sample request', async () => {
    const { call, series, t } = await admin();
    const req = (await t.data.repos.requests.owners())[0]!;
    const no = (await t.data.repos.requests.getById(req.id))!.reqNo;
    await t.data.repos.requests.softDelete(req.id, '2026-10-01T00:00:00.000Z');
    await call('PUT', `${N}/request`, { next: 1 });
    expect((await series('request')).nextNo).not.toBe(no);
  });

  it('refuses 0, fractions and unknown series', async () => {
    const { call } = await admin();
    expect((await call('PUT', `${N}/chipping`, { next: 0 })).status).toBe(422);
    expect((await call('PUT', `${N}/chipping`, { next: 1.5 })).status).toBe(422);
    expect((await call('PUT', `${N}/nope`, { next: 1 })).status).toBe(404);
  });
});
