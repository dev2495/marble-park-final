import { readFileSync } from 'fs';
import { join } from 'path';
import { COST_KEYS, QUANTITY_KEYS } from '../../src/modules/common/stone-view';

/**
 * Stone is stocked in hundredths of a sq ft, and stoneView turns the columns on its two lists into sq ft. A new
 * stock or cost column that is on neither list would show a stone figure 100 times too large or too small.
 * If this fails for a column you added, put it on the right list, or below with the reason it does not belong.
 */
const NOT_STOCK_UNITS: Record<string, string> = {
  'PurchaseOrderLine.enteredUnitCost': 'the rate as the buyer typed it, already per sq ft',
  'QuoteLine.closedQuantity': 'selling units',
  'SalesOrderLine.backorderedQuantity': 'selling units',
  'ProductVendor.minOrderQty': 'not shown anywhere',
  'ProductVendor.lastCost': 'not shown anywhere',
  'ReorderPolicy.minQuantity': 'not shown anywhere; reports read it in stock units',
  'ReorderPolicy.maxQuantity': 'not shown anywhere',
  'DispatchLine.cameBackGood': 'the dispatch desk works in stock units and carries the text beside them',
  'DispatchLine.cameBackDamaged': 'the dispatch desk works in stock units and carries the text beside them',
  'StockBooking.oldQuantity': 'kept in stock units and never sent; screens and the sheet get oldQuantityText',
};

describe('every stock and cost column is known to stoneView', () => {
  const schema = readFileSync(join(__dirname, '../../prisma/schema.prisma'), 'utf8');
  const columns = Array.from(schema.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm))
    .filter(([, , body]) => /\b(productId|lotId|inventoryLotId)\b/.test(body))
    .flatMap(([, model, body]) => Array.from(body.matchAll(/^\s+(\w+)\s+(?:Int|Float|Decimal)\b/gm), ([, column]) => ({ model, column })));
  const missing = (pattern: RegExp, known: Set<string>) => columns
    .filter(({ model, column }) => pattern.test(column) && !known.has(column) && !NOT_STOCK_UNITS[`${model}.${column}`])
    .map(({ model, column }) => `${model}.${column}`);

  it('finds the stock columns in the schema', () => {
    expect(columns.length).toBeGreaterThan(100);
    expect(columns.some(({ model, column }) => model === 'InventoryBalance' && column === 'onHand')).toBe(true);
  });
  it('quantities', () => {
    expect(missing(/quantity|qty|onHand|available|reserved|damaged|^hold$|delta|threshold|reorderPoint|cameBack/i, QUANTITY_KEYS)).toEqual([]);
  });
  it('costs of one unit', () => {
    expect(missing(/cost$|costSnapshot$/i, COST_KEYS)).toEqual([]);
  });
});
