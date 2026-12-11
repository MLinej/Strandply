import { SAMPLE_SIZES, sampleSizeOf } from '@contracts/sampletrack';
import type { SelectOption } from '@/components/ui';

/**
 * The sample size dropdown's options. An older size that isn't in the list (typed before the dropdown) is added so
 * the record still shows it and saving doesn't wipe it.
 */
export function sizeOptions(current: string | null | undefined): SelectOption[] {
  const list: string[] = [...SAMPLE_SIZES];
  if (current && !list.includes(current)) list.push(current);
  return list.map((s) => ({ value: s, label: s }));
}

/** A stored size in the list's spelling when it is one of them ("8x4 ft" → "8 ft x 4 ft"). */
export const sizeValue = (size: string | null | undefined) => (size ? sampleSizeOf(size) : '');
