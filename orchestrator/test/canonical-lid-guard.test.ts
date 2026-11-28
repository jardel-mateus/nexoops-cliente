import test from "node:test";
import assert from "node:assert/strict";
import { resolveCanonicalRemoteIdentity } from "../src/application/canonical-conversation.js";

// Customer A: phone 5553981262222, LID 111@lid. Customer B: LID 222@lid,
// phone 5553988887777 — but B's LID was stored with A's phone by mistake.
const rows = [
  { canonicalJid: "5553981262222@s.whatsapp.net", phoneE164: "+5553981262222" },
  { canonicalJid: "111@lid", phoneE164: "+5553981262222" },
  { canonicalJid: "222@lid", phoneE164: "+5553981262222" },
];
const db = {
  accountContactIdentity: {
    findUnique: async ({ where }: { where: { instanceId_accountIdentityJid_canonicalJid: { canonicalJid: string } } }) =>
      rows.find((row) => row.canonicalJid === where.instanceId_accountIdentityJid_canonicalJid.canonicalJid) ?? null,
    findMany: async ({ where }: { where: { phoneE164: string } }) => rows.filter((row) => row.phoneE164 === where.phoneE164),
  },
};
const whatsapp = async (lid: string) => ({ "111@lid": "555381262222@s.whatsapp.net", "222@lid": "5553988887777@s.whatsapp.net" } as Record<string, string>)[lid] ?? null;

test("LID de OUTRO cliente gravado com o telefone errado não entra na conversa (sem mistura)", async () => {
  const result = await resolveCanonicalRemoteIdentity(db as never, "i1", "acc", "5553981262222@s.whatsapp.net", whatsapp);
  assert.equal(result.jid, "5553981262222@s.whatsapp.net");
  assert.ok(result.aliases.includes("111@lid"), "o LID do próprio cliente (confirmado, sem o 9) continua junto");
  assert.ok(!result.aliases.includes("222@lid"), "o LID do outro cliente fica fora");
});

test("mensagem pelo LID do outro cliente vai para o telefone que o WhatsApp confirma", async () => {
  const result = await resolveCanonicalRemoteIdentity(db as never, "i1", "acc", "222@lid", whatsapp);
  assert.equal(result.jid, "5553988887777@s.whatsapp.net");
  assert.ok(!result.aliases.includes("5553981262222@s.whatsapp.net"));
});

test("sem a tabela do WhatsApp disponível, mantém o comportamento anterior", async () => {
  const result = await resolveCanonicalRemoteIdentity(db as never, "i1", "acc", "5553981262222@s.whatsapp.net");
  assert.ok(result.aliases.includes("222@lid"));
});
