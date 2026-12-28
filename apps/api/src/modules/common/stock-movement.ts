/** Stock ledger entry types: goods sent on a challan, and goods that came back from a customer or a failed delivery. */
export const SENT_TO_CUSTOMER = 'dispatch';
export const BACK_FROM_CUSTOMER = ['failed_delivery_return', 'part_delivery_return', 'part_delivery_damaged', 'return_available', 'return_damaged', 'return_inspection'];
/** Goods returned to the supplier, and goods the supplier refused and sent back to us. Neither is a sale. */
export const SENT_TO_SUPPLIER = 'supplier_return';
export const BACK_FROM_SUPPLIER = 'supplier_return_refused';
/** Stone lost in cutting, found by a stock count. */
export const CUTTING_WASTAGE = 'cutting_wastage';

const NAMES: Record<string, string> = {
  dispatch: 'Sent to customer', failed_delivery_return: 'Back from a failed delivery', part_delivery_return: 'Back from a part delivery', part_delivery_damaged: 'Back damaged from a delivery',
  return_available: 'Returned by customer', return_damaged: 'Returned damaged', return_inspection: 'Returned, on hold',
  supplier_return: 'Sent back to supplier', supplier_return_refused: 'Refused by supplier, back in stock', supplier_return_hold: 'Set aside for supplier', supplier_return_release: 'No longer set aside for supplier',
  cutting_wastage: 'Cutting wastage', stock_count: 'Stock count difference', opening_stock: 'Opening stock', grn_receipt: 'Goods received',
  reserve: 'Held for an order', release: 'Released from an order',
  transfer_out: 'Transfer sent', transfer_transit: 'Transfer on the way', transfer_transit_clear: 'Transfer arrived', transfer_in: 'Transfer received', transfer_damage: 'Damaged in transfer',
  adjustment_increase: 'Added by correction', adjustment_decrease: 'Removed by correction', adjustment_damage: 'Marked damaged', adjustment_damage_release: 'No longer damaged',
  adjustment_hold: 'Put on hold', adjustment_hold_release: 'Taken off hold', adjustment_scrap_damage: 'Damaged goods scrapped',
  display_issue: 'Moved to display', display_return: 'Back from display', excluded_location_hold: 'Held at a godown not for sale', excluded_location_release: 'Godown counts in stock again',
};

/** The name of a stock movement as staff read it. */
export function movementName(type: unknown): string {
  const key = String(type || '').trim().toLowerCase();
  if (NAMES[key]) return NAMES[key];
  const words = key.replaceAll('_', ' ');
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : 'Stock movement';
}
