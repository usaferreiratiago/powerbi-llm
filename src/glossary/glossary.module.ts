import { Module } from '@nestjs/common'
import { AuditModule } from '../audit/audit.module'
import { PrismaModule } from '../prisma/prisma.module'
import { GlossaryController } from './glossary.controller'
import { GlossaryService } from './glossary.service'

@Module({
  imports: [PrismaModule, AuditModule],
  controllers: [GlossaryController],
  providers: [GlossaryService],
  exports: [GlossaryService],
})
export class GlossaryModule {}