import type { calcEntry, TaxType } from '@contracts/purchase';
import { inr } from '../ui';

/** Invoice-wise total (no weighbridge reconciliation): items, GST, other charges, what is owed. */
export function InvoiceTotals({ calc, otherPaise, gstPct, taxType }: { calc: ReturnType<typeof calcEntry>; otherPaise: number; gstPct: number; taxType: TaxType }) {
  const t = calc.invoice;
  const rows: [string, number][] = [['Items (basic)', t.basic]];
  if (taxType === 'IGST') rows.push([`IGST @ ${gstPct}%`, t.igst]);
  else if (t.cgst) rows.push([`CGST @ ${gstPct / 2}%`, t.cgst], [`SGST @ ${gstPct / 2}%`, t.sgst]);
  if (otherPaise) rows.push(['Other charges', otherPaise]);
  return (
    <div className="ml-auto flex w-full max-w-[340px] flex-col gap-1 rounded border border-border bg-page p-3 text-sm" aria-label="Invoice total">
      {rows.map(([k, v]) => (
        <div key={k} className="flex justify-between">
          <span className="text-muted">{k}</span>
          <span className="tabular-nums">{inr(v)}</span>
        </div>
      ))}
      <div className="mt-1 flex justify-between border-t border-border pt-1.5 text-base font-semibold">
        <span>Payable</span>
        <span className="tabular-nums">{inr(calc.payable)}</span>
      </div>
    </div>
  );
}
