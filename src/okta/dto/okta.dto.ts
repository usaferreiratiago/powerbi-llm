import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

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

  @ApiPropertyOptional({ description: 'OAuth2 error description returned by Okta.' })
  @IsOptional()
  @IsString()
  error_description?: string;
}