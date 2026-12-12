import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export const GOLDEN_QUESTION_PRIORITIES = [
  'LOW',
  'MEDIUM',
  'HIGH',
  'CRITICAL',
] as const;

export type GoldenQuestionPriorityValue =
  (typeof GOLDEN_QUESTION_PRIORITIES)[number];

export class CreateGoldenQuestionDto {
  @IsOptional()
  @IsString()
  @MaxLength(160)
  semanticModelId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  category?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  question!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  expectedAnswerHint?: string | null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(120, { each: true })
  targetTables?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(160, { each: true })
  targetMeasures?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @IsString({ each: true })
  @MaxLength(80, { each: true })
  tags?: string[];

  @IsOptional()
  @IsIn(GOLDEN_QUESTION_PRIORITIES)
  priority?: GoldenQuestionPriorityValue;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdateGoldenQuestionDto {
  @IsOptional()
  @IsString()
  @MaxLength(160)
  semanticModelId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  category?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  question?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  expectedAnswerHint?: string | null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(120, { each: true })
  targetTables?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(160, { each: true })
  targetMeasures?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @IsString({ each: true })
  @MaxLength(80, { each: true })
  tags?: string[];

  @IsOptional()
  @IsIn(GOLDEN_QUESTION_PRIORITIES)
  priority?: GoldenQuestionPriorityValue;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class ImportGoldenQuestionsCsvDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(1_000_000)
  csvContent!: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  semanticModelId?: string | null;
}

export class EvaluateGoldenQuestionDto {
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  additionalContext?: string;

  @IsOptional()
  @IsBoolean()
  useAi?: boolean;
}

export class GoldenQuestionQueryDto {
  @IsOptional()
  @IsString()
  category?: string;

  @IsOptional()
  @IsIn(GOLDEN_QUESTION_PRIORITIES)
  priority?: GoldenQuestionPriorityValue;

  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  seedDefaults?: boolean;
}

export interface GoldenQuestionRecord {
  id: string;
  organizationId: string;
  semanticModelId: string | null;
  category: string;
  question: string;
  expectedAnswerHint: string | null;
  targetTables: string[];
  targetMeasures: string[];
  tags: string[];
  priority: GoldenQuestionPriorityValue;
  lastAiAnswer: string | null;
  lastAiProvider: string | null;
  lastAiEvaluatedAt: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
