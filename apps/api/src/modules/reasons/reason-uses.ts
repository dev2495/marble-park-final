/**
 * Every place where staff give a reason. The key is stored on the master and on each use, so never
 * rename one; add a new key instead. `start` is the list a new database begins with (the migration
 * 20261223150000 wrote the same rows); after that the Reasons screen is the truth.
 * A label starting with "*" asks for a note.
 */
export type ReasonUseInfo = { key: string; label: string; group: string; prefix: string; start: string[] };

export const REASON_GROUPS = ['Quotes and orders', 'Dispatch and returns', 'Stock', 'Buying', 'Money', 'Catalogue and customers'] as const;

export const REASON_USES: ReasonUseInfo[] = [
  { key: 'order_cancel', group: 'Quotes and orders', label: 'Order cancelled', prefix: 'OC', start: ['Customer changed their mind', 'Supplier cannot deliver', 'Price not agreed', 'Entered by mistake', 'Customer did not pay'] },
  { key: 'quote_cancel', group: 'Quotes and orders', label: 'Quote cancelled', prefix: 'QC', start: ['Replaced by a new quote', 'Entered by mistake', 'Customer asked to cancel'] },
  { key: 'quote_lost', group: 'Quotes and orders', label: 'Quote lost', prefix: 'QL', start: ['Price too high', 'Bought from another shop', 'Item not available', 'Project stopped', 'Customer not replying'] },
  { key: 'quote_close_rest', group: 'Quotes and orders', label: 'Rest of a quote closed', prefix: 'QR', start: ['Customer does not need the rest', 'Bought the rest elsewhere', 'Items not available'] },
  { key: 'price_refused', group: 'Quotes and orders', label: 'Low price refused', prefix: 'PR', start: ['Below our cost', 'Discount is too high', 'Ask the customer for more quantity', '*Send it again with changes'] },
  { key: 'price_approved', group: 'Quotes and orders', label: 'Low price approved', prefix: 'PA', start: ['Repeat customer', 'Large order', 'Matching another shop', 'Clearing old stock'] },
  { key: 'request_cancel', group: 'Quotes and orders', label: 'Quote request cancelled', prefix: 'RC', start: ['Customer not interested', 'Entered twice', 'Entered by mistake'] },
  { key: 'salesperson_change', group: 'Quotes and orders', label: 'Salesperson changed', prefix: 'SP', start: ['Salesperson on leave', 'Customer asked for this person', 'Wrong person was chosen', 'Salesperson has left'] },
  { key: 'line_reduce', group: 'Quotes and orders', label: 'Order quantity reduced', prefix: 'LR', start: ['Customer needs less', 'Item not available', 'Entered by mistake', 'Measured less after cutting'] },
  { key: 'line_increase', group: 'Quotes and orders', label: 'Order quantity increased', prefix: 'LI', start: ['Customer needs more', 'Extra for cutting', 'Entered too little'] },
  { key: 'stock_move', group: 'Quotes and orders', label: 'Held stock moved or released', prefix: 'SM', start: ['Other order is urgent', 'Customer is not ready to take it', 'Customer has not paid', 'Held on the wrong order'] },
  { key: 'complete_only', group: 'Quotes and orders', label: 'Complete delivery turned on or off', prefix: 'CO', start: ['Customer wants everything together', 'Site can take only one delivery', 'Customer agreed to part delivery', 'Some items are needed first'] },
  { key: 'charges_change', group: 'Quotes and orders', label: 'Freight or loading charge changed', prefix: 'FC', start: ['Rate agreed with the customer', 'Vehicle size changed', 'Customer will arrange transport', 'Entered by mistake'] },
  { key: 'part_send', group: 'Dispatch and returns', label: 'Part of a complete-only order sent', prefix: 'PS', start: ['Customer agreed to part delivery', 'Site needs these items first', 'Rest is delayed by the supplier'] },
  { key: 'mixed_shades', group: 'Dispatch and returns', label: 'Mixed shades sent', prefix: 'MX', start: ['Customer saw both and agreed', 'For different rooms', 'Shades look the same side by side'] },
  { key: 'slip_cancel', group: 'Dispatch and returns', label: 'Dispatch slip cancelled', prefix: 'SC', start: ['Vehicle did not come', 'Customer asked to wait', 'Wrong items on the slip', 'Goods came back to the godown'] },
  { key: 'delivery_failed', group: 'Dispatch and returns', label: 'Delivery failed', prefix: 'DF', start: ['Site was closed', 'Customer not reachable', 'Vehicle problem', 'Customer refused the goods', 'Wrong address'] },
  { key: 'delivery_short', group: 'Dispatch and returns', label: 'Not all delivered', prefix: 'DS', start: ['Broken on the way', 'Customer refused some pieces', 'Shade does not match', 'Wrong item loaded', 'No space at the site'] },
  { key: 'freight_change', group: 'Dispatch and returns', label: 'Freight differs from the rate', prefix: 'FT', start: ['Longer distance', 'Waiting or extra stop', 'Night or festival rate', 'Vehicle was bigger', 'Agreed on the phone'] },
  { key: 'trip_cost', group: 'Dispatch and returns', label: 'Extra cost on a trip', prefix: 'TP', start: ['Waiting', 'Toll or parking', 'Extra labour', 'Unloading at upper floor'] },
  { key: 'customer_return', group: 'Dispatch and returns', label: 'Goods returned by a customer', prefix: 'CR', start: ['Extra quantity left over', 'Broken on arrival', 'Shade does not match', 'Wrong item delivered', 'Customer changed their mind'] },
  { key: 'stock_count', group: 'Stock', label: 'Stock count difference', prefix: 'CT', start: ['Cutting wastage', 'Broken in the godown', 'Counted wrong earlier', 'Not entered earlier', 'Not found'] },
  { key: 'stock_adjust', group: 'Stock', label: 'Stock corrected', prefix: 'SA', start: ['Counted wrong earlier', 'Used in the showroom', 'Given as a sample', 'Wrong item was entered'] },
  { key: 'stock_damage', group: 'Stock', label: 'Damaged or scrapped', prefix: 'SD', start: ['Broken in the godown', 'Broken while loading', 'Water damage', 'Repaired and fit to sell'] },
  { key: 'stock_refused', group: 'Stock', label: 'Stock count or correction refused', prefix: 'SR', start: ['Count it again', 'Quantity looks wrong', '*More details are needed'] },
  { key: 'opening_stock', group: 'Stock', label: 'Opening stock exception', prefix: 'OS', start: ['Entered by mistake', 'File had wrong quantities', 'Old stock, cost not known'] },
  { key: 'period_reopen', group: 'Stock', label: 'Closed stock month opened again', prefix: 'SO', start: ['An entry was missed', 'A wrong entry must be corrected'] },
  { key: 'transfer_cancel', group: 'Stock', label: 'Stock transfer cancelled', prefix: 'TC', start: ['Entered by mistake', 'Goods are not needed there', 'Vehicle did not go'] },
  { key: 'sample_move', group: 'Stock', label: 'Display sample moved', prefix: 'DM', start: ['Display was changed', 'Sample is broken', 'Moved to another showroom', 'Design is discontinued'] },
  { key: 'label_print', group: 'Stock', label: 'Label printed again or cancelled', prefix: 'LP', start: ['Label was damaged', 'Printer problem', 'Wrong label was printed', 'New stock arrived'] },
  { key: 'po_cancel', group: 'Buying', label: 'Purchase order cancelled', prefix: 'PC', start: ['Supplier cannot deliver', 'Ordered from another supplier', 'Customer cancelled', 'Entered by mistake'] },
  { key: 'receipt_no_po', group: 'Buying', label: 'Goods received without an order', prefix: 'GN', start: ['Supplier sent extra', 'Bought locally', 'PO not raised in time', 'Free sample'] },
  { key: 'receipt_damage', group: 'Buying', label: 'Damaged when received', prefix: 'GD', start: ['Broken in transit', 'Bad packing', 'Factory defect', 'Broken while unloading'] },
  { key: 'receipt_correct', group: 'Buying', label: 'Goods receipt corrected', prefix: 'GC', start: ['Quantity was typed wrong', 'Wrong item was chosen', 'Entered twice', 'Freight bill came later'] },
  { key: 'cost_fix', group: 'Buying', label: 'Buying rate added or changed', prefix: 'BR', start: ['Supplier bill came later', 'Rate was typed wrong', 'Supplier gave a new rate'] },
  { key: 'supplier_return', group: 'Buying', label: 'Sent back to supplier', prefix: 'VR', start: ['Broken on arrival', 'Wrong item sent', 'Wrong shade', 'Extra quantity sent'] },
  { key: 'cash_not_received', group: 'Money', label: 'Cash not received', prefix: 'CN', start: ['Cash was not handed over', 'Amount is different', 'Entered twice', 'Customer paid another way'] },
  { key: 'payment_cancel', group: 'Money', label: 'Payment cancelled', prefix: 'PX', start: ['Entered twice', 'Cheque bounced', 'Wrong customer or order', 'Money did not come'] },
  { key: 'payment_correct', group: 'Money', label: 'Payment corrected', prefix: 'PE', start: ['Date was wrong', 'Amount was typed wrong', 'Reference was wrong', 'Wrong payment type was chosen'] },
  { key: 'invoice_cancel', group: 'Money', label: 'Invoice cancelled', prefix: 'IX', start: ['Wrong bill-to name', 'Wrong items or rate', 'Order was cancelled'] },
  { key: 'money_move', group: 'Money', label: 'Money refunded or moved', prefix: 'MM', start: ['Order was cancelled', 'Customer paid extra', 'Paid against the wrong order'] },
  { key: 'freight_cancel', group: 'Money', label: 'Freight payment cancelled', prefix: 'FX', start: ['Entered twice', 'Wrong transporter', 'Money was not paid'] },
  { key: 'credit_hold', group: 'Money', label: 'Customer credit stopped', prefix: 'CH', start: ['Old payment is pending', 'Cheque bounced', 'Over the credit limit'] },
  { key: 'price_change', group: 'Catalogue and customers', label: 'MRP changed', prefix: 'MR', start: ['New price list from the company', 'Price was typed wrong', 'Tax rate changed'] },
  { key: 'duplicate_customer', group: 'Catalogue and customers', label: 'Same-looking customer added', prefix: 'DC', start: ['Different person, same name', 'Family shares a phone number', 'Second business of the same person'] },
  { key: 'item_regular', group: 'Catalogue and customers', label: 'One-off item made regular', prefix: 'IR', start: ['We will stock it from now', 'Customers ask for it often'] },
  { key: 'target_cancel', group: 'Catalogue and customers', label: 'Sales target removed', prefix: 'TX', start: ['Entered by mistake', 'Target was changed', 'Salesperson has left'] },
];

const BY_KEY = new Map(REASON_USES.map((row) => [row.key, row]));
export const reasonUse = (key: string) => BY_KEY.get(key);
