import { Injectable, NotFoundException } from '@nestjs/common';
import { ulid } from 'ulid';
import { PrismaService } from '../prisma/prisma.service';
import { fillBackordersTx, fillableQuantity, waitingBackordersByProductTx, type BackorderFill } from '../common/backorder-fill';
import { isReservableLocation } from '../common/lot-allocation';
import { withSerializableRetry } from '../common/serializable-retry';
import { toSellingQtyCeil, toSellingQtyFloor } from '../common/stock-units';

/** A row of "free stock, order waiting": quantities in the order line's selling unit (boxes for a boxed tile). */
export interface WaitingWithFreeRow {
  salesOrderId: string;
  orderNumber: string;
  salesOrderLineId: string;
  productId: string;
  sku: string;
  name: string;
  unit: string;
  waitingQuantity: number;
  freeQuantity: number;
  /** What the standard fill would give this line now (stock goes to earlier orders in the fill order first). */
  canFillQuantity: number;
  customerId: string | null;
  ownerId: string | null;
  promisedDate: Date | null;
  owed: boolean;
  waitingSince: Date | null;
}

export interface RerunResult {
  filled: Array<{ salesOrderId: string | null; orderNumber: string; salesOrderLineId: string; productId: string; sku: string; quantity: number; unit: string; completed: boolean; remainingText: string; text: string }>;
  checkedProducts: number;
}

/** Stock reaching waiting orders: repair runs and the "free stock, order waiting" check. */
@Injectable()
export class AllocationService {
  constructor(private readonly prisma: PrismaService) {}

  /** Reservable free stock (base units) per product, one query. Same locations as reservableLotQuantityTx. */
  private async freeByProduct(productIds: string[]): Promise<Map<string, number>> {
    const free = new Map<string, number>();
    if (!productIds.length) return free;
    const balances = await (this.prisma as any).inventoryLotBalance.findMany({
      where: { available: { gt: 0 }, lot: { productId: { in: productIds }, status: 'active' } },
      select: { available: true, lot: { select: { productId: true } }, location: { select: { id: true, code: true, type: true, status: true, metadata: true } } },
    });
    for (const row of balances as any[]) {
      if (!isReservableLocation(row.location)) continue;
      const productId = row.lot.productId;
      free.set(productId, (free.get(productId) || 0) + Number(row.available || 0));
    }
    return free;
  }

  /** Products with a waiting reservation, optionally narrowed to some orders or one product; the smallest waiting row per product. */
  private async waitingProducts(args: { salesOrderIds?: string[] | null; productId?: string | null }): Promise<Map<string, number>> {
    const orderIds = (args.salesOrderIds || []).filter(Boolean);
    const rows = await (this.prisma as any).reservation.groupBy({
      by: ['productId'],
      where: {
        status: 'backordered', quantity: { gt: 0 }, ...(args.productId ? { productId: args.productId } : {}),
        ...(args.salesOrderIds ? { salesOrderId: { in: orderIds } } : {}),
      },
      _min: { quantity: true },
    });
    return new Map((rows as any[]).filter((row) => row.productId).map((row) => [row.productId, Number(row._min?.quantity || 0)]));
  }

  /** Products with a waiting reservation, optionally narrowed to one order or one product. */
  private async waitingProductIds(args: { salesOrderId?: string | null; productId?: string | null }): Promise<string[]> {
    return Array.from((await this.waitingProducts({ salesOrderIds: args.salesOrderId ? [args.salesOrderId] : null, productId: args.productId })).keys());
  }

  /**
   * Order lines waiting for an item while the same item sits free on the shelf.
   * `canFillQuantity` simulates the standard fill (bought-for, owed, promise date,
   * oldest; whole boxes for box-only tiles). Lines that would get stock now come first.
   * `ownerId` limits the rows to one salesperson's orders; `salesOrderIds` to the orders
   * on screen. A fixed number of queries however many items: an item whose free stock
   * cannot fill even its smallest waiting row (less than a whole box of a box-only tile)
   * is skipped before anything else is read.
   */
  async waitingOrdersWithFreeStock(args: { salesOrderId?: string | null; salesOrderIds?: string[] | null; productId?: string | null; take?: number | null; ownerId?: string | null } = {}): Promise<WaitingWithFreeRow[]> {
    const take = Math.min(500, Math.max(1, Math.trunc(Number(args.take || 50))));
    const scopeIds = args.salesOrderId ? [args.salesOrderId] : args.salesOrderIds ? Array.from(new Set(args.salesOrderIds.filter(Boolean))).slice(0, 500) : null;
    if (scopeIds && !scopeIds.length) return [];
    const smallestWaiting = await this.waitingProducts({ salesOrderIds: scopeIds, productId: args.productId });
    const free = await this.freeByProduct(Array.from(smallestWaiting.keys()));
    const withAnyFree = Array.from(smallestWaiting.keys()).filter((id) => (free.get(id) || 0) > 0);
    if (!withAnyFree.length) return [];
    const products = await this.prisma.product.findMany({ where: { id: { in: withAnyFree } } });
    const productById = new Map((products as any[]).map((row) => [row.id, row]));
    const withFree = withAnyFree.filter((id) => fillableQuantity(productById.get(id), smallestWaiting.get(id) || 0, free.get(id) || 0) > 0);
    if (!withFree.length) return [];
    const scope = scopeIds ? new Set(scopeIds) : null;
    const waitingByProduct = await waitingBackordersByProductTx(this.prisma, withFree);

    type LineAgg = { waiting: number; canFill: number; first: any; rank: number; productId: string };
    const aggregates: LineAgg[] = [];
    for (const productId of withFree) {
      const product = productById.get(productId);
      let left = free.get(productId) || 0;
      const byLine = new Map<string, LineAgg>();
      (waitingByProduct.get(productId) || []).forEach((row, rank) => {
        const quantity = Math.trunc(Number(row.reservation.quantity || 0));
        const take = fillableQuantity(product, quantity, left);
        left -= take;
        const key = row.reservation.salesOrderLineId;
        const agg = byLine.get(key) || { waiting: 0, canFill: 0, first: row, rank, productId };
        agg.waiting += quantity;
        agg.canFill += take;
        byLine.set(key, agg);
      });
      for (const agg of byLine.values()) {
        const order = agg.first.salesOrder;
        if (!order) continue; // legacy quote-only rows have no order page
        if (scope && !scope.has(order.id)) continue;
        if (args.ownerId && order.ownerId !== args.ownerId) continue;
        // A waiting line this stock could never reach (less than one whole box free for a box-only tile).
        if (fillableQuantity(product, agg.waiting, free.get(productId) || 0) <= 0) continue;
        aggregates.push(agg);
      }
    }
    const lineIds = Array.from(new Set(aggregates.map((agg) => agg.first.reservation.salesOrderLineId)));
    const lines = lineIds.length ? await this.prisma.salesOrderLine.findMany({ where: { id: { in: lineIds } } }) : [];
    const lineById = new Map((lines as any[]).map((row) => [row.id, row]));
    const rows: Array<WaitingWithFreeRow & { rank: number }> = [];
    for (const agg of aggregates) {
      const product = productById.get(agg.productId);
      const order = agg.first.salesOrder;
      const lineId = agg.first.reservation.salesOrderLineId;
      const line: any = lineById.get(lineId);
      const freeBase = free.get(agg.productId) || 0;
      const waitingQuantity = toSellingQtyCeil(product, agg.waiting);
      rows.push({
        salesOrderId: order.id,
        orderNumber: order.orderNumber,
        salesOrderLineId: lineId,
        productId: agg.productId,
        sku: product?.sku || line?.sku || '',
        name: product?.name || line?.name || '',
        unit: String(line?.unit || product?.unit || 'PC').toUpperCase(),
        waitingQuantity,
        freeQuantity: toSellingQtyFloor(product, freeBase),
        canFillQuantity: agg.canFill >= agg.waiting ? waitingQuantity : toSellingQtyFloor(product, agg.canFill),
        customerId: order.customerId || null,
        ownerId: order.ownerId || null,
        promisedDate: order.promisedDate || null,
        owed: Boolean(agg.first.reservation.owed),
        waitingSince: agg.first.reservation.createdAt || null,
        rank: agg.rank,
      });
    }
    rows.sort((left, right) => {
      const fillable = Number(right.canFillQuantity > 0) - Number(left.canFillQuantity > 0);
      if (fillable) return fillable;
      return (new Date(left.waitingSince || 0).getTime() - new Date(right.waitingSince || 0).getTime()) || left.rank - right.rank;
    });
    return rows.slice(0, take).map(({ rank: _rank, ...row }) => row);
  }

  /** Every product that has a live backorder and reservable free stock: the post-release repair. */
  async productsToRepair(): Promise<string[]> {
    const productIds = await this.waitingProductIds({});
    const free = await this.freeByProduct(productIds);
    const withFree = productIds.filter((productId) => (free.get(productId) || 0) > 0);
    const waiting = await waitingBackordersByProductTx(this.prisma, withFree);
    return withFree.filter((productId) => (waiting.get(productId) || []).length > 0);
  }

  /**
   * Runs the standard fill again. With an order: for that order's waiting items (stock may go
   * to an earlier order first; the result says where it went). With a product: that item.
   * With neither: every item with a live backorder and free stock. One Serializable
   * transaction per item, so one busy item does not hold back the rest.
   */
  async rerunStockAllocation(args: { salesOrderId?: string | null; productId?: string | null; actorUserId: string }): Promise<RerunResult> {
    let productIds: string[];
    if (args.salesOrderId) {
      const order = await this.prisma.salesOrder.findUnique({ where: { id: args.salesOrderId } });
      if (!order) throw new NotFoundException('Sales order not found');
      productIds = await this.waitingProductIds({ salesOrderId: args.salesOrderId, productId: args.productId });
    } else if (args.productId) {
      productIds = [args.productId];
    } else {
      productIds = await this.productsToRepair();
    }
    const actor = await this.prisma.user.findUnique({ where: { id: args.actorUserId }, select: { name: true } }).catch(() => null);
    const actorName = actor?.name || 'System';
    const filled: BackorderFill[] = [];
    for (const productId of productIds) {
      const fills = await this.withRetry(() => this.prisma.$transaction(async (tx: any) => {
        const rows = await fillBackordersTx(tx, productId, { actorUserId: args.actorUserId, source: 'allocation_rerun' });
        const byOrder = new Map<string, BackorderFill[]>();
        for (const fill of rows) {
          if (!fill.salesOrderId) continue;
          byOrder.set(fill.salesOrderId, [...(byOrder.get(fill.salesOrderId) || []), fill]);
        }
        for (const [salesOrderId, orderFills] of byOrder.entries()) {
          const quantity = orderFills.reduce((sum, fill) => sum + fill.sellingQuantity, 0);
          const first = orderFills[0];
          const stillWaiting = orderFills.some((fill) => !fill.completed);
          await tx.auditEvent.create({
            data: {
              id: ulid(), actorUserId: args.actorUserId, action: 'order.allocation_rerun', entityType: 'SalesOrder', entityId: salesOrderId,
              summary: `${actorName} re-ran stock allocation: ${orderFills.map((fill) => fill.text).join(', ')} of ${first.sku} reserved for ${first.orderNumber}${stillWaiting ? `; ${orderFills.filter((fill) => !fill.completed).map((fill) => fill.remainingText).join(', ')} still waiting` : ''}.`,
              metadata: {
                salesOrderId, salesOrderLineId: first.salesOrderLineId, productId, sku: first.sku, quantity, unit: first.unit,
                completed: !stillWaiting, scope: args.salesOrderId ? 'order' : args.productId ? 'product' : 'all',
                requestedSalesOrderId: args.salesOrderId || null, reservationIds: orderFills.map((fill) => fill.heldReservationId),
              },
            },
          });
        }
        return rows;
      }, { isolationLevel: 'Serializable', timeout: 30000 }));
      filled.push(...fills);
    }
    return {
      filled: filled.map((fill) => ({
        salesOrderId: fill.salesOrderId, orderNumber: fill.orderNumber, salesOrderLineId: fill.salesOrderLineId, productId: fill.productId,
        sku: fill.sku, quantity: fill.sellingQuantity, unit: fill.unit, completed: fill.completed, text: fill.text,
        remainingText: fill.remainingText,
      })),
      checkedProducts: productIds.length,
    };
  }

  /** Same retry rule as every other stock change: P2034, or 40001 from a raw lot-row lock. */
  private withRetry<T>(run: () => Promise<T>, attempts = 4): Promise<T> {
    return withSerializableRetry(run, attempts, 'Someone else changed this stock at the same moment. Refresh the page and try again.');
  }
}
