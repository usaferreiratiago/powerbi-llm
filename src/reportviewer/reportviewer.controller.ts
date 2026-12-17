import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  RenderReportLayoutDto,
  RenderedReportLayoutResponse,
} from './dto/reportviewer.dto';
import { ReportViewerService } from './reportviewer.service';

@ApiTags('report-viewer')
@ApiBearerAuth()
@Controller('report-viewer')
export class ReportViewerController {
  constructor(private readonly reportViewerService: ReportViewerService) {}

  @Post('render')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Parse and normalize a generated report layout JSON (such as product-report-layout.json) for viewer rendering',
  })
  async renderLayout(
    @Body() dto: RenderReportLayoutDto,
  ): Promise<RenderedReportLayoutResponse> {
    return this.reportViewerService.renderLayout(dto);
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
