import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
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
import { CompanyService } from './company.service'
import { UpsertCompanyDto } from './dto/company.dto'

@ApiTags('company')
@ApiBearerAuth()
@Controller('organizations/:orgId/company')
@UseGuards(OrgAccessGuard)
export class CompanyController {
  constructor(private readonly companyService: CompanyService) {}

  @Get()
  @Roles(Role.VIEWER)
  @ApiOperation({
    summary: 'Get company information, name, and logo for the organization',
  })
  getCompany(@Param('orgId', ParseUUIDPipe) orgId: string) {
    return this.companyService.getByOrganization(orgId)
  }

  @Put()
  @Roles(Role.ADMIN)
  @ApiOperation({
    summary: 'Create or update company information, name, and logo for the organization',
  })
  upsertCompany(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: UpsertCompanyDto,
  ) {
    return this.companyService.upsertByOrganization(orgId, user.sub, dto)
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */