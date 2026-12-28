import { useState } from 'react';

/** Rows per page offered under every table. The API returns at most 100 at a time. */
export const PAGE_SIZES = [10, 25, 50, 100] as const;
const KEY = 'strandply.rows-per-page';

function saved(): Record<string, number> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return v && typeof v === 'object' ? (v as Record<string, number>) : {};
  } catch {
    return {}; // storage blocked or damaged: use the defaults
  }
}

/**
 * How many rows a table shows, remembered on this device for each table: the page it is on, plus `name` where a page
 * has several. Returns [size, setSize].
 */
export function usePageSize(fallback: number, name = '') {
  const [table] = useState(() => `${window.location.pathname}#${name}`);
  const [size, setSize] = useState(() => {
    const s = saved()[table];
    return (PAGE_SIZES as readonly number[]).includes(s ?? 0) ? s! : fallback;
  });
  function choose(next: number) {
    setSize(next);
    try {
      localStorage.setItem(KEY, JSON.stringify({ ...saved(), [table]: next }));
    } catch {
      // Not remembered, but it still applies until the page is left.
    }
  }
  return [size, choose] as const;
}
