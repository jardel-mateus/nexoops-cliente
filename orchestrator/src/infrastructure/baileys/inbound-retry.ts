/** Waits between attempts to save an incoming message (about 2 minutes in all). */
export const INBOUND_CAPTURE_RETRY_DELAYS_MS = [1_000, 3_000, 10_000, 30_000, 60_000] as const;

/**
 * Runs an idempotent capture until it succeeds, the session it belongs to is
 * gone (another account/generation must never receive it), or the attempts
 * run out. Never throws: failures are reported through `onError`.
 */
export async function retryInboundCapture(
  capture: () => Promise<void>,
  stillCurrent: () => boolean,
  onError: (error: unknown, attempt: number, final: boolean) => void,
  delays: readonly number[] = INBOUND_CAPTURE_RETRY_DELAYS_MS,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await capture();
      return;
    } catch (error) {
      const delay = delays[attempt - 1];
      const final = delay === undefined || !stillCurrent();
      onError(error, attempt, final);
      if (final) return;
      await sleep(delay);
      if (!stillCurrent()) return;
    }
  }
}
