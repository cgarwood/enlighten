import { describe, expect, it } from 'vitest';
import { widgetBase } from '@enlighten/core/dashboard';
import { fieldKind } from './fields.ts';

describe('fieldKind', () => {
  it('gives a widget’s tap the form for actions, not a YAML box', () => {
    expect(fieldKind(widgetBase.tap)).toEqual({ kind: 'actions' });
  });
});
