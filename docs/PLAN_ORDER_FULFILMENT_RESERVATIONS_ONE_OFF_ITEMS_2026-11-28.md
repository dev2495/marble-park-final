# Review and plan: order fulfilment, reservations, partial inward and dispatch, moving stock between orders, one-off items

Date: 28 Nov 2026, updated 29 Nov 2026 · Branch: `notification-workspace` · Status: **review and plan for approval, nothing built yet**

Added on 29 Nov: showroom photo on selection quotes (section 9), the Inventory search box overlap (section 10), and quotes and orders in a customer's company name (section 11).

Everything below was traced in the code, not guessed. File references point to the line where the rule lives.

---

## The short answer

| You asked | What the system does today | Verdict |
|---|---|---|
| Customer ordered, goods were inwarded, but the order still shows nothing reserved | Incoming stock is given to a waiting order **only if it covers that order's whole waiting quantity**. 200 waiting, 100 (or 199) arrive: the order gets **0**. The stock sits free on the shelf. | **Bug in the rule.** Main cause of what you saw. |
| What is the big "Continue fulfilment" button? | A plain link to the whole Dispatch screen. It does not open this order and does not say what the next step is. | **Misleading.** Replace with a real next step. |
| Partial dispatch (200 ordered, 100 came in, send 100) | Partial picks, partial challans, several challans per order and several items per challan all **work**, but only for stock that is reserved. Because of the rule above, the 100 never gets reserved, so it cannot be sent. | **Works once the rule is fixed.** |
| 200 ordered, 50 in stock: reserve 50, order the rest, send 50 now | **Already works.** At order time the system reserves what is free, records the rest as waiting, and creates a purchase need for the rest. | **Exists.** Only visibility is poor. |
| Take 20 of the 50 held for customer A and give it to new customer B | **Not possible.** The only way to free held stock is to cancel A's whole order. | **Missing. Must be built with guard rails.** |
| One page per order showing everything, with history | **There is no order page.** `/dashboard/orders` is a list; there is no `/dashboard/orders/[id]`. The data exists, spread over nine tables. | **Missing. Build it.** |
| Items that came in once and will never come again: quote and sell without a "proper" SKU | Every quote row must be a Product Master item. "Quick add SKU" exists in the quote, but it refuses tiles and has no "one-off" idea. | **Make it a light "one-off item", not a free-text line.** Reasons in section 7. |
| Showroom photo on page 1 of selection quotes (no prices) | Selection quotes with 5+ items have a cover page whose photo is grey unless staff upload one per quote. Selection quotes with 1–4 items have no cover at all. | **Add as the default cover**, plus a banner on the short layout. Section 9. |
| Search icon overlapping the filters on Inventory | The filter row is wider than the screen, so the search box is squeezed to nothing and its icon spills over "All categories". | **Layout bug. Small fix.** Section 10. |
| Quote and order in the customer's company name, while he stays the customer | Every document prints the customer's own name, read live. There is nowhere to put a different "bill to" name or its GSTIN. | **Add a "Bill to" party per quote and order, frozen on the invoice.** Not a plain name edit: the company's GSTIN and state decide CGST+SGST or IGST. Section 11. |

---

## 1. How an order moves through stock today

| Step | What happens | Where |
|---|---|---|
| Order created (from quote or direct) | For each line: reserve `min(ordered, free stock)`; the rest becomes a **backordered** reservation | `apps/api/src/modules/quotes/quotes.service.ts:3256` |
| Shortage | One purchase need per backordered reservation, shown on Pending inward | `quotes.service.ts:3316` |
| PO raised and goods received (GRN) | Goods go into a new lot as **free stock**, then "fill waiting orders" runs for that item | `apps/api/src/modules/procurement/procurement.service.ts:1882`, `:1904` |
| Fill waiting orders | Oldest waiting order first; **skip any order whose waiting quantity is bigger than the free stock** | `apps/api/src/modules/common/backorder-fill.ts:67` |
| Pick list | Built only from **reserved** lots at one location | `apps/api/src/modules/dispatch/dispatch.service.ts:597` |
| Challan | From a packed pick. Part quantities allowed; the rest of the pick stays for the next challan | `dispatch.service.ts:783` |
| Dispatch, delivery, returns, cancel | Consume the reserved lots, update the order line, close the job | `dispatch.service.ts:1486`, `quotes.service.ts:2452` |

Stock counts in base units (pieces for a boxed tile). Order lines count selling units (boxes).

---

## 2. Why "ordered, inward done, still not allocated"

These are the causes, most likely first. Each can be confirmed on the live database with the read-only queries in the appendix.

### Cause A: a backorder is filled whole or not at all (main cause)

`backorder-fill.ts:67`: `if (quantity > free) continue;`

- SO/2026/0040 line 1 waits for 200 Box. If anything less than 200 Box of usable stock arrives, the order gets **nothing**.
- **Damaged pieces count against it.** Usable stock is `on hand − reserved − damaged − hold`. So 200 Box received with even one piece marked damaged leaves 199 Box + some pieces usable. That is less than 200 Box, so the order gets 0. This is the most likely real-world trigger.
- A supplier sending in two trucks has the same effect: neither truck alone covers 200, so nothing is reserved after either one. (After the second truck the total does cover it, unless a damaged piece or another order took some.)
- Meanwhile the stock shows as **free**. The next direct order or walk-in for that item takes it, and the waiting customer falls further behind.

### Cause B: the stock goes to the oldest waiting order, not the order it was bought for

A PO raised from SO/0040's purchase need is received as plain stock. "Fill waiting orders" then gives it to the **oldest** order waiting for that item, which may be a different customer. Nothing links the receipt back to the order that caused the purchase (the PO line has `purchaseDemandId`, the need has `sourceReservationId`, but the fill ignores both).

### Cause C: the Pending inward screen says "received" while the order still waits

On receipt, the purchase need is set to `received` / `partial_received` based on quantity alone (`procurement.service.ts:1154`). It does not check whether the order actually got the stock. So Pending inward shows **"Received, waiting to dispatch"** while the order book shows **"Pending inward"**. Staff then believe it is handled.

### Cause D: smaller things that also block a fill

- **Wrong item.** The inward was posted to a different SKU (a duplicate, or a QA- quick-added copy). Waiting orders match on the exact item.
- **Location.** The GRN went to a location that is inactive, in transit, or marked "exclude from available stock". That stock is never offered to orders.
- **Legacy rows.** A backorder with no order line is skipped silently (`backorder-fill.ts:65`).

### Fix for causes A to D (Phase 1 below)

- Fill **partially**: give a waiting order whatever is free, in whole boxes for tiles.
- Give a receipt **first to the order whose purchase need it was bought for**, then by the priority rule in section 5.
- Set the purchase need to `allocated` only when the order really holds the stock. Show "Received, given to SO/2026/0031" when it went elsewhere.
- A one-time **repair run** after release: fill every waiting order that has free stock sitting on the shelf. That also fixes SO/2026/0040 if Cause A is what happened.
- A "**Free stock, order waiting**" warning on the order book and inventory, so this can never sit unnoticed again.

---

## 3. The "Continue fulfilment" button

`apps/web/src/app/dashboard/orders/page.tsx:237-238`:

- "Resolve inward" links to `/dashboard/pending-inward`. "View account" is shown for delivered orders. **Every other state**, including fully dispatched, shows "Continue fulfilment", which links to `/dashboard/dispatch`.
- It does not open this order or filter by it, although the dispatch page already accepts `?search=` (`dispatch/page.tsx:115`). Staff land on the whole warehouse register and must search again.
- It is red, large and identical on every row, so it carries no information.

**Replace it with one order-specific next step**, worked out on the server:

| Order state | Button | Goes to |
|---|---|---|
| Has reserved stock not yet picked | **Pick 63 Box** | Dispatch, filtered to this order, with the pick dialog open |
| Picked or packed, not on a challan | **Make challan** | Same, challan dialog open |
| Challan out, not delivered | **Confirm delivery** | Challan |
| Only waiting, no PO yet (buyer role) | **Raise PO** | Procurement, filtered to these needs |
| Only waiting, on a PO | No button. Text: "Waiting: PO/2026/0012, ETA 2 Dec" | — |
| Delivered with money due | **Collect ₹36,659** | Customer account |
| Free stock on shelf while this order waits | **Reserve 100 Box now** (warning colour) | Runs the fill for this order |

Every row also gets **Open order** to the new order page (section 6).

Also on the order book:

- **"329 left to dispatch units" adds boxes, pieces and sets together**, so the number means nothing (`quotes.service.ts:1906-1917`). Show it per unit ("263 Box · 12 pc") or as lines ("3 of 5 lines ready").
- "Reserved / ready 63 / 63" shows the same number twice for every catalogue item. Show **Ready 63 Box · Waiting 200 Box (PO/2026/0012)** instead.
- In the dispatch register, a line with 50 reserved and 150 waiting is labelled **"Pending inward"** because waiting is checked before ready (`dispatch.service.ts:428`). Staff think nothing can go. Label it **"Part ready: 50 can go now"**.

---

## 4. Partial inward and partial dispatch

### What already works (keep it)

