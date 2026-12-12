
import {
  Controller,
  Get,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';

import {
  AuthUser,
  CurrentUser,
} from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';

import { MicrosoftAuthService } from './microsoft-auth.service';

@ApiTags('Microsoft Authentication')
@Controller('auth/microsoft')
export class MicrosoftAuthController {
  constructor(
    private readonly microsoftAuth: MicrosoftAuthService,
  ) {}

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Get('login')
  @ApiOperation({
    summary: 'Start Microsoft Entra ID authentication.',
  })
  login() {
    return this.microsoftAuth.createAuthorizationUrl(
      'login',
    );
  }

  @ApiBearerAuth()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Get('link')
  @ApiOperation({
    summary: 'Start linking a Microsoft identity to the current user.',
  })
  link(@CurrentUser() user: AuthUser) {
    return this.microsoftAuth.createAuthorizationUrl(
      'link',
      user.sub,
    );
  }

  @Public()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Get('callback')
  @ApiOperation({
    summary: 'Process the Microsoft OAuth callback.',
  })
  callback(
    @Query('code') code: string,
    @Query('state') state: string,
    @Query('error') error?: string,
  ) {
    if (error) {
      return {
        success: false,
        message: 'Microsoft authentication was not completed.',
      };
    }

    return this.microsoftAuth.handleCallback(
      code,
      state,
    );
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
