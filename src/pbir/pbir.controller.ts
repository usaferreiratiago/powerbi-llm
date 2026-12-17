import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Logger,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { ConfigService } from '@nestjs/config';
import type { Cache } from 'cache-manager';
import {
  AuthUser,
  CurrentUser,
} from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { OrgAccessGuard } from '../common/guards/org-access.guard';
import { AuditService } from '../audit/audit.service';
import { Role } from '../generated/prisma/enums';
import {
  ConvertPbirToLayoutDto,
  LayoutQueryFilterDto,
  ReportLayoutJson,
  ValidatePbirDto,
} from './dto/pbir.dto';
import { PbirService } from './pbir.service';

@ApiTags('pbir')
@ApiBearerAuth()
@Controller('organizations/:orgId/pbir')
@UseGuards(OrgAccessGuard)
export class PbirController {
  private readonly logger = new Logger(PbirController.name);
  private readonly layoutCacheTtlMs: number;

  constructor(
    private readonly pbirService: PbirService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
  ) {
    // Env: PBIR_LAYOUT_CACHE_TTL_MS (default 86400000 = 24h). 0 disables.
    this.layoutCacheTtlMs = this.resolveLayoutCacheTtl();
  }

  /* ---------------------------------------------------------------------- */
  /* Cache helpers                                                          */
  /* ---------------------------------------------------------------------- */

  private resolveLayoutCacheTtl(): number {
    const raw = this.config.get<string>('PBIR_LAYOUT_CACHE_TTL_MS');
    if (!raw) return 24 * 60 * 60 * 1000;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0) {
      return 24 * 60 * 60 * 1000;
    }
    return parsed;
  }

  private layoutCacheKey(orgId: string): string {
    return `pbir:layout:${orgId}`;
  }

  /* ---------------------------------------------------------------------- */
  /* Endpoints                                                              */
  /* ---------------------------------------------------------------------- */

  @Get('health')
  @Roles(Role.VIEWER)
  @ApiOperation({
    summary: 'PBIR module health and per-organization cache status',
  })
  async health(@Param('orgId', ParseUUIDPipe) orgId: string) {
    let hasCachedLayout = false;
    if (this.layoutCacheTtlMs > 0) {
      try {
        const cached = await this.cache.get<ReportLayoutJson>(
          this.layoutCacheKey(orgId),
        );
        hasCachedLayout = Boolean(cached);
      } catch (err) {
        this.logger.warn(`Cache read failed in health: ${String(err)}`);
      }
    }
    return {
      status: 'ok',
      module: 'pbir',
      organizationId: orgId,
      hasCachedLayout,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('convert')
  @Roles(Role.EDITOR)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Convert PBIR + TMDL sources into report-layout.json and cache it per organization',
  })
  async convert(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: ConvertPbirToLayoutDto,
  ): Promise<ReportLayoutJson> {
    const layout = await this.pbirService.convertToReportLayout(dto);

    if (this.layoutCacheTtlMs > 0) {
      try {
        await this.cache.set(
          this.layoutCacheKey(orgId),
          layout,
          this.layoutCacheTtlMs,
        );
        this.logger.debug(`Cache SET pbir:layout:${orgId}`);
      } catch (err) {
        this.logger.warn(`Cache write failed: ${String(err)}`);
      }
    }

    await this.audit.record({
      organizationId: orgId,
      actorId: user.sub,
      action: 'pbir.convert',
      entity: 'report_layout',
      entityId: layout.report.id,
      metadata: {
        mode: dto.mode,
        reportName: layout.report.name,
        pageCount: layout.pages.length,
        visualCount: layout.pages.reduce(
          (sum, p) => sum + p.visuals.length,
          0,
        ),
        hasSemanticModel: Boolean(layout.semanticModel),
        diagnosticsCount: layout.diagnostics?.length ?? 0,
      },
    });

    return layout;
  }

  @Post('validate')
  @Roles(Role.VIEWER)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Validate the PBIR + TMDL source without producing a layout',
  })
  async validate(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Body() dto: ValidatePbirDto,
  ) {
    return this.pbirService.validatePbirSource(dto);
  }

  @Get('layout')
  @Roles(Role.VIEWER)
  @ApiOperation({
    summary:
      'Return the most recently converted report-layout.json for the organization',
  })
  async getLatestLayout(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Query() filter: LayoutQueryFilterDto,
  ) {
    let cached: ReportLayoutJson | null | undefined;

    if (this.layoutCacheTtlMs > 0) {
      try {
        cached = await this.cache.get<ReportLayoutJson>(
          this.layoutCacheKey(orgId),
        );
      } catch (err) {
        this.logger.warn(`Cache read failed: ${String(err)}`);
      }
    }

    if (!cached) {
      this.logger.debug(`Cache MISS pbir:layout:${orgId}`);
      return {
        available: false,
        message:
          'No report-layout.json has been converted yet for this organization. Convert first.',
      };
    }

    this.logger.debug(`Cache HIT pbir:layout:${orgId}`);

    // Deep clone so callers can never mutate the cached layout. cache-manager
    // memory stores typically return a reference — without cloning, a
    // subsequent filter operation could mutate the cached object.
    const snapshot = JSON.parse(JSON.stringify(cached)) as ReportLayoutJson;

    let pages = snapshot.pages;
    if (filter.pageName) {
      const needle = filter.pageName.toLowerCase();
      pages = pages.filter(
        (p) =>
          p.name.toLowerCase() === needle ||
          p.displayName.toLowerCase() === needle,
      );
    }
    if (typeof filter.minVisuals === 'number') {
      pages = pages.filter((p) => p.visuals.length >= filter.minVisuals!);
    }

    return {
      available: true,
      layout: {
        ...snapshot,
        pages,
      },
    };
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */