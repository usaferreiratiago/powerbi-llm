import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { Type } from 'class-transformer'
import {
  IsBoolean,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator'

export class UpsertFabricConfigDto {
  @ApiPropertyOptional({
    description: 'Microsoft Entra ID Client ID (ENTRA_CLIENT_ID).',
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  entraClientId?: string

  @ApiPropertyOptional({
    description:
      'Microsoft Entra ID Client Secret (ENTRA_CLIENT_SECRET). Omit or leave blank to preserve existing saved secret.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  entraClientSecret?: string

  @ApiPropertyOptional({
    description: 'Microsoft Entra ID Tenant ID (ENTRA_TENANT_ID).',
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  entraTenantId?: string

  @ApiPropertyOptional({
    description: 'Microsoft Entra ID Redirect URI (ENTRA_REDIRECT_URI).',
    example: 'http://localhost:53100/callback',
  })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  entraRedirectUri?: string

  @ApiPropertyOptional({ description: 'Power BI Tenant ID (PBI_TENANT_ID).' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  pbiTenantId?: string

  @ApiPropertyOptional({ description: 'Power BI Client ID (PBI_CLIENT_ID).' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  pbiClientId?: string

  @ApiPropertyOptional({
    description:
      'Power BI Client Secret (PBI_CLIENT_SECRET). Omit or leave blank to preserve existing saved secret.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  pbiClientSecret?: string

  @ApiPropertyOptional({
    description: 'Power BI Workspace ID (PBI_WORKSPACE_ID).',
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  pbiWorkspaceId?: string

  @ApiPropertyOptional({
    description: 'Power BI Semantic Model / Dataset ID (PBI_DATASET_ID).',
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  pbiDatasetId?: string

  @ApiPropertyOptional({
    description: 'Optional custom Fabric Power BI MCP endpoint URL.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  mcpEndpoint?: string

  @ApiPropertyOptional({
    description: 'Whether this live configuration is enabled for the organization.',
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean
}

export class FabricMcpRequestDto {
  @ApiProperty({
    description: 'JSON-RPC method name for the Fabric Power BI MCP server.',
    example: 'tools/list',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  method!: string

  @ApiPropertyOptional({
    description:
      'Optional JSON-RPC parameters object (e.g., tool name and arguments).',
    example: {
      name: 'ExecuteQuery',
      arguments: {
        semanticModelId: '00000000-0000-0000-0000-000000000000',
        daxQuery: 'EVALUATE ROW("TotalSales", 100)',
      },
    },
  })
  @IsOptional()
  @IsObject()
  params?: Record<string, unknown>

  @ApiPropertyOptional({
    description:
      'Delegated Microsoft Entra ID / Power BI access token override (scope: https://analysis.windows.net/powerbi/api/.default).',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  accessToken?: string

  @ApiPropertyOptional({
    description: 'Optional Fabric workspace ID context override.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  workspaceId?: string

  @ApiPropertyOptional({
    description: 'Optional TMDL version ID selected for semantic context.',
    example: 'enriched',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  tmdlVersion?: string
}

export class CallFabricToolDto {
  @ApiProperty({
    description:
      'MCP tool name exposed by the Fabric Power BI MCP endpoint (e.g., ExecuteQuery, GetSemanticModelSchema).',
    example: 'ExecuteQuery',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  toolName!: string

  @ApiPropertyOptional({
    description:
      'Arguments payload passed to the MCP tool (supports semanticModelId, daxQuery, etc.).',
    example: {
      semanticModelId: '00000000-0000-0000-0000-000000000000',
      daxQuery: 'EVALUATE ROW("TotalSales", 100)',
    },
  })
  @IsOptional()
  @IsObject()
  arguments?: Record<string, unknown>

  @ApiPropertyOptional({
    description:
      'Delegated Microsoft Entra ID / Power BI access token override (scope: https://analysis.windows.net/powerbi/api/.default).',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  accessToken?: string

  @ApiPropertyOptional({
    description: 'Optional Fabric workspace ID context.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  workspaceId?: string

  @ApiPropertyOptional({
    description: 'Optional TMDL version ID selected for semantic context.',
    example: 'enriched',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  tmdlVersion?: string
}

export class FabricHealthQueryDto {
  @ApiPropertyOptional({
    description:
      'Whether to probe MCP connection readiness for the organization.',
    default: true,
  })
  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  probe?: boolean = true
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */