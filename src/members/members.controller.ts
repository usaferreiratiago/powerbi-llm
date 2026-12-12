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
import {
  AddOrganizationMemberDto,
  UpdateMemberRoleDto,
} from './dto/members.dto'
import { MembersService } from './members.service'

@ApiTags('members')
@ApiBearerAuth()
@Controller('organizations/:orgId/members')
@UseGuards(OrgAccessGuard)
export class MembersController {
  constructor(private readonly membersService: MembersService) {}

  @Get()
  @Roles(Role.VIEWER)
  @ApiOperation({ summary: 'List members in the organization' })
  list(@Param('orgId', ParseUUIDPipe) orgId: string) {
    return this.membersService.list(orgId)
  }

  @Post()
  @Roles(Role.ADMIN)
  @ApiOperation({ summary: 'Add a member to the organization' })
  add(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: AddOrganizationMemberDto,
  ) {
    return this.membersService.add(orgId, user.sub, dto)
  }

  @Patch(':id/role')
  @Roles(Role.ADMIN)
  @ApiOperation({ summary: 'Update an organization member role' })
  updateRole(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: UpdateMemberRoleDto,
  ) {
    return this.membersService.updateRole(orgId, user.sub, id, dto)
  }

  @Delete(':id')
  @HttpCode(204)
  @Roles(Role.ADMIN)
  @ApiOperation({ summary: 'Remove a member from the organization' })
  remove(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.membersService.remove(orgId, user.sub, id)
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */