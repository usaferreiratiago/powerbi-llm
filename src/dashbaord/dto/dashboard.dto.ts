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
  @IsIn(['json', 'zip'])
  format?: 'json' | 'zip'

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