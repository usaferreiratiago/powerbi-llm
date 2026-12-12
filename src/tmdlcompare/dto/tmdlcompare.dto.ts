import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';

export class TmdlDocumentInputDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(260)
  fileName!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(2_000_000)
  content!: string;
}

export class GlossaryTermInputDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  id?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  term!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(4_000)
  definition!: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(120, { each: true })
  synonyms?: string[];
}

export class CompareTmdlDto {
  @IsOptional()
  @IsString()
  @MaxLength(160)
  organizationId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  semanticModelId?: string;

  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => TmdlDocumentInputDto)
  originalFiles!: TmdlDocumentInputDto[];

  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => TmdlDocumentInputDto)
  enrichedFiles!: TmdlDocumentInputDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(2_000)
  @ValidateNested({ each: true })
  @Type(() => GlossaryTermInputDto)
  glossaryTerms?: GlossaryTermInputDto[];

  @IsOptional()
  @IsBoolean()
  includeUnchanged?: boolean;
}

export type TmdlObjectKind =
  | 'model'
  | 'table'
  | 'column'
  | 'measure'
  | 'hierarchy'
  | 'partition'
  | 'relationship'
  | 'role'
  | 'other';

export interface ParsedTmdlObject {
  key: string;
  kind: TmdlObjectKind;
  name: string;
  parentTable?: string;
  fileName: string;
  description: string | null;
  expression: string | null;
  annotations: Record<string, string>;
  properties: Record<string, string>;
  rawBlock: string;
}

export interface GlossaryAlignmentItem {
  termId: string | null;
  term: string;
  matchedAliases: string[];
  presentInOriginal: boolean;
  presentInEnriched: boolean;
  newlyCoveredByEnrichment: boolean;
  definitionSnippet: string;
}

export interface TmdlObjectImprovement {
  key: string;
  kind: TmdlObjectKind;
  name: string;
  parentTable?: string;
  status: 'added' | 'improved' | 'removed' | 'unchanged';
  originalDescription: string | null;
  enrichedDescription: string | null;
  descriptionImproved: boolean;
  expressionChanged: boolean;
  addedAnnotations: Record<string, string>;
  updatedAnnotations: Record<string, string>;
  addedProperties: Record<string, string>;
  updatedProperties: Record<string, string>;
  matchedGlossaryTerms: string[];
  highlights: string[];
}

export interface TmdlFileComparison {
  fileName: string;
  matchedOriginalFileName: string | null;
  status: 'added' | 'removed' | 'compared';
  summary: {
    totalObjects: number;
    addedObjects: number;
    improvedObjects: number;
    removedObjects: number;
    unchangedObjects: number;
    objectsWithNewDescription: number;
    objectsWithExpandedDescription: number;
    glossaryTermsMatched: number;
    glossaryTermsNewlyCovered: number;
  };
  objects: TmdlObjectImprovement[];
  glossaryAlignments: GlossaryAlignmentItem[];
  unifiedDiff: string;
  improvementsSummary: string[];
}

export interface TmdlCompareResponse {
  comparedAt: string;
  organizationId: string | null;
  semanticModelId: string | null;
  totals: {
    filesCompared: number;
    objectsEvaluated: number;
    objectsAdded: number;
    objectsImproved: number;
    objectsRemoved: number;
    objectsUnchanged: number;
    descriptionsAddedOrImproved: number;
    glossaryTermsEvaluated: number;
    glossaryTermsMatched: number;
    glossaryTermsNewlyCovered: number;
  };
  overallHighlights: string[];
  glossarySummary: GlossaryAlignmentItem[];
  files: TmdlFileComparison[];
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
