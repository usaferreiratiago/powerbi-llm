import { Module } from '@nestjs/common'
import { ConfigModule, ConfigService } from '@nestjs/config'
import { JwtModule } from '@nestjs/jwt'
import { AuthModule } from '../auth.module'
import { PrismaModule } from '../../prisma/prisma.module'
import { EncryptionService } from '../../common/security/encryption.service'
import { MicrosoftAuthController } from './microsoft-auth.controller'
import { MicrosoftAuthService } from './microsoft-auth.service'
import { MicrosoftTokenService } from './microsoft-token.service'

@Module({
  imports: [
    ConfigModule,
    PrismaModule,
    AuthModule,
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        secret: configService.get<string>('JWT_SECRET') ?? 'dev-jwt-secret',
        signOptions: { expiresIn: '1h' },
      }),
    }),
  ],
  controllers: [MicrosoftAuthController],
  providers: [
    EncryptionService,
    MicrosoftAuthService,
    MicrosoftTokenService,
  ],
  exports: [
    MicrosoftAuthService,
    MicrosoftTokenService,
    EncryptionService,
  ],
})
export class MicrosoftAuthModule {}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */