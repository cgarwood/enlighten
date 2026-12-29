import { describe, expect, it } from 'vitest';
import { nextItem, positionOf } from './sequence.ts';

const items = [
  { id: 'a', label: 'A' },
  { id: 'h', label: 'Heading', header: true },
  { id: 'b', label: 'B', enabled: false },
  { id: 'c', label: 'C' },
];

describe('nextItem', () => {
  it('passes over headings and disabled items', () => {
    expect(nextItem(items, 0)?.id).toBe('c');
  });

  it('is nothing after the last item, or when nothing is live', () => {
    expect(nextItem(items, 3)).toBeUndefined();
    expect(nextItem(items, null)).toBeUndefined();
  });
});

describe('positionOf', () => {
  it('counts from 1 and leaves out headings', () => {
    expect(positionOf(items, 0)).toBe(1);
    expect(positionOf(items, 3)).toBe(3);
  });

  it('works without a list', () => {
    expect(positionOf([], 4)).toBe(5);
  });
});
