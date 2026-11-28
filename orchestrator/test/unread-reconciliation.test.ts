import test from "node:test";
import assert from "node:assert/strict";
import { UnreadReconciliationService } from "../src/application/unread-reconciliation-service.js";

function buildHarness() {
  const conversation = {
    id: "conversation-1",
    contactJid: "555499999999@s.whatsapp.net",
    contactId: null,
    unreadCount: 0,
    lastMessageAt: new Date("2026-10-01T12:00:00.000Z"),
    lastText: "duas mensagens",
    contact: { firstName: "Contato" },
  };
  const state = {
    unreadMessages: 2,
    notification: null as null | { id: string; unreadCount: number; displayName: string; seenAt: Date | null },
    transactions: 0,
    runs: 0,
    // Called between the snapshot read and the locked write (a message arriving meanwhile).
    afterSnapshot: null as null | (() => void),
  };
  const tx = {
    $queryRaw: async () => [],
    conversation: {
      findUnique: async () => ({ ...conversation }),
      update: async ({ data }: { data: { unreadCount: number } }) => {
        conversation.unreadCount = data.unreadCount;
        return conversation;
      },
      updateMany: async () => ({ count: 0 }),
    },
    inboundMessage: {
      count: async () => state.unreadMessages,
      updateMany: async ({ data }: { data: { readAt?: Date } }) => {
        if (data.readAt) state.unreadMessages = 0;
        return { count: 0 };
      },
    },
    instance: { findUnique: async () => ({ notifyPrivate: true }) },
    operationalNotification: {
      findUnique: async () => state.notification,
      upsert: async ({ create, update }: { create: { unreadCount: number; displayName: string; seenAt: Date | null }; update: { unreadCount: number; displayName?: string; seenAt: Date | null } }) => {
        state.notification = state.notification
          ? { ...state.notification, unreadCount: update.unreadCount, seenAt: update.seenAt, ...(update.displayName ? { displayName: update.displayName } : {}) }
          : { id: "notification-1", unreadCount: create.unreadCount, displayName: create.displayName, seenAt: create.seenAt };
        return state.notification;
      },
      update: async () => state.notification,
      updateMany: async () => ({ count: 0 }),
    },
  };
  const db = {
    instance: { findUnique: async () => ({ notifyPrivate: true }), findMany: async () => [{ id: "instance-1", connectedAccountJid: "555490000000@s.whatsapp.net" }] },
    conversation: {
      findMany: async () => { state.runs += 1; return [{ ...conversation }]; },
      aggregate: async () => ({ _sum: { unreadCount: conversation.unreadCount } }),
    },
    inboundMessage: {
      groupBy: async () => {
        const rows = [{ conversationId: conversation.id, _count: { _all: state.unreadMessages } }];
        state.afterSnapshot?.();
        return rows;
      },
      updateMany: tx.inboundMessage.updateMany,
    },
    operationalNotification: {
      findMany: async () => state.notification ? [{ id: state.notification.id, conversationKey: conversation.contactJid, unreadCount: state.notification.unreadCount, seenAt: state.notification.seenAt }] : [],
      aggregate: async () => ({ _sum: { unreadCount: state.notification?.unreadCount ?? 0 } }),
      updateMany: tx.operationalNotification.updateMany,
    },
    $transaction: async <T>(callback: (value: typeof tx) => Promise<T>) => { state.transactions += 1; return callback(tx); },
  };
  const sessions = { liveAccountIdentity: () => ({ instanceId: "instance-1", connected: true, jid: "555490000000@s.whatsapp.net", phone: "+555490000000", name: "Conta" }) };
  const audit = { record: async () => undefined };
  const logger = { info: () => undefined };
  return { service: new UnreadReconciliationService(db as never, sessions as never, audit as never, logger as never), state, conversation };
}

test("reconcilia contador local e índice operacional de forma idempotente", async () => {
  const harness = buildHarness();
  const first = await harness.service.reconcile("instance-1", "test");
  assert.equal(first.nexoUnread, 2);
  assert.equal(first.notificationUnread, 2);
  assert.equal(first.difference, 0);
  assert.equal(first.repairedConversations, 1);
  assert.equal(first.repairedNotifications, 1);

  const second = await harness.service.reconcile("instance-1", "duplicate-event");
  assert.equal(second.difference, 0);
  assert.equal(harness.state.notification?.unreadCount, 2);
});

test("aplica unread nativo de chat apenas quando o timestamp é atual", async () => {
  const harness = buildHarness();
  const result = await harness.service.reconcile("instance-1", "chats.update", [
    { jid: harness.conversation.contactJid, unreadCount: 4, lastMessageAt: new Date("2026-10-01T12:01:00.000Z") },
  ]);
  assert.equal(result.providerUnread, 4);
  assert.equal(result.providerScope, "chat-event");
  assert.equal(result.nexoUnread, 4);
  assert.equal(result.notificationUnread, 4);
  assert.equal(result.difference, 0);
});

test("mensagem que chega durante a reconciliação não some (conta nova vence a foto antiga)", async () => {
  const harness = buildHarness();
  harness.state.unreadMessages = 0;
  harness.state.notification = { id: "notification-1", unreadCount: 0, displayName: "Maria", seenAt: new Date() };
  harness.conversation.unreadCount = 1;
  // The snapshot sees 0 unread; a new message is saved right after it.
  harness.state.afterSnapshot = () => {
    harness.state.unreadMessages = 1;
    harness.state.afterSnapshot = null;
  };
  await harness.service.reconcile("instance-1", "messages-update");
  // Before this fix the stale "0" was written over the new message and its
  // alert vanished. The locked recount keeps the message and shows the alert.
  assert.equal(harness.conversation.unreadCount, 1);
  assert.equal(harness.state.notification?.unreadCount, 1);
  assert.equal(harness.state.notification?.seenAt, null);
  assert.equal(harness.state.notification?.displayName, "Maria");
});

test("tudo em dia: nenhuma transação e o nome do contato não vira 'Contato'", async () => {
  const harness = buildHarness();
  harness.conversation.unreadCount = 2;
  harness.state.notification = { id: "notification-1", unreadCount: 2, displayName: "Maria Farmácia", seenAt: null };
  await harness.service.reconcile("instance-1", "messages-update");
  assert.equal(harness.state.transactions, 0);
  harness.state.unreadMessages = 3;
  await harness.service.reconcile("instance-1", "messages-upsert");
  assert.equal(harness.state.transactions, 1);
  assert.equal(harness.state.notification?.unreadCount, 3);
  assert.equal(harness.state.notification?.displayName, "Maria Farmácia");
});

test("rajada de confirmações vira no máximo uma execução extra", async () => {
  const harness = buildHarness();
  const calls = Array.from({ length: 30 }, () => harness.service.reconcile("instance-1", "messages-update"));
  await Promise.all(calls);
  assert.equal(harness.state.runs, 2);
  assert.equal(harness.state.notification?.unreadCount, 2);
});
