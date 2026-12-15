import type { Prisma, PrismaClient } from "@/generated/prisma/client";

export type LedgerDatabase = PrismaClient | Prisma.TransactionClient;

// Batch execution owns the transaction. Standalone actions open their own.
export function inTransaction<T>(db: LedgerDatabase, work: (tx: Prisma.TransactionClient) => Promise<T>) {
  return "$transaction" in db ? db.$transaction(work, { timeout: 30000 }) : work(db);
}
