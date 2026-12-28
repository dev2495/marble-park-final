# Release notes: 29 November 2026

For the owner and the developer. Branch `notification-workspace`. Plan and approved decisions: `docs/PLAN_ORDER_FULFILMENT_RESERVATIONS_ONE_OFF_ITEMS_2026-11-28.md` (all 10 decisions taken as recommended). Staff summary: `docs/help/whats-new-29-nov-2026.html`. In-app help: Help Center, "What's new, 29 November 2026".

Tests: 36 suites, 306 tests, all passing (unit and integration, on a fresh test database). Every migration also applied cleanly to an empty database, and both production builds pass.

## 1. What changed, by area

### Stock reaching orders
- A waiting order now takes whatever is free, in part. 200 Box waiting and 100 Box received: it holds 100 Box and waits for 100 Box. Before, it got nothing until all 200 were free (the main cause of "inwarded but not reserved"). A damaged piece on the receipt could trigger it.
- Tiles sold by the box get whole boxes only (a part box is given only when it completes the order). This applies when a goods receipt fills an order and when an order is made. Items counted in pieces, and tiles that may be sold loose, can take any quantity.
- Order of filling (decision 2): the order the receipt was bought for (PO line, purchase need, waiting row), then orders that are owed stock, then the earliest promise date (no promise date last), then the oldest. It replaces "oldest first".
- Every stock gain uses this rule: goods receipt, manual GRN, count gain, opening stock, customer return, approved increase, transfer received, display piece back, failed delivery, and stock freed by a cancelled order, a reduced line or a release.
- A purchase need is marked `allocated` only when the order really holds the stock. Otherwise it stays `partial_received`. Pending Inward and the Procurement Demand tab show the new words: Not on a PO yet, On PO, not in yet, Goods in, order still waiting, Held for the order, Received as free stock, Closed (delivered), Cancelled. Rows can read "40 still to come / still to buy", "Order holds 100 BOX · waits 100 BOX" and "Last receipt GRN/…: given to SO/… (20 Box)".
- A part fill from stock that did not come on a need's own PO shrinks an open need that is not on a PO to what still waits. A need already on a PO keeps its quantity.
- "Reserve N now" on the order book and the order page (free stock while an order waits), and **Re-run stock allocation** on the order book (owner and admin). GraphQL: `waitingOrdersWithFreeStock`, `rerunStockAllocation`.
- Notifications: sales person gets "Part of a backorder reserved" or "Backorder item reserved"; Dispatch gets "Pending dispatch item ready". Both open the order page.

### Order page and order book
- New route `/dashboard/orders/[id]`: header, summary strip, lines (Ordered, Ready with lot and location, Picked, Sent, Delivered, Returned, Waiting with PO and ETA), tabs Dispatch, Supply, Money, History. History merges audit events, lot ledger rows, purchase needs and notifications. GraphQL: `salesOrderDetail`, `orderNextSteps`.
- The "Continue fulfilment" button is replaced by one next step per order (Pick N, Make challan, Send challan, Confirm delivery, Fix failed delivery, Raise PO, Collect ₹N, Complete). Links to `/dashboard/dispatch?order=<id>&action=pick|challan`.
- Order book totals and cards read per unit ("263 Box · 12 pc"), new filter Part ready. Dispatch register: Part ready status, per-unit chips, order filter (`dispatchQueue(salesOrderId)`), order numbers link to the order page.
- Order numbers in Pending Inward, the quote's order list, the direct order result and notifications open the order page.

### Move, release, reduce, deliver complete
- `moveOrderStock`, `releaseOrderStock`, `reduceOrderLine`, `setOrderDeliverComplete`, `orderStockHolders`, `orderLinesWaitingFor`, `orderStockPositions`, `orderBatchWarnings`. Each change is one Serializable transaction with an idempotency key, a required reason, an audit event on each order and notifications (first order's sales person, the other order's sales person, the owner). Only stock not on an open pick list moves. The same lots move. The order that gave up stock is owed it: a new waiting row marked `owed` with its own purchase need, filled first.
- Reduce: waiting quantity first (ordinary before owed), then held stock goes to the shelf and to other waiting orders. Refused below what is sent and once an invoice covers the line. The order value, line, quote ordered quantity and payment status follow; an order with nothing left to send becomes dispatched or delivered.
- "Take N from SO/…" on Direct sales order and in the quote order drawer: `takeFrom` and `takeFromReason` on the create-order inputs, applied in the same transaction as the new order.
- Deliver complete only (`SalesOrder.deliverComplete`): set on the new order or later on the order page. A challan is refused when it would leave part of the order behind: stock still waiting, or stock held for the order at this pick's godown that this challan does not carry. Stock held at another godown counts as covered. The owner or admin can override with a reason (`overrideDeliverComplete`); every override is in the order's History.
- Batch warning (decision 6): a pick list, challan or order line made of two or more lots shows a warning. Never blocks.
- "Held for (not picked yet)" on an Inventory row, read-only, for the stores role and everyone who can see orders.

### One-off items
- `Product.lifecycle` = `regular` or `one_off`. Auto code `OO-<yymm>-<serial>`.
- Quick add from a quote (button "New SKU", switch "One-off item (won't be restocked)"), tiles allowed with size, pieces per box, sq ft per box and MRP per sq ft or per box. Created with no stock; stores get a notification and a Follow-up row. Sales staff may add a one-off; a regular QA- quick add still needs the Quick add new SKUs right and still refuses tiles.
- Manual GRN: "New one-off item" creates the item, lot and stock in one receipt.
- A one-off tile is sold in whole boxes, exactly like a Tile Master tile (never loose pieces).
- After the first inward, an order for more than is left is refused ("Only 12 Box left … will not be restocked"). "Supplier can get more" (owner, admin, sales manager) calls `makeProductRegular`. Before the first inward an order may be placed and waits.
- No low-stock alerts, no reorder suggestions, hidden from the public catalogue, share links and customer links. Search shows "One-off · 12 Box left".
- Sold-out one-offs (inwarded, nothing on hand, nothing open on them) are archived by the worker job `one_off_sweep`, once a minute. Make regular brings an archived item back.

### Bill-to (company billing)
- New table `CustomerBillingProfile` (billing names per customer, GSTIN, default, archived). `billTo` copy on `Quote`, `SalesOrder` and `SalesInvoice`. Empty means the customer, exactly as before. Shared helper `documentParty()` in `packages/pricing-contract/document-party`, used by the API, the GST split and every PDF script.
- UI: Customers, "Billing names (company, GSTIN)"; "Bill to" on the quote, the quote order drawer and Direct sales order (default name preselected on new documents); "Bill to · Change" on the order page until the first non-void invoice (`setSalesOrderBillTo`, right `orders.amend`). The invoice freezes a copy when posted.
- GSTIN is format-checked and the state is read from it. With **Show GST split on invoices** on, the place of supply follows the bill-to: same state as the shop gives CGST and SGST, another state gives IGST.
- PDFs: quote (priced header, selection cover and compact), sales order ("Order to"), invoice ("Bill to", "Ship to", Place of supply), delivery challan (consignee is the person, small "Billed to"), payment receipt ("Received from <company> (<person>)"), customer statement ("Billed as" column when needed). Lists and global search show and find "Company · Customer".

### Selection quote cover
- `AppSetting.selectionCoverImage`, default `/brand/showroom-front.jpg`. Settings, Quotation defaults, "Selection quote cover photo" (Upload photo, Use showroom photo). Photo order: the quote's own cover, the customer's cover, the Settings photo, the showroom photo. 5 or more items: cover band (logo moves beside the tagline). 1 to 4 items: banner across the top of page 1. Priced quotes and other PDFs are unchanged.

### Screens
- Inventory search box on its own row. Search boxes on Orders, Quotes, Documents and Procurement keep a 16 rem minimum and the filters wrap.

## 2. Migration

Name: `20261129100000_fulfilment_billto_oneoff` (`apps/api/prisma/migrations/20261129100000_fulfilment_billto_oneoff/migration.sql`).

