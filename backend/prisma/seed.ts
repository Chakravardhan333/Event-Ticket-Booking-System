import { PrismaClient } from "@prisma/client";
import { seedEvents } from "../src/seedEvents";

const prisma = new PrismaClient();
seedEvents(prisma)
  .catch((error: unknown) => {
    console.error("Failed to seed sample events", error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
