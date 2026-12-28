# Plan: dispatch desk, cash confirmation, reasons, granite and stone, and five new flows

23 December 2026. **Waiting for the owner's OK. Nothing here is built yet.**

Sample screens (made-up names): `docs/prototypes/dispatch-and-new-flows-sample.html`

## 1. What done looks like

- Dispatch is one screen. Staff tick goods from one or many orders, change quantities, fill one vehicle, print every slip together and close deliveries together.
- Cash taken by a salesperson does not count until the office confirms it is in hand. UPI, NEFT and other modes use the day the money came and can be corrected later.
- Staff choose a reason from a list wherever they type one today. The lists are edited on one screen.
- Granite and stone are bought, stocked, sold and counted in square feet to two decimals, with cutting wastage shown on its own.
- Shade safety, customer pickup, customer page, supplier returns, counter sale, and freight and loading charges all work.

**Left out, as asked:** commission, billing, several sites per customer.

## 2. What the system does today

Read from the code, plus counts from live (read only) on 23 December.

| Area | Today | So the plan |
|---|---|---|
| Dispatch | Two pages: a simple board and an older register. The board makes a slip for one whole order, with no part quantity and no pickup | One page replaces both |
| Slips | 44 orders used one slip, 7 used two to four. 3 of 54 vehicle-days served more than one customer | One order must stay as quick as now; several is the added strength |
| Slips by hand | All 61 pick lists were finished as part of a sent slip; none is open | The pick and pack steps can leave the screen |
| Shade | 0 of 858 stock batches have one written. The order receiving screen has one "Batch / shade" box, but the warning reads a different field | Fix the field, ask at receiving, fill in old stock during counts |
| Payments | 52 recorded, all by owners or admins. Sales cannot record any. No payment can be corrected, only cancelled | New request and correction flows |
| Cash gap | Office staff can take cash as an advance on a new order without the payments right | The same cash rule applies on every path |
| Reasons | About 40 places take a typed reason. No shared list | One master, one picker |
| Stone | A Granite category exists. Every quantity in the database is a whole number, and fractions are refused or cut | See section 6 |
| Supplier returns | None. A message already tells staff to use one | New flow |
| Returns | No customer return recorded on live yet | Build and test on copies; watch the first real ones |

## 3. Dispatch desk

One page, five steps from left to right: **Waiting for goods, Ready to send, Loading, On the road, Delivered.** Each shows its count.

**Ready to send**
- Orders grouped by customer: area, salesperson, days in godown, money still to pay.
- Each item has one bar: sent, going now, in godown, still to come.
- Tick an item, an order or several orders. The quantity starts at everything that is here and can be lowered. Tiles stay in full boxes unless the last part box is all that is left.
- Filters: search, salesperson, area, goods, godown, days waiting, money due, complete orders. They stay in the page address so a view can be shared. On a phone they sit behind one Filter button.

**This load** (right side; a bottom sheet on a phone)
- Our vehicle, transporter or pickup. Pickup needs no vehicle number and takes one customer at a time.
- Several customers on one vehicle: one slip each, one vehicle entry, one print.
- All slips in a load are made together or not at all. Pressing twice cannot make two sets.
- Freight we pay and loading charge can be entered here.

**Loading and On the road**
- Slips are grouped by vehicle. Tick several to print, mark left or mark delivered.
- Closing still needs the signed slip from the party and the driver, as the client asked on 4 December. Pickup needs the customer's only.
- "Not all delivered" records what came back, item by item, with a reason. Good pieces return to stock, broken ones are set aside, and the order shows what is still owed.

**Rules that stay:** complete-delivery orders, full boxes, salespeople seeing only their own orders, stock leaving only when the vehicle leaves, history of every step.

**What goes:** the older register page. Its list and download move into this page, and old links open the right order here.

**Shade**
- Receiving tiles asks for the shade. "Not marked on the box" is allowed, but must be chosen.
- New orders are held from one shade when one shade can cover them. Otherwise the oldest stock goes first, as today.
- A warning appears when two different shades would go for one item, or a different shade from one already sent. Staff send one shade, swap to another batch, or choose a reason and send both. The choice is saved.
- Shade prints on the slip and the label. Old stock with no shade shows "Shade not written" and never blocks.

## 4. Payments and cash

| | Cash | UPI, NEFT, RTGS, cheque, card |
|---|---|---|
| Date | Always today | The day the money came, not a future day |
| Entered by sales | Waits for the office | Counts at once, reference needed |
| Entered by office or owner | They confirm they have it, then it counts | Counts at once |
| Correct later | No. An owner cancels it with a reason | Date, amount, mode and reference, with full history |

- Waiting cash is kept apart from payments, so it cannot reduce money due, reach a report or print a receipt by mistake.
- Nobody confirms cash they entered as a request. The receipt number is made at confirmation.
- "Not received" needs a reason and tells the salesperson.
- Sales can record payments for their own orders only.
- New right, "Confirm cash": on for owner, admin and office staff.
- An amount already matched to an invoice cannot be corrected below what was matched.
- Cash waiting shows in the office inbox and on Approvals, oldest first.

## 5. Reasons

- One master with a code, the wording staff see, where it is used, whether a note is needed, order and on/off.
- The picker shows only the reasons for that action. "Other" always asks for a note.
- Used reasons are switched off, never deleted. Old records keep the wording they were saved with.
- Starting lists cover: order and quote cancelled, quote lost, price refused, quantity reduced, slip cancelled, delivery failed, goods returned, stock count, stock correction, damage at receiving, sent to supplier, mixed shades, complete-order override, payment cancelled, cash not received, purchase order cancelled, receipt corrected and MRP changed.
- A new report shows how often each reason is used and the quantity or money behind it.

## 6. Granite and stone

**Registering:** a Stone section beside Tiles: name, type (granite, marble, quartz, kota, other), colour, finish, thickness, supplier, photo, rate per sq ft, HSN. No box or piece fields.

**Receiving:** enter length and width per slab, or type the total sq ft. Each receipt is its own lot with a block number, and is available at once.

**Selling:** quote and order take sq ft to two decimals. The customer pays for exactly that. The rounding-up to full boxes used for tiles never applies.

**Counting:** should be here = last count + received - sent + came back - sent to supplier. The difference from the counted figure starts as "Cutting wastage" and can be changed. Wastage % = wastage / (used + wastage). Above the limit, an owner approves. A count that is higher than expected cannot be called wastage.

**How the numbers stay exact:** stock is stored as whole hundredths of a sq ft (210.50 is stored as 21,050). This uses the same conversion that already turns boxes into pieces, so stock posting, holds and safety checks keep working in whole numbers. Selling quantities on quote, order, purchase and invoice lines move to two decimals. The research found about 40 places that round or cut a quantity; each is changed and tested.

**Main risk:** a missed place would show or charge 100 times too much, or lose part of a foot. So stone gets its own release and a test that follows one odd quantity (37.35 sq ft) through quote, order, receiving, slip, return, supplier return, count, every report, PDF and download. Tile and sanitaryware totals must be identical before and after.

The single tile now sold in sq ft on live is left alone and listed for the owner to move.

## 7. The other flows

- **Counter sale:** scan or search, quantity, take payment, hand over. Order, payment, slip and stock are saved together or not at all. Walk-in needs no name. Only goods in stock, fully paid, normal price limits. For office, sales manager, owner and admin; sales can be allowed by a right.
- **Customer page:** money still to pay, open orders, quotes, returns and one timeline. Sales see their own customers' work only. Opens from Customers, search, orders and payments.
- **Supplier returns:** start from damaged stock, a receipt or a customer return. Set aside, sent back, settled. Settled means new goods, money back or not accepted. Stock leaves only when goods are sent. It tracks what is owed; it is not a supplier account.
- **Freight, loading and unloading:** what the customer pays is a line on the quote or order. What we pay is entered on the load and split across its slips by value. Order margin shows both to people who can see cost.

## 8. How the work runs in parallel

Never more than three workers. Each owns its files; shared files are mine.

| Stage | Me | Worker A | Worker B | Worker C |
|---|---|---|---|---|
| 1. Base | Database additions, rights, reason master and picker, shared rules | | | |
| 2. Release 1 | Join, check, menus, help | Dispatch desk, loads, pickup, shade | Cash, corrections, freight charges | Reasons across the other screens |
| 3. Stone base | Quantity change and its tests, alone | | | |
| 4. Release 2 | Join, check, menus, help | Stone register, receiving, count, wastage | Supplier returns, freight cost and margin | Counter sale, customer page |

Files: A owns `modules/dispatch`, the dispatch page, lot holding and receiving. B owns `modules/receivables` and payments. C owns the remaining screens. I own the schema, migrations, rights, menu, shared components and help. Nobody edits the schema in parallel.

## 9. How it is checked

1. Failing tests first for each rule about money, stock or rights.
2. Totals compared before and after on a restored copy of live: stock, orders, money due, payments.
3. Two people pressing at the same moment: same goods on two loads, same cash confirmed twice, last piece sold at the counter.
4. Every changed screen walked for all seven roles at desktop, and on a phone for sales, dispatch and owner, including empty, loading and error states.
5. Timed: one full order to a printed slip takes no more steps than today; three customers on one vehicle takes under a minute.
6. Fresh reviewers for money, stock numbers and screens. At most two rounds.
7. Full tests and builds once per release. Backup and rollback images before each go-live.

