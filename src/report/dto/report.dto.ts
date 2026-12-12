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
  ValidateNested,
} from 'class-validator';

export const FABRIC_SCHEMA_URLS = {
  page: 'https://developer.microsoft.com/json-schemas/fabric/item/report/definition/page/2.1.0/schema.json',
  visualContainer:
    'https://developer.microsoft.com/json-schemas/fabric/item/report/definition/visualContainer/2.11.0/schema.json',
  bookmark:
    'https://developer.microsoft.com/json-schemas/fabric/item/report/definition/bookmark/2.1.0/schema.json',
  pagesMetadata:
    'https://developer.microsoft.com/json-schemas/fabric/item/report/definition/pagesMetadata/1.1.0/schema.json',
  reportDefinitionProperties:
    'https://developer.microsoft.com/json-schemas/fabric/item/report/definitionProperties/2.0.0/schema.json',
  semanticModelDefinitionProperties:
    'https://developer.microsoft.com/json-schemas/fabric/item/semanticModel/definitionProperties/1.0.0/schema.json',
} as const;

export class TmdlSourceInputDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(260)
  fileName!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(2_000_000)
  content!: string;
}

export class GenerateReportLayoutDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  prompt!: string;

  @IsOptional()
  @IsIn(['dashboard', 'report'])
  artifactType?: 'dashboard' | 'report';

  @IsOptional()
  @IsString()
  @MaxLength(160)
  organizationId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  semanticModelId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  reportName?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => TmdlSourceInputDto)
  tmdlFiles?: TmdlSourceInputDto[];

  @IsOptional()
  @IsBoolean()
  useAi?: boolean;

  @IsOptional()
  @IsBoolean()
  includeBookmarks?: boolean;
}

export interface FabricPosition {
  x: number;
  y: number;
  z: number;
  width: number;
  height: number;
  tabOrder?: number;
}

export interface FabricVisualContainer {
  $schema: string;
  name: string;
  position: FabricPosition;
  visual: {
    visualType:
      | 'card'
      | 'kpi'
      | 'lineChart'
      | 'clusteredColumnChart'
      | 'clusteredBarChart'
      | 'tableEx';
    title?: string;
    subtitle?: string;
    queryBindings: {
      measures: { table: string; field: string; role: 'value' | 'kpiValue' | 'column' }[];
      categories: { table: string; field: string; role: 'category' | 'axis' | 'row' }[];
    };
    objects?: Record<string, unknown>;
  };
  howCreated?: string;
}

export interface FabricPageDefinition {
  $schema: string;
  name: string;
  displayName: string;
  width: number;
  height: number;
  displayOption: 'FitToPage' | 'FitToWidth' | 'ActualSize';
  visualContainers: FabricVisualContainer[];
}

export interface FabricBookmarkDefinition {
  $schema: string;
  name: string;
  displayName: string;
  explorationState: {
    activeSection: string;
    sections: Record<
      string,
      {
        visualContainers: Record<
          string,
          {
            singleVisual?: {
              display?: { mode: 'visible' | 'hidden' };
            };
          }
        >;
      }
    >;
  };
}

export interface FabricPagesMetadata {
  $schema: string;
  pageOrder: string[];
  activePageName: string;
  defaultDisplayOption?: 'FitToPage' | 'FitToWidth' | 'ActualSize';
}

export interface FabricDefinitionProperties {
  $schema: string;
  version: string;
  reportName: string;
  artifactType: 'dashboard' | 'report';
  semanticModel: {
    $schema: string;
    semanticModelId: string | null;
    tablesReferenced: string[];
    measuresReferenced: string[];
    columnsReferenced: string[];
  };
  generatedByAi: boolean;
}

export interface GeneratedReportLayoutResponse {
  generatedAt: string;
  artifactType: 'dashboard' | 'report';
  reportName: string;
  organizationId: string | null;
  semanticModelId: string | null;
  aiUsed: boolean;
  summary: string;
  extractedMetadata: {
    tables: string[];
    measures: { name: string; table: string; expression: string | null; description: string | null }[];
    columns: { name: string; table: string; dataType: string | null; description: string | null }[];
  };
  definitionProperties: FabricDefinitionProperties;
  pagesMetadata: FabricPagesMetadata;
  pages: FabricPageDefinition[];
  bookmarks: FabricBookmarkDefinition[];
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
