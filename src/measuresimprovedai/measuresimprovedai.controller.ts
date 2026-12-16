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
} from '@nestjs/common';
import {
  CreateMeasuresImprovedAiDto,
  McpJsonRpcRequestDto,
  OptimizeMeasuresWithMcpDto,
  UpdateMeasuresImprovedAiDto,
} from './dto/measuresimprovedai.dto';
import { MeasuresImprovedAiService } from './measuresimprovedai.service';

@Controller('api/v1/measures-improved-ai')
export class MeasuresImprovedAiController {
  constructor(
    private readonly measuresImprovedAiService: MeasuresImprovedAiService,
  ) {}

  /* ----------------------------- MCP Endpoints ---------------------------- */

  @Get('mcp/manifest')
  getMcpManifest() {
    return this.measuresImprovedAiService.getMcpManifest();
  }

  @Get('mcp/tools')
  listMcpTools() {
    return {
      tools: this.measuresImprovedAiService.listMcpTools(),
    };
  }

  @Post('mcp/rpc')
  @HttpCode(HttpStatus.OK)
  handleMcpRpc(@Body() body: McpJsonRpcRequestDto) {
    return this.measuresImprovedAiService.handleMcpJsonRpc(body);
  }

  @Post('mcp/optimize-measures')
  @HttpCode(HttpStatus.OK)
  optimizeMeasures(@Body() dto: OptimizeMeasuresWithMcpDto) {
    return this.measuresImprovedAiService.improveMeasuresFromModel(dto);
  }

  /* ------------------------------ CRUD Endpoints -------------------------- */

  @Get()
  findAll(
    @Query('organizationId') organizationId?: string,
    @Query('semanticModelId') semanticModelId?: string,
  ) {
    return this.measuresImprovedAiService.findAll({
      organizationId,
      semanticModelId,
    });
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.measuresImprovedAiService.findOne(id);
  }

  @Post()
  create(@Body() dto: CreateMeasuresImprovedAiDto) {
    return this.measuresImprovedAiService.create(dto);
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdateMeasuresImprovedAiDto) {
    return this.measuresImprovedAiService.update(id, dto);
  }

  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.measuresImprovedAiService.remove(id);
  }
}
