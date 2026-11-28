import { Prisma, type PrismaClient } from "@prisma/client";
import { sameBrazilPhone } from "../domain/brazil-phone.js";

/**
 * WhatsApp's own LID→phone table (Baileys signalRepository.lidMapping):
 * returns the phone JID WhatsApp knows for a LID, or null if it doesn't.
 */
export type LidPhoneLookup = (lid: string) => Promise<string | null | undefined>;

function phoneDigitsOfJid(jid: string | null | undefined): string | null {
  const local = jid?.trim().toLowerCase().replace(/:\d+(?=@)/, "").split("@");
  if (!local || local[1] !== "s.whatsapp.net") return null;
  const digits = local[0]?.replace(/\D/g, "") ?? "";
  return digits.length >= 10 && digits.length <= 15 ? digits : null;
}

/** The phone WhatsApp confirms for a LID; undefined when no lookup is available. */
async function confirmedPhoneForLid(lid: string, lookup: LidPhoneLookup | undefined): Promise<string | null | undefined> {
  if (!lookup) return undefined;
  const pn = await lookup(lid).catch(() => null);
  return phoneDigitsOfJid(pn ?? null);
}

/**
 * Only provider-backed aliases from this exact account may equate a LID to a
 * PN. With WhatsApp's own LID table available, a LID joins a phone's chat
 * only when WhatsApp confirms it is that phone: a LID of ANOTHER person
 * stored with this phone by mistake used to pull that person's chat into
 * this one (messages of two customers mixed in one conversation).
 */
export async function resolveCanonicalRemoteIdentity(
  db: PrismaClient,
  instanceId: string,
  accountIdentityJid: string,
  remoteJid: string,
  lidLookup?: LidPhoneLookup,
): Promise<{ jid: string; aliases: string[] }> {
  const normalized = remoteJid.trim().toLowerCase().replace(/:\d+(?=@)/, "");
  const identity = await db.accountContactIdentity.findUnique({
    where: { instanceId_accountIdentityJid_canonicalJid: { instanceId, accountIdentityJid, canonicalJid: normalized } },
    select: { phoneE164: true },
  });
  let phone = identity?.phoneE164 ?? (/^\d{10,15}@s\.whatsapp\.net$/.test(normalized) ? `+${normalized.split("@")[0]}` : null);
  if (normalized.endsWith("@lid")) {
    const confirmed = await confirmedPhoneForLid(normalized, lidLookup);
    // WhatsApp knows this LID's phone: it wins over whatever was stored.
    if (confirmed) phone = `+${confirmed}`;
  }
  if (!phone || !/^\+\d{10,15}$/.test(phone)) return { jid: normalized, aliases: [normalized] };
  const records = await db.accountContactIdentity.findMany({
    where: { instanceId, accountIdentityJid, phoneE164: phone },
    select: { canonicalJid: true },
  });
  const jid = `${phone.slice(1)}@s.whatsapp.net`;
  const aliases = new Set([jid, normalized]);
  for (const row of records) {
    const alias = row.canonicalJid;
    if (alias.endsWith("@lid") && alias !== normalized && lidLookup) {
      const confirmed = await confirmedPhoneForLid(alias, lidLookup);
      // Not confirmed by WhatsApp as this same phone: never merge it in.
      if (!confirmed || !sameBrazilPhone(confirmed, phone.slice(1))) continue;
    }
    aliases.add(alias);
  }
  return { jid, aliases: [...aliases] };
}

/** Serializes ALL canonical inbox writers, without changing transport or campaign consent. */
export async function ensureCanonicalConversation(
  db: PrismaClient,
  input: { instanceId: string; accountIdentityJid: string; accountIdentityPhone: string | null; remoteJid: string; contactId?: string | null; lidLookup?: LidPhoneLookup },
) {
  const identity = await resolveCanonicalRemoteIdentity(db, input.instanceId, input.accountIdentityJid, input.remoteJid, input.lidLookup);
  return db.$transaction(async (tx) => {
    const lockKey = `${input.instanceId}|${input.accountIdentityJid}|${identity.jid}`;
    // A transaction-level advisory lock also protects against another worker/process.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
    // Incoming unread increments / mark-read do not use the advisory lock. Lock the
    // actual rows too, so a merge cannot overwrite a concurrent count or preview.
    await tx.$queryRaw(Prisma.sql`SELECT id FROM "Conversation"
      WHERE "instanceId" = ${input.instanceId}::uuid AND "accountIdentityJid" = ${input.accountIdentityJid}
      AND "contactJid" IN (${Prisma.join(identity.aliases)}) ORDER BY id FOR UPDATE`);
    const rows = await tx.conversation.findMany({
      where: { instanceId: input.instanceId, accountIdentityJid: input.accountIdentityJid, contactJid: { in: identity.aliases } },
      orderBy: { createdAt: "asc" },
    });
    const keeper = rows.find((row) => row.contactJid === identity.jid) ?? rows[0];
    if (!keeper) return tx.conversation.create({ data: {
      instanceId: input.instanceId, accountIdentityJid: input.accountIdentityJid,
      accountIdentityPhone: input.accountIdentityPhone, contactJid: identity.jid, contactId: input.contactId ?? null,
    } });
    const duplicates = rows.filter((row) => row.id !== keeper.id);
    await tx.$queryRaw(Prisma.sql`SELECT id FROM "OperationalNotification"
      WHERE "instanceId" = ${input.instanceId}::uuid AND "accountIdentityJid" = ${input.accountIdentityJid}
      AND "sourceType" = 'PRIVATE' AND "conversationKey" IN (${Prisma.join(identity.aliases)})
      ORDER BY id FOR UPDATE`);
    const notifications = await tx.operationalNotification.findMany({
      where: { instanceId: input.instanceId, accountIdentityJid: input.accountIdentityJid, sourceType: "PRIVATE", conversationKey: { in: identity.aliases } },
      orderBy: { lastMessageAt: "desc" },
    });
    if (notifications.length) {
      const notificationKeeper = notifications.find((row) => row.conversationKey === identity.jid) ?? notifications[0]!;
      const latestNotification = notifications[0]!;
      await tx.operationalNotification.deleteMany({ where: { id: { in: notifications.filter((row) => row.id !== notificationKeeper.id).map((row) => row.id) } } });
      const unreadCount = notifications.reduce((sum, row) => sum + row.unreadCount, 0);
      await tx.operationalNotification.update({ where: { id: notificationKeeper.id }, data: {
        conversationKey: identity.jid, displayName: latestNotification.displayName, preview: latestNotification.preview,
        lastMessageAt: latestNotification.lastMessageAt, unreadCount,
        seenAt: unreadCount ? null : latestNotification.seenAt,
      } });
    }
    const latest = [...rows].sort((a, b) => (b.lastMessageAt?.getTime() ?? 0) - (a.lastMessageAt?.getTime() ?? 0))[0]!;
    for (const row of duplicates) {
      // Provider IDs are already unique per instance: move records, never recreate/drop media.
      await tx.inboundMessage.updateMany({ where: { conversationId: row.id }, data: { conversationId: keeper.id, contactJid: identity.jid } });
      await tx.conversationNote.updateMany({ where: { conversationId: row.id }, data: { conversationId: keeper.id } });
      await tx.conversation.delete({ where: { id: row.id } });
    }
    if (duplicates.length) await tx.auditLog.create({ data: {
      instanceId: input.instanceId, event: "inbox.canonical_conversations_merged",
      payload: { accountIdentityJid: input.accountIdentityJid, canonicalJid: identity.jid, keeperId: keeper.id, mergedIds: duplicates.map((row) => row.id) },
    } });
    return tx.conversation.update({ where: { id: keeper.id }, data: {
      contactJid: identity.jid,
      contactId: input.contactId ?? keeper.contactId ?? rows.find((row) => row.contactId)?.contactId ?? null,
      lastMessageAt: latest.lastMessageAt, lastText: latest.lastText,
      unreadCount: rows.reduce((sum, row) => sum + row.unreadCount, 0),
    } });
  }, { timeout: 15_000 });
}
