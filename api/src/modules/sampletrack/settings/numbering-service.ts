import type { NumberPreview, NumberSeriesView, RenumberPlan } from '../../../contracts/admin';
import { firstFree, NUMBER_SERIES, renumberByDate, seriesByKey, seriesYear, type NumberSeries } from '../../../domain/numbering';
import { isoNow, type Clock } from '../../../lib/clock';
import { businessToday } from '../../../lib/dates';
import { conflict, forbidden, notFound } from '../../../lib/errors';
import { viewScope, type DataLayer, type Repos } from '../../../repos';
import { guardFy } from '../../production/common';
import type { ActivityService } from '../activity-service';
import type { Actor } from '../actor';

/** Admin → Number series: what each document's next number is, and setting it (back to 1, or to anything else). */
export class NumberingService {
  constructor(
    private readonly data: DataLayer,
    private readonly activity: ActivityService,
    private readonly clock: Clock,
  ) {}

  private year(s: NumberSeries) {
    return seriesYear(s, businessToday(this.clock));
  }

  private async view(repos: Repos, s: NumberSeries): Promise<NumberSeriesView> {
    const y = this.year(s);
    const next = await firstFree(repos, s, (await repos.counters.current(s.counter(y))) + 1, y);
    return { key: s.key, module: s.module, label: s.label, next, nextNo: s.format(next, y), restarts: s.restarts ? s.year : null, period: s.restarts ? y : null, keepsDeleted: !!s.column.keepsDeleted, canRenumber: !!s.renumber };
  }

  /** The next numbers tell how many orders there are, so a user limited to their own or their team's records doesn't get them. */
  private assertOrganisation() {
    if (viewScope()) throw forbidden('page_forbidden', 'Number series needs the Organisation view level');
  }

  private find(key: string) {
    this.assertOrganisation();
    const s = seriesByKey(key);
    if (!s) throw notFound('Number series');
    return s;
  }

  async list(): Promise<NumberSeriesView[]> {
    this.assertOrganisation();
    // The OSB unit is gone (2026-12-07); its series stay only for the code that numbers by firm.
    return Promise.all(NUMBER_SERIES.filter((s) => !s.key.endsWith('_osb')).map((s) => this.view(this.data.repos, s)));
  }

  /** What the next document would get if the series were set to `from`. */
  async preview(key: string, from: number): Promise<NumberPreview> {
    const s = this.find(key);
    const y = this.year(s);
    const next = await firstFree(this.data.repos, s, from, y);
    return { askedNo: s.format(from, y), nextNo: s.format(next, y), next };
  }

  /** The next document gets number `next`, or the first free one after it. Records already saved keep their numbers. */
  async reset(actor: Actor, key: string, next: number): Promise<NumberSeriesView> {
    const s = this.find(key);
    const y = this.year(s);
    const at = isoNow(this.clock);
    return this.data.uow.run(async (tx) => {
      const before = await this.view(tx, s);
      await tx.counters.set(s.counter(y), next - 1, at);
      const after = await this.view(tx, s);
      await this.activity.record(tx, actor, {
        action: 'Edit',
        entityType: 'number_series',
        entityId: s.key,
        details: `Set the ${s.label} number to ${s.format(next, y)}${after.nextNo === s.format(next, y) ? '' : ` (in use, so the next is ${after.nextNo})`}; it was going to be ${before.nextNo}`,
      });
      return after;
    });
  }

  private async plan(repos: Repos, s: NumberSeries): Promise<RenumberPlan> {
    const all = renumberByDate(s, await repos.counters.numbered(s.column));
    return {
      total: all.length,
      changes: all.filter((r) => r.no !== r.newNo).map((r) => ({ id: r.id, date: r.date, oldNo: r.no, newNo: r.newNo })),
      nextNo: s.format(all.length + 1, ''),
    };
  }

  private findRenumber(key: string) {
    const s = this.find(key);
    if (!s.renumber) throw conflict('cannot_renumber', `Saved ${s.label} numbers can’t be changed`);
    return s;
  }

  async renumberPlan(key: string): Promise<RenumberPlan> {
    return this.plan(this.data.repos, this.findRenumber(key));
  }

  /** Numbers the saved records 1, 2, 3… by date. `seen` is how many changes the admin was shown; if that is out of date, nothing happens. */
  async renumber(actor: Actor, key: string, seen: number): Promise<RenumberPlan> {
    const s = this.findRenumber(key);
    const at = isoNow(this.clock);
    return this.data.uow.run(async (tx) => {
      // Writing the counter locks it, so no record gets a number until this is done.
      await tx.counters.set(s.counter(''), await tx.counters.current(s.counter('')), at);
      const plan = await this.plan(tx, s);
      if (plan.changes.length !== seen) throw conflict('list_changed', 'Records were added or changed since you opened this. Check the new list and try again.');
      await guardFy(tx, ...plan.changes.map((c) => c.date)); // a closed year's records don't change
      await tx.counters.renumber(s.column, plan.changes.map((c) => ({ id: c.id, no: c.newNo })));
      await tx.counters.set(s.counter(''), plan.total, at);
      // Every old number is kept in the log, so a printed copy can still be matched to its record.
      await this.activity.record(tx, actor, {
        action: 'Edit',
        entityType: 'number_series',
        entityId: s.key,
        details: `Renumbered ${s.label} by date (${plan.changes.length} of ${plan.total} changed): ${plan.changes.map((c) => `${c.oldNo} → ${c.newNo}`).join(', ')}`,
      });
      return plan;
    });
  }
}
