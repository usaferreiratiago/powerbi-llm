import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class ReportVisualBindingFieldDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  table!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(240)
  field!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  role!: string;
}

export class ReportVisualQueryBindingsDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ReportVisualBindingFieldDto)
  measures!: ReportVisualBindingFieldDto[];

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ReportVisualBindingFieldDto)
  categories!: ReportVisualBindingFieldDto[];
}

export class ReportVisualPositionDto {
  @IsNumber()
  @Min(0)
  x!: number;

  @IsNumber()
  @Min(0)
  y!: number;

  @IsNumber()
  @Min(0)
  z!: number;

  @IsNumber()
  @Min(1)
  width!: number;

  @IsNumber()
  @Min(1)
  height!: number;

  @IsOptional()
  @IsNumber()
  tabOrder?: number;
}

export class ReportVisualDefinitionDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  visualType!: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  subtitle?: string;

  @IsObject()
  @ValidateNested()
  @Type(() => ReportVisualQueryBindingsDto)
  queryBindings!: ReportVisualQueryBindingsDto;

  @IsOptional()
  @IsObject()
  objects?: Record<string, unknown>;
}

export class ReportVisualContainerDto {
  @IsOptional()
  @IsString()
  $schema?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name!: string;

  @IsObject()
  @ValidateNested()
  @Type(() => ReportVisualPositionDto)
  position!: ReportVisualPositionDto;

  @IsObject()
  @ValidateNested()
  @Type(() => ReportVisualDefinitionDto)
  visual!: ReportVisualDefinitionDto;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  howCreated?: string;
}

export class ReportPageDefinitionDto {
  @IsOptional()
  @IsString()
  $schema?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  displayName!: string;

  @IsNumber()
  @Min(1)
  width!: number;

  @IsNumber()
  @Min(1)
  height!: number;

  @IsOptional()
  @IsIn(['FitToPage', 'FitToWidth', 'ActualSize'])
  displayOption?: 'FitToPage' | 'FitToWidth' | 'ActualSize';

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ReportVisualContainerDto)
  visualContainers!: ReportVisualContainerDto[];
}

export class ReportBookmarkDefinitionDto {
  @IsOptional()
  @IsString()
  $schema?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  displayName!: string;

  @IsObject()
  explorationState!: {
    activeSection: string;
    sections: Record<
      string,
      {
        visualContainers: Record<
          string,
          {
            singleVisual?: {
              display?: {
                mode?: 'visible' | 'hidden';
              };
            };
          }
        >;
      }
    >;
  };
}

export class ReportPagesMetadataDto {
  @IsOptional()
  @IsString()
  $schema?: string;

  @IsArray()
  @IsString({ each: true })
  pageOrder!: string[];

  @IsString()
  @IsNotEmpty()
  activePageName!: string;

  @IsOptional()
  @IsIn(['FitToPage', 'FitToWidth', 'ActualSize'])
  defaultDisplayOption?: 'FitToPage' | 'FitToWidth' | 'ActualSize';
}

export class ReportLayoutPayloadDto {
  @IsOptional()
  @IsString()
  generatedAt?: string;

  @IsOptional()
  @IsIn(['dashboard', 'report'])
  artifactType?: 'dashboard' | 'report';

  @IsString()
  @IsNotEmpty()
  @MaxLength(240)
  reportName!: string;

  @IsOptional()
  @IsString()
  organizationId?: string | null;

  @IsOptional()
  @IsString()
  semanticModelId?: string | null;

  @IsOptional()
  @IsBoolean()
  aiUsed?: boolean;

  @IsOptional()
  @IsString()
  summary?: string;

  @IsOptional()
  @IsObject()
  extractedMetadata?: {
    tables?: string[];
    measures?: {
      name: string;
      table: string;
      expression?: string | null;
      description?: string | null;
    }[];
    columns?: {
      name: string;
      table: string;
      dataType?: string | null;
      description?: string | null;
    }[];
  };

  @IsOptional()
  @IsObject()
  definitionProperties?: Record<string, unknown>;

  @IsOptional()
  @ValidateNested()
  @Type(() => ReportPagesMetadataDto)
  pagesMetadata?: ReportPagesMetadataDto;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ReportPageDefinitionDto)
  pages!: ReportPageDefinitionDto[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ReportBookmarkDefinitionDto)
  bookmarks?: ReportBookmarkDefinitionDto[];
}

export class RenderReportLayoutDto {
  @IsObject()
  @ValidateNested()
  @Type(() => ReportLayoutPayloadDto)
  layout!: ReportLayoutPayloadDto;

  @IsOptional()
  @IsString()
  pageName?: string;

  @IsOptional()
  @IsString()
  bookmarkName?: string;
}

export interface RenderedVisualItem {
  name: string;
  title: string;
  subtitle: string | null;
  visualType: string;
  howCreated: string | null;
  visibility: 'visible' | 'hidden';
  position: {
    x: number;
    y: number;
    z: number;
    width: number;
    height: number;
    tabOrder: number;
  };
  normalizedBounds: {
    leftPct: number;
    topPct: number;
    widthPct: number;
    heightPct: number;
  };
  measures: { table: string; field: string; role: string }[];
  categories: { table: string; field: string; role: string }[];
}

export interface RenderedPageView {
  name: string;
  displayName: string;
  width: number;
  height: number;
  displayOption: 'FitToPage' | 'FitToWidth' | 'ActualSize';
  visualCount: number;
  visibleVisualCount: number;
  visuals: RenderedVisualItem[];
}

export interface RenderedReportLayoutResponse {
  viewedAt: string;
  reportName: string;
  artifactType: 'dashboard' | 'report';
  organizationId: string | null;
  semanticModelId: string | null;
  aiUsed: boolean;
  summary: string;
  activePageName: string;
  activeBookmarkName: string | null;
  availablePages: { name: string; displayName: string; visualCount: number }[];
  availableBookmarks: { name: string; displayName: string; activeSection: string }[];
  semanticBindings: {
    tables: string[];
    measures: { name: string; table: string; expression: string | null; description: string | null }[];
    columns: { name: string; table: string; dataType: string | null; description: string | null }[];
  };
  activePage: RenderedPageView;
  pages: RenderedPageView[];
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
