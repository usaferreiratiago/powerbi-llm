import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { Type } from 'class-transformer'
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator'

export enum AiProvider {
  CLAUDE = 'CLAUDE',
  GEMINI = 'GEMINI',
  OPENAI = 'OPENAI',
  DEEPSEEK = 'DEEPSEEK',
}

export class SaveAiConfigDto {
  @ApiProperty({
    description: 'AI provider to configure for the organization.',
    enum: AiProvider,
    example: AiProvider.CLAUDE,
  })
  @IsEnum(AiProvider)
  provider!: AiProvider

  @ApiProperty({
    description: 'Model identifier for the selected AI provider.',
    example: 'claude-sonnet-4-5',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  model!: string

  @ApiPropertyOptional({
    description:
      'API key for the selected provider. Omit or leave empty to keep the existing saved key.',
    example: 'sk-ant-...',
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  apiKey?: string | null

  @ApiPropertyOptional({
    description: 'Optional custom API base URL override for this provider.',
    example: 'https://api.anthropic.com/v1/messages',
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  baseUrl?: string | null

  @ApiPropertyOptional({
    description: 'Optional default system prompt for this provider.',
    example:
      'You are a senior analytics and semantic model governance assistant.',
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(8000)
  systemPrompt?: string | null

  @ApiPropertyOptional({
    description: 'Sampling temperature between 0 and 2.',
    example: 0.2,
    default: 0.2,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(2)
  temperature?: number

  @ApiPropertyOptional({
    description: 'Maximum output tokens.',
    example: 2048,
    default: 2048,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(128000)
  maxTokens?: number

  @ApiPropertyOptional({
    description:
      'Whether this provider configuration is active and set as the organization default.',
    example: true,
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean
}

export class GenerateAiDto {
  @ApiPropertyOptional({
    description:
      'AI provider to use. Defaults to the active organization AI configuration.',
    enum: AiProvider,
    example: AiProvider.GEMINI,
  })
  @IsOptional()
  @IsEnum(AiProvider)
  provider?: AiProvider

  @ApiPropertyOptional({
    description:
      'Model override for this request. Defaults to the configured model for the provider.',
    example: 'gemini-2.5-flash',
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  model?: string

  @ApiProperty({
    description: 'Prompt or instruction sent to the AI model.',
    example: 'Explain best practices for DAX measures in a star schema.',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(32000)
  prompt!: string

  @ApiPropertyOptional({
    description: 'Optional system prompt override for this request.',
    maxLength: 8000,
  })
  @IsOptional()
  @IsString()
  @MaxLength(8000)
  systemPrompt?: string

  @ApiPropertyOptional({
    description: 'Optional temperature override between 0 and 2.',
    example: 0.2,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(2)
  temperature?: number

  @ApiPropertyOptional({
    description: 'Optional max output tokens override.',
    example: 2048,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(128000)
  maxTokens?: number
}
{/* 20 9  1  7  15 8  5  14 18 9  17 21 518 9  2  5  9  18 15 6  5  18 18 5  9  18 1 */}