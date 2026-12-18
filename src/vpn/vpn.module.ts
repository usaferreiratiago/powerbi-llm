import { CacheModule } from '@nestjs/cache-manager';
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { PrismaModule } from '../prisma/prisma.module';
import { VpnController } from './vpn.controller';
import { VpnService } from './vpn.service';

function parsePositiveInt(raw: unknown, fallback: number): number {
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

@Module({
  imports: [
    ConfigModule,
    PrismaModule,
    CacheModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        ttl: parsePositiveInt(
          config.get('VPN_CACHE_TTL_MS') ?? config.get('CACHE_TTL_MS'),
          60_000,
        ),
        max: parsePositiveInt(config.get('VPN_CACHE_MAX_ITEMS'), 500),
      }),
    }),
  ],
  controllers: [VpnController],
  providers: [VpnService],
  exports: [VpnService],
})
export class VpnModule {}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */