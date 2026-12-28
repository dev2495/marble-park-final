'use strict';
// Opens the database for the scripts, with the same settings, rounding of decimal numbers and conflict code
// as the API. The reasons are written in apps/api/src/modules/prisma/create-prisma-client.ts; keep the two alike.
const { PrismaClient } = require('@prisma/client');
const { PrismaPg } = require('@prisma/adapter-pg');

try { process.loadEnvFile(); } catch { /* no .env file here */ }

function tidy(value) {
  if (typeof value === 'number') return Number.isInteger(value) || !Number.isFinite(value) ? value : Number(value.toPrecision(16));
  return Array.isArray(value) ? value.map(tidy) : value;
}

function named(error) {
  if (error?.cause?.kind === 'TransactionWriteConflict' && !error.code) error.code = 'P2034';
  return error;
}

function tidyNumbers(connection) {
  const { queryRaw, executeRaw, startTransaction } = connection;
  connection.queryRaw = async (query) => {
    const result = await queryRaw.call(connection, { ...query, args: query.args.map(tidy) });
    return { ...result, rows: result.rows.map((row) => row.map(tidy)) };
  };
  connection.executeRaw = async (query) => {
    try { return await executeRaw.call(connection, { ...query, args: query.args.map(tidy) }); } catch (error) { throw named(error); }
  };
  if (startTransaction) {
    connection.startTransaction = async (isolationLevel) => tidyNumbers(await startTransaction.call(connection, isolationLevel));
  }
  return connection;
}

class TidyPrismaPg extends PrismaPg {
  async connect() {
    return tidyNumbers(await super.connect());
  }
}

function createPrismaClient(connectionString = process.env.DATABASE_URL) {
  if (!connectionString) throw new Error('DATABASE_URL is not set');
  const options = new URL(connectionString).searchParams;
  const adapter = new TidyPrismaPg(
    {
      connectionString,
      max: Number(options.get('connection_limit')) || 10,
      connectionTimeoutMillis: 10_000,
      idleTimeoutMillis: 300_000,
    },
    { schema: options.get('schema') || 'public' },
  );
  return new PrismaClient({ adapter });
}

module.exports = { createPrismaClient };
