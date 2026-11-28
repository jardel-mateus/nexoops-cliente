import test from "node:test";
import assert from "node:assert/strict";
import { retryInboundCapture } from "../src/infrastructure/baileys/inbound-retry.js";
import { otherMessageText } from "../src/infrastructure/baileys/session-manager.js";
import { withPoolSettings } from "../src/infrastructure/prisma/client.js";

const noSleep = async () => undefined;

test("mensagem recebida: banco ocupado tenta de novo até gravar", async () => {
  let attempts = 0;
  const errors: Array<[number, boolean]> = [];
  await retryInboundCapture(
    async () => { attempts += 1; if (attempts < 3) throw new Error("P2024 pool timeout"); },
    () => true,
    (_error, attempt, final) => errors.push([attempt, final]),
    [1, 1, 1, 1, 1],
    noSleep,
  );
  assert.equal(attempts, 3);
  assert.deepEqual(errors, [[1, false], [2, false]]);
});

test("mensagem recebida: desiste só depois de todas as tentativas, sem lançar erro", async () => {
  let attempts = 0;
  const finals: boolean[] = [];
  await retryInboundCapture(
    async () => { attempts += 1; throw new Error("down"); },
    () => true,
    (_error, _attempt, final) => finals.push(final),
    [1, 1],
    noSleep,
  );
  assert.equal(attempts, 3);
  assert.deepEqual(finals, [false, false, true]);
});

test("mensagem recebida: não tenta de novo se o chip trocou de conta", async () => {
  let attempts = 0;
  await retryInboundCapture(
    async () => { attempts += 1; throw new Error("busy"); },
    () => false,
    () => undefined,
    [1, 1, 1],
    noSleep,
  );
  assert.equal(attempts, 1);
});

test("localização, respostas de botão/lista e enquete do cliente viram texto (antes sumiam)", () => {
  assert.equal(
    otherMessageText({ locationMessage: { degreesLatitude: -30.03, degreesLongitude: -51.23, name: "Farmácia Centro" } } as never),
    "📍 Localização: Farmácia Centro\nhttps://maps.google.com/?q=-30.03,-51.23",
  );
  assert.equal(otherMessageText({ buttonsResponseMessage: { selectedDisplayText: "Quero" } } as never), "Quero");
  assert.equal(otherMessageText({ listResponseMessage: { title: "Opção 2" } } as never), "Opção 2");
  assert.equal(otherMessageText({ interactiveResponseMessage: { body: { text: "Sim" } } } as never), "Sim");
  assert.equal(
    otherMessageText({ pollCreationMessageV3: { name: "Qual dia?", options: [{ optionName: "Seg" }, { optionName: "Ter" }] } } as never),
    "📊 Enquete: Qual dia?\n• Seg\n• Ter",
  );
  assert.equal(otherMessageText({ conversation: "oi" } as never), null);
  assert.equal(otherMessageText({ protocolMessage: {} } as never), null);
});

test("pool do banco maior, sem mexer no que já veio configurado", () => {
  const url = withPoolSettings("postgresql://user:p%40ss@postgres:5432/orchestrator?schema=public");
  const parsed = new URL(url!);
  assert.equal(parsed.searchParams.get("schema"), "public");
  assert.equal(parsed.searchParams.get("connection_limit"), "30");
  assert.equal(parsed.searchParams.get("pool_timeout"), "30");
  assert.equal(parsed.password, "p%40ss");
  assert.equal(parsed.host, "postgres:5432");
  const kept = new URL(withPoolSettings("postgresql://u:p@h:5432/d?connection_limit=5")!);
  assert.equal(kept.searchParams.get("connection_limit"), "5");
});
