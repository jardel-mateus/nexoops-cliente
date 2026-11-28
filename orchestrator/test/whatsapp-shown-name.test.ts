import test from "node:test";
import assert from "node:assert/strict";
import { ContactIdentityService, whatsappShownName } from "../src/application/contact-identity-service.js";

const service = new ContactIdentityService({} as never);

test("contato NÃO salvo: como no WhatsApp, mostra o número e '~ nome do perfil'", () => {
  const identity = service.fromKnown({ jid: "555391022901@s.whatsapp.net", pushName: "Farmácia Centro", resolvedNameSource: "PUSH_NAME" });
  assert.equal(identity.profileName, "Farmácia Centro");
  assert.equal(whatsappShownName(identity), "+55 53 9102-2901");
  // The internal name stays: campaign audiences and recipients rely on it.
  assert.equal(identity.displayName, "Farmácia Centro");
});

test("contato salvo na agenda ou nome editado na plataforma: mostra o nome", () => {
  const saved = service.fromKnown({ jid: "555381262222@s.whatsapp.net", storedName: "20A GREICE", resolvedNameSource: "SAVED_CONTACT" });
  assert.equal(saved.profileName, null);
  assert.equal(whatsappShownName(saved), "20A GREICE");
  const manual = service.fromKnown({ jid: "555381262222@s.whatsapp.net", storedName: "Greice", resolvedNameSource: "MANUAL_NEXO" });
  assert.equal(whatsappShownName(manual), "Greice");
});

test("sem número conhecido (LID escondido): mostra o nome de perfil, como o WhatsApp", () => {
  const identity = service.fromKnown({ jid: "123456789@lid", pushName: "Maria", resolvedNameSource: "PUSH_NAME" });
  assert.equal(identity.profileName, null);
  assert.equal(whatsappShownName(identity), "Maria");
});
