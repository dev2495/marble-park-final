import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { DispatchService } from './dispatch.service';
import { sellingText } from '../common/backorder-fill';

/**
 * The dispatch team's screen (client brief, 4 Dec 2026): what has arrived and whose order it is,
 * a one-step dispatch slip, and delivery closed by the signed challans from the party and the driver.
 * No purchase orders and no planning figures: owners keep the full register for those.
 */

export type BoardTab = 'ready' | 'out' | 'delivered';

/** Pick lists that are still moving through the godown (not sent, not cancelled). */
const OPEN_PICK = ['ready', 'picking', 'picked', 'partial_packed', 'packed', 'completed'];
/** Challans on the "Out for delivery" tab: made but not loaded, on the road, or back from a failed attempt. */
const OUT_STATUSES = ['pending', 'dispatched', 'failed_delivery'];

export interface DispatchBoardArgs {
  tab?: string;
  search?: string;
  ownerId?: string;
  page?: number;
  pageSize?: number;
}

export interface MakeDispatchSlipInput {
  salesOrderId: string;
  vehicleNo: string;
  driverName?: string;
  driverPhone?: string;
  /** True (default): the tempo leaves now, so the slip is marked sent. False: it stays "loading". */
  sendNow?: boolean;
}

const clean = (value: unknown) => String(value ?? '').replace(/\s+/g, ' ').trim();
const lower = (unit: unknown) => clean(unit || 'pc').toLowerCase();

@Injectable()
export class DispatchBoardService {
  constructor(private prisma: PrismaService, private dispatch: DispatchService) {}

  async board(args: DispatchBoardArgs = {}) {
    const tab: BoardTab = args.tab === 'out' || args.tab === 'delivered' ? args.tab : 'ready';
    const pageSize = Math.max(5, Math.min(50, Math.trunc(Number(args.pageSize || 10))));
    const search = clean(args.search).slice(0, 80);
    const ownerId = clean(args.ownerId) || undefined;

    const [ready, outCount, deliveredCount, salespeople] = await Promise.all([
      this.readyOrders({ search, ownerId }),
      this.prisma.dispatchChallan.count({ where: await this.challanWhere(OUT_STATUSES, search, ownerId) }),
      this.prisma.dispatchChallan.count({ where: await this.challanWhere(['delivered'], search, ownerId) }),
      this.salespeople(),
    ]);
    const counts = { ready: ready.length, out: outCount, delivered: deliveredCount };
    const total = counts[tab];
    const pageCount = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(Math.max(1, Math.trunc(Number(args.page || 1))), pageCount);
    const skip = (page - 1) * pageSize;

    const rows = tab === 'ready'
      ? ready.slice(skip, skip + pageSize)
      : await this.challanRows(tab === 'out' ? OUT_STATUSES : ['delivered'], search, ownerId, skip, pageSize, tab === 'delivered');

    return { tab, page, pageSize, pageCount, total, counts, salespeople, rows };
  }

