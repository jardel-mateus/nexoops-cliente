import type { PrismaClient } from "@prisma/client";
import type { Logger } from "pino";
import { AuditLogger } from "../infrastructure/prisma/audit-log.js";
import type { ProviderChatUnreadState, WhatsAppProvider } from "./whatsapp-provider.js";

export type UnreadReconciliationResult = {
  instanceId: string;
  accountIdentityJid: string | null;
  providerUnread: number | null;
  providerScope: "chat-event" | "unavailable";
  nexoUnread: number;
  notificationUnread: number;
  difference: number;
  repairedConversations: number;
  repairedNotifications: number;
  duplicateMessagesAvoided: number;
  status: "OK" | "PROVIDER_UNREAD_UNAVAILABLE" | "SKIPPED";
  reason: string;
  reconciledAt: string;
};

type CurrentConversation = {
  id: string;
  contactJid: string;
  contactId: string | null;
  unreadCount: number;
  lastMessageAt: Date | null;
  lastText: string | null;
};

/**
 * Reconciles the Nexo read model using Baileys chat unread snapshots when the
 * current event exposes them. Persisted inbound messages remain the fallback
 * source of truth when the provider only emits a partial event.
 */
export class UnreadReconciliationService {
  private readonly running = new Map<string, Promise<UnreadReconciliationResult>>();
  private readonly queued = new Map<string, { providerChats?: ProviderChatUnreadState[]; promise: Promise<UnreadReconciliationResult> }>();
  private readonly lastResults = new Map<string, UnreadReconciliationResult>();

  public constructor(
    private readonly db: PrismaClient,
    private readonly sessions: WhatsAppProvider,
    private readonly audit: AuditLogger,
    private readonly logger: Logger,
  ) {}

  public async reconcile(
    instanceId: string,
    reason: string,
    providerChats?: readonly ProviderChatUnreadState[],
  ): Promise<UnreadReconciliationResult> {
    const current = this.running.get(instanceId);
    if (current) {
      // Receipts arrive many per second during a campaign: while one run is
      // in progress, later requests collapse into a single follow-up run, so
      // the last change is always reconciled without piling up work.
      const queued = this.queued.get(instanceId);
      if (queued) {
        if (providerChats) queued.providerChats = [...(queued.providerChats ?? []), ...providerChats];
        return queued.promise;
      }
      const entry: { providerChats?: ProviderChatUnreadState[]; promise: Promise<UnreadReconciliationResult> } = {
        ...(providerChats ? { providerChats: [...providerChats] } : {}),
        promise: Promise.resolve(null as never),
      };
      entry.promise = current
        .catch(() => undefined)
        .then(() => {
          this.queued.delete(instanceId);
          return this.reconcile(instanceId, reason, entry.providerChats);
        });
      this.queued.set(instanceId, entry);
      return entry.promise;
    }
    const operation = this.run(instanceId, reason, providerChats).finally(() => {
      if (this.running.get(instanceId) === operation) this.running.delete(instanceId);
    });
    this.running.set(instanceId, operation);
    return operation;
  }

  public async diagnostics(instanceId?: string): Promise<UnreadReconciliationResult[]> {
    const instances = await this.db.instance.findMany({
      ...(instanceId ? { where: { id: instanceId } } : {}),
      select: { id: true },
    });
    const result: UnreadReconciliationResult[] = [];
    for (const instance of instances) {
      const live = this.sessions.liveAccountIdentity(instance.id);
      const accountIdentityJid = live.connected && live.jid ? live.jid : null;
      if (!accountIdentityJid) continue;
      const [conversationTotal, notificationTotal] = await Promise.all([
        this.db.conversation.aggregate({
          where: { instanceId: instance.id, accountIdentityJid },
          _sum: { unreadCount: true },
        }),
        this.db.operationalNotification.aggregate({
          where: { instanceId: instance.id, accountIdentityJid, sourceType: "PRIVATE" },
          _sum: { unreadCount: true },
        }),
      ]);
      const cached = this.lastResults.get(instance.id);
      result.push({
        instanceId: instance.id,
        accountIdentityJid,
        providerUnread: cached?.providerUnread ?? null,
        providerScope: cached?.providerScope ?? "unavailable",
        nexoUnread: conversationTotal._sum.unreadCount ?? 0,
        notificationUnread: notificationTotal._sum.unreadCount ?? 0,
        difference: (conversationTotal._sum.unreadCount ?? 0) - (notificationTotal._sum.unreadCount ?? 0),
        repairedConversations: cached?.repairedConversations ?? 0,
        repairedNotifications: cached?.repairedNotifications ?? 0,
        duplicateMessagesAvoided: cached?.duplicateMessagesAvoided ?? 0,
        status: cached?.status ?? "PROVIDER_UNREAD_UNAVAILABLE",
        reason: cached?.reason ?? "not-reconciled-in-this-process",
        reconciledAt: cached?.reconciledAt ?? "",
      });
    }
    return result;
  }

  private async run(
    instanceId: string,
    reason: string,
    providerChats?: readonly ProviderChatUnreadState[],
  ): Promise<UnreadReconciliationResult> {
    const reconciledAt = new Date().toISOString();
    const live = this.sessions.liveAccountIdentity(instanceId);
    if (!live.connected || !live.jid) {
      return {
        instanceId,
        accountIdentityJid: null,
        providerUnread: null,
        providerScope: "unavailable",
        nexoUnread: 0,
        notificationUnread: 0,
        difference: 0,
        repairedConversations: 0,
        repairedNotifications: 0,
        duplicateMessagesAvoided: 0,
        status: "SKIPPED",
        reason,
        reconciledAt,
      };
    }
    const accountIdentityJid = live.jid;

    const instance = await this.db.instance.findUnique({
      where: { id: instanceId },
      select: { notifyPrivate: true },
    });
    if (!instance) {
      return {
        instanceId,
        accountIdentityJid,
        providerUnread: null,
        providerScope: "unavailable",
        nexoUnread: 0,
        notificationUnread: 0,
        difference: 0,
        repairedConversations: 0,
        repairedNotifications: 0,
        duplicateMessagesAvoided: 0,
        status: "SKIPPED",
        reason: "instance-not-found",
        reconciledAt,
      };
    }

    // Snapshot reads only (no transaction, no locks). This runs after every
    // message and receipt, on chips with thousands of campaign conversations:
    // it must not hold database connections, or new WhatsApp messages wait
    // for one and are lost. Writes below touch only what actually diverges.
    const conversations = await this.db.conversation.findMany({
      where: { instanceId, accountIdentityJid },
      select: {
        id: true,
        contactJid: true,
        contactId: true,
        unreadCount: true,
        lastMessageAt: true,
        lastText: true,
      },
    });
    const unreadByConversation = new Map<string, number>();
    if (conversations.length > 0) {
      const rows = await this.db.inboundMessage.groupBy({
        by: ["conversationId"],
        where: {
          instanceId,
          conversationId: { in: conversations.map((conversation) => conversation.id) },
          fromMe: false,
          readAt: null,
        },
        _count: { _all: true },
      });
      for (const row of rows) unreadByConversation.set(row.conversationId, row._count._all);
    }
    const notifications = await this.db.operationalNotification.findMany({
      where: { instanceId, accountIdentityJid, sourceType: "PRIVATE" },
      select: { id: true, conversationKey: true, unreadCount: true, seenAt: true },
    });
    const notificationByKey = new Map(notifications.map((row) => [row.conversationKey, row]));
    const providerByJid = new Map(
      (providerChats ?? []).map((chat) => [chat.jid, chat]),
    );
    const providerUnread = providerChats
      ? providerChats.reduce((total, chat) => total + chat.unreadCount, 0)
      : null;
    const providerStateFor = (conversation: Pick<CurrentConversation, "contactJid" | "lastMessageAt">) => {
      const providerState = providerByJid.get(conversation.contactJid.trim().toLowerCase().replace(/:\d+(?=@)/, ""));
      const current = Boolean(
        providerState &&
          (!providerState.lastMessageAt ||
            !conversation.lastMessageAt ||
            providerState.lastMessageAt >= conversation.lastMessageAt),
      );
      return current ? providerState : undefined;
    };
    const targetUnread = (localUnreadCount: number, providerState: ProviderChatUnreadState | undefined) =>
      providerState ? providerState.unreadCount ?? localUnreadCount : localUnreadCount;
    const needsRepair = (conversation: CurrentConversation): boolean => {
      const localUnreadCount = unreadByConversation.get(conversation.id) ?? 0;
      const providerState = providerStateFor(conversation);
      const unreadCount = targetUnread(localUnreadCount, providerState);
      if (conversation.unreadCount !== unreadCount) return true;
      if (providerState && unreadCount === 0 && localUnreadCount > 0) return true;
      const existing = notificationByKey.get(conversation.contactJid);
      if (instance.notifyPrivate) {
        if (unreadCount > 0 && (!existing || existing.seenAt)) return true;
        return Boolean(existing && existing.unreadCount !== unreadCount);
      }
      return Boolean(existing && existing.unreadCount > 0);
    };

    let repairedConversations = 0;
    let repairedNotifications = 0;
    const now = new Date();
    for (const candidate of (conversations as CurrentConversation[]).filter(needsRepair)) {
      // One short transaction per diverging conversation. The row lock makes
      // a message being saved right now either already counted here or
      // applied after this write: a fresh message is never overwritten by an
      // older count (which made its notification disappear).
      const repaired = await this.db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Conversation" WHERE id = ${candidate.id}::uuid FOR UPDATE`;
        const conversation = await tx.conversation.findUnique({
          where: { id: candidate.id },
          select: { id: true, contactJid: true, unreadCount: true, lastMessageAt: true, lastText: true },
        });
        if (!conversation) return { conversation: false, notification: false };
        const localUnreadCount = await tx.inboundMessage.count({
          where: { conversationId: conversation.id, fromMe: false, readAt: null },
        });
        const providerState = providerStateFor(conversation);
        const unreadCount = targetUnread(localUnreadCount, providerState);
        let conversationRepaired = false;
        let notificationRepaired = false;
        if (conversation.unreadCount !== unreadCount) {
          conversationRepaired = true;
          await tx.conversation.update({
            where: { id: conversation.id },
            data: { unreadCount },
          });
        }
        if (providerState && unreadCount === 0 && localUnreadCount > 0) {
          await tx.inboundMessage.updateMany({
            where: { conversationId: conversation.id, fromMe: false, readAt: null },
            data: { readAt: now },
          });
        }

        const notificationKey = {
          instanceId,
          accountIdentityJid,
          sourceType: "PRIVATE",
          conversationKey: conversation.contactJid,
        } as const;
        const existing = await tx.operationalNotification.findUnique({
          where: { instanceId_accountIdentityJid_sourceType_conversationKey: notificationKey },
          select: { id: true, unreadCount: true },
        });
        if (instance.notifyPrivate) {
          if (unreadCount > 0 || existing) {
            notificationRepaired = existing?.unreadCount !== unreadCount;
            await tx.operationalNotification.upsert({
              where: { instanceId_accountIdentityJid_sourceType_conversationKey: notificationKey },
              create: {
                ...notificationKey,
                // NotificationService resolves a live, slot-scoped identity at
                // read time. Never persist Contact.firstName here: that column
                // is global by phone and can hold another slot's label.
                displayName: "Contato",
                preview: conversation.lastText,
                unreadCount,
                lastMessageAt: conversation.lastMessageAt ?? now,
                seenAt: unreadCount > 0 ? null : now,
              },
              // The name saved with the message stays (no "Contato" over it).
              update: {
                preview: conversation.lastText,
                unreadCount,
                lastMessageAt: conversation.lastMessageAt ?? now,
                seenAt: unreadCount > 0 ? null : now,
              },
            });
          }
        } else if (existing && existing.unreadCount > 0) {
          notificationRepaired = true;
          await tx.operationalNotification.update({
            where: { id: existing.id },
            data: { unreadCount: 0, seenAt: now },
          });
        }
        return { conversation: conversationRepaired, notification: notificationRepaired };
      }, { maxWait: 15_000, timeout: 15_000 });
      if (repaired.conversation) repairedConversations += 1;
      if (repaired.notification) repairedNotifications += 1;
    }

    // Legacy private rows are intentionally not assigned to the current
    // account automatically. They are safe to leave at zero until a live
    // conversation proves ownership; this prevents cross-account leakage.
    await this.db.operationalNotification.updateMany({
      where: { instanceId, accountIdentityJid: null, sourceType: "PRIVATE", unreadCount: { gt: 0 } },
      data: { unreadCount: 0, seenAt: now },
    });

    const [conversationTotal, notificationTotal] = await Promise.all([
      this.db.conversation.aggregate({
        where: { instanceId, accountIdentityJid },
        _sum: { unreadCount: true },
      }),
      this.db.operationalNotification.aggregate({
        where: { instanceId, accountIdentityJid, sourceType: "PRIVATE" },
        _sum: { unreadCount: true },
      }),
    ]);
    const nexoUnread = conversationTotal._sum.unreadCount ?? 0;
    const notificationUnread = notificationTotal._sum.unreadCount ?? 0;
    const result: UnreadReconciliationResult = {
      instanceId,
      accountIdentityJid,
      providerUnread,
      providerScope: providerChats ? "chat-event" : "unavailable",
      nexoUnread,
      notificationUnread,
      difference: nexoUnread - notificationUnread,
      repairedConversations,
      repairedNotifications,
      duplicateMessagesAvoided: 0,
      status: providerChats ? "OK" : "PROVIDER_UNREAD_UNAVAILABLE",
      reason,
      reconciledAt,
    };
    // Runs constantly per chip: only what found something goes to the audit.
    if (result.difference !== 0 || result.repairedConversations > 0 || result.repairedNotifications > 0) {
      await this.audit.record({
        event: "unread.reconciliation_completed",
        instanceId,
        payload: result,
        level: result.difference === 0 ? "INFO" : "WARN",
      });
    }
    this.lastResults.set(instanceId, result);
    this.logger.info(result, "unread reconciliation completed");
    return result;
  }
}
