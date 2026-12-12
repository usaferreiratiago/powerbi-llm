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
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */