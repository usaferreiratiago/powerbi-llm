import { Module } from '@nestjs/common';
import { TmdlCompareController } from './tmdlcompare.controller';
import { TmdlCompareService } from './tmdlcompare.service';

@Module({
  controllers: [TmdlCompareController],
  providers: [TmdlCompareService],
  exports: [TmdlCompareService],
})
export class TmdlCompareModule {}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
