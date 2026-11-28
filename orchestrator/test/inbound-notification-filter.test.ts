import test from "node:test";
import assert from "node:assert/strict";
import type { PrismaClient } from "@prisma/client";
import {
  filterInboundNotifications,
  type UnreadNotificationProjection,
} from "../src/application/inbound-notification-filter.js";

const accountIdentityJid = "555490000000@s.whatsapp.net";

function notification(overrides: Partial<UnreadNotificationProjection> = {}): UnreadNotificationProjection {
  return {
    id: "notification-1",
    instanceId: "instance-1",
    accountIdentityJid,
    sourceType: "PRIVATE",
    conversationKey: "555491111111@s.whatsapp.net",
    unreadCount: 4,
    lastMessageAt: new Date("2026-10-02T12:00:00.000Z"),
    preview: "outbound legado",
    ...overrides,
  };
}

test("consulta privada deriva não lidas apenas de mensagens inbound", async () => {
  const rows = [
    notification(),
    notification({ id: "outbound-only", conversationKey: "555492222222@s.whatsapp.net" }),
  ];
  const db = {
    conversation: {
      findMany: async () => rows.map((row, index) => ({
        id: `conversation-${index}`,
        instanceId: row.instanceId,
        accountIdentityJid: row.accountIdentityJid,
        contactJid: row.conversationKey,
      })),
    },
    inboundMessage: {
      findMany: async () => [{
        conversationId: "conversation-0",
        timestamp: new Date("2026-10-02T11:59:00.000Z"),
        text: "mensagem recebida",
        caption: null,
        messageType: "TEXT",
      }],
    },
    promotionSourceMessage: { findMany: async () => [] },
  } as unknown as PrismaClient;

  const result = await filterInboundNotifications(db, rows);

  assert.equal(result.length, 1);
  assert.equal(result[0]?.id, "notification-1");
  assert.equal(result[0]?.unreadCount, 1);
  assert.equal(result[0]?.preview, "mensagem recebida");
});

test("notificação gravada pelo LID conta as não lidas da conversa gravada pelo número", async () => {
  const rows = [notification({ conversationKey: "78782736146641@lid", unreadCount: 3 })];
  const db = {
    accountContactIdentity: {
      findMany: async () => [
        { instanceId: "instance-1", accountIdentityJid, canonicalJid: "78782736146641@lid", phoneE164: "+5521971820718" },
        { instanceId: "instance-1", accountIdentityJid, canonicalJid: "5521971820718@s.whatsapp.net", phoneE164: "+5521971820718" },
      ],
    },
    conversation: {
      findMany: async () => [{ id: "conversation-pn", instanceId: "instance-1", accountIdentityJid, contactJid: "5521971820718@s.whatsapp.net" }],
    },
    inboundMessage: {
      findMany: async () => [1, 2, 3].map((index) => ({
        conversationId: "conversation-pn",
        timestamp: new Date(`2026-10-02T12:0${index}:00.000Z`),
        text: `mensagem ${index}`,
        caption: null,
        messageType: "TEXT",
      })),
    },
    promotionSourceMessage: { findMany: async () => [] },
  } as unknown as PrismaClient;

  const result = await filterInboundNotifications(db, rows);

  assert.equal(result.length, 1);
  assert.equal(result[0]?.unreadCount, 3);
});

test("muitas notificações: só 2 consultas de apelidos e nada se mistura entre chips", async () => {
  const otherAccount = "555480000000@s.whatsapp.net";
  const rows = [
    notification({ id: "a", conversationKey: "11111@lid" }),
    notification({ id: "b", instanceId: "instance-2", accountIdentityJid: otherAccount, conversationKey: "11111@lid" }),
    ...Array.from({ length: 200 }, (_, index) => notification({ id: `n${index}`, conversationKey: `55549${String(index).padStart(7, "0")}@s.whatsapp.net` })),
  ];
  let aliasQueries = 0;
  const identities = [
    // Same LID on two chips is two different people: each maps to its own phone.
    { instanceId: "instance-1", accountIdentityJid, canonicalJid: "11111@lid", phoneE164: "+5511900000001" },
    { instanceId: "instance-1", accountIdentityJid, canonicalJid: "5511900000001@s.whatsapp.net", phoneE164: "+5511900000001" },
    { instanceId: "instance-2", accountIdentityJid: otherAccount, canonicalJid: "11111@lid", phoneE164: "+5511900000002" },
    { instanceId: "instance-2", accountIdentityJid: otherAccount, canonicalJid: "5511900000002@s.whatsapp.net", phoneE164: "+5511900000002" },
  ];
  const db = {
    accountContactIdentity: {
      findMany: async () => { aliasQueries += 1; return identities; },
    },
    conversation: {
      findMany: async () => [
        { id: "conv-1", instanceId: "instance-1", accountIdentityJid, contactJid: "5511900000001@s.whatsapp.net" },
        { id: "conv-2", instanceId: "instance-2", accountIdentityJid: otherAccount, contactJid: "5511900000002@s.whatsapp.net" },
      ],
    },
    inboundMessage: {
      findMany: async () => [
        { conversationId: "conv-1", timestamp: new Date("2026-10-02T12:00:00.000Z"), text: "do chip 1", caption: null, messageType: "TEXT" },
        { conversationId: "conv-2", timestamp: new Date("2026-10-02T12:00:00.000Z"), text: "do chip 2", caption: null, messageType: "TEXT" },
        { conversationId: "conv-2", timestamp: new Date("2026-10-02T11:00:00.000Z"), text: "antes", caption: null, messageType: "TEXT" },
      ],
    },
    promotionSourceMessage: { findMany: async () => [] },
  } as unknown as PrismaClient;

  const result = await filterInboundNotifications(db, rows);

  assert.equal(aliasQueries, 2);
  assert.deepEqual(result.map((row) => [row.id, row.unreadCount, row.preview]), [["a", 1, "do chip 1"], ["b", 2, "do chip 2"]]);
});

test("consulta de grupo exclui alerta legado cujo evento é outbound", async () => {
  const rows = [notification({
    sourceType: "GROUP",
    conversationKey: "120363000000000000@g.us",
  })];
  const db = {
    conversation: { findMany: async () => [] },
    inboundMessage: { findMany: async () => [] },
    promotionSourceMessage: {
      findMany: async () => [{
        instanceId: rows[0]!.instanceId,
        accountIdentityJid: rows[0]!.accountIdentityJid,
        groupId: rows[0]!.conversationKey,
      }],
    },
  } as unknown as PrismaClient;

  const result = await filterInboundNotifications(db, rows);

  assert.deepEqual(result, []);
});
