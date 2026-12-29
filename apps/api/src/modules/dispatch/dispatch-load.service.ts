import { noteBookingTx } from '../common/stock-bookings';
import { readQty, readUnit } from '../common/stone-view';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { ulid } from 'ulid';
import { refusesPartBox } from '@marble-park/pricing-contract/box-quantity';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { highestNumber, nextDocumentNumber } from '../common/sequence';
import { applyLotStockPostingTx } from '../common/lot-stock-posting';
import { isReservableLocation } from '../common/lot-allocation';
import { sellingText } from '../common/backorder-fill';
import { stockFactor, tidyQuantity } from '../common/stock-units';
import { withSerializableRetry } from '../common/serializable-retry';
import { SAVE_TRIES } from './save-tries';
import { cleanShade, shadeText } from '../common/shade';
import { readReason, type Reason } from '../reasons/reasons';
import { unitLabel } from '../fulfilment/order-readings';
import { SENT_LINE } from '../common/customer-has';
import { DispatchService, OPEN_PICK, type ChallanTransportInput } from './dispatch.service';
import type { DoorMoney } from '../receivables/payment-requests.service';
import { weighItems } from '@marble-park/pricing-contract/item-weight';
import { WEIGHT_FIELDS, goodsPaise, measureGoods, settleLoadTx } from '../transport/trip-costs';
import { saveCostsTx, suggestFreight, type TripCostInput } from '../transport/trip-cost-entry';
import { ewayLimitPaise, readPapers, type PapersInput } from '../transport/eway';
import { linkMastersTx, loadMasters, paperWarnings } from '../transport/transport-links';
import { vehicleKey } from '../transport/freight-rules';

/**
 * One vehicle going out, or one customer collecting: a slip per order and godown, all made together
 * or not at all. Quantities count base units (pieces for a boxed tile), like holds and slips.
 */

export type LoadMode = 'own_vehicle' | 'transporter' | 'self_pickup';
export type LoadBatch = { lotId: string; locationId: string; quantity: number };
export type LoadLine = { salesOrderLineId: string; quantity: number; batches?: LoadBatch[] | null };
export type LoadOrder = {
  salesOrderId: string;
  lines?: LoadLine[];
  /** Everything ready for the order (the older one-step slip). */
  everything?: boolean;
  mixedShadeReason?: string | null;
  partSendReason?: string | null;
};
export type LoadTransport = TripCostInput & {
  transportMode: string;
  vehicleNumber?: string | null;
  driverName?: string | null;
  driverPhone?: string | null;
  transporterName?: string | null;
  collectedBy?: string | null;
  /** Kind of vehicle, when it is not a saved one. */
  vehicleType?: string | null;
  /** Keep a vehicle (and transporter) nobody saved yet. */
  saveVehicle?: boolean | null;
  notes?: string | null;
};
/** One set of LR and e-way details on a load goes on every slip of it. */
export type MakeLoadInput = LoadTransport & PapersInput & { idempotencyKey: string; leavesNow?: boolean | null; orders: LoadOrder[]; /** Pickup handed over now: what the customer paid. */ money?: Array<DoorMoney & { salesOrderId: string }> | null };

type FreeBatch = LoadBatch & { shade: string | null; receivedAt: number };
type Actor = { id: string; role: string };

const num = (value: unknown) => Number(value || 0);
const clean = (value: unknown) => String(value ?? '').replace(/\s+/g, ' ').trim();
const keyOf = (lotId: string, locationId: string) => `${lotId}:${locationId}`;
const CONFLICT = 'Someone else is loading the same goods. Check the list and try again.';

/**
 * Which batches a quantity comes from: one shade that covers it (the shade already sent first), else
 * the oldest goods first. The dispatch screen shows the same choice (load-state.ts).
 */
export function chooseBatches(free: FreeBatch[], quantity: number, sentShades: string[] = []): LoadBatch[] {
  const oldest = [...free].sort((a, b) => a.receivedAt - b.receivedAt);
  const shades = Array.from(new Set(oldest.map((row) => row.shade || '')));
  shades.sort((a, b) => Number(sentShades.includes(b)) - Number(sentShades.includes(a)));
  const covers = shades.find((shade) => oldest.filter((row) => (row.shade || '') === shade).reduce((sum, row) => sum + row.quantity, 0) >= quantity);
  const from = covers === undefined ? oldest : oldest.filter((row) => (row.shade || '') === covers);
  const out: LoadBatch[] = [];
  let left = quantity;
  for (const row of from) {
    if (left <= 0) break;
    const take = Math.min(left, row.quantity);
    out.push({ lotId: row.lotId, locationId: row.locationId, quantity: take });
    left -= take;
  }
  return out;
}

@Injectable()
export class DispatchLoadService {
  constructor(private prisma: PrismaService, private dispatch: DispatchService, private notifications: NotificationsService) {}

  private saved<T>(work: (tx: any) => Promise<T>, outerTx?: any): Promise<T> {
    return outerTx ? work(outerTx) : withSerializableRetry(() => this.prisma.$transaction(work, { isolationLevel: 'Serializable', timeout: 90000, maxWait: 15000 }), SAVE_TRIES, CONFLICT);
  }

  /** The load's transport as the slips store it. Throws the message staff should see. */
  private transport(input: LoadTransport): { mode: LoadMode; slip: ChallanTransportInput; load: any } {
    const mode = clean(input.transportMode) as LoadMode;
    if (!['own_vehicle', 'transporter', 'self_pickup'].includes(mode)) throw new BadRequestException('Choose our vehicle, transporter or customer pickup.');
    const pickup = mode === 'self_pickup';
    const transporterName = mode === 'transporter' ? clean(input.transporterName) : '';
    if (mode === 'transporter' && transporterName.length < 2) throw new BadRequestException("Enter the transporter's name.");
    const slip: ChallanTransportInput = pickup
      ? { transportMode: 'self_pickup', driverName: clean(input.collectedBy || input.driverName), driverPhone: clean(input.driverPhone), notes: clean(input.notes) }
      : { transportMode: 'vehicle', vehicleNo: clean(input.vehicleNumber), driverName: clean(input.driverName), driverPhone: clean(input.driverPhone), transporterName, notes: clean(input.notes) };
    const checked = this.dispatch.validateTransport(slip);
    return {
      mode, slip,
      load: {
        transportMode: mode, vehicleNumber: checked.vehicleNumber, driverName: checked.driverName, driverPhone: checked.contactPhone || null,
        transporterName: checked.transporterName, notes: checked.notes,
      },
    };
  }

  /** Makes every slip of a load in one save. The same key again returns the first load. `outerTx`: a counter sale, saved with its order and payment. */
  async makeDispatchLoad(input: MakeLoadInput, actor: Actor, outerTx?: any) {
    const idempotencyKey = clean(input.idempotencyKey);
    if (idempotencyKey.length < 8 || idempotencyKey.length > 100) throw new BadRequestException('The load could not be saved. Refresh the page and try again.');
    const orders = (input.orders || []).filter((row) => row && clean(row.salesOrderId));
    if (!orders.length) throw new BadRequestException('Tick what is going first.');
    if (orders.length > 40) throw new BadRequestException('A load can take up to 40 orders. Make a second load for the rest.');
    if (new Set(orders.map((row) => row.salesOrderId)).size !== orders.length) throw new BadRequestException('An order is on this load twice.');
    const transport = this.transport(input);
    const leavesNow = input.leavesNow !== false;
    const papers = readPapers(input);
    const money = (input.money || []).filter((row) => num(row?.amount) > 0);
    if (money.length && !(transport.mode === 'self_pickup' && leavesNow)) throw new BadRequestException('Enter the money when the slip is closed.');
    if (money.some((row) => !orders.some((order) => order.salesOrderId === row.salesOrderId))) throw new BadRequestException('Money was entered for an order that is not on this load.');

    const { load, notices } = await this.saved(async (tx) => {
      const first = await tx.dispatchLoad.findUnique({ where: { idempotencyKey } });
      if (first) return { load: await this.describeTx(tx, first.id, { repeated: true }), notices: [] as any[] };
      const now = new Date();
      const loadNumber = await nextDocumentNumber(tx, 'dispatch_load', 'LD', now, {
        existingNumbers: highestNumber(tx, 'DispatchLoad', 'loadNumber'),
      });
      const links = await linkMastersTx(tx, transport.load, { vehicle: input.saveVehicle === true, vehicleType: input.vehicleType }, actor.id);
      const row = await tx.dispatchLoad.create({ data: { id: ulid(), loadNumber, idempotencyKey, ...transport.load, ...links, metadata: { vehicleType: clean(input.vehicleType) || undefined }, createdBy: actor.id, updatedAt: now } });

      const made: any[] = [];
      const pending: any[] = [];
      const unsure = new Set<string>();
      const customers = new Set<string>();
      const partSendOrders: string[] = [];
      for (const request of orders) {
        const slips = await this.slipsForOrderTx(tx, row.id, request, transport.slip, actor);
        customers.add(slips.order.customerId);
        if (slips.partSend) partSendOrders.push(slips.order.id);
        if (transport.mode === 'self_pickup' && customers.size > 1) throw new BadRequestException('Pickup is for one customer at a time. Make a load for each customer.');
        for (const slip of slips.made) { made.push(slip.challan); pending.push(slip.notice); slip.unsureShades.forEach((name: string) => unsure.add(name)); }
      }
      // The owner allowed part of these orders on this load: their slips may leave one by one.
      if (partSendOrders.length) await tx.dispatchLoad.update({ where: { id: row.id }, data: { metadata: { ...(row.metadata as any), partSendOrders }, updatedAt: now } });
      // One stop for each customer, in the order they were put on the load.
      for (const [index, customerId] of Array.from(customers).entries()) await tx.dispatchChallan.updateMany({ where: { loadId: row.id, customerId }, data: { stopOrder: index + 1, ...papers } });
      if (transport.mode === 'self_pickup') await settleLoadTx(tx, row.id, { weigh: true });
      else await saveCostsTx(tx, row.id, input, actor.id, { first: true });
      const taken: any[] = [];
      if (leavesNow) {
        for (const challan of made) {
          if (transport.mode === 'self_pickup') {
            const paid = money.find((entry) => entry.salesOrderId === challan.salesOrderId && !taken.some((done) => done.salesOrderId === entry.salesOrderId));
            const closed = await this.dispatch.deliverTx(tx, challan.id, { proofType: 'signed_challan', partyChallanSigned: true, receivedByName: clean(input.collectedBy) }, actor.id, paid ? { ...paid, slipId: challan.id } : undefined);
            if (paid) taken.push({ salesOrderId: paid.salesOrderId, ...closed.money });
          }
          else await this.dispatch.markLeftTx(tx, challan.id, actor.id);
        }
      }
      await tx.auditEvent.create({ data: {
        id: ulid(), actorUserId: actor.id, action: 'dispatch_load.create', entityType: 'DispatchLoad', entityId: row.id,
        summary: `Made load ${loadNumber} with ${made.length} slip${made.length === 1 ? '' : 's'}: ${made.map((challan) => challan.challanNumber).join(', ')}`.slice(0, 1000),
        metadata: { challanIds: made.map((challan) => challan.id), transportMode: transport.mode, leavesNow },
      } });
      // A load that left already told the salesperson so; the "slip made" note is for one still loading.
      return { load: await this.describeTx(tx, row.id, { unsureShades: Array.from(unsure), money: taken }), notices: leavesNow ? [] : pending };
    }, outerTx);
    await this.notifications.createMany(notices);
    return load;
  }

