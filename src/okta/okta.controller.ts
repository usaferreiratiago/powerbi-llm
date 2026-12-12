import {
  Body,
  Controller,
  Get,
  Param,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  AuthUser,
  CurrentUser,
} from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import {
  OktaAuthorizeQueryDto,
  OktaCallbackQueryDto,
  UpsertOktaConfigDto,
} from './dto/okta.dto';
import { OktaService } from './okta.service';

@ApiTags('Okta Authentication')
@Controller()
export class OktaController {
  constructor(private readonly oktaAuth: OktaService) {}

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Get('auth/okta/login')
  @ApiOperation({ summary: 'Start Okta OIDC authentication.' })
  login(@Query() query: OktaAuthorizeQueryDto) {
    return this.oktaAuth.createAuthorizationUrl(
      query.mode ?? 'login',
      undefined,
      query.organizationId,
      query.issuer,
    );
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Get('auth/okta/link')
  @ApiOperation({
    summary: 'Start linking an Okta identity to the current user.',
  })
  link(
    @CurrentUser() user: AuthUser,
    @Query() query: OktaAuthorizeQueryDto,
  ) {
    return this.oktaAuth.createAuthorizationUrl(
      'link',
      user.sub,
      query.organizationId,
      query.issuer,
    );
  }

  @Public()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Get('auth/okta/callback')
  @ApiOperation({ summary: 'Process the Okta OAuth2/OIDC callback.' })
  callback(@Query() query: OktaCallbackQueryDto) {
    return this.oktaAuth.handleCallback(
      query.code,
      query.state,
      query.error,
      query.error_description,
    );
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Get('organizations/:orgId/okta/config')
  @ApiOperation({
    summary: 'Get multi-tenant Okta configuration for an organization.',
  })
  getConfig(
    @Param('orgId') orgId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.oktaAuth.getOrganizationConfig(orgId, user.sub);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Put('organizations/:orgId/okta/config')
  @ApiOperation({
    summary: 'Create or update multi-tenant Okta configuration for an organization.',
  })
  upsertConfig(
    @Param('orgId') orgId: string,
    @Body() dto: UpsertOktaConfigDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.oktaAuth.upsertOrganizationConfig(orgId, dto, user.sub);
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */