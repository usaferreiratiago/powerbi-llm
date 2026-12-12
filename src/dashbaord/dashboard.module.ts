import { Module } from '@nestjs/common'
import { AuditModule } from '../audit/audit.module'
import { PrismaModule } from '../prisma/prisma.module'
import { DashboardController } from './dashboard.controller'
import { DashboardService } from './dashboard.service'

@Module({
  imports: [PrismaModule, AuditModule],
  controllers: [DashboardController],
  providers: [DashboardService],
  exports: [DashboardService],
})
export class DashboardModule {}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */