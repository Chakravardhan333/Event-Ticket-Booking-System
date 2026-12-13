import "dotenv/config";
import bcrypt from "bcrypt";
import { PrismaClient } from "@prisma/client";
import { createApp } from "./app";

async function startServer(): Promise<void> {
  const prisma = new PrismaClient();
  await prisma.$connect();

  const adminEmail = process.env.KATA_ADMIN_EMAIL?.trim().toLowerCase();
  const adminPassword = process.env.KATA_ADMIN_PASSWORD;
  if (adminEmail && adminPassword) {
    await prisma.user.upsert({
      where: { email: adminEmail },
      create: {
        name: "Event Admin",
        email: adminEmail,
        passwordHash: await bcrypt.hash(adminPassword, 12),
        role: "admin",
      },
      update: { role: "admin" },
    });
  } else if (adminEmail || adminPassword) {
    throw new Error("Set both KATA_ADMIN_EMAIL and KATA_ADMIN_PASSWORD to bootstrap an administrator");
  }

  const port = Number(process.env.PORT ?? 8000);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error("PORT must be a valid TCP port");
  }
  const app = createApp(prisma);
  const server = app.listen(port, () => {
    console.log(`Event booking API listening on http://localhost:${port}`);
  });

  const shutdown = (): void => {
    server.close(() => {
      void prisma.$disconnect();
    });
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

startServer().catch((error: unknown) => {
  console.error("Failed to start event booking API", error);
  process.exitCode = 1;
});
