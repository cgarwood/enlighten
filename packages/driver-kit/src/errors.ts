export const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * Why a request failed, in the most useful words available: `fetch` only says "fetch failed",
 * and puts "connect ECONNREFUSED …" in the cause.
 */
export function reasonOf(error: unknown): string {
  const cause = error instanceof Error ? error.cause : undefined;
  if (cause instanceof Error) {
    // A host name with several addresses fails with an empty message and only a code.
    const reason = cause.message || (cause as NodeJS.ErrnoException).code;
    if (reason) return reason;
  }
  return messageOf(error);
}
