import { Module } from '@nestjs/common'
import { AiModule } from '../ai/ai.module'
import { AuditModule } from '../audit/audit.module'
import { PrismaModule } from '../prisma/prisma.module'
import { TmdlController } from './tmdl.controller'
import { TmdlService } from './tmdl.service'

@Module({
  imports: [PrismaModule, AiModule, AuditModule],
  controllers: [TmdlController],
  providers: [TmdlService],
  exports: [TmdlService],
})
export class TmdlModule {}