import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CompareTmdlDto, TmdlCompareResponse } from './dto/tmdlcompare.dto';
import { TmdlCompareService } from './tmdlcompare.service';

@ApiTags('tmdl-compare')
@ApiBearerAuth()
@Controller('tmdl-compare')
export class TmdlCompareController {
  constructor(private readonly tmdlCompareService: TmdlCompareService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Compare original TMDL files against AI-enriched TMDL files and glossary terms',
  })
  compare(@Body() dto: CompareTmdlDto): TmdlCompareResponse {
    return this.tmdlCompareService.compare(dto);
  }
}
