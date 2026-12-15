import { clsx } from 'clsx';
import { Plus, Search, X } from 'lucide-react';
import { createPortal } from 'react-dom';
import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { controlBoxClass, Field } from '@/components/ui/Field';
import { useDispatchPartyOptions } from '../api';
import { PartyForm } from '../components/PartyForm';
import { useDebounced } from './list-state';

export interface PickedParty {
  id: string;
  /** PTY-0001; left out where only the id and name are at hand. */
  code?: string;
  name: string;
  city: string | null;
  mobile?: string | null;
}

/**
 * Searchable party picker (combobox) for the dispatch and request forms. Searches the server as you type, by party
 * code (PTY-0012, or just 12), name, either mobile, city or GST
 * (GET /dispatches/party-options), so it works for any number of parties and for the
 * dispatch and marketing roles, which can't open both the Parties and Dispatch pages.
 */
export function PartyPicker({
  label = 'Party',
  value,
  onChange,
  error,
  disabled,
  placeholder = 'Party code, name or mobile',
  className,
  required,
  allowCreate = false,
}: {
  /** null: no visible label (the input is still named "Party" for screen readers). */
  label?: string | null;
  value: PickedParty | null;
  onChange: (p: PickedParty | null) => void;
  error?: string;
  disabled?: boolean;
  placeholder?: string;
  className?: string;
  /** Red asterisk after the label. */
  required?: boolean;
  /** Offer "Add new party" (the shared Party Master form, with its duplicate check). */
  allowCreate?: boolean;
}) {
  const id = useId();
  const listId = `${id}-list`;
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const q = useDebounced(text, 200);
  const options = useDispatchPartyOptions(q).data ?? [];
  const inputRef = useRef<HTMLInputElement>(null);
  const [adding, setAdding] = useState<string | null>(null);
  // Portalled: the picker sits inside other forms (request, dispatch, CRM), and a form inside a form is invalid HTML.
  const addForm =
    allowCreate &&
    createPortal(
      <PartyForm
        open={adding !== null}
        party={null}
        initial={{ name: adding ?? '' }}
        onClose={() => setAdding(null)}
        onSaved={(p) => {
          setAdding(null);
          choose({ id: p.id, code: p.code, name: p.name, city: p.city, mobile: p.mobile });
        }}
        onUseExisting={(m) => {
          setAdding(null);
          choose({ id: m.id, code: m.code, name: m.name, city: m.city, mobile: m.mobile });
        }}
      />,
      document.body,
    );

  function choose(p: PickedParty) {
    onChange(p);
    setText('');
    setOpen(false);
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setOpen(true);
      setActive((a) => Math.min(a + 1, options.length - (allowCreate ? 0 : 1)));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === 'Enter' && open && allowCreate && active === options.length) {
      e.preventDefault();
      setOpen(false);
      setAdding(text.trim());
    } else if (e.key === 'Enter' && open && options[active]) {
      e.preventDefault();
      choose(options[active]!);
    } else if (e.key === 'Escape' && open) {
      e.stopPropagation(); // don't close the surrounding modal
      setOpen(false);
    }
  }

  if (value) {
    return (
      <Field id={id} label={label} error={error} required={required} className={className}>
        <div className={controlBoxClass({ invalid: !!error, disabled })}>
          <span id={id} className="min-w-0 flex-1 truncate">
            {value.code && <span className="mr-1.5 font-mono text-sm text-muted">{value.code}</span>}
            <span className="font-medium text-ink">{value.name}</span>
            {value.city && <span className="text-muted"> · {value.city}</span>}
          </span>
          {!disabled && (
            <button
              type="button"
              aria-label="Change party"
              onClick={() => {
                onChange(null);
                requestAnimationFrame(() => inputRef.current?.focus());
              }}
              className="text-muted hover:text-ink"
            >
              <X size={15} strokeWidth={1.8} aria-hidden />
            </button>
          )}
        </div>
      </Field>
    );
  }

  return (
    <Field id={id} label={label} error={error} required={required} className={className}>
      <div className="relative">
        <div className={controlBoxClass({ invalid: !!error, disabled })}>
          <Search size={15} strokeWidth={1.8} className="shrink-0 text-faint" aria-hidden />
          <input
            ref={inputRef}
            id={id}
            role="combobox"
            aria-expanded={open}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={open && options[active] ? `${listId}-${active}` : undefined}
            aria-invalid={error ? true : undefined}
            disabled={disabled}
            aria-label={label ? undefined : 'Party'}
            placeholder={placeholder}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setOpen(true);
              setActive(0);
            }}
            onFocus={() => setOpen(true)}
            onBlur={() => setTimeout(() => setOpen(false), 120)}
            onKeyDown={onKeyDown}
            className="h-full min-w-0 flex-1 bg-transparent placeholder:text-faint focus-visible:outline-none"
          />
        </div>
        {open && (
          <ul id={listId} role="listbox" className="absolute left-0 right-0 top-full z-20 mt-1 flex max-h-60 flex-col overflow-y-auto rounded border border-border bg-card py-1 shadow-overlay">
            {allowCreate && (
              <li
                id={`${listId}-${options.length}`}
                role="option"
                aria-selected={active === options.length}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setOpen(false);
                  setAdding(text.trim());
                }}
                onMouseEnter={() => setActive(options.length)}
                className={clsx('order-last flex cursor-pointer items-center gap-1.5 border-t border-divider px-3 py-1.5 text-base font-medium text-primary', active === options.length && 'bg-page')}
              >
                <Plus size={14} aria-hidden /> Add new party
                {text.trim() ? ` “${text.trim()}”` : ''}
              </li>
            )}
            {options.length === 0 ? (
              <li className="px-3 py-2 text-base text-muted">{q ? 'No party matches' : 'Type to search'}</li>
            ) : (
              options.map((p, i) => (
                <li
                  key={p.id}
                  id={`${listId}-${i}`}
                  role="option"
                  aria-selected={i === active}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => choose(p)}
                  onMouseEnter={() => setActive(i)}
                  className={clsx('cursor-pointer px-3 py-1.5 text-base', i === active && 'bg-page')}
                >
                  <span className="mr-1.5 font-mono text-sm text-muted">{p.code}</span>
                  <span className="font-medium">{p.name}</span>
                  {p.city && <span className="text-muted"> · {p.city}</span>}
                  {p.mobile && <span className="text-faint"> · {p.mobile}</span>}
                </li>
              ))
            )}
          </ul>
        )}
      </div>
      {addForm}
    </Field>
  );
}
