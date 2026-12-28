import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DataTable, Paged, Pagination, type Column } from '@/components/ui';

beforeEach(() => localStorage.clear());
afterEach(cleanup);

type Row = { id: string; n: number };
const make = (count: number): Row[] => Array.from({ length: count }, (_, i) => ({ id: `r${i + 1}`, n: i + 1 }));
const columns: Column<Row>[] = [{ id: 'n', header: 'No', cell: (r) => `row ${r.n}`, sortValue: (r) => r.n }];
const table = (rows: Row[]) => <DataTable label="Things" columns={columns} rows={rows} getRowId={(r) => r.id} />;
const shown = () => screen.getAllByText(/^row \d+$/).map((x) => Number(x.textContent!.slice(4)));
const choose = (n: number) => fireEvent.change(screen.getByLabelText('Rows per page'), { target: { value: String(n) } });

describe('rows per page', () => {
  it('a table given all its rows pages them, and remembers the choice', () => {
    const first = render(table(make(60)));
    expect(shown()).toHaveLength(25);
    choose(10);
    expect(shown()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(screen.getByText('Showing 1–10 of 60')).toBeTruthy();
    first.unmount();
    render(table(make(60)));
    expect(shown()).toHaveLength(10);
  });

  it('sorts all the rows, not just the page', () => {
    render(table(make(60)));
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    expect(shown()[0]).toBe(26);
    fireEvent.click(screen.getByRole('button', { name: 'No' }));
    fireEvent.click(screen.getByRole('button', { name: 'No' }));
    expect(shown()[0]).toBe(60);
  });

  it('stays on the page after deleting a row, and goes back to the first after filtering', () => {
    const { rerender } = render(table(make(60)));
    fireEvent.click(screen.getByRole('button', { name: '2' }));
    rerender(table(make(59)));
    expect(shown()[0]).toBe(26);
    rerender(table(make(40)));
    expect(shown()[0]).toBe(1);
  });

  it('short tables have no footer', () => {
    render(table(make(10)));
    expect(shown()).toHaveLength(10);
    expect(screen.queryByLabelText('Rows per page')).toBeNull();
  });

  it('keeps the reader’s place when the server sends the pages', () => {
    const page = vi.fn();
    const size = vi.fn();
    render(<Pagination page={5} pageSize={10} total={95} onPageChange={page} onPageSizeChange={size} />);
    choose(25); // row 41 is on page 2 of 25
    expect([size.mock.calls, page.mock.calls]).toEqual([[[25]], [[2]]]);
  });

  it('works under a plain table', () => {
    render(<Paged rows={make(30)} name="Plain">{(rows) => <ul>{rows.map((r) => <li key={r.id}>{`row ${r.n}`}</li>)}</ul>}</Paged>);
    expect(shown()).toHaveLength(25);
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    expect(shown()).toEqual([26, 27, 28, 29, 30]);
  });
});
