// Value cleaning for the legacy import: the old app stored dates, money and phone numbers as free text.

/** India Standard Time, which the old browser-side code used for "dd/mm/yyyy, hh:mm am" stamps. */
const IST_OFFSET_MIN = 330;

const pad = (n: number) => String(n).padStart(2, '0');

function isoFromParts(y: number, mo: number, d: number, h: number, mi: number, s: number, offsetMin: number): string | null {
  const ms = Date.UTC(y, mo - 1, d, h, mi, s) - offsetMin * 60_000;
  const dt = new Date(ms);
  if (Number.isNaN(ms) || dt.getUTCFullYear() < 2000 || dt.getUTCFullYear() > 2100) return null;
  // Reject impossible dates such as 31/02 (Date.UTC would roll them over).
  const local = new Date(ms + offsetMin * 60_000);
  if (local.getUTCDate() !== d || local.getUTCMonth() !== mo - 1) return null;
  return dt.toISOString();
}

/**
 * A legacy timestamp as UTC ISO. Accepts:
 *  - "18/10/2026, 09:38:12 am" (browser toLocaleString, India time)
 *  - "2026-11-25 12:38:52" (D1 datetime('now'), UTC unless `plainIsLocal`)
 *  - "2025-04-13 09:00" (browser-made history stamps: pass plainIsLocal = true, India time)
 *  - ISO strings with Z or an offset, and plain dates (midnight India time)
 */
export function legacyTime(value: unknown, plainIsLocal = false): string | null {
  if (value == null) return null;
  const v = String(value).trim();
  if (!v || v === '—' || v === '-') return null;
  let m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap]\.?m\.?)?$/i.exec(v);
  if (m) {
    let h = Number(m[4]);
    const ap = m[7]?.toLowerCase().replace(/\./g, '');
    if (ap === 'pm' && h < 12) h += 12;
    if (ap === 'am' && h === 12) h = 0;
    return isoFromParts(Number(m[3]), Number(m[2]), Number(m[1]), h, Number(m[5]), Number(m[6] ?? 0), IST_OFFSET_MIN);
  }
  m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/.exec(v);
  if (m) return isoFromParts(+m[1]!, +m[2]!, +m[3]!, +m[4]!, +m[5]!, +(m[6] ?? 0), plainIsLocal ? IST_OFFSET_MIN : 0);
  m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (m) return isoFromParts(+m[1]!, +m[2]!, +m[3]!, 0, 0, 0, IST_OFFSET_MIN);
  m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(v);
  if (m) return isoFromParts(+m[3]!, +m[2]!, +m[1]!, 0, 0, 0, IST_OFFSET_MIN);
  if (/^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:?\d{2})$/.test(v)) {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  return null;
}

/** A business date (YYYY-MM-DD, India) from "2026-10-18", "18/10/2026", "18-10-2026" or a timestamp. */
export function legacyDate(value: unknown): string | null {
  if (value == null) return null;
  const v = String(value).trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  if (m && !/[ T]\d{2}:/.test(v)) return validDate(+m[1]!, +m[2]!, +m[3]!);
  m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(v);
  if (m) return validDate(+m[3]!, +m[2]!, +m[1]!);
  const iso = legacyTime(v);
  if (!iso) return null;
  const local = new Date(new Date(iso).getTime() + IST_OFFSET_MIN * 60_000);
  return `${local.getUTCFullYear()}-${pad(local.getUTCMonth() + 1)}-${pad(local.getUTCDate())}`;
}

function validDate(y: number, mo: number, d: number): string | null {
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (y < 2000 || y > 2100 || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${pad(mo)}-${pad(d)}`;
}

/** Trimmed text, or null when empty / a placeholder dash. Collapses inner runs of spaces. */
export function text(value: unknown, max = 2000): string | null {
  if (value == null) return null;
  const v = String(value).replace(/\s+/g, ' ').trim();
  if (!v || v === '—' || v === '-' || v.toLowerCase() === 'null' || v.toLowerCase() === 'undefined') return null;
  return v.slice(0, max);
}

/** Multi-line text (addresses, remarks) with line breaks kept. */
export function longText(value: unknown, max = 4000): string | null {
  if (value == null) return null;
  const v = String(value).replace(/[ \t]+/g, ' ').replace(/\r/g, '').trim();
  return v && v !== '—' && v !== '-' ? v.slice(0, max) : null;
}

/** A number from 12, "12", "1,200.50", "₹ 850"; null when there is none. */
export function num(value: unknown): number | null {
  if (value == null || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const m = /-?\d+(?:\.\d+)?/.exec(String(value).replace(/,/g, ''));
  return m ? Number(m[0]) : null;
}

/** Rupees (number or text) as integer paise; 0 when blank. Negative amounts become 0 unless allowed. */
export function paise(value: unknown, allowNegative = false): number {
  const n = num(value);
  if (n == null) return 0;
  const p = Math.round(n * 100);
  return allowNegative ? p : Math.max(0, p);
}

/** Indian mobile as 10 digits (drops +91 / 0 prefixes); null when it isn't one. */
export function mobile10(value: unknown): string | null {
  if (value == null) return null;
  const digits = String(value).replace(/\D/g, '');
  const ten = digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : digits.length === 11 && digits.startsWith('0') ? digits.slice(1) : digits;
  return /^[6-9]\d{9}$/.test(ten) ? ten : null;
}

export const GSTIN_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
/** Upper-case GSTIN when it has the right shape, else null. */
export function gstin(value: unknown): string | null {
  const v = text(value)?.replace(/\s/g, '').toUpperCase();
  return v && GSTIN_RE.test(v) ? v : null;
}

export function pan(value: unknown): string | null {
  const v = text(value)?.replace(/\s/g, '').toUpperCase();
  return v && /^[A-Z]{5}\d{4}[A-Z]$/.test(v) ? v : null;
}

export function pin6(value: unknown): string | null {
  const v = text(value)?.replace(/\s/g, '');
  return v && /^[1-9]\d{5}$/.test(v) ? v : null;
}

export function email(value: unknown): string | null {
  const v = text(value)?.toLowerCase();
  return v && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? v : null;
}

/** JSON text → value; the fallback when it is blank or broken. Already-parsed values pass through. */
export function json<T>(value: unknown, fallback: T): T {
  if (value == null || value === '') return fallback;
  if (typeof value !== 'string') return value as T;
  try {
    return (JSON.parse(value) as T) ?? fallback;
  } catch {
    return fallback;
  }
}

/** For matching names across tables: lower case, single spaces, no punctuation at the ends. */
export const nameKey = (v: unknown) => (text(v) ?? '').toLowerCase().replace(/[.,]+$/g, '');

/** Picks the value from `allowed` that matches ignoring case, else the fallback. */
export function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  const v = text(value)?.toLowerCase();
  return allowed.find((a) => a.toLowerCase() === v) ?? fallback;
}
