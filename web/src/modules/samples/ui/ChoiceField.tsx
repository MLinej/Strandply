import { BOARD_TYPES, SAMPLE_SIZES, sampleSizeOf } from '@contracts/sampletrack';
import { List } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Input, Select } from '@/components/ui';

const CUSTOM = '__custom__';

/** A stored size in the list's spelling when it is one of them ("8x4 ft" → "8 ft x 4 ft"). */
export const sizeValue = (size: string | null | undefined) => (size ? sampleSizeOf(size) : '');

interface ChoiceFieldProps {
  value: string;
  onChange: (value: string) => void;
  label?: string;
  ariaLabel?: string;
  required?: boolean;
  error?: string;
  containerClassName?: string;
}

/**
 * A dropdown of standard values plus a "Custom …" choice, which swaps it for a text box (a button in the box goes
 * back to the list). A value that isn't in the list opens as custom.
 */
function ChoiceField({ choices, noun, value, onChange, label, ariaLabel, required, error, containerClassName }: ChoiceFieldProps & { choices: readonly string[]; noun: string }) {
  const listed = (v: string) => choices.includes(v);
  const [custom, setCustom] = useState(() => !!value && !listed(value));
  const ours = useRef(value);
  useEffect(() => {
    // A value set from outside (the form opening, a product picked) decides the mode; typing here doesn't.
    if (value !== ours.current) setCustom(!!value && !choices.includes(value));
    ours.current = value;
  }, [value, choices]);
  const emit = (v: string) => {
    ours.current = v;
    onChange(v);
  };

  if (custom) {
    return (
      <Input
        label={label}
        aria-label={ariaLabel}
        required={required}
        error={error}
        placeholder={`Type the ${noun}`}
        autoFocus={!value}
        maxLength={40}
        value={value}
        onChange={(e) => emit(e.target.value)}
        containerClassName={containerClassName}
        suffix={
          <button
            type="button"
            aria-label={`Pick a ${noun} from the list`}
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
      required={required}
      error={error}
      placeholder={label ? `Select ${noun}` : noun[0]!.toUpperCase() + noun.slice(1)}
      options={[...choices.map((c) => ({ value: c, label: c })), { value: CUSTOM, label: `Custom ${noun}…` }]}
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

/** Sample size: the standard sizes or a custom one. */
export const SizeField = (props: ChoiceFieldProps) => <ChoiceField choices={SAMPLE_SIZES} noun="size" {...props} />;

/** Board type: the standard board types or a custom one. */
export const BoardField = (props: ChoiceFieldProps) => <ChoiceField choices={BOARD_TYPES} noun="board type" {...props} />;
