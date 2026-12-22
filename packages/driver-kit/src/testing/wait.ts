/** Retry assertions until they pass; throws the last failure when time runs out. */
export async function eventually(check: () => void, timeoutMs = 8_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      check();
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
}

/** Wait for something to become true. */
export const until = (check: () => boolean, timeoutMs?: number): Promise<void> =>
  eventually(() => {
    if (!check()) throw new Error('Timed out waiting');
  }, timeoutMs);