  /** The older one-step slip: everything ready for one order, on one vehicle. */
  async makeDispatchSlip(input: { salesOrderId: string; vehicleNo: string; driverName?: string; driverPhone?: string; sendNow?: boolean }, actor: Actor) {
    const load = await this.makeDispatchLoad({
      idempotencyKey: ulid(), transportMode: 'own_vehicle', vehicleNumber: input.vehicleNo, driverName: input.driverName, driverPhone: input.driverPhone,
      leavesNow: input.sendNow !== false, orders: [{ salesOrderId: clean(input.salesOrderId), everything: true }],
    }, actor);
    return { orderNumber: load.slips[0]?.orderNumber, slips: load.slips.map((slip: any) => ({ id: slip.id, challanNumber: slip.challanNumber, status: slip.status })) };
  }

  private async describeTx(tx: any, loadId: string, extra: Record<string, unknown> = {}) {
    const load = await tx.dispatchLoad.findUnique({
      where: { id: loadId },
      include: { challans: { orderBy: [{ stopOrder: 'asc' }, { challanNumber: 'asc' }], include: { customer: { select: { name: true } }, salesOrder: { select: { id: true, orderNumber: true } } } } },
    });
    return {
      id: load.id, loadNumber: load.loadNumber, transportMode: load.transportMode, vehicleNumber: load.vehicleNumber,
      slips: load.challans.map((row: any) => ({ id: row.id, challanNumber: row.challanNumber, status: row.status, salesOrderId: row.salesOrder?.id || null, orderNumber: row.salesOrder?.orderNumber || null, customerName: row.customer?.name || 'Customer' })),
      unsureShades: [], repeated: false, ...extra,
    };
  }

  /** What an order still holds in the godown and has not put on a slip, per order line. */
  private async readyTx(tx: any, orderId: string) {
    const [lines, holds, slipLines] = await Promise.all([
      tx.salesOrderLine.findMany({ where: { salesOrderId: orderId }, orderBy: { lineNo: 'asc' } }),
      tx.lotReservation.findMany({
        where: { salesOrderLine: { salesOrderId: orderId }, status: 'reserved', quantity: { gt: 0 } },
        include: { lot: { select: { shade: true, receivedAt: true } } }, orderBy: { reservedAt: 'asc' },
      }),
      tx.dispatchLine.findMany({
        where: { salesOrderId: orderId, status: { notIn: ['cancelled', 'returned'] } },
        select: { salesOrderLineId: true, lotId: true, locationId: true, packedQuantity: true, dispatchedQuantity: true, status: true, lot: { select: { shade: true } } },
      }),
    ]) as [any[], any[], any[]];
    const products = await tx.product.findMany({ where: { id: { in: Array.from(new Set(lines.map((line) => line.productId).filter(Boolean))) } } }) as any[];
    const productById = new Map(products.map((row) => [row.id, row]));
    return lines.map((line) => {
      const product = line.productId ? productById.get(line.productId) || null : null;
      const factor = product ? stockFactor(product) : 1;
      const own = slipLines.filter((row) => row.salesOrderLineId === line.id);
      const onSlips = own.filter((row) => row.status === 'packed');
      const waiting = onSlips.reduce((sum, row) => sum + num(row.packedQuantity), 0);
      const sent = Math.max(own.filter((row) => SENT_LINE.includes(row.status)).reduce((sum, row) => sum + num(row.dispatchedQuantity), 0), tidyQuantity(num(line.dispatchedQuantity) * factor));
      const ordered = Math.round(num(line.orderedQuantity) * factor);
      const batches = new Map<string, FreeBatch>();
      for (const hold of holds.filter((row) => row.salesOrderLineId === line.id)) {
        const key = keyOf(hold.lotId, hold.locationId);
        const batch = batches.get(key) || { lotId: hold.lotId, locationId: hold.locationId, quantity: 0, shade: cleanShade(hold.lot?.shade), receivedAt: new Date(hold.lot?.receivedAt || 0).getTime() };
        batch.quantity += num(hold.quantity);
        batches.set(key, batch);
      }
      for (const row of onSlips) {
        const batch = row.lotId && row.locationId ? batches.get(keyOf(row.lotId, row.locationId)) : null;
        if (batch) batch.quantity -= num(row.packedQuantity);
      }
      const free = Array.from(batches.values()).filter((row) => row.quantity > 0);
      const inGodown = line.productId ? free.reduce((sum, row) => sum + row.quantity, 0) : num(line.allocatedQuantity) - waiting;
      return {
        line, product, ordered, sent, waiting, free,
        ready: line.status === 'cancelled' ? 0 : Math.max(0, Math.min(inGodown, ordered - sent - waiting)),
        sentShades: Array.from(new Set(own.map((row) => cleanShade(row.lot?.shade)).filter(Boolean))) as string[],
      };
    });
  }

  private words(product: any, unit: unknown, quantity: number) {
    return product ? sellingText(product, quantity) : `${quantity} ${unitLabel(unit)}`;
  }

  /** The slips of one order: checks what was asked against what is there, then one slip per godown. */
  private async slipsForOrderTx(tx: any, loadId: string, request: LoadOrder, transport: ChallanTransportInput, actor: Actor) {
    const order = await tx.salesOrder.findUnique({ where: { id: request.salesOrderId } });
    if (!order) throw new NotFoundException('Order not found. Refresh the list.');
    if (['cancelled', 'closed', 'void'].includes(String(order.status || ''))) throw new BadRequestException(`${order.orderNumber} is ${order.status}. Take it off this load.`);
    const ready = await this.readyTx(tx, order.id);
    const byId = new Map(ready.map((row) => [row.line.id, row]));
    const asked: LoadLine[] = request.everything
      ? ready.filter((row) => row.ready > 0).map((row) => ({ salesOrderLineId: row.line.id, quantity: row.ready }))
      : (request.lines || []).filter((row) => num(row.quantity) !== 0);
    if (!asked.length) throw new BadRequestException(`Nothing for ${order.orderNumber} is in the godown to send yet.`);
    if (new Set(asked.map((row) => row.salesOrderLineId)).size !== asked.length) throw new BadRequestException(`An item of ${order.orderNumber} is on this load twice.`);

    const going = new Map<string, number>();
    const byGodown = new Map<string, Array<LoadBatch & { salesOrderLineId: string }>>();
    let special: Array<{ salesOrderLineId: string; dispatchQty: number }> = [];
    for (const row of asked) {
      const entry = byId.get(row.salesOrderLineId);
      if (!entry) throw new BadRequestException(`An item is not on ${order.orderNumber}. Refresh the list.`);
      const { line, product } = entry;
      const quantity = num(row.quantity);
      if (!Number.isInteger(quantity) || quantity < 0) throw new BadRequestException(`${line.name}: enter a whole number.`);
      if (quantity > entry.ready) {
        throw new BadRequestException(entry.ready > 0
          ? `${line.name}: only ${this.words(product, line.unit, entry.ready)} is left to send for ${order.orderNumber}. Someone else may have loaded the rest. Refresh the list and try again.`
          : `${line.name}: nothing is left to send for ${order.orderNumber}. Someone else may have loaded it. Refresh the list.`);
      }
      if (product && refusesPartBox(quantity, entry.ready, product)) throw new BadRequestException(`${line.name} is sold in full boxes of ${stockFactor(product)} pieces.`);
      going.set(line.id, quantity);
      if (!line.productId) { special.push({ salesOrderLineId: line.id, dispatchQty: quantity }); continue; }
      const batches = this.batchesFor(entry, row, order.orderNumber);
      for (const batch of batches) byGodown.set(batch.locationId, [...(byGodown.get(batch.locationId) || []), { ...batch, salesOrderLineId: line.id }]);
    }
    const partSend = await this.partSendTx(tx, order, ready, going, request.partSendReason, actor.role);

    const job = await this.dispatch.createJob({ salesOrderId: order.id, customerId: order.customerId }, tx);
    const keep = await this.finishedPicksTx(tx, order.id, byGodown);
    await this.dispatch.freeOpenPicksTx(tx, order.id, actor.id, 'its goods go on a dispatch load', Array.from(keep.values()));
    const made: any[] = [];
    const slip = async (pickListId?: string) => {
      const result = await this.dispatch.createChallanTx(tx, {
        dispatchJobId: job.id, salesOrderId: order.id, ...(pickListId ? { pickListId } : {}), ...transport,
        ...(special.length ? { lines: special } : {}),
      }, actor.id, actor.role, { loadId, mixedShadeReason: request.mixedShadeReason, partSend: made.length ? null : partSend });
      special = [];
      made.push(result);
    };
    for (const [locationId, rows] of byGodown) {
      const pickId = keep.get(locationId) || (await this.dispatch.createPickListTx(tx, { salesOrderId: order.id, locationId, lines: rows }, actor.id, { forLoad: true })).id;
      await slip(pickId);
    }
    if (special.length) await slip();
    return { order, made, partSend };
  }

  /** The batches staff chose, checked, or the usual choice when none were given. */
  private batchesFor(entry: any, row: LoadLine, orderNumber: string): LoadBatch[] {
    const { line, free, product } = entry;
    const quantity = num(row.quantity);
    const chosen = (row.batches || []).filter((batch) => num(batch.quantity) !== 0);
    if (!chosen.length) return chooseBatches(free, quantity, entry.sentShades);
    const merged = new Map<string, LoadBatch>();
    for (const batch of chosen) {
      if (!Number.isInteger(num(batch.quantity)) || num(batch.quantity) < 0) throw new BadRequestException(`${line.name}: enter a whole number.`);
      const key = keyOf(batch.lotId, batch.locationId);
      merged.set(key, { lotId: batch.lotId, locationId: batch.locationId, quantity: (merged.get(key)?.quantity || 0) + num(batch.quantity) });
    }
    const total = Array.from(merged.values()).reduce((sum, batch) => sum + batch.quantity, 0);
    if (total !== quantity) throw new BadRequestException(`${line.name}: the batches add up to ${this.words(product, line.unit, total)}, not ${this.words(product, line.unit, quantity)}.`);
    for (const batch of merged.values()) {
      const have = free.find((item: FreeBatch) => item.lotId === batch.lotId && item.locationId === batch.locationId)?.quantity || 0;
      if (batch.quantity > have) throw new BadRequestException(`${line.name}: a batch chosen for ${orderNumber} has only ${this.words(product, line.unit, have)} left. Refresh the list and try again.`);
    }
    return Array.from(merged.values());
  }

  /** Deliver complete only: the load must carry everything still owed, unless an owner says why not. */
  private async partSendTx(tx: any, order: any, ready: any[], going: Map<string, number>, reasonText: unknown, role: string): Promise<{ reason: Reason; notReady: string } | null> {
    if (!order.deliverComplete) return null;
    const missing = ready
      .filter((row) => row.line.status !== 'cancelled')
      .map((row) => ({ row, left: row.ordered - row.sent - row.waiting - (going.get(row.line.id) || 0) }))
      .filter((item) => item.left > 0)
      .map((item) => `${item.row.line.name} ${this.words(item.row.product, item.row.line.unit, item.left)}`);
    if (!missing.length) return null;
    const notReady = `Not on this load: ${missing.join(', ')}`;
    if (!clean(reasonText)) throw new BadRequestException(`${order.orderNumber} is set to deliver complete only. ${notReady}. An owner can override.`);
    if (!['owner', 'admin'].includes(role)) throw new BadRequestException(`${order.orderNumber} is set to deliver complete only. Only an owner can send part of it.`);
    return { reason: await readReason(tx, 'part_send', reasonText), notReady };
  }

  /** A pick someone already packed goes as it is, when it holds exactly what is going from its godown. */
  private async finishedPicksTx(tx: any, salesOrderId: string, byGodown: Map<string, Array<LoadBatch & { salesOrderLineId: string }>>) {
    const keep = new Map<string, string>();
    const picks = await tx.pickList.findMany({ where: { salesOrderId, status: { in: OPEN_PICK.filter((status) => ['packed', 'completed'].includes(status)) } }, include: { lines: { include: { dispatchLines: { select: { status: true } } } } } }) as any[];
    for (const pick of picks) {
      const wanted = byGodown.get(pick.locationId);
      const lines = pick.lines.filter((line: any) => line.status !== 'cancelled' && num(line.packedQuantity) > 0);
      if (!wanted || keep.has(pick.locationId) || lines.length !== wanted.length) continue;
      if (lines.some((line: any) => line.dispatchLines.some((row: any) => row.status !== 'cancelled'))) continue;
      const same = lines.every((line: any) => wanted.some((row) => row.salesOrderLineId === line.salesOrderLineId && row.lotId === line.lotId && row.quantity === num(line.packedQuantity)));
      if (same) keep.set(pick.locationId, pick.id);
    }
    return keep;
  }

