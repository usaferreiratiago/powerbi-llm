import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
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
} from './dto/fabric-mcp.dto'
import { FabricService } from './fabric.service'

@ApiTags('fabric')
@ApiBearerAuth()
@Controller('organizations/:orgId/fabric')
@UseGuards(OrgAccessGuard)
export class FabricController {
  constructor(private readonly fabricService: FabricService) {}

  @Get('status')
  @Roles(Role.VIEWER)
  @ApiOperation({
    summary: 'Get Fabric Power BI MCP integration status for the organization',
  })
  getStatus(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Query() query: FabricHealthQueryDto,
  ) {
    return this.fabricService.getConnectionStatus(orgId, query.probe ?? true)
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
    )
  }

  @Post('mcp/tools/call')
  @HttpCode(200)
  @Roles(Role.EDITOR)
  @ApiOperation({
    summary: 'Execute a tool on the Fabric Power BI MCP server',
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
    summary: 'Send a raw JSON-RPC 2.0 request to the Fabric Power BI MCP endpoint',
  })
  sendRpc(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: FabricMcpRequestDto,
  ) {
    return this.fabricService.sendMcpRpc(orgId, user.sub, dto)
  }
}