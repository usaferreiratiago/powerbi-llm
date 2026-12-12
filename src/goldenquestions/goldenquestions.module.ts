import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { GoldenQuestionsController } from './goldenquestions.controller';
import { GoldenQuestionsService } from './goldenquestions.service';

@Module({
  imports: [PrismaModule],
  controllers: [GoldenQuestionsController],
  providers: [GoldenQuestionsService],
  exports: [GoldenQuestionsService],
})
export class GoldenQuestionsModule {}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
