import { Logger } from '@nestjs/common';
import type { ModuleRef } from '@nestjs/core';

/**
 * Tells the quotes that an item got its first price. The price is already saved, so a failure here is only logged:
 * the background worker fills the same quotes within a minute. Looked up at run time because quotes import products.
 */
export async function fillQuotesAfterPricing(moduleRef: ModuleRef | undefined, productIds: string[], actorUserId?: string) {
  if (!moduleRef || !productIds.length) return;
  try {
    const { QuotesService } = await import('../quotes/quotes.service');
    await moduleRef.get(QuotesService, { strict: false }).fillMissingPrices(productIds, actorUserId);
  } catch (error) { new Logger('QuotePriceFill').warn(`Quotes not filled yet: ${(error as Error).message}`); }
}
