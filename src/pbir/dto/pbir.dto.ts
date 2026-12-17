import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';

export enum PbirSourceMode {
  FILESYSTEM = 'filesystem',
  INLINE = 'inline',
}

export class InlineTmdlFileDto {
  @IsString()
  @IsNotEmpty()
  fileName!: string;

  @IsString()
  @IsNotEmpty()
  content!: string;
}

export class InlinePbirPayloadDto {
  @IsOptional()
  @IsObject()
  definitionPbir?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  reportJson?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  pagesMetadata?: Record<string, unknown>;

  /**
   * Map keyed by page name/id -> { pageJson, visuals: Record<visualId, visualJson> }
   */
  @IsOptional()
  @IsObject()
  pages?: Record<
    string,
    {
      pageJson?: Record<string, unknown>;
      visuals?: Record<string, Record<string, unknown>>;
    }
  >;

  @IsOptional()
  @IsObject()
  bookmarks?: Record<string, Record<string, unknown>>;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => InlineTmdlFileDto)
  tmdlFiles?: InlineTmdlFileDto[];
}

export class ConvertPbirToLayoutDto {
  @IsEnum(PbirSourceMode)
  mode: PbirSourceMode = PbirSourceMode.FILESYSTEM;

  /**
   * Path to the *.Report folder (e.g. /path/to/Sales.Report) or parent PBIP folder.
   */
  @IsOptional()
  @IsString()
  reportPath?: string;

  /**
   * Optional explicit path to the *.SemanticModel folder or TMDL directory/file.
   * If omitted in filesystem mode, inferred from definition.pbir or sibling *.SemanticModel.
   */
  @IsOptional()
  @IsString()
  semanticModelPath?: string;

  /**
   * Inline PBIR and TMDL definitions when mode === 'inline'.
   */
  @IsOptional()
  @ValidateNested()
  @Type(() => InlinePbirPayloadDto)
  inline?: InlinePbirPayloadDto;

  /**
   * Optional report identifier override for the generated layout.
   */
  @IsOptional()
  @IsString()
  reportId?: string;

  /**
   * Optional report title override.
   */
  @IsOptional()
  @IsString()
  reportName?: string;

  /**
   * Include raw extracted field/measure bindings and TMDL definitions in output.
   */
  @IsOptional()
  @IsBoolean()
  includeSemanticDetails?: boolean = true;

  /**
   * Include layout validation warnings (overlapping visuals, missing bindings, etc.).
   */
  @IsOptional()
  @IsBoolean()
  includeDiagnostics?: boolean = true;
}

export class ValidatePbirDto {
  @IsEnum(PbirSourceMode)
  mode: PbirSourceMode = PbirSourceMode.FILESYSTEM;

  @IsOptional()
  @IsString()
  reportPath?: string;

  @IsOptional()
  @IsString()
  semanticModelPath?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => InlinePbirPayloadDto)
  inline?: InlinePbirPayloadDto;
}

export interface TmdlColumnSummary {
  name: string;
  dataType?: string;
  sourceColumn?: string;
  isHidden?: boolean;
  summarizeBy?: string;
  formatString?: string;
  displayFolder?: string;
  description?: string;
}

export interface TmdlMeasureSummary {
  name: string;
  expression: string;
  formatString?: string;
  displayFolder?: string;
  description?: string;
  isHidden?: boolean;
}

export interface TmdlTableSummary {
  name: string;
  isHidden?: boolean;
  description?: string;
  columns: TmdlColumnSummary[];
  measures: TmdlMeasureSummary[];
}

export interface TmdlRelationshipSummary {
  name?: string;
  fromTable: string;
  fromColumn: string;
  toTable: string;
  toColumn: string;
  crossFilteringBehavior?: string;
  isActive: boolean;
}

export interface SemanticModelSummary {
  modelName?: string;
  culture?: string;
  tables: TmdlTableSummary[];
  relationships: TmdlRelationshipSummary[];
  totalTables: number;
  totalColumns: number;
  totalMeasures: number;
  totalRelationships: number;
}

export interface VisualBindingSummary {
  role: string;
  entity?: string;
  property?: string;
  fieldType: 'column' | 'measure' | 'aggregation' | 'literal' | 'unknown';
  expression?: string;
  resolvedInModel: boolean;
}

export interface LayoutVisualNode {
  id: string;
  name: string;
  visualType: string;
  position: {
    x: number;
    y: number;
    z: number;
    width: number;
    height: number;
  };
  bindings: VisualBindingSummary[];
  referencedTables: string[];
  referencedMeasures: string[];
  isHidden: boolean;
  altText?: string;
}

export interface LayoutPageNode {
  id: string;
  name: string;
  displayName: string;
  ordinal: number;
  width: number;
  height: number;
  displayOption?: string;
  isHidden: boolean;
  visuals: LayoutVisualNode[];
}

export interface LayoutBookmarkNode {
  id: string;
  name: string;
  displayName?: string;
  activePageName?: string;
}

export interface LayoutDiagnostic {
  severity: 'info' | 'warning' | 'error';
  code: string;
  message: string;
  pageName?: string;
  visualId?: string;
}

export interface ReportLayoutJson {
  schemaVersion: '1.0.0';
  generatedAt: string;
  converter: {
    engine: 'powerbi-llm-pbir-tmdl-converter';
    pbirSchemas: {
      page: string;
      visualContainer: string;
      pagesMetadata: string;
      bookmark: string;
    };
  };
  report: {
    id: string;
    name: string;
    activePageName?: string;
    pageOrder: string[];
    themeName?: string;
    defaultCanvas: {
      width: number;
      height: number;
    };
  };
  pages: LayoutPageNode[];
  bookmarks: LayoutBookmarkNode[];
  semanticModel?: SemanticModelSummary;
  governanceIndex: {
    tableUsage: Record<string, { pageCount: number; visualCount: number; pages: string[] }>;
    measureUsage: Record<string, { pageCount: number; visualCount: number; pages: string[] }>;
    unreferencedMeasures: string[];
  };
  diagnostics?: LayoutDiagnostic[];
}

export class LayoutQueryFilterDto {
  @IsOptional()
  @IsString()
  pageName?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  minVisuals?: number;
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */