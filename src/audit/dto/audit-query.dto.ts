import { ApiPropertyOptional } from '@nestjs/swagger'
import { IsDateString, IsOptional, IsString, MaxLength } from 'class-validator'
import { PaginationDto } from '../../common/dto/pagination.dto'

export class AuditQueryDto extends PaginationDto {
  @ApiPropertyOptional({
    description:
      'Filter audit logs by exact action name (e.g., member.add, measure.approve, dashboard.export_pbip).',
    example: 'member.add',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  action?: string

  @ApiPropertyOptional({
    description:
      'Filter audit logs by target entity type (e.g., membership, measure, semantic_model, dashboard).',
    example: 'membership',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  entity?: string

  @ApiPropertyOptional({
    description: 'Filter audit logs by target entity ID.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  entityId?: string

  @ApiPropertyOptional({
    description: 'Filter audit logs by actor user ID.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  actorId?: string

  @ApiPropertyOptional({
    description: 'Include logs created at or after this ISO 8601 timestamp.',
    example: '2026-12-01T00:00:00.000Z',
  })
  @IsOptional()
  @IsDateString()
  from?: string

  @ApiPropertyOptional({
    description: 'Include logs created at or before this ISO 8601 timestamp.',
    example: '2026-12-31T23:59:59.999Z',
  })
  @IsOptional()
  @IsDateString()
  to?: string
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */