import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class UpsertVpnConfigDto {
  @ApiPropertyOptional({
    description:
      'VPN vendor or protocol identifier (e.g. FORTICLIENT_ZTNA, FORTINET_EMS, CISCO_ANYCONNECT, GLOBALPROTECT, ZSCALER_ZPA, WIREGUARD, OPENVPN, CUSTOM).',
    default: 'FORTICLIENT_ZTNA',
  })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  provider?: string;

  @ApiPropertyOptional({
    description: 'Human-readable label for the organization VPN profile.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(160)
  displayName?: string;

  @ApiPropertyOptional({
    description: 'VPN gateway hostname or IP address (e.g. vpn.acme.internal).',
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  gatewayHost?: string;

  @ApiPropertyOptional({
    description: 'VPN gateway or telemetry port (1-65535).',
    default: 443,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(65535)
  gatewayPort?: number;

  @ApiPropertyOptional({
    description:
      'Optional Zero Trust telemetry / EMS / posture verification endpoint URL.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  ztnaTelemetryUrl?: string;

  @ApiPropertyOptional({
    description: 'VPN client profile or tunnel name (e.g. FortiClient-ZTNA-Corp).',
  })
  @IsOptional()
  @IsString()
  @MaxLength(160)
  profileName?: string;

  @ApiPropertyOptional({
    description: 'Authentication realm or user group on the VPN gateway.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(160)
  realm?: string;

  @ApiPropertyOptional({
    description:
      'Authentication method (e.g. SAML_SSO, OIDC_OKTA, CERTIFICATE, API_TOKEN, RADIUS).',
    default: 'SAML_SSO',
  })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  authMethod?: string;

  @ApiPropertyOptional({
    description: 'Optional client identifier or service principal ID.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  clientId?: string;

  @ApiPropertyOptional({
    description: 'Optional client secret or pre-shared key (encrypted at rest).',
  })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  clientSecret?: string;

  @ApiPropertyOptional({
    description:
      'Optional management/telemetry API token or bearer key (encrypted at rest).',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1024)
  apiToken?: string;

  @ApiPropertyOptional({
    description: 'Allowed internal IPv4/IPv6 CIDRs or subnets routed over VPN.',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  allowedCidrs?: string[];

  @ApiPropertyOptional({
    description:
      'Require Zero Trust Fabric Agent / device posture verification before marking ready.',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  requireZtnaPosture?: boolean;

  @ApiPropertyOptional({
    description:
      'Optional health check path appended to the gateway/telemetry URL.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  healthCheckPath?: string;

  @ApiPropertyOptional({
    description: 'Whether the VPN integration is enabled for this organization.',
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class TestVpnConnectionDto {
  @ApiPropertyOptional({
    description: 'Optional client IP address to validate against allowed CIDRs.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  clientIp?: string;

  @ApiPropertyOptional({
    description: 'Optional Zero Trust Fabric Agent / endpoint posture status.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  ztnaTag?: string;

  @ApiPropertyOptional({
    description: 'Whether to perform a live TCP/HTTP reachability probe.',
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  probeReachability?: boolean;
}

export class VpnSessionCheckDto {
  @ApiProperty({
    description: 'Source or client IP address making the request.',
  })
  @IsString()
  @MaxLength(100)
  clientIp!: string;

  @ApiPropertyOptional({
    description:
      'Optional Zero Trust Fabric Agent tag or posture compliance token.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  ztnaTag?: string;
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */