import { Module } from '@nestjs/common';
import { TmdlCompareController } from './tmdlcompare.controller';
import { TmdlCompareService } from './tmdlcompare.service';

@Module({
  controllers: [TmdlCompareController],
  providers: [TmdlCompareService],
  exports: [TmdlCompareService],
})
export class TmdlCompareModule {}
