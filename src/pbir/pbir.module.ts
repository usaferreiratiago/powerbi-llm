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