  /**
   * Orders with goods in the godown that are not on a slip yet. Per order line, in base units:
   * stock held for the line (lot holds stay reserved until the challan leaves) minus what already
   * sits on a slip that has not left. Special-order tiles count what was received minus what is on slips.
   */
  async readyOrders(args: { search?: string; ownerId?: string; salesOrderId?: string } = {}) {
    const orderWhere: any = { status: { not: 'cancelled' } };
    if (args.ownerId) orderWhere.ownerId = args.ownerId;
    if (args.salesOrderId) orderWhere.id = args.salesOrderId;
    if (args.search) {
      orderWhere.OR = [
        { orderNumber: { contains: args.search, mode: 'insensitive' } },
        { customer: { is: { OR: [
          { name: { contains: args.search, mode: 'insensitive' } },
          { mobile: { contains: args.search } },
          { city: { contains: args.search, mode: 'insensitive' } },
        ] } } },
        { lineItems: { some: { OR: [
          { name: { contains: args.search, mode: 'insensitive' } },
          { sku: { contains: args.search, mode: 'insensitive' } },
        ] } } },
      ];
    }

    const holds = await (this.prisma as any).lotReservation.findMany({
      where: { status: 'reserved', quantity: { gt: 0 }, salesOrderLine: { order: { is: orderWhere } } },
      select: {
        salesOrderLineId: true, quantity: true, reservedAt: true,
        lot: { select: { receivedAt: true } },
        location: { select: { name: true, code: true } },
      },
    }) as any[];
    const demands = await (this.prisma as any).purchaseDemand.findMany({
      where: { sourceType: 'tile_special_order', receivedQuantity: { gt: 0 } },
      select: { sourceOrderId: true, sku: true, receivedQuantity: true, updatedAt: true, metadata: true },
    }).catch(() => []) as any[];
    const specialOrderIds = Array.from(new Set(demands.map((row) => row.sourceOrderId).filter(Boolean))) as string[];
    const specialLines = specialOrderIds.length
      ? await this.prisma.salesOrderLine.findMany({
        where: { productId: null, salesOrderId: { in: specialOrderIds }, status: { not: 'cancelled' }, order: { is: orderWhere } } as any,
      }) as any[]
      : [];

    const lineIds = Array.from(new Set([...holds.map((row) => row.salesOrderLineId), ...specialLines.map((row) => row.id)]));
    if (!lineIds.length) return [];

    const [lines, onSlips] = await Promise.all([
      this.prisma.salesOrderLine.findMany({ where: { id: { in: lineIds } }, orderBy: { lineNo: 'asc' } }) as Promise<any[]>,
      // On a slip that has not left the godown (stock lines), or on any live slip (special-order lines, which hold no lots).
      this.prisma.dispatchLine.findMany({
        where: { salesOrderLineId: { in: lineIds }, status: { notIn: ['cancelled', 'returned'] } },
        select: { salesOrderLineId: true, packedQuantity: true, status: true },
      }) as Promise<any[]>,
    ]);
    const productIds = Array.from(new Set(lines.map((line) => line.productId).filter(Boolean))) as string[];
    const products = productIds.length ? await this.prisma.product.findMany({ where: { id: { in: productIds } } }) as any[] : [];
    const productById = new Map(products.map((row) => [row.id, row]));

    const heldByLine = new Map<string, { qty: number; arrivedAt: number; places: Set<string> }>();
    for (const hold of holds) {
      const row = heldByLine.get(hold.salesOrderLineId) || { qty: 0, arrivedAt: 0, places: new Set<string>() };
      row.qty += Number(hold.quantity || 0);
      const arrived = Math.max(new Date(hold.reservedAt || 0).getTime(), new Date(hold.lot?.receivedAt || 0).getTime());
      row.arrivedAt = Math.max(row.arrivedAt, arrived);
      const place = clean(hold.location?.name || hold.location?.code);
      if (place) row.places.add(place);
      heldByLine.set(hold.salesOrderLineId, row);
    }
    const waitingOnSlip = new Map<string, number>();
    const onLiveSlips = new Map<string, number>();
    for (const row of onSlips) {
      const qty = Number(row.packedQuantity || 0);
      onLiveSlips.set(row.salesOrderLineId, (onLiveSlips.get(row.salesOrderLineId) || 0) + qty);
      if (row.status === 'packed') waitingOnSlip.set(row.salesOrderLineId, (waitingOnSlip.get(row.salesOrderLineId) || 0) + qty);
    }

    const byOrder = new Map<string, { arrivedAt: number; lines: any[] }>();
    for (const line of lines) {
      let readyQty = 0;
      let arrivedAt = 0;
      let qtyText = '';
      let places: string[] = [];
      const product = line.productId ? productById.get(line.productId) : null;
      if (line.productId) {
        const held = heldByLine.get(line.id);
        if (!held) continue;
        readyQty = Math.max(0, held.qty - (waitingOnSlip.get(line.id) || 0));
        arrivedAt = held.arrivedAt;
        places = Array.from(held.places);
        qtyText = product ? sellingText(product, readyQty) : `${readyQty} ${lower(line.unit)}`;
      } else {
        const demand = demands.find((row) => row.sourceOrderId === line.salesOrderId && String(row.metadata?.salesOrderLineId || '') === line.id)
          || demands.find((row) => row.sourceOrderId === line.salesOrderId && row.sku === line.sku);
        if (!demand) continue;
        const sent = onLiveSlips.get(line.id) || 0;
        readyQty = Math.max(0, Math.min(Number(line.orderedQuantity || 0), Number(demand.receivedQuantity || 0)) - sent);
        arrivedAt = new Date(demand.updatedAt || 0).getTime();
        qtyText = `${readyQty} ${lower(line.unit)}`;
      }
      if (readyQty <= 0) continue;
      const stillToCome = Math.max(0, Number(line.backorderedQuantity || 0));
      const group = byOrder.get(line.salesOrderId) || { arrivedAt: 0, lines: [] };
      group.arrivedAt = Math.max(group.arrivedAt, arrivedAt);
      group.lines.push({
        id: line.id,
        name: line.name,
        sku: line.sku,
        finish: line.finish || null,
        brand: line.brand || null,
        specialOrder: !line.productId,
        quantity: readyQty,
        quantityText: qtyText,
        stillToCome: stillToCome > 0 ? `${stillToCome} ${lower(line.unit)} still to come` : null,
        places,
        arrivedAt: arrivedAt ? new Date(arrivedAt).toISOString() : null,
      });
      byOrder.set(line.salesOrderId, group);
    }
    if (!byOrder.size) return [];

    const orders = await this.prisma.salesOrder.findMany({
      where: { id: { in: Array.from(byOrder.keys()) } },
      include: { customer: { select: { id: true, name: true, mobile: true, city: true, siteAddress: true } }, owner: { select: { id: true, name: true } } },
    } as any) as any[];
    return orders
      .map((order) => {
        const group = byOrder.get(order.id)!;
        return {
          salesOrderId: order.id,
          orderNumber: order.orderNumber,
          deliverComplete: Boolean(order.deliverComplete),
          customer: order.customer,
          salesperson: order.owner ? { id: order.owner.id, name: order.owner.name } : null,
          arrivedAt: group.arrivedAt ? new Date(group.arrivedAt).toISOString() : null,
          lines: group.lines,
        };
      })
      .sort((a, b) => String(b.arrivedAt || '').localeCompare(String(a.arrivedAt || '')) || String(b.orderNumber).localeCompare(String(a.orderNumber)));
  }

  private async challanWhere(statuses: string[], search?: string, ownerId?: string) {
    const where: any = { status: { in: statuses } };
    const and: any[] = [];
    if (ownerId) and.push({ salesOrder: { is: { ownerId } } });
    if (search) {
      // A product on the challan (SKU or name), as the search box promises, through its sent lines.
      const productLines = await this.prisma.dispatchLine.findMany({
        where: { OR: [{ sku: { contains: search, mode: 'insensitive' } }, { name: { contains: search, mode: 'insensitive' } }] },
        select: { challanId: true }, distinct: ['challanId'], take: 500,
      } as any);
      const challanIds = (productLines as any[]).map((row) => row.challanId).filter(Boolean);
      const digits = search.replace(/\D/g, '');
      and.push({ OR: [
        { challanNumber: { contains: search, mode: 'insensitive' } },
        { vehicleNumber: { contains: search, mode: 'insensitive' } },
        { customer: { is: { OR: [{ name: { contains: search, mode: 'insensitive' } }, ...(digits.length >= 4 ? [{ mobile: { contains: digits.slice(-10) } }] : [])] } } },
        { salesOrder: { is: { orderNumber: { contains: search, mode: 'insensitive' } } } },
        ...(challanIds.length ? [{ id: { in: challanIds } }] : []),
      ] });
    }
    if (and.length) where.AND = and;
    return where;
  }

  private async challanRows(statuses: string[], search: string, ownerId: string | undefined, skip: number, take: number, delivered: boolean) {
    const challans = await this.prisma.dispatchChallan.findMany({
      where: await this.challanWhere(statuses, search, ownerId),
      orderBy: delivered ? [{ deliveredAt: 'desc' }, { createdAt: 'desc' }] : [{ createdAt: 'desc' }],
      skip,
      take,
      include: {
        customer: { select: { id: true, name: true, mobile: true, city: true } },
        salesOrder: { select: { id: true, orderNumber: true, owner: { select: { id: true, name: true } } } },
      },
    } as any) as any[];
    const productIds = Array.from(new Set(challans.flatMap((row) => (Array.isArray(row.lines) ? row.lines : []).map((line: any) => line?.productId)).filter(Boolean))) as string[];
    const products = productIds.length ? await this.prisma.product.findMany({ where: { id: { in: productIds } } }) as any[] : [];
    const productById = new Map(products.map((row) => [row.id, row]));
    return challans.map((row) => {
      const proof: any = row.proof || {};
      const items = (Array.isArray(row.lines) ? row.lines : []).map((line: any) => {
        const product = line?.productId ? productById.get(line.productId) : null;
        const qty = Number(line?.dispatchQty || 0);
        return { name: clean(line?.name || line?.sku), quantityText: product ? sellingText(product, qty) : `${qty} ${lower(line?.orderUnit || line?.unit)}` };
      });
      return {
        id: row.id,
        challanNumber: row.challanNumber,
        status: row.status,
        createdAt: row.createdAt,
        dispatchedAt: row.dispatchedAt,
        deliveredAt: row.deliveredAt,
        transportMode: row.transportMode,
        vehicleNumber: row.vehicleNumber,
        driverName: row.driverName,
        driverPhone: row.contactPhone,
        contactPhone: row.contactPhone,
        transporterName: row.transporterName,
        siteAddress: row.siteAddress,
        customer: row.customer,
        salesOrderId: row.salesOrder?.id || row.salesOrderId,
        orderNumber: row.salesOrder?.orderNumber || null,
        salesperson: row.salesOrder?.owner ? { id: row.salesOrder.owner.id, name: row.salesOrder.owner.name } : null,
        items,
        proof: delivered ? {
          partyChallanSigned: Boolean(proof.partyChallanSigned),
          driverChallanSigned: Boolean(proof.driverChallanSigned),
          proofType: proof.proofType || null,
          proofUrl: proof.proofUrl || null,
          receivedByName: proof.receivedByName || null,
        } : null,
      };
    });
  }

