/**
 * A message that arrived while the chip was reconnecting comes through the
 * history path, not as live. If it's newer than the last time the chip was
 * connected, the person hasn't seen it: it must still alert. Older bootstrap
 * history stays quiet.
 */
export function isOfflineCatchupMessage(input: { allowAlerts: boolean; fromMe: boolean | null | undefined; providerSeconds: number; since: Date | null }): boolean {
  if (input.allowAlerts || input.fromMe || !input.since) return false;
  if (!Number.isSafeInteger(input.providerSeconds) || input.providerSeconds <= 0) return false;
  return input.providerSeconds * 1_000 >= input.since.getTime();
}

/**
 * The phone's history says a stored message was sent at another time (more
 * than a minute apart): the stored one is the late arrival time, so the
 * phone's time — the one WhatsApp shows — wins.
 */
export function shouldRealignToPhoneTime(stored: Date, phoneTime: Date): boolean {
  const difference = Math.abs(stored.getTime() - phoneTime.getTime());
  return Number.isFinite(difference) && difference > 60_000;
}

/** How old a held-back message can be and still alert (older = archive). */
export const HELD_BACK_ALERT_WINDOW_MS = 7 * 24 * 60 * 60_000;

/**
 * A contact's message that WhatsApp delivers now (messages.upsert, live or
 * released from its offline queue) — never the history archive. WhatsApp can
 * hold messages back for hours (e.g. an unacked <status>) and then release
 * them with their original time: they are new to the operator and must alert.
 */
export function isHeldBackDelivery(input: { deliveredNow: boolean; fromMe: boolean | null | undefined; providerSeconds: number; now?: number }): boolean {
  if (!input.deliveredNow || input.fromMe) return false;
  if (!Number.isSafeInteger(input.providerSeconds) || input.providerSeconds <= 0) return false;
  return (input.now ?? Date.now()) - input.providerSeconds * 1_000 <= HELD_BACK_ALERT_WINDOW_MS;
}
