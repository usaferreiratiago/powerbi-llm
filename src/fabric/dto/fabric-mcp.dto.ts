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
    description: 'Optional JSON-RPC parameters object (e.g., tool name and arguments).',
    example: {
      name: 'execute_dax',
      arguments: {
        workspaceId: '00000000-0000-0000-0000-000000000000',
        datasetId: '00000000-0000-0000-0000-000000000000',
        daxQuery: 'EVALUATE ROW("TotalSales", 100)',
      },
    },
  })
  @IsOptional()
  @IsObject()
  params?: Record<string, unknown>

  @ApiPropertyOptional({
    description:
      'Optional Microsoft Entra ID / Fabric access token override. If omitted, the server uses configured Fabric credentials.',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  accessToken?: string

  @ApiPropertyOptional({
    description: 'Optional Fabric workspace ID context header or metadata.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  workspaceId?: string
}

export class CallFabricToolDto {
  @ApiProperty({
    description: 'MCP tool name exposed by the Fabric Power BI MCP endpoint.',
    example: 'list_workspaces',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  toolName!: string

  @ApiPropertyOptional({
    description: 'Arguments payload passed to the MCP tool.',
    example: {},
  })
  @IsOptional()
  @IsObject()
  arguments?: Record<string, unknown>

  @ApiPropertyOptional({
    description: 'Optional Microsoft Entra ID / Fabric access token override.',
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
}

export class FabricHealthQueryDto {
  @ApiPropertyOptional({
    description: 'Whether to perform a live JSON-RPC ping against the MCP endpoint.',
    default: true,
  })
  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  probe?: boolean = true
}