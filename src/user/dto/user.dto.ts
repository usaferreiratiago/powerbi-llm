import { Transform, Type } from 'class-transformer'
import {
  IsBoolean,
  IsEmail,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator'
import { Role } from '../../generated/prisma/client'

export const AVATAR_URL_REGEX =
  /^(https?:\/\/.+|data:image\/(png|jpeg|jpg|webp|gif|svg\+xml);base64,[A-Za-z0-9+/=]+)$/i

export const MAX_AVATAR_URL_LENGTH = 2_800_000 // ~2MB base64 image or long CDN URL

function TransformBoolean(): PropertyDecorator {
  return Transform(({ value }: { value: unknown }) => {
    if (typeof value === 'boolean') return value
    if (typeof value === 'string') {
      const normalized = value.trim().toLowerCase()
      if (normalized === 'true' || normalized === '1') return true
      if (normalized === 'false' || normalized === '0') return false
    }
    return value
  })
}

export class UserQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string

  @IsOptional()
  @IsUUID()
  organizationId?: string

  @IsOptional()
  @IsEnum(Role)
  role?: Role

  @IsOptional()
  @TransformBoolean()
  @IsBoolean()
  isActive?: boolean

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number
}

export class CreateUserDto {
  @IsEmail()
  @MaxLength(255)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  email!: string

  @IsString()
  @MinLength(2)
  @MaxLength(120)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  name!: string

  @IsOptional()
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password?: string

  @IsOptional()
  @IsString()
  @MaxLength(MAX_AVATAR_URL_LENGTH)
  @Matches(AVATAR_URL_REGEX, {
    message:
      'avatarUrl must be a valid HTTP/HTTPS URL or a base64-encoded image data URI (png, jpeg, webp, gif, svg).',
  })
  avatarUrl?: string | null

  @IsOptional()
  @IsString()
  @MaxLength(120)
  jobTitle?: string | null

  @IsOptional()
  @IsString()
  @MaxLength(40)
  phone?: string | null

  @IsOptional()
  @TransformBoolean()
  @IsBoolean()
  isActive?: boolean

  @IsOptional()
  @IsUUID()
  organizationId?: string

  @IsOptional()
  @IsEnum(Role)
  role?: Role
}

export class UpdateUserDto {
  @IsOptional()
  @IsEmail()
  @MaxLength(255)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  email?: string

  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  name?: string

  @IsOptional()
  @IsString()
  @MaxLength(MAX_AVATAR_URL_LENGTH)
  @Matches(AVATAR_URL_REGEX, {
    message:
      'avatarUrl must be a valid HTTP/HTTPS URL or a base64-encoded image data URI (png, jpeg, webp, gif, svg).',
  })
  avatarUrl?: string | null

  @IsOptional()
  @IsString()
  @MaxLength(120)
  jobTitle?: string | null

  @IsOptional()
  @IsString()
  @MaxLength(40)
  phone?: string | null

  @IsOptional()
  @TransformBoolean()
  @IsBoolean()
  isActive?: boolean
}

export class UpdateUserAvatarDto {
  @IsOptional()
  @IsString()
  @MaxLength(MAX_AVATAR_URL_LENGTH)
  @Matches(AVATAR_URL_REGEX, {
    message:
      'avatarUrl must be a valid HTTP/HTTPS URL or a base64-encoded image data URI (png, jpeg, webp, gif, svg).',
  })
  avatarUrl?: string | null
}

export class ChangeUserPasswordDto {
  @IsOptional()
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  currentPassword?: string

  @IsString()
  @MinLength(8)
  @MaxLength(128)
  newPassword!: string
}

export class AssignOrganizationRoleDto {
  @IsUUID()
  organizationId!: string

  @IsEnum(Role)
  role!: Role
}

/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
