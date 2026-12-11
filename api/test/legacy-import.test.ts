import { describe, expect, it } from 'vitest';
import { importLegacy, LegacySource } from '../src/legacy-import';
import { cleanUsername } from '../src/legacy-import/users';
import { legacyDate, legacyTime, mobile10 } from '../src/legacy-import/util';
import { memoryDataLayerFrom } from '../src/repos/memory';
import { buildSeed } from '../src/seed';

// A tiny made-up export in the old site's shape (not client data).
const LEGACY_SQL = `
CREATE TABLE users (id TEXT, name TEXT, username TEXT, password TEXT, role TEXT, dept TEXT, created_at TEXT);
INSERT INTO users VALUES ('u1','Admin','admin','x','admin','',''), ('u2','Mahesh Kumar','mahesh','pw-mahesh','production','Prod','2026-06-01 10:00:00');
CREATE TABLE dispatch_users (id TEXT, name TEXT, username TEXT, password TEXT, role TEXT, email TEXT, phone TEXT, status TEXT, created_at TEXT);
INSERT INTO dispatch_users VALUES ('d1','Ashok Jain','ashok jain','pw-ashok','marketing','','9876543210','Active','');
CREATE TABLE couriers (id TEXT, name TEXT, type TEXT, contact TEXT, mobile TEXT, email TEXT, coverage TEXT, track_url TEXT, rating INTEGER, status TEXT, remarks TEXT, created_at TEXT, created_by TEXT);
INSERT INTO couriers VALUES ('C1','Blue Dart','Courier','','1860-233-1234','','','',5,'Active','','','');
CREATE TABLE parties (id TEXT, name TEXT, contact TEXT, mobile TEXT, email TEXT, gst TEXT, address TEXT, city TEXT, state TEXT, pin TEXT, industry TEXT, type TEXT, mkt TEXT, remarks TEXT, created_at TEXT, created_by TEXT);
INSERT INTO parties VALUES ('P1','Gujarat Furniture Works','','+91 98765 43210','','24AAACG1234F1Z5','','Rajkot','gujarat','360001','Furniture','Existing Customer','Ashok Jain','','2026-05-01 09:00:00','');
CREATE TABLE requests (id TEXT, date TEXT, party TEXT, products TEXT, purpose TEXT, priority TEXT, req_date TEXT, requested_by TEXT, remarks TEXT, status TEXT, created_at TEXT, updated_at TEXT, created_by TEXT);
INSERT INTO requests VALUES
  ('REQ-0007','2026-10-18','Gujarat Furniture Works','[{"name":"OSB 18mm","board":"OSB","thickness":"18","size":"8x4 ft","qty":"5 sheets"}]','Trial','High','2026-10-20','Ashok Jain','','Delivered','18/10/2026, 09:38:12 am','',''),
  ('REQ-0009','2026-10-19','New Party Ltd','[]','','Normal','','Somebody Else','','Pending','19/10/2026, 10:00:00 am','','');
CREATE TABLE dispatches (id TEXT, date TEXT, party TEXT, city TEXT, mode TEXT, courier TEXT, tracking TEXT, vehicle TEXT, driver TEXT, exp_date TEXT, freight REAL, weight REAL, dims TEXT, product TEXT, status TEXT, remarks TEXT, req_link TEXT, history TEXT, created_at TEXT, updated_at TEXT, created_by TEXT);
INSERT INTO dispatches VALUES ('DSP-0012','2026-10-21','Gujarat Furniture Works','Rajkot','Courier','Blue Dart','BD1','','','2026-10-24',1200,8,'','OSB 18mm x5','Delivered','','REQ-0007','[{"s":"Packed","t":"2026-10-21 09:00"},{"s":"Delivered","t":"2026-10-23 17:00"}]','2026-10-21 03:00:00','','');
CREATE TABLE purchase_state (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT);
INSERT INTO purchase_state VALUES
  ('pos','[{"no":"PO-002","date":"01-04-2026","mat":"nilgiri","vendor":"TM Supplier","qty":300000,"rate":7700,"remarks":""}]',''),
  ('entries','{"nilgiri":[{"sr":"1","date":"14-08-2026","lot":"A1","vendor":"TM Supplier","inv_no":"T-1","tax_type":"URD","cgst_pct":"0.09","sgst_pct":"0.09","inv_qty":"10000","spl_qty":"10000","rate":"6.75","basic_inv":"67500","total_inv":"79650","po":"PO-002","_approved":true},{"sr":"2","date":"","vendor":"","inv_qty":""}]}',''),
  ('opening_stock','{"2025-26":{"asOnDate":"31-03-2025","lockedByApproval":true,"_approval":{"approvedBy":"Mahesh Kumar","approvedAt":"14/8/2026, 1:20:10 pm"},"items":{"nilgiri":{"qty":1000,"rate":7000}}}}','');
CREATE TABLE electricity_readings (id TEXT, date TEXT, shift TEXT, time TEXT, kwh REAL, pf REAL, night_kwh REAL, created_by TEXT, created_at TEXT, remarks TEXT);
INSERT INTO electricity_readings VALUES ('e1','2026-07-31','AM','8:55',156580,-0.923,NULL,'','2026-08-03T03:48:56.662Z',''), ('e2','2026-07-31','AM','08:55',156581,0.9,NULL,'','','');
`;

async function run() {
  const data = memoryDataLayerFrom(buildSeed({ devUsers: false }));
  const report = await importLegacy(LegacySource.fromSql(LEGACY_SQL), data, { now: '2026-12-07T10:00:00.000Z', hash: async (pw) => `hashed:${pw}` });
  return { data, report };
}

describe('legacy import', () => {
  it('parses the old date formats as India time', () => {
    expect(legacyTime('18/10/2026, 09:38:12 am')).toBe('2026-10-18T04:08:12.000Z');
    expect(legacyTime('14/8/2026, 1:20:10 pm')).toBe('2026-08-14T07:50:10.000Z');
    expect(legacyTime('2026-11-25 12:38:52')).toBe('2026-11-25T12:38:52.000Z');
    expect(legacyTime('2025-04-13 09:00', true)).toBe('2025-04-13T03:30:00.000Z');
    expect(legacyDate('14-08-2026')).toBe('2026-08-14');
    expect(legacyDate('31/02/2026')).toBeNull();
    expect(mobile10('+91 98765 43210')).toBe('9876543210');
    expect(cleanUsername('VIPUL  WALLGREENS')).toBe('VIPUL.WALLGREENS');
  });

  it('brings users over without generic accounts; unknown roles come in inactive; passwords hashed', async () => {
    const { data, report } = await run();
    const users = (await data.repos.users.list({ pageSize: 100 })).rows;
    expect(users.map((u) => u.username).sort()).toEqual(['ashok.jain', 'mahesh']);
    expect(users.find((u) => u.username === 'mahesh')).toMatchObject({ role: 'management', status: 'Inactive', passwordHash: 'hashed:pw-mahesh' });
    expect(report.modules.users!.skipped).toEqual([{ ref: 'ERP user "admin"', reason: 'generic shared account' }]);
  });

  it('keeps request and dispatch numbers, links them, adds a missing party and continues the counters', async () => {
    const { data, report } = await run();
    const req = (await data.repos.requests.list({ q: 'REQ-0007' })).rows[0]!;
    expect(req).toMatchObject({ status: 'Delivered', partyName: 'Gujarat Furniture Works', requestedByName: 'Ashok Jain', createdAt: '2026-10-18T04:08:12.000Z' });
    expect(req.items[0]).toMatchObject({ productName: 'OSB 18mm', qtyValue: 5, qtyUnit: 'sheets' });
    const lonely = (await data.repos.requests.list({ q: 'REQ-0009' })).rows[0]!;
    expect(lonely.remarks).toBe('Requested by: Somebody Else');
    expect(report.modules['samples.parties']!.notes).toContain('Added missing party "New Party Ltd" (named on REQ-0009)');

    const party = (await data.repos.parties.findByName('Gujarat Furniture Works'))[0]!;
    expect(party).toMatchObject({ mobile: '9876543210', state: 'Gujarat', gst: '24AAACG1234F1Z5' });
    expect(party.assignedUserId).toBe((await data.repos.users.getByUsername('ashok.jain'))!.id);

    const dsp = (await data.repos.dispatches.list({ q: 'DSP-0012' })).rows[0]!;
    expect(dsp).toMatchObject({ linkedRequestId: req.id, freightPaise: 120000, status: 'Delivered', deliveredDate: '2026-10-23' });
    expect((await data.repos.dispatches.history(dsp.id)).map((h) => h.status)).toEqual(['Packed', 'Delivered']);
    expect(await data.repos.counters.current('REQ')).toBe(9);
    expect(await data.repos.counters.current('DSP')).toBe(12);
  });

  it('purchase: per-kg rates become per-ton, URD stays without GST, blank rows are skipped, approved opening stock', async () => {
    const { data, report } = await run();
    const po = (await data.repos.purchaseOrders.getByPoNo('PO-002'))!;
    const [entry] = await data.repos.purchaseEntries.listByPo(po.id);
    expect(entry).toMatchObject({ ratePaise: 675_000, taxType: 'URD', gstPct: 0, status: 'approved', date: '2026-08-14' });
    expect(report.modules['purchase.entries']!.skipped[0]!.reason).toMatch(/blank row/);
    expect(report.modules['purchase.entries']!.notes[0]).toMatch(/marked URD \(no GST\) but the old site still added GST/);
    expect(await data.repos.openingStock.get('2025-26')).toMatchObject({ status: 'approved', items: [{ material: 'nilgiri', qty: 1000, ratePaise: 700_000 }] });
  });

  it('electricity: negative power factors become positive, a second reading at the same time is skipped', async () => {
    const { data, report } = await run();
    const readings = await data.repos.elReadings.listAll();
    expect(readings).toHaveLength(1);
    expect(readings[0]).toMatchObject({ at: '2026-07-31T08:55', pf: 0.923 });
    expect(report.modules['electricity.readings']!.skipped[0]!.reason).toBe('another reading at the same date and time');
  });
});
