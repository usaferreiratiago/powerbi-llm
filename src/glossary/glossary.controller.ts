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
import { CreateGlossaryTermDto, UpdateGlossaryTermDto } from './dto/glossary.dto'
import { GlossaryService } from './glossary.service'

@ApiTags('glossary')
@ApiBearerAuth()
@Controller('organizations/:orgId/glossary')
@UseGuards(OrgAccessGuard)
export class GlossaryController {
  constructor(private readonly glossaryService: GlossaryService) {}

  @Get()
  @Roles(Role.VIEWER)
  @ApiOperation({
    summary: 'List glossary terms, definitions, and synonyms for the organization',
  })
  list(@Param('orgId', ParseUUIDPipe) orgId: string) {
    return this.glossaryService.list(orgId)
  }

  @Get(':id')
  @Roles(Role.VIEWER)
  @ApiOperation({
    summary: 'Get a single glossary term by ID',
  })
  getById(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.glossaryService.getById(orgId, id)
  }

  @Post()
  @Roles(Role.EDITOR)
  @ApiOperation({
    summary: 'Create a glossary term with definition and synonyms',
  })
  create(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateGlossaryTermDto,
  ) {
    return this.glossaryService.create(orgId, user.sub, dto)
  }

  @Patch(':id')
  @Roles(Role.EDITOR)
  @ApiOperation({
    summary: 'Update a glossary term, definition, or synonyms',
  })
  update(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: UpdateGlossaryTermDto,
  ) {
    return this.glossaryService.update(orgId, id, user.sub, dto)
  }

  @Delete(':id')
  @HttpCode(204)
  @Roles(Role.ADMIN)
  @ApiOperation({
    summary: 'Delete a glossary term',
  })
  remove(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.glossaryService.remove(orgId, id, user.sub)
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */