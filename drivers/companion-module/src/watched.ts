/** Whether a variable is wanted, from names with `*` for anything, separated by commas. */
export function variableFilter(text: string): (id: string) => boolean {
  const patterns = text
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const source = part
        .split('*')
        .map((literal) => literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
        .join('.*');
      return new RegExp(`^${source}$`, 'i');
    });
  return (id) => patterns.some((pattern) => pattern.test(id));
}
