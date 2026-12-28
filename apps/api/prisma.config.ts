import { defineConfig } from 'prisma/config';

// Prisma 7 no longer reads .env by itself. In production the address comes from the container.
try { process.loadEnvFile(); } catch { /* no .env file here */ }

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations', seed: 'tsx prisma/seed.ts' },
  // Empty is fine for "prisma generate" (image build, CI); migrate asks for a real address itself.
  datasource: { url: process.env.DATABASE_URL ?? '' },
});
