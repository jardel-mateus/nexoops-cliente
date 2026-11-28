import assert from "node:assert/strict";
import { test } from "node:test";
import { isHeldBackDelivery, isOfflineCatchupMessage, shouldRealignToPhoneTime } from "../src/infrastructure/baileys/offline-catchup.js";

const since = new Date("2026-11-06T12:00:00Z");
const seconds = (iso: string) => new Date(iso).getTime() / 1_000;
const base = { allowAlerts: false, fromMe: false, since };

test("a message received during the reconnection alerts", () => {
  assert.equal(isOfflineCatchupMessage({ ...base, providerSeconds: seconds("2026-11-06T12:05:00Z") }), true);
});

test("older history stays quiet", () => {
  assert.equal(isOfflineCatchupMessage({ ...base, providerSeconds: seconds("2026-11-06T11:59:00Z") }), false);
});

test("own messages, unknown times and never-connected chips don't alert", () => {
  const providerSeconds = seconds("2026-11-06T12:05:00Z");
  assert.equal(isOfflineCatchupMessage({ ...base, providerSeconds, fromMe: true }), false);
  assert.equal(isOfflineCatchupMessage({ ...base, providerSeconds: 0 }), false);
  assert.equal(isOfflineCatchupMessage({ ...base, providerSeconds, since: null }), false);
});

test("a live message isn't catch-up: it already alerts by itself", () => {
  assert.equal(isOfflineCatchupMessage({ ...base, providerSeconds: seconds("2026-11-06T12:05:00Z"), allowAlerts: true }), false);
});

test("mensagem que o WhatsApp segurou horas e soltou depois avisa (mesmo antes da última reconexão)", () => {
  const now = new Date("2026-11-18T22:30:00Z").getTime();
  // 20A: written 11:13, released by WhatsApp 16:34, chip had reconnected at 15:00.
  assert.equal(isHeldBackDelivery({ deliveredNow: true, fromMe: false, providerSeconds: seconds("2026-11-18T14:13:06Z"), now }), true);
  assert.equal(isHeldBackDelivery({ deliveredNow: true, fromMe: true, providerSeconds: seconds("2026-11-18T14:13:06Z"), now }), false);
  // History archive (messaging-history.set) never alerts this way.
  assert.equal(isHeldBackDelivery({ deliveredNow: false, fromMe: false, providerSeconds: seconds("2026-11-18T14:13:06Z"), now }), false);
  // Older than 7 days is archive, not news.
  assert.equal(isHeldBackDelivery({ deliveredNow: true, fromMe: false, providerSeconds: seconds("2026-11-10T14:13:06Z"), now }), false);
  assert.equal(isHeldBackDelivery({ deliveredNow: true, fromMe: false, providerSeconds: 0, now }), false);
});
test("hora do celular corrige mensagem retida que entrou com a hora de chegada", () => {
  // Saved 21:50 (arrival); the phone says 15:12: realign.
  assert.equal(shouldRealignToPhoneTime(new Date("2026-11-19T00:50:00Z"), new Date("2026-11-18T18:12:00Z")), true);
  // Same message, seconds apart: leave it.
  assert.equal(shouldRealignToPhoneTime(new Date("2026-11-18T18:12:20Z"), new Date("2026-11-18T18:12:00Z")), false);
});