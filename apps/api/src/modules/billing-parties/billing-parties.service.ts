import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ulid } from 'ulid';
import { documentParty } from '@marble-park/pricing-contract/document-party';
import { refuseWalkIn } from '../common/counter-orders';
import { PrismaService } from '../prisma/prisma.service';
import { billToName, checkedBillTo, resolveBillToTx, sameBillTo } from './bill-to';

export type BillingProfileInput = {
  id?: string | null;
  customerId: string;
  name: string;
  gstin?: string | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  isDefault?: boolean | null;
};

/** Saved billing names of a customer, and the bill-to of a sales order. */
@Injectable()
export class BillingPartiesService {
  constructor(private readonly prisma: PrismaService) {}

  async profiles(customerId: string, includeArchived = false) {
    const customer = await this.prisma.customer.findUnique({ where: { id: customerId }, select: { id: true } });
    if (!customer) throw new NotFoundException('Customer not found.');
    return this.prisma.customerBillingProfile.findMany({
      where: { customerId, ...(includeArchived ? {} : { archivedAt: null }) },
      orderBy: [{ archivedAt: { sort: 'asc', nulls: 'first' } }, { isDefault: 'desc' }, { name: 'asc' }],
    });
  }

  /** Add or edit a billing name. GSTIN is checked; with a GSTIN the state comes from it. One default per customer. */
  async saveProfile(input: BillingProfileInput, actorUserId: string) {
    const customerId = String(input.customerId || '').trim();
    if (!customerId) throw new BadRequestException('Select the customer first.');
    refuseWalkIn(customerId);
    const party = checkedBillTo({ name: input.name, gstin: input.gstin, address: input.address, city: input.city, state: input.state });
    if (!party) throw new BadRequestException('Enter the billing name (at least 2 letters).');
    return this.prisma.$transaction(async (tx) => {
      const customer = await tx.customer.findUnique({ where: { id: customerId } });
      if (!customer) throw new NotFoundException('Customer not found.');
      const existing = input.id ? await tx.customerBillingProfile.findUnique({ where: { id: input.id } }) : null;
      if (input.id && !existing) throw new NotFoundException('Billing name not found.');
      if (existing && existing.customerId !== customerId) throw new BadRequestException('That billing name belongs to another customer.');
      if (existing?.archivedAt) throw new BadRequestException(`${existing.name} is archived. Add it again as a new billing name.`);
      const duplicate = await tx.customerBillingProfile.findFirst({
        where: { customerId, archivedAt: null, name: { equals: party.name, mode: 'insensitive' }, ...(existing ? { id: { not: existing.id } } : {}) },
      });
      if (duplicate) throw new BadRequestException(`${customer.name} already has the billing name ${duplicate.name}.`);
      const isDefault = input.isDefault == null ? Boolean(existing?.isDefault) : Boolean(input.isDefault);
      if (isDefault) {
        await tx.customerBillingProfile.updateMany({ where: { customerId, isDefault: true, ...(existing ? { id: { not: existing.id } } : {}) }, data: { isDefault: false, updatedAt: new Date() } });
      }
      const data = { name: party.name, gstin: party.gstin, address: party.address, city: party.city, state: party.state, stateCode: party.stateCode, isDefault, updatedAt: new Date() };
      const saved = existing
        ? await tx.customerBillingProfile.update({ where: { id: existing.id }, data })
        : await tx.customerBillingProfile.create({ data: { id: ulid(), customerId, createdBy: actorUserId, ...data } });
      await tx.auditEvent.create({
        data: {
          id: ulid(), actorUserId, action: existing ? 'customer.billing_name_update' : 'customer.billing_name_add', entityType: 'Customer', entityId: customerId,
          summary: existing ? `Changed billing name ${existing.name}${existing.name !== saved.name ? ` to ${saved.name}` : ''} for ${customer.name}` : `Added billing name ${saved.name} for ${customer.name}`,
          metadata: JSON.parse(JSON.stringify({ profileId: saved.id, before: existing ? { name: existing.name, gstin: existing.gstin, address: existing.address, city: existing.city, state: existing.state, isDefault: existing.isDefault } : null, after: { name: saved.name, gstin: saved.gstin, address: saved.address, city: saved.city, state: saved.state, isDefault: saved.isDefault } })),
        },
      });
      return saved;
    });
  }

  /** Archive, never delete: documents already made out to this name keep their own copy. */
  async archiveProfile(id: string, actorUserId: string) {
    return this.prisma.$transaction(async (tx) => {
      const profile = await tx.customerBillingProfile.findUnique({ where: { id } });
      if (!profile) throw new NotFoundException('Billing name not found.');
      if (profile.archivedAt) return profile;
      const archived = await tx.customerBillingProfile.update({ where: { id }, data: { archivedAt: new Date(), isDefault: false, updatedAt: new Date() } });
      const customer = await tx.customer.findUnique({ where: { id: profile.customerId }, select: { name: true } });
      await tx.auditEvent.create({
        data: { id: ulid(), actorUserId, action: 'customer.billing_name_archive', entityType: 'Customer', entityId: profile.customerId, summary: `Archived billing name ${profile.name} for ${customer?.name || 'customer'}`, metadata: { profileId: id, name: profile.name, gstin: profile.gstin } },
      });
      return archived;
    });
  }

  /**
   * Change who an order is made out to. Allowed only until the order's first invoice:
   * an invoice is frozen, so after it a credit note and a new invoice are the way.
   */
  async setSalesOrderBillTo(salesOrderId: string, billToInput: string | null | undefined, actorUserId: string) {
    return this.prisma.$transaction(async (tx) => {
      const order = await tx.salesOrder.findUnique({ where: { id: salesOrderId } });
      if (!order) throw new NotFoundException('Sales order not found.');
      if (order.status === 'cancelled') throw new BadRequestException(`${order.orderNumber} is cancelled, so its bill-to cannot change.`);
      const customer = await tx.customer.findUnique({ where: { id: order.customerId } });
      const invoice = await tx.salesInvoice.findFirst({ where: { salesOrderId, status: { not: 'void' } }, orderBy: { issueDate: 'asc' } });
      if (invoice) {
        const invoicedTo = documentParty(invoice, customer).billTo.name;
        throw new BadRequestException(`Already invoiced to ${invoicedTo} (${invoice.invoiceNumber}). Raise a credit note to change it.`);
      }
      const next = await resolveBillToTx(tx, order.customerId, billToInput ?? null);
      if (sameBillTo(order.billTo, next)) return order;
      const before = billToName(order.billTo, customer);
      const after = billToName(next, customer);
      const updated = await tx.salesOrder.update({ where: { id: salesOrderId }, data: { billTo: next ? (next as any) : Prisma.DbNull, updatedAt: new Date() } });
      await tx.auditEvent.create({
        data: {
          id: ulid(), actorUserId, action: 'order.bill_to_changed', entityType: 'SalesOrder', entityId: salesOrderId,
          summary: `${order.orderNumber}: bill-to changed from ${before} to ${after}`,
          metadata: JSON.parse(JSON.stringify({ salesOrderId, orderNumber: order.orderNumber, from: order.billTo || null, to: next || null })),
        },
      });
      return updated;
    }, { isolationLevel: 'Serializable', timeout: 15000 });
  }
}
