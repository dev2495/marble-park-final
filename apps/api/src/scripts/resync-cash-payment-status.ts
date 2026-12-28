// One-off / any-time: make every live cash order's stored paymentStatus match its money reading.
// The API also does this at every start. Idempotent; prints what it changed.
//   Production (docker compose, in deploy/aws):
//     docker compose --env-file .env exec -T api node apps/api/dist/src/scripts/resync-cash-payment-status.js
//   Local:  cd apps/api && DATABASE_URL=... npx tsx src/scripts/resync-cash-payment-status.ts
import { PrismaClient } from '@prisma/client';
import { prismaAdapter } from '../modules/prisma/create-prisma-client';
import { resyncCashPaymentStatuses } from '../modules/receivables/order-money';

async function main() {
  const prisma = new PrismaClient({ adapter: prismaAdapter() });
  try {
    const result = await resyncCashPaymentStatuses(prisma);
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
