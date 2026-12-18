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
  async compare(@Body() dto: CompareTmdlDto): Promise<TmdlCompareResponse> {
    return this.tmdlCompareService.compare(dto);
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
