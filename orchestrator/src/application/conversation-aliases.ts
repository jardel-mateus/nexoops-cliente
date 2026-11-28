import type { PrismaClient } from "@prisma/client";

function digitsOf(value: string | null | undefined): string {
  return value?.replace(/\D/g, "") ?? "";
}

/**
 * Every JID this account knows for the same person (phone JID and LID).
 * Notifications are keyed by the JID of the message that produced them while a
 * conversation keeps the JID it was first created with, so a lookup by exact
 * JID can miss the conversation. The aliases come only from the account's own
 * identity table, so they never cross accounts.
 */
export async function conversationAliasJids(
  db: PrismaClient,
  instanceId: string,
  accountIdentityJid: string | null,
  jid: string,
): Promise<string[]> {
  const aliases = new Set<string>([jid]);
  const scope = { instanceId, ...(accountIdentityJid ? { accountIdentityJid } : {}) };
  const phones = new Set<string>();
  if (jid.endsWith("@s.whatsapp.net") || jid.endsWith("@c.us")) phones.add(digitsOf(jid.split("@")[0]));
  const first = await db.accountContactIdentity.findMany({
    where: { ...scope, canonicalJid: jid },
    select: { phoneE164: true },
    take: 20,
  }).catch(() => []);
  for (const row of first) if (row.phoneE164) phones.add(digitsOf(row.phoneE164));
  phones.delete("");
  if (phones.size === 0) return [...aliases];
  const variants = [...phones].flatMap((phone) => [phone, `+${phone}`]);
  const related = await db.accountContactIdentity.findMany({
    where: { ...scope, phoneE164: { in: variants } },
    select: { canonicalJid: true },
    take: 50,
  }).catch(() => []);
  for (const row of related) aliases.add(row.canonicalJid);
  for (const phone of phones) aliases.add(`${phone}@s.whatsapp.net`);
  return [...aliases];
}

type AliasRequest = { instanceId: string; accountIdentityJid: string; jid: string };

export function aliasRequestKey(request: AliasRequest): string {
  return `${request.instanceId}\u0000${request.accountIdentityJid}\u0000${request.jid}`;
}

/**
 * Same result as conversationAliasJids for many JIDs, with two queries in
 * total instead of two per JID. The notification badge asks for this every
 * few seconds; one query per unread chat filled the database pool and made
 * incoming WhatsApp messages wait (and be lost).
 */
export async function conversationAliasJidsMany(
  db: PrismaClient,
  requests: readonly AliasRequest[],
): Promise<Map<string, string[]>> {
  const result = new Map<string, string[]>();
  if (requests.length === 0) return result;
  const scopeKey = (instanceId: string, accountIdentityJid: string) => `${instanceId}\u0000${accountIdentityJid}`;
  const jidsByScope = new Map<string, { instanceId: string; accountIdentityJid: string; jids: Set<string> }>();
  for (const request of requests) {
    const key = scopeKey(request.instanceId, request.accountIdentityJid);
    const scope = jidsByScope.get(key) ?? { instanceId: request.instanceId, accountIdentityJid: request.accountIdentityJid, jids: new Set<string>() };
    scope.jids.add(request.jid);
    jidsByScope.set(key, scope);
  }
  const scopes = [...jidsByScope.values()];
  const first = await db.accountContactIdentity.findMany({
    where: { OR: scopes.map((scope) => ({ instanceId: scope.instanceId, accountIdentityJid: scope.accountIdentityJid, canonicalJid: { in: [...scope.jids] } })) },
    select: { instanceId: true, accountIdentityJid: true, canonicalJid: true, phoneE164: true },
  }).catch(() => []);
  const phonesByRequest = new Map<string, Set<string>>();
  for (const request of requests) {
    const phones = new Set<string>();
    if (request.jid.endsWith("@s.whatsapp.net") || request.jid.endsWith("@c.us")) phones.add(digitsOf(request.jid.split("@")[0]));
    phonesByRequest.set(aliasRequestKey(request), phones);
  }
  for (const row of first) {
    if (!row.phoneE164 || !row.accountIdentityJid) continue;
    phonesByRequest.get(aliasRequestKey({ instanceId: row.instanceId, accountIdentityJid: row.accountIdentityJid, jid: row.canonicalJid }))?.add(digitsOf(row.phoneE164));
  }
  const variantsByScope = new Map<string, Set<string>>();
  for (const request of requests) {
    const phones = phonesByRequest.get(aliasRequestKey(request))!;
    phones.delete("");
    const key = scopeKey(request.instanceId, request.accountIdentityJid);
    const variants = variantsByScope.get(key) ?? new Set<string>();
    for (const phone of phones) { variants.add(phone); variants.add(`+${phone}`); }
    variantsByScope.set(key, variants);
  }
  const relatedScopes = scopes.filter((scope) => (variantsByScope.get(scopeKey(scope.instanceId, scope.accountIdentityJid))?.size ?? 0) > 0);
  const related = relatedScopes.length > 0
    ? await db.accountContactIdentity.findMany({
        where: { OR: relatedScopes.map((scope) => ({ instanceId: scope.instanceId, accountIdentityJid: scope.accountIdentityJid, phoneE164: { in: [...variantsByScope.get(scopeKey(scope.instanceId, scope.accountIdentityJid))!] } })) },
        select: { instanceId: true, accountIdentityJid: true, canonicalJid: true, phoneE164: true },
      }).catch(() => [])
    : [];
  const relatedByPhone = new Map<string, Set<string>>();
  for (const row of related) {
    if (!row.phoneE164 || !row.accountIdentityJid) continue;
    const key = `${scopeKey(row.instanceId, row.accountIdentityJid)}\u0000${digitsOf(row.phoneE164)}`;
    const jids = relatedByPhone.get(key) ?? new Set<string>();
    jids.add(row.canonicalJid);
    relatedByPhone.set(key, jids);
  }
  for (const request of requests) {
    const aliases = new Set<string>([request.jid]);
    const phones = phonesByRequest.get(aliasRequestKey(request))!;
    for (const phone of phones) {
      for (const jid of relatedByPhone.get(`${scopeKey(request.instanceId, request.accountIdentityJid)}\u0000${phone}`) ?? []) aliases.add(jid);
    }
    for (const phone of phones) aliases.add(`${phone}@s.whatsapp.net`);
    result.set(aliasRequestKey(request), [...aliases]);
  }
  return result;
}
