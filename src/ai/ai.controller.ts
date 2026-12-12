import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseEnumPipe,
  ParseUUIDPipe,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common'
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger'
import {
  AuthUser,
  CurrentUser,
} from '../common/decorators/current-user.decorator'
import { Roles } from '../common/decorators/roles.decorator'
import { OrgAccessGuard } from '../common/guards/org-access.guard'
import { Role } from '../generated/prisma/enums'
import { AiService } from './ai.service'
import { AiProvider, GenerateAiDto, SaveAiConfigDto } from './dto/ai.dto'

@ApiTags('ai')
@ApiBearerAuth()
@Controller('organizations/:orgId/ai')
@UseGuards(OrgAccessGuard)
export class AiController {
  constructor(private readonly aiService: AiService) {}

  @Get('providers')
  @Roles(Role.VIEWER)
  @ApiOperation({
    summary: 'List supported AI providers and available models',
  })
  getProviders() {
    return this.aiService.getCatalog()
  }

  @Get('configs')
  @Roles(Role.VIEWER)
  @ApiOperation({
    summary:
      'List AI provider configurations and key status for the organization',
  })
  listConfigs(@Param('orgId', ParseUUIDPipe) orgId: string) {
    return this.aiService.listConfigs(orgId)
  }

  @Put('config')
  @Roles(Role.ADMIN)
  @ApiOperation({
    summary:
      'Save AI provider, selected model, and API key for the organization',
  })
  saveConfig(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: SaveAiConfigDto,
  ) {
    return this.aiService.upsertConfig(orgId, user.sub, dto)
  }

  @Delete('configs/:provider')
  @HttpCode(204)
  @Roles(Role.ADMIN)
  @ApiOperation({
    summary:
      'Delete saved AI provider configuration for the organization',
  })
  deleteConfig(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('provider', new ParseEnumPipe(AiProvider)) provider: AiProvider,
    @CurrentUser() user: AuthUser,
  ) {
    return this.aiService.deleteConfig(orgId, user.sub, provider)
  }

  @Post('generate')
  @Roles(Role.EDITOR)
  @ApiOperation({
    summary:
      'Generate a response using the selected or active organization AI provider and model',
  })
  generate(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: GenerateAiDto,
  ) {
    return this.aiService.generate(orgId, user.sub, dto)
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */