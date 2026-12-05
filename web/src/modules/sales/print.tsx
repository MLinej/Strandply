import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactNode } from 'react';
import { PI_STATUS_LABEL, SO_STATUS_LABEL, type Customer, type PiStatus, type ProformaView, type ReportResult, type SalesInvoiceView, type SalesOrderView, type SoStatus } from '@contracts/sales';
import type { CompanyBlock } from '@contracts/sampletrack';
import { formatAmount, formatDate } from '@/lib/format';
import { dueDate, InvoiceDocument, stateWithCode, TaxSummary, type InvoiceLineRow, type InvoiceParty } from '@/lib/invoice-print';
import { PAGES, printHtml } from '@/lib/print';
import { Box, DocHeader, DocTable, dmy, dmyTime, Grid, KIT_CSS, KV, Pill, Sheet, WriteLines, type Tone } from '@/lib/print-kit';
import { fetchPrint, type DocPath } from './api';
import { inr, qtyFmt, sqmFmt, stamp } from './ui';

// Inline styles only: these render in a bare iframe without the app's CSS.
const INK = '#172033';
const MUTED = '#667085';
const FAINT = '#98A2B3';
const RED = '#D71920';
const LINE = '#E6E8EC';
const SOFT = '#F7F8FA';

type Cell = string | number | null | undefined;
const d = (x: string | null | undefined) => (x ? formatDate(x) : '—');
const v = (x: Cell) => (x === null || x === undefined || x === '' ? '—' : String(x));
const A4 = { page: PAGES.requestSlip, marginMm: 12, css: 'html, body { width: auto; min-height: 0; } table { border-collapse: collapse; }' };

function Letterhead({ company, title, no, sub }: { company: CompanyBlock; title: string; no: string; sub: string }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', borderBottom: `2.5px solid ${RED}`, paddingBottom: '2mm', marginBottom: '3mm' }}>
      <div>
        <div style={{ fontSize: 16, fontWeight: 800, color: RED }}>{company.name}</div>
        <div style={{ fontSize: 9, color: MUTED }}>{[company.city, company.phone, company.gst && `GSTIN ${company.gst}`, company.llpin && `LLPIN ${company.llpin}`].filter(Boolean).join(' · ')}</div>
      </div>
      <div style={{ textAlign: 'right' }}>
        <div style={{ fontSize: 10.5, fontWeight: 700, color: RED, textTransform: 'uppercase', letterSpacing: 0.6 }}>{title}</div>
        <div style={{ fontSize: 13, fontWeight: 800 }}>{no}</div>
        <div style={{ fontSize: 8.5, color: FAINT }}>{sub}</div>
      </div>
    </div>
  );
}

function Fields({ fields, cols = 3 }: { fields: [string, Cell][]; cols?: number }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: `repeat(${cols}, 1fr)`, gap: '2mm 5mm', marginBottom: '3mm' }}>
      {fields.map(([k, x]) => (
        <div key={k}>
          <div style={{ fontSize: 7.5, color: FAINT, textTransform: 'uppercase', letterSpacing: 0.4 }}>{k}</div>
          <div style={{ fontWeight: 600 }}>{v(x)}</div>
        </div>
      ))}
    </div>
  );
}

