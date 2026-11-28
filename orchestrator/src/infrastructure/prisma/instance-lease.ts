import type { PrismaClient } from "@prisma/client";

export class InstanceLeaseRepository {
  public constructor(private readonly db: PrismaClient) {}

  public async tryAcquire(instanceId: string, owner: string, ttlMs: number): Promise<boolean> {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + ttlMs);
    const result = await this.db.instance.updateMany({
      where: {
        id: instanceId,
        OR: [
          { leaseOwner: owner },
          { leaseExpiresAt: null },
          { leaseExpiresAt: { lt: now } },
        ],
      },
      data: { leaseOwner: owner, leaseExpiresAt: expiresAt },
    });

    return result.count === 1;
  }

  /**
   * Keeps the lease while this worker still owns it. A renewal that arrives
   * late (busy database) used to fail on "already expired" and the worker
   * closed its own healthy WhatsApp socket — ~480 needless drops in 48 h on
   * the client. The lease is lost only when another worker has taken it
   * (tryAcquire rewrites leaseOwner), which is the case that matters.
   */
  public async renew(instanceId: string, owner: string, ttlMs: number): Promise<boolean> {
    const now = new Date();
    const result = await this.db.instance.updateMany({
      where: { id: instanceId, leaseOwner: owner },
      data: { leaseExpiresAt: new Date(now.getTime() + ttlMs) },
    });

    return result.count === 1;
  }

  /** Same rule as renew: ours until another worker has taken it. */
  public async assertOwnership(instanceId: string, owner: string): Promise<boolean> {
    const instance = await this.db.instance.findFirst({
      where: { id: instanceId, leaseOwner: owner },
      select: { id: true },
    });

    return instance !== null;
  }

  public async release(instanceId: string, owner: string): Promise<void> {
    await this.db.instance.updateMany({
      where: { id: instanceId, leaseOwner: owner },
      data: { leaseOwner: null, leaseExpiresAt: null },
    });
  }
}
