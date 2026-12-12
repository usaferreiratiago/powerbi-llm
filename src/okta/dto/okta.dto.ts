import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class OktaAuthorizeQueryDto {
  @ApiPropertyOptional({
    enum: ['login', 'link'],
    default: 'login',
    description: 'Authentication mode: login or link to an existing user.',
  })
  @IsOptional()
  @IsIn(['login', 'link'])
  mode?: 'login' | 'link';

  @ApiPropertyOptional({
    description: 'Organization ID for multi-tenant Okta configuration.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  organizationId?: string;

  @ApiPropertyOptional({
    description: 'Optional Okta authorization server issuer URL override.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  issuer?: string;
}

export class OktaCallbackQueryDto {
  @ApiPropertyOptional({ description: 'OAuth2 authorization code from Okta.' })
  @IsOptional()
  @IsString()
  code?: string;

  @ApiPropertyOptional({ description: 'Signed OAuth2 state parameter.' })
  @IsOptional()
  @IsString()
  state?: string;

  @ApiPropertyOptional({ description: 'OAuth2 error code returned by Okta.' })
  @IsOptional()
  @IsString()
  error?: string;

  @ApiPropertyOptional({
    description: 'OAuth2 error description returned by Okta.',
  })
  @IsOptional()
  @IsString()
  error_description?: string;
}

export class UpsertOktaConfigDto {
  @ApiPropertyOptional({
    description: 'Organization Okta issuer URL (e.g. https://org.okta.com/oauth2/default).',
  })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  issuer?: string;

  @ApiPropertyOptional({ description: 'Organization Okta OIDC Client ID.' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  clientId?: string;

  @ApiPropertyOptional({
    description: 'Organization Okta OIDC Client Secret (encrypted at rest).',
  })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  clientSecret?: string;

  @ApiPropertyOptional({ description: 'Custom OAuth2 redirect URI override.' })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  redirectUri?: string;

  @ApiPropertyOptional({
    description: 'Space- or comma-separated OIDC scopes.',
    default: 'openid profile email',
  })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  scopes?: string;

  @ApiPropertyOptional({
    description: 'Whether Okta SSO is active for the organization.',
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */