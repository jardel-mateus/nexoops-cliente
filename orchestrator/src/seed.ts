import { seedRegionalPositions } from "./application/regional-position-seed-service.js";
import type { RegionalPosition } from "./domain/regional-positions.js";
import { prisma } from "./infrastructure/prisma/client.js";

async function upsertPosition(position: RegionalPosition): Promise<{ id: string }> {
  return prisma.instance.upsert({
    where: {
      regionNumber_slot: {
        regionNumber: position.regionNumber,
        slot: position.slot,
      },
    },
    create: {
      name: position.code,
      region: position.code,
      regionNumber: position.regionNumber,
      slot: position.slot,
      code: position.code,
      city: position.city,
      displayName: position.displayName,
      enabled: false,
      status: "PROVISIONING",
    },
    update: {
      name: position.code,
      region: position.code,
      code: position.code,
      city: position.city,
      displayName: position.displayName,
    },
    select: { id: true },
  });
}

async function main(): Promise<void> {
  const result = await seedRegionalPositions({
    upsertPosition,
    upsertOwnedRecipientList: async ({ instanceId, code, city }) => {
      await prisma.recipientList.upsert({
        where: { instanceId },
        create: {
          instanceId,
          name: `Lista ${code} — ${city}`,
          description: `Lista independente da posição regional ${code}.`,
        },
        update: {
          name: `Lista ${code} — ${city}`,
          description: `Lista independente da posição regional ${code}.`,
        },
      });
    },
  });
  console.info(`Seed concluído: ${result.positions} posições e ${result.lists} listas independentes.`);
}

void main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => prisma.$disconnect());
