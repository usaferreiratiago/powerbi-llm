import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { OrgAccessGuard } from '../common/guards/org-access.guard';
import { Role } from '../generated/prisma/enums';
import { AddMemberDto } from './dto/organization.dto';
import { OrganizationsService } from './organizations.service';

@ApiTags('organizations') @ApiBearerAuth()
@Controller('organizations')
export class OrganizationsController {
  constructor(private readonly orgs: OrganizationsService) {}

  @Get()
  mine(@CurrentUser() u: AuthUser) {
    return this.orgs.listMine(u.sub);
  }

  @Get(':orgId') @UseGuards(OrgAccessGuard)
  get(@Param('orgId') orgId: string) {
    return this.orgs.get(orgId);
  }

  @Get(':orgId/members') @UseGuards(OrgAccessGuard)
  members(@Param('orgId') orgId: string) {
    return this.orgs.members(orgId);
  }

  @Post(':orgId/members') @UseGuards(OrgAccessGuard) @Roles(Role.ADMIN)
  addMember(@Param('orgId') orgId: string, @CurrentUser() u: AuthUser, @Body() dto: AddMemberDto) {
    return this.orgs.addMember(orgId, u.sub, dto);
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