**Going live:** two releases, each only after the owner says so. The database changes only add or widen, so the old version can be put back; once stone has been sold in part feet, going back needs care.

**Time:** about 3 to 4 hours of my time for release 1 and 4 to 5 for release 2. I stop and say so at twice that.

## 10. Choices I made (each can be changed)

| Choice | Setting? |
|---|---|
| UPI and NEFT entered by sales count at once | Yes: also ask the office to confirm |
| Office staff can confirm cash | Yes, by right |
| Wastage limit 5% | Yes |
| Mixed shades warn and need a reason, but are not blocked | Yes: owner only |
| Counter sale is not open to sales | Yes, by right |
| Money still to pay prints on the slip | Yes |
| Freight amounts are typed with GST already in them | No |

---

# Addendum: transport, and what release 2 now contains

23 December 2026, evening. The owner said: build release 2, make transport complete (with ideas from another of our systems, fitted to this shop), then put both releases live together.

## 11. Transport

**Ideas taken from the other system** (ideas only, no code or data): LR number on the consignment, weight on the challan, freight agreed per trip or per kg, freight split by weight so the shares add up exactly, freight terms.
**What this shop needs on top:** one tempo with several customers, boxes and stone as the measure of a load, cash collected at the door, broken pieces, many small hired tempos, and incoming freight from the factory. Accounting stays out of scope: this tracks what is owed for freight and what was paid, nothing more.

### Masters
- **Transporters:** name, phone, contact, city, GSTIN, notes, on/off.
- **Vehicles:** number, ours or a transporter's, type, how many kg it may carry, usual driver and phone, and the dates insurance, fitness, permit and pollution papers run out. The inbox reminds 15 days before.
- **Freight rates:** transporter or our own, area, vehicle type, and a rate per trip, per kg, per box or per stop, with a minimum. The newest matching rate is suggested on a load. Staff can change it; a different amount asks for a reason.

### On a load
- Choosing a known vehicle fills the driver, transporter and capacity.
- **Weight:** each item can have a weight. Where none is written, tiles and stone are estimated from size and thickness and marked "about". Above the vehicle's limit the screen warns; it does not stop the load.
- **Who pays freight:** we pay; the customer pays the transporter directly ("to pay"); or it is already charged on the order. Only "we pay" and "already charged" create something to pay.
- Freight, loading, and one more cost with a reason (waiting, toll, extra labour).
- **Stops** can be put in order. The **trip sheet** prints one page for the driver: stops in order, phone, address, items, weight, money to collect, a place to sign. It can be shared on WhatsApp without prices.
- **LR number and e-way bill** per customer slip, with the e-way bill's last valid day. Goods above a value set in Settings (₹50,000 to begin with, 0 turns it off) show "E-way bill number missing" as a reminder. The system does not decide whether one is needed and does not talk to the government site.
- **Vehicle came back** closes the trip: signed slips in, goods back in, and the money the driver collected.

### Money at the door
Money collected by the driver is entered when the slip is closed. Cash goes through the same rule as all cash: it waits until the office confirms it. UPI or cheque needs its reference.

### Freight to pay
- One list per transporter: every trip and every incoming delivery with freight still to pay. Tick several, enter date, mode, reference and the transporter's bill number, and mark them paid. Part payment is allowed. A payment is cancelled with a reason, never deleted.
- Freight is due once the vehicle has left. A cancelled trip owes nothing unless someone enters what must still be paid.

### Freight on incoming goods
On a goods receipt: transporter, LR number, vehicle, freight, and who pays. What we pay joins "Freight to pay". It is spread over the batches received, by weight when known, else by value, and kept beside the buying cost. Stock value does not change; order margin includes it.

### Margin
Outgoing freight, loading and other cost are split over the slips of a load by weight when every item has one, else by goods value, to the paisa. The order's margin (for people who may see cost) is goods, plus charges to the customer, less buying cost, incoming freight and outgoing freight.

### Reports (Reports, Transport)
Trips; freight by transporter, area and month; cost per trip, per kg and as a share of goods; freight charged to customers against freight paid; loads against capacity; signed slips, vehicles and papers overdue; failed and part deliveries by transporter; freight still to pay by age. All with Excel download.

### Rights
"Transport" (dispatch, office, owner, admin) and "Freight payments" (office, owner, admin). Sales do not see what we pay.

## 12. The rest of release 2
Sections 6 and 7 as written: granite and stone, supplier returns, counter sale, customer page.

## 13. More choices I made
| Choice | Setting? |
|---|---|
| E-way bill reminder above ₹50,000 | Yes, 0 turns it off. The client's accountant should confirm the figure |
| Overweight loads warn, not stop | No |
| Weights are estimated until someone writes them | Per item |
| Reminder for vehicle papers 15 days before | No |
| Freight split by weight, else value | No |
