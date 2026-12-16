import {
  IsArray,
  IsBoolean,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';

export class CreateMeasuresImprovedAiDto {
  @IsString()
  organizationId!: string;

  @IsString()
  semanticModelId!: string;

  @IsOptional()
  @IsString()
  sourceMeasureId?: string;

  @IsString()
  name!: string;

  @IsString()
  expression!: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsString()
  businessDefinition?: string;

  @IsOptional()
  @IsArray()
  synonyms?: unknown[];

  @IsOptional()
  @IsBoolean()
  approved?: boolean;

  @IsOptional()
  @IsString()
  improvementComparison?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  improvementPercentage?: number;
}

export class UpdateMeasuresImprovedAiDto {
  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsString()
  expression?: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsString()
  businessDefinition?: string;

  @IsOptional()
  @IsArray()
  synonyms?: unknown[];

  @IsOptional()
  @IsBoolean()
  approved?: boolean;

  @IsOptional()
  @IsString()
  improvementComparison?: string;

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
