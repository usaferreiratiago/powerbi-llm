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
  renderLayout(
    @Body() dto: RenderReportLayoutDto,
  ): RenderedReportLayoutResponse {
    return this.reportViewerService.renderLayout(dto);
  }
}
