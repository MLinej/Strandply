import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render as rtlRender, screen, waitFor } from '@testing-library/react';
import { useState, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BoardField, SizeField } from '@/modules/samples/ui/ChoiceField';

let latest = '';
function Harness({ start }: { start: string }) {
  const [size, setSize] = useState(start);
  latest = size;
  return (
    <>
      <SizeField label="Size" value={size} onChange={setSize} />
      <button type="button" onClick={() => setSize('A5')}>
        pick product
      </button>
    </>
  );
}

let used = { sizes: [] as string[], boardTypes: [] as string[] };
beforeEach(() => {
  used = { sizes: [], boardTypes: [] };
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(used), { headers: { 'content-type': 'application/json' } })));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const render = (ui: ReactElement) => rtlRender(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

describe('Sample size field', () => {
  it('offers the standard sizes and a custom size typed in a box', () => {
    render(<Harness start="" />);
    const select = screen.getByLabelText('Size') as HTMLSelectElement;
    expect([...select.options].map((o) => o.text)).toEqual(['Select size', 'A4', 'A5', '1 ft x 1 ft', '2 ft x 1 ft', '4 ft x 4 ft', '8 ft x 4 ft', 'Custom size…']);
    fireEvent.change(select, { target: { value: '4 ft x 4 ft' } });
    expect(latest).toBe('4 ft x 4 ft');

    fireEvent.change(select, { target: { value: '__custom__' } });
    const box = screen.getByLabelText('Size') as HTMLInputElement;
    expect(box.tagName).toBe('INPUT');
    fireEvent.change(box, { target: { value: '6 ft x 3 ft' } });
    expect(latest).toBe('6 ft x 3 ft');

    fireEvent.click(screen.getByRole('button', { name: 'Pick a size from the list' }));
    expect(screen.getByLabelText('Size').tagName).toBe('SELECT');
    expect(latest).toBe('');
  });

  it('a size not in the list opens as custom; one set from outside switches back to the list', () => {
    render(<Harness start="1220x2440 mm" />);
    expect((screen.getByLabelText('Size') as HTMLInputElement).value).toBe('1220x2440 mm');
    fireEvent.click(screen.getByRole('button', { name: 'pick product' }));
    expect((screen.getByLabelText('Size') as HTMLSelectElement).value).toBe('A5');
  });

  it('board type works the same way: standard types plus a custom one', () => {
    let board = '';
    render(<BoardField label="Board type" value="" onChange={(v) => (board = v)} />);
    const select = screen.getByLabelText('Board type') as HTMLSelectElement;
    expect([...select.options].map((o) => o.text)).toEqual(['Select board type', 'OSB', 'S-OSB', 'Hybrid', 'MDO', 'Core Veneer', 'Face Veneer', 'Custom board type…']);
    fireEvent.change(select, { target: { value: '__custom__' } });
    fireEvent.change(screen.getByLabelText('Board type'), { target: { value: 'Plywood' } });
    expect(board).toBe('Plywood');
  });

  it('custom sizes and board types already used are listed after the standard ones', async () => {
    used = { sizes: ['6 ft x 3 ft'], boardTypes: ['Plywood'] };
    render(<Harness start="6 ft x 3 ft" />);
    // Opens as typed text, then shows as picked once the used list has loaded.
    await waitFor(() => expect(screen.getByLabelText('Size').tagName).toBe('SELECT'));
    const select = screen.getByLabelText('Size') as HTMLSelectElement;
    expect(select.value).toBe('6 ft x 3 ft');
    expect([...select.options].map((o) => o.text).slice(-2)).toEqual(['6 ft x 3 ft', 'Custom size…']);
    cleanup();
    render(<BoardField label="Board type" value="" onChange={() => {}} />);
    await waitFor(() => expect([...(screen.getByLabelText('Board type') as HTMLSelectElement).options].map((o) => o.text)).toContain('Plywood'));
  });
});
