import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export const CLOUD_APP_PROVIDERS = ['AZURE', 'AWS', 'GCP'] as const;
export type CloudAppProvider = (typeof CLOUD_APP_PROVIDERS)[number];

export class UpsertCloudAppRegistrationDto {
  @ApiProperty({
    enum: CLOUD_APP_PROVIDERS,
    description: 'Cloud provider for the app registration: AZURE, AWS, or GCP.',
  })
  @IsIn(CLOUD_APP_PROVIDERS)
  cloudProvider!: CloudAppProvider;

  @ApiProperty({
    description: 'Human-readable name for this app registration.',
  })
  @IsString()
  @MaxLength(160)
  displayName!: string;

  @ApiPropertyOptional({
    description: 'Target environment (e.g. PRODUCTION, STAGING, SANDBOX).',
    default: 'PRODUCTION',
  })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  environment?: string;

  // Azure / Entra ID fields
  @ApiPropertyOptional({ description: 'Azure / Entra ID Tenant ID.' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  azureTenantId?: string;

  @ApiPropertyOptional({
    description: 'Azure App Registration Application (Client) ID.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  azureClientId?: string;

  @ApiPropertyOptional({
    description: 'Azure App Registration Enterprise/Service Principal Object ID.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  azureObjectId?: string;

  @ApiPropertyOptional({
    description: 'Azure OAuth2 / OIDC redirect URI.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  azureRedirectUri?: string;

  // AWS fields
  @ApiPropertyOptional({ description: 'AWS 12-digit Account ID.' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  awsAccountId?: string;

  @ApiPropertyOptional({
    description: 'Default AWS region (e.g. us-east-1, eu-central-1).',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  awsRegion?: string;

  @ApiPropertyOptional({
    description: 'AWS IAM Role ARN assumed by the application.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(256)
  awsRoleArn?: string;

  @ApiPropertyOptional({
    description: 'AWS STS External ID for cross-account trust.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(256)
  awsExternalId?: string;

  @ApiPropertyOptional({
    description: 'AWS IAM Identity Center or OIDC App Client ID.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(256)
  awsClientId?: string;

  // GCP fields
  @ApiPropertyOptional({ description: 'GCP Project ID.' })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  gcpProjectId?: string;

  @ApiPropertyOptional({ description: 'GCP OAuth2 Client ID.' })
  @IsOptional()
  @IsString()
  @MaxLength(256)
  gcpClientId?: string;

  @ApiPropertyOptional({
    description: 'GCP Service Account email associated with the app registration.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(256)
  gcpServiceAccountEmail?: string;

  @ApiPropertyOptional({ description: 'GCP OAuth2 redirect URI.' })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  gcpRedirectUri?: string;

  @ApiPropertyOptional({
    description:
      'Client secret, private key, or credential material (encrypted at rest).',
  })
  @IsOptional()
  @IsString()
  @MaxLength(4096)
  clientSecret?: string;

  @ApiPropertyOptional({
    description: 'Granted API scopes, IAM actions, or OAuth scopes.',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  scopes?: string[];

  @ApiPropertyOptional({
    description: 'Optional provider-specific metadata key-value pairs.',
  })
  @IsOptional()
  @IsObject()
  metadata?: Record<string, unknown>;

  @ApiPropertyOptional({
    description: 'Whether this app registration is active.',
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class TestCloudAppRegistrationDto {
  @ApiPropertyOptional({
    description:
      'Optional token exchange or live discovery check against Azure/Google OIDC endpoints.',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  probeDiscovery?: boolean;
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */