import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common'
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
  ): Promise<GeneratedPbipBundle> {
    const actorId =
      req.user?.id ?? req.user?.sub ?? req.user?.userId ?? 'system'
    return this.dashboardService.generateDefaultPbip(orgId, actorId, dto)
  }
}