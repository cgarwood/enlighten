import { describe, expect, it } from 'vitest';
import { startDrag } from './faderDrag.ts';

const base = { at: 0.9, value: 0.2, min: 0, max: 0.84, threshold: 0.02 };

describe('dragging a fader', () => {
  it('ignores a tap, wherever it lands', () => {
    const drag = startDrag(base);
    expect(drag.move(0.9)).toBeUndefined();
    expect(drag.move(0.915)).toBeUndefined();
  });

  it('moves from where it was, by as much as the finger, without a step at the start', () => {
    const drag = startDrag(base);
    expect(drag.move(0.879)).toBeCloseTo(0.199);
    expect(drag.move(0.78)).toBeCloseTo(0.1);
    // Once moving, small moves back count too.
    expect(drag.move(0.89)).toBeCloseTo(0.21);
  });

  it('stops at the floor and ceiling', () => {
    const drag = startDrag({ ...base, at: 0.1, min: 0.1 });
    expect(drag.move(1.2)).toBe(0.84);
    expect(drag.move(-1)).toBe(0.1);
  });

  it('lets a fader above the ceiling come down, but not go back up', () => {
    const drag = startDrag({ ...base, at: 0.5, value: 0.95 });
    expect(drag.move(0.6)).toBe(0.95);
    expect(drag.move(0.42)).toBeCloseTo(0.85);
    expect(drag.move(0.9)).toBeCloseTo(0.85);
    expect(drag.move(0.2)).toBeCloseTo(0.63);
    expect(drag.move(0.9)).toBe(0.84);
  });

  it('goes to the finger at once with `jump`', () => {
    const drag = startDrag({ ...base, jump: true });
    expect(drag.move(0.9)).toBe(0.84);
    expect(drag.move(0.5)).toBe(0.5);
  });
});
