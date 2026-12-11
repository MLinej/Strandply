import { clsx } from 'clsx';
import { ChevronDown } from 'lucide-react';
import { useId, useRef } from 'react';
import { controlBoxClass } from './Field';
import { Popover } from './Popover';

export interface MultiSelectProps {
  label?: string;
  /** For a filter with no visible label. */
  'aria-label'?: string;
  /** Shown when nothing is ticked (which means "all"). */
  placeholder: string;
  options: { value: string; label: string }[];
  value: string[];
  onChange: (next: string[]) => void;
  containerClassName?: string;
}

/**
 * A filter dropdown where several options can be ticked. Nothing ticked means no filter. The button names the
 * ticked option, or says how many when there are more.
 */
export function MultiSelect({ label, 'aria-label': ariaLabel, placeholder, options, value, onChange, containerClassName }: MultiSelectProps) {
  const id = useId();
  const picked = options.filter((o) => value.includes(o.value));
  const summary = picked.length === 0 ? placeholder : picked.length === 1 ? picked[0]!.label : `${picked.length} selected`;
  // Two quick ticks can both land before the new value comes back down (it goes through the URL), so the latest
  // choice is kept here as well.
  const latest = useRef(value);
  latest.current = value;
  const toggle = (v: string) => {
    const cur = latest.current;
    const next = cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v];
    latest.current = next;
    onChange(next);
  };

  return (
    <div className={clsx('flex flex-col gap-1.5', containerClassName)}>
      {label && (
        <label htmlFor={id} className="text-sm font-semibold text-ink">
          {label}
        </label>
      )}
      <Popover
        role="dialog"
        align="start"
        widthClass="w-56"
        aria-label={label ?? ariaLabel ?? placeholder}
        trigger={(t) => (
          <button
            {...t}
            id={id}
            type="button"
            aria-label={ariaLabel ? `${ariaLabel}: ${summary}` : undefined}
            title={picked.length > 1 ? picked.map((p) => p.label).join(', ') : undefined}
            className={clsx(controlBoxClass({}), 'justify-between text-left focus-visible:border-ink focus-visible:outline-none')}
          >
            <span className={clsx('truncate', picked.length === 0 && 'text-faint')}>{summary}</span>
            <ChevronDown size={14} strokeWidth={1.8} className="shrink-0 text-muted" aria-hidden />
          </button>
        )}
      >
        {() => (
          <div className="flex flex-col">
            {options.map((o) => (
              <label key={o.value} className="flex cursor-pointer items-center gap-2.5 px-3 py-1.5 text-base hover:bg-page">
                <input type="checkbox" className="h-4 w-4 accent-primary" checked={value.includes(o.value)} onChange={() => toggle(o.value)} />
                {o.label}
              </label>
            ))}
            {value.length > 0 && (
              <>
                <div role="separator" className="my-1.5 h-px bg-divider" />
                <button type="button" onClick={() => onChange([])} className="px-3 py-1.5 text-left text-base text-muted hover:bg-page hover:text-ink">
                  Clear ({placeholder.toLowerCase()})
                </button>
              </>
            )}
          </div>
        )}
      </Popover>
    </div>
  );
}
