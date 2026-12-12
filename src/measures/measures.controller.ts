import {
  Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { OrgAccessGuard } from '../common/guards/org-access.guard';
import { Role } from '../generated/prisma/enums';
import { CreateMeasureDto, UpdateMeasureDto } from './dto/measure.dto';
import { MeasuresService } from './measures.service';

@ApiTags('measures') @ApiBearerAuth()
@Controller('organizations/:orgId/semantic-models/:modelId/measures')
@UseGuards(OrgAccessGuard)
export class MeasuresController {
  constructor(private readonly svc: MeasuresService) {}

  @Get() @Roles(Role.VIEWER)
  list(@Param('orgId') o: string, @Param('modelId', ParseUUIDPipe) m: string) {
    return this.svc.list(o, m);
  }

  @Post() @Roles(Role.EDITOR)
  create(@Param('orgId') o: string, @Param('modelId', ParseUUIDPipe) m: string,
         @CurrentUser() u: AuthUser, @Body() dto: CreateMeasureDto) {
    return this.svc.create(o, u.sub, m, dto);
  }

  @Patch(':id') @Roles(Role.EDITOR)
  update(@Param('orgId') o: string, @Param('modelId', ParseUUIDPipe) m: string,
         @Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser, @Body() dto: UpdateMeasureDto) {
    return this.svc.update(o, u.sub, m, id, dto);
  }

  @Post(':id/approve') @Roles(Role.ADMIN)
  approve(@Param('orgId') o: string, @Param('modelId', ParseUUIDPipe) m: string,
          @Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) {
    return this.svc.setApproval(o, u.sub, m, id, true);
  }

  @Post(':id/revoke') @Roles(Role.ADMIN)
  revoke(@Param('orgId') o: string, @Param('modelId', ParseUUIDPipe) m: string,
         @Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) {
    return this.svc.setApproval(o, u.sub, m, id, false);
  }

  @Delete(':id') @HttpCode(204) @Roles(Role.ADMIN)
  remove(@Param('orgId') o: string, @Param('modelId', ParseUUIDPipe) m: string,
         @Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) {
    return this.svc.remove(o, u.sub, m, id);
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
