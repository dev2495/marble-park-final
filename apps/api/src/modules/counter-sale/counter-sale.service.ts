import { createHash } from 'crypto';
import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { ulid } from 'ulid';
import { formatSellingQuantity } from '@marble-park/pricing-contract/box-quantity';
import { productWordsWhere } from '../common/product-search';
import { PrismaService } from '../prisma/prisma.service';
import { hasPermission } from '../auth/rbac';
import { isPrivileged, type SessionUser } from '../auth/session-context';
import { sellingText } from '../common/backorder-fill';
import { WALK_IN_CUSTOMER_ID, WALK_IN_LEAD_ID, refuseChequeFromWalkIn } from '../common/counter-orders';
import { parseLabelCode } from '../common/label-code';
import { nonReservableLocationIdsTx } from '../common/lot-allocation';
import { customersByMobileKey, maskedMobile, mobileKey } from '../common/phone';
import { withSerializableRetry } from '../common/serializable-retry';
import { cleanShade, shadeText } from '../common/shade';
import { isAreaStock, stockFactor, toBaseQty, toSellingQtyFloor } from '../common/stock-units';
import { sellingQuantityOf } from '../common/whole-quantity';
import { SAVE_TRIES } from '../dispatch/save-tries';
import { DispatchLoadService } from '../dispatch/dispatch-load.service';
import { OrderChangesService } from '../fulfilment/order-changes.service';
import { OperationsService } from '../operations/operations.service';
import { QuotesService } from '../quotes/quotes.service';
import { readReason, saveReasonUse } from '../reasons/reasons';
import { CONFIRM_RIGHT } from '../receivables/cash-work';
import { indiaDay, paymentMode, paymentReference } from '../receivables/payment-date';
import { PaymentRequestsService } from '../receivables/payment-requests.service';
import { ReceivablesService, refundedFrom } from '../receivables/receivables.service';
import { SearchService } from '../search/search.service';
import type { CounterSaleInput } from './counter-sale.resolver';

const CONFLICT = 'Someone else saved something at the same moment. Nothing was saved. Press the button again.';
const keyOf = (key: string) => `counter:${key}`;

const num = (value: unknown) => Number(value || 0);
const paise = (value: unknown) => Math.round((Number(value || 0) || 0) * 100);
const rupees = (value: unknown) => `₹${num(value).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const clean = (value: unknown) => String(value ?? '').replace(/\s+/g, ' ').trim();
const names = (list: string[]) => (list.length > 1 ? `${list.slice(0, -1).join(', ')} or ${list[list.length - 1]}` : list[0] || '');

/** `batches`: scanned ones, in the selling unit like `qty`, and part of it. */
type SaleLine = { productId: string; qty: number; rate: number | null; batches: Array<{ lotId: string; qty: number }> };
/** "Batch L-0012, Shade 12A". A shade nobody wrote is said for tiles only; other goods have none. */
function batchText(lot: any, product: any) {
  const tile = clean(product?.category).toLowerCase() === 'tiles';
  return [`Batch ${lot.lotNumber}`, isAreaStock(product) && lot.supplierBatch ? `block ${lot.supplierBatch}` : '', tile || cleanShade(lot.shade) ? shadeText(lot) : ''].filter(Boolean).join(', ');
}

type SalePayment = { mode: string; amount: number; reference: string };

/**
 * Goods paid for and handed over at once. The order, the hold, the payment and the slip are made by the
 * same code as everywhere else, all in one transaction: if any of them fails, none is saved.
 */
@Injectable()
export class CounterSaleService {
  constructor(
    private prisma: PrismaService,
    private quotes: QuotesService,
    private loads: DispatchLoadService,
    private payments: PaymentRequestsService,
    private receivables: ReceivablesService,
    private operations: OperationsService,
    private orderChanges: OrderChangesService,
    private search: SearchService,
  ) {}

  private saved<T>(work: (tx: any) => Promise<T>): Promise<T> {
    return withSerializableRetry(() => this.prisma.$transaction(work, { isolationLevel: 'Serializable', timeout: 60000, maxWait: 15000 }), SAVE_TRIES, CONFLICT);
  }

  // ---------------------------------------------------------------- find goods and customer

  async items(textInput: string) {
    const text = clean(textInput).slice(0, 500);
    if (!text) return { exact: null, items: [], message: '' };
    const code = parseLabelCode(text);
    const label = await this.prisma.internalLabelInstance.findUnique({ where: { labelCode: code }, include: { product: true, lot: true } }) as any;
    if (label || /^MP-LABEL:/i.test(text)) {
      if (!label) return { exact: null, items: [], message: 'This label is not known. It may be a test print. Type the item name or code instead.' };
      if (label.displaySampleId) return { exact: null, items: [], message: `This label is on a display piece${label.product ? ` of ${label.product.name}` : ''}. Scan the label on the goods you are selling.` };
      if (label.status !== 'active' || label.product?.status !== 'active') return { exact: null, items: [], message: 'This label is no longer in use. Type the item name or code instead.' };
      if (label.lot && label.lot.status !== 'active') return { exact: null, items: [], message: `This label is for batch ${label.lot.lotNumber}, which is closed in stock. Ask the store to check it, or scan another label.` };
      const [item] = await this.withStock([label.product]);
      if (!label.lot) return { exact: item, items: [item], message: '' };
      const base = await this.batchFreeTx(this.prisma, label.lot.id, label.product);
      const batch = { lotId: label.lot.id, number: label.lot.lotNumber, text: batchText(label.lot, label.product), free: toSellingQtyFloor(label.product, base), freeText: sellingText(label.product, base) };
      return { exact: { ...item, batch }, items: [{ ...item, batch }], message: '' };
    }
    const found = (await this.search.products(text)).filter((row: any) => row.status === 'active');
    const same = (value: unknown) => clean(value).toUpperCase() === text.toUpperCase();
    let exact = found.filter((row: any) => same(row.sku) || same(row.internalCode));
    if (!exact.length) {
      // A barcode of the maker, saved as another name of the item.
      const alias = await this.prisma.product.findMany({ where: { status: 'active', aliases: { some: { normalizedValue: text.toUpperCase(), status: 'active' } } } as any, take: 2 });
      exact = alias as any[];
    }
    const items = await this.withStock(found.length ? found : exact);
    const one = exact.length === 1 ? items.find((row) => row.id === exact[0].id) || (await this.withStock(exact))[0] : null;
    // Words found here and there on one item are a suggestion: the page shows it and the person taps it, it is never put on the sale by itself.
    const said = (row: any) => [row.name, row.sku, row.internalCode, row.brand].some((value) => String(value || '').toUpperCase().includes(text.toUpperCase()));
    const loose = !one && items.length === 1 && Boolean(productWordsWhere(text)) && !said(items[0]);
    return { exact: one, items, loose, message: items.length ? '' : `Nothing matches "${text.slice(0, 60)}".` };
  }

  /** Items with what is free to sell now, in the unit they are sold in. */
  private async withStock(rows: any[]) {
    const products = await this.prisma.product.findMany({ where: { id: { in: rows.map((row) => row.id) } } }) as any[];
    const byId = new Map(products.map((row) => [row.id, row]));
    const free = await this.freeTx(this.prisma, products);
    return rows.map((row) => byId.get(row.id)).filter(Boolean).map((product: any) => {
      const base = free.get(product.id) || 0;
      return {
        id: product.id, sku: product.sku, internalCode: product.internalCode, name: product.name, category: product.category, brand: product.brand, finish: product.finish,
        dimensions: product.dimensions, unit: product.unit, baseUom: product.baseUom, purchaseUom: product.purchaseUom, salesUom: product.salesUom, piecesPerPack: product.piecesPerPack,
        coveragePerPack: product.coveragePerPack, defaultMrpInclusive: product.defaultMrpInclusive, defaultNrpInclusive: product.defaultNrpInclusive, floorPriceInclusive: product.floorPriceInclusive,
        priceRateBasis: product.priceRateBasis, priceUom: product.priceUom, media: product.media,
        free: toSellingQtyFloor(product, base), freeText: sellingText(product, base), area: isAreaStock(product), batch: null,
      };
    });
  }

  /** The counter sells full boxes of a boxed tile, so only those are free here. */
  private fullUnits(product: any, base: number) {
    const factor = stockFactor(product);
    return factor > 1 && !isAreaStock(product) ? Math.floor(base / factor) * factor : base;
  }

  /** Free to sell of one batch, in base units. */
  private async batchFreeTx(db: any, lotId: string, product: any) {
    const excluded = await nonReservableLocationIdsTx(db);
    const sum = await db.inventoryLotBalance.aggregate({ where: { lotId, available: { gt: 0 }, ...(excluded.length ? { locationId: { notIn: excluded } } : {}) }, _sum: { available: true } });
    return this.fullUnits(product, num(sum._sum?.available));
  }

  /** Free to sell per item, in base units. */
  private async freeTx(db: any, products: any[]): Promise<Map<string, number>> {
    const excluded = await nonReservableLocationIdsTx(db);
    const balances = await db.inventoryLotBalance.findMany({
      where: { available: { gt: 0 }, lot: { productId: { in: products.map((row) => row.id) }, status: 'active' }, ...(excluded.length ? { locationId: { notIn: excluded } } : {}) },
      select: { available: true, lot: { select: { productId: true } } },
    }) as any[];
    const free = new Map<string, number>();
    for (const row of balances) free.set(row.lot.productId, (free.get(row.lot.productId) || 0) + num(row.available));
    for (const product of products) free.set(product.id, this.fullUnits(product, free.get(product.id) || 0));
    return free;
  }

  async customerByMobile(mobileInput: string) {
    const [row] = await customersByMobileKey(this.prisma, mobileInput, { take: 1 });
    return row ? { id: row.id, name: row.name, city: row.city, mobile: maskedMobile(row.mobile) } : null;
  }

  // ---------------------------------------------------------------- the sale

  async make(input: CounterSaleInput, user: SessionUser) {
    const key = clean(input.idempotencyKey);
    if (key.length < 8 || key.length > 80) throw new BadRequestException('The sale could not be saved. Refresh the page and try again.');
    const lines = this.readLines(input.lines);
    const payments = this.readPayments(input.payments);
    if (!clean(input.customerMobile)) payments.forEach((row) => refuseChequeFromWalkIn(null, row.mode));
    const idempotencyKey = keyOf(key);
    const contents = this.fingerprint(input, lines, payments);

    const done = await this.saved(async (tx) => {
      const first = await tx.salesOrder.findUnique({ where: { idempotencyKey } });
      if (first) {
        if (first.ownerId !== user.id || (first.documents as any)?.counterContents !== contents) throw new BadRequestException({ code: 'COUNTER_SALE_SAVED', message: `This sale was already saved as ${first.orderNumber} for ${rupees(first.totalAmount)}, before it was changed. Press "New sale" to make another one.` });
        return { id: first.id, repeated: true };
      }
      const blocked = await this.blockedText(tx, user);
      if (blocked) throw new ForbiddenException(blocked);
      await this.mayTakeTx(tx, payments, user);
      const products = await this.enoughStockTx(tx, lines, user);
      const customer = await this.customerTx(tx, input, user.id);

      const order = await this.quotes.createDirectSalesOrder({
        customerId: customer.id, ownerId: user.id, paymentMode: 'cash', paymentTerms: 'Paid at the counter', promisedDate: new Date(), notes: '', idempotencyKey,
        lines: lines.map((line, index) => ({ lineKey: `counter:${index + 1}`, productId: line.productId, qty: line.qty, tileSize: products.get(line.productId)?.dimensions || 'Size not written', ...(line.rate === null ? {} : { nrpMode: 'FIXED_NRP', nrpInput: line.rate }) })),
        taxMode: input.taxMode,
      } as any, user.id, user.role, {
        tx, leadId: customer.isWalkIn ? WALK_IN_LEAD_ID : null,
        batches: new Map(lines.map((line, index) => [`counter:${index + 1}`, line.batches.map((batch) => ({ lotId: batch.lotId, quantity: toBaseQty(products.get(line.productId), batch.qty) }))])),
      }) as any;
      if (paise(order.totalAmount) !== paise(input.total)) throw new BadRequestException(`The total is now ${rupees(order.totalAmount)}, not ${rupees(input.total)}. A price was changed. Add the items again and check the total with the customer.`);
      const paid = payments.reduce((sum, row) => sum + paise(row.amount), 0);
      if (paid !== paise(order.totalAmount)) throw new BadRequestException(`The payments add up to ${rupees(paid / 100)}, but the total is ${rupees(order.totalAmount)}. A counter sale is paid in full.`);
      const waiting = await tx.reservation.count({ where: { salesOrderId: order.id, status: 'backordered' } });
      if (waiting) throw new BadRequestException('Some of these goods are not free to sell any more. Check the quantities and try again.');

      await tx.salesOrder.update({ where: { id: order.id }, data: { documents: { ...order.documents, counterContents: contents } } });

      const receipts: any[] = [];
      for (const [index, row] of payments.entries()) {
        const taken = await this.payments.takeTx(tx, {
          customerId: customer.id, salesOrderId: order.id, paymentMode: row.mode, amount: row.amount, reference: row.reference,
          notes: `Counter sale ${order.orderNumber}.`, autoAllocate: false, source: 'counter_sale', idempotencyKey: `${idempotencyKey}:${index + 1}`,
        }, user.id);
        if (!taken.payment) throw new BadRequestException('This payment would have to wait for the office, so the goods cannot go yet.');
        receipts.push(taken.payment);
      }

      const load = await this.loads.makeDispatchLoad({
        idempotencyKey: `counter:${order.id}`, transportMode: 'self_pickup', collectedBy: customer.name, driverPhone: customer.mobile || '', leavesNow: true,
        orders: [{ salesOrderId: order.id, lines: await this.heldLinesTx(tx, order.id), mixedShadeReason: input.mixedShadeReason }],
      }, user, tx);

      // The seller did all of this just now: no messages to them about their own sale.
      await tx.notification.deleteMany({ where: { targetUserId: user.id, entityId: { in: [...load.slips.map((slip: any) => slip.id), ...receipts.map((row) => row.id)] } } });
      const how = receipts.map((row) => `${rupees(row.amount)} by ${String(row.paymentMode).replace(/_/g, ' ')}`).join(' and ');
      await tx.auditEvent.create({ data: {
        id: ulid(), actorUserId: user.id, action: 'counter_sale.create', entityType: 'SalesOrder', entityId: order.id,
        summary: `Counter sale ${order.orderNumber}: ${how} taken and the goods handed over on ${load.slips.map((slip: any) => slip.challanNumber).join(', ')}`,
        metadata: { salesOrderId: order.id, customerId: customer.id, walkIn: Boolean(customer.isWalkIn), paymentIds: receipts.map((row) => row.id), challanIds: load.slips.map((slip: any) => slip.id) },
      } });
      return { id: order.id as string, repeated: false };
    });
    return { ...(await this.sale(done.id, user)), repeated: done.repeated };
  }

  /** What makes two sales the same. The name is left out: once the first is saved the number is known, and the name is not used. */
  private fingerprint(input: CounterSaleInput, lines: SaleLine[], payments: SalePayment[]) {
    const parts = [lines.map((line) => [line.productId, line.qty, line.rate, line.batches]), payments, paise(input.total), input.taxMode === 'non_gst', mobileKey(input.customerMobile) || clean(input.customerMobile), clean(input.mixedShadeReason)];
    return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
  }

  /** The sale this key made, for the seller whose answer was lost on the way. Null when nothing was saved. */
  async saleByKey(key: string, user: SessionUser) {
    const order = await this.prisma.salesOrder.findUnique({ where: { idempotencyKey: keyOf(clean(key)) } });
    return order && order.channel === 'counter' && order.ownerId === user.id ? (await this.views([order], user))[0] : null;
  }

  /** Selling here means taking money. Without that right the page says so on opening, and who can give it. */
  private async blockedText(db: any, user: SessionUser) {
    const row = await db.user.findUnique({ where: { id: user.id }, select: { role: true, permissionOverrides: true } });
    if (row && hasPermission(row, 'payments.record')) return null;
    const people = await db.user.findMany({ where: { active: true, id: { not: user.id } }, select: { name: true, role: true, permissionOverrides: true }, orderBy: { name: 'asc' } });
    const who = names(people.filter((person: any) => hasPermission(person, 'users.manage')).slice(0, 3).map((person: any) => person.name)) || 'the owner';
    return `To sell at the counter you also need the right "Record a payment". Ask ${who} to switch it on for you.`;
  }

  private readRows(raw: unknown, what: string): any[] {
    let rows: any = raw;
    if (typeof raw === 'string') { try { rows = JSON.parse(raw); } catch { rows = null; } }
    if (!Array.isArray(rows)) throw new BadRequestException(`The ${what} could not be read. Refresh the page and try again.`);
    return rows;
  }

  private readLines(raw: unknown): SaleLine[] {
    const lines = this.readRows(raw, 'items').map((row) => {
      const productId = clean(row?.productId);
      const rate = row?.rate === undefined || row?.rate === null || clean(row.rate) === '' ? null : Number(row.rate);
      if (!productId) throw new BadRequestException('An item was not found. Remove it and add it again.');
      if (rate !== null && !(rate > 0)) throw new BadRequestException('Enter a rate above zero for every item.');
      const batches = (Array.isArray(row?.batches) ? row.batches : []).map((batch: any) => ({ lotId: clean(batch?.lotId), qty: Number(batch?.qty) }));
      if (batches.length > 20) throw new BadRequestException('One item takes up to 20 batches. Make a second sale for the rest.');
      return { productId, qty: Number(row?.qty), rate, batches };
    });
    if (!lines.length) throw new BadRequestException('Scan or add at least one item.');
    if (lines.length > 100) throw new BadRequestException('A counter sale takes up to 100 items. Make a second sale for the rest.');
    return lines;
  }

  private readPayments(raw: unknown): SalePayment[] {
    const rows = this.readRows(raw, 'payments').map((row) => {
      const mode = paymentMode(row?.mode);
      const amount = paise(row?.amount) / 100;
      if (!(amount > 0)) throw new BadRequestException('Enter the amount of each payment.');
      return { mode, amount, reference: paymentReference(mode, row?.reference) };
    });
    if (!rows.length) throw new BadRequestException('Choose how the customer paid.');
    if (rows.length > 2) throw new BadRequestException('A counter sale can be paid in at most two ways.');
    return rows;
  }

  /** Money that would wait for someone else to confirm cannot pay for goods that leave now. */
  private async mayTakeTx(tx: any, payments: SalePayment[], user: SessionUser) {
    for (const mode of new Set(payments.map((row) => row.mode))) {
      if (!(await this.payments.waitsTx(tx, mode, user.id))) continue;
      const who = await this.whoCanConfirm(tx, user.id);
      throw new ForbiddenException(mode === 'cash'
        ? `You cannot take cash for a counter sale. Ask ${who} to take the cash and make the sale, or take UPI or card.`
        : `You cannot take this kind of payment for a counter sale. Ask ${who} to make the sale, or take another payment.`);
    }
  }

  /** "Asha or Ravi": who can make a sale paid in cash. People at the desk first; owners when there is nobody else. */
  private async whoCanConfirm(db: any, exceptId: string) {
    const people = await db.user.findMany({ where: { active: true, id: { not: exceptId } }, select: { name: true, role: true, permissionOverrides: true }, orderBy: { name: 'asc' } });
    const able = people.filter((row: any) => hasPermission(row, CONFIRM_RIGHT) && hasPermission(row, 'counter_sale.manage'));
    const desk = able.filter((row: any) => !['owner', 'admin'].includes(row.role));
    return names((desk.length ? desk : able).slice(0, 4).map((row: any) => row.name)) || 'an owner';
  }

  private async enoughStockTx(tx: any, lines: SaleLine[], user: SessionUser) {
    const ids = Array.from(new Set(lines.map((line) => line.productId)));
    const products = await tx.product.findMany({ where: { id: { in: ids } } }) as any[];
    const byId = new Map(products.map((row) => [row.id, row]));
    const free = await this.freeTx(tx, products);
    const asked = new Map<string, number>();
    for (const line of lines) {
      const product = byId.get(line.productId);
      if (!product || product.status !== 'active') throw new BadRequestException(`${product?.name || 'An item'} is not sold any more. Remove it from the sale.`);
      line.qty = sellingQuantityOf(line.qty, product, product.unit, product.name);
      if (!(line.qty > 0)) throw new BadRequestException(`Enter how much of ${product.name} is sold.`);
      asked.set(product.id, (asked.get(product.id) || 0) + toBaseQty(product, line.qty));
    }
    for (const product of products) {
      const have = free.get(product.id) || 0;
      const want = asked.get(product.id) || 0;
      if (want <= have) continue;
      throw new BadRequestException(`${product.name}: ${have > 0 ? `only ${sellingText(product, have)} is` : 'nothing is'} free to sell, and you entered ${sellingText(product, want)}.${await this.heldText(product, user)}`);
    }
    await this.enoughInBatchesTx(tx, lines, byId, user);
    return byId;
  }

  /** A scanned batch gives what the seller entered for it, or nothing is saved: the books must match the goods in the hand. */
  private async enoughInBatchesTx(tx: any, lines: SaleLine[], products: Map<string, any>, user: SessionUser) {
    const wanted = new Map<string, { product: any; base: number }>();
    for (const line of lines) {
      const product = products.get(line.productId);
      let sum = 0;
      for (const batch of line.batches) {
        batch.qty = sellingQuantityOf(batch.qty, product, product.unit, product.name);
        if (!(batch.qty > 0)) throw new BadRequestException(`Enter how much of ${product.name} comes from each batch.`);
        const base = toBaseQty(product, batch.qty);
        sum += base;
        const same = wanted.get(batch.lotId);
        if (same && same.product.id !== product.id) throw new BadRequestException(`A scanned batch is not of ${product.name}. Scan its label again.`);
        wanted.set(batch.lotId, { product, base: (same?.base || 0) + base });
      }
      if (sum > toBaseQty(product, line.qty)) throw new BadRequestException(`${product.name}: the batches add up to more than the quantity sold.`);
    }
    const lots = await tx.inventoryLot.findMany({ where: { id: { in: Array.from(wanted.keys()) } } }) as any[];
    for (const [lotId, { product, base }] of wanted) {
      const lot = lots.find((row) => row.id === lotId);
      if (!lot || lot.productId !== product.id || lot.status !== 'active') throw new BadRequestException(`A scanned batch is not of ${product.name}, or is closed in stock. Scan its label again.`);
      const have = await this.batchFreeTx(tx, lotId, product);
      if (base <= have) continue;
      throw new BadRequestException(`${product.name}: batch ${lot.lotNumber} has ${have > 0 ? `only ${sellingText(product, have)}` : 'nothing'} free, and you entered ${sellingText(product, base)} from it.${await this.batchHeldText(tx, lotId, product, user)} Take the rest from another batch, or sell less.`);
    }
  }

  /** Who holds the rest of a batch. Order numbers only to people who may see every order. */
  private async batchHeldText(tx: any, lotId: string, product: any, user: SessionUser) {
    const holds = await tx.lotReservation.findMany({ where: { lotId, status: 'reserved', quantity: { gt: 0 } }, select: { quantity: true, salesOrderLine: { select: { salesOrderId: true } } }, orderBy: { reservedAt: 'asc' } }) as any[];
    if (!holds.length) return '';
    const byOrder = new Map<string, number>();
    for (const row of holds) byOrder.set(row.salesOrderLine.salesOrderId, (byOrder.get(row.salesOrderLine.salesOrderId) || 0) + num(row.quantity));
    const orders = this.seesAllOrders(user) ? await tx.salesOrder.findMany({ where: { id: { in: Array.from(byOrder.keys()) } }, select: { id: true, orderNumber: true }, orderBy: { createdAt: 'asc' } }) as any[] : [];
    const shown = orders.slice(0, 3).map((row) => `${row.orderNumber} (${sellingText(product, byOrder.get(row.id) || 0)})`).join(', ');
    return ` ${sellingText(product, holds.reduce((sum, row) => sum + num(row.quantity), 0))} of it is held for ${shown ? `${shown}${orders.length > 3 ? ' and others' : ''}` : 'other orders'}.`;
  }

  /** The slip carries exactly the batches just held for this order. */
  private async heldLinesTx(tx: any, salesOrderId: string) {
    const holds = await tx.lotReservation.findMany({ where: { salesOrderLine: { salesOrderId }, status: 'reserved', quantity: { gt: 0 } }, select: { salesOrderLineId: true, lotId: true, locationId: true, quantity: true }, orderBy: { reservedAt: 'asc' } }) as any[];
    type Held = { salesOrderLineId: string; quantity: number; batches: Array<{ lotId: string; locationId: string; quantity: number }> };
    const lines = new Map<string, Held>();
    for (const { salesOrderLineId, lotId, locationId, quantity } of holds) {
      const line: Held = lines.get(salesOrderLineId) || { salesOrderLineId, quantity: 0, batches: [] };
      line.quantity += num(quantity);
      line.batches.push({ lotId, locationId, quantity: num(quantity) });
      lines.set(salesOrderLineId, line);
    }
    return Array.from(lines.values());
  }

  private seesAllOrders(user: SessionUser) {
    return isPrivileged(user) || ['office_staff', 'dispatch_ops'].includes(user.role);
  }

  /** Who holds the rest, for the refusal. Order numbers only to people who may see every order. */
  private async heldText(product: any, user: SessionUser) {
    const held = await this.prisma.inventoryLotBalance.aggregate({ where: { lot: { productId: product.id, status: 'active' }, reserved: { gt: 0 } }, _sum: { reserved: true } });
    const base = num(held._sum?.reserved);
    if (!base) return '';
    const holders = this.seesAllOrders(user) ? await this.orderChanges.orderStockHolders(product.id) : [];
    const shown = holders.slice(0, 3).map((row: any) => `${row.orderNumber} (${row.quantityText})`).join(', ');
    return ` ${sellingText(product, base)} is held for ${shown ? `${shown}${holders.length > 3 ? ' and others' : ''}` : 'other orders'}.`;
  }

  // ---------------------------------------------------------------- who bought

  private async customerTx(tx: any, input: CounterSaleInput, actorUserId: string) {
    const typed = clean(input.customerMobile);
    if (!typed) return this.walkInTx(tx, actorUserId);
    const mobile = mobileKey(typed);
    if (!mobile) throw new BadRequestException('Enter a 10-digit mobile number, or leave it empty for a walk-in.');
    await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `customer-mobile:${mobile}`);
    const [known] = await customersByMobileKey(tx, mobile, { take: 1 });
    if (known) return known;
    // The same lock as adding a customer. This transaction reads as of its start, so a customer saved while
    // it waited is only seen from outside it: then the sale starts again and finds them.
    if ((await customersByMobileKey(this.prisma, mobile, { take: 1 })).length) throw Object.assign(new Error('The customer was added a moment ago.'), { code: 'P2034' });
    const name = clean(input.customerName);
    if (name.length < 2) throw new BadRequestException('This mobile number is new. Enter the customer name.');
    const now = new Date();
    const customer = await tx.customer.create({ data: { id: ulid(), name, mobile, siteAddress: '', city: '', tags: [], updatedAt: now } });
    await tx.auditEvent.create({ data: { id: ulid(), actorUserId, action: 'customer.create', entityType: 'Customer', entityId: customer.id, summary: `Customer ${name} created at a counter sale`, metadata: { source: 'counter_sale' } } });
    return customer;
  }

  /** The one record nameless sales belong to. Its id is fixed, so two first sales at once cannot make two. */
  private async walkInTx(tx: any, actorUserId: string) {
    const known = await tx.customer.findUnique({ where: { id: WALK_IN_CUSTOMER_ID } });
    if (known) return known;
    const now = new Date();
    const customer = await tx.customer.create({ data: { id: WALK_IN_CUSTOMER_ID, name: 'Walk-in', mobile: '', siteAddress: '', city: '', tags: [], isWalkIn: true, updatedAt: now } });
    // Orders hang on an enquiry; every walk-in sale shares this closed one, so the list of leads stays clean.
    await tx.lead.create({ data: { id: WALK_IN_LEAD_ID, customerId: customer.id, title: 'Walk-in counter sales', source: 'Counter sale', ownerId: actorUserId, stage: 'won', expectedValue: 0, lastContactAt: now, nextActionAt: now, notes: '', updatedAt: now } });
    await tx.appSetting.updateMany({ data: { counterCustomerId: customer.id } });
    return customer;
  }

  // ---------------------------------------------------------------- read

  async sale(id: string, user: SessionUser) {
    const order = await this.prisma.salesOrder.findUnique({ where: { id: clean(id) } });
    if (!order || order.channel !== 'counter' || !this.maySee(order, user)) throw new NotFoundException('Counter sale not found.');
    return (await this.views([order], user))[0];
  }

  private maySee(order: any, user: SessionUser) {
    return order.ownerId === user.id || ['owner', 'admin'].includes(user.role);
  }

  async today(user: SessionUser) {
    const everyone = ['owner', 'admin'].includes(user.role);
    const from = new Date(`${indiaDay(new Date())}T00:00:00+05:30`);
    const orders = await this.prisma.salesOrder.findMany({ where: { channel: 'counter', createdAt: { gte: from }, ...(everyone ? {} : { ownerId: user.id }) }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
    const sales = await this.views(orders, user);
    const byMode = new Map<string, number>();
    for (const sale of sales) for (const row of sale.payments) byMode.set(row.mode, (byMode.get(row.mode) || 0) + paise(row.amount) - paise(row.givenBack));
    const totals = Array.from(byMode.entries()).filter(([, amount]) => amount !== 0).map(([mode, amount]) => ({ mode, amount: amount / 100 })).sort((a, b) => b.amount - a.amount);
    const live = sales.filter((sale) => !sale.cancelled);
    // Payments this person may not take here, and who can: the screen says so before anything is scanned.
    const { waitingModes } = await this.payments.rules(user);
    return { everyone, blocked: await this.blockedText(this.prisma, user), notMine: waitingModes, ask: waitingModes.length ? await this.whoCanConfirm(this.prisma, user.id) : null, lowestPrice: !['owner', 'admin'].includes(user.role), sales, count: live.length, totals, total: totals.reduce((sum, row) => sum + paise(row.amount), 0) / 100 };
  }

  private async views(orders: any[], user: SessionUser) {
    const ids = orders.map((row) => row.id);
    const [customers, sellers, lines, payments, slips, slipLines, invoices] = await Promise.all([
      this.prisma.customer.findMany({ where: { id: { in: orders.map((row) => row.customerId) } }, select: { id: true, name: true, mobile: true, isWalkIn: true } }),
      this.prisma.user.findMany({ where: { id: { in: orders.map((row) => row.ownerId) } }, select: { id: true, name: true } }),
      this.prisma.salesOrderLine.findMany({ where: { salesOrderId: { in: ids } }, orderBy: { lineNo: 'asc' } }),
      this.prisma.customerPayment.findMany({ where: { salesOrderId: { in: ids } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }),
      this.prisma.dispatchChallan.findMany({ where: { salesOrderId: { in: ids } }, select: { id: true, challanNumber: true, salesOrderId: true, status: true }, orderBy: { challanNumber: 'asc' } }),
      this.prisma.dispatchLine.findMany({ where: { salesOrderId: { in: ids } }, select: { salesOrderId: true, returnedQuantity: true, lot: { select: { lotNumber: true, shade: true, shadeNotMarked: true, supplierBatch: true } }, salesOrderLineId: true } }),
      this.prisma.salesInvoice.findMany({ where: { salesOrderId: { in: ids }, status: { not: 'void' } }, select: { salesOrderId: true } }),
    ]) as any[][];
    const products = await this.prisma.product.findMany({ where: { id: { in: Array.from(new Set(lines.map((row) => row.productId).filter(Boolean))) as string[] } } }) as any[];
    const by = (rows: any[]) => new Map(rows.map((row) => [row.id, row]));
    const [customerBy, sellerBy, productBy] = [by(customers), by(sellers), by(products)];
    return orders.map((order) => {
      const customer = customerBy.get(order.customerId);
      const documents = (order.documents as any) || {};
      const own = payments.filter((row) => row.salesOrderId === order.id);
      const cancelled = order.status === 'cancelled';
      const undo = this.undoRefusal(order, own, slips.filter((row) => row.salesOrderId === order.id), slipLines.filter((row) => row.salesOrderId === order.id), invoices.some((row) => row.salesOrderId === order.id));
      return {
        id: order.id, orderNumber: order.orderNumber, createdAt: order.createdAt.toISOString(), total: num(order.totalAmount), taxMode: documents.taxMode === 'non_gst' ? 'non_gst' : 'gst',
        taxable: num(documents.pricing?.taxableValue), gst: num(documents.pricing?.taxAmount),
        customer: { id: order.customerId, name: customer?.name || 'Customer', mobile: customer?.mobile || '', walkIn: Boolean(customer?.isWalkIn) }, seller: sellerBy.get(order.ownerId)?.name || '',
        items: lines.filter((row) => row.salesOrderId === order.id).map((row) => {
          const product = productBy.get(row.productId);
          const lots = slipLines.filter((line) => line.salesOrderLineId === row.id && line.lot).map((line) => line.lot);
          const shades = Array.from(new Set(lots.map((lot) => clean(lot.shade)).filter(Boolean)));
          const batches = Array.from(new Set(lots.map((lot) => batchText(lot, product))));
          return { id: row.id, sku: row.sku, name: row.name, quantity: num(row.orderedQuantity), quantityText: formatSellingQuantity(num(row.orderedQuantity), product || { unit: row.unit }).label, shades, batches, rate: num(row.nrpInclusive ?? row.unitPrice), rateUnit: this.rateUnit(row), amount: num(row.lineTotal) };
        }),
        payments: own.map((row) => ({ id: row.id, receiptNumber: row.receiptNumber, mode: row.paymentMode, reference: row.reference, amount: row.status === 'posted' ? num(row.amount) : 0, givenBack: row.status === 'posted' ? refundedFrom(row) : 0 })),
        slips: slips.filter((row) => row.salesOrderId === order.id).map((row) => ({ id: row.id, number: row.challanNumber })),
        cancelled, cancelReason: documents.cancellation?.reason || null,
        // Only an owner or admin is offered the undo; the reason it cannot be done is said when it cannot.
        canCancel: !cancelled && !undo && ['owner', 'admin'].includes(user.role), cancelRefusal: cancelled || !['owner', 'admin'].includes(user.role) ? null : undo,
      };
    });
  }

  /** "sq ft": a tile sold by the box can be priced by the sq ft. */
  private rateUnit(line: any) {
    const priced = clean(line.metadata?.snapshot?.pricingUom).toUpperCase();
    if (line.priceRateBasis === 'AREA') return ['SQM', 'M2'].includes(priced) ? 'sq m' : 'sq ft';
    return line.priceRateBasis === 'PIECE' ? 'pc' : clean(line.unit).toLowerCase();
  }

  // ---------------------------------------------------------------- undo

  /** Why a counter sale cannot simply be undone, or null when it can. */
  private undoRefusal(order: any, payments: any[], slips: any[], slipLines: any[], invoiced: boolean): string | null {
    const instead = 'Record a return instead.';
    if (indiaDay(order.createdAt) !== indiaDay(new Date())) return `${order.orderNumber} was not made today. ${instead}`;
    if (invoiced) return `${order.orderNumber} has an invoice. ${instead}`;
    if (slipLines.some((row) => num(row.returnedQuantity) > 0)) return `Some goods of ${order.orderNumber} already came back. ${instead}`;
    if (!slips.length || slips.some((row) => row.status !== 'delivered')) return `The slip of ${order.orderNumber} was changed. ${instead}`;
    const kept = payments.filter((row) => row.status === 'posted' && paise(row.unappliedAmount) === paise(row.amount));
    if (kept.length !== payments.length || kept.reduce((sum, row) => sum + paise(row.amount), 0) !== paise(order.totalAmount)) return `A payment of ${order.orderNumber} was cancelled or changed, so the sale cannot be cancelled in one step. If the goods came back, record a return. If the customer kept them, take the payment on the order.`;
    return null;
  }

  /** Same day, by an owner or admin: goods back on the shelf, order cancelled, money given back the way it was paid. */
  async cancel(id: string, reasonInput: string, user: SessionUser) {
    if (!['owner', 'admin'].includes(user.role)) throw new ForbiddenException('Only an owner or admin can cancel a counter sale. You can record a return instead.');
    await this.saved(async (tx) => {
      const order = await tx.salesOrder.findUnique({ where: { id: clean(id) } });
      if (!order || order.channel !== 'counter') throw new NotFoundException('Counter sale not found.');
      if (order.status === 'cancelled') return;
      const [payments, slips, slipLines, invoices] = await Promise.all([
        tx.customerPayment.findMany({ where: { salesOrderId: order.id }, orderBy: { createdAt: 'asc' } }),
        tx.dispatchChallan.findMany({ where: { salesOrderId: order.id }, orderBy: { challanNumber: 'asc' } }),
        tx.dispatchLine.findMany({ where: { salesOrderId: order.id }, orderBy: { id: 'asc' } }),
        tx.salesInvoice.count({ where: { salesOrderId: order.id, status: { not: 'void' } } }),
      ]) as [any[], any[], any[], number];
      const refusal = this.undoRefusal(order, payments, slips, slipLines, invoices > 0);
      if (refusal) throw new BadRequestException(refusal);
      const reason = await readReason(tx, 'order_cancel', reasonInput, { min: 3, missing: 'Choose why the sale is cancelled.' });
      const why = `Other: Counter sale ${order.orderNumber} cancelled. ${reason.text}`;
      // Each slip is from one godown, so its goods go back to that godown.
      for (const slip of slips) {
        const lines = slipLines.filter((row) => row.challanId === slip.id);
        await this.operations.createReturnOrder({
          salesOrderId: order.id, challanId: slip.id, customerId: order.customerId, locationId: lines[0]?.locationId, receive: true, reason: why, refundAmount: 0,
          idempotencyKey: `counter-cancel:${slip.id}`, metadata: { source: 'counter_sale_cancel' },
          lines: lines.map((row) => ({ dispatchLineId: row.id, productId: row.productId, sku: row.sku, name: row.name, quantity: num(row.deliveredQuantity), disposition: 'resell' })),
        }, user.id, tx);
      }
      await this.quotes.cancelSalesOrderTx(tx, order.id, reason.text, user.id, { viaQuoteCancel: false });
      for (const row of payments) await this.receivables.refundOrderAdvance(row.id, why, user.id, row.paymentMode, num(row.amount), tx);
      await saveReasonUse(tx, reason, { entityType: 'SalesOrder', entityId: order.id, actorUserId: user.id, amount: num(order.totalAmount) });
      const back = payments.map((row) => `${rupees(row.amount)} by ${String(row.paymentMode).replace(/_/g, ' ')}`).join(' and ');
      await tx.auditEvent.create({ data: { id: ulid(), actorUserId: user.id, action: 'counter_sale.cancel', entityType: 'SalesOrder', entityId: order.id, summary: `Counter sale ${order.orderNumber} cancelled: goods back in stock, ${back} given back. Reason: ${reason.text}`, metadata: { salesOrderId: order.id, reason: reason.text } } });
      const told = { title: `Counter sale cancelled: ${rupees(order.totalAmount)}`, message: `${order.orderNumber} was cancelled by ${user.name}: ${reason.text}. The goods are back in stock and ${back} was given back.`, type: 'counter_sale_cancelled', entityType: 'SalesOrder', entityId: order.id, href: `/dashboard/orders/${order.id}` };
      const seller = order.ownerId === user.id ? null : await tx.user.findUnique({ where: { id: order.ownerId }, select: { id: true, role: true } });
      await tx.notification.createMany({ data: [{ id: ulid(), ...told, targetRole: 'owner' }, ...(seller && seller.role !== 'owner' ? [{ id: ulid(), ...told, targetUserId: seller.id }] : [])] });
    });
    return this.sale(id, user);
  }
}
