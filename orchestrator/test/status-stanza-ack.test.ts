import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { ackTopLevelStatusStanzas } from "../src/infrastructure/baileys/status-stanza-ack.js";

function fakeSocket() {
  const sent: Array<{ tag: string; attrs: Record<string, string> }> = [];
  const ws = new EventEmitter();
  return {
    sent,
    ws,
    socket: {
      ws,
      sendNode: async (node: { tag: string; attrs: Record<string, string> }) => { sent.push(node); },
      authState: { creds: { me: { id: "555490000000:3@s.whatsapp.net" } } },
    },
  };
}

test("status do WhatsApp em formato novo é confirmado (chip não fica surdo)", () => {
  const harness = fakeSocket();
  ackTopLevelStatusStanzas(harness.socket, () => undefined);
  harness.ws.emit("CB:status", { tag: "status", attrs: { id: "3A2069ED", from: "5511999999999@s.whatsapp.net", type: "media", participant: "123@lid" } });
  assert.deepEqual(harness.sent, [{
    tag: "ack",
    attrs: { id: "3A2069ED", to: "5511999999999@s.whatsapp.net", class: "status", type: "media", participant: "123@lid" },
  }]);
  // No error code: a nack would leave the status pending on the server.
  assert.equal((harness.sent[0]?.attrs as Record<string, string> | undefined)?.error, undefined);
});

test("só confirma <status> válido e para de ouvir quando o chip encerra", () => {
  const harness = fakeSocket();
  const dispose = ackTopLevelStatusStanzas(harness.socket, () => undefined);
  harness.ws.emit("CB:status", { tag: "status", attrs: { from: "x@s.whatsapp.net" } });
  harness.ws.emit("CB:status", { tag: "message", attrs: { id: "1", from: "x@s.whatsapp.net" } });
  assert.equal(harness.sent.length, 0);
  dispose();
  harness.ws.emit("CB:status", { tag: "status", attrs: { id: "2", from: "x@s.whatsapp.net" } });
  assert.equal(harness.sent.length, 0);
  assert.equal(harness.ws.listenerCount("CB:status"), 0);
});

test("falha ao enviar a confirmação é registrada, não derruba o chip", async () => {
  const harness = fakeSocket();
  const errors: unknown[] = [];
  harness.socket.sendNode = async () => { throw new Error("socket closed"); };
  ackTopLevelStatusStanzas(harness.socket, (error) => errors.push(error));
  harness.ws.emit("CB:status", { tag: "status", attrs: { id: "9", from: "x@s.whatsapp.net" } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(errors.length, 1);
});