  /** Everyone who owns a sales order, for the salesperson chips. */
  private async salespeople() {
    const owners = await this.prisma.salesOrder.findMany({ distinct: ['ownerId'], select: { ownerId: true } } as any) as any[];
    const ids = owners.map((row) => row.ownerId).filter(Boolean);
    if (!ids.length) return [];
    const users = await this.prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } } as any) as any[];
    return users.map((user) => ({ id: user.id, name: clean(user.name) || 'Unnamed' })).sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * One step from "arrived" to a dispatch slip: finishes any pick already started for the order,
   * picks and packs everything else held for it at each godown, and makes one slip per godown
   * (special-order tiles ride on the first). Every step goes through the same checks as the
   * detailed pick and challan screens, so deliver-complete orders, part boxes and stock rules hold.
   */
  async makeDispatchSlip(input: MakeDispatchSlipInput, actorUserId: string, actorRole = '') {
    const salesOrderId = clean(input.salesOrderId);
    const order = await this.prisma.salesOrder.findUnique({ where: { id: salesOrderId } }) as any;
    if (!order) throw new NotFoundException('Sales order not found');
    const transport = { transportMode: 'vehicle', vehicleNo: input.vehicleNo, driverName: input.driverName, driverPhone: input.driverPhone };
    // Refuse a bad vehicle number before anything in the godown moves.
    this.dispatch.validateTransport(transport);
    const job = await this.dispatch.createJob({ salesOrderId: order.id, customerId: order.customerId });

    const before = (await this.readyOrders({ salesOrderId: order.id }))[0];
    if (!before) throw new BadRequestException(`Nothing for ${order.orderNumber} is in the godown to send yet.`);
    let specialPending = before.lines
      .filter((line: any) => line.specialOrder)
      .map((line: any) => ({ salesOrderLineId: line.id, dispatchQty: line.quantity }));

    const created: any[] = [];
    const makeSlip = async (pickListId?: string) => {
      const challan = await this.dispatch.createChallan({
        dispatchJobId: job.id,
        salesOrderId: order.id,
        ...(pickListId ? { pickListId } : {}),
        ...transport,
        ...(specialPending.length ? { lines: JSON.stringify(specialPending) } : {}),
      }, actorUserId, actorRole);
      specialPending = [];
      created.push(challan);
    };

    // 1. Picks someone already started: finish them as they stand and put them on a slip.
    const started = await this.prisma.pickList.findMany({ where: { salesOrderId: order.id, status: { in: OPEN_PICK } }, orderBy: { createdAt: 'asc' } }) as any[];
    for (const pick of started) {
      const done = await this.finishPick(pick.id, actorUserId);
      if (done) await makeSlip(done.id);
    }

    // 2. Stock held for the order and not on any pick yet: one new pick per godown, in full.
    const freeByLocation = await this.freeHolds(order.id);
    for (const [locationId, rows] of freeByLocation) {
      const pick = await this.dispatch.createPickList({ salesOrderId: order.id, locationId, lines: JSON.stringify(rows) }, actorUserId);
      const done = await this.finishPick(pick.id, actorUserId);
      if (done) await makeSlip(done.id);
    }

    // 3. Special-order tiles with no stock pick to ride on.
    if (specialPending.length) await makeSlip();
    if (!created.length) throw new BadRequestException(`Nothing for ${order.orderNumber} is in the godown to send yet.`);

    const sendNow = input.sendNow !== false;
    const slips: any[] = [];
    for (const challan of created) {
      const row = sendNow ? await this.dispatch.updateChallanStatus(challan.id, 'dispatched', actorUserId) : challan;
      slips.push({ id: row.id, challanNumber: row.challanNumber, status: row.status });
    }
    return { orderNumber: order.orderNumber, slips };
  }

  /** Stock held for the order's lines that no open pick claims yet, per godown, as pick request rows. */
  private async freeHolds(salesOrderId: string) {
    const holds = await (this.prisma as any).lotReservation.findMany({
      where: { status: 'reserved', quantity: { gt: 0 }, salesOrderLine: { salesOrderId } },
      select: { salesOrderLineId: true, lotId: true, locationId: true, quantity: true },
    }) as any[];
    const picked = await this.prisma.pickLine.findMany({
      where: {
        salesOrderLine: { salesOrderId },
        status: { notIn: ['dispatched', 'cancelled', 'returned'] },
        pickList: { status: { in: [...OPEN_PICK, 'challan_created'] } },
      } as any,
      select: { salesOrderLineId: true, lotId: true, locationId: true, requestedQuantity: true },
    }) as any[];
    const claimed = new Map<string, number>();
    for (const line of picked) {
      const key = `${line.salesOrderLineId}:${line.lotId}:${line.locationId}`;
      claimed.set(key, (claimed.get(key) || 0) + Number(line.requestedQuantity || 0));
    }
    const free = new Map<string, number>();
    for (const hold of holds) {
      const key = `${hold.salesOrderLineId}:${hold.lotId}:${hold.locationId}`;
      free.set(key, (free.get(key) || 0) + Number(hold.quantity || 0));
    }
    const byLocation = new Map<string, any[]>();
    for (const [key, qty] of free) {
      const left = qty - (claimed.get(key) || 0);
      if (left <= 0) continue;
      const [salesOrderLineId, lotId, locationId] = key.split(':');
      byLocation.set(locationId, [...(byLocation.get(locationId) || []), { salesOrderLineId, lotId, locationId, quantity: left }]);
    }
    return byLocation;
  }

  /**
   * Walks a pick to "completed". Lines nobody has picked yet are taken in full; lines a picker
   * already counted keep their count. Returns null when nothing on it can go (all counted as zero).
   */
  private async finishPick(pickListId: string, actorUserId: string) {
    let pick = await this.prisma.pickList.findUnique({ where: { id: pickListId }, include: { lines: true } }) as any;
    if (!pick) return null;
    const live = () => (pick.lines as any[]).filter((line) => line.status !== 'cancelled');
    if (pick.status === 'ready' || pick.status === 'picking') {
      const rows = live().map((line) => ({ pickLineId: line.id, pickedQuantity: line.pickedAt ? Number(line.pickedQuantity || 0) : Number(line.requestedQuantity || 0) }));
      pick = await this.dispatch.transitionPickList(pick.id, 'pick', { lines: JSON.stringify(rows) }, actorUserId);
    }
    if (['picking', 'picked', 'partial_packed'].includes(pick.status)) {
      const rows = live().map((line) => ({ pickLineId: line.id, packedQuantity: Number(line.pickedQuantity || 0) }));
      if (!rows.some((row) => row.packedQuantity > 0)) return null;
      pick = await this.dispatch.transitionPickList(pick.id, 'pack', { lines: JSON.stringify(rows) }, actorUserId);
    }
    if (['packed', 'partial_packed'].includes(pick.status)) {
      pick = await this.dispatch.transitionPickList(pick.id, 'complete', {}, actorUserId);
    }
    return pick.status === 'completed' ? pick : null;
  }
}
