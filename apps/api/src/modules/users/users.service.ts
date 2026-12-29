import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import * as bcrypt from 'bcrypt';
import { ulid } from 'ulid';
import { storedToken } from '../auth/stored-token';
import { ROLE_PERMISSIONS, PERMISSION_CATALOG, PERMISSION_KEYS, effectivePermissionsForUser, sanitizePermissionOverrides } from '../auth/rbac';

export interface CreateUserInput {
  name: string;
  email: string;
  password: string;
  role: string;
  phone: string;
  avatarUrl?: string | null;
  bio?: string | null;
  permissionOverrides?: any;
}

export interface UpdateUserInput {
  name?: string;
  email?: string;
  phone?: string;
  role?: string;
  active?: boolean;
  password?: string;
  avatarUrl?: string | null;
  bio?: string | null;
  permissionOverrides?: any;
}

export interface UpdateMyProfileInput {
  name?: string;
  phone?: string;
  email?: string;
  avatarUrl?: string | null;
  bio?: string | null;
  currentPassword?: string;
}

export interface ChangeMyPasswordInput {
  currentPassword: string;
  newPassword: string;
}

const isBoss = (role?: string | null) => role === 'owner' || role === 'admin';

@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);
  constructor(private prisma: PrismaService, private audit: AuditService) {}

  private readonly allowedRoles = new Set(['admin', 'owner', 'sales_manager', 'sales', 'inventory_manager', 'dispatch_ops', 'office_staff']);

  async findAll() {
    return this.prisma.user.findMany({
      where: {
        email: { not: { contains: '.deleted' } },
      },
      orderBy: { name: 'asc' },
      take: 500,
    });
  }

  /**
   * The system must always keep one active owner or admin who holds every right. Nobody can hand out a
   * right they do not hold, so a right the last of them gives up could never be switched on again.
   */
  private async assertNotLastPrivileged(target: any, change: { active?: boolean; role?: string; permissionOverrides?: any }) {
    const holdsAll = (row: any) => isBoss(row.role) && effectivePermissionsForUser(row).length === PERMISSION_KEYS.length;
    if (!target.active || !holdsAll(target)) return;
    const after = { role: change.role ?? target.role, permissionOverrides: change.permissionOverrides ?? target.permissionOverrides };
    if (change.active !== false && holdsAll(after)) return;
    const others = await this.prisma.user.findMany({
      where: { id: { not: target.id }, active: true, role: { in: ['admin', 'owner'] }, email: { not: { contains: '.deleted' } } },
    });
    if (!others.some(holdsAll)) throw new BadRequestException('This is the last active owner or admin with every right. Make someone else an owner or admin first.');
  }

  /**
   * "Manage users" lets a trusted person look after the staff list. It is not a way up:
   *  - only an owner or admin may add, change or remove an owner or admin, or hand out "Manage users";
   *  - nobody but an owner or admin changes their own role or rights;
   *  - nobody hands out a right they do not hold themselves, so a right taken from an admin cannot be taken back alone;
   *  - nobody creates, re-roles, disables, removes or resets the sign-in of someone holding a high-risk right they lack,
   *    since they could then sign in as that person. Correcting a name or phone number is fine.
   * Saving the form with these fields unchanged is not a change.
   */
  private async assertMayChange(actorUserId: string, before: any | null, after: { role: string; permissionOverrides: Record<string, boolean> }, signIn = false) {
    if (actorUserId === 'system') return;
    const actor: any = await this.prisma.user.findUnique({ where: { id: actorUserId } });
    if (!actor) throw new ForbiddenException('This action is restricted');
    const boss = isBoss(actor.role);
    const held = new Set<string>(effectivePermissionsForUser(actor));
    const had = sanitizePermissionOverrides(before?.permissionOverrides);
    const rightsChanged = [...new Set([...Object.keys(had), ...Object.keys(after.permissionOverrides)])].some((key) => had[key] !== after.permissionOverrides[key]);
    if (isBoss(before?.role) || isBoss(after.role)) {
      if (!boss) throw new ForbiddenException('Only an owner or admin can add, change or remove an owner or admin.');
      const target = [...(isBoss(before?.role) ? effectivePermissionsForUser(before) : []), ...(isBoss(after.role) ? effectivePermissionsForUser(after) : [])];
      this.assertHolds(held, target);
    }
    if (!boss && before?.id === actor.id && (after.role !== before.role || rightsChanged)) {
      throw new ForbiddenException('You cannot change your own role or rights. Ask an owner or admin.');
    }
    if (before?.id !== actor.id && (!before || signIn || rightsChanged || after.role !== before.role)) {
      const target = [...(before ? effectivePermissionsForUser(before) : []), ...effectivePermissionsForUser(after)];
      // What every salesperson may do can always be handed out. For anything beyond it the maker needs the right
      // too, or a second account would give them what their own does not.
      this.assertHolds(held, target.filter((key) => !ROLE_PERMISSIONS.sales.includes(key)));
    }
    if (!rightsChanged) return;
    // What the personal choices add, compared with the old choices on the same role.
    const already = new Set<string>(effectivePermissionsForUser({ role: after.role, permissionOverrides: had }));
    const gained = effectivePermissionsForUser(after).filter((key) => !already.has(key));
    if (!boss && gained.includes('users.manage')) throw new ForbiddenException('Only an owner or admin can give the right to manage users.');
    this.assertHolds(held, gained);
  }

  private assertHolds(held: Set<string>, needed: string[]) {
    const missing = needed.find((key) => !held.has(key));
    if (missing) throw new ForbiddenException(`You do not have the right "${PERMISSION_CATALOG.find((row) => row.key === missing)?.label || missing}" yourself, so you cannot give it to anyone or change someone who has it.`);
  }

  async findById(id: string) {
    const user = await this.prisma.user.findUnique({ where: { id } });
    if (!user) throw new NotFoundException('User not found');
    return user;
  }

  async findByEmail(email: string) {
    return this.prisma.user.findUnique({ where: { email } });
  }

  async create(data: CreateUserInput, actorUserId = 'system'): Promise<any> {
    if (!data.name?.trim()) throw new BadRequestException('Name is required');
    if (!data.email?.trim()) throw new BadRequestException('Email is required');
    if (!data.password || data.password.length < 12) throw new BadRequestException('Password must be at least 12 characters');
    if (!this.allowedRoles.has(data.role)) throw new BadRequestException('Invalid role');
    const email = data.email.trim().toLowerCase();
    const existing = await this.prisma.user.findUnique({ where: { email } });
    if (existing) throw new BadRequestException('Another user already uses that email');
    const permissionOverrides = sanitizePermissionOverrides(data.permissionOverrides);
    await this.assertMayChange(actorUserId, null, { role: data.role, permissionOverrides });
    const passwordHash = await bcrypt.hash(data.password, 12);
    const created = await this.prisma.user.create({
      data: {
        id: ulid(),
        name: data.name.trim().slice(0, 80),
        email,
        passwordHash,
        role: data.role,
        phone: data.phone?.trim() || '',
        avatarUrl: data.avatarUrl || null,
        bio: typeof data.bio === 'string' ? data.bio.slice(0, 280) : null,
        permissionOverrides: permissionOverrides as any,
        passwordChangedAt: new Date(),
      },
    } as any) as any;
    await this.audit.record({
      actorUserId,
      action: 'user.create',
      entityType: 'User',
      entityId: created.id,
      summary: `User ${created.name} (${created.email}) created with role ${created.role}`,
      metadata: { role: created.role, email: created.email, permissionOverrides: created.permissionOverrides || {} },
    });
    return created;
  }

  async update(id: string, data: UpdateUserInput, actorUserId = 'system') {
    const before = await this.findById(id);
    const patch: any = {};
    if (typeof data.name === 'string' && data.name.trim()) patch.name = data.name.trim().slice(0, 80);
    if (typeof data.phone === 'string') patch.phone = data.phone.trim().slice(0, 24);
    if (typeof data.role === 'string' && data.role.trim()) {
      if (!this.allowedRoles.has(data.role.trim())) throw new BadRequestException('Invalid role');
      patch.role = data.role.trim();
    }
    if (typeof data.active === 'boolean') patch.active = data.active;
    if (data.permissionOverrides !== undefined) patch.permissionOverrides = sanitizePermissionOverrides(data.permissionOverrides) as any;
    await this.assertMayChange(actorUserId, before, { role: patch.role ?? before.role, permissionOverrides: patch.permissionOverrides ?? sanitizePermissionOverrides((before as any).permissionOverrides) },
      Boolean(data.password) || (typeof data.active === 'boolean' && data.active !== before.active) || (Boolean(data.email?.trim()) && data.email!.trim().toLowerCase() !== before.email));
    await this.assertNotLastPrivileged(before, { active: patch.active, role: patch.role, permissionOverrides: patch.permissionOverrides });
    if (typeof data.bio === 'string') patch.bio = data.bio.slice(0, 280);
    if (data.avatarUrl !== undefined) patch.avatarUrl = data.avatarUrl || null;
    if (typeof data.email === 'string' && data.email.trim() && data.email.trim().toLowerCase() !== before.email) {
      const email = data.email.trim().toLowerCase();
      const existing = await this.prisma.user.findUnique({ where: { email } });
      if (existing && existing.id !== id) throw new BadRequestException('Another user already uses that email');
      patch.email = email;
    }
    if (typeof data.password === 'string' && data.password.length > 0) {
      if (data.password.length < 12) throw new BadRequestException('Password must be at least 12 characters');
      patch.passwordHash = await bcrypt.hash(data.password, 12);
      patch.passwordChangedAt = new Date();
    }
    if (Object.keys(patch).length === 0) return before;
    const updated = await this.prisma.user.update({
      where: { id },
      data: patch,
    });
    if (patch.passwordHash || patch.active === false) {
      await this.prisma.session.deleteMany({ where: { userId: id } });
    }
    // Detect role / active changes specifically — they're the high-impact ones.
    const roleChanged = data.role && data.role !== before.role;
    const activeChanged = typeof data.active === 'boolean' && data.active !== before.active;
    const permissionsChanged = data.permissionOverrides !== undefined;
    if (roleChanged || permissionsChanged) {
      await this.audit.record({
        actorUserId,
        action: permissionsChanged && !roleChanged ? 'user.permissions.change' : 'user.role.change',
        entityType: 'User',
        entityId: id,
        summary: roleChanged
          ? `${updated.name} role changed: ${before.role} → ${updated.role}`
          : `${updated.name} permission overrides changed`,
        metadata: { from: before.role, to: updated.role, permissionOverrides: (updated as any).permissionOverrides || {} },
      });
    } else if (activeChanged) {
      await this.audit.record({
        actorUserId,
        action: data.active ? 'user.enable' : 'user.disable',
        entityType: 'User',
        entityId: id,
        summary: `${updated.name} ${data.active ? 'enabled' : 'disabled'}`,
      });
    } else if (patch.passwordHash) {
      await this.audit.record({
        actorUserId,
        action: 'password.reset',
        entityType: 'User',
        entityId: id,
        summary: `${updated.name} password was reset by admin/owner`,
      });
    } else {
      await this.audit.record({
        actorUserId,
        action: 'user.update',
        entityType: 'User',
        entityId: id,
        summary: `${updated.name} profile updated`,
      });
    }
    return updated;
  }

  async delete(id: string, actorUserId = 'system') {
    const user = await this.findById(id);
    await this.assertMayChange(actorUserId, user, { role: user.role, permissionOverrides: sanitizePermissionOverrides((user as any).permissionOverrides) }, true);
    await this.assertNotLastPrivileged(user, { active: false });
    const result = await this.prisma.user.update({
      where: { id },
      data: {
        active: false,
        email: `${user.email}.deleted-${Date.now()}`,
        avatarUrl: null,
        bio: null,
        permissionOverrides: {},
      } as any,
    });
    await this.prisma.session.deleteMany({ where: { userId: id } });
    await this.audit.record({
      actorUserId,
      action: 'user.delete',
      entityType: 'User',
      entityId: id,
      summary: `User ${user.name} (${user.email}) removed from active team access`,
    });
    return result;
  }

  async verifyPassword(user: { passwordHash: string }, password: string) {
    return bcrypt.compare(password, user.passwordHash);
  }

  /**
   * Self-service profile update. Email changes are intentionally checked
   * for uniqueness so a second tab logging in with the new email fails
   * with a clean P2002 instead of a 500.
   */
  async updateMyProfile(userId: string, input: UpdateMyProfileInput) {
    const user = await this.findById(userId);
    const patch: any = {};
    if (typeof input.name === 'string' && input.name.trim()) patch.name = input.name.trim().slice(0, 80);
    if (typeof input.phone === 'string') patch.phone = input.phone.trim().slice(0, 24);
    if (typeof input.bio === 'string') patch.bio = input.bio.slice(0, 280);
    if (input.avatarUrl !== undefined) patch.avatarUrl = input.avatarUrl || null;
    if (typeof input.email === 'string' && input.email.trim() && input.email.trim().toLowerCase() !== user.email.toLowerCase()) {
      if (!input.currentPassword) throw new BadRequestException('Enter your current password to change your login email');
      if (!(await this.verifyPassword(user, input.currentPassword))) throw new UnauthorizedException('Current password is incorrect');
      const trimmedEmail = input.email.trim().toLowerCase();
      const existing = await this.prisma.user.findUnique({ where: { email: trimmedEmail } });
      if (existing && existing.id !== userId) {
        throw new BadRequestException('Another user already uses that email');
      }
      patch.email = trimmedEmail;
    }
    if (Object.keys(patch).length === 0) return user;
    const updatedSelf = await this.prisma.user.update({ where: { id: userId }, data: patch });
    await this.audit.record({
      actorUserId: userId,
      action: patch.email ? 'user.email.change' : 'user.profile.update',
      entityType: 'User',
      entityId: userId,
      summary: patch.email ? `${user.name || user.email} changed their login email` : `${user.name || user.email} updated their profile`,
      metadata: patch.email ? { from: user.email, to: patch.email } : {},
    });
    return updatedSelf;
  }

  /**
   * Self-service password change. Verifies the current password, enforces a
   * minimum length, refuses to re-use the existing password, and stamps
   * `passwordChangedAt` so the profile page can show "last changed N days
   * ago" without depending on AuditEvent.
   */
  async changeMyPassword(userId: string, input: ChangeMyPasswordInput, currentSessionToken = '') {
    const user = await this.findById(userId);
    if (!input.currentPassword || !input.newPassword) {
      throw new BadRequestException('Current and new password are required');
    }
    if (input.newPassword.length < 12) {
      throw new BadRequestException('New password must be at least 12 characters');
    }
    const ok = await this.verifyPassword(user, input.currentPassword);
    if (!ok) throw new UnauthorizedException('Current password is incorrect');
    const reused = await this.verifyPassword(user, input.newPassword);
    if (reused) throw new BadRequestException('New password must differ from the current one');
    const passwordHash = await bcrypt.hash(input.newPassword, 12);
    await this.prisma.user.update({
      where: { id: userId },
      data: { passwordHash, passwordChangedAt: new Date() } as any,
    });
    await this.audit.record({
      actorUserId: userId,
      action: 'password.change',
      entityType: 'User',
      entityId: userId,
      summary: `${user.name || user.email} changed their password`,
    });
    // Invalidate every other browser/device immediately. The session making
    // the verified password-change request remains active and is still bound
    // by the 15-minute idle policy.
    await this.prisma.session.deleteMany({
      where: { userId, ...(currentSessionToken ? { token: { not: storedToken(currentSessionToken) } } : {}) },
    }).catch((error) => { this.logger.error(`Could not sign out other devices after password change for ${userId}: ${error?.message}`); return null; });
    return { ok: true, passwordChangedAt: new Date() };
  }
}
