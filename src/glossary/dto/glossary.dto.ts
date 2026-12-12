import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import {
  IsArray,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator'

export class CreateGlossaryTermDto {
  @ApiProperty({
    description: 'Business or semantic glossary term.',
    example: 'ACTIVE_CUSTOMER_MONTH',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  term!: string

  @ApiProperty({
    description: 'Clear business definition of the term.',
    example:
      'Monthly active customer metrics with at least one purchase during the month.',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(4000)
  definition!: string

  @ApiPropertyOptional({
    description: 'Synonyms or alternative business names for this term.',
    example: ['Active Customers', 'Monthly Customers', 'Customer Activity'],
    default: [],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @MaxLength(160, { each: true })
  synonyms?: string[]
}

export class UpdateGlossaryTermDto {
  @ApiPropertyOptional({
    description: 'Updated glossary term.',
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  term?: string

  @ApiPropertyOptional({
    description: 'Updated business definition.',
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(4000)
  definition?: string

  @ApiPropertyOptional({
    description: 'Updated synonyms list.',
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @MaxLength(160, { each: true })
  synonyms?: string[]
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */