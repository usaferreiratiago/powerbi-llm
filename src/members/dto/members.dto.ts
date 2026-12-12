import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import {
  IsEmail,
  IsEnum,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator'
import { Role } from '../../generated/prisma/enums'

export class AddOrganizationMemberDto {
  @ApiProperty({
    description: 'Email address of the user to add to the organization.',
    example: 'analyst@example.com',
  })
  @IsEmail()
  @MaxLength(320)
  email!: string

  @ApiPropertyOptional({
    description: 'Display name used if a new user account is provisioned.',
    example: 'Data Analyst',
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  name?: string

  @ApiPropertyOptional({
    description: 'Organization role assigned to the member.',
    enum: Role,
    default: Role.VIEWER,
  })
  @IsOptional()
  @IsEnum(Role)
  role?: Role
}

export class UpdateMemberRoleDto {
  @ApiProperty({
    description: 'Updated organization role for the member.',
    enum: Role,
    example: Role.EDITOR,
  })
  @IsEnum(Role)
  role!: Role
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */