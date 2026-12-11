import { Module } from '@nestjs/common';
import { PbirController } from './pbir.controller';
import { PbirService } from './pbir.service';

@Module({
  controllers: [PbirController],
  providers: [PbirService],
  exports: [PbirService],
})
export class PbirModule {}
