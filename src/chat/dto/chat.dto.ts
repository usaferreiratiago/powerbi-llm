import { Type } from 'class-transformer'
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator'

export const CHAT_PROVIDERS = ['auto', 'gemini', 'claude', 'openai'] as const
export type ChatProvider = (typeof CHAT_PROVIDERS)[number]

export class ChatMessageDto {
  @IsIn(['user', 'assistant'])
  role!: 'user' | 'assistant'

  @IsString()
  @MinLength(1)
  @MaxLength(8000)
  content!: string
}

export class AskTmdlChatDto {
  @IsString()
  @MinLength(1)
  @MaxLength(4000)
  question!: string

  @IsOptional()
  @IsUUID()
  sessionId?: string

  @IsOptional()
  @IsString()
  @MaxLength(200)
  sessionTitle?: string

  @IsOptional()
  @IsBoolean()
  persist?: boolean

  @IsOptional()
  @IsString()
  @MaxLength(120)
  semanticModelId?: string

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  documentIds?: string[]

  @IsOptional()
  @IsIn(['all', 'RAW', 'ENRICHED'])
  status?: 'all' | 'RAW' | 'ENRICHED'

  @IsOptional()
  @IsIn(CHAT_PROVIDERS)
  provider?: ChatProvider

  @IsOptional()
  @IsString()
  @MaxLength(120)
  model?: string

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(25)
  maxContextDocs?: number

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ChatMessageDto)
  history?: ChatMessageDto[]
}

export class CreateChatSessionDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  title?: string

  @IsOptional()
  @IsString()
  @MaxLength(120)
  semanticModelId?: string
}

export class UpdateChatSessionDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title?: string

  @IsOptional()
  @IsBoolean()
  isPinned?: boolean
}