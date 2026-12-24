import type { PermissionKey } from '../auth/rbac';

/** The right that lets someone say money is in hand. */
export const CONFIRM_RIGHT: PermissionKey = 'payments.confirm_cash';
/** After this long the inbox task turns urgent and unread again. */
const REMIND_AFTER_HOURS = 2;

export const cashTaskKey = (requestId: string) => `work_cash:${requestId}`;

/** The inbox task for money that waits. The service writes it at once and the notifications worker keeps it going, with the same words. */
export function cashWork(request: { id: string; amount: unknown; paymentMode: string; requestedAt: Date | string; metadata?: unknown }, now = new Date()) {
  const meta = (request.metadata as any) || {};
  const late = now.getTime() - new Date(request.requestedAt).getTime() > REMIND_AFTER_HOURS * 3600000;
  const amount = `₹${Number(request.amount).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
  return {
    title: `${request.paymentMode === 'cash' ? 'Cash' : 'Payment'} to confirm: ${amount}`,
    message: `${amount} from ${meta.customerName || 'a customer'}${meta.orderNumber ? ` for ${meta.orderNumber}` : meta.source === 'customer_advance' ? ' as an advance' : ''}, entered by ${meta.requestedByName || 'a colleague'}. ${late ? 'It is still waiting. ' : ''}It does not count as paid until you confirm you have it.`,
    entityType: 'PaymentRequest', entityId: request.id, targetPermission: CONFIRM_RIGHT, priority: late ? 'high' : 'normal',
    href: '/dashboard/approvals', actionLabel: 'Confirm or refuse',
  };
}
