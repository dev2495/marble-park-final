import { storedToken } from './stored-token';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import type { AppDataLoaders } from '../common/dataloaders';
import { PermissionKey, effectivePermissionsForUser, hasPermission } from './rbac';

export type GraphqlRequestContext = {
  requestId?: string;
  req?: {
    headers?: Record<string, string | string[] | undefined>;
  };
  res?: {
    cookie?: (name: string, value: string, options?: Record<string, unknown>) => void;
    clearCookie?: (name: string, options?: Record<string, unknown>) => void;
  };
  loaders?: AppDataLoaders;
  /** Who is signed in, read once per request. */
  signedIn?: { token: string; user: Promise<SessionUser | null> };
};

export type SessionUser = {
  id: string;
  name: string;
  email: string;
  role: string;
  permissionOverrides: Record<string, boolean>;
  effectivePermissions: PermissionKey[];
};

function bearerToken(ctx: GraphqlRequestContext): string {
  const raw = ctx.req?.headers?.authorization;
  const header = Array.isArray(raw) ? raw[0] : raw;
  if (!header) return '';
  return header.replace(/^Bearer\s+/i, '').trim();
}

function cookieToken(ctx: GraphqlRequestContext): string {
  const raw = ctx.req?.headers?.cookie;
  const header = Array.isArray(raw) ? raw[0] : raw;
  if (!header) return '';
  const match = header.split(';').map((entry) => entry.trim()).find((entry) => entry.startsWith('mp_session='));
  if (!match) return '';
  try {
    return decodeURIComponent(match.slice('mp_session='.length)).trim();
  } catch {
    return '';
  }
}

export function sessionToken(ctx: GraphqlRequestContext): string {
  return cookieToken(ctx) || bearerToken(ctx);
}

export async function getSessionUser(prisma: PrismaService, ctx: GraphqlRequestContext): Promise<SessionUser | null> {
  const token = sessionToken(ctx);
  if (!token) return null;
  if (ctx.signedIn?.token !== token) {
    ctx.signedIn = { token, user: readSessionUser(prisma, token) };
    ctx.signedIn.user.catch(() => {}); // each reader gets the refusal itself
  }
  return ctx.signedIn!.user;
}

async function readSessionUser(prisma: PrismaService, token: string): Promise<SessionUser | null> {

  const session = await prisma.session.findUnique({ where: { token: storedToken(token) } });
  if (!session || session.expiresAt < new Date()) {
    if (session) await prisma.session.delete({ where: { id: session.id } }).catch(() => {});
    throw new UnauthorizedException('Session expired');
  }

  const user = await prisma.user.findUnique({ where: { id: session.userId } });
  if (!user || !user.active) {
    await prisma.session.delete({ where: { id: session.id } }).catch(() => {});
    throw new UnauthorizedException('Account is disabled or missing');
  }

  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    permissionOverrides: (user as any).permissionOverrides || {},
    effectivePermissions: effectivePermissionsForUser(user as any),
  };
}

/** The owner switched this right off for this one person. It then counts above their role. */
export function rightIsOff(user: { permissionOverrides?: Record<string, boolean> | null }, permission: PermissionKey): boolean {
  return user.permissionOverrides?.[permission] === false;
}

/** `right`: the right on the Users screen that covers this action. Switched off for a person, the role no longer opens it. */
export async function requireRoles(
  prisma: PrismaService,
  ctx: GraphqlRequestContext,
  roles: string[],
  right?: PermissionKey,
): Promise<SessionUser> {
  const user = await getSessionUser(prisma, ctx);
  if (!user) throw new UnauthorizedException('Login required');
  if (!roles.includes(user.role) || (right && rightIsOff(user, right))) {
    throw new ForbiddenException('This action is restricted');
  }
  return user;
}

export async function requirePermission(
  prisma: PrismaService,
  ctx: GraphqlRequestContext,
  permission: PermissionKey,
  fallbackRoles: string[] = [],
): Promise<SessionUser> {
  const user = await getSessionUser(prisma, ctx);
  if (!user) throw new UnauthorizedException('Login required');
  if ((fallbackRoles.includes(user.role) && !rightIsOff(user, permission)) || hasPermission(user, permission)) return user;
  throw new ForbiddenException('This action is restricted');
}

// For rights whose default holders in the permission table are wider than who
// may act today (price approvals): the listed roles keep acting unless the
// owner explicitly switched the right off for that user, and anyone the owner
// explicitly switched it on for may act too. Role defaults alone grant nothing new.
export async function requireRolesOrExplicitPermission(
  prisma: PrismaService,
  ctx: GraphqlRequestContext,
  permission: PermissionKey,
  roles: string[],
): Promise<SessionUser> {
  const user = await getSessionUser(prisma, ctx);
  if (!user) throw new UnauthorizedException('Login required');
  const override = user.permissionOverrides?.[permission];
  if (override === true) return user;
  if (override !== false && roles.includes(user.role)) return user;
  throw new ForbiddenException('This action is restricted');
}

export async function requireAnyPermission(
  prisma: PrismaService,
  ctx: GraphqlRequestContext,
  permissions: PermissionKey[],
  fallbackRoles: string[] = [],
): Promise<SessionUser> {
  const user = await getSessionUser(prisma, ctx);
  if (!user) throw new UnauthorizedException('Login required');
  const allOff = permissions.every((permission) => rightIsOff(user, permission));
  if ((fallbackRoles.includes(user.role) && !allOff) || permissions.some((permission) => hasPermission(user, permission))) return user;
  throw new ForbiddenException('This action is restricted');
}

/**
 * A look-up that several screens share (sales people, vendors, architects, cash still due): these roles may
 * always read it, and any of the rights opens it to others. Switching a right off does not close it, so the
 * person's remaining screens keep working.
 */
export async function requireRolesOrPermission(
  prisma: PrismaService,
  ctx: GraphqlRequestContext,
  roles: string[],
  permissions: PermissionKey[],
): Promise<SessionUser> {
  const user = await getSessionUser(prisma, ctx);
  if (!user) throw new UnauthorizedException('Login required');
  if (roles.includes(user.role) || permissions.some((permission) => hasPermission(user, permission))) return user;
  throw new ForbiddenException('This action is restricted');
}

export async function requireSession(
  prisma: PrismaService,
  ctx: GraphqlRequestContext,
): Promise<SessionUser> {
  const user = await getSessionUser(prisma, ctx);
  if (!user) throw new UnauthorizedException('Login required');
  return user;
}

const FULFILMENT_ROLES = ['admin', 'owner', 'sales_manager', 'dispatch_ops', 'inventory_manager', 'office_staff'];
/**
 * Dispatch jobs and returns: the team that handles goods sees every order; anyone else (sales) sees
 * the orders they are the salesperson on, the same rule as the orders list. Returns that person's id, or undefined for all.
 */
export function ownOrdersOnly(user: SessionUser, right: PermissionKey): string | undefined {
  return (FULFILMENT_ROLES.includes(user.role) && !rightIsOff(user, right)) || hasPermission(user, right) ? undefined : user.id;
}

export function isPrivileged(user: SessionUser): boolean {
  return ['admin', 'owner', 'sales_manager'].includes(user.role);
}