All additive, written with `IF NOT EXISTS` so it is safe to run again:
- `AppSetting.selectionCoverImage` text, default `/brand/showroom-front.jpg`.
- `Product.lifecycle` text, default `regular`, index `(lifecycle, status)`.
- `Reservation.owed` boolean default false, `Reservation.metadata` jsonb default `{}`.
- New table `CustomerBillingProfile` with indexes and a foreign key to `Customer`.
- `Quote.billTo`, `SalesOrder.billTo`, `SalesInvoice.billTo` (jsonb, null), `SalesOrder.deliverComplete` boolean default false.
- **Back-fill:** every existing `SalesInvoice` with no `billTo` gets a frozen copy of its customer's name, GSTIN, address, city, state, contact name and mobile (`source: customer_at_migration`). A later rename of a customer can then no longer change an invoice already issued. Only invoices with no copy are touched, so a re-run changes nothing.

No data is removed or rewritten otherwise.

## 3. New permissions

Both are in the group "Fulfilment & money" and marked high risk.

| Key | Label | Allows | Default roles |
|---|---|---|---|
| `reservations.move` | Move or release held stock | Move held stock to another order, release it to the shelf, "Take N from SO/…" | admin, owner, sales_manager |
| `orders.amend` | Change an order after it is placed | Reduce or cancel one line, change the bill-to before the first invoice, set deliver complete only | admin, owner, sales_manager |

Per-user overrides in Users work as for any other right. Overriding a deliver-complete refusal on a challan is for the owner and admin roles only (not a permission).

## 4. After deploy

1. The deploy runs `prisma migrate deploy` (applies the migration above).
2. The owner (or admin) opens Orders, presses **Re-run stock allocation**, then **Re-run allocation**. It reserves free stock to every order left waiting, by the new rule, and does not move stock already reserved. **Copy the message it shows: it lists which orders received stock.** (This is the repair for causes seen on SO/2026/0040.)
3. The owner replaces the 588 × 390 stand-in showroom photo: Settings, Quotation defaults, Selection quote cover photo, Upload photo (at least 2400 px wide), Save settings.
4. Optional: download one selection quote with 1 to 4 items and one with 5 or more, to check the photo.

## 4a. Read-only checks

Count of the old holds (open decision 2 in section 5):

```sql
select count(*) as old_holds_without_order_line
from "Reservation" r
join "SalesOrder" so on so.id = r."salesOrderId"
where r.status in ('reserved', 'backordered')
  and r."salesOrderLineId" is null
  and lower(so.status) not in ('cancelled', 'closed', 'void', 'delivered');
```

To see them, replace `count(*)` with `so."orderNumber", r.status, r.quantity, r."productId", r."createdAt"` and add `order by r."createdAt"`.

## 5. Decisions still open

1. **Floor price for quick-added `QA-` and one-off `OO-` items.** They are created with no floor price, and an empty floor never triggers owner approval, so a salesperson can quote them at any rate. The Follow-up queue lists "Floor price". Options: require a floor when the item is quick-added, default the floor to the NRP, or leave it to the owner to fill in from the Follow-up queue.
2. **Cleaning up old holds with no order line.** A few very old reservations (status `reserved` or `backordered`, no `salesOrderLineId`) are released only by Cancel order, because Move, Release and Reduce work by order line. Run the query in 4a to count them, then decide whether to release them by script.

## 6. Known limitations

- The two items above.
- **Re-run stock allocation** is a button for the owner and admin on the order book. The API also accepts anyone with the Inventory management right, but the stores role cannot open the order book, so it has no button.
- CGST, SGST and IGST show on invoices only when **Show GST split on invoices** is on (off by default; ask the accountant). The company name and GSTIN print either way.
- The showroom photo is a 588 × 390 stand-in until replaced.
- The user guide PDF (`apps/web/public/help/Marble-Park-ERP-User-Guide.pdf`, and the copy under `reports/`) was **not regenerated** for this release because Python `reportlab` is not installed here. The in-app Help Center, `user-guide.html` and `guide-data.json` are current. To regenerate: install `reportlab` and `Pillow`, then run `python3 scripts/build-user-guide-pdf.py`.
- Help screenshots: only the order and one-off screens were refreshed. The older `pending-inward.png` in the Pending Inward guide is from an earlier design.
- Moving held stock is done on the order page. The Held for list on Inventory is read-only.
- Pending Inward and Procurement still count in pieces for tiles (Needed, Received); the "Order holds … waits …" line reads in the order's unit.
- Deliver complete only treats stock held at another godown as covered, so an order with stock in two godowns can leave in two challans (one per godown) without an override. A challan that leaves behind stock held at its own godown, or anything still waiting, needs the owner.
