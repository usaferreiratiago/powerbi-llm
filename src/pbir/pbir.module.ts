import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { PbirController } from './pbir.controller';
import { PbirService } from './pbir.service';

@Module({
  imports: [AuditModule],
  controllers: [PbirController],
  providers: [PbirService],
  exports: [PbirService],
})
export class PbirModule {}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */