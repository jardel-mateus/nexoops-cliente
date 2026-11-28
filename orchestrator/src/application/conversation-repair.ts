import { Prisma, type PrismaClient } from "@prisma/client";
import { sameBrazilPhone } from "../domain/brazil-phone.js";
import { ensureCanonicalConversation, type LidPhoneLookup } from "./canonical-conversation.js";

function phoneDigitsOfJid(jid: string | null | undefined): string | null {
  const [local, server] = (jid ?? "").trim().toLowerCase().replace(/:\d+(?=@)/, "").split("@");
  if (server !== "s.whatsapp.net") return null;
  const digits = local?.replace(/\D/g, "") ?? "";
  return digits.length >= 10 && digits.length <= 15 ? digits : null;
}

async function phoneOf(jid: string, lookup: LidPhoneLookup, cache: Map<string, string | null>): Promise<string | null> {
  const direct = phoneDigitsOfJid(jid);
  if (direct) return direct;
  if (!jid.endsWith("@lid")) return null;
  if (cache.has(jid)) return cache.get(jid) ?? null;
  const confirmed = phoneDigitsOfJid(await lookup(jid).catch(() => null) ?? null);
  cache.set(jid, confirmed);
  return confirmed;
}

export type ConversationRepairResult = { movedMessages: number; sourceConversations: number; fixedIdentities: number };

/**
 * Puts back messages that ended up in another customer's conversation. Each
 * message keeps the chat it came from (remoteJid); when WhatsApp's own table
 * says that chat is a DIFFERENT phone than the conversation's, the message is
 * moved to that phone's conversation — the same chat WhatsApp shows it in.
 * Anything WhatsApp can't confirm is left untouched. Idempotent.
 */
export async function repairMixedConversations(
  db: PrismaClient,
  instanceId: string,
  accountIdentityJid: string,
  accountIdentityPhone: string | null,
  lidLookup: LidPhoneLookup,
): Promise<ConversationRepairResult> {
  const rows = await db.$queryRaw<Array<{ id: string; remoteJid: string; conversationId: string; contactJid: string }>>(Prisma.sql`
    SELECT m.id, m."remoteJid", m."conversationId", c."contactJid"
    FROM "InboundMessage" m JOIN "Conversation" c ON c.id = m."conversationId"
    WHERE m."instanceId" = ${instanceId}::uuid AND c."accountIdentityJid" = ${accountIdentityJid}
      AND m."groupJid" IS NULL AND m."remoteJid" <> c."contactJid"`);
  const cache = new Map<string, string | null>();
  const toMove = new Map<string, { phone: string; ids: string[]; sources: Set<string> }>();
  const wrongIdentity = new Map<string, string>();
  for (const row of rows) {
    const messagePhone = await phoneOf(row.remoteJid, lidLookup, cache);
    const conversationPhone = await phoneOf(row.contactJid, lidLookup, cache);
    if (!messagePhone || !conversationPhone) continue; // not provable: leave it
    if (sameBrazilPhone(messagePhone, conversationPhone)) continue; // same person
    const entry = toMove.get(messagePhone) ?? { phone: messagePhone, ids: [], sources: new Set<string>() };
    entry.ids.push(row.id);
    entry.sources.add(row.conversationId);
    toMove.set(messagePhone, entry);
    if (row.remoteJid.endsWith("@lid")) wrongIdentity.set(row.remoteJid, messagePhone);
  }
  let movedMessages = 0;
  const touched = new Set<string>();
  // Fix the LID records that pointed at the wrong phone first, so the target
  // conversation below is resolved with WhatsApp's mapping.
  let fixedIdentities = 0;
  for (const [lid, phone] of wrongIdentity) {
    const updated = await db.accountContactIdentity.updateMany({
      where: { instanceId, accountIdentityJid, canonicalJid: lid, NOT: { phoneE164: `+${phone}` } },
      data: { phoneE164: `+${phone}` },
    });
    fixedIdentities += updated.count;
  }
  for (const entry of toMove.values()) {
    const target = await ensureCanonicalConversation(db, {
      instanceId, accountIdentityJid, accountIdentityPhone,
      remoteJid: `${entry.phone}@s.whatsapp.net`, lidLookup,
    });
    const moved = await db.inboundMessage.updateMany({
      where: { id: { in: entry.ids }, conversationId: { not: target.id } },
      data: { conversationId: target.id, contactJid: target.contactJid },
    });
    movedMessages += moved.count;
    touched.add(target.id);
    for (const source of entry.sources) touched.add(source);
  }
  for (const conversationId of touched) await refreshConversationSummary(db, conversationId);
  const sourceConversations = new Set([...toMove.values()].flatMap((entry) => [...entry.sources])).size;
  return { movedMessages, sourceConversations, fixedIdentities };
}

/** Last message, preview and unread count recomputed from the messages. */
async function refreshConversationSummary(db: PrismaClient, conversationId: string): Promise<void> {
  const latest = await db.inboundMessage.findFirst({
    where: { conversationId },
    orderBy: { timestamp: "desc" },
    select: { timestamp: true, text: true, caption: true, messageType: true },
  });
  const unread = await db.inboundMessage.count({ where: { conversationId, fromMe: false, readAt: null } });
  await db.conversation.updateMany({
    where: { id: conversationId },
    data: {
      lastMessageAt: latest?.timestamp ?? null,
      lastText: latest ? latest.text ?? latest.caption ?? `[${latest.messageType}]` : null,
      unreadCount: unread,
    },
  });
}
