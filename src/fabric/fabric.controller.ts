import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common'
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger'
import {
  AuthUser,
  CurrentUser,
} from '../common/decorators/current-user.decorator'
import { Roles } from '../common/decorators/roles.decorator'
import { OrgAccessGuard } from '../common/guards/org-access.guard'
import { Role } from '../generated/prisma/enums'
import {
  CallFabricToolDto,
  FabricHealthQueryDto,
  FabricMcpRequestDto,
  UpsertFabricConfigDto,
} from './dto/fabric-mcp.dto'
import { FabricService } from './fabric.service'

@ApiTags('fabric')
@ApiBearerAuth()
@Controller('organizations/:orgId/fabric')
@UseGuards(OrgAccessGuard)
export class FabricController {
  constructor(private readonly fabricService: FabricService) {}

  @Get('config')
  @Roles(Role.VIEWER)
  @ApiOperation({
    summary:
      'Get stored Microsoft Entra ID and Power BI credentials configuration for the organization',
  })
  getConfig(@Param('orgId', ParseUUIDPipe) orgId: string) {
    return this.fabricService.getConfig(orgId)
  }

  @Put('config')
  @Roles(Role.ADMIN)
  @ApiOperation({
    summary:
      'Save or update Microsoft Entra ID and Power BI credentials in Prisma for the organization',
  })
  upsertConfig(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: UpsertFabricConfigDto,
  ) {
    return this.fabricService.upsertConfig(orgId, user.sub, dto)
  }

  @Delete('config')
  @HttpCode(204)
  @Roles(Role.ADMIN)
  @ApiOperation({
    summary:
      'Delete stored Microsoft Entra ID and Power BI credentials for the organization',
  })
  deleteConfig(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.fabricService.deleteConfig(orgId, user.sub)
  }

  @Get('status')
  @Roles(Role.VIEWER)
  @ApiOperation({
    summary: 'Get Fabric Power BI MCP integration status for the organization',
  })
  getStatus(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @CurrentUser() user: AuthUser,
    @Query() query: FabricHealthQueryDto,
  ) {
    return this.fabricService.getConnectionStatus(
      orgId,
      user.sub,
      query.probe ?? true,
    )
  }

  @Post('mcp/tools/list')
  @HttpCode(200)
  @Roles(Role.VIEWER)
  @ApiOperation({
    summary: 'List available tools from the Fabric Power BI MCP server',
  })
  listTools(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @CurrentUser() user: AuthUser,
    @Body() body: Partial<FabricMcpRequestDto>,
  ) {
    return this.fabricService.listTools(
      orgId,
      user.sub,
      body.accessToken,
      body.workspaceId,
      body.tmdlVersion,
    )
  }

  @Post('mcp/tools/call')
  @HttpCode(200)
  @Roles(Role.EDITOR)
  @ApiOperation({
    summary:
      'Execute a tool on the Fabric Power BI MCP server (e.g., ExecuteQuery, GetSemanticModelSchema)',
  })
  callTool(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: CallFabricToolDto,
  ) {
    return this.fabricService.callTool(orgId, user.sub, dto)
  }

  @Post('mcp/rpc')
  @HttpCode(200)
  @Roles(Role.EDITOR)
  @ApiOperation({
    summary:
      'Send a raw JSON-RPC 2.0 request to the Fabric Power BI MCP endpoint',
  })
  sendRpc(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: FabricMcpRequestDto,
  ) {
    return this.fabricService.sendMcpRpc(orgId, user.sub, dto)
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */