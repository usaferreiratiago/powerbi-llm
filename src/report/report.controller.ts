import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  GenerateReportLayoutDto,
  GeneratedReportLayoutResponse,
} from './dto/report.dto';
import { ReportService } from './report.service';

@ApiTags('reports')
@ApiBearerAuth()
@Controller('reports')
export class ReportController {
  constructor(private readonly reportService: ReportService) {}

  @Post('generate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Generate a Microsoft Fabric dashboard or report layout automatically from TMDL metadata and prompt',
  })
  generateLayout(
    @Body() dto: GenerateReportLayoutDto,
  ): Promise<GeneratedReportLayoutResponse> {
    return this.reportService.generateLayout(dto);
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
