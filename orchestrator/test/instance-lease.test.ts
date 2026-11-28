import test from "node:test";
import assert from "node:assert/strict";
import { InstanceLeaseRepository } from "../src/infrastructure/prisma/instance-lease.js";

type Row = { id: string; leaseOwner: string | null; leaseExpiresAt: Date | null };

function fakeDb(row: Row) {
  const matches = (where: Record<string, unknown>) =>
    where.id === row.id &&
    (where.leaseOwner === undefined || where.leaseOwner === row.leaseOwner) &&
    (where.leaseExpiresAt === undefined || (row.leaseExpiresAt !== null && row.leaseExpiresAt > (where.leaseExpiresAt as { gt: Date }).gt));
  return {
    instance: {
      updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Partial<Row> }) => {
        if (where.OR) {
          const free = (where.OR as Array<Record<string, unknown>>).some((condition) =>
            ("leaseOwner" in condition && condition.leaseOwner === row.leaseOwner) ||
            ("leaseExpiresAt" in condition && condition.leaseExpiresAt === null && row.leaseExpiresAt === null) ||
            ("leaseExpiresAt" in condition && condition.leaseExpiresAt !== null && row.leaseExpiresAt !== null && row.leaseExpiresAt < (condition.leaseExpiresAt as { lt: Date }).lt));
          if (!free || where.id !== row.id) return { count: 0 };
        } else if (!matches(where)) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
      findFirst: async ({ where }: { where: Record<string, unknown> }) => (matches(where) ? { id: row.id } : null),
    },
  };
}

test("renovação atrasada (banco lento) não derruba o próprio chip", async () => {
  const row: Row = { id: "i1", leaseOwner: "worker-a", leaseExpiresAt: new Date(Date.now() - 5_000) };
  const leases = new InstanceLeaseRepository(fakeDb(row) as never);
  assert.equal(await leases.renew("i1", "worker-a", 30_000), true);
  assert.ok(row.leaseExpiresAt! > new Date());
  assert.equal(await leases.assertOwnership("i1", "worker-a"), true);
});

test("se outro servidor assumiu o chip, o lease é perdido de verdade", async () => {
  const row: Row = { id: "i1", leaseOwner: "worker-a", leaseExpiresAt: new Date(Date.now() - 5_000) };
  const db = fakeDb(row);
  const leases = new InstanceLeaseRepository(db as never);
  assert.equal(await leases.tryAcquire("i1", "worker-b", 30_000), true);
  assert.equal(await leases.renew("i1", "worker-a", 30_000), false);
  assert.equal(await leases.assertOwnership("i1", "worker-a"), false);
});
