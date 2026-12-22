import type { LocalCommand } from '@enlighten/core';

export const command = (c: Omit<LocalCommand, 'params'> & { params?: object }) =>
  ({ params: {}, ...c }) as LocalCommand;
