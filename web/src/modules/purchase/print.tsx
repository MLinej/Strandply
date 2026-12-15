import { renderToStaticMarkup } from 'react-dom/server';
import type { CSSProperties, ReactNode } from 'react';
import { amountFor, MATERIAL_BY_ID, rateUnitOf, taxOn, type MaterialDef, type NoteCalc, type TaxSplit } from '@contracts/purchase';
import { formatAmount, formatDate, formatDateTime } from '@/lib/format';
import { InvoiceDocument } from '@/lib/invoice-print';
import { PAGES, printHtml } from '@/lib/print';
import { amountInWords, Box, DocHeader, DocTable, dmy, dmyTime, Grid, KIT_CSS, KV, Pill, Sheet, Signatures, type Col } from '@/lib/print-kit';
import { fetchEntryPrint, fetchPoPrint, type EntryPrintPayload, type PoPrintPayload } from './api';
import { qtyFmt } from './ui';

// Inline styles only: these render in a bare iframe without the app's CSS.
const MUTED = '#667085';
const d = (iso: string | null) => (iso ? formatDate(iso) : '—');
/** Printable height of the A5 landscape inward summary (paper − margins − a little slack). */
const SLIP_MARGIN = 8;
const SLIP_PAGE_H = 148 - SLIP_MARGIN * 2 - 2;

const TAX_LABEL = { 'SG+CG': 'CGST + SGST', IGST: 'IGST', URD: 'URD (unregistered)' } as const;
/** Short name of the material on the inward summary: Nilgiri is "Wood". */
const inwardName = (m: MaterialDef) => (m.id === 'nilgiri' ? 'Wood' : m.label);

/**
 * Inward summary on A5 landscape (legacy renderSlip): inward details, vendor and material, the invoice / Strandply
 * (SPL) quantity table with the difference, amount to be paid in figures and words, and the sign-off row.
 */
export function SlipDocument({ data }: { data: EntryPrintPayload }) {
  const e = data.entry;
  const m = MATERIAL_BY_ID[e.material];
  const c = e.calc;
  const igst = e.taxType === 'IGST';
  const half = e.taxType === 'SG+CG' && e.gstPct ? `${e.gstPct / 2}%` : '';
  const itemized = !!m.itemized || e.lines.length > 0;
  const money = (paise: number) => formatAmount(paise / 100);
  const rateUnit = rateUnitOf(m).toLowerCase();
  const tax = (t: TaxSplit, sign = ''): ReactNode[] => [`${sign}${money(t.basic)}`, igst ? '—' : `${sign}${money(t.cgst)}`, igst ? '—' : `${sign}${money(t.sgst)}`, igst ? `${sign}${money(t.igst)}` : '—', `${sign}${money(t.total)}`];
  const label = (text: string) => <strong key="d">{text}</strong>;
  const faint = (text: string) => <span key="d" style={{ color: MUTED }}>{text}</span>;
  const itemNames = e.lines.map((l) => l.itemName);
  const itemCell = (text: string | null) => (itemized ? [<span key="i" style={{ color: MUTED }}>{text ?? '—'}</span>] : []);
  const rows: ReactNode[][] = [];
  // Invoice-wise entries with several items list each; one item rides on the A / B rows.
  if (e.lines.length > 1 || (e.lines.length && !e.raiseNotes))
    e.lines.forEach((l, i) => rows.push([i + 1, label('Invoice item'), ...itemCell(l.itemName), qtyFmt(l.invQty), money(l.ratePaise), ...tax(taxOn(amountFor(e.material, l.invQty, l.ratePaise), e.taxType, e.gstPct))]));
  const abItem = itemNames.length === 1 ? itemNames[0]! : itemNames.length ? `${itemNames.length} items` : null;
  if (e.raiseNotes) {
    rows.push(['A', label(`Invoice ${m.unit === 'Kg' ? 'weight' : 'quantity'}`), ...itemCell(abItem), qtyFmt(e.invQty), money(e.ratePaise), ...tax(c.invoice)]);
    rows.push(['B', label(`Strandply (SPL) ${m.unit === 'Kg' ? 'weight' : 'quantity'}`), ...itemCell(abItem), qtyFmt(e.splQty), money(e.ratePaise), ...tax(c.spl)]);
    const diff = (k: keyof TaxSplit) => money(c.spl[k] - c.invoice[k]);
    rows.push(['', faint('Difference (B − A)'), ...(itemized ? [''] : []), qtyFmt(c.diffQty), '', diff('basic'), igst || !half ? '' : diff('cgst'), igst || !half ? '' : diff('sgst'), igst ? diff('igst') : '', diff('total')]);
    if (c.rateNote) {
      const n: NoteCalc = c.rateNote;
      rows.push(['D', faint(`Rate ${n.type === 'dn' ? 'debit' : 'credit'} note · ${money(Math.abs(e.rateDiffPaise))} / ${rateUnit}`), ...(itemized ? [''] : []), qtyFmt(n.qty), money(Math.abs(e.rateDiffPaise)), ...tax(n, n.type === 'dn' ? '−' : '+')]);
    }
  } else if (!e.lines.length) {
    rows.push(['A', label('Invoice'), ...itemCell(e.itemName), qtyFmt(e.invQty), money(e.ratePaise), ...tax(c.invoice)]);
  }
  if (e.otherChargesPaise > 0) rows.push(['', faint('Other charges (freight etc.)'), ...(itemized ? [''] : []), '', '', '', '', '', '', `+${money(e.otherChargesPaise)}`]);
  const cols: Col[] = [
    { header: '#', width: '5mm' },
    { header: 'Description' },
    ...(itemized ? [{ header: 'Item' }] : []),
    { header: `Qty (${m.unit})`, align: 'right' },
    { header: `Rate (Rs./${rateUnit})`, align: 'right' },
    { header: 'Basic (Rs.)', align: 'right' },
    { header: `CGST ${half}`.trim(), align: 'right' },
    { header: `SGST ${half}`.trim(), align: 'right' },
    { header: igst && e.gstPct ? `IGST ${e.gstPct}%` : 'IGST', align: 'right' },
    { header: 'Total (Rs.)', align: 'right' },
  ];
  const foot: ReactNode[] = ['', 'Amount to be paid', ...cols.slice(2, -1).map(() => ''), <span key="p" style={{ fontSize: 12.5 }}>{money(c.payable)}</span>];
  const approved = e.status === 'approved';
  const status = approved ? <Pill tone="green">Approved</Pill> : e.status === 'draft' ? <Pill>Draft</Pill> : <Pill tone="amber">Pending approval</Pill>;
  const name = inwardName(m);
  const footer = `${data.company.name} — ${name} inward · ${approved ? `Approved by ${e.approvedByName ?? '—'} on ${dmyTime(e.approvedAt)}` : 'Not approved yet'} · Generated ${dmyTime(data.generatedAt)} · Page 1 of 1`;
  return (
    <Sheet
      minHeightMm={SLIP_PAGE_H}
      fontSize={9.5}
      bottom={
        <Signatures
          short
          marginTopMm={6}
          signers={[
            { role: 'Unloading supervisor' },
            { role: 'Checked by' },
            approved ? { role: 'Approved by', name: e.approvedByName, at: e.approvedAt } : { role: 'Approved by', note: <div style={{ color: '#C2410C', fontWeight: 700, fontSize: 8.5 }}>{e.status === 'draft' ? 'Draft' : 'Pending approval'}</div> },
          ]}
        />
      }
      footer={footer}
    >
      <DocHeader
        company={data.company}
        letterhead
        tagline="Weighbridge"
        title={`${name} inward summary`}
        right={
          <>
            <div style={{ fontSize: 9, color: MUTED, marginTop: 2 }}>
              MRN {e.mrnNo ?? '—'} · GRN {e.grnNo ?? '—'}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '2.5mm', marginTop: 3 }}>
              <strong style={{ fontSize: 12 }}>Lot {e.lotNo}</strong>
              {status}
            </div>
          </>
        }
      />
      <Grid cols="1fr 1.75fr" gap="3mm" style={{ marginBottom: '3mm' }}>
        <Box title="Inward details" style={{ padding: '2.5mm 3.5mm' }}>
          <KV
            dense
            labelWidth="22mm"
            rows={[
              ['Lot no.', e.lotNo, true],
              ['Inward date', dmy(e.date)],
              ['MRN / GRN', `${e.mrnNo ?? '—'} / ${e.grnNo ?? '—'}`, true],
              ['RST no.', e.rstNo],
              ['PO', e.poNo],
              ['Invoice', [e.invoiceNo, e.invoiceDate ? dmy(e.invoiceDate) : null].filter(Boolean).join(' · ')],
            ]}
          />
        </Box>
        <Box title={itemized ? 'Vendor & item' : 'Vendor & material'} style={{ padding: '2.5mm 3.5mm' }}>
          <Grid cols="1.25fr 1fr" gap="5mm" style={{ marginBottom: 0, alignItems: 'start' }}>
            <KV dense labelWidth="22mm" rows={[['Vendor', e.vendorName, true], ['Code / GSTIN', [e.vendorCode, e.gstin].filter(Boolean).join(' · ') || null], ['Mobile', e.mobile], ['Tax', TAX_LABEL[e.taxType]]]} />
            <KV
              dense
              labelWidth="16mm"
              rows={[
                ...(itemized ? ([['Item', itemNames.join(', ') || e.itemName]] as [string, ReactNode][]) : []),
                ...(itemized ? ([] as [string, ReactNode, boolean?][]) : ([['Vehicle', e.vehicleNo, true]] as [string, ReactNode, boolean?][])),
                ['Material', [m.label, itemized ? null : e.itemName, e.species ?? e.veneerType].filter(Boolean).join(' — ')],
                ...(itemized ? ([['Vehicle', e.vehicleNo, true]] as [string, ReactNode, boolean?][]) : []),
                ['Rate', `Rs. ${money(e.ratePaise)} / ${rateUnit}`, true],
              ]}
            />
          </Grid>
        </Box>
      </Grid>
      <DocTable compact cols={cols} rows={rows} foot={foot} />
      <div style={{ marginTop: '-1.5mm' }}>
        <span style={{ fontSize: 8, fontWeight: 700, letterSpacing: 0.8, color: MUTED, marginRight: '3mm' }}>AMOUNT IN WORDS</span>
        <strong>{amountInWords(c.payable)}</strong>
      </div>
    </Sheet>
  );
}

