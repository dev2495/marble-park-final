import { ForbiddenException } from '@nestjs/common';
import { isPrivileged, type SessionUser } from '../auth/session-context';

/**
 * Whose customer is it? Owners, admins and sales managers may correct any customer. Everybody else may correct
 * one they added, or one they have a lead, quote or order with. Searching stays open to all.
 */
export async function customersThisPersonMayEdit(prisma: any, user: SessionUser, ids: string[]): Promise<Set<string>> {
  if (isPrivileged(user)) return new Set(ids);
  if (!['sales', 'office_staff'].includes(user.role) || !ids.length) return new Set();
  const mine = { where: { ownerId: user.id, customerId: { in: ids } }, select: { customerId: true }, distinct: ['customerId'] };
  const [added, leads, quotes, orders] = await Promise.all([
    prisma.auditEvent.findMany({ where: { entityType: 'Customer', entityId: { in: ids }, action: { in: ['customer.create', 'customer.quick_add'] }, actorUserId: user.id }, select: { entityId: true } }),
    prisma.lead.findMany(mine), prisma.quote.findMany(mine), prisma.salesOrder.findMany(mine),
  ]);
  return new Set([...added.map((row: any) => row.entityId), ...[...leads, ...quotes, ...orders].map((row: any) => row.customerId)]);
}

export async function assertMayEditCustomer(prisma: any, user: SessionUser, id: string) {
  if (!(await customersThisPersonMayEdit(prisma, user, [id])).has(id)) {
    throw new ForbiddenException('This customer belongs to a colleague. Ask them or a manager to change the details.');
  }
}
