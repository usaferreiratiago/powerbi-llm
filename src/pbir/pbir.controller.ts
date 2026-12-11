import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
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
  private latestLayout: ReportLayoutJson | null = null;

  constructor(private readonly pbirService: PbirService) {}

  @Get('health')
  health() {
    return {
      status: 'ok',
      module: 'pbir',
      hasCachedLayout: Boolean(this.latestLayout),
      timestamp: new Date().toISOString(),
    };
  }

  @Post('convert')
  @HttpCode(HttpStatus.OK)
  async convert(@Body() dto: ConvertPbirToLayoutDto): Promise<ReportLayoutJson> {
    const layout = await this.pbirService.convertToReportLayout(dto);
    this.latestLayout = layout;
    return layout;
  }

  @Post('validate')
  @HttpCode(HttpStatus.OK)
  async validate(@Body() dto: ValidatePbirDto) {
    return this.pbirService.validatePbirSource(dto);
  }

  @Get('layout')
  getLatestLayout(@Query() filter: LayoutQueryFilterDto) {
    if (!this.latestLayout) {
      return {
        available: false,
        message: 'No report-layout.json has been converted yet. POST /pbir/convert first.',
      };
    }

    let pages = this.latestLayout.pages;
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
        ...this.latestLayout,
        pages,
      },
    };
  }
}
