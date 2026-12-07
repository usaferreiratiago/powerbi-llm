import { Module } from '@nestjs/common'
import { ConfigModule } from '@nestjs/config'
import { AuditModule } from '../audit/audit.module'
import { PrismaModule } from '../prisma/prisma.module'
import { FabricController } from './fabric.controller'
import { FabricService } from './fabric.service'

@Module({
  imports: [ConfigModule, PrismaModule, AuditModule],
  controllers: [FabricController],
  providers: [FabricService],
  exports: [FabricService],
})
export class FabricModule {}