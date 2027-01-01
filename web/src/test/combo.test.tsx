import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Combo } from '@/components/ui';

afterEach(cleanup);
const options = Array.from({ length: 120 }, (_, i) => ({ id: `p${i + 1}`, label: `Party ${i + 1}` }));
const names = () => screen.getAllByRole('option').map((o) => o.textContent);

describe('Combo with a long list', () => {
  const open = () => {
    const onChange = vi.fn();
    render(<Combo label="Bill to" value={null} options={options} onChange={onChange} />);
    fireEvent.focus(screen.getByRole('combobox'));
    return onChange;
  };

  it('scrolling reaches every option, and says how many are left', () => {
    const onChange = open();
    expect(names()).toHaveLength(50);
    expect(screen.getByText(/^70 more/)).toBeTruthy();
    fireEvent.scroll(screen.getByRole('listbox'));
    fireEvent.scroll(screen.getByRole('listbox'));
    expect(names()).toHaveLength(120);
    expect(screen.queryByText(/ more\./)).toBeNull();
    fireEvent.click(screen.getByRole('option', { name: 'Party 120' }));
    expect(onChange).toHaveBeenCalledWith('p120');
  });

  it('the arrow keys go past the first 50', () => {
    const onChange = open();
    const box = screen.getByRole('combobox');
    for (let i = 0; i < 55; i++) fireEvent.keyDown(box, { key: 'ArrowDown' });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('p56');
  });

  it('typing searches the whole list', () => {
    open();
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'party 119' } });
    expect(names()).toEqual(['Party 119']);
  });
});
