import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Query,
  UseGuards,
} from '@nestjs/common'
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger'
import { Roles } from '../common/decorators/roles.decorator'
import { OrgAccessGuard } from '../common/guards/org-access.guard'
import { Role } from '../generated/prisma/enums'
import { AuditService } from './audit.service'
import { AuditQueryDto } from './dto/audit-query.dto'

@ApiTags('audit')
@ApiBearerAuth()
@Controller('organizations/:orgId/audit-logs')
@UseGuards(OrgAccessGuard)
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  @Roles(Role.ADMIN)
  @ApiOperation({
    summary: 'List paginated audit logs for the organization',
  })
  list(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Query() query: AuditQueryDto,
  ) {
    return this.audit.list(orgId, query)
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */