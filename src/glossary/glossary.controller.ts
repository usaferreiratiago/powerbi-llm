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
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger'
import {
  AuthUser,
  CurrentUser,
} from '../common/decorators/current-user.decorator'
import { Roles } from '../common/decorators/roles.decorator'
import { OrgAccessGuard } from '../common/guards/org-access.guard'
import { Role } from '../generated/prisma/enums'
import {
  CreateGlossaryTermDto,
  UpdateGlossaryTermDto,
} from './dto/glossary.dto'
import { GlossaryService } from './glossary.service'

@ApiTags('glossary')
@ApiBearerAuth()
@Controller('organizations/:orgId/glossary')
@UseGuards(OrgAccessGuard)
export class GlossaryController {
  constructor(private readonly svc: GlossaryService) {}

  @Get()
  @Roles(Role.VIEWER)
  list(@Param('orgId', ParseUUIDPipe) orgId: string) {
    return this.svc.list(orgId)
  }

  @Post()
  @Roles(Role.EDITOR)
  create(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateGlossaryTermDto,
  ) {
    return this.svc.create(orgId, user.sub, dto)
  }

  @Patch(':id')
  @Roles(Role.EDITOR)
  update(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: UpdateGlossaryTermDto,
  ) {
    return this.svc.update(orgId, user.sub, id, dto)
  }

  @Delete(':id')
  @HttpCode(204)
  @Roles(Role.ADMIN)
  remove(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.svc.remove(orgId, user.sub, id)
  }
}