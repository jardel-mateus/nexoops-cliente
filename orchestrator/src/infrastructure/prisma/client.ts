import prismaClient from "@prisma/client";

const { PrismaClient } = prismaClient;

/**
 * Prisma's default pool is (CPU cores x 2 + 1) connections with a 10 s wait:
 * on a 4-core client with ~50 chips, campaign writes and screen queries
 * filled it and incoming WhatsApp messages gave up waiting (lost). A larger
 * pool (Postgres allows 100) and a longer wait keep every message saved.
 * Values already present in DATABASE_URL win.
 */
export function withPoolSettings(url: string | undefined): string | undefined {
  if (!url) return url;
  try {
    const parsed = new URL(url);
    if (!parsed.searchParams.has("connection_limit")) parsed.searchParams.set("connection_limit", "30");
    if (!parsed.searchParams.has("pool_timeout")) parsed.searchParams.set("pool_timeout", "30");
    return parsed.toString();
  } catch {
    return url;
  }
}

const datasourceUrl = withPoolSettings(process.env.DATABASE_URL);

export const prisma = new PrismaClient({
  log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  ...(datasourceUrl ? { datasourceUrl } : {}),
});
