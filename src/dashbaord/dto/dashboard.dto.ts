import { Transform, Type } from 'class-transformer'
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator'

export const DASHBOARD_PAGE_VALUES = [
  'Semantic Model',
  'Prompts & TMDL',
  'Impact & Effectiveness',
  'Accuracy Drill-Down',
] as const

export type DashboardPageName = (typeof DASHBOARD_PAGE_VALUES)[number]

export const EXPORT_FORMAT_VALUES = [
  'json',
  'zip',
  'pbi',
  'pbir',
  'pbip',
  'pbix',
] as const

export type ExportArtifactFormat = (typeof EXPORT_FORMAT_VALUES)[number]

function TransformBoolean(): PropertyDecorator {
  return Transform(({ value }: { value: unknown }) => {
    if (typeof value === 'boolean') return value
    if (typeof value === 'string') {
      const normalized = value.trim().toLowerCase()
      if (normalized === 'true' || normalized === '1') return true
      if (normalized === 'false' || normalized === '0') return false
    }
    return value
  })
}

function TransformArtifactFormat(): PropertyDecorator {
  return Transform(({ value }: { value: unknown }) => {
    if (typeof value !== 'string') return value
    const normalized = value.trim().toLowerCase().replace(/^\./, '')
    if (normalized === 'powerbi') return 'pbix'
    return normalized
  })
}

export class DashboardQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  semanticModelId?: string

  @IsOptional()
  @IsIn(['all', 'RAW', 'ENRICHED'])
  status?: 'all' | 'RAW' | 'ENRICHED'

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(1)
  completenessWeight?: number

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(1)
  manualReviewWeight?: number

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(1)
  readinessWeight?: number

  @IsOptional()
  @TransformBoolean()
  @IsBoolean()
  includeObjects?: boolean
}

export class ExportDashboardPbipDto {
  @IsOptional()
  @TransformArtifactFormat()
  @IsIn(EXPORT_FORMAT_VALUES)
  format?: ExportArtifactFormat

  @IsOptional()
  @TransformArtifactFormat()
  @IsIn(EXPORT_FORMAT_VALUES)
  artifactFormat?: ExportArtifactFormat

  @IsOptional()
  @TransformArtifactFormat()
  @IsIn(EXPORT_FORMAT_VALUES)
  target?: ExportArtifactFormat

  @IsOptional()
  @IsString()
  @MaxLength(120)
  semanticModelId?: string

  @IsOptional()
  @IsString()
  @MaxLength(120)
  title?: string

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  pages?: string[]

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(1)
  completenessWeight?: number

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(1)
  manualReviewWeight?: number

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(1)
  readinessWeight?: number
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */