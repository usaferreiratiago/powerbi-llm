import {
  Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { PaginationDto } from '../common/dto/pagination.dto';
import { OrgAccessGuard } from '../common/guards/org-access.guard';
import { Role } from '../generated/prisma/enums';
import { CreateSemanticModelDto, UpdateSemanticModelDto } from './dto/semantic-model.dto';
import { SemanticModelsService } from './semantic-models.service';

@ApiTags('semantic-models') @ApiBearerAuth()
@Controller('organizations/:orgId/semantic-models')
@UseGuards(OrgAccessGuard)
export class SemanticModelsController {
  constructor(private readonly svc: SemanticModelsService) {}

  @Get() @Roles(Role.VIEWER)
  list(@Param('orgId') orgId: string, @Query() q: PaginationDto) {
    return this.svc.list(orgId, q);
  }

  @Post() @Roles(Role.EDITOR)
  create(@Param('orgId') orgId: string, @CurrentUser() u: AuthUser, @Body() dto: CreateSemanticModelDto) {
    return this.svc.create(orgId, u.sub, dto);
  }

  @Get(':id') @Roles(Role.VIEWER)
  get(@Param('orgId') orgId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.get(orgId, id);
  }

  @Get(':id/llm-context') @Roles(Role.VIEWER)
  llmContext(@Param('orgId') orgId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.llmContext(orgId, id);
  }

  @Patch(':id') @Roles(Role.EDITOR)
  update(
    @Param('orgId') orgId: string, @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() u: AuthUser, @Body() dto: UpdateSemanticModelDto,
  ) {
    return this.svc.update(orgId, u.sub, id, dto);
  }

  @Post(':id/approve') @Roles(Role.ADMIN)
  approve(@Param('orgId') orgId: string, @Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) {
    return this.svc.approve(orgId, u.sub, id);
  }

  @Delete(':id') @HttpCode(204) @Roles(Role.ADMIN)
  remove(@Param('orgId') orgId: string, @Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) {
    return this.svc.remove(orgId, u.sub, id);
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
