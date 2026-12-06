import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  AuthUser,
  CurrentUser,
} from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { OktaAuthorizeQueryDto, OktaCallbackQueryDto } from './dto/okta.dto';
import { OktaService } from './okta.service';

@ApiTags('Okta Authentication')
@Controller('auth/okta')
export class OktaController {
  constructor(private readonly oktaAuth: OktaService) {}

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Get('login')
  @ApiOperation({ summary: 'Start Okta OIDC authentication.' })
  login(@Query() query: OktaAuthorizeQueryDto) {
    return this.oktaAuth.createAuthorizationUrl(
      query.mode ?? 'login',
      undefined,
      query.issuer,
    );
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Get('link')
  @ApiOperation({
    summary: 'Start linking an Okta identity to the current user.',
  })
  link(
    @CurrentUser() user: AuthUser,
    @Query() query: OktaAuthorizeQueryDto,
  ) {
    return this.oktaAuth.createAuthorizationUrl('link', user.sub, query.issuer);
  }

  @Public()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Get('callback')
  @ApiOperation({ summary: 'Process the Okta OAuth2/OIDC callback.' })
  callback(@Query() query: OktaCallbackQueryDto) {
    return this.oktaAuth.handleCallback(
      query.code,
      query.state,
      query.error,
      query.error_description,
    );
  }
}