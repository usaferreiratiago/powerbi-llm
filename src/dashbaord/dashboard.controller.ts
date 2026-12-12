import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common'
import type { Response } from 'express'
import {
  DashboardService,
  DashboardSummaryResponse,
  GeneratedPbipBundle,
} from './dashboard.service'
import {
  DashboardQueryDto,
  ExportDashboardPbipDto,
} from './dto/dashboard.dto'

type RequestWithUser = {
  user?: {
    id?: string
    sub?: string
    userId?: string
  }
}

@Controller('organizations/:orgId/dashboard')
export class DashboardController {
  constructor(private readonly dashboardService: DashboardService) {}

  @Get('summary')
  async getSummary(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Query() query: DashboardQueryDto,
  ): Promise<DashboardSummaryResponse> {
    return this.dashboardService.getSummary(orgId, query)
  }

  @Post('export-pbip')
  async exportPbip(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Body() dto: ExportDashboardPbipDto,
    @Req() req: RequestWithUser,
    @Res({ passthrough: true }) res: Response,
  ): Promise<GeneratedPbipBundle | void> {
    const actorId =
      req.user?.id ?? req.user?.sub ?? req.user?.userId ?? 'system'
    const bundle = await this.dashboardService.generateDefaultPbip(
      orgId,
      actorId,
      dto,
    )

    const requestedFormat = this.dashboardService.resolveArtifactFormat(dto)

    if (requestedFormat === 'pbix') {
      const pbixBuffer = this.dashboardService.buildPbixBuffer(bundle)
      res.setHeader('Content-Type', 'application/octet-stream')
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${bundle.projectName}.pbix"`,
      )
      res.end(pbixBuffer)
      return
    }

    if (
      requestedFormat === 'zip' ||
      requestedFormat === 'pbip' ||
      requestedFormat === 'pbi' ||
      requestedFormat === 'pbir'
    ) {
      const zipBuffer = this.dashboardService.buildZipBuffer(
        bundle,
        requestedFormat,
      )
      const archiveSuffix =
        requestedFormat === 'zip' ? 'zip' : `${requestedFormat}.zip`
      res.setHeader('Content-Type', 'application/zip')
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${bundle.projectName}.${archiveSuffix}"`,
      )
      res.end(zipBuffer)
      return
    }

    return bundle
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */