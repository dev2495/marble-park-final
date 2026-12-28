import { resolveStockLocationTx } from '../../src/modules/common/stock-posting';
import { isRetryableTransactionError } from '../../src/modules/common/serializable-retry';
import { OperationsService } from '../../src/modules/operations/operations.service';
import { ProcurementService } from '../../src/modules/procurement/procurement.service';

/** A write conflict must reach the retry, not be read as "that godown does not exist". */
describe('finding a stock location', () => {
  const conflict = Object.assign(new Error('Transaction failed due to a write conflict or a deadlock'), { code: 'P2034' });
  const finders: Array<[string, (tx: any) => Promise<any>]> = [
    ['posting', (tx) => resolveStockLocationTx(tx, 'L1')],
    ['operations', (tx) => (OperationsService.prototype as any).resolveStockLocationTx.call({}, tx, 'L1')],
    ['procurement', (tx) => (ProcurementService.prototype as any).resolveStockLocationTx.call({}, tx, 'L1')],
  ];
  it.each(finders)('%s: a database error passes through, a missing one is said plainly', async (_name, find) => {
    const failure = await find({ stockLocation: { findUnique: async () => { throw conflict; } } }).catch((error) => error);
    expect(isRetryableTransactionError(failure)).toBe(true);
    await expect(find({ stockLocation: { findUnique: async () => null } })).rejects.toThrow(/was not found/);
  });
});
