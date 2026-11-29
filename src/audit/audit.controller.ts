import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Role } from '../generated/prisma/enums';
import { Roles } from '../common/decorators/roles.decorator';
import { OrgAccessGuard } from '../common/guards/org-access.guard';
import { PaginationDto } from '../common/dto/pagination.dto';
import { AuditService } from './audit.service';

@ApiTags('audit') @ApiBearerAuth()
@Controller('organizations/:orgId/audit-logs')
@UseGuards(OrgAccessGuard)
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get() @Roles(Role.ADMIN)
  list(@Param('orgId') orgId: string, @Query() q: PaginationDto) {
    return this.audit.list(orgId, q);
  }
}
