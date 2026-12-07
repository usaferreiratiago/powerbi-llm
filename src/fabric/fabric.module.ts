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