/** A4 landscape Nilgiri lot label (legacy renderNilgiriLabel / downloadLabelPDF). */
export function LabelDocument({ data }: { data: EntryPrintPayload }) {
  const e = data.entry;
  const box: CSSProperties = { border: '1px solid #000', padding: '2.5mm 3mm' };
  const label: CSSProperties = { ...box, fontSize: 9, fontWeight: 700, color: '#555', width: '20%' };
  const value: CSSProperties = { ...box, fontSize: 16, fontWeight: 900 };
  return (
    <div style={{ fontFamily: 'Arial, sans-serif', color: '#000', border: '2px solid #000', padding: '8mm 10mm', height: '186mm', boxSizing: 'border-box' }}>
      <div style={{ textAlign: 'center', borderBottom: '2px solid #000', paddingBottom: '3mm', marginBottom: '4mm' }}>
        <div style={{ fontSize: 30, fontWeight: 900, letterSpacing: 3 }}>{data.company.name.toUpperCase()}</div>
        <div style={{ fontSize: 12, letterSpacing: 4 }}>RAW MATERIAL INWARD LABEL</div>
      </div>
      <div style={{ textAlign: 'center', border: '2px solid #000', padding: '3mm', marginBottom: '4mm' }}>
        <div style={{ fontSize: 10, letterSpacing: 5, fontWeight: 700, color: '#555' }}>LOT NUMBER</div>
        <div style={{ fontSize: 64, fontWeight: 900, letterSpacing: 6, lineHeight: 1.05 }}>{e.lotNo}</div>
      </div>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <tbody>
          <tr>
            <td style={label}>RST No.</td>
            <td style={value}>{e.rstNo ?? '—'}</td>
            <td style={label}>Vehicle No.</td>
            <td style={value}>{e.vehicleNo ?? '—'}</td>
          </tr>
          <tr>
            <td style={label}>Inward date</td>
            <td style={value}>{d(e.date)}</td>
            <td style={label}>Invoice No.</td>
            <td style={{ ...value, fontSize: 14 }}>{e.invoiceNo}</td>
          </tr>
          <tr>
            <td style={label}>SPL weight</td>
            <td style={{ ...value, fontSize: 22 }}>{qtyFmt(e.splQty)} Kg</td>
            <td style={label}>Invoice weight</td>
            <td style={value}>{qtyFmt(e.invQty)} Kg</td>
          </tr>
          <tr>
            <td style={label}>Vendor</td>
            <td style={{ ...value, fontSize: 14 }} colSpan={3}>
              {e.vendorName}
            </td>
          </tr>
          <tr>
            <td style={label}>Item</td>
            <td style={{ ...value, fontSize: 26, lineHeight: 1.15 }} colSpan={3}>
              {(e.lines.length ? [...new Set(e.lines.map((l) => l.itemName))].join(', ') : (e.itemName ?? e.species)) || 'Wood'}
            </td>
          </tr>
          <tr>
            <td style={label}>MRN No.</td>
            <td style={value}>{e.mrnNo ?? '—'}</td>
            <td style={label}>Material</td>
            <td style={{ ...value, fontSize: 20 }}>Wood</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

/** A4 purchase order in the tax invoice format, with Generated / Reviewed / Approved signatures. */
export function PoDocument({ data }: { data: PoPrintPayload }) {
  const p = data.po;
  const c = data.company;
  const m = MATERIAL_BY_ID[p.material];
  const tons = m.rateBasis === 'ton';
  const status = p.status === 'approved' ? 'Approved' : p.status === 'reviewed' ? 'Reviewed, awaiting approval' : 'Awaiting review';
  const v = data.vendor;
  return (
    <InvoiceDocument
      company={c}
      title="Purchase order"
      copyLabel={status}
      docNo={p.poNo}
      dateText={d(p.date)}
      detailsTitle="Order details"
      left={[
        ['PO no.', p.poNo, true],
        ['PO date', d(p.date)],
        ['Material', m.label],
        ['Quotation ref.', p.quotationRef],
        ['Supply', p.taxType === 'IGST' ? 'Inter-state (IGST)' : p.taxType === 'URD' ? 'Unregistered vendor' : 'Intra-state (CGST + SGST)'],
      ]}
      right={[
        ['Expected delivery', p.deliveryDate ? d(p.deliveryDate) : null],
        ['Payment terms', p.paymentTerms ?? v?.paymentTerms ?? null],
        ['Delivery terms', p.deliveryTerms],
        ['Received so far', `${qtyFmt(p.receivedQty)} ${m.unit} of ${qtyFmt(p.qty)}`],
      ]}
      parties={[
        { title: 'Vendor', name: p.vendorName, lines: [v?.address, v?.gstin ? `GSTIN ${v.gstin}` : null, [v?.phone, v?.email].filter(Boolean).join(' · ') || null] },
        { title: 'Deliver to', name: c.name, lines: [c.city, c.gst ? `GSTIN ${c.gst}` : null, c.phone ? `Ph ${c.phone}` : null] },
      ]}
      lines={p.lines.map((l) => ({
        name: l.itemName,
        sub: null,
        hsn: l.hsn,
        qty: tons ? l.qty / 1000 : l.qty,
        uom: tons ? 'MT' : m.unit.toUpperCase(),
        ratePaise: l.ratePaise,
        taxablePaise: l.amountPaise,
      }))}
      freightPaise={p.freightPaise}
      taxType={p.taxType}
      gstPct={p.gstPct}
      totals={{ taxablePaise: p.totals.taxablePaise, cgst: p.totals.cgst, sgst: p.totals.sgst, igst: p.totals.igst, total: p.totals.total }}
      showBank={false}
      extra={
        <>
          {p.remarks && (
            <div style={{ marginBottom: '3mm' }}>
              <span style={{ fontSize: 8.5, fontWeight: 700, letterSpacing: 0.8, color: MUTED, marginRight: '3mm' }}>REMARKS</span>
              {p.remarks}
            </div>
          )}
          {data.tnc.length > 0 && (
            <div style={{ marginBottom: '3mm', breakInside: 'avoid' }}>
              <div style={{ fontSize: 8.5, fontWeight: 700, letterSpacing: 0.8, color: MUTED, marginBottom: '1.5mm' }}>TERMS AND CONDITIONS</div>
              <ol style={{ margin: 0, paddingLeft: '5mm' }}>
                {data.tnc.map((x) => (
                  <li key={x.id} style={{ marginBottom: '1mm' }}>
                    <strong>{x.title}:</strong> {x.body}
                  </li>
                ))}
              </ol>
            </div>
          )}
        </>
      }
      signers={[
        { role: 'Generated by', name: p.createdByName, at: p.createdAt },
        { role: 'Reviewed by', name: p.reviewedByName, at: p.reviewedAt },
        { role: 'Approved by', name: p.approvedByName, at: p.approvedAt },
      ]}
      footer={`For ${c.name} · Computer-generated purchase order · Generated ${formatDateTime(data.generatedAt)} · Page 1 of 1`}
      pageHeightMm={297 - 28 - 2}
    />
  );
}

const A4_LANDSCAPE = { size: 'A4', orientation: 'landscape', widthMm: 297, heightMm: 210 } as const;

export async function printEntry(id: string, kind: 'slip' | 'label') {
  const data = await fetchEntryPrint(id, kind);
  if (kind === 'slip') {
    // The title is the saved PDF's file name: Lot no – Party name – Inward date.
    const [y, mo, dd] = data.entry.date.split('-');
    const fileName = `${data.entry.lotNo} – ${data.entry.vendorName.replace(/[\\/:*?"<>|]/g, ' ').trim()} – ${dd}-${mo}-${y}`;
    await printHtml({ title: fileName, page: PAGES.courierLabel, marginMm: SLIP_MARGIN, css: KIT_CSS, bodyHtml: renderToStaticMarkup(<SlipDocument data={data} />) });
  } else {
    await printHtml({ title: `Label ${data.entry.lotNo}`, page: A4_LANDSCAPE, marginMm: 6, css: 'html, body { width: auto; min-height: 0; }', bodyHtml: renderToStaticMarkup(<LabelDocument data={data} />) });
  }
}

export async function printPo(id: string) {
  const data = await fetchPoPrint(id);
  await printHtml({ title: `PO ${data.po.poNo.replace(/\//g, '-')}`, page: PAGES.requestSlip, marginMm: 14, css: KIT_CSS, bodyHtml: renderToStaticMarkup(<PoDocument data={data} />) });
}
