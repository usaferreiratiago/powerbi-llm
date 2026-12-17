import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import type { Organization } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

type MemberOrgRow = {
  role: string;
  organization: Organization;
};

@Injectable()
export class OrganizationsService {
  private readonly logger = new Logger(OrganizationsService.name);
  private readonly mineCacheTtlMs: number;
  private readonly orgCacheTtlMs: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
  ) {
    // Env: ORGS_MINE_CACHE_TTL_MS (default 60000 = 60s). 0 disables.
    // Env: ORG_CACHE_TTL_MS (default 600000 = 10 min). 0 disables.
    this.mineCacheTtlMs = this.resolveTtl('ORGS_MINE_CACHE_TTL_MS', 60_000);
    this.orgCacheTtlMs = this.resolveTtl('ORG_CACHE_TTL_MS', 10 * 60_000);
  }

  /* ---------------------------------------------------------------------- */
  /* Cache helpers                                                          */
  /* ---------------------------------------------------------------------- */

  private resolveTtl(envKey: string, defaultMs: number): number {
    const raw = this.config.get<string>(envKey);
    if (!raw) return defaultMs;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0) return defaultMs;
    return parsed;
  }

  private mineCacheKey(userId: string): string {
    return `orgs:mine:${userId}`;
  }

  private orgCacheKey(orgId: string): string {
    return `orgs:byId:${orgId}`;
  }

  /* ---------------------------------------------------------------------- */
  /* Read paths (cache-aside)                                               */
  /* ---------------------------------------------------------------------- */

  async listMine(userId: string): Promise<MemberOrgRow[]> {
    if (this.mineCacheTtlMs > 0) {
      const key = this.mineCacheKey(userId);
      try {
        const cached = await this.cache.get<MemberOrgRow[]>(key);
        if (cached) {
          this.logger.debug(
            `Cache HIT ${key} (${cached.length} org${cached.length === 1 ? '' : 's'})`,
          );
          return cached;
        }
      } catch (err) {
        this.logger.warn(`Cache read failed for ${key}: ${String(err)}`);
      }
      this.logger.debug(`Cache MISS ${key} — loading from database`);
    }

    const items = await this.prisma.membership.findMany({
      where: { userId },
      select: { role: true, organization: true },
    });

    if (this.mineCacheTtlMs > 0) {
      const key = this.mineCacheKey(userId);
      try {
        await this.cache.set(key, items, this.mineCacheTtlMs);
      } catch (err) {
        this.logger.warn(`Cache write failed for ${key}: ${String(err)}`);
      }
    }

    return items;
  }

  async get(orgId: string): Promise<Organization> {
    if (this.orgCacheTtlMs > 0) {
      const key = this.orgCacheKey(orgId);
      try {
        const cached = await this.cache.get<Organization>(key);
        if (cached) {
          this.logger.debug(`Cache HIT ${key}`);
          return cached;
        }
      } catch (err) {
        this.logger.warn(`Cache read failed for ${key}: ${String(err)}`);
      }
      this.logger.debug(`Cache MISS ${key} — loading from database`);
    }

    const org = await this.prisma.organization.findUniqueOrThrow({
      where: { id: orgId },
    });

    if (this.orgCacheTtlMs > 0) {
      const key = this.orgCacheKey(orgId);
      try {
        await this.cache.set(key, org, this.orgCacheTtlMs);
      } catch (err) {
        this.logger.warn(`Cache write failed for ${key}: ${String(err)}`);
      }
    }

    return org;
  }

  /* ---------------------------------------------------------------------- */
  /* Public invalidation hooks (for cross-module use)                       */
  /* ---------------------------------------------------------------------- */

  /**
   * Invalidate the cached org list for a specific user. Call this from
   * MembersService after `add`, `remove`, or `updateRole` to make the
   * membership change visible immediately instead of waiting for the 60s TTL.
   *
   * Requires `MembersModule` to import `OrganizationsModule` (with
   * `exports: [OrganizationsService]`) — otherwise use TTL as eventual
   * consistency.
   */
  async invalidateMineCache(userId: string): Promise<void> {
    const key = this.mineCacheKey(userId);
    try {
      await this.cache.del(key);
      this.logger.debug(`Invalidated cache ${key}`);
    } catch (err) {
      this.logger.warn(`Cache invalidation failed for ${key}: ${String(err)}`);
    }
  }

  /**
   * Invalidate cached org data. No current write path in this service,
   * but exposed for future org-update endpoints.
   */
  async invalidateOrgCache(orgId: string): Promise<void> {
    const key = this.orgCacheKey(orgId);
    try {
      await this.cache.del(key);
      this.logger.debug(`Invalidated cache ${key}`);
    } catch (err) {
      this.logger.warn(`Cache invalidation failed for ${key}: ${String(err)}`);
    }
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
