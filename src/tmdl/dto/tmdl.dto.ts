import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import {
  IsBoolean,
  IsEnum,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator'
import { AiProvider } from '../../ai/dto/ai.dto'

export class CreateTmdlDto {
  @ApiProperty({
    description: 'Unique TMDL document or table name within the organization.',
    example: 'ACTIVE_CUSTOMER_MONTH.tmdl',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name!: string

  @ApiProperty({
    description:
      'Original raw TMDL content exported from Power BI (without enrichment annotations).',
    example: 'table ACTIVE_CUSTOMER_MONTH\n\tlineageTag: ...',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(250_000)
  rawContent!: string

  @ApiPropertyOptional({
    description:
      'Optional semantic model ID to associate with this TMDL document.',
  })
  @IsOptional()
  @IsUUID()
  semanticModelId?: string | null
}

export class UpdateTmdlDto {
  @ApiPropertyOptional({
    description: 'Updated TMDL document name.',
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name?: string

  @ApiPropertyOptional({
    description: 'Updated original raw TMDL content from Power BI.',
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(250_000)
  rawContent?: string

  @ApiPropertyOptional({
    description: 'Optional semantic model ID.',
    nullable: true,
  })
  @IsOptional()
  @IsUUID()
  semanticModelId?: string | null
}

export class EnrichTmdlDto {
  @ApiPropertyOptional({
    description:
      'Optional AI provider override (CLAUDE, GEMINI, OPENAI, DEEPSEEK). Defaults to active org AI config.',
    enum: AiProvider,
  })
  @IsOptional()
  @IsEnum(AiProvider)
  provider?: AiProvider

  @ApiPropertyOptional({
    description: 'Optional model override for AI enrichment.',
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  model?: string

  @ApiPropertyOptional({
    description:
      'Whether to invoke configured AI for descriptions/synonyms in addition to glossary matching.',
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  useAi?: boolean

  @ApiPropertyOptional({
    description:
      'Whether newly generated AI terms and definitions should be automatically saved into the organization Glossary.',
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  syncToGlossary?: boolean

  @ApiPropertyOptional({
    description: 'Enrichment status annotation value.',
    default: 'Enriched - AI + Glossary',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  enrichmentStatus?: string

  @ApiPropertyOptional({
    description: 'Additional guidance or context for AI enrichment.',
    maxLength: 4000,
  })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  instructions?: string
}

/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */