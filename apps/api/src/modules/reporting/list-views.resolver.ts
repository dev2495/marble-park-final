import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Args, Context, ID, Mutation, Query, Resolver } from '@nestjs/graphql';
import { GraphQLJSON } from 'graphql-scalars';
import { ulid } from 'ulid';
import { requireSession, type GraphqlRequestContext } from '../auth/session-context';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Saved views for the work lists: a name and the list's filters, kept per user on the server so a
 * view follows the user to any device. Stored in ReportPreset under reportId "list:<page>" (no new
 * table). An owner or admin can share a view with everyone (sharedRole "*"); one view per user and
 * page can be the default, opened when the page opens without filters in its address.
 */
export const LIST_VIEW_PAGES = ['orders', 'dispatch', 'inventory', 'quotes', 'procurement', 'customers', 'leads', 'payments'] as const;
const MAX_VIEWS_PER_PAGE = 30;
const MAX_CONFIG_BYTES = 4000;

function pageKey(value: unknown): string {
  const page = String(value || '').trim();
  if (!(LIST_VIEW_PAGES as readonly string[]).includes(page)) throw new BadRequestException('Unknown list for a saved view');
  return page;
}

/** Only plain filter values: strings, numbers, booleans, short string lists. */
function cleanFilters(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>).slice(0, 40)) {
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,40}$/.test(key)) continue;
    if (typeof value === 'string') out[key] = value.slice(0, 200);
    else if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
    else if (typeof value === 'boolean') out[key] = value;
    else if (Array.isArray(value)) out[key] = value.filter((item) => typeof item === 'string').slice(0, 20).map((item) => String(item).slice(0, 80));
  }
  if (JSON.stringify(out).length > MAX_CONFIG_BYTES) throw new BadRequestException('This view has too many filters to save');
  return out;
}

const shape = (row: any, userId: string) => ({
  id: row.id,
  page: String(row.reportId).replace(/^list:/, ''),
  name: row.name,
  filters: (row.config as any)?.filters || {},
  isDefault: Boolean(row.isDefault) && row.ownerId === userId,
  shared: row.sharedRole === '*',
  mine: row.ownerId === userId,
  updatedAt: row.updatedAt,
});

@Resolver()
export class ListViewsResolver {
  constructor(private prisma: PrismaService) {}

  @Query(() => [GraphQLJSON])
  async listViews(@Context() ctx: GraphqlRequestContext, @Args('page') page: string) {
    const user = await requireSession(this.prisma, ctx);
    const reportId = `list:${pageKey(page)}`;
    const rows = await (this.prisma as any).reportPreset.findMany({
      where: { reportId, OR: [{ ownerId: user.id }, { sharedRole: '*' }] },
      orderBy: [{ isDefault: 'desc' }, { name: 'asc' }],
      take: 100,
    });
    return rows.map((row: any) => shape(row, user.id));
  }

  @Mutation(() => GraphQLJSON)
  async saveListView(@Context() ctx: GraphqlRequestContext, @Args('input', { type: () => GraphQLJSON }) input: any) {
    const user = await requireSession(this.prisma, ctx);
    const reportId = `list:${pageKey(input?.page)}`;
    const name = String(input?.name || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (!name) throw new BadRequestException('Give the view a name');
    const filters = cleanFilters(input?.filters);
    const shared = Boolean(input?.shared);
    if (shared && !['admin', 'owner'].includes(String(user.role))) throw new ForbiddenException('Only an owner or admin can share a view with everyone');
    const isDefault = Boolean(input?.isDefault);
    return this.prisma.$transaction(async (tx: any) => {
      const existing = input?.id
        ? await tx.reportPreset.findUnique({ where: { id: String(input.id) } })
        : await tx.reportPreset.findUnique({ where: { ownerId_reportId_name: { ownerId: user.id, reportId, name } } });
      if (existing && (existing.ownerId !== user.id || existing.reportId !== reportId)) throw new ForbiddenException('Only the person who saved this view can change it');
      if (!existing && (await tx.reportPreset.count({ where: { ownerId: user.id, reportId } })) >= MAX_VIEWS_PER_PAGE) {
        throw new BadRequestException(`You can keep up to ${MAX_VIEWS_PER_PAGE} views on this list. Delete one first.`);
      }
      if (isDefault) await tx.reportPreset.updateMany({ where: { ownerId: user.id, reportId, isDefault: true }, data: { isDefault: false } });
      const data = { name, config: { filters }, sharedRole: shared ? '*' : null, isDefault, schemaVersion: 1 };
      const row = existing
        ? await tx.reportPreset.update({ where: { id: existing.id }, data })
        : await tx.reportPreset.create({ data: { id: ulid(), ownerId: user.id, reportId, ...data } });
      return shape(row, user.id);
    }).catch((error: any) => {
      if (error?.code === 'P2002') throw new BadRequestException('You already have a view with this name on this list');
      throw error;
    });
  }

  @Mutation(() => Boolean)
  async deleteListView(@Context() ctx: GraphqlRequestContext, @Args('id', { type: () => ID }) id: string) {
    const user = await requireSession(this.prisma, ctx);
    const existing = await (this.prisma as any).reportPreset.findUnique({ where: { id } });
    if (!existing || !String(existing.reportId).startsWith('list:')) throw new NotFoundException('Saved view not found');
    if (existing.ownerId !== user.id) throw new ForbiddenException('Only the person who saved this view can delete it');
    await (this.prisma as any).reportPreset.delete({ where: { id } });
    return true;
  }
}