  /** Another vehicle, driver or cost for a load that has not left: every slip of it together. */
  changeLoadTransport(ids: string[], input: LoadTransport, actor: Actor) {
    const wanted = Array.from(new Set((ids || []).map(clean).filter(Boolean)));
    if (!wanted.length) throw new BadRequestException('Tick at least one slip.');
    const transport = this.transport(input);
    return this.saved(async (tx) => {
      const slips = await tx.dispatchChallan.findMany({ where: { id: { in: wanted } }, select: { id: true, challanNumber: true, loadId: true, customerId: true } }) as any[];
      if (slips.length !== wanted.length) throw new NotFoundException('A slip was not found. Refresh the list.');
      if (transport.mode === 'self_pickup' && new Set(slips.map((row) => row.customerId)).size > 1) throw new BadRequestException('Pickup is for one customer at a time.');
      const loadIds = Array.from(new Set(slips.map((row) => row.loadId).filter(Boolean))) as string[];
      const others = loadIds.length ? await tx.dispatchChallan.count({ where: { loadId: { in: loadIds }, status: { not: 'cancelled' }, id: { notIn: wanted } } }) : 0;
      if (others) throw new BadRequestException('Change the vehicle for every slip of this load together.');
      for (const row of slips) await this.dispatch.updateTransportTx(tx, row.id, transport.slip, actor.id);
      const links = await linkMastersTx(tx, transport.load, { vehicle: input.saveVehicle === true, vehicleType: input.vehicleType }, actor.id);
      for (const id of loadIds) {
        const before = await tx.dispatchLoad.findUnique({ where: { id }, select: { metadata: true } });
        await tx.dispatchLoad.update({ where: { id }, data: { ...transport.load, ...links, metadata: { ...((before.metadata as any) || {}), vehicleType: clean(input.vehicleType) || undefined }, updatedAt: new Date() } });
        // A cost left out of the request stays as it was. A pickup has no vehicle to pay for.
        await saveCostsTx(tx, id, transport.mode === 'self_pickup' ? { freightTerms: 'we_pay', freightCost: 0, loadingCost: 0, otherCost: 0 } : input, actor.id, { linked: true });
      }
      return slips.map((row) => ({ id: row.id, challanNumber: row.challanNumber }));
    });
  }

  /** The older call for one slip. A slip of a load follows the load's rule: all of its slips, or refused. */
  async changeSlipTransport(id: string, input: ChallanTransportInput, actor: Actor) {
    const slip = await this.prisma.dispatchChallan.findUnique({ where: { id: clean(id) }, select: { loadId: true } });
    if (!slip?.loadId) return this.dispatch.updateChallanTransport(id, input, actor.id);
    const transporterName = clean(input.transporterName || input.transporter);
    const pickup = clean(input.transportMode).toLowerCase() === 'self_pickup';
    await this.changeLoadTransport([id], {
      transportMode: pickup ? 'self_pickup' : transporterName ? 'transporter' : 'own_vehicle', vehicleNumber: input.vehicleNumber || input.vehicleNo,
      driverName: input.driverName, collectedBy: input.driverName, driverPhone: input.driverPhone || input.contactPhone, transporterName, notes: input.notes ?? input.remarks,
    }, actor);
    return this.prisma.dispatchChallan.findUnique({ where: { id: clean(id) } });
  }

  /**
   * What a load would weigh, cost and need, before it is made: the panel asks this while staff tick.
   * Nothing is saved. Rates are for people who may see what transport costs.
   */
  async previewLoad(input: { transportMode: string; vehicleNumber?: string | null; vehicleType?: string | null; transporterName?: string | null; orders: LoadOrder[] }, seesCost: boolean) {
    const asked = (input.orders || []).slice(0, 40).flatMap((order) => (order.lines || []).map((line) => ({ id: line.salesOrderLineId, quantity: num(line.quantity) }))).filter((row) => row.quantity > 0);
    const [lines, masters, limit] = await Promise.all([
      this.prisma.salesOrderLine.findMany({ where: { id: { in: asked.map((row) => row.id) } }, include: { order: { select: { id: true, orderNumber: true, customerId: true, charges: true, customer: { select: { name: true, city: true } } } } } } as any) as Promise<any[]>,
      loadMasters(this.prisma), ewayLimitPaise(this.prisma),
    ]);
    const products = await this.prisma.product.findMany({ where: { id: { in: lines.map((line) => line.productId).filter(Boolean) } }, select: WEIGHT_FIELDS }) as any[];
    const productById = new Map(products.map((row) => [row.id, row]));
    const goods = asked.flatMap(({ id, quantity }) => {
      const line = lines.find((row) => row.id === id);
      const product = line ? productById.get(line.productId) || null : null;
      return line ? [{ line, product, productId: line.productId as string | null, salesOrderLineId: line.id as string, quantity, name: line.name as string, value: goodsPaise(line, product, quantity) }] : [];
    });
    const { boxes, ...weight } = measureGoods(goods);
    const orders = Array.from(new Map(goods.map((row) => [row.line.order.id, row.line.order])).values()) as any[];
    const hired = input.transportMode === 'transporter';
    const vehicle = vehicleKey(input.vehicleNumber) ? masters.vehicleOf({ vehicleNumber: input.vehicleNumber }) : null;
    const transporter = hired ? masters.transporterOf({ transporterName: input.transporterName }) : null;
    const stops = new Set(orders.map((order) => order.customerId)).size;
    const rate = seesCost ? await suggestFreight(this.prisma, {
      mode: input.transportMode, transporterId: transporter?.id || null, vehicleType: vehicle?.vehicleType || clean(input.vehicleType) || null,
      areas: Array.from(new Set(orders.map((order) => clean(order.customer?.city)).filter(Boolean))) as string[], kg: weight.kg, partWeighed: weight.missing.length > 0, boxes, stops,
    }) : null;
    const capacityKg = vehicle?.capacityKg || null;
    const weigh = new Map(goods.filter((row) => row.product && weighItems([row]).kg === null).map((row) => [row.product.id, { productId: row.product.id, name: row.name }]));
    return {
      weightKg: weight.kg, about: weight.about, notWeighed: Array.from(weigh.values()), notCounted: weight.missing, boxes, stops, rate,
      vehicle: vehicle ? { saved: true, active: vehicle.status === 'active', vehicleNumber: vehicle.displayNumber, vehicleType: vehicle.vehicleType, capacityKg, papers: paperWarnings(vehicle).map((paper) => paper.text) } : null,
      transporterSaved: Boolean(transporter), overKg: capacityKg && weight.kg && weight.kg > capacityKg ? Math.round((weight.kg - capacityKg) * 100) / 100 : 0,
      eway: limit > 0 ? orders.filter((order) => goods.filter((row) => row.line.order.id === order.id).reduce((sum, row) => sum + row.value, 0) > limit).map((order) => ({ salesOrderId: order.id, customerName: order.customer?.name || order.orderNumber })) : [],
      /** Orders on the load that charge the customer no freight: "already charged" would not be true for them. */
      noFreightCharge: orders.filter((order) => !(Array.isArray(order.charges) ? order.charges : []).some((row: any) => row.kind === 'freight' && num(row.amount) > 0)).map((order) => order.orderNumber),
    };
  }

  // ---------------------------------------------------------------- swap a held batch

  /** Free batches of the same item an order line could take instead of the one it holds. */
  async batchChoices(salesOrderLineId: string) {
    const line = await this.prisma.salesOrderLine.findUnique({ where: { id: clean(salesOrderLineId) } }) as any;
    if (!line?.productId) return [];
    const [product, balances] = await Promise.all([
      this.prisma.product.findUnique({ where: { id: line.productId } }),
      this.prisma.inventoryLotBalance.findMany({ where: { available: { gt: 0 }, lot: { productId: line.productId, status: 'active' } }, include: { lot: true, location: true } }),
    ]) as [any, any[]];
    return balances
      .filter((row) => isReservableLocation(row.location))
      .map((row) => ({
        lotId: row.lotId, lotNumber: row.lot.lotNumber, locationId: row.locationId, place: clean(row.location?.name || row.location?.code),
        shade: cleanShade(row.lot.shade), shadeNotMarked: Boolean(row.lot.shadeNotMarked), shadeText: shadeText(row.lot),
        quantity: num(row.available), text: sellingText(product, num(row.available)), receivedAt: row.lot.receivedAt,
      }))
      .sort((a, b) => new Date(a.receivedAt).getTime() - new Date(b.receivedAt).getTime());
  }

  /**
   * Holds another batch of the same item for an order line. What the line holds in total, and the
   * item's stock in total, stay the same; only which batch is held changes.
   */
  swapHeldBatch(input: { salesOrderLineId: string; fromLotId: string; toLotId: string; locationId: string; toLocationId?: string | null; quantity: number }, actor: Actor) {
    const quantity = num(input.quantity);
    if (!Number.isInteger(quantity) || quantity <= 0) throw new BadRequestException('Enter how many to swap, as a whole number.');
    const toLocationId = clean(input.toLocationId) || input.locationId;
    if (input.fromLotId === input.toLotId && toLocationId === input.locationId) throw new BadRequestException('Choose a different batch.');
    return this.saved(async (tx) => {
      const line = await tx.salesOrderLine.findUnique({ where: { id: clean(input.salesOrderLineId) } });
      if (!line?.productId) throw new NotFoundException('Order item not found. Refresh the list.');
      const [order, product, toBalance] = await Promise.all([
        tx.salesOrder.findUnique({ where: { id: line.salesOrderId } }),
        tx.product.findUnique({ where: { id: line.productId } }),
        tx.inventoryLotBalance.findUnique({ where: { lotId_locationId: { lotId: input.toLotId, locationId: toLocationId } }, include: { lot: true, location: true } }),
      ]);
      if (['cancelled', 'closed', 'void', 'delivered'].includes(String(order?.status || ''))) throw new BadRequestException(`${order.orderNumber} is ${order.status}. Nothing can be swapped.`);
      if (!toBalance || toBalance.lot.productId !== line.productId || toBalance.lot.status !== 'active' || !isReservableLocation(toBalance.location)) throw new BadRequestException('That batch cannot be used for this item. Choose another.');
      if (num(toBalance.available) < quantity) throw new BadRequestException(`Only ${this.words(product, line.unit, num(toBalance.available))} is free in that batch.`);
      await this.dispatch.freeOpenPicksTx(tx, order.id, actor.id, 'a batch was swapped');
      const holds = await tx.lotReservation.findMany({ where: { salesOrderLineId: line.id, lotId: input.fromLotId, locationId: input.locationId, status: 'reserved', quantity: { gt: 0 } }, include: { lot: true }, orderBy: { reservedAt: 'asc' } }) as any[];
      const onSlips = await tx.dispatchLine.aggregate({ where: { salesOrderLineId: line.id, lotId: input.fromLotId, locationId: input.locationId, status: 'packed' }, _sum: { packedQuantity: true } });
      const movable = holds.reduce((sum, row) => sum + num(row.quantity), 0) - num(onSlips._sum?.packedQuantity);
      if (movable < quantity) throw new BadRequestException(movable > 0 ? `Only ${this.words(product, line.unit, movable)} of that batch can be swapped.` : 'That batch is no longer held for this order. Refresh the list.');

      const swapId = ulid();
      const now = new Date();
      let left = quantity;
      for (const hold of holds) {
        if (left <= 0) break;
        const take = Math.min(left, num(hold.quantity));
        left -= take;
        const post = (kind: 'out' | 'in') => applyLotStockPostingTx(tx, {
          productId: line.productId, lotId: kind === 'out' ? input.fromLotId : input.toLotId, locationId: kind === 'out' ? input.locationId : toLocationId,
          idempotencyKey: `batch-swap:${swapId}:${hold.id}:${kind}`, type: kind === 'out' ? 'release' : 'reserve', direction: kind === 'out' ? 'release' : 'reserve',
          quantity: take, reservedDelta: kind === 'out' ? -take : take, reason: `Batch swapped for ${order.orderNumber}`, createdBy: actor.id, relatedQuoteId: order.quoteId || null,
          referenceType: 'Reservation', referenceId: hold.reservationId, sourceDocumentNo: order.orderNumber,
          ...(kind === 'out' ? { requireReserved: true } : { requireAvailable: true }), metadata: { salesOrderLineId: line.id, swapId },
        });
        await post('out');
        await post('in');
        await tx.lotReservation.update({ where: { id: hold.id }, data: take === num(hold.quantity) ? { status: 'released', releasedAt: now, updatedAt: now } : { quantity: num(hold.quantity) - take, updatedAt: now } });
        const unique = { reservationId_lotId_locationId: { reservationId: hold.reservationId, lotId: input.toLotId, locationId: toLocationId } };
        const same = await tx.lotReservation.findUnique({ where: unique });
        if (same) await tx.lotReservation.update({ where: unique, data: { quantity: (same.status === 'reserved' ? num(same.quantity) : 0) + take, status: 'reserved', releasedAt: null, updatedAt: now } });
        else await tx.lotReservation.create({ data: { id: ulid(), reservationId: hold.reservationId, salesOrderLineId: line.id, lotId: input.toLotId, locationId: toLocationId, quantity: take, status: 'reserved', metadata: { swapId, fromLotId: input.fromLotId }, updatedAt: now } });
      }
      await noteBookingTx(tx, { salesOrderLineId: line.id, delta: 0, actorUserId: actor.id, reason: 'Another batch chosen' });
      const from = holds[0].lot;
      const text = `${this.words(product, line.unit, quantity)} of ${line.name} on ${order.orderNumber}: batch ${from.lotNumber} (${shadeText(from)}) changed to ${toBalance.lot.lotNumber} (${shadeText(toBalance.lot)}).`;
      await tx.auditEvent.create({ data: {
        id: ulid(), actorUserId: actor.id, action: 'order.batch_swapped', entityType: 'SalesOrder', entityId: order.id, summary: text,
        metadata: { salesOrderId: order.id, salesOrderLineId: line.id, fromLotId: input.fromLotId, toLotId: input.toLotId, locationId: input.locationId, toLocationId, quantity: readQty(product, quantity), unit: readUnit(product) },
      } });
      return { message: text };
    });
  }
}
