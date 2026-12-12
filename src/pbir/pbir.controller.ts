import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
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
  /**
   * Most recent converted layout, keyed by organization ID so one tenant's
   * report can never be observed by another tenant.
   */
  private readonly latestLayoutByOrg = new Map<string, ReportLayoutJson>();

  constructor(
    private readonly pbirService: PbirService,
    private readonly audit: AuditService,
  ) {}

  @Get('health')
  @Roles(Role.VIEWER)
  @ApiOperation({
    summary: 'PBIR module health and per-organization cache status',
  })
  health(@Param('orgId', ParseUUIDPipe) orgId: string) {
    return {
      status: 'ok',
      module: 'pbir',
      organizationId: orgId,
      hasCachedLayout: this.latestLayoutByOrg.has(orgId),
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
    this.latestLayoutByOrg.set(orgId, layout);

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
  getLatestLayout(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Query() filter: LayoutQueryFilterDto,
  ) {
    const cached = this.latestLayoutByOrg.get(orgId);

    if (!cached) {
      return {
        available: false,
        message:
          'No report-layout.json has been converted yet for this organization. Convert first.',
      };
    }

    // Deep clone so callers can never mutate the cached layout.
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