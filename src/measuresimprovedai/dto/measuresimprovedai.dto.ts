import {
  IsArray,
  IsBoolean,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class CreateMeasuresImprovedAiDto {
  @IsString()
  organizationId!: string;

  @IsString()
  semanticModelId!: string;

  @IsOptional()
  @IsString()
  sourceMeasureId?: string | null;

  @IsString()
  @MaxLength(200)
  name!: string;

  @IsString()
  expression!: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  description?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  businessDefinition?: string | null;

  @IsOptional()
  @IsArray()
  synonyms?: string[];

  @IsOptional()
  @IsBoolean()
  approved?: boolean;

  @IsOptional()
  @IsString()
  improvementComparison?: string | null;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  improvementPercentage?: number;

  @IsOptional()
  @IsBoolean()
  overwriteExisting?: boolean;
}

export class UpdateMeasuresImprovedAiDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  name?: string;

  @IsOptional()
  @IsString()
  expression?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  description?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  businessDefinition?: string | null;

  @IsOptional()
  @IsArray()
  synonyms?: string[];

  @IsOptional()
  @IsBoolean()
  approved?: boolean;

  @IsOptional()
  @IsString()
  improvementComparison?: string | null;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  improvementPercentage?: number;
}

export class OptimizeMeasuresWithMcpDto {
  @IsString()
  organizationId!: string;

  @IsOptional()
  @IsString()
  semanticModelId?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  measureIds?: string[];

  @IsOptional()
  @IsBoolean()
  overwriteExisting?: boolean;

  @IsOptional()
  @IsBoolean()
  approvedOnly?: boolean;
}

export class McpJsonRpcRequestDto {
  @IsOptional()
  @IsString()
  jsonrpc?: string;

  @IsOptional()
  id?: string | number | null;

  @IsString()
  method!: string;

  @IsOptional()
  @IsObject()
  params?: Record<string, unknown>;
}

/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */