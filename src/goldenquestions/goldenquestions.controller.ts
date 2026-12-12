import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  CreateGoldenQuestionDto,
  EvaluateGoldenQuestionDto,
  GoldenQuestionQueryDto,
  GoldenQuestionRecord,
  ImportGoldenQuestionsCsvDto,
  UpdateGoldenQuestionDto,
} from './dto/goldenquestions.dto';
import { GoldenQuestionsService } from './goldenquestions.service';

@ApiTags('golden-questions')
@ApiBearerAuth()
@Controller('organizations/:orgId/golden-questions')
export class GoldenQuestionsController {
  constructor(
    private readonly goldenQuestionsService: GoldenQuestionsService,
  ) {}

  @Get()
  @ApiOperation({
    summary:
      'List golden questions for an organization (pre-seeded from default CSV when empty)',
  })
  list(
    @Param('orgId') orgId: string,
    @Query() query: GoldenQuestionQueryDto,
  ): Promise<GoldenQuestionRecord[]> {
    return this.goldenQuestionsService.list(orgId, query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a single golden question by ID' })
  getById(
    @Param('orgId') orgId: string,
    @Param('id') id: string,
  ): Promise<GoldenQuestionRecord> {
    return this.goldenQuestionsService.getById(orgId, id);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a new golden question in the database' })
  create(
    @Param('orgId') orgId: string,
    @Body() dto: CreateGoldenQuestionDto,
    @Req() req?: { user?: { id?: string; sub?: string } },
  ): Promise<GoldenQuestionRecord> {
    const actorId = req?.user?.id ?? req?.user?.sub;
    return this.goldenQuestionsService.create(orgId, dto, actorId);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update an existing golden question' })
  update(
    @Param('orgId') orgId: string,
    @Param('id') id: string,
    @Body() dto: UpdateGoldenQuestionDto,
    @Req() req?: { user?: { id?: string; sub?: string } },
  ): Promise<GoldenQuestionRecord> {
    const actorId = req?.user?.id ?? req?.user?.sub;
    return this.goldenQuestionsService.update(orgId, id, dto, actorId);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a golden question' })
  async remove(
    @Param('orgId') orgId: string,
    @Param('id') id: string,
    @Req() req?: { user?: { id?: string; sub?: string } },
  ): Promise<void> {
    const actorId = req?.user?.id ?? req?.user?.sub;
    await this.goldenQuestionsService.remove(orgId, id, actorId);
  }

  @Post('import-csv')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Import or upsert golden questions from CSV content',
  })
  importCsv(
    @Param('orgId') orgId: string,
    @Body() dto: ImportGoldenQuestionsCsvDto,
    @Req() req?: { user?: { id?: string; sub?: string } },
  ): Promise<{ importedCount: number; items: GoldenQuestionRecord[] }> {
    const actorId = req?.user?.id ?? req?.user?.sub;
    return this.goldenQuestionsService.importCsv(orgId, dto, actorId);
  }

  @Post(':id/evaluate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Evaluate a golden question with AI against semantic metadata, glossary, and TMDL context',
  })
  evaluate(
    @Param('orgId') orgId: string,
    @Param('id') id: string,
    @Body() dto: EvaluateGoldenQuestionDto,
    @Req() req?: { user?: { id?: string; sub?: string } },
  ): Promise<GoldenQuestionRecord> {
    const actorId = req?.user?.id ?? req?.user?.sub;
    return this.goldenQuestionsService.evaluateWithAi(orgId, id, dto, actorId);
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
