import { useState, type ReactNode } from 'react';
import { PAGE_SIZES, usePageSize } from '@/lib/page-size';
import { Pagination } from './Pagination';

/** Pages rows that are already loaded. The footer appears once there are more rows than the smallest choice. */
export function usePagedRows<T>(rows: readonly T[], name: string) {
  const [pageSize, setPageSize] = usePageSize(25, name);
  const [at, setAt] = useState({ page: 1, count: rows.length });
  // A filter changes the number of rows by more than adding or deleting one does: start from the first page again.
  const wanted = Math.abs(at.count - rows.length) > 1 ? 1 : at.page;
  const page = Math.min(wanted, Math.max(1, Math.ceil(rows.length / pageSize)));
  const setPage = (p: number) => setAt({ page: p, count: rows.length });
  return {
    rows: rows.slice((page - 1) * pageSize, page * pageSize),
    setPage,
    footer: rows.length > PAGE_SIZES[0] && <Pagination page={page} pageSize={pageSize} total={rows.length} onPageChange={setPage} onPageSizeChange={setPageSize} />,
  };
}

/** Rows-per-page and page buttons under a plain <table>: `children` draws the table for the rows of one page. */
export function Paged<T>({ rows, name, children }: { rows: readonly T[]; name: string; children: (rows: T[]) => ReactNode }) {
  const p = usePagedRows(rows, name);
  return (
    <>
      {children(p.rows)}
      {p.footer}
    </>
  );
}