- Reserve part at order time, wait for the rest, raise a PO for the rest.
- Pick less than reserved, pack less than picked. A challan for part of a pick leaves the rest for the next challan (`dispatch.service.ts:878`, covered by test "a part challan leaves the rest of the pick for the next challan").
- One challan can carry several items. One order can have many challans.
- Failed delivery brings stock back to the same order line. Cancelling a challan before it leaves puts the pick back.

### What blocks it

1. **Cause A above.** After a partial inward nothing is reserved, so nothing can be picked. This is the whole reason partial dispatch "doesn't work" in practice.
2. **One pick list per location.** If an order's stock sits in two godowns, that is two picks and two challans. That is correct for a warehouse, but the screen must say "This order's stock is at Main (40 Box) and Godown 2 (23 Box)".
3. **Tiles and shade batches.** Partial fills from two receipts put two lots on one order line. Different lots can differ in shade or calibre, which is a real complaint risk on a floor. The lots and their shade and calibre are already recorded. **Decision 6.**
4. **Loose pieces locked for tiles.** Reservation is in pieces: an order for 60 Box (600 pc) with 503 pieces free at 10 per box reserves 50 Box + 3 pc (`quotes.service.ts:3256`). The 3 pieces cannot be dispatched (full-box rule) and nobody else can use them. Reserve whole boxes only, unless the item allows loose.

---

## 5. Taking held stock from one order and giving it to another

### Critique first

This is a real business need (counter sale today, project delivery next week), but it is the most dangerous operation in the request:

- Customer A may have **paid an advance** and has a **promise date**. Moving their stock quietly breaks that promise. A finds out at delivery.
- If any salesperson can do it, holds stop meaning anything. People will take stock for their own customers.
- Stock that is already **picked, packed or on a challan** is physically set aside. Moving it in software while it sits on the packing table guarantees a wrong dispatch.

So it must be possible and easy, but **never silent**.

### Rules

- Only **owner and sales manager** (new permission `reservations.move`, given to those roles by default). **Decision 1.**
- A reason is required and shown to A's salesperson.
- Only stock that is **reserved and not on an open pick** can move. The dialog says: "40 Box can move. 23 Box are on pick PK/2026/0031; cancel that pick first."
- A's line goes back to **waiting** for the moved quantity, marked **owed**. Owed lines get the **next** incoming stock first. The purchase need for A grows by the same amount.
- A's salesperson and the owner get a notification: "20 Box of MP-T-300300-005 moved from SO/2026/0040 to SO/2026/0051 by Pranjal. Reason: … SO/2026/0040 promise date 27/11 is now at risk."
- One database transaction. The same lots move (no new FIFO pick), so the lot, shade and location stay what they were. Ledger rows record the move out and in; on-hand and reserved totals do not change.
- Full audit entry on **both** orders.

### Where it appears in the UI

1. **Order page, on the line:** menu **Move stock to another order** (search order, quantity, reason) and **Release to free stock** (reason).
2. **Direct order / quote → order, when an item is short:** next to the item: "Free: 0 · Held for other orders: 50 Box. SO/2026/0040 Best Paper Mills (promise 27/11) 50 Box". Button **Take 20 from SO/2026/0040** (only for allowed roles). The new order is created with those 20 reserved, in the same transaction.
3. **Inventory item page:** "Held for" list with the same Move action.

### Priority when stock comes in (replaces "oldest first")

1. The order the receipt was bought for (PO line → purchase need → order).
2. Owed lines (stock was taken from them).
3. Earliest promise date.
4. Oldest order.

Fill partially, whole boxes for tiles. **Decision 2.**

### Also needed for "all reserve and release flows"

- **Reduce quantity or cancel one line** of an order. Today only the whole order can be cancelled: apart from creating an order, `cancelSalesOrder` (`quotes.resolver.ts:549`) is the only operation that changes one. Reducing a line releases its stock or reduces its waiting quantity. If the shortage is already on a PO, that quantity arrives as free stock and the screen says so. The order total changes, so this is **blocked once an invoice exists** for that line. Same roles as cancel order.
- **Reserve now** on a line, for the case where stock is free but the order is waiting (the repair in section 2, per order).

---

## 6. The order page `/dashboard/orders/[id]`

Nothing exists today. The API already has `salesOrder(id)` (`quotes.resolver.ts:612`).

**Header:** order number, customer, quote link, status, promise date, payment mode, advance, value, due. One next-step button (section 3). Cancel order.

**Lines.** One row per order line, in the line's own unit (Box for tiles, with pieces beside it):

| Item | Ordered | Ready (lot · location) | Picked | Sent | Delivered | Returned | Waiting (PO · ETA) | Actions |
|---|---|---|---|---|---|---|---|---|
| MP-T-300300-005 | 63 Box | 63 Box (GRN/2026/0041-002 · Main) | 0 | 0 | 0 | 0 | — | Pick · Move · Release · Reduce |
| MP-T-300300-004 | 200 Box | 0 | 0 | 0 | 0 | 0 | 200 Box (PO/2026/0012 · 2 Dec) | Reserve now (if free) · Reduce |

**Tabs:**

- **Dispatch:** pick lists, challans (each with its own lines), delivery proof, failed deliveries, returns.
- **Supply:** purchase needs → PO → GRN, received against each, and where each receipt went (this order or another).
- **Money:** advance, receipts, invoices, credit notes, balance.
- **History (audit trail):** one timeline merged from data that already exists:
  - `AuditEvent` (order, pick, challan, GRN, cancel)
  - `InventoryLotLedgerEntry`: reserve, release, move and dispatch, each with quantity, lot and location
  - `PurchaseDemand` status changes, `Activity` on the lead, notifications sent
  - Each entry shows who, when, what and quantity, e.g. "Pranjal · 28 Nov 14:05 · Moved 20 Box to SO/2026/0051 · reason …"

**Links in:** order book row, dispatch register, pending inward, quote page, customer page, notifications, global search. Today notifications for orders link to the lead or to `/dashboard/orders` (`backorder-fill.ts`, "Backorder item reserved").

**Missing audit to add:** today reservations write ledger rows, but there is no `AuditEvent` for "reserved at order time", "filled from GRN/…", or "partial challan". Every new operation in this plan writes one, with `salesOrderId` in its metadata, so the timeline is complete from now on.

---

## 7. One-off items (came in once, will never come again)

### Critique of "don't make a new SKU"

The instinct is right that these should not clutter the catalogue or need SKU naming. But **anything that is inwarded, reserved, picked, dispatched, returned, invoiced with HSN, counted or labelled must be an item row**. Every one of those flows keys on the item (`common/stock-posting.ts:104`: "Product Master SKU is required for stock posting").

A free-text line that also does inward and reservation means building a **second stock system**. The old "special-order tile" path (lines with no item) shows the cost: its own allocated counter, ledger rows with no item, its own challan code, and no lots, returns, counts or labels. Do not extend it.

**So: make it an item, but a light one that the system treats differently.**

### What a one-off item is

- A normal item row with a new field `lifecycle = 'one_off'` (existing items default to `regular`; nothing else changes for them).
- Auto code **`OO-2611-0007`**: nobody invents a SKU.
- Required: **name, category, unit, MRP**. Optional: brand, size or finish, photo, vendor.
- For **tiles**, also: size, pieces per box, sq ft per box, and MRP per sq ft or per box. There is no way round these: a tile cannot be priced by area or sold in boxes without them.
- GST and HSN default from the category. A missing HSN goes to the existing Follow-up queue.

### How it behaves

| Area | Regular item | One-off item |
|---|---|---|
| Quote, order, reserve, pick, challan, return, invoice, labels, stock count | Same | **Same**: no new stock code at all |
| Item search in quote | Normal | Badge **"One-off · 12 Box left"** |
| Order beyond stock | Waits; purchase need created | **Blocked**: "Only 12 Box left. This item will not be restocked." Override "Supplier can get more" turns it into a regular item. **Decision 4.** |
| Reorder suggestions, low-stock alerts, MRP readiness nags | Included | **Excluded** |
| Website / public catalogue | Per item | **Hidden by default.** **Decision 5.** |
| "In stock, not asked for" report | Included | **Included and tagged**: these are what they want to clear |
| Stock reaches 0, no open quote or order | Stays | **Archived automatically**: gone from search, history kept, can be brought back |
| It does come again | — | **Make regular**: one button, keeps all history |

### How it gets into the system, either way round

1. **Goods are already here (most common):** Manual GRN gets **+ New one-off item** inline. Stores enter name, category, unit, MRP, quantity and cost. The item and its stock are created in the one GRN. Today manual GRN refuses anything not in Product Master (`procurement.service.ts:1253`).
2. **Customer asks first:** in the quote, **Quick add** gets a switch **"One-off item (won't be restocked)"** and accepts tiles in this mode. Today it refuses tiles (`follow-ups/follow-ups.service.ts:88`). The item is created with **0 stock** and a follow-up task for stores to inward it. Sales staff cannot create stock; only a GRN or opening stock can, as today. When stores inward it, the waiting order is reserved automatically (with the Phase 1 partial fill).

Then it is sold and reserved exactly like any other item.

---

## 8. Where the request needs pushing back

1. **"Auto reserve 50 and order the rest" already exists.** The real problem is that you cannot see it. Section 3 and section 6 fix the seeing.
2. **"Break reservations easily"** must not mean "anyone, silently". See section 5. Easy for the owner, visible to the customer's salesperson, and the original customer gets the next stock first.
3. **Partial dispatch is not always what the customer wants.** Some sites want everything in one truck, and tiles from two batches can differ in shade. Partial is fine as the default, but the order should carry a **"Deliver complete only"** flag that stops part challans unless the owner overrides it. **Decision 3.**
4. **"Nothing breaks in the stack"** comes from rules, not hope. Every new operation runs in one strict (Serializable) transaction with an idempotency key, refuses to move picked stock, and is covered by an integration test that checks the stock invariants afterwards:
   - lot reserved = sum of its live lot reservations
   - reservation quantity = sum of its lot allocations
   - order line ready and waiting = its reservations
   - `stockReconciliation` stays clean
5. **One-off items without any item row** is the one request that should not be built as asked. Section 7.

---

## 9. Showroom photo on page 1 of selection quotes

"Selection" quotes are the ones set to **Selection only** in the quote workspace (`quote.displayMode = 'selection'`). They show items, codes and photos but no prices. Priced quotes are not touched by anything in this section.

### Today

- The renderer is `apps/web/scripts/render-quote-pdf.cjs`. It already has a selection cover page (`CoverPage`, line 601) with a photo band, logo box, "SELECTION QUOTATION" tab and a dark ribbon with client, mobile, architect, date, sales person and quote number.
- The photo comes from the quote's own cover (staff can upload one per quote in the workspace) or the customer's cover. **If neither exists, the band is a plain grey block**, so any selection quote without an uploaded cover opens on a grey page.
- **Selection quotes with 1–4 items skip the cover page completely** and use a one-page compact layout (`render-quote-pdf.cjs:1121`, `CompactSelectionDocument`). As things stand, the showroom photo would never appear on these.

### Change

1. Ship the photo as `apps/web/public/brand/showroom-front.jpg`.
2. New setting in **Settings → Documents: "Selection quote cover photo"**, defaulting to that file. The owner can swap it later (new photo, festive version) without a code change.
3. Cover photo order: **the quote's own uploaded cover → the Settings cover → the showroom photo.** A cover chosen for one project wins over the default. **Decision 7.**
4. **5+ items:** the showroom photo fills the existing cover band.
   - The logo box sits on the top-left of the band (`coverIdentity`) and would hide the building's left column. The building already carries the Marble Park sign, so when the showroom photo is used the logo moves up beside the tagline.
5. **1–4 items:** a showroom banner across the top of page 1, about a quarter of the page, above the header. The document must stay one page with 4 tile cards. This will be checked by rendering 1-, 2-, 3- and 4-item quotes. If 4 cards no longer fit, the cards shrink, not the banner.
6. Priced quotes, the architect bundle and the order, invoice and challan PDFs are unchanged.

### The photo file needs replacing before release

The attached file is a phone screenshot. The photo inside it is only **588 × 390 px**. On the A4 cover band (about 595 × 460 pt) that prints at roughly 60 dpi: fine on screen, soft on paper. It is also wider (3:2) than the band, so a little of each side is cropped.

**Ask the client for the original image, at least 2400 px wide.** The cropped screenshot works as a stand-in until then.

### Checks

- Render a selection quote with 1, 4, 5 and 12 items: with no cover, with a quote cover, and with a Settings cover. Check the right photo appears and the page count does not change.
- Render a priced quote and compare it with today's output: it must be identical.

---

## 10. Search box overlapping the filters on Inventory

### Cause

`apps/web/src/app/dashboard/inventory/page.tsx:273-286`:

- From 1280 px wide (`xl:flex-row`), the search box and the filter group share one row.
- The filter group (5 dropdowns and Save view, CSV and Reset) is wider than the row on a normal laptop with the sidebar open.
- The search box is allowed to shrink to zero (`min-w-0 flex-1`). It does, but its left padding keeps a stub about 66 px wide with the magnifier in it. That stub spills over "All categories" and the CSV button, as in the screenshot.

### Fix

- Inventory: the search box gets **its own full-width row at every screen size**; the filters wrap underneath it. It also looks better with this many filters.
- Orders, Documents, Procurement and Quotes use the same "search + filters in one row" pattern with fewer filters. Give the search box a minimum width there (16 rem), so the filters wrap instead of crushing it. Dispatch uses a grid and is fine.
- Check in the browser at 1280, 1440 and 1920 px wide and at phone width, sidebar open and closed, light and dark.

Size **S**. Nothing else on those pages changes.

---

## 11. Quote and order in the customer's company name

Example: the customer is **Devarsh** (identified by his phone, as everywhere in the system). He wants the quote and sales order made out to **his company**. He stays the customer: same account, same salesperson, same follow-ups, same payments ledger. Only the name on the paper changes.

### Today

- `Quote`, `SalesOrder` and `SalesInvoice` store only `customerId`. **No document stores the name it was issued to.**
- Every PDF reads the customer's **current** name, address and GSTIN at print time:
  - quote: `render-quote-pdf.cjs:606, 728, 984`
  - order: `scripts/render-sales-order-pdf.cjs:417`
  - invoice: `scripts/render-sales-invoice-pdf.cjs:52`
  - challan, receipt and statement read it the same way
- GST on an invoice is split CGST+SGST or IGST using the customer's GSTIN, or failing that their state (`apps/api/src/modules/receivables/gst-split.ts:59`).

### Why "just allow editing the name" would break things

1. **Renaming the customer record to the company** changes the name on **every past quote, order and invoice** of Devarsh's, because they are printed live. An invoice already given to someone would print differently next time. It also turns "Devarsh" into a company in CRM, search and follow-ups.
2. **A free-text name on the quote only** leaves the order, invoice, challan and receipt still in Devarsh's own name. The documents would disagree with each other.
3. **A company usually has its own GSTIN and state.**
   - A tax invoice to a registered business must carry its GSTIN.
   - The place of supply follows the buyer, so a company in another state needs **IGST, not CGST+SGST**.
   - A name without GSTIN and state gives a wrong tax invoice. This is the main reason it must be a proper "bill to" party, not a text box.
4. **Once an invoice is issued, the buyer on it cannot be edited.** Changing it then means a credit note and a new invoice. The system must lock the bill-to name at that point.

### The design: a "bill to" party, separate from the customer

**On the customer: saved billing names.**

- New table `CustomerBillingProfile`, one row per name the customer bills in. Fields:
  - legal name (required)
  - GSTIN (optional, format-checked; the state is read from its first two digits)
  - billing address, city, state
  - default (yes/no) and archived
- Devarsh can have "Devarsh (personal)" plus one or more companies. Saved once, picked next time.
- Shown and edited on the customer page.

**On each document: a frozen copy (snapshot).**

- `Quote.billTo`, `SalesOrder.billTo` and `SalesInvoice.billTo` (JSON). Each holds name, GSTIN, address, city, state and the profile it came from.
- **Empty = the customer's own details, exactly as today.** Every existing quote, order and invoice keeps printing as it does now.
- A copy, not a link: editing the company profile later does not change documents already issued.

**One rule for every document.**

- A single helper `documentParty(document, customer)` returns who the document is made out to and who the contact is. It goes in the shared `packages/pricing-contract` package, which both the API and the PDF scripts already use.
- Every PDF, every screen and the GST split use it. No document reads `customer.name` directly any more. This is what keeps it connected and stops things breaking.

### How it flows

| Stage | Bill-to | Who can change it |
|---|---|---|
| Quote (draft, sent) | Picker on the customer card: **"Bill to: Devarsh (customer)"**, with **Bill in another name** → pick a saved company or add one | Quote owner, while the quote can be edited |
| Quote revision | Carried to the new revision | — |
| Quote → order | Copied from the quote; shown in the order drawer with **Change** | Same person creating the order |
| Direct order | Same picker | Person creating the order |
| Order, before any invoice | Shown on the order page with **Change** | Sales manager and owner. **Decision 10.** |
| Invoice | Copied from the order when posted. **Frozen for ever.** GST split uses its GSTIN and state | Nobody. Credit note and re-invoice only |
| Order, after its first invoice | **Locked**, with the message: "Already invoiced to ABC Interiors Pvt Ltd. Raise a credit note to change it." | — |

### What each document prints

| Document | Made out to | Contact / delivery |
|---|---|---|
| Quote PDF: selection cover ribbon and priced header | **ABC Interiors Pvt Ltd** (+ GSTIN if any) | "Kind attn: Devarsh · 98xxxxxxxx" |
| Sales order PDF, "Order to" | ABC Interiors Pvt Ltd, GSTIN, billing address | Contact: Devarsh. Deliver to: site address |
| Tax invoice, "Bill to" | Frozen bill-to: name, GSTIN, address. **Place of supply from the company's GSTIN or state** | Ship to: site address |
| Delivery challan | "Billed to: ABC Interiors Pvt Ltd" (small) | Consignee and contact: Devarsh, mobile, site. The driver needs the person |
| Payment receipt | "Received from ABC Interiors Pvt Ltd (Devarsh)". **Decision 9.** | — |
| Customer statement | Devarsh's one statement, with a "Billed as" column when a line was in another name | — |
| Quote list, order book, invoices list, global search | "ABC Interiors Pvt Ltd · Devarsh" | Searching the company name finds Devarsh, his quotes and his orders |
| WhatsApp / share text, notifications | Greet the person (Devarsh); the attached document carries the company | — |

