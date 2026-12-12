import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import {
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator'

const LOGO_URL_OR_DATA_URI_REGEX =
  /^(https?:\/\/[^\s/$.?#].[^\s]*|data:image\/(png|jpeg|jpg|webp|svg\+xml|gif);base64,[A-Za-z0-9+/=]+)$/i

export class UpsertCompanyDto {
  @ApiProperty({
    description: 'Display name of the company.',
    example: 'Acme Data Governance',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name!: string

  @ApiPropertyOptional({
    description:
      'Company logo URL (http/https) or base64 image data URI (png, jpeg, webp, svg+xml, gif).',
    example: 'https://example.com/logo.png',
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(2_000_000)
  @Matches(LOGO_URL_OR_DATA_URI_REGEX, {
    message:
      'logoUrl must be a valid http/https URL or a supported base64 image data URI.',
  })
  logoUrl?: string | null

  @ApiPropertyOptional({
    description: 'Registered legal entity name of the company.',
    example: 'Acme Data Governance Ltd.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(240)
  legalName?: string | null

  @ApiPropertyOptional({
    description: 'Official company website URL.',
    example: 'https://acme.example.com',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  website?: string | null

  @ApiPropertyOptional({
    description: 'Primary industry or business sector.',
    example: 'Enterprise Analytics & AI',
  })
  @IsOptional()
  @IsString()
  @MaxLength(160)
  industry?: string | null

  @ApiPropertyOptional({
    description: 'Tax or corporate registration identifier (e.g., CNPJ, VAT, NIP).',
    example: '12.345.678/0001-99',
  })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  taxId?: string | null

  @ApiPropertyOptional({
    description: 'Short description of the company.',
    example: 'Semantic layer and AI governance platform for analytics teams.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string | null
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */