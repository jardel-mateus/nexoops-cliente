import test from "node:test";
import assert from "node:assert/strict";
import { isPendingContentRow, PENDING_CONTENT_TEXT } from "../src/infrastructure/baileys/session-manager.js";

test("linha 'Aguardando mensagem' é reconhecida para ser preenchida no mesmo lugar", () => {
  assert.equal(isPendingContentRow({ pendingContent: true }), true);
  assert.equal(isPendingContentRow({ quote: { id: "x" } }), false);
  assert.equal(isPendingContentRow(null), false);
  assert.equal(isPendingContentRow("pendingContent"), false);
  assert.match(PENDING_CONTENT_TEXT, /Aguardando mensagem/);
});
