import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, like } from 'drizzle-orm';
import { PostgresUnitOfWork } from '../../../platform/database/postgres-unit-of-work';
import type { TransactionContext } from '../../../shared/kernel/unit-of-work';
import type { AccountAccess, AccountProvisioning, AccountRemoval } from '../application/account.ports';
import type { AccountIdentity, AccountRole } from '../domain/identity';
import { organizations, users } from './identity.schema';
import { hashPassword } from './password';

const normalizeRole = (raw?: string | null): AccountRole =>
  raw === 'admin' ? 'admin' : raw === 'accountant' ? 'accountant' : 'vendor';

@Injectable()
export class DrizzleAccountRepository implements AccountAccess, AccountRemoval, AccountProvisioning {
  constructor(private readonly transactions: PostgresUnitOfWork) {}

  async email(accountId: string) {
    return (
      await this.transactions.reader().select({ email: users.email }).from(users).where(eq(users.id, accountId))
    )[0]?.email;
  }

  async remove(accountId: string, context: TransactionContext) {
    await this.transactions.reader(context).delete(users).where(eq(users.id, accountId));
  }

  async lock(accountId: string, context: TransactionContext) {
    return Boolean(
      (
        await this.transactions
          .reader(context)
          .select({ id: users.id })
          .from(users)
          .where(eq(users.id, accountId))
          .for('update')
      )[0],
    );
  }

  async findPrimaryOrganization(
    context?: TransactionContext,
  ): Promise<{ organizationId: string; organizationName: string; taxCode: string } | undefined> {
    const rows = await this.transactions
      .reader(context)
      .select({
        id: organizations.id,
        name: organizations.name,
        taxCode: organizations.taxCode,
      })
      .from(organizations)
      .where(eq(organizations.status, 'active'))
      .orderBy(asc(organizations.createdAt))
      .limit(1);
    const org = rows[0];
    if (!org) return undefined;
    return { organizationId: org.id, organizationName: org.name, taxCode: org.taxCode };
  }

  async createOrganization(
    input: { organizationName: string; taxCode: string },
    context: TransactionContext,
  ): Promise<{ organizationId: string; organizationName: string; taxCode: string }> {
    const tx = this.transactions.reader(context);
    const [org] = await tx
      .insert(organizations)
      .values({
        name: input.organizationName,
        taxCode: input.taxCode,
        status: 'active',
      })
      .returning();
    return {
      organizationId: org.id,
      organizationName: org.name,
      taxCode: org.taxCode,
    };
  }

  async findAccountByEmail(email: string, context?: TransactionContext): Promise<AccountIdentity | undefined> {
    const row = (
      await this.transactions
        .reader(context)
        .select({
          id: users.id,
          email: users.email,
          fullName: users.fullName,
          role: users.role,
          organizationId: users.organizationId,
          organizationName: organizations.name,
          vendorId: users.vendorId,
        })
        .from(users)
        .innerJoin(organizations, eq(users.organizationId, organizations.id))
        .where(eq(users.email, email.trim().toLowerCase()))
        .limit(1)
    )[0];
    if (!row) return undefined;
    return { ...row, role: normalizeRole(row.role), vendorId: row.vendorId ?? null };
  }

  async createUserInTransaction(
    input: {
      organizationId: string;
      email: string;
      fullName: string;
      password: string;
      role: AccountRole;
      vendorId: string | null;
    },
    context: TransactionContext,
  ): Promise<AccountIdentity> {
    const tx = this.transactions.reader(context);
    const passwordHash = await hashPassword(input.password);
    const [org] = await tx
      .select({ name: organizations.name })
      .from(organizations)
      .where(eq(organizations.id, input.organizationId));
    const [created] = await tx
      .insert(users)
      .values({
        organizationId: input.organizationId,
        vendorId: input.vendorId,
        email: input.email.trim().toLowerCase(),
        fullName: input.fullName.trim(),
        passwordHash,
        role: input.role,
        status: 'active',
      })
      .returning();
    return {
      id: created.id,
      email: created.email,
      fullName: created.fullName,
      role: normalizeRole(created.role),
      organizationId: created.organizationId,
      organizationName: org?.name ?? '',
      vendorId: created.vendorId ?? null,
    };
  }

  async findActiveAccount(id: string): Promise<AccountIdentity | undefined> {
    const rows = await this.transactions
      .reader()
      .select({ id: users.id })
      .from(users)
      .innerJoin(organizations, eq(users.organizationId, organizations.id))
      .where(and(eq(users.id, id), eq(users.status, 'active'), eq(organizations.status, 'active')));
    return rows.length ? (await this.listAccountsByIds([id]))[0] : undefined;
  }

  async listAccountsByIds(accountIds: string[]): Promise<AccountIdentity[]> {
    const unique = [...new Set(accountIds)].filter(Boolean);
    if (unique.length === 0) return [];
    const rows = await this.transactions
      .reader()
      .select({
        id: users.id,
        email: users.email,
        fullName: users.fullName,
        role: users.role,
        organizationId: users.organizationId,
        organizationName: organizations.name,
        vendorId: users.vendorId,
      })
      .from(users)
      .innerJoin(organizations, eq(users.organizationId, organizations.id))
      .where(inArray(users.id, unique));
    return rows.map(row => ({
      ...row,
      role: normalizeRole(row.role),
      vendorId: row.vendorId ?? null,
    }));
  }

  async listAccountsByRole(
    organizationId: string,
    role: AccountRole,
    context?: TransactionContext,
  ): Promise<AccountIdentity[]> {
    const rows = await this.transactions
      .reader(context)
      .select({
        id: users.id,
        email: users.email,
        fullName: users.fullName,
        role: users.role,
        organizationId: users.organizationId,
        organizationName: organizations.name,
        vendorId: users.vendorId,
      })
      .from(users)
      .innerJoin(organizations, eq(users.organizationId, organizations.id))
      .where(and(eq(users.organizationId, organizationId), eq(users.role, role)));
    return rows.map(row => ({
      ...row,
      role: normalizeRole(row.role),
      vendorId: row.vendorId ?? null,
    }));
  }

  async listDemoOrganizationIdsToClean(options: {
    ttlHours: number;
    maxActive: number;
    now?: Date;
  }): Promise<{ removeOrgIds: string[]; remainingCount: number }> {
    const now = options.now ?? new Date();
    const cutoff = new Date(now.getTime() - Math.max(1, options.ttlHours) * 60 * 60 * 1000);
    const maxActive = Math.max(0, Math.floor(options.maxActive));
    const demoOrgs = await this.transactions
      .reader()
      .select({ id: organizations.id, createdAt: organizations.createdAt })
      .from(organizations)
      .where(like(organizations.name, 'Verune Demo Corp #%'))
      .orderBy(desc(organizations.createdAt));

    const removeOrgIds: string[] = [];
    for (let i = 0; i < demoOrgs.length; i += 1) {
      const org = demoOrgs[i];
      if (org.createdAt < cutoff || i >= maxActive) {
        removeOrgIds.push(org.id);
      }
    }
    return {
      removeOrgIds,
      remainingCount: Math.max(0, demoOrgs.length - removeOrgIds.length),
    };
  }

  async deleteOrganizationsByIds(organizationIds: string[]): Promise<void> {
    const unique = [...new Set(organizationIds)].filter(Boolean);
    if (unique.length === 0) return;
    await this.transactions.reader().delete(organizations).where(inArray(organizations.id, unique));
  }
}
