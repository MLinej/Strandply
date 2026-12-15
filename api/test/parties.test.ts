import * as XLSX from 'xlsx';
import { describe, expect, it } from 'vitest';
import { buildSeed } from '../src/seed';
import { upgradeSnapshot } from '../src/seed/upgrades';
import { makeTestApp, party } from './helpers';

const P = '/api/sampletrack/parties';

const valid = {
  name: 'Sharma Interiors',
  contact: 'Ravi Sharma',
  mobile: '+91 98765-43210',
  email: 'Ravi@Sharma.IN',
  gst: '24aaacs1234f1z5',
  address: '12 MG Road',
  city: 'Rajkot',
  state: 'gujarat',
  pin: '360002',
  industry: 'Furniture',
  type: 'New Lead',
  category: 'Dealer',
};
/** What every new party needs besides a name. */
const need = { city: 'Surat', state: 'Gujarat', category: 'Dealer' };

describe('parties', () => {
  it('creates with normalised fields and logs it', async () => {
    const t = await makeTestApp();
    const res = await t.request('POST', P, { cookie: await t.login('marketing'), body: valid });
    expect(res.status).toBe(201);
    const p = await res.json();
    expect(p).toMatchObject({
      code: 'PTY-0003',
      name: 'Sharma Interiors',
      mobile: '9876543210',
      mobile2: null,
      email: 'ravi@sharma.in',
      gst: '24AAACS1234F1Z5',
      state: 'Gujarat',
      type: 'New Lead',
      assignedUserName: null,
      createdBy: 'u-marketing',
    });
    const log = await t.data.repos.activity.list({ filters: { entityType: 'party' } });
    expect(log.rows[0]).toMatchObject({ action: 'Create', details: 'Created party PTY-0003 Sharma Interiors (Rajkot, Gujarat) from Samples.', userRole: 'Marketing' });
    expect(p).toMatchObject({ category: 'Dealer', status: 'Active', dupOverride: false, mergedIntoId: null, crmCustomerId: null });
  });

  it('validates GST, mobile, pincode, email and the name', async () => {
    const t = await makeTestApp();
    const cookie = await t.login('admin');
    const bad = await t.request('POST', P, {
      cookie,
      body: { name: '  ', gst: '24AAACS1234F1Z', mobile: '12345', pin: '06001', email: 'nope' },
    });
    expect(bad.status).toBe(422);
    const paths = (await bad.json()).error.details.map((d: { path: string }) => d.path).sort();
    // City, State and Party Type are needed for a new party (the duplicate check uses City + State).
    expect(paths).toEqual(['category', 'city', 'email', 'gst', 'mobile', 'name', 'pin', 'state']);

    const badGstFormat = await t.request('POST', P, { cookie, body: { name: 'X', ...need, gst: '24AAACS1234F1X5' } });
    expect((await badGstFormat.json()).error.details[0].message).toMatch(/GSTIN/);
    const unknownState = await t.request('POST', P, { cookie, body: { name: 'X', ...need, state: 'Atlantis' } });
    expect(unknownState.status).toBe(422);
  });

  it('blank optional fields become null', async () => {
    const t = await makeTestApp();
    const p = await (
      await t.request('POST', P, { cookie: await t.login('admin'), body: { name: 'Bare', ...need, gst: '', mobile: '', pin: '', email: '' } })
    ).json();
    expect(p).toMatchObject({ gst: null, mobile: null, pin: null, email: null, type: 'Existing Customer' });
  });

  it('an exact Name + City + State match (case, spacing and punctuation ignored) is blocked; only a Party Master admin can save over it, with a reason', async () => {
    const t = await makeTestApp();
    const admin = await t.login('admin');
    const mk = await t.login('marketing');
    const body = { name: '  free   PARTY. ', city: 'rajkot', state: 'Gujarat', category: 'Dealer' };
    const dup = await t.request('POST', P, { cookie: mk, body });
    expect(dup.status).toBe(409);
    const err = (await dup.json()).error;
    expect(err.code).toBe('duplicate_party');
    expect(err.details).toEqual({ exact: [{ id: 'p-free', code: 'PTY-0001', name: 'Free Party', city: 'Rajkot', state: 'Gujarat', mobile: null, gst: null, status: 'Active', reason: 'Same name, city and state' }], similar: [], canOverride: false });
    // force=true is only for warnings; an exact match needs an override.
    expect((await t.request('POST', `${P}?force=true`, { cookie: mk, body })).status).toBe(409);
    expect((await t.request('POST', P, { cookie: mk, body: { ...body, overrideReason: 'Different owner' } })).status).toBe(403);
    expect((await t.request('POST', P, { cookie: admin, body: { ...body, overrideReason: 'x' } })).status).toBe(422);
    const saved = await t.request('POST', P, { cookie: admin, body: { ...body, overrideReason: 'Second branch, separate GST' } });
    expect(saved.status).toBe(201);
    expect(await saved.json()).toMatchObject({ dupOverride: true, status: 'Active' });
    const log = await t.data.repos.activity.list({ filters: { entityType: 'party', action: 'Create' } });
    expect(log.rows[0]!.details).toMatch(/Saved over exact match PTY-0001\. Reason: Second branch, separate GST/);
    // The live check the form runs shows the same.
    const check = await (await t.request('GET', `${P}/check?name=Free%20Party&city=Rajkot&state=gujarat`, { cookie: admin })).json();
    expect(check.exact.map((m: { code: string }) => m.code).sort()).toEqual(['PTY-0001', 'PTY-0003']);
    expect(check.canOverride).toBe(true);
  });

  it('the same name in another city or state is only a warning: force=true saves it, Under Review when not an admin', async () => {
    const t = await makeTestApp();
    for (const [where, role, status] of [[{ city: 'Ahmedabad', state: 'Gujarat' }, 'marketing', 'Under Review'], [{ city: 'Rajkot', state: 'Maharashtra' }, 'admin', 'Active']] as const) {
      const cookie = await t.login(role);
      const body = { name: 'Free Party', ...where, category: 'Dealer' };
      const warn = await t.request('POST', P, { cookie, body });
      expect(warn.status).toBe(409);
      const err = (await warn.json()).error;
      expect(err).toMatchObject({ code: 'possible_duplicate', message: 'A similar party already exists. Please verify the existing record before creating a new party.' });
      expect(err.details.exact).toEqual([]);
      expect(err.details.similar[0]).toMatchObject({ code: 'PTY-0001', reason: 'Same name in another city or state' });
      const forced = await t.request('POST', `${P}?force=true`, { cookie, body });
      expect(forced.status).toBe(201);
      expect((await forced.json()).status).toBe(status);
    }
    const log = await t.data.repos.activity.list({ filters: { entityType: 'party', action: 'Create' } });
    expect(log.rows.at(-1)!.details).toMatch(/Saved past the similar-party warning \(PTY-0001: Same name in another city or state\)\. Status: Under Review\./);
  });

  it('close spellings in the same city, the same GSTIN or the same mobile are warnings too; numbers keep names apart', async () => {
    const t = await makeTestApp();
    const cookie = await t.login('admin');
    const first = await (await t.request('POST', P, { cookie, body: { name: 'ABC Plywood Pvt. Ltd.', ...need, gst: '24AAACS1234F1Z5', mobile: '9876543210' } })).json();
    const reason = async (body: object) => {
      const r = await t.request('GET', `${P}/check?${new URLSearchParams(body as Record<string, string>)}`, { cookie });
      return (await r.json()).similar.map((m: { code: string; reason: string }) => `${m.code} ${m.reason}`);
    };
    expect(await reason({ name: 'M/s ABC Plywood', city: 'Surat', state: 'Gujarat' })).toEqual([`${first.code} Same name`]);
    expect(await reason({ name: 'ABC Plywod', city: 'Surat', state: 'Gujarat' })).toEqual([`${first.code} Similar name in the same city`]);
    expect(await reason({ name: 'ABC Plywood & Boards', city: 'Surat', state: 'Gujarat' })).toEqual([`${first.code} Similar name in the same city`]);
    expect(await reason({ name: 'Xyz', gst: '24AAACS1234F1Z5' })).toEqual([`${first.code} Same GSTIN`]);
    expect(await reason({ name: 'Xyz', mobile: '+91 98765 43210' })).toEqual([`${first.code} Same mobile`]);
    expect(await reason({ name: 'ABC Plywood', city: 'Vapi', state: 'Gujarat' })).toEqual([`${first.code} Same name in another city or state`]);
    expect(await reason({ name: 'Shop 12', city: 'Surat', state: 'Gujarat' })).toEqual([]);
  });

  it('only a Party Master admin changes core details once set; anyone who can edit fills a missing one; CRM gets the change', async () => {
    const t = await makeTestApp();
    const mk = await t.login('marketing');
    const admin = await t.login('admin');
    expect((await t.request('PATCH', `${P}/p-free`, { cookie: mk, body: { name: 'Free Party Two' } })).status).toBe(403);
    expect((await t.request('PATCH', `${P}/p-free`, { cookie: mk, body: { category: 'Architect', contact: 'Asha' } })).status).toBe(200);
    expect((await t.request('PATCH', `${P}/p-free`, { cookie: mk, body: { category: 'Dealer' } })).status).toBe(403);
    expect((await t.request('PATCH', `${P}/p-free`, { cookie: mk, body: { city: null } })).status).toBe(422);
    const crm = await (await t.request('POST', '/api/crm/customers', { cookie: admin, body: { partyId: 'p-free', mobile: '9876500000' } })).json();
    expect(crm).toMatchObject({ companyName: 'Free Party', city: 'Rajkot', state: 'Gujarat', customerType: 'Architect', partyId: 'p-free' });
    const renamed = await t.request('PATCH', `${P}/p-free`, { cookie: admin, body: { name: 'Free Party Boards', gst: '24AAACS1234F1Z5' } });
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toMatchObject({ crmCustomerId: crm.id });
    expect(await t.data.repos.crmCustomers.getById(crm.id)).toMatchObject({ companyName: 'Free Party Boards', gstin: '24AAACS1234F1Z5' });
    const log = await t.data.repos.activity.list({ filters: { entityType: 'party', entityId: 'p-free', action: 'Edit' } });
    expect(log.rows[0]!.details).toBe('Updated party PTY-0001 Free Party Boards: Name "Free Party" → "Free Party Boards"; GSTIN "—" → "24AAACS1234F1Z5".');
  });

  it('status and merge are for Party Master admins; a merge moves samples and CRM records and keeps a trail', async () => {
    const t = await makeTestApp();
    const admin = await t.login('admin');
    const mk = await t.login('marketing');
    expect((await t.request('POST', `${P}/p-free/status`, { cookie: mk, body: { status: 'Inactive' } })).status).toBe(403);
    expect((await t.request('POST', `${P}/p-free/status`, { cookie: admin, body: { status: 'Inactive', reason: 'Closed down' } })).status).toBe(200);
    // An Inactive party can't get a new sample request; it leaves the picker.
    const req = await t.request('POST', '/api/sampletrack/requests', { cookie: admin, body: { partyId: 'p-free', items: [{ productName: 'OSB', qty: '1' }] } });
    expect(req.status).toBe(422);
    expect((await req.json()).error.details[0].message).toBe('PTY-0001 Free Party is Inactive');
    const pick = await (await t.request('GET', '/api/sampletrack/dispatches/party-options?q=party', { cookie: admin })).json();
    expect(pick.map((p: { id: string }) => p.id)).toEqual(['p-used']);
    await t.request('POST', `${P}/p-free/status`, { cookie: admin, body: { status: 'Active' } });

    // Both have CRM profiles: p-used's follow-up moves onto p-free's profile.
    const a = await (await t.request('POST', '/api/crm/customers', { cookie: admin, body: { partyId: 'p-used', mobile: '9876500001' } })).json();
    const b = await (await t.request('POST', '/api/crm/customers', { cookie: admin, body: { partyId: 'p-free', mobile: '9876500002' } })).json();
    expect((await t.request('POST', '/api/crm/customers', { cookie: admin, body: { partyId: 'p-free', mobile: '9876500003' } })).status).toBe(409);
    await t.request('POST', '/api/crm/followups', { cookie: admin, body: { customerId: a.id, type: 'Call', discussion: 'Sent OSB sample' } });

    expect((await t.request('POST', `${P}/p-used/merge`, { cookie: mk, body: { intoId: 'p-free', reason: 'Same firm' } })).status).toBe(403);
    const merged = await t.request('POST', `${P}/p-used/merge`, { cookie: admin, body: { intoId: 'p-free', reason: 'Same firm' } });
    expect(merged.status).toBe(200);
    expect(await t.data.repos.parties.getById('p-used')).toMatchObject({ status: 'Merged', mergedIntoId: 'p-free' });
    expect((await t.data.repos.requests.list({ filters: { partyId: 'p-free' } })).total).toBe(2);
    expect((await t.data.repos.crmFollowups.listAll()).filter((f) => f.customerId === b.id)).toHaveLength(1);
    expect(await t.data.repos.crmCustomers.getById(a.id)).toBeNull();
    const log = await t.data.repos.activity.list({ filters: { entityType: 'party', entityId: 'p-used' } });
    expect(log.rows[0]!.details).toBe('Merged party PTY-0002 Used Party into PTY-0001 Free Party: moved 2 sample request(s), 1 dispatch(es) and 1 CRM record(s) onto its CRM profile. Reason: Same firm');
    // Merged parties leave the list, can't be edited, and the profile shows both sides.
    expect((await (await t.request('GET', P, { cookie: admin })).json()).rows.map((p: { id: string }) => p.id)).toEqual(['p-free']);
    expect((await t.request('PATCH', `${P}/p-used`, { cookie: admin, body: { contact: 'X' } })).status).toBe(409);
    const profile = await (await t.request('GET', `${P}/p-free/profile`, { cookie: admin })).json();
    expect(profile.mergedFrom.map((p: { code: string }) => p.code)).toEqual(['PTY-0002']);
    expect(profile.samples.map((s: { no: string }) => s.no).sort()).toEqual(['DSP-0001', 'REQ-0001', 'REQ-0002']);
    expect(profile.crm).toMatchObject({ customerId: b.id, followups: [{ discussion: 'Sent OSB sample' }] });
    expect(profile.timeline.map((e: { module: string }) => e.module)).toEqual(expect.arrayContaining(['Party', 'Samples', 'CRM']));
    // Without CRM pages (dispatch) the profile has no CRM part.
    const dsp = await (await t.request('GET', `${P}/p-free/profile`, { cookie: await t.login('dispatch') })).json();
    expect(dsp.crm).toBeNull();
    // The review list pairs look-alikes for merging.
    await t.request('POST', `${P}?force=true`, { cookie: admin, body: { name: 'Free Party Ltd', city: 'Vapi', state: 'Gujarat', category: 'Dealer' } });
    const review = await (await t.request('GET', `${P}/review`, { cookie: admin })).json();
    expect(review).toEqual([expect.objectContaining({ reason: 'Same name in another city or state', a: expect.objectContaining({ code: 'PTY-0001' }) })]);
  });

  it('renaming onto an existing name is also checked, but other edits are not', async () => {
    const t = await makeTestApp();
    const cookie = await t.login('admin');
    // Used Party is in Halvad: the same name there is a warning, not a block.
    const warn = await t.request('PATCH', `${P}/p-used`, { cookie, body: { name: 'FREE PARTY' } });
    expect((await warn.json()).error.code).toBe('possible_duplicate');
    expect((await t.request('PATCH', `${P}/p-used?force=1`, { cookie, body: { name: 'FREE PARTY' } })).status).toBe(200);
    // Moving it to Rajkot as well makes it an exact match: blocked.
    expect((await (await t.request('PATCH', `${P}/p-used?force=1`, { cookie, body: { city: 'Rajkot' } })).json()).error.code).toBe('duplicate_party');
    // Saving a party under its own name is not a duplicate of itself.
    expect((await t.request('PATCH', `${P}/p-free`, { cookie, body: { name: 'Free Party', remarks: 'ok' } })).status).toBe(200);
  });

  it('edits log only the changed fields', async () => {
    const t = await makeTestApp();
    await t.request('PATCH', `${P}/p-free`, {
      cookie: await t.login('admin'),
      body: { city: 'Rajkot', pin: '360001', remarks: 'VIP' },
    });
    const log = await t.data.repos.activity.list({ filters: { action: 'Edit', entityType: 'party' } });
    expect(log.rows[0]!.details).toBe('Updated party PTY-0001 Free Party: Pincode "—" → "360001"; Remarks "—" → "VIP".');
  });

  it('assignee must be an active marketing/admin/superadmin user; the name is joined onto lists', async () => {
    const t = await makeTestApp();
    const cookie = await t.login('admin');
    const options = await (await t.request('GET', `${P}/assignees`, { cookie })).json();
    expect(options.map((o: { id: string }) => o.id).sort()).toEqual(['u-admin', 'u-marketing', 'u-superadmin']);

    const wrongRole = await t.request('PATCH', `${P}/p-free`, { cookie, body: { assignedUserId: 'u-dispatch' } });
    expect(wrongRole.status).toBe(422);
    await t.request('PATCH', `${P}/p-free`, { cookie, body: { assignedUserId: 'u-marketing' } });
    const list = await (await t.request('GET', `${P}?assignedUserId=u-marketing`, { cookie })).json();
    expect(list.rows).toHaveLength(1);
    expect(list.rows[0]).toMatchObject({ id: 'p-free', assignedUserName: 'Marketing User' });
  });

  it('lists with search, type filter, sort and a default page size of 10', async () => {
    const t = await makeTestApp();
    const cookie = await t.login('admin');
    for (let i = 0; i < 12; i++) {
      expect((await t.request('POST', P, { cookie, body: { name: `Lead ${String(i).padStart(2, '0')}`, type: 'New Lead', ...need } })).status).toBe(201);
    }
    const page1 = await (await t.request('GET', P, { cookie })).json();
    expect(page1.total).toBe(14);
    expect(page1.rows).toHaveLength(10);
    const leads = await (await t.request('GET', `${P}?type=New%20Lead&sort=-name&page=2`, { cookie })).json();
    expect(leads.total).toBe(12);
    expect(leads.rows.map((p: { name: string }) => p.name)).toEqual(['Lead 01', 'Lead 00']);
    const search = await (await t.request('GET', `${P}?q=rajkot`, { cookie })).json();
    expect(search.rows.map((p: { id: string }) => p.id)).toEqual(['p-free']);
    expect((await t.request('GET', `${P}?type=Partner`, { cookie })).status).toBe(422);
  });

  it('delete is blocked while requests or dispatches use the party; otherwise soft-deleted', async () => {
    const t = await makeTestApp();
    const cookie = await t.login('admin');
    const blocked = await t.request('DELETE', `${P}/p-used`, { cookie });
    expect(blocked.status).toBe(409);
    expect((await blocked.json()).error).toMatchObject({ code: 'in_use', details: { requests: 2, dispatches: 1 } });
    expect(await t.data.repos.parties.getById('p-used')).not.toBeNull();

    expect((await t.request('DELETE', `${P}/p-free`, { cookie })).status).toBe(204);
    expect((await t.request('GET', `${P}/p-free`, { cookie })).status).toBe(404);
    const log = await t.data.repos.activity.list({ filters: { action: 'Delete', entityType: 'party' } });
    expect(log.total).toBe(1);
  });

  it('exports every matching party, all columns, to xlsx', async () => {
    const t = await makeTestApp();
    const res = await t.request('GET', `${P}/export?q=party`, { cookie: await t.login('admin') });
    expect(res.headers.get('content-type')).toMatch(/spreadsheetml/);
    expect(res.headers.get('content-disposition')).toMatch(/PartyDatabase-2026-10-01\.xlsx/);
    const wb = XLSX.read(new Uint8Array(await res.arrayBuffer()), { type: 'array' });
    const rows = XLSX.utils.sheet_to_json<Record<string, string>>(wb.Sheets['Parties']!, { defval: '' });
    expect(rows.map((r) => r['Party Name']).sort()).toEqual(['Free Party', 'Used Party']);
    expect(Object.keys(rows[0]!)).toEqual(expect.arrayContaining(['Party Code', 'Mobile', 'Mobile 2', 'GST Number', 'Full Address', 'Pincode', 'Assigned To', 'Remarks']));
    const log = await t.data.repos.activity.list({ filters: { action: 'Export' } });
    expect(log.rows[0]!.details).toBe('Exported 2 parties');
  });

  it('codes count up and are never reused; a second mobile is validated and can be searched', async () => {
    const t = await makeTestApp();
    const mk = await t.login('marketing');
    const a = await (await t.request('POST', P, { cookie: mk, body: { name: 'Alpha Boards', ...need, mobile: '9876500001', mobile2: '+91 91234 56789' } })).json();
    expect(a).toMatchObject({ code: 'PTY-0003', mobile: '9876500001', mobile2: '9123456789' });
    await t.request('DELETE', `${P}/${a.id}`, { cookie: await t.login('admin') });
    const b = await (await t.request('POST', P, { cookie: mk, body: { name: 'Beta Boards', ...need } })).json();
    expect(b.code).toBe('PTY-0004');
    // A failed save doesn't use up a code.
    expect((await t.request('POST', P, { cookie: mk, body: { name: 'Gamma', ...need, mobile2: '12345' } })).status).toBe(422);
    const same = await t.request('POST', P, { cookie: mk, body: { name: 'Gamma', ...need, mobile: '9876500003', mobile2: '9876500003' } });
    expect((await same.json()).error.details[0].path).toBe('mobile2');
    const c = await (await t.request('POST', P, { cookie: mk, body: { name: 'Gamma', ...need, mobile2: '9000000003' } })).json();
    expect(c.code).toBe('PTY-0005');
    // Editing can't change the code, and the same-number check uses the saved first mobile.
    const edited = await (await t.request('PATCH', `${P}/${c.id}`, { cookie: mk, body: { code: 'PTY-9999', contact: 'Gita' } })).json();
    expect(edited.code).toBe('PTY-0005');
    expect((await t.request('PATCH', `${P}/${c.id}`, { cookie: mk, body: { mobile: '9000000003' } })).status).toBe(422);

    const search = async (q: string) => (await (await t.request('GET', `${P}?q=${encodeURIComponent(q)}`, { cookie: mk })).json()).rows.map((r: { name: string }) => r.name);
    expect(await search('PTY-0005')).toEqual(['Gamma']);
    expect(await search('9000000003')).toEqual(['Gamma']);

    // The picker on requests and dispatches: by code (also just the number), by second mobile; exact code first.
    const pick = async (q: string) => (await t.request('GET', `/api/sampletrack/dispatches/party-options?q=${encodeURIComponent(q)}`, { cookie: mk })).json();
    expect((await pick('pty-0004')).map((p: { code: string }) => p.code)).toEqual(['PTY-0004']);
    expect((await pick('5'))[0]).toMatchObject({ code: 'PTY-0005', name: 'Gamma', mobile: null });
    expect((await pick('9000000003'))[0].name).toBe('Gamma');

    // More than 20 other parties contain "12" (here in their mobile): PTY-0012 still comes first for "12".
    for (let i = 6; i <= 40; i++) {
      await t.request('POST', P, { cookie: mk, body: { name: `Aaa ${99 - i}`, ...need, mobile: `91200000${String(i).padStart(2, '0')}` } });
    }
    const twelve = await pick('12');
    expect(twelve).toHaveLength(20);
    expect(twelve[0]).toMatchObject({ code: 'PTY-0012', name: 'Aaa 87' }); // by name alone it would be 29th
    expect((await pick('PTY 12'))[0].code).toBe('PTY-0012');
  });

  it('a saved dev snapshot from before codes gets them oldest first, and the counter continues', () => {
    const seed = buildSeed({ devUsers: false });
    const old = [party('b', { createdAt: '2026-02-01T00:00:00Z' }), party('a', { createdAt: '2026-01-01T00:00:00Z' })].map(
      ({ code: _c, mobile2: _m, ...rest }) => rest,
    );
    const up = upgradeSnapshot({ parties: old as never, counters: seed.counters.filter((c) => c.name !== 'PTY') }, seed, '2026-10-01T00:00:00Z');
    expect(up.parties!.map((p) => [p.id, p.code, p.mobile2])).toEqual([['b', 'PTY-0002', null], ['a', 'PTY-0001', null]]);
    expect(up.counters!.find((c) => c.name === 'PTY')!.lastValue).toBe(2);
  });
});
