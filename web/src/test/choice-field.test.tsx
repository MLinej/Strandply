import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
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

afterEach(cleanup);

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
});
