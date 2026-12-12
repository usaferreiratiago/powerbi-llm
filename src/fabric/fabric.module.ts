import { Module } from '@nestjs/common'
import { ConfigModule } from '@nestjs/config'
import { AuditModule } from '../audit/audit.module'
import { PrismaModule } from '../prisma/prisma.module'
import { MicrosoftAuthModule } from '../auth/microsoft/microsoft-auth.module'
import { FabricController } from './fabric.controller'
import { FabricService } from './fabric.service'

@Module({
  imports: [ConfigModule, PrismaModule, AuditModule, MicrosoftAuthModule],
  controllers: [FabricController],
  providers: [FabricService],
  exports: [FabricService],
})
export class FabricModule {}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */