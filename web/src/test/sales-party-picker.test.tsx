// A party picker with nothing in it says why.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionProvider, type SessionUser } from '@/app/session';
import { ToastProvider } from '@/components/ui';
import { routes } from '@/router';

const person: SessionUser = { id: 'u', code: 'u', name: 'Suresh Kumar', role: 'Marketing', scopeNote: '', firms: ['llp'], permissions: ['*'], st: { pages: [], actions: ['edit'], widgets: [] } };
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });

async function openPicker(path: string, button: string, field: string, user: Partial<SessionUser>, options: () => Response) {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => (String(input) === '/api/sales/options' ? options() : json({ rows: [], total: 0, summary: { count: 0, totalPaise: 0, gstPaise: 0, byStatus: {} } }))));
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><SessionProvider user={{ ...person, ...user }}><ToastProvider><RouterProvider router={router} /></ToastProvider></SessionProvider></QueryClientProvider>);
  fireEvent.click(await screen.findByRole('button', { name: button }));
  fireEvent.focus(within(await screen.findByRole('dialog')).getByLabelText(field));
  return screen.findByRole('listbox');
}
const none = () => json({ customers: [], items: [], prices: [] });

describe('empty pickers in Sales forms', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('a User level person without parties is told to ask the admin', async () => {
    const list = await openPicker('/sales/orders', 'New sales order', 'Bill to', { viewLevel: 'user' }, none);
    expect(await within(list).findByText(/No party is assigned to you/)).toBeTruthy();
  });

  it('a failed load says so', async () => {
    const list = await openPicker('/sales/orders', 'New sales order', 'Bill to', {}, () => json({ error: { code: 'x', message: 'x' } }, 500));
    expect(await within(list).findByText(/Couldn’t load the list/)).toBeTruthy();
  });

  it('an invoice says the sales order comes first', async () => {
    const list = await openPicker('/sales/invoices', 'New invoice', 'Sales order', {}, none);
    expect(await within(list).findByText(/No open sales orders/)).toBeTruthy();
  });
});
