import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { ulid } from 'ulid';
import { customersByMobileKey, indianMobile, mobileKey } from '../common/phone';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';

export const ENQUIRY_STATUSES = ['new', 'contacted', 'converted', 'closed'] as const;
const SAME_MESSAGE_MS = 10 * 60 * 1000;
const TOLD_ALREADY_MS = 12 * 60 * 60 * 1000;

function clean(input: unknown, max: number) {
  if (typeof input !== 'string') return '';
  return input.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

/** Enquiries from the public website: kept as they came until a member of staff turns one into a lead. */
@Injectable()
export class WebsiteEnquiriesService {
  constructor(private prisma: PrismaService, private notifications: NotificationsService) {}

  /** Public. Returns what is wrong with the form, or nothing when it was taken. */
  async receive(input: Record<string, unknown>): Promise<string | null> {
    const name = clean(input.name, 80);
    const mobile = indianMobile(typeof input.mobile === 'string' ? input.mobile : '');
    if (name.length < 2) return 'Please tell us your name.';
    if (!mobile) return 'Please enter a 10-digit mobile number.';
    const needs = Array.from(new Set((Array.isArray(input.needs) ? input.needs : [input.needs]).slice(0, 8).map((need) => clean(need, 40)).filter(Boolean)));
    const note = clean(input.note, 500);
    const product = clean(input.product, 120);
    const now = new Date();
    const earlier = await this.prisma.websiteEnquiry.findMany({
      where: { mobile, createdAt: { gt: new Date(now.getTime() - TOLD_ALREADY_MS) } }, orderBy: { createdAt: 'desc' }, take: 20,
    });
    // The same message sent twice (a second tap, a slow line) is one enquiry.
    const twin = earlier.find((row) => now.getTime() - row.createdAt.getTime() < SAME_MESSAGE_MS && row.name === name && row.note === note && row.product === product && JSON.stringify(row.needs) === JSON.stringify(needs));
    if (twin) {
      // Sent again to put right how or where to reach them: the enquiry they already have takes it.
      await this.prisma.websiteEnquiry.update({ where: { id: twin.id }, data: { prefer: input.prefer === 'whatsapp' ? 'whatsapp' : 'call', city: clean(input.city, 80) || twin.city } });
      return null;
    }
    // The hidden field is only ever filled by a robot. It is still kept, under Closed, in case it was not one.
    const trapped = Boolean(clean(input.hp_ref, 20));
    const [customer] = await customersByMobileKey(this.prisma, mobile, { take: 1 });
    const enquiry = await this.prisma.websiteEnquiry.create({ data: {
      id: ulid(), name, mobile, city: clean(input.city, 80), needs, note, product,
      prefer: input.prefer === 'whatsapp' ? 'whatsapp' : 'call',
      page: clean(input.page, 120), campaign: trapped ? 'Looks automatic' : clean(input.campaign, 80),
      status: trapped ? 'closed' : 'new', customerId: customer?.id || null, updatedAt: now,
    } });
    if (trapped || earlier.some((row) => row.status !== 'closed')) return null;
    const wants = [needs.join(', '), product].filter(Boolean).join(' · ');
    await this.notifications.createMany(['sales', 'sales_manager', 'office_staff', 'owner_admin'].map((targetRole) => ({
      title: 'New website lead', message: `${name}${wants ? `: ${wants}` : ' would like a call back'}${customer ? ' (existing customer)' : ''}.`.slice(0, 300),
      type: 'website_lead', entityType: 'WebsiteEnquiry', entityId: enquiry.id, href: '/dashboard/website-leads', targetRole,
    })));
    return null;
  }

  /** `viewerId`: a salesperson, who may open only leads of their own. */
  async list(args: { status?: string; search?: string; take?: number; skip?: number }, viewerId?: string) {
    const status = ENQUIRY_STATUSES.includes(args.status as any) ? args.status : undefined;
    const search = clean(args.search, 80);
    const digits = search.replace(/\D/g, '');
    const matching: any = search ? { OR: [
      ...['name', 'city', 'note', 'product'].map((field) => ({ [field]: { contains: search, mode: 'insensitive' } })),
      ...(digits.length >= 4 ? [{ mobile: { contains: mobileKey(digits) || digits } }] : []),
    ] } : {};
    const where = { ...matching, ...(status ? { status } : {}) };
    const [rows, groups] = await Promise.all([
      this.prisma.websiteEnquiry.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: Math.min(Math.max(Number(args.take) || 25, 1), 100), skip: Math.max(Number(args.skip) || 0, 0) }),
      this.prisma.websiteEnquiry.groupBy({ by: ['status'], where: matching, _count: { _all: true } }),
    ]);
    const counts: Record<string, number> = { new: 0, contacted: 0, converted: 0, closed: 0 };
    for (const group of groups) counts[group.status] = group._count._all;
    const leads = await this.prisma.lead.findMany({ where: { id: { in: rows.map((row) => row.leadId).filter(Boolean) as string[] } }, select: { id: true, ownerId: true } });
    const ownerOf = new Map(leads.map((lead) => [lead.id, lead.ownerId]));
    const [customers, users] = await Promise.all([
      this.prisma.customer.findMany({ where: { id: { in: rows.map((row) => row.customerId).filter(Boolean) as string[] } }, select: { id: true, name: true } }),
      this.prisma.user.findMany({ where: { id: { in: [...rows.map((row) => row.handledBy), ...leads.map((lead) => lead.ownerId)].filter(Boolean) as string[] } }, select: { id: true, name: true } }),
    ]);
    const customerById = new Map(customers.map((row) => [row.id, row]));
    const userById = new Map(users.map((row) => [row.id, row.name]));
    return {
      counts, total: status ? counts[status] : Object.values(counts).reduce((sum, count) => sum + count, 0),
      rows: rows.map(({ handledBy, customerId, ...row }) => ({ ...row, leadOwner: userById.get(ownerOf.get(row.leadId || '') || '') || '', canOpenLead: ownerOf.has(row.leadId || '') && (!viewerId || ownerOf.get(row.leadId || '') === viewerId), customer: customerId ? customerById.get(customerId) || null : null, handledBy: handledBy ? userById.get(handledBy) || '' : '' })),
    };
  }

  private async find(id: string) {
    const enquiry = await this.prisma.websiteEnquiry.findUnique({ where: { id } });
    if (!enquiry) throw new NotFoundException('This website lead was not found.');
    return enquiry;
  }

  /** Staff pressed Call or WhatsApp: a new enquiry is now in hand, and everyone can see whose it is. */
  async contacted(id: string, by: string, actorUserId: string) {
    const way = by === 'whatsapp' ? 'whatsapp' : 'call';
    const enquiry = await this.find(id);
    const now = new Date();
    await this.prisma.websiteEnquiry.updateMany({ where: { id, status: 'new' }, data: { status: 'contacted', handledBy: actorUserId, contactedAt: now, updatedAt: now } });
    await this.audit(actorUserId, 'website_lead.contact', id, `${way === 'whatsapp' ? 'Messaged' : 'Called'} website lead ${enquiry.name}`, { way });
    return this.state(id);
  }

  async setStatus(id: string, status: string, actorUserId: string) {
    if (!['new', 'closed'].includes(status)) throw new BadRequestException('A website lead can be closed or reopened.');
    const enquiry = await this.find(id);
    if (enquiry.status === 'converted') throw new BadRequestException('This is already a lead. Work on it from the Leads page.');
    // Reopened, it goes back to where it was: in hand if someone had contacted them.
    const next = status === 'new' && enquiry.contactedAt ? 'contacted' : status;
    const changed = await this.prisma.websiteEnquiry.updateMany({ where: { id, status: enquiry.status }, data: { status: next, handledBy: next === 'new' ? null : enquiry.handledBy || actorUserId, updatedAt: new Date() } });
    if (!changed.count) throw new BadRequestException('Someone else has just changed this lead. Refresh and look again.');
    await this.audit(actorUserId, 'website_lead.status', id, `${status === 'closed' ? 'Closed' : 'Reopened'} website lead ${enquiry.name}`, { from: enquiry.status, to: next });
    return this.state(id);
  }

  /**
   * Links or creates the customer and opens a lead in the pipeline, once. All of it is saved together or
   * not at all, so an enquiry can neither be stuck as made without a lead nor be made into two.
   */
  async convert(id: string, actorUserId: string) {
    const { mobile } = await this.find(id);
    return this.prisma.$transaction(async (tx) => {
      // One at a time for this number, on the same lock the customer form takes: two people pressing
      // together, or two enquiries from one person, end with one customer.
      await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `customer-mobile:${mobile}`);
      const enquiry = await tx.websiteEnquiry.findUniqueOrThrow({ where: { id } });
      if (enquiry.leadId) return { leadId: enquiry.leadId, created: false };
      const now = new Date();
      const audit = (action: string, entityType: string, entityId: string, summary: string, metadata: Record<string, unknown>) => tx.auditEvent.create({ data: { id: ulid(), actorUserId, action, entityType, entityId, summary, metadata: metadata as any } });
      const needs = (enquiry.needs as string[]).join(', ');
      const [known] = await customersByMobileKey(tx, mobile, { take: 1 });
      const customer = known || await tx.customer.create({ data: {
        id: ulid(), name: enquiry.name, mobile, city: enquiry.city, siteAddress: enquiry.city, notes: 'From the website', tags: ['website'], updatedAt: now,
      } });
      if (!known) await audit('customer.create', 'Customer', customer.id, `Customer ${customer.name} created from a website lead`, { enquiryId: id });
      const wrote = [enquiry.product && `Asked about ${enquiry.product}`, needs && `Looking for ${needs}`, enquiry.note, `Prefers ${enquiry.prefer === 'whatsapp' ? 'WhatsApp' : 'a call'}`].filter(Boolean);
      const lead = await tx.lead.create({ data: {
        id: ulid(), customerId: customer.id, title: `${enquiry.name}: ${needs || enquiry.product || 'Website enquiry'}`.slice(0, 160), source: 'Website', ownerId: actorUserId,
        stage: enquiry.contactedAt ? 'contacted' : 'new', expectedValue: 0, lastContactAt: enquiry.contactedAt || now, nextActionAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
        notes: wrote.join('\n'), updatedAt: now,
      } });
      // On the lead's own timeline too, dated when they wrote, so whoever opens it sees what was asked.
      await tx.activity.create({ data: { id: ulid(), leadId: lead.id, userId: actorUserId, type: 'website_enquiry', message: `From the website. ${wrote.join('. ')}.`, createdAt: enquiry.createdAt } });
      await tx.websiteEnquiry.update({ where: { id }, data: { status: 'converted', leadId: lead.id, customerId: customer.id, handledBy: enquiry.handledBy || actorUserId, updatedAt: now } });
      await audit('lead.create', 'Lead', lead.id, `Lead "${lead.title}" created`, { customerId: customer.id, source: 'Website', enquiryId: id, customerCreated: !known });
      return { leadId: lead.id, created: true };
    });
  }

  private async state(id: string) {
    const { status, contactedAt } = await this.find(id);
    return { id, status, contactedAt };
  }

  private async audit(actorUserId: string, action: string, entityId: string, summary: string, metadata: Record<string, unknown>) {
    await this.prisma.auditEvent.create({ data: { id: ulid(), actorUserId, action, entityType: 'WebsiteEnquiry', entityId, summary, metadata: metadata as any } }).catch(() => null);
  }
}
