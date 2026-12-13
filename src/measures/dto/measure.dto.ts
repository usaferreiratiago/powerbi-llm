import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

export class CreateMeasureDto {
  @ApiProperty({ maxLength: 200 })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name: string;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  expression: string;

  @ApiPropertyOptional({ maxLength: 2000 })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @ApiPropertyOptional({ maxLength: 2000 })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  businessDefinition?: string;

  @ApiPropertyOptional({ type: [String], maxItems: 50 })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  synonyms?: string[];

  @ApiPropertyOptional({ maxLength: 200 })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  formatString?: string;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  displayFolder?: string;

  @ApiPropertyOptional({ maxLength: 200 })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  lineageTag?: string;

  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  unit?: string;

  @ApiPropertyOptional({ maxLength: 200 })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  family?: string;

  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  timeBasis?: string;

  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  comparison?: string;

  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  priority?: string;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  requiresSelection?: string;

  @ApiPropertyOptional({ maxLength: 200 })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  enrichmentStatus?: string;

  @ApiPropertyOptional({ type: Object })
  @IsOptional()
  @IsObject()
  annotations?: Record<string, string>;
}

export class UpdateMeasureDto extends PartialType(CreateMeasureDto) {}

export class ImportTmdlDto {
  @ApiProperty({
    description: 'Raw content of _measure.tmdl (optional when uploading a file via multipart/form-data)',
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  tmdlContent?: string;

  @ApiPropertyOptional({
    description: 'Target TMDL table name to import (defaults to "_measure")',
    default: '_measure',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  targetTable?: string;

  @ApiPropertyOptional({
    description: 'Overwrite existing measures with matching name or lineageTag',
    default: true,
  })
  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  overwriteExisting?: boolean;
}

export interface ImportedMeasureSummary {
  id: string;
  name: string;
  action: 'created' | 'updated' | 'skipped';
}

export interface ImportTmdlResult {
  tableName: string;
  totalParsed: number;
  createdCount: number;
  updatedCount: number;
  skippedCount: number;
  items: ImportedMeasureSummary[];
}

/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
