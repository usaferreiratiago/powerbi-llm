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