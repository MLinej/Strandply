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

  it('renumbers saved chipping reports by date, keeping links and the old numbers in the log', async () => {
    const { t, call, json, series } = await admin();
    const add = async (date: string) => (await json('POST', '/api/production/chipping', { date, shift: 'Day', lots: [{ purchaseEntryId: 'pe-1', qty: 10 }] })) as { id: string; docNo: string };
    const no = async (id: string) => (await json('GET', `/api/production/chipping/${id}`)).docNo;
    const seeded = (await json('GET', '/api/production/chipping')).rows[0] as { id: string; docNo: string; date: string };
    // As on the live site: a gap after 1, and later numbers on earlier dates.
    await call('PUT', `${N}/chipping`, { next: 26 });
    const late = await add('2026-09-27');
    const early = await add('2026-09-26');
    const sameDay = await add('2026-09-27');
    expect([late.docNo, early.docNo, sameDay.docNo]).toEqual(['CHR-0026', 'CHR-0027', 'CHR-0028']);
    const wip = await json('POST', '/api/production/wip', { chippingId: late.id });

    const plan = await json('GET', `${N}/chipping/renumber`);
    expect(seeded.date < '2026-09-26').toBe(true);
    expect(plan).toMatchObject({ total: 4, nextNo: 'CHR-0005' });
    expect(plan.changes.map((c: { oldNo: string; newNo: string }) => [c.oldNo, c.newNo])).toEqual([['CHR-0027', 'CHR-0002'], ['CHR-0026', 'CHR-0003'], ['CHR-0028', 'CHR-0004']]);

    expect((await call('POST', `${N}/chipping/renumber`, { changes: 2 })).status).toBe(409); // an old list
    expect(await no(late.id)).toBe('CHR-0026');
    expect((await call('POST', `${N}/chipping/renumber`, { changes: 3 })).status).toBe(200);
    expect([await no(seeded.id), await no(early.id), await no(late.id), await no(sameDay.id)]).toEqual(['CHR-0001', 'CHR-0002', 'CHR-0003', 'CHR-0004']);
    expect(((await t.data.repos.wipBatches.listAll()) as { id: string; chippingId: string }[]).find((w: { id: string }) => w.id === wip.id)).toMatchObject({ docNo: wip.docNo, chippingId: late.id });
    expect(await series('chipping')).toMatchObject({ nextNo: 'CHR-0005' });
    expect((await add('2026-09-20')).docNo).toBe('CHR-0005');
    const log = (await t.data.repos.activity.list({ filters: { entityType: 'number_series' } })).rows;
    expect(log.map((l) => l.details)).toContain('Renumbered Chipping report by date (3 of 4 changed): CHR-0027 → CHR-0002, CHR-0026 → CHR-0003, CHR-0028 → CHR-0004');
  });

  it('leaves the records of a closed financial year alone', async () => {
    const { t, call, chip } = await admin();
    await call('PUT', `${N}/chipping`, { next: 26 });
    const c = await chip();
    await t.data.repos.settings.set('production.closed_fys', ['2026-27'], null, '2026-10-01T00:00:00.000Z');
    const res = await call('POST', `${N}/chipping/renumber`, { changes: 1 });
    expect([res.status, (await res.json()).error.code]).toEqual([409, 'fy_closed']);
    expect((await t.data.repos.prodChipping.getById(c.id))!.docNo).toBe('CHR-0026');
  });

  it('swaps numbers without a clash, and refuses series other records quote', async () => {
    const { t, call, chip } = await admin();
    const a = await chip();
    const b = await chip();
    const column = NUMBER_SERIES.find((s) => s.key === 'chipping')!.column;
    await t.data.uow.run((tx) => tx.counters.renumber(column, [{ id: a.id, no: b.docNo }, { id: b.id, no: a.docNo }]));
    const now = new Map((await t.data.repos.counters.numbered(column)).map((r) => [r.id, r.no]));
    expect([now.get(a.id), now.get(b.id)]).toEqual([b.docNo, a.docNo]);
    expect((await call('GET', `${N}/party/renumber`)).status).toBe(409);
  });
});
