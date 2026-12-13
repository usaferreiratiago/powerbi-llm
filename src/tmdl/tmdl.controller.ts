import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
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
import { CreateTmdlDto, EnrichTmdlDto, UpdateTmdlDto } from './dto/tmdl.dto'
import { TmdlService } from './tmdl.service'

@ApiTags('tmdl')
@ApiBearerAuth()
@Controller('organizations/:orgId/tmdl')
@UseGuards(OrgAccessGuard)
export class TmdlController {
  constructor(private readonly tmdlService: TmdlService) {}

  @Get()
  @Roles(Role.VIEWER)
  @ApiOperation({
    summary: 'List stored original and enriched TMDL documents for the organization',
  })
  list(@Param('orgId', ParseUUIDPipe) orgId: string) {
    return this.tmdlService.list(orgId)
  }

  @Get(':id')
  @Roles(Role.VIEWER)
  @ApiOperation({
    summary: 'Get a TMDL document including original rawContent and enrichedContent',
  })
  getById(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.tmdlService.getById(orgId, id)
  }

  @Post()
  @Roles(Role.EDITOR)
  @ApiOperation({
    summary: 'Store an original unannotated TMDL definition from Power BI',
  })
  create(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateTmdlDto,
  ) {
    return this.tmdlService.create(orgId, user.sub, dto)
  }

  @Patch(':id')
  @Roles(Role.EDITOR)
  @ApiOperation({
    summary: 'Update an original TMDL document',
  })
  update(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: UpdateTmdlDto,
  ) {
    return this.tmdlService.update(orgId, id, user.sub, dto)
  }

  @Post(':id/enrich')
  @Roles(Role.EDITOR)
  @ApiOperation({
    summary:
      'Generate enriched TMDL annotations using configured AI and organization glossary, and persist new AI terms into the Glossary',
  })
  enrich(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: EnrichTmdlDto,
  ) {
    return this.tmdlService.enrich(orgId, id, user.sub, dto)
  }

  @Delete(':id')
  @HttpCode(204)
  @Roles(Role.ADMIN)
  @ApiOperation({
    summary: 'Delete a TMDL document',
  })
  remove(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.tmdlService.remove(orgId, id, user.sub)
  }
}

/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */