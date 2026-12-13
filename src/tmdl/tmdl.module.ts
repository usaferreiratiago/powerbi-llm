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

/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */