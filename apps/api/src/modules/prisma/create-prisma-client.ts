import { Logger } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';

/**
 * Prisma 5 kept 16 digits of every decimal number (Float) it saved or read, so 0.1 + 0.2 came back as 0.3.
 * Prisma 7 passes all 17 through: 0.30000000000000004. Stock and money columns here are Floats, and rules
 * such as "paid is at least the total" were written for the tidy figures, so the same rounding is kept here,
 * at the one point every statement passes, inside and outside a transaction.
 */
export function tidy(value: unknown): unknown {
  if (typeof value === 'number') return Number.isInteger(value) || !Number.isFinite(value) ? value : Number(value.toPrecision(16));
  return Array.isArray(value) ? value.map(tidy) : value;
}

/**
 * Two people saving related rows at the same moment: Postgres often says so only at COMMIT, and Prisma 7
 * gives that error no code. With the code it had before, the save is tried again as it should be.
 */
function named(error: any) {
  if (error?.cause?.kind === 'TransactionWriteConflict' && !error.code) error.code = 'P2034';
  return error;
}

const SLOW_QUERY_MS = Number(process.env.SLOW_QUERY_MS) || 1000;
const slowLog = new Logger('SlowQuery');

/** Notes a statement that took long, wait for a free connection included. Only its text: the values can hold customer details. */
async function timed<T>(query: any, run: () => Promise<T>): Promise<T> {
  const start = performance.now();
  try { return await run(); } finally {
    const ms = Math.round(performance.now() - start);
    if (ms >= SLOW_QUERY_MS) slowLog.warn(`${ms} ms: ${String(query?.sql || '').replace(/\s+/g, ' ').replace(/\$\d+(,\$\d+)+/g, '$...').slice(0, 600)}`);
  }
}

function tidyNumbers(connection: any) {
  const { queryRaw, executeRaw, startTransaction } = connection;
  connection.queryRaw = async (query: any) => {
    const result = await timed<any>(query, () => queryRaw.call(connection, { ...query, args: query.args.map(tidy) }));
    return { ...result, rows: result.rows.map((row: unknown[]) => row.map(tidy)) };
  };
  connection.executeRaw = async (query: any) => {
    try { return await timed(query, () => executeRaw.call(connection, { ...query, args: query.args.map(tidy) })); } catch (error) { throw named(error); }
  };
  if (startTransaction) {
    connection.startTransaction = async (isolationLevel: any) => tidyNumbers(await startTransaction.call(connection, isolationLevel));
  }
  return connection;
}

class TidyPrismaPg extends PrismaPg {
  async connect() {
    return tidyNumbers(await super.connect());
  }
}

/**
 * Database connection settings for the Prisma client. Prisma 7 talks to Postgres through the `pg` driver,
 * whose own defaults differ from what this app ran on: it waits for ever for a free connection and drops
 * idle ones after 10 seconds. These keep the earlier behaviour.
 * scripts/lib/prisma-client.cjs is the same thing for the plain Node scripts; keep the two alike.
 */
export function prismaAdapter(connectionString = process.env.DATABASE_URL): PrismaPg {
  if (!connectionString) throw new Error('DATABASE_URL is not set');
  const options = new URL(connectionString).searchParams;
  return new TidyPrismaPg(
    {
      connectionString,
      max: Number(options.get('connection_limit')) || 10,
      connectionTimeoutMillis: 10_000,
      idleTimeoutMillis: 300_000,
      // One stuck statement or forgotten transaction must not hold a connection, or its locks, for ever.
      // The longest transaction here, a month close, is allowed 120 seconds.
      statement_timeout: Number(process.env.DB_STATEMENT_TIMEOUT_MS) || 60_000,
      idle_in_transaction_session_timeout: 150_000,
    },
    { schema: options.get('schema') || 'public' },
  );
}
