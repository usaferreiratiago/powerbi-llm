import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { PrismaModule } from '../prisma/prisma.module';
import { OktaController } from './okta.controller';
import { OktaService } from './okta.service';

@Module({
  imports: [
    ConfigModule,
    PrismaModule,
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        secret: configService.get<string>('JWT_SECRET') ?? 'dev-jwt-secret',
        signOptions: {
          expiresIn: Number(configService.get<string>('JWT_TTL_SECONDS') ?? 3600),
        },
      }),
    }),
  ],
  controllers: [OktaController],
  providers: [OktaService],
  exports: [OktaService],
})
export class OktaModule {}