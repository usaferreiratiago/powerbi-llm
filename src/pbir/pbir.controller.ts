import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  UnauthorizedException,
} from '@nestjs/common';
import {
  ConvertPbirToLayoutDto,
  LayoutQueryFilterDto,
  ReportLayoutJson,
  ValidatePbirDto,
} from './dto/pbir.dto';
import { PbirService } from './pbir.service';

@Controller('pbir')
export class PbirController {
  /**
   * Latest converted layout, keyed by organization ID so requests from one
   * tenant can never observe another tenant's report layout.
   */
  private readonly latestLayoutByOrg = new Map<string, ReportLayoutJson>();

  constructor(private readonly pbirService: PbirService) {}

  @Get('health')
  health(@Headers('x-org-id') orgId?: string) {
    const trimmed = orgId?.trim();
    return {
      status: 'ok',
      module: 'pbir',
      hasCachedLayout: trimmed ? this.latestLayoutByOrg.has(trimmed) : false,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('convert')
  @HttpCode(HttpStatus.OK)
  async convert(
    @Body() dto: ConvertPbirToLayoutDto,
    @Headers('x-org-id') orgId?: string,
  ): Promise<ReportLayoutJson> {
    const key = this.resolveOrgKey(orgId);
    const layout = await this.pbirService.convertToReportLayout(dto);
    this.latestLayoutByOrg.set(key, layout);
    return layout;
  }

  @Post('validate')
  @HttpCode(HttpStatus.OK)
  async validate(@Body() dto: ValidatePbirDto) {
    return this.pbirService.validatePbirSource(dto);
  }

  @Get('layout')
  getLatestLayout(
    @Query() filter: LayoutQueryFilterDto,
    @Headers('x-org-id') orgId?: string,
  ) {
    const key = this.resolveOrgKey(orgId);
    const cached = this.latestLayoutByOrg.get(key);

    if (!cached) {
      return {
        available: false,
        message: 'No report-layout.json has been converted yet. POST /pbir/convert first.',
      };
    }

    // Deep-clone so callers can never mutate the cached layout.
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

  private resolveOrgKey(orgId?: string): string {
    const trimmed = orgId?.trim();
    if (!trimmed) {
      throw new UnauthorizedException('Missing x-org-id header.');
    }
    return trimmed;
  }
}