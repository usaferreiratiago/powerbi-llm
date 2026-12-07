import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from '../prisma/prisma.module';
import { AppRegistrationController } from './appregistration.controller';
import { AppRegistrationService } from './appregistration.service';

@Module({
  imports: [ConfigModule, PrismaModule],
  controllers: [AppRegistrationController],
  providers: [AppRegistrationService],
  exports: [AppRegistrationService],
})
export class AppRegistrationModule {}