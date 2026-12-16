import { Module } from '@nestjs/common';
import { MeasuresImprovedAiController } from './measuresimprovedai.controller';
import { MeasuresImprovedAiService } from './measuresimprovedai.service';

@Module({
  controllers: [MeasuresImprovedAiController],
  providers: [MeasuresImprovedAiService],
  exports: [MeasuresImprovedAiService],
})
export class MeasuresImprovedAiModule {}