interface Table {
  head: string[];
  numeric?: number[];
  rows: Cell[][];
  foot?: Cell[];
}
function TableBlock({ t }: { t: Table }) {
  const th = (i: number) => ({ textAlign: (t.numeric?.includes(i) ? 'right' : 'left') as 'right' | 'left', padding: '1.5mm 2mm', fontSize: 8, color: MUTED, textTransform: 'uppercase' as const, letterSpacing: 0.3, background: SOFT, borderBottom: `1px solid ${LINE}` });
  const td = (i: number, strong = false) => ({ textAlign: (t.numeric?.includes(i) ? 'right' : 'left') as 'right' | 'left', padding: '1.5mm 2mm', borderBottom: `1px solid ${LINE}`, fontWeight: strong ? 700 : 400, fontVariantNumeric: 'tabular-nums' });
  return (
    <table style={{ width: '100%', marginBottom: '3mm' }}>
      <thead>
        <tr>
          {t.head.map((h, i) => (
            <th key={i} style={th(i)}>
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {t.rows.map((r, j) => (
          <tr key={j}>
            {r.map((c, i) => (
              <td key={i} style={td(i)}>
                {v(c)}
              </td>
            ))}
          </tr>
        ))}
        {t.foot && (
          <tr>
            {t.foot.map((c, i) => (
              <td key={i} style={td(i, true)}>
                {c ?? ''}
              </td>
            ))}
          </tr>
        )}
      </tbody>
    </table>
  );
}

/** A party block: address, city / pincode, state with its GST code, GSTIN. */
function partyBlock(title: string, name: string, c: Customer | null): InvoiceParty {
  return {
    title,
    name,
    lines: [c?.address, [c?.city, c?.pincode].filter(Boolean).join(', ') || null, stateWithCode(c?.state, c?.gstin), c?.gstin ? `GSTIN ${c.gstin}` : null],
  };
}

const A4_PAGE_H = 297 - 24 - 2;

/** Proforma, sales order or tax invoice on A4, in the tax invoice format (legacy printPiPdf / printSalesOrderPdf / printInvoicePdf). */
export async function printSalesDoc(path: DocPath, id: string) {
  const data = await fetchPrint(path, id);
  const { no, body } = salesDocument(path, data);
  await printHtml({ page: PAGES.requestSlip, marginMm: 12, css: KIT_CSS, title: no.replace(/\//g, '-'), bodyHtml: renderToStaticMarkup(body) });
}

/** The printed document for a proforma, order or invoice payload. */
export function salesDocument(path: DocPath, data: Awaited<ReturnType<typeof fetchPrint>>): { no: string; body: ReactNode } {
  if (path !== 'invoices') {
    const no = path === 'orders' ? (data.doc as SalesOrderView).soNo : (data.doc as ProformaView).piNo;
    return { no, body: <OrderDocument kind={path === 'orders' ? 'order' : 'proforma'} data={data} /> };
  }
  const { company, billParty, shipParty, dispatch } = data;
  const doc = data.doc;
  const lines: InvoiceLineRow[] = doc.lines.map((l) => ({
    name: l.itemName,
    sub: [l.pcs ? `${qtyFmt(l.pcs)} pcs` : null, l.brand].filter(Boolean).join(' · ') || null,
    hsn: l.hsn,
    qty: l.qtySqm,
    uom: 'SQM',
    ratePaise: l.ratePaise,
    taxablePaise: l.amountPaise,
  }));
  const place = stateWithCode(billParty?.state ?? doc.state, billParty?.gstin);
  const supply = doc.taxType === 'IGST' ? 'Inter-state (IGST)' : 'Intra-state (CGST + SGST)';
  const t = doc.totals;
  const common = {
    company,
    lines,
    freightPaise: doc.freightPaise,
    taxType: doc.taxType,
    gstPct: doc.gstPct,
    totals: { taxablePaise: t.taxablePaise, cgst: t.cgst, sgst: t.sgst, igst: t.igst, total: t.total },
    parties: [partyBlock('Bill to', doc.billTo, billParty), partyBlock('Ship to', doc.shipTo, shipParty)],
    pageHeightMm: A4_PAGE_H,
    extra: doc.remarks ? (
      <div style={{ marginBottom: '3mm' }}>
        <span style={{ fontSize: 8.5, fontWeight: 700, letterSpacing: 0.8, color: MUTED, marginRight: '3mm' }}>REMARKS</span>
        {doc.remarks}
      </div>
    ) : undefined,
  };
  const i = doc as SalesInvoiceView;
  return {
    no: i.invNo,
    body: (
      <InvoiceDocument
        {...common}
        title="Tax invoice"
        copyLabel="Original for recipient"
        docNo={i.invNo}
        dateText={d(i.date)}
        banner={i.irn ? `IRN ${i.irn}` : undefined}
        detailsTitle="Invoice details"
        left={[
          ['Invoice no.', i.invNo, true],
          ['Date', d(i.date)],
          ['Place of supply', place],
          ['Supply', supply],
          ['Reverse charge', 'No'],
          ['Due date', d(dueDate(i.date, billParty?.paymentTerms ?? (billParty?.creditDays ? `${billParty.creditDays} days` : null)))],
        ]}
        right={[
          ['Order ref.', i.soNo],
          // The town from the address line ("…, Morbi, Gujarat 363642" → Morbi).
          ['Dispatch from', company.city ? (company.city.split(',').map((x) => x.trim()).at(-2) ?? company.city) : null],
          ['E-way bill', i.ewayBill],
          ['Vehicle', dispatch?.vehicleNo],
          ['Transporter', dispatch?.transporter],
          ['LR no.', dispatch?.lrNo],
        ]}
        footer="Computer-generated invoice · Page 1 of 1"
      />
    ),
  };
}

const PI_TONE: Record<PiStatus, Tone> = { draft: 'neutral', sent: 'purple', confirmed: 'green', cancelled: 'red' };
const SO_TONE: Record<SoStatus, Tone> = { draft: 'neutral', confirmed: 'purple', planned: 'amber', ready: 'amber', partial: 'amber', completed: 'green', cancelled: 'red' };
const money = (paise: number) => formatAmount(paise / 100);
const sqm = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 4 }).format;

/** One digital signature: "Digitally signed", the name and time above the line, the role under it. */
function DigitalSign({ role, name, at, dateOnly }: { role: string; name: string | null | undefined; at: string | null | undefined; dateOnly?: boolean }) {
  return (
    <div style={{ flex: 1, textAlign: 'center' }}>
      <div style={{ minHeight: '13mm', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', alignItems: 'center', gap: '0.8mm' }}>
        {name && <Pill tone="green">Digitally signed</Pill>}
        {name && <div style={{ fontWeight: 700, fontSize: 11 }}>{name}</div>}
        {name && at && <div style={{ fontSize: 9, color: MUTED }}>{dateOnly ? dmy(at) : dmyTime(at)}</div>}
      </div>
      <div style={{ borderTop: `1px solid ${LINE}`, marginTop: '1.5mm', paddingTop: '1.5mm', color: MUTED }}>{role}</div>
    </div>
  );
}

/**
 * Proforma invoice or sales order on A4: details, bill-to / ship-to, items with pcs, weight, sq m, rate and
 * taxable value, the tax summary and remarks. The proforma closes with bank details and the authorised
 * signatory; the order with the salesman / generated by / approved by digital signatures.
 */
export function OrderDocument({ kind, data }: { kind: 'proforma' | 'order'; data: Awaited<ReturnType<typeof fetchPrint>> }) {
  const { company: c, billParty, shipParty, stateCodes, generatedAt } = data;
  const doc = data.doc as ProformaView | SalesOrderView;
  const o = kind === 'order' ? (doc as SalesOrderView) : null;
  const p = kind === 'proforma' ? (doc as ProformaView) : null;
  const billState = billParty?.state ?? doc.state;
  const place = billState ? `${stateCodes.bill ? `${stateCodes.bill} – ` : ''}${billState}` : null;
  const supply = doc.taxType === 'IGST' ? 'Inter-state (IGST)' : 'Intra-state (CGST + SGST)';
  const party = (title: string, name: string, x: Customer | null, code: string | null) => ({
    title,
    name,
    lines: [x?.address, [x?.city, x?.pincode].filter(Boolean).join(' ') || null, [x?.state ? `${x.state}${code ? ` (${code})` : ''}` : null, x?.gstin ? `GSTIN ${x.gstin}` : null].filter(Boolean).join(' · ') || null],
  });
  const parties = [party('Bill to', doc.billTo, billParty, stateCodes.bill), party('Ship to', doc.shipTo, shipParty, stateCodes.ship)];
  const weight = (l: { pcs: number; weightKg: number }) => l.pcs * l.weightKg;
  const rows: ReactNode[][] = doc.lines.map((l, i) => [i + 1, <strong key="n">{l.itemName}</strong>, l.hsn ?? '', qtyFmt(l.pcs), weight(l) ? qtyFmt(Math.round(weight(l) * 100) / 100) : '—', sqm(l.qtySqm), money(l.ratePaise), money(l.amountPaise)]);
  if (doc.freightPaise) rows.push([doc.lines.length + 1, <strong key="f">Freight charges</strong>, '996511', '', '', '', '', money(doc.freightPaise)]);
  const totalWeight = doc.lines.reduce((s, l) => s + weight(l), 0);
  const t = doc.totals;
  const bank = [c.bankName, c.bankAccountNo && `A/c ${c.bankAccountNo}`, c.bankIfsc && `IFSC ${c.bankIfsc}`].filter(Boolean).join(' · ') || '—';
  const status = o ? <Pill tone={SO_TONE[o.status]}>{SO_STATUS_LABEL[o.status]}</Pill> : <Pill tone={PI_TONE[p!.status]}>{PI_STATUS_LABEL[p!.status]}</Pill>;
  const docNo = o ? o.soNo : p!.piNo;
  const left: [string, ReactNode, boolean?][] = o
    ? [['SO no.', o.soNo, true], ['Date', dmy(o.date)], ['Customer PO', o.poNo ? `${o.poNo}${o.poDate ? ` · ${dmy(o.poDate)}` : ''}` : null], ['Place of supply', place], ['Supply', supply]]
    : [['PI no.', p!.piNo, true], ['Date', dmy(p!.date)], ['Valid until', p!.validUntil ? dmy(p!.validUntil) : null], ['Party’s PO ref.', p!.poRef], ['Place of supply', place], ['Supply', supply]];
  const right: [string, ReactNode, boolean?][] = [
    ['Sales person', doc.salesPerson],
    ['Payment terms', doc.paymentTerms],
    ['Delivery terms', doc.deliveryTerms, true],
    ...(o ? ([['Expected dispatch', o.edd ? dmy(o.edd) : null], ['Transporter', data.dispatch?.transporter ?? o.dispatch?.transporter]] as [string, ReactNode][]) : []),
  ];
  const bankLine = (
    <div>
      <span style={{ fontSize: 8.5, fontWeight: 700, letterSpacing: 0.8, color: MUTED, marginRight: o ? '3mm' : 0, display: o ? 'inline' : 'block' }}>BANK DETAILS</span>
      <span style={{ color: MUTED }}>{bank}</span>
    </div>
  );
  const bottom = o ? (
    <div style={{ breakInside: 'avoid' }}>
      {bankLine}
      <div style={{ display: 'flex', gap: '8mm', borderTop: `1px solid ${LINE}`, marginTop: '3mm', paddingTop: '1mm' }}>
        <DigitalSign role="Salesman" name={o.salesPerson} at={o.date} dateOnly />
        <DigitalSign role="Generated by" name={o.createdByName} at={o.createdAt} />
        <DigitalSign role="Approved by" name={data.approvedBy?.name} at={data.approvedBy?.at} />
      </div>
    </div>
  ) : (
    <div style={{ borderTop: `1px solid ${LINE}`, paddingTop: '4mm', marginTop: '8mm', breakInside: 'avoid' }}>
      <div style={{ textAlign: 'right', fontWeight: 700, marginBottom: '11mm' }}>For {c.name}</div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end' }}>
        {bankLine}
        <div style={{ borderTop: `1px solid ${LINE}`, paddingTop: '1.5mm', color: MUTED, minWidth: '45mm', textAlign: 'right' }}>Authorised signatory</div>
      </div>
    </div>
  );
  const what = o ? 'sales order' : 'proforma invoice';
  return (
    <Sheet minHeightMm={A4_PAGE_H} bottom={bottom} footer={`Computer-generated ${what}${o ? ' · Digitally signed, no physical signature required' : ''} · Generated ${dmyTime(generatedAt)} · Page 1 of 1`}>
      <DocHeader
        company={c}
        letterhead
        title={o ? 'Sales order' : 'Proforma invoice'}
        right={
          <>
            <div style={{ fontSize: 13, fontWeight: 800, marginTop: 4 }}>{docNo}</div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '2.5mm', marginTop: 2 }}>
              <span style={{ fontSize: 9.5, color: MUTED }}>{dmy(doc.date)}</span>
              {status}
            </div>
          </>
        }
      />
      <Box title={o ? 'Order details' : 'Proforma details'} style={{ marginBottom: '4mm' }}>
        <Grid cols="1fr 1fr" gap="10mm" style={{ marginBottom: 0, alignItems: 'start' }}>
          <KV rows={left} />
          <KV rows={right} labelWidth="32mm" />
        </Grid>
      </Box>
      <Grid cols="1fr 1fr">
        {parties.map((x) => (
          <Box key={x.title} title={x.title}>
            <div style={{ fontWeight: 700, fontSize: 11.5 }}>{x.name}</div>
            {x.lines.filter(Boolean).map((l, i) => (
              <div key={i}>{l}</div>
            ))}
          </Box>
        ))}
      </Grid>
      <DocTable
        cols={[
          { header: '#', width: '7mm' },
          { header: 'Item' },
          { header: 'HSN/SAC', width: '17mm' },
          { header: 'Pcs', align: 'right', width: '12mm' },
          { header: 'Weight (kg)', align: 'right', width: '21mm' },
          { header: 'Qty (sqm)', align: 'right', width: '20mm' },
          { header: 'Rate (Rs./sqm)', align: 'right', width: '24mm' },
          { header: 'Taxable (Rs.)', align: 'right', width: '26mm' },
        ]}
        rows={rows}
        foot={['', 'Total', '', qtyFmt(doc.lines.reduce((s, l) => s + l.pcs, 0)), totalWeight ? qtyFmt(Math.round(totalWeight * 100) / 100) : '—', sqm(doc.lines.reduce((s, l) => s + l.qtySqm, 0)), '', money(t.taxablePaise)]}
      />
      <TaxSummary totals={{ taxablePaise: t.taxablePaise, cgst: t.cgst, sgst: t.sgst, igst: t.igst, total: t.total }} gstPct={doc.gstPct} />
      <Box title="Remarks">{doc.remarks ? <div style={{ minHeight: '10mm' }}>{doc.remarks}</div> : <WriteLines count={2} />}</Box>
    </Sheet>
  );
}

/** Any report as an A4 table (legacy printPendingOrderPdf, generalised). */
export async function printReport(r: ReportResult, company: CompanyBlock | null, scope: string) {
  const t = r.table;
  const money = new Set(t?.columns.filter((c) => c.kind === 'money').map((c) => c.key));
  const cell = (key: string, x: unknown, kind?: string): Cell => {
    if (x === null || x === undefined) return '';
    if (typeof x === 'number' && money.has(key)) return inr(x);
    if (kind === 'sqm' && typeof x === 'number') return sqmFmt(x);
    if (kind === 'date' && typeof x === 'string') return d(x);
    if (kind === 'pct' && typeof x === 'number') return `${x}%`;
    return typeof x === 'number' ? qtyFmt(x) : String(x);
  };
  const numeric = t ? t.columns.map((c, i) => (c.kind && c.kind !== 'text' && c.kind !== 'date' ? i : -1)).filter((i) => i >= 0) : [];
  await printHtml({
    ...A4,
    title: r.label,
    bodyHtml: renderToStaticMarkup(
      <div style={{ fontFamily: 'Inter, Arial, sans-serif', fontSize: 9, color: INK }}>
        <Letterhead company={company ?? { name: 'Strandply', city: '', phone: null, llpin: null, gst: null }} title="Sales report" no={r.label} sub={scope} />
        {r.kpis && <Fields fields={r.kpis.map((k) => [k.label, k.value])} />}
        {t && (
          <TableBlock
            t={{
              head: t.columns.map((c) => c.label),
              numeric,
              rows: t.rows.map((row) => t.columns.map((c) => cell(c.key, row[c.key], c.kind))),
              foot: t.totals ? t.columns.map((c) => cell(c.key, t.totals![c.key], c.kind)) : undefined,
            }}
          />
        )}
        {r.pivot && (
          <>
            <div style={{ fontWeight: 700, margin: '3mm 0 1mm', textTransform: 'uppercase', fontSize: 8.5, color: MUTED }}>Product-wise balance</div>
            <TableBlock t={{ head: ['Product', 'Balance pcs'], numeric: [1], rows: r.pivot.products.map((p) => [p.itemName, p.pcs]), foot: ['Grand total', r.pivot.pcs] }} />
          </>
        )}
        <div style={{ marginTop: '4mm', textAlign: 'center', color: FAINT, fontSize: 7.5 }}>Printed {stamp(new Date().toISOString())}</div>
      </div>,
    ),
  });
}