### Account and credit

The company is billed through **Devarsh's account**: one credit limit, one outstanding, one statement, as the request describes. If the client ever wants the company as a separate account (its own credit limit and statement), that is a separate customer, not a billing name. **Decision 8.**

### Rules so nothing breaks

- The migration only adds fields. Empty `billTo` means today's behaviour, so old documents print exactly as before.
- **Recommended extra:** in the same migration, freeze `billTo` on every invoice **already posted**, from the customer's details at that moment. A later customer rename then cannot change an issued invoice. Today it can.
- GSTIN is format-checked. With a GSTIN, the state comes from it and cannot disagree with it. Without a GSTIN, the state is asked for, and the existing fallback (the shop's state) still applies.
- Every change of bill-to is written to the audit log: who, when, from what, to what. The quote and order history show it.

### Tests

- A quote with a company bill-to: order inherits it, invoice freezes it, every PDF prints it.
- A company GSTIN from another state gives IGST; the same state gives CGST+SGST.
- Renaming the company profile or the customer afterwards does not change an issued invoice.
- A quote with no bill-to: every PDF is identical to today's output.
- Change is refused after the first invoice, and refused for roles not allowed.
- A revision keeps the bill-to. Global search by company name finds the customer.

---

## 12. Plan

Sizes: **S** about a day, **M** two or three days, **L** four or more days.

### Phase 0: quick and independent (S + S). Can ship first.

- Section 10: search box layout on Inventory, and the minimum width on the other list pages.
- Section 9: showroom photo, Settings field, cover order, short-layout banner. The final photo file can be swapped in later without code.

### Phase 1: stock reaches the orders waiting for it (M). Do this first; it fixes what the client saw.

- `common/backorder-fill.ts`: partial fill; whole boxes for tiles unless loose is allowed; priority: bought-for order → owed → promise date → oldest. Split the backordered reservation into reserved + still-waiting rows.
- `procurement.service.ts` (PO receipt and manual GRN): pass the receipt's purchase need so its order fills first. Set the need to `allocated` only when stock was really given; record where it went.
- `quotes.service.ts:3256` (reserve at order time): whole boxes only for tiles.
- Admin action **Re-run stock allocation** (per item, per order, all), plus the "free stock, order waiting" warning.
- Tests: partial fill, damaged-on-receipt, two-truck receipt, bought-for order first, whole boxes for tiles, invariants.
- After release: run the repair once on live data and report which orders received stock.

### Phase 2: order page and honest next steps (M–L)

- `/dashboard/orders/[id]` with lines, tabs and history (section 6). API: one `salesOrderDetail(id)` that returns lines with lot holds, picks, challans, needs, POs, GRNs and the merged timeline.
- Order book: per-order next-step button, `?search=` deep links, unit-correct totals, "Ready … · Waiting … (PO, ETA)".
- Dispatch register: "Part ready" status.
- Every link to an order points to its page.

### Phase 3: move, release, reduce (M–L)

- API: `moveOrderStock`, `releaseOrderStock`, `reserveOrderLineNow`, `reduceOrderLine`, each permission-gated with a required reason, one transaction, audit on both orders, notifications.
- UI: line menu on the order page; "Take from SO/…" in direct order and quote → order when short; "Held for" list on the item page.
- Tests: only unpicked stock moves, owed lines fill first, reduce is blocked after invoice, invariants after each step.

### Phase 4: one-off items (M)

- Schema: `Product.lifecycle` (`regular` | `one_off`), additive with default `regular`.
- Quick add: one-off switch, tile fields in one-off mode. Manual GRN: inline "New one-off item".
- Exclusions (reorder, alerts, MRP nags, website), shortage block with override, auto-archive at zero, "Make regular".
- Tests: create from quote then inward, create at GRN, shortage blocked, auto-archive, make regular.

### Phase 5 (optional, after the client uses 1–4)

- "Deliver complete only" flag per order.
- One-batch-only option per tile line.
- Editable allocation preview on the GRN screen before posting.

### Phase 6: bill-to party (M–L)

- Schema: `CustomerBillingProfile` table; `billTo` on `Quote`, `SalesOrder` and `SalesInvoice`. Freeze `billTo` on already posted invoices.
- Shared helper `documentParty()` in `packages/pricing-contract`, used by the API, the GST split and every PDF script.
- UI: billing names on the customer page; bill-to picker in the quote workspace, order drawer, direct order and order page; lists and global search.
- PDFs: quote (cover ribbon, compact and priced headers), sales order, invoice, challan, receipt, statement.
- Tests from section 11.

Phases 0, 1, 4 and 6 do not depend on each other and can run in parallel. Phase 3 needs Phase 1's priority rule and Phase 2's order page. Phase 6's "Change" on the order page lands with Phase 2; until then the bill-to is chosen on the quote or at order creation.

---

## 13. Decisions needed from the client

1. **Who may move held stock between orders?** Recommended: owner and sales manager only.
2. **Order of filling when stock arrives?** Recommended: bought-for order → owed → earliest promise → oldest.
3. **Partial delivery:** allowed for every order by default, with a "deliver complete only" flag per order? Recommended: yes.
4. **One-off item ordered beyond stock:** block, with "Supplier can get more" turning it into a regular item? Recommended: yes.
5. **One-off items on the website:** hidden by default? Recommended: yes.
6. **Tiles from different batches on one order line:** warn on the pick and challan, or refuse? Recommended: warn now, add "one batch only" later if they ask.
7. **Selection quote cover:** a photo uploaded for one quote wins over the showroom photo? Recommended: yes.
8. **Company billed through the person's account:** one credit limit, outstanding and statement for Devarsh and his company? Recommended: yes. A separate account only if they want separate credit.
9. **Payment receipt "Received from":** the company name with the person in brackets? Recommended: yes.
10. **Who may change the bill-to after an order exists** (until the first invoice)? Recommended: sales manager and owner.

---

## Appendix: read-only checks to run on the live database

These only read. Run them as a read-only user. They are tested against the schema on this branch.

```sql
-- 1. Orders waiting for an item while the same item sits free on the shelf
with free as (
  select l."productId", sum(b.available) as free_base
  from "InventoryLotBalance" b
  join "InventoryLot" l on l.id = b."lotId" and l.status = 'active'
  join "StockLocation" loc on loc.id = b."locationId"
  where loc.status = 'active'
    and lower(loc.type) <> 'transit'
    and upper(loc.code) <> 'IN-TRANSIT'
    and coalesce((loc.metadata->>'excludeFromAvailableStock')::boolean, false) = false
  group by 1
)
select so."orderNumber", p.sku, p."piecesPerPack",
       r.quantity            as waiting_base_units,
       f.free_base           as free_base_units,
       case when r."salesOrderLineId" is null then 'legacy: no order line'
            when r.quantity > f.free_base then 'skipped: waiting qty is bigger than free stock'
            else 'should have filled' end as why,
       r."createdAt"::date   as waiting_since
from "Reservation" r
join "SalesOrder" so on so.id = r."salesOrderId"
join "Product" p on p.id = r."productId"
join free f on f."productId" = r."productId" and f.free_base > 0
where r.status = 'backordered' and r.quantity > 0
  and lower(so.status) not in ('cancelled', 'closed', 'void', 'delivered')
order by p.sku, r."createdAt";

-- 2. One order: what it holds, what it waits for, and every receipt of its items
select r.status, r.quantity, p.sku, r."createdAt"
from "Reservation" r
join "SalesOrder" so on so.id = r."salesOrderId"
join "Product" p on p.id = r."productId"
where so."orderNumber" = 'SO/2026/0040'
order by r."createdAt";

select g."grnNumber", g."receivedDate"::date, gl.sku, gl."receivedQuantity", gl."acceptedQuantity",
       gl."damagedQuantity", gl.location, gl."purchaseOrderLineId" is not null as against_po
from "GoodsReceiptLine" gl
join "GoodsReceiptNote" g on g.id = gl."goodsReceiptNoteId"
where gl."productId" in (
  select l."productId" from "SalesOrderLine" l
  join "SalesOrder" so on so.id = l."salesOrderId"
  where so."orderNumber" = 'SO/2026/0040')
order by g."receivedDate" desc;

-- 3. Purchase needs marked received while their order still waits
select d.sku, d.quantity, d."receivedQuantity", d.status as demand_status,
       r.status as reservation_status, r.quantity as still_waiting, so."orderNumber"
from "PurchaseDemand" d
join "Reservation" r on r.id = d."sourceReservationId"
join "SalesOrder" so on so.id = d."sourceOrderId"
where d.status in ('received', 'partial_received') and r.status = 'backordered'
order by so."orderNumber";
```

How to read query 1: quantities are in base units (pieces for a boxed tile; divide by `piecesPerPack` for boxes). A row with "skipped: waiting qty is bigger than free stock" is Cause A. If SO/2026/0040 shows up there, Phase 1's repair run fixes it. If query 2 shows no receipt of the item at all, the inward went to a different SKU (Cause D).
