import { SAMPLE_SIZES, sampleSizeOf } from '@contracts/sampletrack';
import { List } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Input, Select } from '@/components/ui';

const CUSTOM = '__custom__';
const OPTIONS = [...SAMPLE_SIZES.map((s) => ({ value: s, label: s })), { value: CUSTOM, label: 'Custom size…' }];
const listed = (size: string) => (SAMPLE_SIZES as readonly string[]).includes(size);

/** A stored size in the list's spelling when it is one of them ("8x4 ft" → "8 ft x 4 ft"). */
export const sizeValue = (size: string | null | undefined) => (size ? sampleSizeOf(size) : '');

/**
 * Sample size: a dropdown of the standard sizes, plus "Custom size…", which swaps it for a text box (a button in the
 * box goes back to the list). A size that isn't in the list opens as custom.
 */
export function SizeField({ value, onChange, label, ariaLabel, containerClassName }: { value: string; onChange: (size: string) => void; label?: string; ariaLabel?: string; containerClassName?: string }) {
  const [custom, setCustom] = useState(() => !!value && !listed(value));
  const ours = useRef(value);
  useEffect(() => {
    // A size set from outside (the form opening, a product picked) decides the mode; typing here doesn't.
    if (value !== ours.current) setCustom(!!value && !listed(value));
    ours.current = value;
  }, [value]);
  const emit = (v: string) => {
    ours.current = v;
    onChange(v);
  };

  if (custom) {
    return (
      <Input
        label={label}
        aria-label={ariaLabel}
        placeholder="Type the size"
        autoFocus={!value}
        value={value}
        onChange={(e) => emit(e.target.value)}
        containerClassName={containerClassName}
        suffix={
          <button
            type="button"
            aria-label="Pick a size from the list"
            title="Pick from the list"
            onClick={() => {
              setCustom(false);
              emit('');
            }}
            className="flex text-muted hover:text-ink"
          >
            <List size={15} strokeWidth={1.8} aria-hidden />
          </button>
        }
      />
    );
  }
  return (
    <Select
      label={label}
      aria-label={ariaLabel}
      placeholder={label ? 'Select size' : 'Size'}
      options={OPTIONS}
      value={value}
      onChange={(e) => {
        if (e.target.value === CUSTOM) {
          setCustom(true);
          emit('');
        } else emit(e.target.value);
      }}
      containerClassName={containerClassName}
    />
  );
}
