import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  AuthUser,
  CurrentUser,
} from '../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import {
  TestVpnConnectionDto,
  UpsertVpnConfigDto,
  VpnSessionCheckDto,
} from './dto/vpn.dto';
import { VpnService } from './vpn.service';

@ApiTags('Multi-Tenant VPN Integration')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('organizations/:orgId/vpn')
export class VpnController {
  constructor(private readonly vpnService: VpnService) {}

  @Get('providers')
  @ApiOperation({
    summary: 'List supported enterprise VPN and Zero Trust providers.',
  })
  listProviders() {
    return this.vpnService.getSupportedProviders();
  }

  @Get('config')
  @ApiOperation({
    summary: 'Get multi-tenant VPN configuration for an organization.',
  })
  getConfig(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.vpnService.getConfig(orgId, user.sub);
  }

  @Put('config')
  @ApiOperation({
    summary:
      'Create or update multi-tenant VPN configuration for an organization.',
  })
  upsertConfig(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Body() dto: UpsertVpnConfigDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.vpnService.upsertConfig(orgId, dto, user.sub);
  }

  @Post('test')
  @ApiOperation({
    summary:
      'Test VPN gateway reachability, CIDR rules, and Zero Trust posture for an organization.',
  })
  testConnection(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Body() dto: TestVpnConnectionDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.vpnService.testConnection(orgId, dto, user.sub);
  }

  @Post('session-check')
  @ApiOperation({
    summary:
      'Evaluate whether a client IP and Zero Trust posture satisfy the organization VPN policy.',
  })
  sessionCheck(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Body() dto: VpnSessionCheckDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.vpnService.verifySessionAccess(orgId, dto, user.sub);
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */