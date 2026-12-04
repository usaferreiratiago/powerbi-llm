
import { Module } from '@nestjs/common';

import { AuthModule } from '../auth.module';
import { PrismaModule } from '../../prisma/prisma.module';

import { EncryptionService } from '../../common/security/encryption.service';

import { MicrosoftAuthController } from './microsoft-auth.controller';
import { MicrosoftAuthService } from './microsoft-auth.service';
import { MicrosoftTokenService } from './microsoft-token.service';

@Module({
  imports: [
    PrismaModule,
    AuthModule,
  ],
  controllers: [
    MicrosoftAuthController,
  ],
  providers: [
    EncryptionService,
    MicrosoftAuthService,
    MicrosoftTokenService,
  ],
  exports: [
    MicrosoftTokenService,
    EncryptionService,
  ],
})
export class MicrosoftAuthModule {}
