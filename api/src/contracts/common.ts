// Wire types shared with the web app (import type only).
// Files in src/contracts must not import anything outside this folder.

export interface ListQuery<F extends object = Record<string, never>> {
  /** Case-insensitive substring search over the resource's search fields. */
  q?: string;
  /** A filter given several values (status=Open,Closed on the wire) matches rows with any of them. */
  filters?: { [K in keyof F]?: F[K] | NonNullable<F[K]>[] };
  /** 'field' ascending, '-field' descending. An unknown field falls back to the default. */
  sort?: string;
  /** 1-based. */
  page?: number;
  pageSize?: number;
  /** Set by the server only (never read from a request): just these rows, because of the user's view level. */
  only?: string[];
}

export interface ListResult<T> {
  rows: T[];
  total: number;
}

export const DEFAULT_PAGE_SIZE = 10;
export const MAX_PAGE_SIZE = 100;

/** Body of every non-2xx JSON response. */
export interface ApiErrorBody {
  error: { code: string; message: string; details?: unknown };
}
